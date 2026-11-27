import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { runPython } from '../services/pythonRunner.js';
import { readJson, writeJson } from '../services/store.js';
import { getGlossary, saveGlossary } from '../services/translator/glossary.js';

let pyInfo = null;

export default async function metaRoutes(app) {
  app.get('/api/health', async () => {
    if (!pyInfo) {
      pyInfo = await runPython('info', [], { timeoutMs: 30_000 }).catch((e) => ({ error: e.message }));
    }
    return {
      ok: !pyInfo.error,
      node: process.version,
      python: pyInfo,
      maxUploadMb: config.maxUploadMb,
    };
  });

  // ------------------------------------------------------------ glosario (único: juegos de mesa, español)
  app.get('/api/glossary', async () => getGlossary());
  app.put('/api/glossary', async (req) => saveGlossary(req.body || {}));

  // ------------------------------------------------------------ fuentes
  const mapFile = () => path.join(config.fontsDir, 'font-map.json');
  app.get('/api/fonts/map', async () => readJson(mapFile()));
  app.put('/api/fonts/map', async (req) => {
    const m = req.body;
    if (!m || typeof m !== 'object' || !m.roles || typeof m.roles !== 'object' || !Array.isArray(m.rules))
      throw Object.assign(new Error('Mapa de fuentes inválido: requiere "roles" y "rules"'), { statusCode: 400 });
    for (const r of [...m.rules, ...(m.overrides || [])]) {
      try {
        new RegExp(r.match);
      } catch {
        throw Object.assign(new Error(`Expresión inválida: ${r.match}`), { statusCode: 400 });
      }
    }
    await writeJson(mapFile(), m);
    return m;
  });
  app.get('/api/fonts/files', async () => {
    const list = async (dir, prefix = '') => {
      const out = [];
      for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.isDirectory()) out.push(...(await list(path.join(dir, e.name), `${prefix}${e.name}/`)));
        else if (/\.(ttf|otf)$/i.test(e.name)) out.push(prefix + e.name);
      }
      return out;
    };
    return list(config.fontsDir);
  });
  app.get('/api/fonts/check', async () => runPython('fonts-check', [], { timeoutMs: 30_000 }));
}
