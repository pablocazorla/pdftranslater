import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

function defaultPython() {
  const win = path.join(ROOT, 'python', '.venv', 'Scripts', 'python.exe');
  const nix = path.join(ROOT, 'python', '.venv', 'bin', 'python');
  if (fs.existsSync(nix)) return nix;
  if (fs.existsSync(win)) return win;
  return process.platform === 'win32' ? 'python' : 'python3';
}

const resolveFromRoot = (p) => (path.isAbsolute(p) ? p : path.join(ROOT, p));

export const config = {
  port: num(process.env.PORT, 3001),
  host: process.env.HOST || '127.0.0.1',
  production: process.env.NODE_ENV === 'production',
  dataDir: resolveFromRoot(process.env.DATA_DIR || 'data'),
  fontsDir: resolveFromRoot(process.env.FONTS_DIR || 'fonts'),
  glossariesDir: resolveFromRoot(process.env.GLOSSARIES_DIR || 'glossaries'),
  clientDist: path.join(ROOT, 'client', 'dist'),
  pythonBin: process.env.PYTHON_BIN ? resolveFromRoot(process.env.PYTHON_BIN) : defaultPython(),
  maxUploadMb: num(process.env.MAX_UPLOAD_MB, 100),
  jobTtlHours: num(process.env.JOB_TTL_HOURS, 24),
  jobConcurrency: num(process.env.JOB_CONCURRENCY, 1),
  qaOcr: (process.env.QA_OCR || 'true') !== 'false',
  stageTimeoutMs: num(process.env.STAGE_TIMEOUT_S, 900) * 1000,
  // Parámetros del motor Python que se pasan por entorno
  pythonEnv: {
    MIN_READABLE_PT: process.env.MIN_READABLE_PT,
    MIN_FONT_SCALE: process.env.MIN_FONT_SCALE,
    HARD_MIN_FONT_SCALE: process.env.HARD_MIN_FONT_SCALE,
    MAX_GROW_PT: process.env.MAX_GROW_PT,
  },
};

// La traducción es siempre al español latinoamericano, de «tú», con el glosario base.
export const TARGET_LANG = 'es-419';
export const TARGET_LANG_NAME = 'español latinoamericano';
export const GLOSSARY_ID = 'boardgames-es';
