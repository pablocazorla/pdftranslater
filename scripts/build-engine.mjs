// Prepara el motor PDF para el navegador en client/public/engine/:
//  - Pyodide (Python en WebAssembly) y las ruedas de PyMuPDF y fontTools, tomadas del
//    paquete @bentopdf/pymupdf-wasm (se copian tal cual, sin modificar).
//  - app.zip: el motor pdftr (python/pdftr) y las fuentes (fonts/), empaquetados.
//  - fonts/: las fuentes sustitutas, para previsualizarlas en la interfaz.
//  - ocr/: Tesseract.js (worker, núcleo WebAssembly y modelo de inglés), para el texto
//    convertido en trazos. Se descarga solo cuando un PDF lo necesita.
//  - manifest.json: archivos, lista de fuentes y una versión para invalidar la caché.
// Se ejecuta solo antes de «npm run dev» y «npm run build».
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'client', 'public', 'engine');
// El paquete no exporta package.json: se busca en node_modules (del cliente o de la raíz).
const pkgDir = ['client/node_modules', 'node_modules']
  .map((d) => path.join(root, d, '@bentopdf', 'pymupdf-wasm'))
  .find((d) => fs.existsSync(path.join(d, 'package.json')));
if (!pkgDir) throw new Error('Falta @bentopdf/pymupdf-wasm: ejecuta «npm install».');
const assets = path.join(pkgDir, 'assets');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));

const pick = (re) => {
  const f = fs.readdirSync(assets).find((n) => re.test(n));
  if (!f) throw new Error(`No se encontró ${re} en ${assets}`);
  return f;
};
const runtime = ['pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const wheels = [pick(/^pymupdf-[\d.]+-.*\.whl$/), pick(/^fonttools-.*\.whl$/)];
// bajo demanda (páginas que son imágenes): el worker los descarga cuando el motor los pide
const extras = { numpy: [pick(/^numpy-.*\.whl$/)], cv2: [pick(/^opencv_python-.*\.whl$/)] };
const extraFiles = Object.values(extras).flat();

fs.mkdirSync(out, { recursive: true });
const copyIfChanged = (src, dst) => {
  const s = fs.statSync(src);
  const d = fs.existsSync(dst) ? fs.statSync(dst) : null;
  if (!d || d.size !== s.size || d.mtimeMs < s.mtimeMs) fs.copyFileSync(src, dst);
};
for (const f of [...runtime, ...wheels, ...extraFiles]) copyIfChanged(path.join(assets, f), path.join(out, f));
// pyodide.js es un módulo ES: con extensión .mjs el navegador y Vite lo tratan como tal.
copyIfChanged(path.join(assets, 'pyodide.js'), path.join(out, 'pyodide.mjs'));

// ---- app.zip: python/pdftr + fonts (sin cachés)
const files = {};
const add = (dir, prefix) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name === '__pycache__' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) add(p, `${prefix}${e.name}/`);
    else files[`${prefix}${e.name}`] = [fs.readFileSync(p), { mtime: new Date('2000-01-01') }];
  }
};
add(path.join(root, 'python', 'pdftr'), 'python/pdftr/');
add(path.join(root, 'fonts'), 'fonts/');
const zip = zipSync(files, { level: 6 });
fs.writeFileSync(path.join(out, 'app.zip'), zip);

// ---- OCR: Tesseract.js autoalojado (sin descargas de CDN)
const findPkg = (name) =>
  ['client/node_modules', 'node_modules'].map((d) => path.join(root, d, ...name.split('/'))).find((d) => fs.existsSync(path.join(d, 'package.json')));
const tjs = findPkg('tesseract.js');
const tcore = findPkg('tesseract.js-core');
const tdata = findPkg('@tesseract.js-data/eng');
if (!tjs || !tcore || !tdata) throw new Error('Falta tesseract.js: ejecuta «npm install».');
const ocrDir = path.join(out, 'ocr');
fs.mkdirSync(ocrDir, { recursive: true });
const ocrFiles = {
  'worker.min.js': path.join(tjs, 'dist', 'worker.min.js'),
  // el navegador elige una sola variante según lo que admita (SIMD, relaxed SIMD)
  'tesseract-core-lstm.wasm.js': path.join(tcore, 'tesseract-core-lstm.wasm.js'),
  'tesseract-core-simd-lstm.wasm.js': path.join(tcore, 'tesseract-core-simd-lstm.wasm.js'),
  'tesseract-core-relaxedsimd-lstm.wasm.js': path.join(tcore, 'tesseract-core-relaxedsimd-lstm.wasm.js'),
  'eng.traineddata.gz': path.join(tdata, '4.0.0_best_int', 'eng.traineddata.gz'),
};
for (const [f, src] of Object.entries(ocrFiles)) copyIfChanged(src, path.join(ocrDir, f));
for (const f of fs.readdirSync(ocrDir)) if (!(f in ocrFiles)) fs.rmSync(path.join(ocrDir, f), { force: true });

const hash = crypto.createHash('sha256').update(zip).digest('hex').slice(0, 12);
const fonts = Object.keys(files)
  .filter((f) => /^fonts\/.+\.(ttf|otf)$/i.test(f))
  .map((f) => f.slice('fonts/'.length));
// Copia de las fuentes para que la interfaz muestre cómo queda un texto con cada una
fs.rmSync(path.join(out, 'fonts'), { recursive: true, force: true });
for (const f of fonts) {
  const dst = path.join(out, 'fonts', f);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(path.join(root, 'fonts', f), dst);
}
const manifest = { version: `${pkg.version}-${hash}`, pymupdfWasm: pkg.version, wheels, extras, app: 'app.zip', fonts };
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 1));

// Quitar restos de versiones anteriores del paquete
const keep = new Set([...runtime, ...wheels, ...extraFiles, 'pyodide.mjs', 'app.zip', 'manifest.json', 'fonts', 'ocr']);
for (const f of fs.readdirSync(out)) if (!keep.has(f)) fs.rmSync(path.join(out, f), { recursive: true, force: true });

const mb = [...keep].filter((f) => f !== 'fonts' && f !== 'ocr').reduce((a, f) => a + fs.statSync(path.join(out, f)).size, 0) / 1048576;
console.log(`Motor listo en client/public/engine (${mb.toFixed(1)} MB, versión ${manifest.version}).`);
