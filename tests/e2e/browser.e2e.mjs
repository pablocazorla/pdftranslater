// Prueba E2E en navegador: elegir PDF → copiar el mensaje para la IA → pegar la respuesta
// → revisar → editar y mover un texto → elegir fuente (con vista previa), ancho y color,
// eliminar un texto → dibujar, editar y eliminar un rectángulo de fondo → descargar
// → recargar → cancelar y reintentar → borrar.
// Todo ocurre en el navegador (motor PDF en WebAssembly). Requiere la aplicación servida
// (npm run build && npm run preview, o npm run dev) y Chrome/Chromium (CHROME_PATH).
// Uso: node tests/e2e/browser.e2e.mjs [url] [carpeta_capturas]
// Con E2E_PDF=<ruta> se guarda el PDF descargado (para compararlo con el motor nativo).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = process.argv[2] || 'http://127.0.0.1:4173';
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
await page.getByRole('heading', { name: /1\. Copia/ }).waitFor({ timeout: 300000 });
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

// 4b. cambiar color y fuente de un texto, y eliminar otro
await page.locator('[data-unit="p4-u03"] > button').click();
await page.getByRole('button', { name: /^Fuente:/ }).click();
const garamond = page.getByRole('option', { name: /EB Garamond/ });
await garamond.getByText(/Cabe|Ajustado|No cabe|Reducido|Desborda/).waitFor({ timeout: 30000 }); // muestra medida
await snap('04a-fuentes');
await garamond.click();
await settle();
// estrechar la caja arrastrando su borde (100 px a la izquierda)
const handle = page.getByRole('slider', { name: 'Ancho de la caja' });
const hb = await handle.boundingBox();
await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
await page.mouse.down();
await page.mouse.move(hb.x - 100, hb.y + hb.height / 2, { steps: 8 });
await page.mouse.up();
await settle();
const w = Number(await page.getByLabel('Ancho (pt)').inputValue());
if (!(w > 100 && w < 450)) throw new Error(`Ancho inesperado tras arrastrar: ${w}`);
// alto: se arrastra el tirador inferior hacia abajo
const vh = await page.getByRole('slider', { name: 'Alto de la caja' }).boundingBox();
await page.mouse.move(vh.x + vh.width / 2, vh.y + vh.height / 2);
await page.mouse.down();
await page.mouse.move(vh.x + vh.width / 2, vh.y + 60, { steps: 8 });
await page.mouse.up();
await settle();
const hgt = Number(await page.getByLabel('Alto (pt)').inputValue());
if (!(hgt > 20 && hgt < 400)) throw new Error(`Alto inesperado tras arrastrar: ${hgt}`);
// duplicar: la copia queda seleccionada (con su propio botón para eliminarla) y aparece en la lista
await page.getByRole('button', { name: 'Duplicar' }).click();
await page.getByRole('button', { name: 'Eliminar copia' }).waitFor();
await page.locator('[data-unit="p4-c1"]').waitFor();
await settle();
await page.getByRole('button', { name: 'Eliminar copia' }).click();
await page.locator('[data-unit="p4-c1"]').waitFor({ state: 'detached' });
await settle();
await page.locator('[data-unit="p4-u03"] > button').click();
await page.getByLabel('Color del texto').fill('#d0021b');
await settle();
await page.locator('[data-unit="p4-u05"] > button').click();
await page.getByRole('button', { name: 'Eliminar texto' }).click();
await settle();
await page.getByRole('button', { name: 'Restaurar texto' }).waitFor();
await snap('04b-estilo-y-eliminado');

// 4c. rectángulo de fondo: dibujarlo sobre la página traducida, cambiar color y ancho
await page.getByRole('button', { name: 'Rectángulo' }).click();
await page.getByText(/Arrastra sobre la página traducida/).waitFor();
const outImg = await page.locator('img[alt^="Página 4"]').last().boundingBox();
await page.mouse.move(outImg.x + outImg.width * 0.1, outImg.y + outImg.height * 0.40);
await page.mouse.down();
await page.mouse.move(outImg.x + outImg.width * 0.35, outImg.y + outImg.height * 0.47, { steps: 8 });
await page.mouse.up();
await page.getByRole('heading', { name: 'Rectángulo de fondo' }).waitFor();
await page.getByLabel('Color del rectángulo').fill('#00aa00');
await page.getByLabel('Ancho (pt)').fill('120');
await page.getByLabel('Ancho (pt)').press('Enter');
await settle();
await snap('04c-rectangulo');
await page.getByRole('button', { name: 'Cerrar' }).click();
await page.getByRole('button', { name: 'Editar rectángulo 1' }).waitFor();

// 5. comparar, informe, glosario y fuentes
await page.getByRole('button', { name: 'Comparar' }).click();
await page.waitForTimeout(1200);
for (const [tab, name] of [['Informe', '05-informe'], ['Glosario', '06-glosario'], ['Fuentes', '07-fuentes']]) {
  await page.getByRole('tab', { name: tab }).click();
  await page.waitForTimeout(800);
  await snap(name);
}

// 6. descargar
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Descargar PDF' }).click()]);
const head = fs.readFileSync(await dl.path()).subarray(0, 5).toString();
if (process.env.E2E_PDF) fs.copyFileSync(await dl.path(), process.env.E2E_PDF);

// 7. los trabajos se guardan en el navegador: al recargar siguen ahí, con sus traducciones
await page.reload();
await page.getByRole('tab', { name: 'Textos' }).click();
await page.getByText('279 de 279').waitFor({ timeout: 60000 });
await page.getByRole('img', { name: /Página 4 traducida/ }).first().waitFor();
// el rectángulo se guardó con su color y ancho; se elimina desde su panel
await page.getByRole('button', { name: 'Editar rectángulo 1' }).click();
if ((await page.getByLabel('Ancho (pt)').inputValue()) !== '120') throw new Error('El rectángulo no conservó su ancho: ' + (await page.getByLabel('Ancho (pt)').inputValue()));
if ((await page.getByLabel('Color del rectángulo').inputValue()) !== '#00aa00') throw new Error('El rectángulo no conservó su color');
// relleno «imagen original»: se guarda y se oculta el color
await page.getByRole('radio', { name: 'Imagen original' }).click();
await page.getByLabel('Color del rectángulo').waitFor({ state: 'detached' });
await settle();
await page.getByRole('button', { name: 'Eliminar rectángulo' }).click();
await page.getByRole('button', { name: 'Editar rectángulo 1' }).waitFor({ state: 'detached' });
await settle();

// 8. cancelar un análisis en curso y reintentarlo
await page.goto(base);
await page.locator('input[type=file]').setInputFiles(path.join(root, 'tests/fixtures/barony.pdf'));
await page.getByRole('button', { name: 'Analizar PDF' }).click();
await page.waitForURL(/\/jobs\//);
await page.getByRole('button', { name: 'Cancelar' }).click();
await page.getByText('Cancelado').first().waitFor({ timeout: 30000 });
await page.getByRole('button', { name: 'Reintentar' }).click();
await page.getByRole('heading', { name: /1\. Copia/ }).waitFor({ timeout: 300000 });
await snap('08-reintentado');

// 9. borrar los dos trabajos desde el inicio
await page.goto(base);
page.on('dialog', (d) => d.accept());
for (let i = 0; i < 2; i++) {
  await page.getByRole('button', { name: /Borrar barony\.pdf/ }).first().click();
  await page.waitForTimeout(500);
}
if (await page.getByRole('button', { name: /Borrar barony\.pdf/ }).count()) throw new Error('No se borraron los trabajos');
await browser.close();
if (head !== '%PDF-') throw new Error('La descarga no es un PDF');
const relevant = errors.filter((e) => !/favicon/.test(e));
if (relevant.length) throw new Error('Errores de consola:\n' + relevant.join('\n'));
console.log('E2E navegador OK');
