/**
 * Motor PDF en un Web Worker: Pyodide (Python en WebAssembly) + PyMuPDF + pdftr.
 *
 * Ejecuta los mismos comandos que la CLI de pdftr (extract, render, qa, preview, fit,
 * fonts-check, info), con el trabajo montado en el sistema de archivos virtual en /jobs/<id>.
 * Lee de IndexedDB lo que necesita y guarda allí lo que genera.
 *
 * Mensajes que recibe:  {type:'init'} | {type:'run', reqId, cmd, jobId?, args?, input?}
 * Mensajes que envía:   {type:'status', state, msg} | {type:'event', reqId, ev}
 *                       {type:'result', reqId, done} | {type:'error', reqId, message}
 */
import { getFile, get, putFiles } from './db.js';

const BASE = new URL(`${import.meta.env.BASE_URL}engine/`, self.location.origin).href;
let py = null;
let ready = null;
let mounted = null; // trabajo montado en /jobs/<id>
let defaultFontMap = null;
let lastFontMap = null;

const status = (state, msg = '') => self.postMessage({ type: 'status', state, msg });

async function fetchBytes(url, label) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar ${label} (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

async function boot() {
  status('loading', 'Descargando el motor PDF…');
  const manifest = await (await fetch(`${BASE}manifest.json`, { cache: 'no-cache' })).json();
  const { loadPyodide } = await import(/* @vite-ignore */ `${BASE}pyodide.mjs`);
  const [instance, ...files] = await Promise.all([
    loadPyodide({ indexURL: BASE }),
    ...manifest.wheels.map((w) => fetchBytes(`${BASE}${w}`, w)),
    fetchBytes(`${BASE}${manifest.app}?v=${manifest.version}`, 'el motor de traducción'),
  ]);
  py = instance;
  extras = manifest.extras || {};
  status('loading', 'Preparando el motor PDF…');
  manifest.wheels.forEach((w, i) => py.unpackArchive(files[i], 'wheel'));
  py.unpackArchive(files[files.length - 1], 'zip', { extractDir: '/app' });
  py.runPython(`
import os, sys
os.environ["FONTS_DIR"] = "/app/fonts"
sys.path.insert(0, "/app/python")
import pymupdf, fontTools  # carga anticipada: las órdenes siguientes son más rápidas
from pdftr import cli, extract, render, qa, preview, layout
`);
  defaultFontMap = py.FS.readFile('/app/fonts/font-map.json', { encoding: 'utf8' });
  lastFontMap = defaultFontMap;
  py.FS.mkdirTree('/jobs');
  status('ready', '');
}

// módulos que se descargan solo cuando una orden los pide (páginas escaneadas)
let extras = {};
const loadedExtras = new Set();
const EXTRA_LABEL = { numpy: 'numpy', cv2: 'OpenCV' };

async function loadExtra(name, reqId) {
  const deps = name === 'cv2' && !loadedExtras.has('numpy') ? ['numpy', 'cv2'] : [name];
  for (const dep of deps) {
    const label = EXTRA_LABEL[dep] || dep;
    self.postMessage({ type: 'event', reqId, ev: { event: 'progress', page: 0, total: 1, msg: `Descargando ${label} para las páginas escaneadas…` } });
    const files = await Promise.all(extras[dep].map((w) => fetchBytes(`${BASE}${w}`, label)));
    files.forEach((f) => py.unpackArchive(f, 'wheel'));
    py.runPython('import importlib; importlib.invalidate_caches()');
    loadedExtras.add(dep);
  }
}

// --------------------------------------------------------------------------- archivos
const JOB_FILES = ['input.pdf', 'ir.json', 'translations.json', 'out.pdf', 'render_report.json', 'qa_report.json'];
const OUTPUTS = {
  extract: ['ir.json'],
  'ocr-apply': ['ir.json'],
  render: ['out.pdf', 'render_report.json'],
  qa: ['qa_report.json'],
};

function rmTree(path) {
  const { FS } = py;
  if (!FS.analyzePath(path).exists) return;
  for (const name of FS.readdir(path)) {
    if (name === '.' || name === '..') continue;
    const p = `${path}/${name}`;
    if (FS.isDir(FS.stat(p).mode)) rmTree(p);
    else FS.unlink(p);
  }
  FS.rmdir(path);
}

const write = (path, data) => py.FS.writeFile(path, typeof data === 'string' ? data : new Uint8Array(data));

/** Monta el trabajo en /jobs/<id> (un solo trabajo a la vez) y actualiza translations.json. */
async function mount(id) {
  const dir = `/jobs/${id}`;
  if (mounted !== id) {
    if (mounted) rmTree(`/jobs/${mounted}`);
    mounted = null;
    py.FS.mkdirTree(dir);
    for (const f of JOB_FILES) {
      const v = await getFile(id, f);
      if (v !== undefined) write(`${dir}/${f}`, v);
    }
    mounted = id;
  } else {
    // la página es quien edita las traducciones: siempre se toma su última versión
    const t = await getFile(id, 'translations.json');
    if (t !== undefined) write(`${dir}/translations.json`, t);
  }
  return dir;
}

/** Aplica el mapa de fuentes guardado por el usuario (o el original). */
async function syncFontMap() {
  const saved = await get('settings', 'fontmap');
  const text = saved ? JSON.stringify(saved, null, 1) : defaultFontMap;
  if (text !== lastFontMap) {
    py.FS.writeFile('/app/fonts/font-map.json', text);
    lastFontMap = text;
  }
}

async function persist(id, dir, rels) {
  const map = {};
  for (const rel of rels) {
    const p = `${dir}/${rel}`;
    if (!py.FS.analyzePath(p).exists) continue;
    map[rel] = rel.endsWith('.json') ? py.FS.readFile(p, { encoding: 'utf8' }) : py.FS.readFile(p);
  }
  if (Object.keys(map).length) await putFiles(id, map);
}

// --------------------------------------------------------------------------- órdenes
async function runCommand({ reqId, cmd, jobId, args = [], input }) {
  await ready;
  await syncFontMap();
  const dir = jobId ? await mount(jobId) : null;
  let done = null;
  let error = null;
  let need = null;
  py.setStdout({
    batched: (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.event === 'done') done = ev;
      else if (ev.event === 'error') error = ev;
      else if (ev.event === 'need') need = ev.module;
      else self.postMessage({ type: 'event', reqId, ev });
    },
  });
  py.setStderr({ batched: (line) => console.warn('[pdftr]', line) });
  // entrada por stdin (p. ej. el resultado del OCR, que puede ocupar varios MB): se entrega
  // por bloques en el búfer que pide Python
  const bytes = new TextEncoder().encode(input === undefined ? '' : typeof input === 'string' ? input : JSON.stringify(input));
  let pos = 0;
  py.setStdin({
    read(buf) {
      const n = Math.min(buf.length, bytes.length - pos);
      buf.set(bytes.subarray(pos, pos + n));
      pos += n;
      return n;
    },
  });
  const argv = [cmd, ...(dir ? ['--job', dir] : []), ...args];
  try {
    py.globals.set('_argv', py.toPy(argv));
    await py.runPythonAsync('cli.main(list(_argv))');
  } catch (e) {
    // cli.main termina con sys.exit(1) tras emitir el evento de error
    if (!error && !need) error = { message: String(e?.message || e).split('\n').filter(Boolean).slice(-1)[0] };
  }
  // la orden necesita un módulo que no viene con el motor (numpy, OpenCV): se descarga una
  // sola vez y se repite la orden
  if (need && !error) {
    if (!extras[need] || loadedExtras.has(need)) throw new Error(`El motor no pudo cargar el módulo ${need}.`);
    await loadExtra(need, reqId);
    return runCommand({ reqId, cmd, jobId, args, input });
  }
  if (error) throw new Error(error.message);
  if (!done) throw new Error(`El motor no terminó la orden «${cmd}».`);
  if (jobId) {
    const rels = cmd === 'preview' || cmd === 'ocr-prep' ? done.files || [] : OUTPUTS[cmd] || [];
    await persist(jobId, dir, rels);
    if (cmd === 'ocr-apply') rmTree(`${dir}/ocr`); // las imágenes del OCR ya no hacen falta
  }
  return done;
}

function start() {
  if (!ready) {
    ready = boot().catch((e) => {
      status('error', e.message || String(e));
      throw e;
    });
    ready.catch(() => {}); // el error se informa por estado y en cada orden
  }
  return ready;
}

self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    start();
    return;
  }
  if (data.type === 'run') {
    start();
    try {
      const done = await runCommand(data);
      self.postMessage({ type: 'result', reqId: data.reqId, done });
    } catch (e) {
      self.postMessage({ type: 'error', reqId: data.reqId, message: e.message || String(e) });
    }
  }
};
