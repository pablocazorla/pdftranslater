// Instalación en un paso: entorno Python (venv + pdftr), dependencias npm y .env.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const run = (cmd, args, opts = {}) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root, shell: win, ...opts });
  if (r.status !== 0) throw new Error(`Falló: ${cmd} ${args.join(' ')}`);
};

function findPython() {
  for (const c of win ? ['py', 'python', 'python3'] : ['python3', 'python']) {
    try {
      const v = execFileSync(c, ['-c', 'import sys;print("%d.%d"%sys.version_info[:2])'], { encoding: 'utf8', shell: win }).trim();
      const [maj, min] = v.split('.').map(Number);
      if (maj === 3 && min >= 10) return c;
    } catch {
      /* siguiente */
    }
  }
  throw new Error('Se necesita Python 3.10 o superior (https://www.python.org/downloads/).');
}

const py = findPython();
const venv = path.join(root, 'python', '.venv');
const vpy = win ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
if (!fs.existsSync(vpy)) run(py, ['-m', 'venv', venv]);
run(vpy, ['-m', 'pip', 'install', '--upgrade', 'pip']);
run(vpy, ['-m', 'pip', 'install', '-e', path.join(root, 'python') + '[dev]']);
run('npm', ['install']);
const env = path.join(root, '.env');
if (!fs.existsSync(env)) {
  fs.copyFileSync(path.join(root, '.env.example'), env);
  console.log('\nCreado .env a partir de .env.example.');
}
run(vpy, ['-I', '-m', 'pdftr', 'info']);
run(vpy, ['-I', '-m', 'pdftr', 'fonts-check', '--lang', 'es']);
for (const tool of ['tesseract', 'qpdf']) {
  const r = spawnSync(tool, ['--version'], { shell: win, stdio: 'ignore' });
  if (r.status !== 0) console.log(`\nAviso: "${tool}" no está instalado (opcional, mejora la verificación del PDF).`);
}
console.log('\nListo. Arranca con: npm run dev  (abre http://localhost:5173)');
