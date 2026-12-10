/**
 * Gestor de trabajos en el navegador (sustituye al servidor Node).
 *
 * Flujo de un trabajo:
 *   analizar → maquetar (con el texto original) → verificar → listo.
 * Después se traduce con el intercambio JSON (copiar/pegar con una IA) o editando textos;
 * cada cambio vuelve a maquetar las páginas afectadas.
 */
import fontMapDefault from '../../../fonts/font-map.json';
import * as engine from './engine.js';
import { del, delFile, delFiles, get, getFile, listFiles, put, putFiles, readJson, writeJson } from './db.js';
import { ACTIVE, MAX_UPLOAD_MB, TARGET_LANG } from './constants.js';
import { exportExchange, importExchange } from './exchange.js';
import { recognizePages, releaseOcr } from './ocr.js';
import { deleteJob as removeJob, getJob, listJobs, newId, publish, putJob, subscribe, updateJob, withLock } from './store.js';

export { ACTIVE, getJob, listJobs, subscribe, MAX_UPLOAD_MB };
export { getGlossary, saveGlossary, resetGlossary } from './translator/glossary.js';

const STAGE_WEIGHT = { analyzing: [0, 40], rendering: [40, 80], qa: [80, 100] };
const VIEW_DPIS = '60,110';
const DPIS = [60, 80, 110, 150, 200];

async function mustJob(id) {
  const j = await getJob(id);
  if (!j) throw new Error('Trabajo no encontrado');
  return j;
}

// --------------------------------------------------------------------------- estado y progreso
async function setStatus(id, status, extra = {}) {
  const job = await updateJob(id, (j) => {
    j.status = status;
    if (STAGE_WEIGHT[status]) j.progress = { stage: status, pct: STAGE_WEIGHT[status][0], msg: '' };
    Object.assign(j, extra);
  });
  publish(id, 'job', job);
  return job;
}

const progressTimer = new Map();
function reportProgress(id, stage, frac, msg) {
  const [a, b] = STAGE_WEIGHT[stage] || [0, 100];
  const pct = Math.round(a + (b - a) * Math.max(0, Math.min(1, frac)));
  publish(id, 'progress', { stage, pct, msg });
  if (!progressTimer.get(id)) {
    progressTimer.set(
      id,
      setTimeout(() => {
        progressTimer.delete(id);
        updateJob(id, (j) => {
          if (ACTIVE.includes(j.status)) j.progress = { stage, pct, msg };
        }).catch(() => {});
      }, 700),
    );
  }
}

function warn(id, msg) {
  publish(id, 'warning', { msg });
  updateJob(id, (j) => {
    j.warnings = [...(j.warnings || []), msg].slice(-50);
  }).catch(() => {});
}

/** Eventos del motor → progreso. `range`: tramo de la etapa que ocupa esta orden (0–1). */
const pyEvents = (id, stage, range = [0, 1]) => (ev) => {
  const f = ev.page / Math.max(ev.total, 1);
  if (ev.event === 'progress') reportProgress(id, stage, range[0] + (range[1] - range[0]) * f, ev.msg);
  else if (ev.event === 'warning') warn(id, ev.msg);
};

// --------------------------------------------------------------------------- vistas (PNG)
const inflight = new Map();

/** Genera las vistas de una variante (todas las páginas, o solo algunas) a esas resoluciones. */
function renderPreviews(id, variant, dpi, pages = null) {
  const key = `${id}:${variant}:${dpi}:${pages?.join(',') || 'all'}`;
  if (!inflight.has(key)) {
    const args = ['--variant', variant, '--dpi', String(dpi), ...(pages?.length ? ['--pages', pages.join(',')] : [])];
    inflight.set(key, engine.run('preview', { jobId: id, args }).finally(() => inflight.delete(key)));
  }
  return inflight.get(key);
}

/** PNG de una página (lo genera si hace falta). */
export async function getPreview(id, variant, page, dpi) {
  if (!DPIS.includes(dpi)) dpi = 110;
  const rel = `previews/${variant}/p${page}@${dpi}.png`;
  let png = await getFile(id, rel);
  if (png) return png;
  // ¿se están generando ya las vistas habituales?
  const warm = [...inflight.entries()].find(([k]) => k.startsWith(`${id}:${variant}:${VIEW_DPIS}`));
  if (warm && VIEW_DPIS.split(',').includes(String(dpi))) await warm[1].catch(() => {});
  png = await getFile(id, rel);
  if (png) return png;
  if (variant === 'out' && !(await getFile(id, 'render_report.json'))) return null;
  await renderPreviews(id, variant, dpi);
  return (await getFile(id, rel)) || null;
}

async function clearOutPreviews(id, pages) {
  if (!pages?.length) return delFiles(id, 'previews/out/');
  const want = new Set(pages.map(Number));
  const files = await listFiles(id, 'previews/out/', { values: false });
  await Promise.all(
    Object.keys(files)
      .filter((f) => want.has(Number((f.match(/\/p(\d+)@/) || [])[1])))
      .map((f) => delFile(id, f)),
  );
}

// --------------------------------------------------------------------------- etapas
const checkAbort = (signal) => {
  if (signal.aborted) throw Object.assign(new Error('Cancelado'), { cancelled: true });
};

async function stageAnalyze(id, signal) {
  await setStatus(id, 'analyzing');
  const res = await engine.run('extract', { jobId: id, onEvent: pyEvents(id, 'analyzing', [0, 0.2]) });
  checkAbort(signal);
  let stats = res.stats;
  // Páginas cuyo texto está convertido en trazos: se leen con OCR
  const prep = await engine.run('ocr-prep', { jobId: id, onEvent: pyEvents(id, 'analyzing', [0.2, 0.3]) });
  checkAbort(signal);
  if (prep.pages?.length) {
    try {
      const results = await recognizePages(
        prep,
        async (pno, inverted) => {
          const png = await getFile(id, `ocr/p${pno}${inverted ? 'i' : ''}.png`);
          if (!png) throw new Error(`Falta la imagen de la página ${pno} para el OCR`);
          return png;
        },
        (done, total, pno) => reportProgress(id, 'analyzing', 0.3 + 0.6 * (done / total), `Reconociendo el texto (OCR): ${done} de ${total} imágenes`),
        signal,
      );
      checkAbort(signal);
      const applied = await engine.run('ocr-apply', { jobId: id, input: results, onEvent: pyEvents(id, 'analyzing', [0.9, 1]) });
      stats = applied.stats;
    } finally {
      await releaseOcr();
      await delFiles(id, 'ocr/');
    }
  }
  if (!stats?.translatable) warn(id, 'No se encontró texto para traducir en este PDF.');
  await updateJob(id, (j) => {
    j.stats = stats;
    j.pages = res.pages;
  });
  if (!(await getFile(id, 'translations.json'))) await writeJson(id, 'translations.json', { target_lang: TARGET_LANG, units: {}, overrides: {} });
  renderPreviews(id, 'orig', VIEW_DPIS).catch(() => {});
}

async function stageRender(id, signal, { pages = null } = {}) {
  await setStatus(id, 'rendering');
  const res = await engine.run('render', { jobId: id, onEvent: pyEvents(id, 'rendering') });
  checkAbort(signal);
  await clearOutPreviews(id, pages);
  await renderPreviews(id, 'out', VIEW_DPIS, pages);
  checkAbort(signal);
  await updateJob(id, (j) => {
    j.renderSummary = res.summary;
    j.renderedAt = new Date().toISOString();
    j.renderedPages = pages || null;
  });
}

async function stageQa(id, signal) {
  await setStatus(id, 'qa');
  // En el navegador no hay OCR (tesseract): la verificación es visual y de textos.
  const res = await engine.run('qa', { jobId: id, args: ['--no-ocr'], onEvent: pyEvents(id, 'qa') });
  checkAbort(signal);
  await updateJob(id, (j) => {
    j.qaSummary = res.summary;
    j.qaStale = false;
  });
}

const markDone = (id, extra = {}) => setStatus(id, 'done', { progress: { stage: 'done', pct: 100, msg: '' }, error: null, ...extra });

// --------------------------------------------------------------------------- cola de procesos
const controllers = new Map();
let queue = Promise.resolve();

/** Ejecuta un proceso del trabajo (de uno en uno). Se protege con Web Locks para que otra
 *  pestaña no lo dé por interrumpido. */
function run(id, fn) {
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  const task = async () => {
    if (ctrl.signal.aborted) return;
    const work = async () => {
      try {
        await fn(ctrl.signal);
      } catch (e) {
        if (e.cancelled || ctrl.signal.aborted) await setStatus(id, 'cancelled', { error: null });
        else await setStatus(id, 'failed', { error: e.message || String(e) });
      }
    };
    try {
      if (navigator.locks) await navigator.locks.request(`pdftr-job-${id}`, work);
      else await work();
    } finally {
      if (controllers.get(id) === ctrl) controllers.delete(id);
      const p = pendingRender.get(id);
      if (p?.waiting) {
        p.waiting = false;
        fireRender(id);
      }
    }
  };
  queue = queue.then(task, task);
  return queue;
}

export const isBusy = (id) => controllers.has(id);

/** Proceso inicial: analizar → maquetar → verificar. */
function startPipeline(id) {
  return run(id, async (signal) => {
    await stageAnalyze(id, signal);
    await stageRender(id, signal);
    await stageQa(id, signal);
    await markDone(id);
  });
}

/** Al abrir la aplicación: los procesos que quedaron a medias (página cerrada o recargada). */
export async function recoverInterrupted() {
  const held = new Set();
  if (navigator.locks?.query) {
    const q = await navigator.locks.query();
    for (const l of [...(q.held || []), ...(q.pending || [])]) held.add(l.name);
  }
  for (const j of await listJobs()) {
    if (ACTIVE.includes(j.status) && !held.has(`pdftr-job-${j.id}`) && !controllers.has(j.id)) {
      await setStatus(j.id, 'failed', { error: 'El proceso se interrumpió al cerrar o recargar la página. Pulsa «Reintentar».' });
    }
  }
}

// --------------------------------------------------------------------------- maquetado automático
// Tras cada edición se re-maqueta el PDF (agrupando ediciones seguidas) y solo se
// regeneran las vistas de las páginas tocadas. La verificación completa queda pendiente.
const pendingRender = new Map(); // id -> { pages: Set, timer, waiting }
const AUTO_RENDER_DELAY_MS = 1200;

function scheduleRender(id, pages = []) {
  const p = pendingRender.get(id) || { pages: new Set(), timer: null, waiting: false };
  for (const n of pages) p.pages.add(Number(n));
  clearTimeout(p.timer);
  p.timer = setTimeout(() => fireRender(id), AUTO_RENDER_DELAY_MS);
  pendingRender.set(id, p);
}

function fireRender(id) {
  const p = pendingRender.get(id);
  if (!p) return;
  if (controllers.has(id)) {
    p.waiting = true; // se lanza al terminar el proceso en curso
    return;
  }
  pendingRender.delete(id);
  const pages = [...p.pages];
  run(id, async (signal) => {
    await stageRender(id, signal, { pages });
    await markDone(id, { dirty: false, qaStale: true });
  });
}

function renderAfterImport(id, pages) {
  const p = pendingRender.get(id);
  if (p) {
    clearTimeout(p.timer);
    pendingRender.delete(id);
  }
  return run(id, async (signal) => {
    await stageRender(id, signal, { pages: pages?.length ? pages : null });
    await stageQa(id, signal);
    await markDone(id, { dirty: false, qaStale: false });
  });
}

// --------------------------------------------------------------------------- operaciones
/** Detección rápida de PDF cifrado (busca /Encrypt al final del archivo). */
function looksEncrypted(bytes) {
  const tail = bytes.subarray(Math.max(0, bytes.length - 256 * 1024));
  return new TextDecoder('latin1').decode(tail).includes('/Encrypt');
}

/** Crea un trabajo a partir de un archivo PDF y empieza a analizarlo. */
export async function createJob(file) {
  if (!file) throw new Error('Falta el archivo PDF');
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) throw new Error(`El archivo supera el máximo de ${MAX_UPLOAD_MB} MB`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (new TextDecoder('latin1').decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error('El archivo no es un PDF válido');
  if (looksEncrypted(bytes)) throw new Error('El PDF está cifrado o protegido con contraseña; no se puede procesar');
  // Pide al navegador que no borre los datos si le falta espacio (no siempre lo concede).
  navigator.storage?.persist?.().catch(() => {});
  const id = newId();
  const filename = (file.name || 'documento.pdf').replace(/[\\/]/g, '_').slice(0, 150);
  const now = new Date().toISOString();
  const job = { id, filename, size: file.size, createdAt: now, updatedAt: now, status: 'queued', progress: { stage: 'queued', pct: 0, msg: '' }, warnings: [] };
  try {
    await putFiles(id, { 'input.pdf': bytes });
    await putJob(job);
  } catch (e) {
    await removeJob(id).catch(() => {});
    throw new Error(e?.name === 'QuotaExceededError' ? 'No queda espacio en el navegador. Borra trabajos antiguos.' : e.message);
  }
  startPipeline(id);
  return job;
}

export async function deleteJob(id) {
  await cancelJob(id);
  await removeJob(id);
}

export async function cancelJob(id) {
  const c = controllers.get(id);
  if (c) {
    c.abort();
    engine.cancel(id);
    releaseOcr().catch(() => {});
  } else {
    const j = await getJob(id);
    if (j && ACTIVE.includes(j.status)) await setStatus(id, 'cancelled');
  }
}

/** Volver a maquetar todo y verificar (botón «Aplicar cambios», «Reintentar» o «Verificar ahora»). */
export async function rerender(id) {
  await mustJob(id);
  if (isBusy(id)) throw new Error('El trabajo ya está en proceso');
  if (!(await getFile(id, 'ir.json'))) return startPipeline(id); // se interrumpió el análisis
  await updateJob(id, (j) => {
    j.dirty = false;
  });
  run(id, async (signal) => {
    await stageRender(id, signal);
    await stageQa(id, signal);
    await markDone(id, { dirty: false });
  });
}

/** Vista combinada de unidades para la interfaz. */
export async function getUnits(id, page = null) {
  const ir = await readJson(id, 'ir.json');
  if (!ir) return { pages: [], units: [] };
  const tr = (await readJson(id, 'translations.json')) || { units: {}, overrides: {} };
  const rep = (await readJson(id, 'render_report.json')) || { units: {} };
  const qa = (await readJson(id, 'qa_report.json')) || { issues: [] };
  const issuesByUnit = {};
  for (const i of qa.issues || []) if (i.unit) (issuesByUnit[i.unit] ||= []).push(i);
  const units = [];
  for (const p of ir.pages) {
    if (page && p.index !== page) continue;
    for (const u of p.units) {
      if (u.reason_keep === 'tiny') continue;
      const t = tr.units?.[u.id];
      const r = rep.units?.[u.id];
      units.push({
        id: u.id,
        page: p.index,
        kind: u.kind,
        translate: t?.status === 'keep' ? false : t?.force_translate ? true : u.translate,
        reasonKeep: u.reason_keep,
        bbox: u.bbox,
        outBbox: r?.out_bbox || null,
        source: u.source_text,
        plain: u.plain_text,
        text: t?.text || null,
        status: t?.status ?? null,
        deleted: Boolean(t?.deleted),
        ocr: u.ocr || null, // texto leído con OCR: {conf, missed?}
        notes: t?.notes || [],
        previous: t?.previous || null,
        override: tr.overrides?.[u.id] || null,
        style: { size: u.style.size, align: u.style.align, color: u.style.color, font: u.style.font, role: u.style.role, bold: u.style.bold, italic: u.style.italic, weight: u.style.weight },
        fit: r ? { status: r.status, fontScale: r.font_scale, lines: r.lines, needsShorten: r.needs_shorten, targetChars: r.target_chars, warnings: r.warnings || [], offset: r.offset || [0, 0] } : null,
        issues: issuesByUnit[u.id] || [],
      });
    }
  }
  // copias hechas a mano («Duplicar»): se muestran como un texto más de su página
  const byId = new Map(ir.pages.flatMap((p) => p.units.map((u) => [u.id, u])));
  for (const c of tr.clones || []) {
    const u = byId.get(c.of);
    if (!u || (page && c.page !== page)) continue;
    const t = tr.units?.[c.id];
    const r = rep.units?.[c.id];
    units.push({
      id: c.id,
      page: c.page,
      kind: u.kind,
      translate: true,
      clone: true,
      cloneOf: c.of,
      reasonKeep: null,
      bbox: u.bbox,
      outBbox: r?.out_bbox || null,
      source: u.source_text,
      plain: u.plain_text,
      text: t?.text || null,
      status: t?.status ?? null,
      deleted: false,
      ocr: null,
      notes: [],
      previous: t?.previous || null,
      override: tr.overrides?.[c.id] || null,
      style: { size: u.style.size, align: u.style.align, color: u.style.color, font: u.style.font, role: u.style.role, bold: u.style.bold, italic: u.style.italic, weight: u.style.weight },
      fit: r ? { status: r.status, fontScale: r.font_scale, lines: r.lines, needsShorten: r.needs_shorten, targetChars: r.target_chars, warnings: r.warnings || [], offset: r.offset || [0, 0] } : null,
      issues: issuesByUnit[c.id] || [],
    });
  }
  const shapes = (tr.shapes || []).filter((sh) => !page || sh.page === page);
  return { pages: ir.pages.map((p) => ({ index: p.index, width: p.width, height: p.height })), units, shapes };
}

/** Limpia un rectángulo de fondo: página, rectángulo en puntos dentro de la hoja, color y relleno. */
function cleanShape(sh, pageInfo) {
  const n = (v) => Math.round(Number(v) * 2) / 2;
  let [x0, y0, x1, y1] = (sh.rect || []).map(n);
  if (![x0, y0, x1, y1].every(Number.isFinite)) throw new Error('Rectángulo no válido');
  [x0, x1] = [Math.min(x0, x1), Math.max(x0, x1)];
  [y0, y1] = [Math.min(y0, y1), Math.max(y0, y1)];
  x0 = Math.max(0, x0);
  y0 = Math.max(0, y0);
  x1 = Math.min(pageInfo.width, x1);
  y1 = Math.min(pageInfo.height, y1);
  if (x1 - x0 < 1 || y1 - y0 < 1) throw new Error('El rectángulo es demasiado pequeño');
  const color = /^#[0-9A-Fa-f]{6}$/.test(sh.color || '') ? sh.color.toUpperCase() : '#FFFFFF';
  // «color»: tapa con un color; «original»: deja ver la página original (recupera dibujo)
  const fill = sh.fill === 'original' ? 'original' : 'color';
  return { id: sh.id, page: pageInfo.index, rect: [x0, y0, x1, y1], color, fill };
}

/**
 * Crea o actualiza un rectángulo de fondo (se dibuja detrás de los textos para tapar lo que
 * haya debajo). Sin id se crea uno nuevo. Devuelve el rectángulo guardado.
 */
export async function saveShape(id, shape) {
  const job = await mustJob(id);
  if (['queued', 'analyzing'].includes(job.status)) throw new Error('El PDF se está analizando; espera a que termine');
  const ir = await readJson(id, 'ir.json');
  const pageInfo = ir?.pages.find((p) => p.index === Number(shape.page));
  if (!pageInfo) throw new Error('Página no encontrada');
  let saved;
  await withLock(`tr:${id}`, async () => {
    const doc = (await readJson(id, 'translations.json')) || { units: {}, overrides: {} };
    doc.shapes ||= [];
    const sid = shape.id || `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    saved = cleanShape({ ...shape, id: sid }, pageInfo);
    const i = doc.shapes.findIndex((x) => x.id === sid);
    if (i >= 0) doc.shapes[i] = saved;
    else doc.shapes.push(saved);
    await writeJson(id, 'translations.json', doc);
  });
  await afterShapeChange(id, job, saved.page);
  return saved;
}

/** Elimina un rectángulo de fondo. */
export async function deleteShape(id, sid) {
  const job = await mustJob(id);
  if (['queued', 'analyzing'].includes(job.status)) throw new Error('El PDF se está analizando; espera a que termine');
  let pageNo = null;
  await withLock(`tr:${id}`, async () => {
    const doc = (await readJson(id, 'translations.json')) || { units: {}, overrides: {} };
    const sh = (doc.shapes || []).find((x) => x.id === sid);
    if (!sh) return;
    pageNo = sh.page;
    doc.shapes = doc.shapes.filter((x) => x.id !== sid);
    await writeJson(id, 'translations.json', doc);
  });
  if (pageNo) await afterShapeChange(id, job, pageNo);
}

async function afterShapeChange(id, job, page) {
  if (job.renderedAt) scheduleRender(id, [page]);
  else await updateJob(id, (j) => void (j.dirty = true));
}

/** Guarda la edición de un texto (traducción, mantener en inglés, eliminar, estilo, posición). */
export async function patchUnit(id, uid, b = {}) {
  const job = await mustJob(id);
  // Se puede editar mientras se maqueta o verifica; no mientras se analiza
  if (['queued', 'analyzing'].includes(job.status)) throw new Error('El PDF se está analizando; espera a que termine');
  const ir = await readJson(id, 'ir.json');
  const all = ir?.pages.flatMap((p) => p.units) || [];
  let unit = all.find((u) => u.id === uid);
  let clone = null;
  if (!unit) {
    // una copia hecha a mano: sus datos de partida son los del texto que copia
    clone = ((await readJson(id, 'translations.json'))?.clones || []).find((c) => c.id === uid);
    unit = clone && all.find((u) => u.id === clone.of);
  }
  if (!unit) throw new Error('Texto no encontrado');
  let pagesTouched = null;
  await withLock(`tr:${id}`, async () => {
    const doc = (await readJson(id, 'translations.json')) || { units: {}, overrides: {} };
    doc.units ||= {};
    doc.overrides ||= {};
    if (clone && b.delete === true) {
      // eliminar una copia la quita del todo (el original no se toca)
      const c = (doc.clones || []).find((x) => x.id === uid);
      doc.clones = (doc.clones || []).filter((x) => x.id !== uid);
      delete doc.units[uid];
      delete doc.overrides[uid];
      pagesTouched = c ? [c.page] : [];
      await writeJson(id, 'translations.json', doc);
      return;
    }
    if (clone && b.page !== undefined) {
      // llevar la copia a otra página (mismas coordenadas)
      const n = Number(b.page);
      if (!Number.isInteger(n) || n < 1 || n > ir.pages.length) throw new Error('Página no válida');
      const c = (doc.clones || []).find((x) => x.id === uid);
      if (c && c.page !== n) {
        pagesTouched = [c.page, n];
        c.page = n;
      }
    }
    const cur = doc.units[uid] || {};
    if (typeof b.text === 'string') doc.units[uid] = { ...cur, text: b.text, status: 'edited', previous: cur.text ?? null };
    if (b.keep === true) doc.units[uid] = { ...doc.units[uid], text: unit.source_text, status: 'keep' };
    if (b.keep === false) {
      const u = { ...doc.units[uid] };
      if (u.status === 'keep') u.status = 'edited';
      if (!unit.translate) u.force_translate = true;
      if (!u.text || u.text === unit.source_text) u.text = unit.source_text;
      doc.units[uid] = u;
    }
    // eliminar / restaurar: el original se borra del PDF y no se escribe nada en su lugar
    if (b.delete === true) doc.units[uid] = { ...doc.units[uid], deleted: true };
    if (b.delete === false && doc.units[uid]) {
      const { deleted, ...rest } = doc.units[uid];
      doc.units[uid] = rest;
    }
    if (b.override !== undefined) {
      const o = b.override || {};
      const clean = {};
      if (o.size && Number(o.size) > 2 && Number(o.size) < 200) clean.size = Number(o.size);
      if (['left', 'center', 'right', 'justify'].includes(o.align)) clean.align = o.align;
      if (/^#[0-9A-Fa-f]{6}$/.test(o.color || '')) clean.color = o.color.toUpperCase();
      if (typeof o.font === 'string' && o.font.length < 80) clean.font = o.font;
      // ancho de la caja elegido a mano, en puntos
      const w = Number(o.width);
      if (Number.isFinite(w) && w >= 5 && w <= 2000) clean.width = Math.round(w * 2) / 2;
      // alto de la caja elegido a mano, en puntos (anclada arriba)
      const h = Number(o.height);
      if (Number.isFinite(h) && h >= 3 && h <= 2000) clean.height = Math.round(h * 2) / 2;
      // familia elegida a mano: un rol del mapa de fuentes (body, display, serif…)
      if (typeof o.role === 'string' && /^[\w-]{1,40}$/.test(o.role)) clean.role = o.role;
      // desplazamiento manual de la caja, en puntos (limitado a ±2000 pt)
      for (const k of ['dx', 'dy']) {
        const v = Number(o[k]);
        if (Number.isFinite(v) && Math.abs(v) >= 0.05 && Math.abs(v) <= 2000) clean[k] = Math.round(v * 10) / 10;
      }
      if (Object.keys(clean).length) doc.overrides[uid] = clean;
      else delete doc.overrides[uid];
    }
    if (b.restore === true && cur.previous) doc.units[uid] = { ...cur, text: cur.previous, previous: cur.text, status: 'edited' };
    await writeJson(id, 'translations.json', doc);
  });
  const pages = pagesTouched || [clone ? clone.page : unit.page];
  if (job.renderedAt && b.autoRender !== false) scheduleRender(id, pages);
  else await updateJob(id, (j) => void (j.dirty = true));
  return (await getUnits(id)).units.find((u) => u.id === uid);
}

/**
 * Duplica un texto: crea una copia con el mismo texto y ajustes, un poco desplazada, para
 * moverla a otro lugar (o a otra página). El original no cambia. Devuelve la copia.
 */
export async function duplicateUnit(id, uid) {
  const job = await mustJob(id);
  if (['queued', 'analyzing'].includes(job.status)) throw new Error('El PDF se está analizando; espera a que termine');
  const ir = await readJson(id, 'ir.json');
  const all = ir?.pages.flatMap((p) => p.units) || [];
  let newId = null;
  let pageNo = null;
  await withLock(`tr:${id}`, async () => {
    const doc = (await readJson(id, 'translations.json')) || { units: {}, overrides: {} };
    doc.units ||= {};
    doc.overrides ||= {};
    doc.clones ||= [];
    const fromClone = doc.clones.find((c) => c.id === uid);
    const base = all.find((u) => u.id === (fromClone ? fromClone.of : uid));
    if (!base) throw new Error('Texto no encontrado');
    if (base.kind === 'path') throw new Error('Los textos curvos no se pueden duplicar');
    pageNo = fromClone ? fromClone.page : base.page;
    const used = new Set([...all.map((u) => u.id), ...doc.clones.map((c) => c.id)]);
    let n = doc.clones.length + 1;
    while (used.has(`p${pageNo}-c${n}`)) n += 1;
    newId = `p${pageNo}-c${n}`;
    const t = doc.units[uid] || {};
    const text = t.status !== 'keep' && t.text ? t.text : base.source_text;
    const ov = { ...(doc.overrides[uid] || {}) };
    // la copia aparece algo más abajo y a la derecha, para distinguirla del original
    ov.dx = Math.round(((ov.dx || 0) + 12) * 10) / 10;
    ov.dy = Math.round(((ov.dy || 0) + 12) * 10) / 10;
    doc.clones.push({ id: newId, of: base.id, page: pageNo });
    doc.units[newId] = { text, status: 'edited' };
    doc.overrides[newId] = ov;
    await writeJson(id, 'translations.json', doc);
  });
  if (job.renderedAt) scheduleRender(id, [pageNo]);
  else await updateJob(id, (j) => void (j.dirty = true));
  return (await getUnits(id, pageNo)).units.find((u) => u.id === newId);
}

/** Mide cómo cabe un texto en su caja (para la edición manual, sin generar el PDF). */
export async function fitUnit(id, uid, { text, override } = {}) {
  const t = String(text ?? '').replace(/\n/g, '<br>').slice(0, 5000);
  const res = await engine.run('fit', { jobId: id, input: { items: [{ id: uid, text: t, override }] } });
  const r = res.units?.[uid];
  if (!r) return { status: 'skipped' };
  return { status: r.status, fontScale: r.font_scale, size: r.size, lines: r.lines, needsShorten: r.needs_shorten, targetChars: r.target_chars, chars: r.chars };
}

export async function getReport(id) {
  const qa = await readJson(id, 'qa_report.json');
  const render = await readJson(id, 'render_report.json');
  return { qa: qa || null, render: render ? { summary: render.summary } : null };
}

// ---- intercambio JSON
export async function getExchange(id, { onlyPending = false, parts = 'auto' } = {}) {
  await mustJob(id);
  return exportExchange(id, { onlyPending, parts });
}

export async function applyExchange(id, raw, { overwriteEdited = true } = {}) {
  const job = await mustJob(id);
  if (['queued', 'analyzing'].includes(job.status)) throw new Error('Espera a que termine el análisis del PDF');
  const rep = await importExchange(id, raw, { overwriteEdited });
  if (rep.applied) {
    if (isBusy(id)) scheduleRender(id, rep.pages);
    else renderAfterImport(id, rep.pages);
  }
  return rep;
}

// ---- descargas
function saveAs(data, name, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const stem = (job) => job.filename.replace(/\.pdf$/i, '');

export async function downloadPdf(id) {
  const job = await mustJob(id);
  const pdf = await getFile(id, 'out.pdf');
  if (!pdf) throw new Error('El PDF traducido aún no está listo');
  saveAs(pdf, `${stem(job)}_${TARGET_LANG}.pdf`, 'application/pdf');
}

export async function downloadExchange(id, { onlyPending = false } = {}) {
  const job = await mustJob(id);
  const ex = await exportExchange(id, { onlyPending, parts: 1 });
  if (!ex.parts.length) throw new Error('No hay textos para exportar');
  saveAs(ex.parts[0].json, `${stem(job)}_textos.json`, 'application/json');
}

// ---- fuentes
let manifestPromise = null;
const manifest = () => (manifestPromise ||= fetch(`${import.meta.env.BASE_URL}engine/manifest.json`, { cache: 'no-cache' }).then((r) => r.json()));

export async function getFontMap() {
  return (await get('settings', 'fontmap')) || structuredClone(fontMapDefault);
}

export async function saveFontMap(m) {
  if (!m || typeof m !== 'object' || !m.roles || typeof m.roles !== 'object' || !Array.isArray(m.rules)) throw new Error('Mapa de fuentes inválido: requiere "roles" y "rules"');
  for (const r of [...m.rules, ...(m.overrides || [])]) {
    try {
      new RegExp(r.match);
    } catch {
      throw new Error(`Expresión inválida: ${r.match}`);
    }
  }
  await put('settings', 'fontmap', m);
  return m;
}

export async function resetFontMap() {
  await del('settings', 'fontmap');
  return getFontMap();
}

export const listFontFiles = async () => (await manifest()).fonts || [];
export const checkFonts = () => engine.run('fonts-check');

// ---- espacio usado en el navegador
export async function storageEstimate() {
  const e = await navigator.storage?.estimate?.().catch(() => null);
  return e ? { usage: e.usage, quota: e.quota } : null;
}
