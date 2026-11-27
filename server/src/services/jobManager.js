import fs from 'node:fs/promises';
import PQueue from 'p-queue';
import { config, TARGET_LANG } from '../config.js';
import { publish } from './events.js';
import { runPython } from './pythonRunner.js';
import { getJob, jobPath, readJson, updateJob, writeJson } from './store.js';
import { warmPreviews } from './views.js';

/**
 * Flujo de un trabajo:
 *   analizar → maquetar (con el texto original) → verificar → listo.
 * Después el usuario traduce con el intercambio JSON (copiar/pegar con una IA) o
 * editando textos; cada cambio vuelve a maquetar las páginas afectadas.
 */
const queue = new PQueue({ concurrency: config.jobConcurrency });
const controllers = new Map();
export const ACTIVE = ['queued', 'analyzing', 'rendering', 'qa'];

const STAGE_WEIGHT = { analyzing: [0, 40], rendering: [40, 80], qa: [80, 100] };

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
  // persistir con moderación
  if (!progressTimer.get(id)) {
    progressTimer.set(
      id,
      setTimeout(async () => {
        progressTimer.delete(id);
        await updateJob(id, (j) => {
          if (ACTIVE.includes(j.status)) j.progress = { stage, pct, msg };
        }).catch(() => {});
      }, 700),
    );
  }
}

const warn = (id) => async (msg) => {
  publish(id, 'warning', { msg });
  await updateJob(id, (j) => {
    j.warnings = [...(j.warnings || []), msg].slice(-50);
  }).catch(() => {});
};

const pyEvents = (id, stage) => (ev) => {
  if (ev.event === 'progress') reportProgress(id, stage, ev.page / Math.max(ev.total, 1), ev.msg);
  else if (ev.event === 'warning') warn(id)(ev.msg);
};

async function stageAnalyze(id, signal) {
  await setStatus(id, 'analyzing');
  const res = await runPython('extract', ['--job', jobPath(id)], { signal, onEvent: pyEvents(id, 'analyzing') });
  await updateJob(id, (j) => {
    j.stats = res.stats;
    j.pages = res.pages;
  });
  if (!(await readJson(jobPath(id, 'translations.json')))) {
    await writeJson(jobPath(id, 'translations.json'), { target_lang: TARGET_LANG, units: {}, overrides: {} });
  }
  warmPreviews(id, 'orig').catch(() => {});
}

/** Borra las vistas del PDF traducido (todas, o solo las de ciertas páginas). */
async function clearOutPreviews(id, pages) {
  const dir = jobPath(id, 'previews', 'out');
  if (!pages?.length) return fs.rm(dir, { recursive: true, force: true });
  const files = await fs.readdir(dir).catch(() => []);
  const want = new Set(pages.map(Number));
  await Promise.all(files.filter((f) => want.has(Number((f.match(/^p(\d+)@/) || [])[1]))).map((f) => fs.rm(`${dir}/${f}`, { force: true })));
}

async function stageRender(id, signal, { pages = null } = {}) {
  await setStatus(id, 'rendering');
  const res = await runPython('render', ['--job', jobPath(id)], { signal, onEvent: pyEvents(id, 'rendering') });
  await clearOutPreviews(id, pages);
  await warmPreviews(id, 'out', { signal }, pages);
  await updateJob(id, (j) => {
    j.renderSummary = res.summary;
    j.renderedAt = new Date().toISOString();
    j.renderedPages = pages || null;
  });
}

async function stageQa(id, signal, { ocr = config.qaOcr } = {}) {
  await setStatus(id, 'qa');
  const res = await runPython('qa', ['--job', jobPath(id), ...(ocr ? [] : ['--no-ocr'])], { signal, onEvent: pyEvents(id, 'qa') });
  await updateJob(id, (j) => {
    j.qaSummary = res.summary;
    j.qaStale = false;
  });
}

const markDone = (id, extra = {}) => setStatus(id, 'done', { progress: { stage: 'done', pct: 100, msg: '' }, error: null, ...extra });

function run(id, fn) {
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  return queue
    .add(async () => {
      if (ctrl.signal.aborted) return;
      try {
        await fn(ctrl.signal);
      } catch (e) {
        if (e.cancelled || ctrl.signal.aborted) await setStatus(id, 'cancelled', { error: null });
        else await setStatus(id, 'failed', { error: e.message || String(e) });
      } finally {
        controllers.delete(id);
        const p = pendingRender.get(id);
        if (p?.waiting) {
          p.waiting = false;
          fireRender(id);
        }
      }
    })
    .catch(() => {});
}

/** Proceso inicial: analizar → maquetar → verificar. */
export function startPipeline(id) {
  return run(id, async (signal) => {
    await stageAnalyze(id, signal);
    await stageRender(id, signal);
    await stageQa(id, signal, { ocr: false });
    await markDone(id);
  });
}

/** Volver a maquetar todo (botón «Aplicar cambios» / «Verificar ahora»). */
export function rerender(id, { ocr = false } = {}) {
  return run(id, async (signal) => {
    await stageRender(id, signal);
    await stageQa(id, signal, { ocr });
    await markDone(id, { dirty: false });
  });
}

/** Tras importar traducciones: maquetar las páginas tocadas y verificar. */
export function renderAfterImport(id, pages) {
  const p = pendingRender.get(id);
  if (p) {
    clearTimeout(p.timer);
    pendingRender.delete(id);
  }
  return run(id, async (signal) => {
    await stageRender(id, signal, { pages: pages?.length ? pages : null });
    await stageQa(id, signal, { ocr: false });
    await markDone(id, { dirty: false, qaStale: false });
  });
}

export async function cancel(id) {
  const c = controllers.get(id);
  if (c) c.abort();
  else {
    const j = await getJob(id);
    if (j && ACTIVE.includes(j.status)) await setStatus(id, 'cancelled');
  }
}

export const isBusy = (id) => controllers.has(id);

/** Al arrancar: trabajos que quedaron a medias se marcan como fallidos. */
export async function recoverInterrupted(list) {
  for (const j of list) if (ACTIVE.includes(j.status)) await setStatus(j.id, 'failed', { error: 'Interrumpido por reinicio del servidor' });
}

// ---------------------------------------------------------------- maquetado automático
// Tras cada edición se re-maqueta el PDF (agrupando ediciones seguidas) y solo se
// regeneran las vistas de las páginas tocadas. La verificación completa queda pendiente.
const pendingRender = new Map(); // id -> { pages: Set, timer, waiting }
const AUTO_RENDER_DELAY_MS = 1200;

export function scheduleRender(id, pages = []) {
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
