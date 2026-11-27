import { beforeEach, describe, expect, it, vi } from 'vitest';

// Almacenamiento simulado en memoria (en el navegador es IndexedDB).
const files = new Map();
vi.mock('../src/engine/db.js', () => ({
  readJson: async (id, rel) => (files.has(`${id}/${rel}`) ? JSON.parse(files.get(`${id}/${rel}`)) : undefined),
  writeJson: async (id, rel, data) => void files.set(`${id}/${rel}`, JSON.stringify(data)),
  get: async () => undefined,
  put: async () => {},
  del: async () => {},
}));
vi.mock('../src/engine/store.js', () => ({
  getJob: async (id) => ({ id, filename: 'demo.pdf' }),
  withLock: async (_k, fn) => fn(),
}));

const { exportExchange, importExchange } = await import('../src/engine/exchange.js');

const unit = (page, n, source, extra = {}) => ({
  id: `p${page}-u${String(n).padStart(2, '0')}`,
  page,
  translate: true,
  source_text: source,
  plain_text: source.replace(/<[^>]+>|⟦a\d+⟧/g, ''),
  max_chars: 200,
  ...extra,
});
const IR = {
  pages: [
    { index: 1, units: [unit(1, 1, 'Rulebook'), unit(1, 2, '2026', { translate: false })] },
    { index: 2, units: [unit(2, 1, '<b>1.</b> Place 2 knights ⟦a1⟧ here.'), unit(2, 2, 'Take a village.')] },
  ],
};

beforeEach(() => {
  files.clear();
  files.set('j/ir.json', JSON.stringify(IR));
  files.set('j/translations.json', JSON.stringify({ units: {}, overrides: {} }));
});

describe('intercambio JSON', () => {
  it('exporta solo los textos traducibles con ids cortos', async () => {
    const ex = await exportExchange('j');
    expect(ex.total).toBe(3);
    expect(ex.parts).toHaveLength(1);
    expect(JSON.parse(ex.parts[0].json)).toEqual({ '1.1': 'Rulebook', '2.1': '<b>1.</b> Place 2 knights ⟦a1⟧ here.', '2.2': 'Take a village.' });
    expect(ex.parts[0].prompt).toContain('español latinoamericano');
  });

  it('importa una respuesta cortada, valida y marca las páginas', async () => {
    const cut = '```json\n{"1.1":"Reglamento","2.1":"<b>1.</b> Coloca 2 caballeros aquí.","2.2":"Toma una al';
    const rep = await importExchange('j', cut);
    expect(rep.truncated).toBe(true);
    expect(rep.applied).toBe(2);
    expect(rep.pages).toEqual([1, 2]);
    expect(rep.errors[0].key).toBe('2.1'); // falta el marcador ⟦a1⟧
    expect(rep.pending).toBe(1);
    const tr = JSON.parse(files.get('j/translations.json'));
    expect(tr.units['p1-u01']).toMatchObject({ text: 'Reglamento', status: 'imported' });
    expect(tr.units['p2-u01'].status).toBe('needs_review');
  });

  it('informa claves desconocidas y textos que no se traducen', async () => {
    const rep = await importExchange('j', '{"1.2":"2026","9.9":"x"}');
    expect(rep.notTranslatable).toEqual(['1.2']);
    expect(rep.unknown).toEqual(['9.9']);
    expect(rep.applied).toBe(0);
  });

  it('exporta solo los pendientes', async () => {
    await importExchange('j', '{"1.1":"Reglamento"}');
    const ex = await exportExchange('j', { onlyPending: true });
    expect(Object.keys(JSON.parse(ex.parts[0].json))).toEqual(['2.1', '2.2']);
    expect(ex.translated).toBe(1);
  });

  it('no exporta ni cuenta los textos eliminados', async () => {
    files.set('j/translations.json', JSON.stringify({ units: { 'p2-u02': { deleted: true } }, overrides: {} }));
    const ex = await exportExchange('j');
    expect(ex.total).toBe(2);
    expect(Object.keys(JSON.parse(ex.parts[0].json))).toEqual(['1.1', '2.1']);
    const rep = await importExchange('j', '{"2.2":"Toma una aldea."}');
    expect(rep.applied).toBe(0);
    expect(rep.notTranslatable).toEqual(['2.2']);
  });
});
