import { checkGlossary } from './glossary.js';

const count = (s, re) => (s.match(re) || []).length;
const markers = (s) => (s.match(/⟦a\d+⟧/g) || []).sort();
const numbers = (s) =>
  (s.replace(/⟦a\d+⟧/g, ' ').match(/\d+/g) || []).sort();

export const plainLength = (s) => s.replace(/<[^>]+>|⟦a\d+⟧/g, '').replace(/&lt;|&gt;/g, 'x').length;

/**
 * Valida una traducción frente al original.
 * @returns {{errors: string[], warnings: string[]}} errores = reintentar; avisos = revisar
 */
export function validateTranslation(unit, text, glossary) {
  const errors = [];
  const warnings = [];
  const src = unit.source_text;
  if (typeof text !== 'string' || !text.trim()) {
    errors.push('traducción vacía');
    return { errors, warnings };
  }
  const ms = markers(src);
  const mt = markers(text);
  if (ms.join() !== mt.join()) errors.push(`los marcadores deben ser exactamente ${ms.join(' ') || '(ninguno)'} (cada uno una vez)`);
  for (const tag of ['b', 'i']) {
    const o = count(text, new RegExp(`<${tag}>`, 'g'));
    const c = count(text, new RegExp(`</${tag}>`, 'g'));
    if (o !== c) errors.push(`etiquetas <${tag}> desbalanceadas`);
  }
  if (count(src, /<br>/g) !== count(text, /<br\s*\/?>/g)) errors.push(`debe haber exactamente ${count(src, /<br>/g)} <br>`);
  if (/<(?!\/?(b|i|br)\b)[a-z]/i.test(text)) errors.push('solo se permiten las etiquetas <b>, <i> y <br>');
  const ns = numbers(src);
  const nt = numbers(text);
  const missing = ns.filter((n) => {
    const i = nt.indexOf(n);
    if (i >= 0) {
      nt.splice(i, 1);
      return false;
    }
    return true;
  });
  if (missing.length) errors.push(`faltan los números: ${[...new Set(missing)].join(', ')}`);
  if (glossary) {
    const g = checkGlossary(glossary, unit.plain_text || src, text);
    if (g.length) warnings.push(...g.map((x) => `glosario: ${x}`));
  }
  const max = unit.max_chars;
  if (max && plainLength(text) > max * 1.25) warnings.push(`larga: ${plainLength(text)} caracteres (objetivo ≤ ${max})`);
  return { errors, warnings };
}
