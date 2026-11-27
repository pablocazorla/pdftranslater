import path from 'node:path';
import { runPython } from './pythonRunner.js';
import { exists, jobPath, readJson } from './store.js';

const inflight = new Map();
export const DPIS = [60, 80, 110, 150, 200];
export const VIEW_DPIS = '60,110';

/** Devuelve la ruta de un PNG de previsualización, generándolo si hace falta. */
export async function previewFile(id, variant, page, dpi) {
  const rel = path.join('previews', variant, `p${page}@${dpi}.png`);
  const file = jobPath(id, rel);
  if (exists(file)) return file;
  // Se generan todas las páginas de esa variante/resolución en un solo proceso
  const key = `${id}:${variant}:${dpi}`;
  if (!inflight.has(key)) {
    inflight.set(
      key,
      runPython('preview', ['--job', jobPath(id), '--variant', variant, '--dpi', String(dpi)], { timeoutMs: 300_000 }).finally(() => inflight.delete(key)),
    );
  }
  await inflight.get(key);
  return file;
}

/** Genera de antemano las vistas usadas por la interfaz (miniaturas y página).
 * @param {number[]} [pages] solo estas páginas (por defecto, todas) */
export function warmPreviews(id, variant, opts = {}, pages = null) {
  const key = `${id}:${variant}:warm`;
  const pageArgs = pages?.length ? ['--pages', pages.join(',')] : [];
  const p = runPython('preview', ['--job', jobPath(id), '--variant', variant, '--dpi', VIEW_DPIS, ...pageArgs], { timeoutMs: 300_000, ...opts });
  inflight.set(`${id}:${variant}:60`, p);
  inflight.set(`${id}:${variant}:110`, p);
  return p.finally(() => {
    inflight.delete(`${id}:${variant}:60`);
    inflight.delete(`${id}:${variant}:110`);
    inflight.delete(key);
  });
}

/** Vista combinada de unidades para la UI. */
export async function unitsView(id, page) {
  const ir = await readJson(jobPath(id, 'ir.json'));
  if (!ir) return { pages: [], units: [] };
  const tr = (await readJson(jobPath(id, 'translations.json'))) || { units: {}, overrides: {} };
  const rep = (await readJson(jobPath(id, 'render_report.json'))) || { units: {} };
  const qa = (await readJson(jobPath(id, 'qa_report.json'))) || { issues: [] };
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
        notes: t?.notes || [],
        previous: t?.previous || null,
        override: tr.overrides?.[u.id] || null,
        style: { size: u.style.size, align: u.style.align, color: u.style.color, font: u.style.font, role: u.style.role, bold: u.style.bold, italic: u.style.italic },
        fit: r ? { status: r.status, fontScale: r.font_scale, lines: r.lines, needsShorten: r.needs_shorten, targetChars: r.target_chars, warnings: r.warnings || [], offset: r.offset || [0, 0] } : null,
        issues: issuesByUnit[u.id] || [],
      });
    }
  }
  return {
    pages: ir.pages.map((p) => ({ index: p.index, width: p.width, height: p.height })),
    units,
  };
}
