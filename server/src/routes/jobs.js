import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { config, TARGET_LANG } from '../config.js';
import { subscribe } from '../services/events.js';
import * as jm from '../services/jobManager.js';
import { deleteJob, exists, getJob, jobPath, listJobs, newId, readJson, updateJob, withLock, writeJson } from '../services/store.js';
import { runPython } from '../services/pythonRunner.js';
import { exportExchange, importExchange } from '../services/exchange.js';
import { DPIS, previewFile, unitsView } from '../services/views.js';

const loadTranslations = async (id) => (await readJson(jobPath(id, 'translations.json'))) || { units: {}, overrides: {} };
const httpError = (code, msg) => Object.assign(new Error(msg), { statusCode: code });

async function mustJob(id) {
  const j = await getJob(id);
  if (!j) throw httpError(404, 'Trabajo no encontrado');
  return j;
}

/** Detección rápida de PDF cifrado (busca /Encrypt en el trailer o diccionario xref). */
async function looksEncrypted(file) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    return buf.toString('latin1').includes('/Encrypt');
  } finally {
    await fh.close();
  }
}

export default async function jobsRoutes(app) {
  app.get('/api/jobs', async () => (await listJobs()).slice(0, 100));

  app.post('/api/jobs', async (req, reply) => {
    const id = newId();
    const dir = jobPath(id);
    await fsp.mkdir(dir, { recursive: true });
    let filename = null;
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file' && part.fieldname === 'file') {
          filename = path.basename(part.filename || 'documento.pdf').replace(/[^\w.\- ()áéíóúñÁÉÍÓÚÑ]/g, '_').slice(0, 150);
          await pipeline(part.file, fs.createWriteStream(path.join(dir, 'input.pdf')));
          if (part.file.truncated) throw httpError(413, `El archivo supera el máximo de ${config.maxUploadMb} MB`);
        }
      }
      if (!filename) throw httpError(400, 'Falta el archivo PDF');
      const head = Buffer.alloc(5);
      const fh = await fsp.open(path.join(dir, 'input.pdf'), 'r');
      await fh.read(head, 0, 5, 0);
      await fh.close();
      if (head.toString('latin1') !== '%PDF-') throw httpError(400, 'El archivo no es un PDF válido');
      if (await looksEncrypted(path.join(dir, 'input.pdf'))) throw httpError(400, 'El PDF está cifrado o protegido con contraseña; no se puede procesar');
      const now = new Date().toISOString();
      const job = { id, filename, createdAt: now, updatedAt: now, status: 'queued', progress: { stage: 'queued', pct: 0, msg: '' }, warnings: [] };
      await writeJson(jobPath(id, 'job.json'), job);
      jm.startPipeline(id);
      return reply.code(201).send(job);
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true });
      throw e;
    }
  });

  app.get('/api/jobs/:id', async (req) => mustJob(req.params.id));

  app.delete('/api/jobs/:id', async (req, reply) => {
    await mustJob(req.params.id);
    await jm.cancel(req.params.id);
    await deleteJob(req.params.id);
    return reply.code(204).send();
  });

  app.post('/api/jobs/:id/cancel', async (req) => {
    await mustJob(req.params.id);
    await jm.cancel(req.params.id);
    return { ok: true };
  });

  // Server-Sent Events con el estado y el progreso del trabajo
  app.get('/api/jobs/:id/events', async (req, reply) => {
    const job = await mustJob(req.params.id);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    send('job', job);
    const unsub = subscribe(req.params.id, (ev) => send(ev.type, ev.data));
    const hb = setInterval(() => res.write(': ping\n\n'), 15000);
    req.raw.on('close', () => {
      clearInterval(hb);
      unsub();
    });
  });

  app.get('/api/jobs/:id/units', async (req) => {
    await mustJob(req.params.id);
    const page = req.query.page ? Number(req.query.page) : null;
    return unitsView(req.params.id, page);
  });

  app.patch('/api/jobs/:id/units/:uid', async (req) => {
    const { id, uid } = req.params;
    const job = await mustJob(id);
    // Se puede editar mientras se maqueta o verifica; no mientras se analiza o traduce
    if (['queued', 'analyzing'].includes(job.status)) throw httpError(409, 'El PDF se está analizando; espera a que termine');
    if (!/^p\d+-u\d+$/.test(uid)) throw httpError(400, 'Unidad inválida');
    const ir = await readJson(jobPath(id, 'ir.json'));
    const unit = ir?.pages.flatMap((p) => p.units).find((u) => u.id === uid);
    if (!unit) throw httpError(404, 'Unidad no encontrada');
    return withLock(`tr:${id}`, () => patchUnit(id, job, unit, uid, req.body || {}));
  });

  async function patchUnit(id, job, unit, uid, b) {
    const doc = await loadTranslations(id);
    doc.units ||= {};
    doc.overrides ||= {};
    const cur = doc.units[uid] || {};
    if (typeof b.text === 'string') {
      doc.units[uid] = { ...cur, text: b.text, status: 'edited', previous: cur.text ?? null };
    }
    if (b.keep === true) doc.units[uid] = { ...doc.units[uid], text: unit.source_text, status: 'keep' };
    if (b.keep === false) {
      const u = { ...doc.units[uid] };
      if (u.status === 'keep') u.status = 'edited';
      if (!unit.translate) u.force_translate = true;
      if (!u.text || u.text === unit.source_text) u.text = unit.source_text;
      doc.units[uid] = u;
    }
    if (b.override !== undefined) {
      const o = b.override || {};
      const clean = {};
      if (o.size && Number(o.size) > 2 && Number(o.size) < 200) clean.size = Number(o.size);
      if (['left', 'center', 'right', 'justify'].includes(o.align)) clean.align = o.align;
      if (/^#[0-9A-Fa-f]{6}$/.test(o.color || '')) clean.color = o.color.toUpperCase();
      if (typeof o.font === 'string' && o.font.length < 80) clean.font = o.font;
      // desplazamiento manual de la caja, en puntos (limitado a ±2000 pt)
      for (const k of ['dx', 'dy']) {
        const v = Number(o[k]);
        if (Number.isFinite(v) && Math.abs(v) >= 0.05 && Math.abs(v) <= 2000) clean[k] = Math.round(v * 10) / 10;
      }
      if (Object.keys(clean).length) doc.overrides[uid] = clean;
      else delete doc.overrides[uid];
    }
    if (b.restore === true && cur.previous) doc.units[uid] = { ...cur, text: cur.previous, previous: cur.text, status: 'edited' };
    await writeJson(jobPath(id, 'translations.json'), doc);
    if (job.renderedAt && b.autoRender !== false) {
      jm.scheduleRender(id, [unit.page]);
    } else {
      await updateJob(id, (j) => {
        j.dirty = true;
      });
    }
    return (await unitsView(id, unit.page)).units.find((u) => u.id === uid);
  }

  // ---- Intercambio por JSON con otra IA (copiar y pegar)
  app.get('/api/jobs/:id/exchange', async (req) => {
    await mustJob(req.params.id);
    return exportExchange(req.params.id, { onlyPending: req.query.onlyPending === '1', parts: req.query.parts && req.query.parts !== 'auto' ? Number(req.query.parts) : 'auto' });
  });

  app.get('/api/jobs/:id/exchange/download', async (req, reply) => {
    const job = await mustJob(req.params.id);
    const ex = await exportExchange(req.params.id, { onlyPending: req.query.onlyPending === '1', parts: 1 });
    if (!ex.parts.length) throw httpError(404, 'No hay textos para exportar');
    const stem = job.filename.replace(/\.pdf$/i, '');
    reply.header('Content-Disposition', `attachment; filename="textos.json"; filename*=UTF-8''${encodeURIComponent(`${stem}_textos.json`)}`);
    reply.type('application/json; charset=utf-8');
    return ex.parts[0].json;
  });

  app.post('/api/jobs/:id/exchange', async (req) => {
    const { id } = req.params;
    const job = await mustJob(id);
    if (['queued', 'analyzing'].includes(job.status)) throw httpError(409, 'Espera a que termine el análisis del PDF');
    const rep = await importExchange(id, req.body?.json, { overwriteEdited: req.body?.overwriteEdited !== false });
    if (rep.applied) {
      if (jm.isBusy(id)) jm.scheduleRender(id, rep.pages);
      else jm.renderAfterImport(id, rep.pages);
    }
    return rep;
  });

  // Mide cómo cabe un texto en su caja (para la edición manual, sin generar el PDF)
  app.post('/api/jobs/:id/units/:uid/fit', async (req) => {
    const { id, uid } = req.params;
    await mustJob(id);
    if (!/^p\d+-u\d+$/.test(uid)) throw httpError(400, 'Unidad inválida');
    const text = String(req.body?.text ?? '').replace(/\n/g, '<br>').slice(0, 5000);
    const override = req.body?.override || undefined;
    const res = await runPython('fit', ['--job', jobPath(id)], { input: { items: [{ id: uid, text, override }] }, timeoutMs: 30_000 });
    const r = res.units?.[uid];
    if (!r) return { status: 'skipped' };
    return { status: r.status, fontScale: r.font_scale, size: r.size, lines: r.lines, needsShorten: r.needs_shorten, targetChars: r.target_chars, chars: r.chars };
  });

  app.post('/api/jobs/:id/render', async (req, reply) => {
    const { id } = req.params;
    await mustJob(id);
    if (jm.isBusy(id)) throw httpError(409, 'El trabajo ya está en proceso');
    if (!(await readJson(jobPath(id, 'ir.json')))) throw httpError(409, 'El PDF aún no se ha analizado');
    await updateJob(id, (j) => {
      j.dirty = false;
    });
    jm.rerender(id, { ocr: Boolean(req.body?.ocr) });
    return reply.code(202).send({ ok: true });
  });

  app.get('/api/jobs/:id/pages/:n/preview', async (req, reply) => {
    const { id } = req.params;
    const job = await mustJob(id);
    const n = Number(req.params.n);
    const variant = req.query.variant === 'orig' ? 'orig' : 'out';
    const dpi = DPIS.includes(Number(req.query.dpi)) ? Number(req.query.dpi) : 80;
    if (!Number.isInteger(n) || n < 1 || (job.pages && n > job.pages)) throw httpError(400, 'Página inválida');
    if (variant === 'out' && !exists(jobPath(id, 'out.pdf'))) throw httpError(404, 'Aún no hay PDF traducido');
    const file = await previewFile(id, variant, n, dpi);
    const stat = await fsp.stat(file);
    reply.header('Cache-Control', 'no-cache');
    reply.header('ETag', `"${stat.mtimeMs.toString(36)}-${stat.size}"`);
    if (req.headers['if-none-match'] === `"${stat.mtimeMs.toString(36)}-${stat.size}"`) return reply.code(304).send();
    reply.type('image/png');
    return reply.send(fs.createReadStream(file));
  });

  app.get('/api/jobs/:id/download', async (req, reply) => {
    const { id } = req.params;
    const job = await mustJob(id);
    const file = jobPath(id, req.query.original ? 'input.pdf' : 'out.pdf');
    if (!exists(file)) throw httpError(404, 'El PDF traducido aún no está listo');
    const stem = job.filename.replace(/\.pdf$/i, '');
    const name = req.query.original ? job.filename : `${stem}_${TARGET_LANG}.pdf`;
    reply.header('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.type('application/pdf');
    return reply.send(fs.createReadStream(file));
  });

  app.get('/api/jobs/:id/report', async (req) => {
    await mustJob(req.params.id);
    const qa = await readJson(jobPath(req.params.id, 'qa_report.json'));
    const render = await readJson(jobPath(req.params.id, 'render_report.json'));
    return { qa: qa || null, render: render ? { summary: render.summary } : null };
  });

}
