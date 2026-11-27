import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdftr-test-'));
process.env.DATA_DIR = tmp;
process.env.QA_OCR = 'false';
const { buildApp } = await import('../src/index.js');
const FIXTURE = path.resolve(import.meta.dirname, '../../tests/fixtures/barony.pdf');
const REF = path.resolve(import.meta.dirname, '../../tests/fixtures/barony.es-419.translations.json');

function multipart(fileBuf, filename) {
  const boundary = '----pdftrtest' + Date.now();
  const parts = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`),
    fileBuf,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

let app;
beforeAll(async () => {
  app = await buildApp({ logger: false });
});
afterAll(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((s) => setTimeout(s, ms));
const waitFor = async (id, states, ms = 120000) => {
  const t0 = Date.now();
  for (;;) {
    const j = (await app.inject(`/api/jobs/${id}`)).json();
    if (states.includes(j.status)) return j;
    if (Date.now() - t0 > ms) throw new Error('timeout ' + j.status);
    await sleep(400);
  }
};
/** Espera a que termine un re-maquetado posterior a `since`. */
const waitRendered = async (id, since, ms = 60000) => {
  const t0 = Date.now();
  for (;;) {
    const j = (await app.inject(`/api/jobs/${id}`)).json();
    if (j.renderedAt !== since && j.status === 'done') return j;
    if (Date.now() - t0 > ms) throw new Error('no se re-maquetó');
    await sleep(400);
  }
};

/** Respuesta "de la IA" construida con las traducciones reales de Barony. */
function aiAnswer(requestJson) {
  const ref = JSON.parse(fs.readFileSync(REF, 'utf8')).units;
  const toLong = (k) => {
    const [p, u] = k.split('.');
    return `p${p}-u${String(u).padStart(2, '0')}`;
  };
  return Object.fromEntries(Object.entries(requestJson).map(([k, en]) => [k, ref[toLong(k)]?.status === 'keep' ? en : (ref[toLong(k)]?.text || '').replace(/&gt;/g, '>')]));
}

describe('API', () => {
  it('health', async () => {
    const r = await app.inject('/api/health');
    expect(r.statusCode).toBe(200);
    expect(r.json().python.pymupdf).toBeTruthy();
  });

  it('rechaza archivos que no son PDF', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/jobs', ...multipart(Buffer.from('hola'), 'a.pdf') });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/no es un PDF/);
  });

  it('rechaza PDFs cifrados', async () => {
    const fake = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<</Root 1 0 R/Encrypt 2 0 R>>\n%%EOF');
    const r = await app.inject({ method: 'POST', url: '/api/jobs', ...multipart(fake, 'c.pdf') });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/cifrado/);
  });

  it('glosario único: leer y guardar', async () => {
    const g = (await app.inject('/api/glossary')).json();
    expect(g.id).toBe('boardgames-es');
    expect(g.entries.length).toBeGreaterThan(10);
    const r = await app.inject({ method: 'PUT', url: '/api/glossary', payload: g });
    expect(r.statusCode).toBe(200);
  });

  it('flujo completo con barony.pdf: JSON (también cortado), edición, mover y descarga', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/jobs', ...multipart(fs.readFileSync(FIXTURE), 'barony.pdf') });
    expect(r.statusCode).toBe(201);
    const id = r.json().id;
    const j = await waitFor(id, ['done', 'failed']);
    expect(j.error ?? null).toBe(null);
    expect(j.status).toBe('done');
    expect(j.qaSummary.art_diff_ratio).toBeLessThan(0.005);

    // --- exportar: Barony cabe en una sola parte
    const ex = (await app.inject(`/api/jobs/${id}/exchange`)).json();
    expect(ex.total).toBeGreaterThan(200);
    expect(ex.autoParts).toBe(1);
    const req = JSON.parse(ex.parts[0].json);
    expect(Object.keys(req)).toHaveLength(ex.total);
    expect(req['2.6']).toBe('Goal of the Game');
    expect(ex.parts[0].prompt).toMatch(/español latinoamericano/);
    expect(ex.parts[0].prompt).toMatch(/de "tú"/);
    // glosario filtrado: solo los términos que aparecen
    const g = (await app.inject('/api/glossary')).json();
    expect((ex.parts[0].prompt.match(/^- .+ → /gm) || []).length).toBeLessThan(g.entries.length);
    const ex3 = (await app.inject(`/api/jobs/${id}/exchange?parts=3`)).json();
    expect(ex3.parts).toHaveLength(3);
    expect(ex3.parts.reduce((a, p) => a + p.count, 0)).toBe(ex.total);

    // --- respuesta cortada a mitad: se rescatan las completas
    const answer = aiAnswer(req);
    const full = JSON.stringify(answer);
    const imp1 = (await app.inject({ method: 'POST', url: `/api/jobs/${id}/exchange`, payload: { json: 'Aquí tienes:\n```json\n' + full.slice(0, Math.floor(full.length * 0.55)) } })).json();
    expect(imp1.truncated).toBe(true);
    expect(imp1.applied).toBeGreaterThan(100);
    await sleep(300);
    await waitFor(id, ['done']);

    // --- solo pendientes → completar
    const rest = (await app.inject(`/api/jobs/${id}/exchange?onlyPending=1`)).json();
    expect(rest.exported).toBe(imp1.pending);
    const restAnswer = Object.fromEntries(Object.keys(JSON.parse(rest.parts[0].json)).map((k) => [k, answer[k]]));
    const imp2 = (await app.inject({ method: 'POST', url: `/api/jobs/${id}/exchange`, payload: { json: JSON.stringify(restAnswer, null, 2) } })).json();
    expect(imp2.errors).toEqual([]);
    expect(imp2.translated).toBe(ex.total);
    await sleep(300);
    let done = await waitFor(id, ['done']);
    expect(done.renderSummary.overflow).toBe(0);
    const u7 = (await app.inject(`/api/jobs/${id}/units?page=7`)).json().units.find((x) => x.id === 'p7-u10');
    expect(u7.text).toMatch(/Vizconde/);

    // --- formato anterior y basura
    const legacy = { texts: [{ id: 'p2-u06', english_text: 'Goal of the Game', spanish_text: 'Objetivo del juego' }, { id: 'zz', english_text: 'x', spanish_text: 'y' }] };
    const imp3 = (await app.inject({ method: 'POST', url: `/api/jobs/${id}/exchange`, payload: { json: JSON.stringify(legacy) } })).json();
    expect(imp3.format).toBe('legacy');
    expect(imp3.unknown).toEqual(['zz']);
    expect((await app.inject({ method: 'POST', url: `/api/jobs/${id}/exchange`, payload: { json: 'nada' } })).statusCode).toBe(400);
    await sleep(300);
    done = await waitFor(id, ['done']);

    // --- medición en vivo
    const ok = (await app.inject({ method: 'POST', url: `/api/jobs/${id}/units/p2-u06/fit`, payload: { text: 'Objetivo del juego' } })).json();
    expect(['ok', 'tight']).toContain(ok.status);
    const long = (await app.inject({ method: 'POST', url: `/api/jobs/${id}/units/p2-u13/fit`, payload: { text: 'un tablero de puntuación enormemente largo '.repeat(8) } })).json();
    expect(['shrunk', 'overflow']).toContain(long.status);

    // --- editar un texto y moverlo: se re-maqueta solo esa página
    const before = done.renderedAt;
    const p = await app.inject({ method: 'PATCH', url: `/api/jobs/${id}/units/p2-u06`, payload: { text: 'Meta del juego', override: { dx: 20, dy: -5 } } });
    expect(p.statusCode).toBe(200);
    const after = await waitRendered(id, before);
    expect(after.renderedPages).toEqual([2]);
    expect(after.qaStale).toBe(true);
    const u2 = (await app.inject(`/api/jobs/${id}/units?page=2`)).json().units.find((u) => u.id === 'p2-u06');
    expect(u2.text).toBe('Meta del juego');
    expect(u2.override).toEqual({ dx: 20, dy: -5 });
    expect(u2.fit.offset).toEqual([20, -5]);

    // --- vistas y descarga
    const prev = await app.inject(`/api/jobs/${id}/pages/2/preview?variant=out&dpi=60`);
    expect(prev.statusCode).toBe(200);
    expect(prev.headers['content-type']).toBe('image/png');
    const dl = await app.inject(`/api/jobs/${id}/download`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/barony_es-419\.pdf/);
    expect(dl.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  }, 300000);
});
