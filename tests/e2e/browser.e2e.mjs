// Prueba E2E en navegador: subir PDF → copiar el mensaje para la IA → pegar la respuesta
// → revisar → editar y mover un texto → descargar.
// Requiere el servidor en marcha con el cliente compilado (npm run build && npm start)
// y Chrome/Chromium instalado (CHROME_PATH) o `npx playwright install chromium`.
// Uso: node tests/e2e/browser.e2e.mjs [url] [carpeta_capturas]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = process.argv[2] || 'http://127.0.0.1:3001';
const shots = process.argv[3] || null;
const candidates = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const executablePath = candidates.find((p) => p && fs.existsSync(p));
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));
const snap = async (name) => shots && (fs.mkdirSync(shots, { recursive: true }), await page.screenshot({ path: path.join(shots, `${name}.png`) }));
const settle = async () => {
  await page.getByText('Maquetando…').waitFor({ timeout: 15000 }).catch(() => {});
  await page.getByText('Maquetando…').waitFor({ state: 'detached', timeout: 120000 });
  await page.waitForTimeout(1500);
};

// 1. subir
await page.goto(base);
await page.getByRole('heading', { name: /El mismo reglamento/ }).waitFor();
await page.locator('input[type=file]').setInputFiles(path.join(root, 'tests/fixtures/barony.pdf'));
await snap('01-inicio');
await page.getByRole('button', { name: 'Analizar PDF' }).click();
await page.waitForURL(/\/jobs\//);
await page.getByRole('heading', { name: /1\. Copia/ }).waitFor({ timeout: 180000 });
await page.waitForTimeout(1500);
await snap('02-json');

// 2. copiar el mensaje y simular la respuesta de la IA con las traducciones de referencia
await page.getByRole('button', { name: 'Copiar instrucciones + JSON' }).first().click();
const clip = await page.evaluate(() => navigator.clipboard.readText());
const req = JSON.parse(clip.slice(clip.lastIndexOf('JSON A TRADUCIR:') + 16));
const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/barony.es-419.translations.json'), 'utf8')).units;
const toLong = (k) => `p${k.split('.')[0]}-u${k.split('.')[1].padStart(2, '0')}`;
const answer = Object.fromEntries(Object.entries(req).map(([k, en]) => [k, ref[toLong(k)]?.status === 'keep' ? en : (ref[toLong(k)]?.text || '').replace(/&gt;/g, '>')]));
await page.getByLabel('JSON traducido').fill('```json\n' + JSON.stringify(answer, null, 1) + '\n```');
await page.getByRole('button', { name: 'Aplicar traducciones y maquetar' }).click();
await page.getByText(/Se aplicaron/).waitFor({ timeout: 30000 });
await settle();
await snap('03-traducido');

// 3. editar un texto en la página 4
for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Página siguiente' }).click();
await page.getByRole('tab', { name: 'Textos' }).click();
await page.waitForTimeout(1000);
await page.locator('[data-unit="p4-u02"] > button').click();
const ta = page.getByLabel('Traducción');
await ta.fill('<b>2.</b> Coloca todas las fichas de recurso junto al tablero ⟦a2⟧ . Forman la reserva general.');
await page.getByRole('button', { name: 'Guardar', exact: true }).click();
await settle();

// 4. mover ese texto con el teclado (10 pt abajo)
await page.getByRole('button', { name: 'Traducido', exact: true }).click();
await page.locator('[data-unit-box="p4-u02"]').focus();
await page.keyboard.press('Shift+ArrowDown');
await settle();
await snap('04-editado');

// 5. comparar, informe, glosario y fuentes
await page.getByRole('button', { name: 'Comparar' }).click();
await page.waitForTimeout(1200);
for (const [tab, name] of [['Informe', '05-informe'], ['Glosario', '06-glosario'], ['Fuentes', '07-fuentes']]) {
  await page.getByRole('tab', { name: tab }).click();
  await page.waitForTimeout(800);
  await snap(name);
}

// 6. descargar
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Descargar PDF' }).click()]);
const head = fs.readFileSync(await dl.path()).subarray(0, 5).toString();
await browser.close();
if (head !== '%PDF-') throw new Error('La descarga no es un PDF');
const relevant = errors.filter((e) => !/favicon/.test(e));
if (relevant.length) throw new Error('Errores de consola:\n' + relevant.join('\n'));
console.log('E2E navegador OK');
