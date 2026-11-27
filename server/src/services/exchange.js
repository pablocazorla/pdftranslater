/**
 * Intercambio por JSON con cualquier IA (Claude, ChatGPT, Gemini…).
 *
 * Formato compacto (v2):
 *   Envío:     {"4.1":"<b>1.</b> Take 9 random terrain tiles…","4.2":"…"}
 *   Respuesta: {"4.1":"<b>1.</b> Toma 9 losetas de terreno…","4.2":"…"}
 * La clave "4.1" es página 4, texto 1 (id interno p4-u01). La IA devuelve solo la
 * traducción, sin repetir el inglés: la respuesta ocupa menos de la mitad que antes.
 *
 * La importación también acepta el formato anterior {"texts":[{id, english_text, spanish_text}]}
 * y rescata las traducciones completas de una respuesta cortada.
 */
import { TARGET_LANG, TARGET_LANG_NAME } from '../config.js';
import { getJob, jobPath, readJson, withLock, writeJson } from './store.js';
import { loadGlossary, relevantEntries } from './translator/glossary.js';
import { translatableUnits } from './translator/units.js';
import { validateTranslation } from './translator/validate.js';

/** Tamaño de respuesta que cabe con holgura en una sola respuesta de chat (~11 000 tokens). */
export const SAFE_RESPONSE_CHARS = 36_000;
export const MAX_PARTS = 12;

// ------------------------------------------------------------------ ids
/** p4-u02 → "4.2" */
export const shortId = (id) => {
  const m = /^p(\d+)-u(\d+)$/.exec(id);
  return m ? `${Number(m[1])}.${Number(m[2])}` : id;
};
/** "4.2" | "p4-u02" → p4-u02 */
export const longId = (key) => {
  const k = String(key ?? '').trim();
  const m = /^(\d+)\.(\d+)$/.exec(k);
  if (m) return `p${Number(m[1])}-u${String(Number(m[2])).padStart(2, '0')}`;
  return k;
};

// ------------------------------------------------------------------ texto
/** Texto tal como lo ve la IA: con < y > reales en lugar de entidades HTML. */
const toEnglish = (src) => src.replace(/&lt;/g, '<').replace(/&gt;/g, '>');
/** Vuelve a la representación interna: todo "<" que no abra una etiqueta permitida se escapa. */
const fromSpanish = (s) => s.replace(/<(?!\/?(?:b|i)>|br\s*\/?>)/gi, '&lt;').replace(/<br\s*\/?>/gi, '<br>');

/** Estimación del tamaño de la respuesta (el español ocupa ~15 % más; más claves y comillas). */
const estimateResponse = (list) => list.reduce((a, t) => a + Math.ceil(t.en.length * 1.15) + t.key.length + 6, 2);

// ------------------------------------------------------------------ prompt
export function buildPrompt({ glossary, title, part, parts, count }) {
  const lang = TARGET_LANG_NAME;
  const g = glossary?.entries?.length
    ? `\nGLOSARIO OBLIGATORIO (inglés → ${lang}). Usa siempre estos términos, adaptando género y número:\n${glossary.entries
        .map((e) => `- ${e.term}${e.termPlural ? ` / ${e.termPlural}` : ''} → ${e.target}${e.targetPlural ? ` / ${e.targetPlural}` : ''}${e.forbid?.length ? ` (nunca: ${e.forbid.join(', ')})` : ''}`)
        .join('\n')}\n`
    : '';
  const keep = glossary?.keep?.length ? `\nNO TRADUZCAS estos nombres propios (déjalos igual): ${glossary.keep.join(', ')}.\n` : '';
  const partNote = parts > 1 ? `\nEste mensaje es la parte ${part} de ${parts} del documento (${count} textos). Traduce solo los textos de esta parte.\n` : '';
  return `Eres un traductor profesional de reglamentos de juegos de mesa. Traduce del inglés al ${lang} (${TARGET_LANG}) los textos del reglamento "${title}".
${partNote}
CÓMO RESPONDER
- Recibirás un objeto JSON cuyas claves identifican cada texto ("4.1" = página 4, texto 1) y cuyos valores son los textos en inglés.
- Devuelve un objeto JSON con LAS MISMAS CLAVES, en el mismo orden, y como valor la traducción de cada texto. No repitas el inglés.
  Ejemplo: {"2.6":"Goal of the Game","2.7":"At the farthest reaches of the Empire…"} → {"2.6":"Objetivo del juego","2.7":"En los confines del Imperio…"}
- Responde SOLO con el JSON, en una sola línea o con el formato que prefieras, sin explicaciones antes ni después. Si tu interfaz lo permite, ponlo en un único bloque de código.
- No omitas claves. Si tu respuesta va a ser demasiado larga, termina igualmente el JSON con las claves que completaste.

REGLAS DE TRADUCCIÓN
1. Traduce de forma fiel y completa. No añadas ni omitas información, aunque el original tenga erratas.
2. Dirígete al jugador de "tú" (coloca, mueve, roba…), de forma coherente en todo el documento.
3. Conserva EXACTAMENTE las etiquetas <b>…</b>, <i>…</i> y <br> (negrita, cursiva y salto de línea), colocándolas alrededor de las palabras equivalentes. No inventes otras etiquetas.
4. Los marcadores ⟦a1⟧, ⟦a2⟧… son íconos o insignias gráficas que van dentro del texto. Copia cada uno exactamente una vez, en el lugar que le corresponda en la frase traducida.
5. Conserva todos los números, símbolos (+1, ≥15, #1), referencias de página ("p.5") y las letras que identifican acciones o diagramas (A, B, C…).
6. El texto traducido debe caber en el mismo espacio que el original: prefiere formulaciones naturales y concisas, sin perder reglas. Los títulos y rótulos breves deben quedar igual de breves.
7. Mantén el estilo de un reglamento publicado: claro, imperativo y coherente. Usa la misma traducción para el mismo término en todo el documento. En títulos, mayúscula solo en la primera palabra y en los nombres propios.
8. Si un texto no debe traducirse (nombre propio, marca, dirección web), devuélvelo igual que el original.
9. Usa la puntuación del idioma destino (¿…?, ¡…!). Para citar usa comillas «…»; si usas comillas dobles, escápalas como \\" para no romper el JSON.
${g}${keep}
JSON A TRADUCIR:`;
}

/** Glosario reducido a los términos y nombres propios que aparecen en esos textos. */
function glossaryFor(glossary, texts) {
  const joined = texts.join('\n');
  return {
    entries: relevantEntries(glossary, joined),
    keep: (glossary.keep || []).filter((k) => joined.includes(k)),
  };
}

// ------------------------------------------------------------------ exportar
async function loadContext(id) {
  const job = await getJob(id);
  const ir = await readJson(jobPath(id, 'ir.json'));
  if (!ir) throw Object.assign(new Error('El PDF aún no se ha analizado'), { statusCode: 409 });
  const tr = (await readJson(jobPath(id, 'translations.json'))) || { units: {}, overrides: {} };
  tr.units ||= {};
  tr.overrides ||= {};
  return { job, ir, tr };
}

/** Reparte en n partes de tamaño parecido (por caracteres), sin cortar a mitad de página si se puede. */
function split(list, n) {
  if (n <= 1) return [list];
  const total = estimateResponse(list);
  const chunks = [];
  let cur = [];
  let soFar = 2;
  for (let i = 0; i < list.length; i++) {
    cur.push(list[i]);
    soFar += estimateResponse([list[i]]) - 2;
    const target = (total / n) * (chunks.length + 1);
    const next = list[i + 1];
    const pageEnds = !next || next.page !== list[i].page;
    // corta al final de página si está cerca del objetivo; si no, al llegar al objetivo
    if (chunks.length < n - 1 && ((pageEnds && soFar >= target * 0.9) || soFar >= target * 1.1)) {
      chunks.push(cur);
      cur = [];
    }
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/**
 * @param {string} id
 * @param {{onlyPending?: boolean, parts?: number|'auto'}} opts
 */
export async function exportExchange(id, { onlyPending = false, parts = 'auto' } = {}) {
  const { job, ir, tr } = await loadContext(id);
  const all = translatableUnits(ir, tr.units);
  const done = (u) => tr.units[u.id]?.text && tr.units[u.id].status !== 'keep';
  const units = onlyPending ? all.filter((u) => !done(u)) : all;
  const list = units.map((u) => ({ key: shortId(u.id), en: toEnglish(u.source_text), page: u.page }));
  const estimate = estimateResponse(list);
  const autoParts = Math.max(1, Math.ceil(estimate / SAFE_RESPONSE_CHARS));
  const want = parts === 'auto' || !Number(parts) ? autoParts : Number(parts);
  const n = Math.max(1, Math.min(want, MAX_PARTS, list.length || 1));
  const chunks = list.length ? split(list, n) : [];
  const glossary = await loadGlossary();
  const out = chunks.map((chunk, i) => {
    const json = JSON.stringify(Object.fromEntries(chunk.map((t) => [t.key, t.en])));
    const prompt = buildPrompt({
      glossary: glossaryFor(glossary, chunk.map((t) => t.en)),
      title: job.filename,
      part: i + 1,
      parts: chunks.length,
      count: chunk.length,
    });
    return {
      index: i + 1,
      count: chunk.length,
      pages: [chunk[0].page, chunk[chunk.length - 1].page],
      chars: json.length,
      estimatedResponse: estimateResponse(chunk),
      json,
      prompt,
    };
  });
  return {
    total: all.length,
    translated: all.filter(done).length,
    exported: list.length,
    estimatedResponse: estimate,
    autoParts,
    safeResponseChars: SAFE_RESPONSE_CHARS,
    parts: out,
  };
}

// ------------------------------------------------------------------ leer la respuesta
/** Lee una cadena JSON que empieza en s[i] === '"'. Devuelve [valor, índice tras la comilla] o null. */
function readString(s, i) {
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') j += 2;
    else if (c === '"') {
      try {
        return [JSON.parse(s.slice(i, j + 1)), j + 1];
      } catch {
        return null;
      }
    } else j++;
  }
  return null; // sin cerrar: respuesta cortada
}

/**
 * Rescata los pares "clave":"valor" completos de un objeto JSON plano cortado.
 * @returns {{pairs: [string,string][], complete: boolean}}
 */
export function salvageObject(s) {
  const pairs = [];
  let i = s.indexOf('{');
  if (i < 0) return { pairs, complete: false };
  i++;
  const ws = () => {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
  };
  for (;;) {
    ws();
    if (s[i] === '}') return { pairs, complete: true };
    if (s[i] !== '"') return { pairs, complete: false };
    const k = readString(s, i);
    if (!k) return { pairs, complete: false };
    i = k[1];
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== ':') return { pairs, complete: false };
    i++;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '"') return { pairs, complete: false };
    const v = readString(s, i);
    if (!v) return { pairs, complete: false };
    pairs.push([k[0], v[0]]);
    i = v[1];
  }
}

/** Rescata los objetos {id, spanish_text} completos del formato anterior. */
function salvageLegacy(s) {
  const pairs = [];
  for (const m of s.matchAll(/\{[^{}]*\}/g)) {
    try {
      const o = JSON.parse(m[0]);
      if (o && o.id !== undefined) pairs.push([String(o.id), typeof o.spanish_text === 'string' ? o.spanish_text : '']);
    } catch {
      /* objeto incompleto */
    }
  }
  return pairs;
}

/**
 * Extrae las traducciones de lo que haya pegado el usuario: bloques ```json, texto alrededor,
 * formato nuevo o anterior, y respuestas cortadas (se rescata lo completo).
 * @returns {{pairs: [string,string][], truncated: boolean, format: 'map'|'legacy'}}
 */
export function parseLenient(raw) {
  const s = String(raw || '').trim();
  if (!s) throw Object.assign(new Error('Pega primero el JSON que te devolvió la IA.'), { statusCode: 400 });
  const blocks = [...s.matchAll(/```(?:json)?\s*([\s\S]*?)(?:```|$)/gi)].map((m) => m[1]);
  const candidates = [...blocks, s];
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) candidates.push(s.slice(a, b + 1));
  const fromObject = (obj) => {
    if (Array.isArray(obj)) obj = { texts: obj };
    if (obj && Array.isArray(obj.texts)) return { pairs: obj.texts.map((t) => [String(t?.id ?? ''), typeof t?.spanish_text === 'string' ? t.spanish_text : '']), format: 'legacy' };
    if (obj && typeof obj === 'object') {
      const pairs = Object.entries(obj).filter(([, v]) => typeof v === 'string');
      if (pairs.length) return { pairs, format: 'map' };
    }
    return null;
  };
  // 1) JSON completo y válido
  for (const c of candidates) {
    for (const v of [c, c.replace(/[“”]/g, '"').replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const r = fromObject(JSON.parse(v));
        if (r) return { ...r, truncated: false };
      } catch {
        /* siguiente candidato */
      }
    }
  }
  // 2) respuesta cortada: rescatar los pares completos
  const src = blocks.length ? blocks[blocks.length - 1] : s;
  if (/"texts"\s*:/.test(src)) {
    const pairs = salvageLegacy(src);
    if (pairs.length) return { pairs, truncated: true, format: 'legacy' };
  } else {
    const { pairs, complete } = salvageObject(src);
    if (pairs.length) return { pairs, truncated: !complete, format: 'map' };
  }
  throw Object.assign(
    new Error('No se pudo leer ninguna traducción. Comprueba que pegaste la respuesta de la IA completa (un objeto JSON como {"4.1":"…"}).'),
    { statusCode: 400 },
  );
}

/**
 * Aplica las traducciones pegadas.
 * @returns {Promise<object>} informe
 */
export async function importExchange(id, raw, { overwriteEdited = true } = {}) {
  const parsed = parseLenient(raw);
  return withLock(`tr:${id}`, async () => {
    const { ir, tr } = await loadContext(id);
    const glossary = await loadGlossary();
    const units = new Map(translatableUnits(ir, tr.units).map((u) => [u.id, u]));
    const allIds = new Set(ir.pages.flatMap((p) => p.units.map((u) => u.id)));
    const rep = {
      received: parsed.pairs.length,
      truncated: parsed.truncated,
      format: parsed.format,
      applied: 0,
      unchanged: 0,
      empty: 0,
      unknown: [],
      notTranslatable: [],
      warnings: [],
      errors: [],
      pages: new Set(),
    };
    for (const [key, val] of parsed.pairs) {
      const uid = longId(key);
      const text = String(val ?? '').trim();
      if (!units.has(uid)) {
        if (allIds.has(uid)) rep.notTranslatable.push(key);
        else rep.unknown.push(key);
        continue;
      }
      if (!text) {
        rep.empty++;
        continue;
      }
      const u = units.get(uid);
      const value = fromSpanish(text.replace(/\r?\n/g, '<br>'));
      const cur = tr.units[uid];
      if (cur?.text === value || (cur?.status === 'edited' && !overwriteEdited)) {
        rep.unchanged++;
        continue;
      }
      const { errors, warnings } = validateTranslation(u, value, glossary);
      tr.units[uid] = {
        text: value,
        status: errors.length || warnings.some((w) => w.startsWith('glosario')) ? 'needs_review' : 'imported',
        notes: [...errors, ...warnings],
        previous: cur?.text || null,
      };
      if (errors.length) rep.errors.push({ id: uid, key: shortId(uid), page: u.page, msgs: errors });
      else if (warnings.length) rep.warnings.push({ id: uid, key: shortId(uid), page: u.page, msgs: warnings });
      rep.applied++;
      rep.pages.add(u.page);
    }
    await writeJson(jobPath(id, 'translations.json'), tr);
    const all = [...units.values()];
    rep.translated = all.filter((u) => tr.units[u.id]?.text && tr.units[u.id].status !== 'keep').length;
    rep.total = all.length;
    rep.pending = rep.total - rep.translated;
    rep.pages = [...rep.pages].sort((a, b) => a - b);
    return rep;
  });
}
