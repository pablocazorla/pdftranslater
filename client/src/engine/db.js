/**
 * Almacenamiento local en IndexedDB (lo usan la página y el Web Worker del motor).
 *
 *   jobs      id → trabajo (estado, progreso, resumen…)
 *   files     "<id>/<ruta>" → contenido (texto para JSON, Uint8Array para PDF/PNG)
 *   settings  clave → valor (glosario, mapa de fuentes)
 *
 * Reparto de escrituras: la página escribe jobs, settings y translations.json; el motor
 * escribe lo que genera (ir.json, out.pdf, informes y vistas).
 */
const DB_NAME = 'pdf-translater';
const DB_VERSION = 1;
let dbPromise = null;

export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of ['jobs', 'files', 'settings']) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error('No se pudo abrir el almacenamiento del navegador (IndexedDB).'));
      req.onblocked = () => reject(new Error('Cierra las otras pestañas de la aplicación y recarga.'));
    });
  }
  return dbPromise;
}

const promisify = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function tx(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    let result;
    Promise.resolve(fn(t.objectStore(store))).then((r) => (result = r), reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Operación cancelada'));
  });
}

export const get = (store, key) => tx(store, 'readonly', (s) => promisify(s.get(key)));
export const put = (store, key, value) => tx(store, 'readwrite', (s) => promisify(s.put(value, key)));
export const del = (store, key) => tx(store, 'readwrite', (s) => promisify(s.delete(key)));
export const getAll = (store) => tx(store, 'readonly', (s) => promisify(s.getAll()));

/** Claves de un trabajo: "<id>/" … "<id>/￿". */
const range = (prefix) => IDBKeyRange.bound(prefix, `${prefix}￿`);

/** Escribe varios archivos de una vez: {ruta: contenido}. */
export const putFiles = (id, map) =>
  tx('files', 'readwrite', (s) => {
    for (const [rel, v] of Object.entries(map)) s.put(v, `${id}/${rel}`);
  });

export const getFile = (id, rel) => get('files', `${id}/${rel}`);
export const delFile = (id, rel) => del('files', `${id}/${rel}`);

/** Lista {ruta: contenido} de un trabajo cuyas rutas empiezan por `sub` (p. ej. "previews/out/"). */
export const listFiles = (id, sub = '', { values = true } = {}) =>
  tx('files', 'readonly', async (s) => {
    const r = range(`${id}/${sub}`);
    // las dos peticiones se lanzan a la vez, dentro de la misma transacción
    const [keys, vals] = await Promise.all([promisify(s.getAllKeys(r)), values ? promisify(s.getAll(r)) : []]);
    return Object.fromEntries(keys.map((k, i) => [k.slice(id.length + 1), values ? vals[i] : null]));
  });

/** Borra los archivos de un trabajo (todos, o los que empiezan por `sub`). */
export const delFiles = (id, sub = '') => tx('files', 'readwrite', (s) => promisify(s.delete(range(`${id}/${sub}`))));

export async function readJson(id, rel) {
  const v = await getFile(id, rel);
  if (v === undefined) return undefined;
  return JSON.parse(typeof v === 'string' ? v : new TextDecoder().decode(v));
}

export const writeJson = (id, rel, data) => putFiles(id, { [rel]: JSON.stringify(data, null, 1) });
