import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const vpy = path.join(root, 'python', '.venv', win ? 'Scripts/python.exe' : 'bin/python');
const py = fs.existsSync(vpy) ? vpy : 'python3';
const r = spawnSync(py, ['-m', 'pytest', '-q', 'tests'], { cwd: path.join(root, 'python'), stdio: 'inherit' });
process.exit(r.status ?? 1);
