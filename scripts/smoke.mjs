// Prueba de humo E2E contra la API, con el servidor en marcha:
// sube el PDF, exporta el JSON, importa las traducciones de referencia y descarga el PDF.
// Uso: node scripts/smoke.mjs [url] [pdf] [traducciones.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = process.argv[2] || 'http://127.0.0.1:3001';
const pdf = process.argv[3] || path.join(root, 'tests/fixtures/barony.pdf');
const refFile = process.argv[4] || path.join(root, 'tests/fixtures/barony.es-419.translations.json');

const getJson = async (url, init) => {
  const r = await fetch(`${base}${url}`, init);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || r.status);
  return d;
};
const waitDone = async (id, after = null) => {
  for (;;) {
    await new Promise((s) => setTimeout(s, 1000));
    const j = await getJson(`/api/jobs/${id}`);
    process.stdout.write(`\r${j.status} ${j.progress?.pct ?? ''}%   `);
    if (j.status === 'failed') throw new Error(j.error);
    if (j.status === 'done' && j.renderedAt !== after) return j;
  }
};

const t0 = Date.now();
const fd = new FormData();
fd.append('file', new Blob([fs.readFileSync(pdf)], { type: 'application/pdf' }), path.basename(pdf));
const job = await getJson('/api/jobs', { method: 'POST', body: fd });
console.log('trabajo', job.id);
let j = await waitDone(job.id);
const ex = await getJson(`/api/jobs/${job.id}/exchange`);
console.log(`\n${ex.total} textos en ${ex.parts.length} parte(s); envío ${ex.parts[0].prompt.length + ex.parts[0].chars} caracteres`);
// "respuesta de la IA" con las traducciones de referencia
const ref = fs.existsSync(refFile) ? JSON.parse(fs.readFileSync(refFile, 'utf8')).units : {};
const toLong = (k) => `p${k.split('.')[0]}-u${k.split('.')[1].padStart(2, '0')}`;
for (const part of ex.parts) {
  const req = JSON.parse(part.json);
  const answer = Object.fromEntries(Object.entries(req).map(([k, en]) => [k, ref[toLong(k)]?.text?.replace(/&gt;/g, '>') || en]));
  const rep = await getJson(`/api/jobs/${job.id}/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ json: JSON.stringify(answer) }) });
  console.log(`parte ${part.index}: ${rep.applied} aplicadas, ${rep.errors.length} con problemas`);
}
j = await waitDone(job.id, j.renderedAt);
const out = Buffer.from(await (await fetch(`${base}/api/jobs/${job.id}/download`)).arrayBuffer());
console.log(`\nlisto en ${((Date.now() - t0) / 1000).toFixed(1)} s; PDF ${out.length} bytes`);
console.log('maquetado', JSON.stringify(j.renderSummary));
