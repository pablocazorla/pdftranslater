/** Textos traducibles del IR (los que el análisis marcó para traducir, más los forzados a mano,
 *  sin los eliminados a mano). */
export function translatableUnits(ir, translations = {}) {
  const out = [];
  for (const p of ir.pages) {
    for (const u of p.units) {
      if (translations[u.id]?.deleted) continue;
      if (!u.translate && !translations[u.id]?.force_translate) continue;
      out.push(u);
    }
  }
  return out;
}
