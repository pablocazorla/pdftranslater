# PDF Translater

Traduce reglamentos de juegos de mesa en PDF del inglés al **español latinoamericano** y devuelve un PDF con **la misma maquetación**: ilustraciones, colores, vectores, capas e íconos intactos. Solo cambia el texto, que se recompone en su caja original con una tipografía equivalente.

- **Frontend:** Vite + React (JS) + Tailwind CSS 4
- **Backend:** Node.js 20+ (Fastify) + motor Python (PyMuPDF)
- **Traducción:** con cualquier IA de chat (Claude, ChatGPT, Gemini…) copiando y pegando un JSON. No necesita clave de API.

La traducción siempre es al español latinoamericano, tratando al jugador de «tú», con el glosario de juegos de mesa (`glossaries/boardgames-es.json`).

## Instalación

Requisitos: **Node.js 20+** y **Python 3.10+**. Opcionales: `tesseract` (detecta texto en imágenes) y `qpdf` (valida el PDF final).

```bash
npm run setup        # crea python/.venv, instala dependencias y crea .env
```

## Uso

```bash
npm run dev          # API en :3001 + interfaz en http://localhost:5173
```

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
   - cada cambio vuelve a maquetar su página automáticamente;
   - el **Informe** muestra textos ajustados o desbordados, posible inglés residual y texto dentro de imágenes; en **Glosario** y **Fuentes** se editan los términos y las tipografías sustitutas.
5. Descarga el PDF (`nombre_es-419.pdf`).

Producción (un solo proceso que sirve también la interfaz):

```bash
npm run build && npm start      # http://localhost:3001
```

Docker (requiere `.env`):

```bash
docker compose up --build       # http://localhost:3001
```

## Cómo funciona

```
PDF ─► extract (Python) ─► ir.json ─► JSON ⇄ IA de chat (copiar / pegar) ─► translations.json
                                                                      │
          qa_report.json ◄── qa (Python) ◄── out.pdf ◄── render (Python)
```

| Etapa | Qué hace |
|-------|----------|
| **extract** | Lee spans, fuentes, colores y posiciones. Agrupa en unidades (párrafos, títulos, rótulos), detecta columnas, texto en curva, íconos tipográficos e insignias numeradas, y mide el espacio libre alrededor de cada caja. |
| **intercambio JSON** | Exporta los textos y las instrucciones para la IA (con el glosario filtrado), y valida e importa la respuesta: marcadores, etiquetas, números y glosario. |
| **render** | Borra **solo el texto** (redacción sin tocar imágenes ni vectores) y recompone con un motor tipográfico propio. Si el texto no cabe, prueba en este orden: interlineado, crecer la caja, *tracking*, tamaño. Si aun así no cabe, pide una versión más corta. Los íconos e insignias se redibujan con **su fuente original** y se mueven con el texto. El texto nuevo va en la capa «Text» del PDF. |
| **qa** | Compara píxeles fuera de las zonas de texto, busca inglés residual, hace OCR de imágenes, valida con `qpdf` y comprueba el tamaño. |

### Fuentes

Las fuentes de un PDF suelen estar incrustadas **solo con los glifos usados en inglés**, así que no tienen ñ, tildes ni ¿¡. Por eso cada fuente se sustituye por una libre del mismo estilo según `fonts/font-map.json`. Este mapa se puede editar desde la interfaz:

| Original (ejemplo) | Sustituta |
|---|---|
| DIN 2014 (todas las variantes) | Barlow |
| Fleisch-Wolf / Fleisch-Wurst | Pirata One |
| Minion / Garamond / Times | EB Garamond |

Para usar las fuentes originales (si tienes licencia), cópialas en `fonts/custom/` y añade un *override* en el mapa, por ejemplo `{ "match": "DIN2014-Regular", "file": "custom/DIN2014-Regular.otf" }`.

### Glosario

Hay un único glosario, `glossaries/boardgames-es.json` (juegos de mesa, español). Se edita desde la pestaña **Glosario**. A la IA solo se le envían los términos que aparecen en el PDF.

## Pruebas

```bash
npm test                 # vitest (servidor) + pytest (motor)
npm run smoke            # E2E por API con el servidor en marcha (importa las traducciones de referencia)
npm run e2e              # E2E en navegador (Chrome/Chromium; CHROME_PATH opcional)
```

Resultados con `tests/fixtures/barony.pdf` (12 páginas, 15 MB):

- **Fidelidad:** 0,00 % de píxeles modificados fuera del texto.
- **Archivo:** tamaño 1,003× el original; `qpdf --check` correcto.
- **Prueba de estrés:** con el texto alargado un 30 %, el 98 % de las cajas cabe con la letra al 85 % o más.
- **Traducción real:** con las 281 traducciones de referencia (`tests/fixtures/barony.es-419.translations.json`), ningún texto desborda.
- **Tiempos:** el análisis inicial tarda unos 20 s; re-maquetar tras editar tarda unos 5 s.

## Configuración (`.env`)

Ver [`.env.example`](.env.example). Lo principal:

- `MIN_FONT_SCALE` y `HARD_MIN_FONT_SCALE`: cuánto puede reducirse la letra.
- `MAX_GROW_PT`: cuánto pueden crecer las cajas hacia el espacio libre.
- `QA_OCR`: detectar texto en imágenes con tesseract.

## Limitaciones conocidas

- El **texto dentro de imágenes rasterizadas** (cartas, hojas de jugador) no se traduce; el informe lo señala cuando el OCR lo detecta.
- **PDFs escaneados** (sin texto real) o **cifrados**: no soportados.
- El texto minúsculo decorativo (< 4 pt) se deja intacto.
- La segmentación es heurística: en maquetaciones muy irregulares puede unir o separar textos de forma imperfecta. Se puede corregir editando cada texto.

## Licencias

- **PyMuPDF** se distribuye bajo **AGPL-3.0** (o licencia comercial de Artifex). Puedes usarla libremente en uso personal o local. Para ofrecer la aplicación como servicio sin publicar el código, necesitas la licencia comercial.
- Fuentes incluidas: SIL Open Font License (ver `fonts/LICENSE-*.txt`).
