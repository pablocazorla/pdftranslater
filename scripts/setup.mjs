// Entorno Python nativo para desarrollar y probar el motor pdftr (opcional: la aplicación
// no lo necesita, porque en el navegador el motor corre en WebAssembly).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const run = (cmd, args) => {
  console.log(`\n> ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root, shell: win });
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

const venv = path.join(root, 'python', '.venv');
const vpy = win ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
if (!fs.existsSync(vpy)) run(findPython(), ['-m', 'venv', venv]);
run(vpy, ['-m', 'pip', 'install', '--upgrade', 'pip']);
run(vpy, ['-m', 'pip', 'install', '-e', path.join(root, 'python') + '[dev]']);
run(vpy, ['-I', '-m', 'pdftr', 'info']);
console.log('\nListo. Pruebas del motor: npm run test:py');
