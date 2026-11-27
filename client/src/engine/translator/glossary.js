import base from '../../../../glossaries/boardgames-es.json';
import { del, get, put } from '../db.js';

// Glosario único: juegos de mesa, inglés → español. El original viene con la aplicación;
// si el usuario lo edita, su versión se guarda en este navegador.
export const GLOSSARY_ID = 'boardgames-es';
const KEY = 'glossary';

export async function getGlossary() {
  const saved = await get('settings', KEY);
  return normalizeGlossary({ ...(saved || base), id: GLOSSARY_ID });
}

export async function saveGlossary(data) {
  const clean = normalizeGlossary({ ...data, id: GLOSSARY_ID, name: data?.name || 'Juegos de mesa (base, español)' });
  await put('settings', KEY, clean);
  return clean;
}

/** Vuelve al glosario que trae la aplicación. */
export async function resetGlossary() {
  await del('settings', KEY);
  return getGlossary();
}

export function normalizeGlossary(g) {
  const entries = (Array.isArray(g.entries) ? g.entries : [])
    .filter((e) => e && typeof e.term === 'string' && e.term.trim() && typeof e.target === 'string')
    .map((e) => ({
      term: e.term.trim(),
      target: e.target.trim(),
      ...(e.termPlural ? { termPlural: String(e.termPlural).trim() } : {}),
      ...(e.targetPlural ? { targetPlural: String(e.targetPlural).trim() } : {}),
      ...(Array.isArray(e.forbid) && e.forbid.length ? { forbid: e.forbid.map(String).filter(Boolean) } : {}),
      ...(e.note ? { note: String(e.note) } : {}),
      ...(e.caseSensitive ? { caseSensitive: true } : {}),
    }));
  return {
    id: g.id,
    name: g.name || g.id,
    source: 'en',
    target: 'es',
    description: g.description || '',
    keep: Array.isArray(g.keep) ? g.keep.map(String).filter(Boolean) : [],
    entries,
  };
}

/** Glosario listo para usar (si algo falla, uno vacío). */
export async function loadGlossary() {
  try {
    return await getGlossary();
  } catch {
    return { entries: [], keep: [] };
  }
}

const norm = (s) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function termRegex(e) {
  const forms = [e.term, e.termPlural || `${e.term}s`].map(esc);
  // caseSensitive: nombres propios del juego (p. ej. la acción "Move") que no deben
  // confundirse con el verbo común "move".
  return new RegExp(`\\b(${forms.join('|')})\\b`, e.caseSensitive ? '' : 'i');
}

/** Entradas del glosario que aparecen en un texto fuente. */
export function relevantEntries(glossary, text) {
  return glossary.entries.filter((e) => termRegex(e).test(text));
}

/**
 * Comprueba el uso del glosario. Tolera flexión (género/número) comparando la raíz
 * de la primera palabra del término destino; detecta formas prohibidas.
 * @returns {string[]} lista de problemas
 */
export function checkGlossary(glossary, source, translation) {
  const problems = [];
  const t = norm(translation);
  for (const e of relevantEntries(glossary, source)) {
    const first = norm(e.target).split(/\s+/)[0];
    const stem = first.length > 5 ? first.slice(0, first.length - 2) : first.slice(0, Math.max(3, first.length - 1));
    if (stem && !t.includes(stem)) problems.push(`"${e.term}" debe traducirse como "${e.target}"`);
    for (const f of e.forbid || []) {
      if (new RegExp(`\\b${esc(norm(f))}\\b`).test(t)) problems.push(`no uses "${f}" para "${e.term}" (usa "${e.target}")`);
    }
  }
  return problems;
}
