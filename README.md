# PDF Translater

Traduce reglamentos de juegos de mesa en PDF del inglés al **español latinoamericano** y devuelve un PDF con **la misma maquetación**: ilustraciones, colores, vectores, capas e íconos intactos. Solo cambia el texto, que se recompone en su caja original con una tipografía equivalente.

**Funciona 100 % en el navegador.** No hay servidor: el PDF no sale de tu equipo. El motor PDF (Python + PyMuPDF compilados a WebAssembly) corre en un Web Worker y los trabajos se guardan en el almacenamiento del navegador (IndexedDB).

- **Aplicación:** Vite + React (JS) + Tailwind CSS 4
- **Motor PDF:** Python (`python/pdftr`) con PyMuPDF, ejecutado con [Pyodide](https://pyodide.org) y [`@bentopdf/pymupdf-wasm`](https://www.npmjs.com/package/@bentopdf/pymupdf-wasm)
- **OCR** (para PDF con el texto convertido en trazos): [Tesseract.js](https://github.com/naptha/tesseract.js)
- **Traducción:** con cualquier IA de chat (Claude, ChatGPT, Gemini…) copiando y pegando un JSON. No necesita clave de API.

La traducción siempre es al español latinoamericano, tratando al jugador de «tú», con el glosario de juegos de mesa (`glossaries/boardgames-es.json`).

## Instalación y uso

Requisito: **Node.js 20+**.

```bash
npm install
npm run dev          # http://localhost:5173
```

La primera vez que se abre, el navegador descarga el motor PDF (unos 22 MB) y lo guarda en caché.

1. Arrastra el PDF y pulsa **Analizar PDF**. Se analizan todos sus textos y se abre la pestaña **JSON**.
2. Pulsa **«Copiar instrucciones + JSON»** y pégalo en Claude, ChatGPT o Gemini.
   - El JSON es compacto: `{"4.1":"texto en inglés", …}` (clave = página.texto). La IA devuelve `{"4.1":"traducción", …}` sin repetir el inglés.
   - El documento se divide en partes automáticamente si la respuesta no cabría en una sola (Barony cabe en una).
   - El prompt está documentado en [`docs/PROMPT-traduccion.md`](docs/PROMPT-traduccion.md).
3. Pega la respuesta en **«2. Pega la respuesta de la IA»** y pulsa **«Aplicar traducciones y maquetar»**. Si la respuesta llegó cortada, se aprovechan las traducciones completas; marca «Solo los pendientes» y copia de nuevo para pedir el resto.
4. Revisa y retoca:
   - compara el original y el traducido, lado a lado o con deslizador, y haz zoom (lupas, teclas `+` `-` `0`, o Ctrl/⌘ + rueda);
   - en **Textos**, corrige cualquier traducción: una medición en vivo indica si cabe en su caja; hay botones para insertar íconos (⟦a1⟧…) y negrita o cursiva; «Guardar y siguiente» (Ctrl+Enter) pasa al próximo pendiente;
   - **mueve un texto**: selecciónalo y arrástralo sobre la página traducida (Mayús: solo horizontal o vertical), o usa las flechas (1 pt; Mayús: 10 pt; Alt: 0,5 pt). «Restablecer» lo devuelve a su sitio;
   - **cambia el ancho de la caja** arrastrando el tirador de su borde en la página traducida, o escribiéndolo en «Ancho (pt)»;
   - **cambia el alto de la caja** con el tirador de su borde inferior, o en «Alto (pt)». La caja queda anclada arriba y, si el texto no cabe, se reduce la letra;
   - **duplica un texto** con «Duplicar»: la copia, con la misma traducción y ajustes, aparece algo desplazada y seleccionada para llevarla a otro lugar (también a otra página, desde su panel). El original no cambia; «Eliminar copia» la quita. Las copias no entran en el JSON de traducción;
   - en **Estilo**, cambia el **color** o la **fuente** del texto: cada fuente muestra el propio texto escrito con ella y si cabe en su caja, antes de aplicarla;
   - **elimina un texto** («Eliminar texto»): desaparece del PDF traducido junto con sus íconos; «Restaurar texto» lo recupera;
   - cada cambio vuelve a maquetar su página automáticamente;
   - el **Informe** muestra textos ajustados o desbordados y posible inglés residual; en **Glosario** y **Fuentes** se editan los términos y las tipografías sustitutas.
5. Descarga el PDF (`nombre_es-419.pdf`).

Los trabajos, el glosario y el mapa de fuentes editados se guardan **solo en ese navegador**. Si borras los datos del sitio, se pierden.

### Publicar la aplicación

```bash
npm run build        # genera client/dist (archivos estáticos)
npm run preview      # pruébala en http://localhost:4173
```

`client/dist` se puede servir desde cualquier hosting estático. Dos requisitos: servir `index.html` para cualquier ruta (la aplicación usa rutas como `/jobs/…`) y los tipos `application/wasm` para `.wasm` y `text/javascript` para `.mjs`.

Con Docker (nginx ya configurado):

```bash
docker compose up --build       # http://localhost:8080
```

## Cómo funciona

```
PDF ─► extract ─► ir.json ─► JSON ⇄ IA de chat (copiar / pegar) ─► translations.json
                                                                 │
        qa_report.json ◄── qa ◄── out.pdf ◄── render ◄───────────┘
```

Las etapas **extract**, **render** y **qa** son el motor Python `pdftr`, ejecutado en un Web Worker. El resto (intercambio JSON, validación, glosario, ediciones, cola de trabajos) está en JavaScript, en `client/src/engine/`.

| Etapa | Qué hace |
|-------|----------|
| **OCR** (si hace falta) | Algunos PDF no tienen texto real: cada letra es un trazo vectorial. Esas páginas se leen con OCR (Tesseract.js, en el navegador) y cada línea se asocia a los trazos de sus letras: de ahí salen el color exacto, la línea base, el tamaño y las zonas donde borrar. Al maquetar se eliminan solo esos trazos; cajas, íconos e ilustraciones quedan intactos. |
| **extract** | Lee spans, fuentes, colores y posiciones. Agrupa en unidades (párrafos, títulos, rótulos), detecta columnas, texto en curva, íconos tipográficos e insignias numeradas, y mide el espacio libre alrededor de cada caja. |
| **intercambio JSON** | Exporta los textos y las instrucciones para la IA (con el glosario filtrado), y valida e importa la respuesta: marcadores, etiquetas, números y glosario. |
| **render** | Borra **solo el texto** (redacción sin tocar imágenes ni vectores) y recompone con un motor tipográfico propio. Si el texto no cabe, prueba en este orden: interlineado, crecer la caja, *tracking*, tamaño. Si aun así no cabe, pide una versión más corta. Los íconos e insignias se redibujan con **su fuente original** y se mueven con el texto. El texto nuevo va en la capa «Text» del PDF. |
| **qa** | Compara píxeles fuera de las zonas de texto, busca inglés residual y comprueba el tamaño. |

Estructura:

| Ruta | Contenido |
|---|---|
| `client/src/engine/engine.worker.js` | Web Worker: carga Pyodide, PyMuPDF y `pdftr`, y ejecuta sus órdenes. |
| `client/src/engine/jobs.js` | Trabajos: análisis, maquetado, verificación, ediciones, vistas y descargas. |
| `client/src/engine/db.js` | Almacenamiento en IndexedDB. |
| `client/src/engine/exchange.js` | Intercambio JSON con la IA. |
| `python/pdftr/` | Motor PDF (el mismo código corre en el navegador y en Python nativo). |
| `scripts/build-engine.mjs` | Copia Pyodide y PyMuPDF a `client/public/engine/` y empaqueta `pdftr` y las fuentes. Se ejecuta solo con `npm run dev` y `npm run build`. |

### Fuentes

Las fuentes de un PDF suelen estar incrustadas **solo con los glifos usados en inglés**, así que no tienen ñ, tildes ni ¿¡. Por eso cada fuente se sustituye por una libre del mismo estilo según `fonts/font-map.json`. Este mapa se puede editar desde la interfaz:

| Original (ejemplo) | Sustituta |
|---|---|
| DIN 2014 (todas las variantes) | Barlow |
| Fleisch-Wolf / Fleisch-Wurst | Pirata One |
| Minion / Garamond / Times | EB Garamond |

Para usar las fuentes originales (si tienes licencia), cópialas en `fonts/custom/`, vuelve a arrancar la aplicación (`npm run dev`) y añade un *override* en el mapa, por ejemplo `{ "match": "DIN2014-Regular", "file": "custom/DIN2014-Regular.otf" }`.

### Glosario

Hay un único glosario de juegos de mesa en español. El original es `glossaries/boardgames-es.json`; los cambios hechos en la pestaña **Glosario** se guardan en el navegador. A la IA solo se le envían los términos que aparecen en el PDF.

## Pruebas

```bash
npm test                 # pruebas de la aplicación (vitest)
npm run e2e              # E2E en Chrome: analizar, traducir, editar, mover y descargar
                         # (con la app servida: npm run build && npm run preview)
npm run test:py          # pruebas del motor en Python nativo (requiere npm run setup:py)
```

El motor se puede desarrollar y probar con Python nativo (3.10+): `npm run setup:py` crea `python/.venv`. El resultado es idéntico al del navegador: con Barony, las 12 páginas salen iguales píxel a píxel.

Resultados con `tests/fixtures/barony.pdf` (12 páginas, 15 MB):

- **Fidelidad:** 0,00 % de píxeles modificados fuera del texto.
- **Traducción real:** con las 279 traducciones de referencia (`tests/fixtures/barony.es-419.translations.json`), ningún texto desborda.
- **Tiempos en el navegador:** el análisis inicial (analizar, maquetar, verificar y generar las vistas) tarda unos 20 s; re-maquetar tras editar, unos 5 s. Medir un texto mientras se escribe es instantáneo.
- **Memoria:** el motor usa unos 260 MB con un PDF de 15 MB.

### Texto convertido en trazos (OCR)

Si una página no tiene texto real pero sí muchas letras dibujadas como trazos, el análisis la lee con OCR. Ocurre solo: no hay que activarlo.

- La primera vez descarga unos 7 MB más (Tesseract.js y el modelo de inglés), alojados en la propia aplicación.
- Tarda unos 4 s por página. Por ejemplo, un reglamento de 9 páginas se analiza en unos 2 minutos.
- La fuente original no se conoce: se usa la sustituta por defecto, calibrada al ancho del original, y se puede cambiar con el selector de fuentes.
- El panel de **Textos** indica qué textos se leyeron con OCR y avisa cuando parece que el OCR se saltó alguna palabra, para compararlo con el original.
- El texto sobre una curva (dentro de íconos redondos) y los títulos muy decorados se dejan como están.
- Una frase de otro color dentro de un párrafo (por ejemplo, en rojo) toma el color del párrafo; se puede volver a colorear el texto entero desde **Estilo**.

### Páginas que son una imagen (escaneos)

Si una página es una sola imagen (un escaneo o un PDF «aplanado»), el texto también se lee con OCR. Al maquetar, en cada texto se detectan los píxeles de las letras y se pintan con el color del fondo que las rodea; si el fondo tiene dibujo, se rellenan con *inpainting* (OpenCV). La imagen corregida reemplaza a la original dentro del PDF.

- Estas páginas necesitan numpy (unos 12 MB) y, si hay texto sobre fondos con dibujo, OpenCV (unos 12 MB). Se descargan solo cuando hacen falta, una vez por sesión.
- El color, el tamaño, la línea base y la negrita salen de los píxeles. Un texto traducido más largo solo crece hacia zonas de fondo liso, así no tapa las ilustraciones.
- El OCR lee cada página dos veces: la imagen normal y la invertida, para el texto claro sobre bandas y cajas oscuras. De cada zona se queda con la lectura más clara.
- Los rótulos en mayúsculas sobre un fondo con dibujo (con contorno o sombra) se dejan como están; se pueden traducir igual desde el panel.
- Las palabras que el OCR no leyó quedan en la imagen y el panel avisa. Revisa los títulos con letras decorativas y los textos pegados a íconos.

### Rectángulos de fondo

Para tapar algo que no quieres ver detrás de un texto (un adorno, restos de la imagen, una mancha), dibuja un rectángulo de color:

- Pulsa **Rectángulo** en la barra del visor y arrastra sobre la página traducida. Se propone el color del fondo que lo rodea; se cambia en el panel (con selector de color o cuentagotas).
- Se mueve arrastrándolo o con las flechas, se redimensiona con sus tiradores o escribiendo posición y tamaño, y se elimina desde su panel o con Supr.
- Con el relleno **Imagen original**, en esa zona se ve la página original en lugar de un color. Sirve para recuperar un dibujo que el OCR tomó por texto: dibuja el rectángulo sobre esa zona y elimina el texto que sobra. El relleno se elige al dibujar (en la barra que aparece) o después, en el panel.
- Siempre queda detrás de los textos. Si tapa un texto que se deja como está (un número, un nombre), ese texto se vuelve a escribir encima con la fuente sustituta.
- Se guardan con las traducciones del trabajo y la página se vuelve a maquetar sola.

## Limitaciones conocidas

- El **texto dentro de imágenes pequeñas** (cartas o fotos insertadas en una página con texto real) no se traduce: solo se leen con OCR las páginas que son una imagen completa o que tienen las letras en trazos.
- El OCR puede leer mal o saltarse palabras pequeñas o de colores poco contrastados. Revisa los textos marcados en el panel.
- **PDFs cifrados**: no soportados.
- El texto minúsculo decorativo (< 4 pt) se deja intacto.
- La segmentación es heurística: en maquetaciones muy irregulares puede unir o separar textos de forma imperfecta. Se puede corregir editando cada texto.
- Los PDFs muy grandes pueden agotar la memoria del navegador, sobre todo en móviles.

## Licencias

- **PyMuPDF** y su compilación a WebAssembly (`@bentopdf/pymupdf-wasm`) se distribuyen bajo **AGPL-3.0** (o licencia comercial de Artifex). Al publicar la aplicación en la web estás distribuyendo PyMuPDF: el código de la aplicación debe estar disponible bajo AGPL, o necesitas la licencia comercial.
- Pyodide: MPL-2.0. Tesseract.js y su modelo de inglés: Apache-2.0 / MIT. Fuentes incluidas: SIL Open Font License (ver `fonts/LICENSE-*.txt`).
