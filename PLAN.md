# PLAN DE IMPLEMENTACIÓN — PDF Translater

> Traductor de reglamentos de juegos de mesa en PDF que conserva la maquetación original.
> **Destinatario:** agente implementador (Claude Opus 5.5 en Claude Code). Este documento es autosuficiente: léelo completo antes de escribir código.

---

## 0. Reglas para el agente implementador

1. Trabaja **hito por hito** (sección 11). No avances al siguiente hito sin cumplir los criterios de aceptación del actual. Haz un commit por hito.
2. La sección 2 lista lo que **ya fue validado** con `barony.pdf` y lo que **no**. No repitas la investigación de lo validado; sí valida lo pendiente en un *spike* corto al inicio del hito correspondiente.
3. El núcleo del producto es el **pipeline Python** (extraer → redactar texto → recomponer texto traducido). Frontend y backend son envoltorios. Si algo es ambiguo, prioriza la fidelidad visual del PDF.
4. Nunca “arregles” el contenido fuente: si el reglamento original tiene errores (p. ej. dice «Action C: Recruit» o «Action E - New City» cuando deberían ser A / D), la traducción es **fiel** y, como mucho, se reporta en el informe de QA.
5. Idioma de la UI y de los mensajes: **español**. Código, nombres de variables y commits: inglés.
6. Frontend en **JavaScript** (JSX), no TypeScript (el pedido dice “React JS”). Usa JSDoc donde aporte claridad.
7. Todo parámetro ajustable (tamaños mínimos, mapa de fuentes, modelo, límites) va en configuración, no hardcodeado.

---

## 1. Objetivo y alcance

**Entrada:** PDF en inglés de un reglamento (vectorial, generado por InDesign/similar; típicamente 8–40 páginas, 5–50 MB).
**Salida:** PDF con el **mismo diseño** (colores, imágenes, vectores, fondos, capas) y todo el texto traducido (por defecto a español latinoamericano; idioma de destino configurable).

**Requisitos:**
- Misma página, mismo tamaño, mismas ilustraciones; solo cambia el texto.
- Respetar tipografía en lo posible: misma *familia visual* (peso, cursiva, tamaño, color, alineación). Las fuentes originales están *subsetteadas* (solo contienen los glifos usados en inglés), así que **no se pueden reutilizar** para ñ, á, ¿, ¡… → se usan sustitutas libres con mapeo por rol.
- Cajas de texto en la posición original; si el texto traducido (≈15–30 % más largo) no cabe, ajustar de forma controlada y reportar.
- Traducción consistente con terminología de juegos de mesa (glosario).
- App web: **Vite + React + Tailwind** (frontend) y **Node.js + Python** (backend).

**Fuera de alcance del MVP (ver sección 13):** traducción de texto rasterizado dentro de imágenes, PDFs escaneados (solo OCR de aviso), PDFs cifrados con contraseña, edición libre de maquetación.

---

## 2. Hallazgos del análisis de `barony.pdf`

### 2.1 Validado empíricamente (scripts en `docs/spikes/`)

| # | Hallazgo | Implicación |
|---|----------|-------------|
| 1 | 12 páginas, 595×794 pt, PDF 1.6, creado con **Adobe InDesign 19.5**. Texto real (no escaneado). | Ruta vectorial: extraer y recomponer texto, sin OCR para el texto principal. |
| 2 | Fuentes embebidas **subset** (prefijos `RATXAA+`, `PXULYE+`…): DIN2014 (Regular/Italic/Bold/Demi/DemiItalic/BoldItalic) para cuerpo, **Fleisch-Wolf** y **Fleisch-Wurst** para títulos/números/símbolos, MinionPro (4 caracteres). | Sustitutas obligatorias. Mapa de fuentes por rol (sección 7). |
| 3 | El cuerpo es DIN2014 10 pt (9 pt en pies), títulos 13–27 pt, cabeceras de sección 11–14 pt. Colores: texto `#231F20`, subtítulos `#1D1845`, acentos `#812C40`, blanco sobre cajas granate. | Capturar color/tamaño/peso/cursiva por span. |
| 4 | **Capas OCG**: `Backgrounds`, `Text`, `Art & Components`, `Page Numbers` (+ `Grilles et repères` oculta). | Insertar el texto nuevo dentro de la capa `Text` (parámetro `oc=`) para conservar la estructura de capas. |
| 5 | Hay entre 63 y **9.547 dibujos vectoriales** por página y hasta 184 imágenes por página. | El render debe tocar *solo* texto. No rasterizar páginas. |
| 6 | **Redacción solo de texto funciona**: `page.apply_redactions(images=PDF_REDACT_IMAGE_NONE, graphics=PDF_REDACT_LINE_ART_NONE, text=PDF_REDACT_TEXT_REMOVE)` elimina el texto original y deja imágenes y vectores intactos (30/30 imágenes conservadas en p.6; fondo de encaje intacto). También elimina texto dentro de *Form XObjects* (p.4: 0 caracteres restantes). | Estrategia central confirmada. Pasar `fill=False` en `add_redact_annot` para no pintar rectángulos. |
| 7 | **Reinserción con fuente sustituta funciona**: `insert_textbox` con Barlow TTF dejó posición, color, negrita/cursiva correctos y glifos `ñ á é í ó ú ¿ ¡` correctos. `insert_textbox` devuelve valor **negativo** si no cabe (y no dibuja). | El ajuste (fit) debe medir/probar antes de dibujar. |
| 8 | Los bloques de PyMuPDF (`get_text("dict")`) corresponden bien a **párrafos** (p.6: 26 bloques ≈ 26 párrafos/rótulos). | Un bloque ≈ una unidad de traducción; fusionar solo cuando haga falta. |
| 9 | Fuentes libres verificadas con cobertura completa de `ñáéíóúü¿¡ÑÁÉÍÓÚ`: **Barlow** (400/400i/700/700i), **Pirata One**, **Grenze Gotisch** (vía `@fontsource/*` en npm → `.woff` → `.ttf` con `fontTools`). | Punto de partida del mapa de fuentes. |

### 2.2 Casos difíciles detectados

1. **Texto de portada sobre curva** (“Rulebook”, p.1): un span por letra con posiciones/ángulos distintos (Fleisch-Wolf 29 pt, blanco). Hay 3 líneas no horizontales en el documento.
2. **Insignias numeradas inline** (p.4: ❶❷❸…, p.6 «+1»): el número es un glifo (Fleisch-Wurst/Wolf, blanco) sobre un círculo vectorial/imagen; aparecen *dentro* de párrafos (“…build a game board ❶. Any unused…”). Si el párrafo se recompone, la insignia gráfica queda en el sitio viejo.
3. **Texto minúsculo decorativo** (p.4): 87 spans de 2–3 pt dentro de las hojas de jugador (ilegibles a tamaño real).
4. **Texto dentro de imágenes rasterizadas** (hojas de jugador, cartas, fichas con números): no es extraíble como texto.
5. **Caracteres no traducibles mezclados**: números, `+1`, `≥15`, `A–G`, números de página, créditos, URLs, ©, nombres propios (“Barony”, “Grail Games”, “Marc André”).
6. Expansión del español: +15–30 % de longitud; cajas ajustadas (rótulos centrados bajo iconos, pies de figura cursivos, tablas de cartas).
7. Referencias cruzadas: “see page 6”, “Action E: Noble Title” → las páginas no cambian, pero la terminología debe ser consistente.

### 2.3 Pendiente de validar (hacerlo en el spike del hito indicado)

- `insert_htmlbox` (HTML/CSS con `<b>`, `<i>`, justificado, `scale_low`) para texto mixto → **M2**.
- Calidad visual de D-DIN / Barlow frente a DIN2014, y de Pirata One / Grenze Gotisch frente a Fleisch-Wolf → **M2** (comparar a ojo; el mapa es editable).
- Texto sobre curva (glifo a glifo con matriz de rotación) → **M7**.
- Reubicación de insignias inline (mover el círculo gráfico) → **M7**.
- Tamaño de salida: debe quedar ≈ tamaño original (las imágenes no se recomprimen) → **M1**.

---

## 3. Decisiones de arquitectura

```
┌────────────┐  HTTP/SSE   ┌──────────────────────────┐  spawn + JSON-lines  ┌─────────────────────┐
│  Frontend  │ ──────────► │  Backend Node (Fastify)  │ ───────────────────► │  Worker Python      │
│ Vite+React │ ◄────────── │  jobs, API, traducción   │ ◄─────────────────── │  PyMuPDF (pdftr)    │
│ + Tailwind │             │  (SDK Anthropic)         │   progreso/errores   │  extract/render/QA  │
└────────────┘             └───────────┬──────────────┘                      └─────────────────────┘
                                       │ filesystem  data/jobs/<id>/...  (+ SQLite para metadatos)
```

**Decisiones clave**

1. **Pipeline en 3 etapas desacopladas por un JSON intermedio (IR)**: `extract` (Python) → `translate` (Node) → `render` (Python). Permite revisar/editar traducciones entre etapas, re-renderizar solo algunas páginas y probar cada etapa de forma aislada.
2. **PyMuPDF como motor PDF** (redacción selectiva de texto, inserción de texto/HTML, capas, rasterizado de previews). ⚠️ **Licencia AGPL-3.0** (o comercial de Artifex): válido para uso personal/local o si se publica el código bajo AGPL. Si se va a ofrecer como servicio cerrado hay que comprar licencia o rehacer el motor con alternativas permisivas (mucho más trabajo). Documentarlo en el README.
3. **Python no expone HTTP**: Node lo invoca como subproceso (`python -m pdftr <cmd> --job <dir>`), con progreso por JSON-lines en stdout. Más simple y robusto que un segundo servidor; cola con concurrencia limitada.
4. **Traducción en Node** con el SDK de Anthropic (`@anthropic-ai/sdk`) detrás de una interfaz `TranslationProvider` (permite añadir DeepL u otros). Modelo por defecto configurable (`claude-sonnet-5-5`; opción `claude-opus-5-5` para máxima calidad). Salida estructurada vía *tool use* con esquema JSON. Prompt caching del system prompt + glosario.
5. **Previews renderizadas en servidor** (PNG con PyMuPDF) en vez de pdf.js: idénticas al resultado final, sin discrepancias de render, y permiten superponer cajas de unidades.
6. **Fuentes sustitutas empaquetadas** en `/fonts` (OFL), con archivo `font-map.json` editable. Si el usuario dispone de las fuentes originales con licencia, las coloca en `/fonts/custom/` y el mapa las prioriza (siempre que cubran los glifos).
7. **Idempotencia**: cada etapa lee de `data/jobs/<id>/` y escribe artefactos versionados; re-ejecutar una etapa no rompe las demás. Caché de traducciones por hash.

---

## 4. Estructura del repositorio (monorepo con npm workspaces)

```
pdf-translater/
├─ package.json                  # workspaces: client, server ; scripts dev/build/test
├─ README.md                     # instalación, licencias (AGPL PyMuPDF), uso
├─ .env.example
├─ docker-compose.yml, Dockerfile
├─ client/                       # Vite + React (JS) + Tailwind
│  ├─ index.html, vite.config.js, tailwind (v4: @tailwindcss/vite)
│  └─ src/
│     ├─ main.jsx, App.jsx, index.css
│     ├─ api/                    # fetch + SSE helpers
│     ├─ pages/                  # Home (subida), JobPage (progreso/revisión/descarga)
│     ├─ components/             # Dropzone, StageStepper, PageViewer, UnitList, UnitEditor,
│     │                          # GlossaryEditor, FontMapEditor, QaReport, SplitCompare
│     └─ hooks/, lib/
├─ server/                       # Node 22, Fastify
│  └─ src/
│     ├─ index.js, config.js
│     ├─ routes/                 # jobs, translations, previews, glossaries, fonts, health
│     ├─ services/
│     │  ├─ jobManager.js        # estados, cola (p-queue), SSE broadcaster
│     │  ├─ pythonRunner.js      # spawn, parseo JSON-lines, timeouts, cancelación
│     │  ├─ store.js             # SQLite (better-sqlite3) + archivos
│     │  └─ translator/          # index.js, anthropicProvider.js, prompt.js, glossary.js,
│     │                          # batching.js, validate.js, cache.js
│     └─ test/
├─ python/
│  ├─ requirements.txt           # pymupdf, pillow, numpy, scikit-image, pytest, langdetect(opc.)
│  ├─ pdftr/
│  │  ├─ cli.py                  # subcomandos: extract | render | preview | qa | fonts-check
│  │  ├─ ir.py                   # dataclasses/esquema del IR (versión)
│  │  ├─ extract.py              # spans → líneas → bloques; obstáculos; capas
│  │  ├─ classify.py             # translatable / keep / decorative; roles
│  │  ├─ atoms.py                # insignias inline, texto sobre curva
│  │  ├─ fonts.py                # font-map, métricas, cobertura de glifos
│  │  ├─ fit.py                  # algoritmo de ajuste
│  │  ├─ render.py               # redacción + tipografía
│  │  ├─ qa.py                   # integridad del arte, residuos en inglés, informe
│  │  └─ progress.py             # emisión JSON-lines
│  └─ tests/
├─ fonts/                        # barlow-*.ttf, pirata-one.ttf, grenze-gotisch.ttf, font-map.json, README (licencias OFL)
├─ glossaries/                   # boardgames-es.json (base) ; <juego>.json por proyecto
├─ PLAN.md                       # este documento (raíz)
├─ docs/
│  └─ spikes/                    # analyze.py, proto.py (referencia validada)
├─ tests/fixtures/               # barony.pdf (copiar el ejemplo del usuario)
└─ data/                         # (gitignored) jobs/<id>/…
```

---

## 5. Modelo de datos intermedio (IR)

`data/jobs/<id>/ir.json` (generado por `extract`, versión `ir_version: 1`):

```jsonc
{
  "ir_version": 1,
  "source": { "filename": "barony.pdf", "sha256": "…", "pages": 12, "producer": "Adobe PDF Library 17.0" },
  "ocgs": { "text": 5115, "backgrounds": 5114, "art": 5116, "page_numbers": 5117 },
  "pages": [{
    "index": 6, "width": 595, "height": 794, "rotation": 0,
    "obstacles": [ { "kind": "image|drawing", "bbox": [x0,y0,x1,y1] } ],   // para calcular espacio libre
    "units": [{
      "id": "p6-u03",
      "kind": "paragraph|heading|caption|label|bullet|decorative|keep",
      "translate": true,
      "reason_keep": null,                    // "numeric", "symbol", "tiny", "credit", "url", "llm-flag"
      "bbox": [x0,y0,x1,y1],                  // unión de líneas
      "redact_rects": [[…]],                  // rects ajustados por línea (reducidos ~0.5 pt)
      "lines": [{ "bbox": [...], "origin": [x,y], "dir": [1,0] }],
      "spans": [{ "text": "…", "font": "DIN2014-Bold", "size": 10.0, "color": "#231F20",
                  "bold": true, "italic": false, "bbox": [...] }],
      "source_text": "The player replaces <b>any</b> (or all!) …",   // con <b>/<i> y marcadores ⟦a1⟧
      "style": { "font_role": "body|body-bold|body-italic|display|label",
                 "size": 10.0, "line_height": 12.0, "color": "#231F20",
                 "align": "left|center|right|justify", "rotation": 0,
                 "on_dark_bg": false },
      "layout": { "max_grow": { "down": 14, "right": 0, "left": 0, "up": 0 },   // espacio libre medido
                  "char_capacity_est": 210 },
      "atoms": ["p4-a2"],                     // insignias/íconos inline asociados
      "ocg": 5115
    }],
    "atoms": [{ "id": "p4-a2", "type": "badge", "bbox": […], "glyph": "1", "shape": {…vector|image ref…} }]
  }]
}
```

`translations.json`:
```jsonc
{ "target_lang": "es-419", "model": "claude-sonnet-5-5", "glossary_hash": "…",
  "units": { "p6-u03": { "text": "…", "status": "auto|edited|shortened|keep", "notes": [] } } }
```

`render_report.json` (por unidad): `{ id, font_scale, line_scale, tracking, grew:{…}, overflow:bool, status:"ok|tight|overflow|skipped" }`.

---

## 6. Pipeline detallado

### 6.1 `extract` (Python)

1. Abrir con PyMuPDF. Abortar con error claro si: cifrado, 0 páginas, o ninguna página con texto (→ aviso de “PDF escaneado, no soportado en MVP”).
2. Por página: `get_text("dict")` para spans (fuente, tamaño, color, flags, bbox, origin, dir); `get_drawings()` y `get_image_info()` para **obstáculos**; `get_texttrace()` si se necesita la capa (OCG) de cada span.
3. **Segmentación**: bloque PyMuPDF → unidad. Casos especiales:
   - Unir líneas con guion final (`-`) sin espacio; ignorar *soft hyphen*.
   - Dividir un bloque si hay saltos de estilo/tamaño grandes (p. ej. título + párrafo fusionados).
   - Spans de 1 carácter con ángulo variable en la misma línea → candidato a **texto sobre curva** (atoms).
4. **Estilo**: fuente dominante del bloque, tamaño, color, alineación inferida (comparar bordes izquierdo/derecho/centro de las líneas; `justify` si los bordes derechos coinciden y no es la última línea), interlineado = diferencia media entre `origin.y` de líneas.
5. **Fondo oscuro** (`on_dark_bg`): color de texto claro o rectángulo de relleno oscuro debajo → útil para QA de contraste.
6. **Espacio libre** (`layout.max_grow`): para cada dirección, distancia hasta el obstáculo/unidad más cercano que se solape en el eje perpendicular, limitada por margen de página (≥ 18 pt). Estimar `char_capacity_est` = área disponible / (ancho medio de carácter × interlineado).
7. Emitir progreso por página; guardar `ir.json` y miniaturas `previews/orig/p{n}.png`.

### 6.2 `classify` (reglas deterministas, el LLM puede afinar)

`translate=false` (con `reason_keep`) cuando:
- Solo dígitos/símbolos/puntuación (`+1`, `≥15`, `#1 =`, `A`, `1-7`) → `numeric|symbol`.
- Tamaño < `MIN_READABLE_PT` (por defecto **4 pt**) → `tiny` (decorativo, p. ej. hojas de jugador p.4). *No se redacta ni se toca.*
- Spans blancos de 1 carácter sobre gráfico (insignias) → `badge` → pasan a `atoms`.
- Números de página (capa `Page Numbers` o posición en pie con solo un número).
- URLs, correos, copyright (©), créditos con nombres propios (“Design: Marc André”: traducir solo la etiqueta “Design” → **opción** `translate_credit_labels`, por defecto sí; el nombre se mantiene).
- Lo que el LLM marque con `"keep": true` en la fase de traducción (nombres de marca, etc.).

### 6.3 `translate` (Node)

**Entrada:** unidades con `translate=true`. **Lotes:** 1–3 páginas por petición (con la página anterior/siguiente como contexto de solo lectura), para mantener coherencia y no exceder contexto.

**Prompt (system), puntos obligatorios:**
- Rol: traductor profesional de reglamentos de juegos de mesa EN→ES (variante configurable: `es-419` por defecto, `es-ES`).
- Registro configurable: `tu` (por defecto), `usted`, `impersonal`. Consistente en todo el documento.
- **Preservar** exactamente: etiquetas `<b>…</b>` / `<i>…</i>`, marcadores `⟦a1⟧`, números, símbolos (`+1`, `≥15`), referencias de página (“p.5”), mayúsculas de nombres propios, nombre del juego.
- **Glosario obligatorio** (ver 14). Nunca variar un término del glosario.
- Respetar **presupuesto de longitud**: cada unidad lleva `max_chars` (≈ `char_capacity_est`); prefiere formulaciones concisas sin perder reglas. Para rótulos de 1–3 palabras, traducción corta equivalente.
- No añadir ni omitir información; no corregir errores del original; no unir ni dividir unidades.
- Salida: llamada a herramienta `submit_translations` con `{ translations: [{ id, text, keep?: boolean, note?: string }] }`.

**Validaciones automáticas (`validate.js`)** — si fallan, reintento con mensaje de corrección (máx. 2) y luego se marca `status: "needs_review"`:
- Mismo conjunto de marcadores `⟦…⟧` y etiquetas balanceadas.
- Todos los números del original presentes en la traducción.
- Términos del glosario respetados (búsqueda de la forma prohibida).
- Longitud ≤ `max_chars × 1.25` (si excede, se acepta pero se marca para posible *shorten*).

**Caché:** clave `sha256(source_text + lang + register + model + glossary_hash + promptVersion)`.
**Concurrencia/errores:** reintentos con backoff exponencial ante 429/5xx; límite de concurrencia configurable; coste estimado mostrado en la UI antes de ejecutar (tokens aprox.).
**Operación `shorten(unit, target_chars)`**: nueva petición pidiendo una versión más corta; se invoca desde el renderizador (vía informe) o manualmente en la UI.

### 6.4 `render` (Python) — el corazón del sistema

Por página, desde el **PDF original** (nunca encadenar sobre una salida previa):

1. **Redactar** solo las unidades traducibles: `page.add_redact_annot(rect, fill=False)` por cada `redact_rects` (rects *por línea*, ligeramente reducidos para no tocar glifos vecinos) y luego
   `page.apply_redactions(images=PDF_REDACT_IMAGE_NONE, graphics=PDF_REDACT_LINE_ART_NONE, text=PDF_REDACT_TEXT_REMOVE)`.
   Las unidades `keep` no se redactan (permanecen tal cual en el PDF).
2. **Componer** cada unidad con el algoritmo de ajuste (6.4.1) e insertar el texto con la fuente mapeada, color y alineación originales, dentro de la capa OCG `Text` (`oc=<xref>`).
3. **Atoms** (M7): reubicar insignias y dibujar texto sobre curva.
4. Guardar con `garbage=3, deflate=True` **sin recomprimir imágenes**; incrustar solo los subsets de fuentes usados (`doc.subset_fonts()`); conservar metadatos y marcadores; actualizar `title`/`lang`.
5. Soportar `--pages 3,6,7` para re-render parcial (salida a `out/pages/p{n}.pdf` + ensamblado final con `insert_pdf` o re-proceso completo; elegir la opción más simple que mantenga las capas intactas).

#### 6.4.1 Algoritmo de ajuste (`fit.py`)

Entrada: texto traducido (con `<b>`/`<i>`), `style`, caja base `bbox`, `max_grow`. Parámetros en config (valores iniciales sugeridos):

| Parámetro | Valor |
|-----------|-------|
| `MIN_FONT_SCALE` (suave) | 0.85 |
| `HARD_MIN_FONT_SCALE` | 0.70 |
| `MIN_LINE_SCALE` | 0.92 (interlineado) |
| `MAX_TRACKING` | −0.02 em (solo si no es mayúscula/display) |
| `MAX_GROW` | `layout.max_grow` (≤ 14 pt por defecto) |

Pasos (se detiene en el primero que cabe):
0. **Normalización de métricas**: `k = ancho_medio(fuente_original) / ancho_medio(sustituta)` sobre una cadena de muestra; tamaño inicial = `size × k` (limitado a [0.9, 1.1]).
1. Probar a tamaño nominal en `bbox` (sin dibujar: medir con `pymupdf.Font.text_length` / `Story` o `insert_htmlbox` sobre una página temporal; **nunca** probar dibujando en la página real).
2. Interlineado → hasta `MIN_LINE_SCALE`.
3. Crecer la caja en direcciones permitidas hasta `MAX_GROW` (preferencia: abajo, luego el eje de alineación; para centrado, simétrico).
4. Tracking negativo leve.
5. Reducir fuente hasta `MIN_FONT_SCALE` (búsqueda binaria).
6. **Pedir versión más corta** al traductor (`shorten`, objetivo = capacidad medida) → repetir 1–5 una vez.
7. Último recurso: reducir hasta `HARD_MIN_FONT_SCALE`; si sigue sin caber → `status: "overflow"`, dibujar de todos modos (con recorte visible no; preferir sobrepasar suavemente) y **listar en el informe**.

Reglas adicionales:
- Rótulos de 1–2 líneas centrados bajo iconos: **no cambiar el centro** de la caja; ajustar sobre todo el tamaño.
- Texto `justify`: solo si el ancho de espacio resultante ≤ 2× el normal; si no, `left`.
- No traspasar bordes de la página (margen ≥ 12 pt) ni solaparse con otras unidades ni obstáculos de tipo `image` (los `drawing` de fondo se permiten).
- Mayúsculas/small-caps originales se conservan con `str.upper()` previo si el rol lo marca.
- Si un glifo no existe en la fuente principal → fallback encadenado (Noto Sans / DejaVu) por carácter.

#### 6.4.2 Casos especiales (M7)

- **Insignias inline** (`⟦a1⟧`): el traductor conserva el marcador; el compositor calcula la posición final del marcador tras el reflujo; se **elimina** el gráfico original (redacción de gráficos limitada al rect de la insignia, p. ej. `PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED` / eliminación de imagen sólo en ese rect) y se **redibuja** el círculo (vector con el mismo relleno) o se re-inserta la imagen recortada, más el dígito, en la nueva posición. Si no se puede reubicar de forma segura → mantener posición original y reservar un hueco neutro; marcar `warn:atom_unmoved`.
- **Texto sobre curva** (portada “Rulebook”): ajustar un arco/baseline a las posiciones de cada glifo; colocar glifos de la traducción (“Reglamento”) con matriz de rotación y escalado para ocupar el mismo arco. Si el nº de caracteres difiere mucho, escalar el espaciado. Fallback: dejar sin traducir y avisar.
- **Texto minúsculo (< 4 pt)**: se deja intacto y se registra en el informe como `decorative_untouched`.
- **Texto en imágenes**: detección (OCR de aviso) → ver 6.5 y sección 13.

### 6.5 `qa` (Python) — verificación automática

1. **Integridad del arte**: rasterizar original y salida (100 dpi), enmascarar la unión de `bbox` de unidades traducidas (dilatadas 3 px) y comparar el resto (SSIM/diferencia media). Objetivo: **diferencia < 0,5 % de píxeles** fuera de las máscaras.
2. **Sin residuos en inglés**: extraer texto de la salida; detectar palabras inglesas frecuentes (stopwords EN) o `langdetect` por unidad. Reportar unidades `translate=true` que aún contengan inglés.
3. **Desbordes**: contar unidades `overflow`/`tight`, `font_scale` mínimo y distribución.
4. **Texto residual en imágenes**: rasterizar la **salida** por regiones sin unidades y pasar `tesseract` (instalado en el entorno de desarrollo) con idioma `eng`; listar regiones con texto legible en inglés (aviso, no error).
5. **Validez del PDF**: `qpdf --check`; fuentes incrustadas; tamaño de salida ≤ 1,1× original.
6. Informe `qa_report.json` + HTML ligero en la UI (miniaturas con cajas de color: verde ok / ámbar tight / rojo overflow / gris sin tocar).

---

## 7. Fuentes

Mapa inicial (`fonts/font-map.json`; editable desde la UI):

| Original | Rol | Sustituta inicial | Alternativas a evaluar |
|----------|-----|-------------------|------------------------|
| DIN2014-Regular | body | **Barlow 400** | D-DIN (OFL), Roboto Condensed |
| DIN2014-Italic | body-italic | **Barlow 400 Italic** | |
| DIN2014-Bold / Demi | body-bold | **Barlow 700 / 600** | |
| DIN2014-BoldItalic / DemiItalic | body-bold-italic | **Barlow 700 Italic** | |
| Fleisch-Wolf (títulos 13–29 pt) | display | **Pirata One** | Grenze Gotisch 700, UnifrakturCook |
| Fleisch-Wurst (números/símbolos) | symbol | Misma que display; **no se traducen** (`keep`) | |
| MinionPro | serif | EB Garamond / Crimson | |

Procedimiento: `npm i @fontsource/barlow @fontsource/pirata-one @fontsource/grenze-gotisch` → convertir `.woff` a `.ttf` con `fontTools` (`TTFont(path); f.flavor=None; f.save(...)`) → guardar en `/fonts` con su licencia OFL. El comando `pdftr fonts-check` valida que cada fuente cubra los caracteres del idioma destino (para `es`: `ñáéíóúüÑÁÉÍÓÚÜ¿¡«»—…`). Para otros idiomas latinos, ampliar el conjunto; para no latinos (CJK, cirílico, árabe) queda fuera del MVP.

---

## 8. Backend Node (Fastify)

**Stack:** Node 22, Fastify, `@fastify/multipart`, `@fastify/cors` (solo dev), `better-sqlite3`, `p-queue`, `@anthropic-ai/sdk`, `pino`. Tests con `vitest` (servicio de traducción con SDK mockeado).

**Estados del job:** `queued → analyzing → translating → rendering → qa → done` | `failed` | `cancelled`. Opción `reviewBeforeRender` (por defecto `false`): si `true`, se detiene en `awaiting_review` tras traducir.

**Endpoints**

| Método | Ruta | Descripción |
|--------|------|-------------|
| POST | `/api/jobs` | multipart: `file` (PDF) + opciones (`targetLang`, `register`, `model`, `glossaryId`, `reviewBeforeRender`). Valida cabecera `%PDF`, tamaño máx., no cifrado. Devuelve `{ id }`. |
| GET | `/api/jobs/:id` | Estado, etapa, progreso (%), conteos, errores. |
| GET | `/api/jobs/:id/events` | **SSE**: eventos `stage`, `progress`, `warning`, `done`, `error`. |
| GET | `/api/jobs/:id/units?page=` | Unidades (id, bbox, texto original, traducción, estado, informe de ajuste). |
| PATCH | `/api/jobs/:id/units/:uid` | Editar traducción / `translate` on-off / override de fuente o tamaño. |
| POST | `/api/jobs/:id/translate` | (Re)traducir todo, una página o unidades concretas; `{ shorten: {uid,target} }`. |
| POST | `/api/jobs/:id/render` | Re-render completo o `pages:[…]`. |
| GET | `/api/jobs/:id/pages/:n/preview?variant=orig\|out&dpi=` | PNG (cacheado). |
| GET | `/api/jobs/:id/download` | PDF final (`Content-Disposition` con nombre `*_es.pdf`). |
| GET | `/api/jobs/:id/report` | `qa_report.json`. |
| GET/PUT | `/api/glossaries`, `/api/glossaries/:id` | Glosarios. |
| GET/PUT | `/api/fonts/map` | Mapa de fuentes. |
| DELETE | `/api/jobs/:id` | Borra artefactos. |
| GET | `/api/health` | Versiones (node, python, pymupdf), clave API presente (bool). |

**`pythonRunner.js`:** `spawn('python', ['-I','-m','pdftr', cmd, '--job', dir, …])` (venv configurable `PYTHON_BIN`), lectura línea a línea de JSON (`{event:"progress", page, total, msg}`), timeout por etapa, cancelación con `SIGTERM`, captura de stderr para el informe de error. **Sin red** para el proceso Python (no la necesita).

**Seguridad y robustez:** UUID v4 para ids, nombres de archivo saneados (nunca usar el nombre subido en rutas), límite de tamaño (`MAX_UPLOAD_MB=100`), rate-limit básico, TTL de limpieza (`JOB_TTL_HOURS=24`), clave de API solo en servidor, CORS cerrado en producción, tratar el PDF como no confiable (Python en proceso aislado, `-I`).

---

## 9. Frontend (Vite + React JS + Tailwind CSS)

**Stack:** Vite, React 18/19 (JSX), Tailwind CSS (v4 con `@tailwindcss/vite`), React Router, TanStack Query para datos, `EventSource` para SSE. Proxy `/api` → Node en dev. Interfaz en español, responsive, accesible (foco visible, `aria-live` para progreso, contraste AA).

**Pantallas**

1. **Inicio:** *dropzone* (arrastrar/soltar o elegir PDF; validación local de tipo/tamaño), selector de idioma destino, registro (tú/usted/impersonal), modelo (Rápido / Calidad), glosario (selector + “editar”), casilla “Revisar antes de generar el PDF”. Aviso de coste/tokens estimado tras el análisis.
2. **Progreso:** `StageStepper` (Analizando → Traduciendo → Maquetando → Verificando), barra de progreso por página, registro de avisos en vivo, botón Cancelar.
3. **Revisión / resultado (la pantalla principal):**
   - Izquierda: `PageViewer` con **comparador original ↔ traducido** (lado a lado o deslizador) y miniaturas de página; cajas de unidades superpuestas coloreadas por estado de ajuste (ok/tight/overflow/sin tocar).
   - Derecha: `UnitList` de la página (texto original, traducción editable, indicadores), acciones por unidad: **Acortar**, **Re-traducir**, **Mantener sin traducir**, override de tamaño/fuente. Botón **Re-renderizar página**.
   - Pestañas: *Glosario* (editar términos y re-aplicar), *Fuentes* (editar `font-map`), *Informe QA* (desbordes, residuos en inglés, texto en imágenes sin traducir, insignias no movidas).
   - **Descargar PDF** (siempre visible) y **Descargar informe**.
4. **Historial** simple (trabajos recientes en `localStorage` + API), con borrar.

**Detalles de UX:** previews con *lazy loading* y placeholder; atajos de teclado ←/→ entre páginas; deshacer última edición por unidad; persistencia de la vista en la URL (`/jobs/:id?page=6`); modo oscuro opcional vía clase de Tailwind.

---

## 10. Configuración (`.env.example`)

```
ANTHROPIC_API_KEY=
TRANSLATION_MODEL=claude-sonnet-5-5          # alternativa: claude-opus-5-5
TRANSLATION_CONCURRENCY=3
DEFAULT_TARGET_LANG=es-419
DEFAULT_REGISTER=tu
PYTHON_BIN=python/.venv/bin/python
DATA_DIR=./data
MAX_UPLOAD_MB=100
JOB_TTL_HOURS=24
MIN_READABLE_PT=4
MIN_FONT_SCALE=0.85
HARD_MIN_FONT_SCALE=0.70
MAX_GROW_PT=14
PORT=3001
```

---

## 11. Hitos y criterios de aceptación

> Fixture de referencia: `tests/fixtures/barony.pdf`.

### M0 — Andamiaje (≈ 0,5 día)
Monorepo, `npm run dev` levanta Vite + Fastify, venv Python con PyMuPDF, `/api/health` responde con versiones. Copiar `docs/spikes/*`.
**Aceptación:** `npm run dev` funciona; `pytest` y `vitest` corren (aunque sea con un test trivial).

### M1 — Extracción + render “identidad” (núcleo, ≈ 2 días)
`pdftr extract` produce `ir.json`; `pdftr render` con traducción = texto original (round-trip) usando fuentes sustitutas.
**Aceptación:**
- Las 12 páginas de `barony.pdf` se procesan sin error; `qpdf --check` OK.
- Integridad del arte (6.5-1) < 0,5 % fuera de máscaras; imágenes embebidas idénticas en número y bytes.
- Tamaño de salida ≤ 1,1× original.
- Revisión visual: el texto cae en el lugar original (± 2 pt) en todas las páginas, **salvo** casos especiales aún no tratados (portada, insignias).

### M2 — Motor de ajuste + fuentes (≈ 2 días)
`fit.py` completo, `font-map.json`, spike de `insert_htmlbox` (estilos mixtos), evaluación visual de sustitutas.
**Aceptación:** con una **pseudo-traducción** que alarga cada texto un 30 % (modo de prueba `--pseudo-expand 1.3`), ≥ 95 % de las unidades cabe con `font_scale ≥ 0,85`; el resto se informa; ninguna unidad invade imágenes ni otras unidades; los glifos `ñáéíóúü¿¡` se ven bien.

### M3 — Servicio de traducción (≈ 1,5 días)
`TranslationProvider` + proveedor Anthropic, prompt, glosario base (`boardgames-es.json`), lotes, validaciones, reintentos, caché, `shorten`.
**Aceptación:** tests con SDK mockeado cubren: marcadores/etiquetas preservados, glosario respetado, reintento por validación, caché hit. Prueba real con `barony.pdf` (con clave): 100 % de unidades traducidas, 0 violaciones de glosario, términos de la sección 14 consistentes.

### M4 — API y orquestación (≈ 1,5 días)
Jobs, cola, SSE, `pythonRunner`, store, previews, descarga, limpieza TTL.
**Aceptación:** `curl` subiendo `barony.pdf` termina en `done` y `GET /download` devuelve un PDF válido; cancelación funciona; subida de un archivo no-PDF o cifrado devuelve 4xx con mensaje claro; tests de integración con Python real.

### M5 — Frontend base (≈ 2 días)
Inicio, progreso, resultado con comparador y descarga.
**Aceptación:** flujo completo desde el navegador con `barony.pdf`; progreso en vivo; comparador funcional; sin errores de consola; Lighthouse accesibilidad ≥ 90.

### M6 — Revisión y edición (≈ 2 días)
`UnitList`/`UnitEditor`, acortar/re-traducir, re-render por página, editor de glosario y de mapa de fuentes, informe QA.
**Aceptación:** editar una traducción y re-renderizar solo esa página refleja el cambio en < 10 s; “Acortar” reduce longitud y resuelve un desborde de ejemplo; cambios persisten al recargar.

### M7 — Casos especiales (≈ 2–3 días)
Insignias inline reubicables, texto sobre curva (portada), texto minúsculo, aviso de texto en imágenes (OCR).
**Aceptación:** en `barony.pdf`: portada traducida con curvatura equivalente; insignias de p.4 (❶–❼) quedan sobre su círculo en la nueva posición dentro del párrafo; sin “+1” huérfanos; el informe QA lista las regiones rasterizadas con inglés (hojas de jugador, cartas).

### M8 — Endurecimiento y entrega (≈ 1–2 días)
Docker (python3.12 + node22 + tesseract + qpdf), README (instalación, licencias AGPL/OFL), e2e con Playwright (flujo feliz), pruebas con 2 PDFs adicionales (otro editorial, otro con más columnas).
**Aceptación:** `docker compose up` funciona desde cero; e2e verde; documentación completa.

---

## 12. Estrategia de pruebas

- **Python (pytest):** segmentación (guiones, estilos mixtos), clasificación (numérico/tiny/badge), `fit` (casos sintéticos con cajas conocidas), cobertura de glifos, redacción solo de texto (el número de imágenes y dibujos no cambia), QA de integridad.
- **Node (vitest):** validadores de traducción, batching, caché, rutas con `fastify.inject`, runner con Python simulado.
- **E2E (Playwright):** subida → progreso → descarga → comparación.
- **Golden visuales:** guardar PNG de referencia de 3 páginas clave (p.1 portada, p.4 setup, p.6 construir) y comparar con tolerancia.
- **Pseudo-traducción** (`--pseudo-expand`) como prueba de estrés permanente de la maquetación sin gastar tokens.

---

## 13. Riesgos y mitigaciones

| Riesgo | Impacto | Mitigación |
|--------|---------|------------|
| **Licencia AGPL de PyMuPDF** | Legal si se distribuye como servicio cerrado | Documentar; uso local/personal OK; alternativa: licencia comercial de Artifex. |
| **Texto dentro de imágenes** (hojas de jugador, cartas, fichas) | Parte del contenido queda en inglés | MVP: detectar y **avisar** (OCR). Fase futura: OCR + *inpainting* + re-dibujado (OpenCV/LaMa) y/o recomposición con revisión humana. |
| **Fuentes originales no reutilizables** | Aspecto tipográfico distinto | Mapa por rol + soporte de fuentes propias en `/fonts/custom`; evaluación visual en M2. |
| **Expansión del español** | Desbordes | Presupuesto de longitud al LLM + cascada de ajuste + `shorten` + informe. |
| **Insignias y texto sobre curva** | Fidelidad visual | Hito dedicado (M7) con fallback seguro (mantener y avisar). |
| **PDFs con texto convertido a curvas** | No extraíble | Detección por OCR de residuos; aviso. |
| **Coste/latencia de LLM** | Experiencia | Caché, lotes, modelo rápido por defecto, estimación previa. |
| **Calidad de traducción** | Reglas ambiguas | Glosario + revisión humana en UI + traducción fiel con notas del modelo. |
| **PDFs maliciosos** | Seguridad | Proceso aislado, límites de tamaño/tiempo, sin red para Python, `-I`. |
| **Páginas con rotación / columnas complejas** | Segmentación errónea | Normalizar rotación, heurística de columnas, edición manual de unidades en UI. |

**Fuera de alcance MVP / futuro:** traducción de texto rasterizado; escritura de derecha a izquierda y CJK; edición visual de cajas arrastrables en la UI; OCR para PDFs escaneados; autenticación multiusuario y cuotas; traducción por lotes de varios PDFs; extracción automática de glosario por juego (“pasada 0”).

---

## 14. Glosario base de juegos de mesa (EN→ES) — `glossaries/boardgames-es.json`

Formato: `{ "term": "Knight", "es": "Caballero", "plural": "Caballeros", "forbid": ["Jinete"], "note": "pieza" }`.

Semilla extraída de `barony.pdf` (revisable por el usuario):

| EN | ES |
|----|----|
| Knight(s) | Caballero(s) |
| Village(s) | Aldea(s) |
| Stronghold(s) | Fortaleza(s) |
| City / Cities | Ciudad / Ciudades |
| Terrain tile(s) | Loseta(s) de terreno |
| Scoreboard | Tablero de puntuación |
| Resource token(s) | Ficha(s) de recurso |
| Control token(s) | Ficha(s) de control |
| Magic token(s) | Ficha(s) de magia |
| Spell tile(s) | Loseta(s) de hechizo |
| Hero card(s) | Carta(s) de héroe |
| Player sheet / Reference sheet | Hoja de jugador / de referencia |
| Scoring counter | Marcador de puntuación |
| First player token | Ficha de jugador inicial |
| Victory points | Puntos de victoria |
| Mountains / Forests / Plains / Fields / Lakes | Montañas / Bosques / Llanuras / Campos / Lagos |
| Mysterious Location | Lugar misterioso |
| Action: Recruit / Move / Construct / New City / Expedition / Noble Title | Acción: Reclutar / Mover / Construir / Nueva ciudad / Expedición / Título nobiliario |
| Baron / Baroness → Viscount / Viscountess → Count / Countess → Marquis / Marchioness → Duke / Duchess | Barón / Baronesa → Vizconde / Vizcondesa → Conde / Condesa → Marqués / Marquesa → Duque / Duquesa |
| King / Queen | Rey / Reina |
| Ruler of All | Soberano de Todos (a validar con el usuario) |
| Sorcery / Heroes (expansions) | Hechicería / Héroes |
| Spells: Charm, Velocity, Illusion, Teleport, Portal, Tornado, Abundance, Petrify, Sanctuary | Encanto, Velocidad, Ilusión, Teletransporte, Portal, Tornado, Abundancia, Petrificar, Santuario |
| Heroes: Master Recruiter, Musterer, Berserker, Sneak, Rebuilder, Expansionist, Sly One, Spy, Influencer, Sorcerer, Vanisher, Conjuror | Maestro reclutador, Convocador, Berserker, Sigiloso, Reconstructor, Expansionista, Astuto, Espía, Influyente, Hechicero, Desvanecedor, Conjurador |
| Lone (knight/village) | Solitario/a (único/a en el espacio) |
| Space | Espacio |
| Supply / reserve | Reserva |
| Mantener sin traducir | “Barony”, “Grail Games”, nombres de autores/ilustradores |

(Los nombres de héroes/hechizos y “Ruler of All” son propuestas: marcar para confirmación del usuario en la UI.)

---

## 15. Apéndice A — Núcleo validado (referencia, no copiar a ciegas)

```python
import pymupdf
doc = pymupdf.open("input.pdf")
page = doc[5]

# 1) Redactar SOLO el texto de las unidades traducibles
for u in units:                                  # rects por línea, reducidos ~0.5 pt
    for r in u.redact_rects:
        page.add_redact_annot(pymupdf.Rect(r), fill=False)
page.apply_redactions(
    images=pymupdf.PDF_REDACT_IMAGE_NONE,        # conserva imágenes
    graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,   # conserva vectores
    text=pymupdf.PDF_REDACT_TEXT_REMOVE)         # elimina glifos (también en XObjects)

# 2) Reinsertar texto traducido (validado con insert_textbox; en producción medir antes de dibujar
#    y evaluar insert_htmlbox para <b>/<i>), dentro de la capa de texto
rc = page.insert_textbox(rect, text_es, fontsize=size,
                         fontname="barlow-400", fontfile="fonts/barlow-400.ttf",
                         color=rgb, align=0, oc=text_ocg_xref)
# rc < 0  => no cabe (y no dibuja): aplicar cascada de 6.4.1 sobre una página temporal

doc.save("out.pdf", garbage=3, deflate=True)     # no recomprime imágenes
```

Los scripts completos del análisis están en `docs/spikes/analyze.py` (fuentes, bloques, imágenes, dibujos, OCG) y `docs/spikes/proto.py` (redacción + reinserción en p.4 y p.6).

---

## 16. Apéndice B — Orden de trabajo recomendado (resumen)

1. M0 → M1 (round-trip fiel) → **mostrar capturas antes/después al usuario**.
2. M2 (ajuste + fuentes) con pseudo-traducción.
3. M3 + M4 (traducción y API) → primera salida real de `barony.pdf` en español.
4. M5 + M6 (UI) → experiencia completa.
5. M7 (casos especiales) → M8 (entrega).

**Definición de “hecho” del MVP:** subir `barony.pdf`, obtener un PDF en español de 12 páginas con el arte intacto, texto en su sitio, tipografía coherente, glosario consistente, informe QA con ≤ 5 % de unidades en estado `tight/overflow`, y avisos explícitos sobre el texto que permanece en imágenes.
