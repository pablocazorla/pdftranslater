"""Texto convertido en trazos: se reconoce con OCR y se convierte en textos normales.

Algunos PDF no tienen texto real: cada letra es un trazo vectorial relleno. El análisis
normal no encuentra nada que traducir. Para esas páginas:

  1. ``prepare``: se rasteriza la página (gris, 300 ppp) para el OCR.
  2. El OCR (Tesseract; en el navegador, Tesseract.js) devuelve párrafos, líneas y palabras.
  3. ``apply``: cada línea fiable se asocia a los trazos que forman sus letras; con ellos se
     calcula el color exacto, la línea base y el tamaño, y se crean unidades como las del
     análisis normal. Cada unidad guarda ``vector_redact``: zonas donde, al maquetar, se
     borran solo los trazos que quedan completamente dentro (las letras), sin tocar cajas,
     íconos ni ilustraciones.

El texto dentro de imágenes rasterizadas no se toca: no tiene trazos que borrar.
"""
import json
import re
from collections import Counter
from pathlib import Path

import pymupdf

from .classify import classify_unit
from .extract import compute_grow, hexcolor, luminance, rnd
from .fonts import FontMap
from .progress import progress
from .raster import merge_passes, ocr_gray, page_image, room as raster_room, segments as raster_segments

OCR_DPI = 300
MIN_PATHS = 150          # trazos pequeños rellenos para considerar que hay letras en trazos
MAX_TEXT_CHARS = 20      # una página con más texto real ya se analiza de forma normal
WORD_CONF = 60           # confianza mínima de una palabra «fiable»
LINE_CONF = 65           # confianza media mínima de una línea
CAP_RATIO = 0.72         # altura de mayúsculas/ascendentes respecto al cuerpo (aprox.)


# ----------------------------------------------------------------- páginas candidatas
def _small_fills(draws):
    """Trazos rellenos y pequeños: posibles letras (con su rectángulo como Rect)."""
    out = []
    for d in draws:
        if d.get("fill") is None:
            continue
        x0, y0, x1, y1 = d["rect"]
        if 0 < y1 - y0 < 60 and 0 < x1 - x0 < 80:
            out.append(dict(d, rect=pymupdf.Rect(x0, y0, x1, y1)))
    return out


def candidate_pages(doc, ir):
    """Páginas sin texto real (o casi) y con muchos trazos pequeños rellenos."""
    pages = []
    for p in ir["pages"]:
        if p.get("ocr"):
            continue
        chars = sum(len(u["plain_text"]) for u in p["units"])
        if chars > MAX_TEXT_CHARS:
            continue
        page = doc[p["index"] - 1]
        if len(_small_fills(page.get_cdrawings())) >= MIN_PATHS or page_image(page):
            pages.append(p["index"])  # letras en trazos, o página que es una imagen
    return pages


def prepare(job_dir, pages=None):
    """Rasteriza las páginas candidatas para el OCR. Devuelve {pages, files, dpi}."""
    job = Path(job_dir)
    ir = json.loads((job / "ir.json").read_text(encoding="utf-8"))
    doc = pymupdf.open(job / "input.pdf")
    pages = pages or candidate_pages(doc, ir)
    (job / "ocr").mkdir(exist_ok=True)
    files = []
    inverted = []  # páginas imagen: segunda pasada con la imagen invertida
    for i, pno in enumerate(pages, 1):
        progress("ocr", i, len(pages), f"Preparando la página {pno} para el OCR")
        page = doc[pno - 1]
        if page.rotation:
            page.remove_rotation()
        if len(_small_fills(page.get_cdrawings())) < MIN_PATHS and page_image(page):
            pix = ocr_gray(page, OCR_DPI)  # página imagen: contraste normalizado por zonas
            # texto claro sobre bandas y cajas oscuras: se lee en una segunda pasada
            rel_i = f"ocr/p{pno}i.png"
            ocr_gray(page, OCR_DPI, invert=True).save(job / rel_i)
            files.append(rel_i)
            inverted.append(pno)
        else:
            pix = page.get_pixmap(dpi=OCR_DPI, colorspace=pymupdf.csGRAY, alpha=False)
        rel = f"ocr/p{pno}.png"
        pix.save(job / rel)
        files.append(rel)
    return {"pages": pages, "files": files, "dpi": OCR_DPI, "inverted": inverted}


# ----------------------------------------------------------------- resultados del OCR
def from_tsv(tsv_text, dpi=OCR_DPI):
    """Convierte la salida TSV de Tesseract (CLI) al formato de ``apply``: lista de párrafos
    [{lines: [{words: [{text, conf, bbox:[x0,y0,x1,y1]}]}]}] en píxeles."""
    import csv
    import io

    rows = list(csv.DictReader(io.StringIO(tsv_text), delimiter="\t", quoting=csv.QUOTE_NONE))
    paras = {}
    for r in rows:
        if r.get("level") != "5" or not (r.get("text") or "").strip():
            continue
        x, y, w, h = (int(r[c]) for c in ("left", "top", "width", "height"))
        pk = (r["block_num"], r["par_num"])
        lk = r["line_num"]
        para = paras.setdefault(pk, {})
        para.setdefault(lk, []).append({"text": r["text"].strip(), "conf": float(r["conf"]), "bbox": [x, y, x + w, y + h]})
    return [{"lines": [{"words": ws} for ws in lines.values()]} for lines in paras.values()]


def _clean_word(t):
    return t.replace("|", "I").strip()


def _is_garbage(w):
    """Palabra dudosa: poca confianza o sin letras ni cifras (restos de íconos)."""
    return w["conf"] < WORD_CONF or not re.search(r"[A-Za-z0-9]", w["text"])


def _seg_ok(words):
    good = [w for w in words if not _is_garbage(w)]
    if not good:
        return False
    mean = sum(w["conf"] for w in words) / len(words)
    letters = sum(len(re.findall(r"[A-Za-z]", w["text"])) for w in good)
    return mean >= LINE_CONF and letters >= 2


def _mode(values, step=0.25):
    c = Counter(round(v / step) * step for v in values)
    return max(c.items(), key=lambda kv: (kv[1], kv[0]))[0]


class _Grid:
    """Índice espacial sencillo de rectángulos (celdas de 24 pt)."""

    def __init__(self, rects, cell=24.0):
        self.cell = cell
        self.rects = rects
        self.cells = {}
        for i, r in enumerate(rects):
            for k in self._keys(r):
                self.cells.setdefault(k, []).append(i)

    def _keys(self, r):
        c = self.cell
        for gx in range(int(r.x0 // c), int(r.x1 // c) + 1):
            for gy in range(int(r.y0 // c), int(r.y1 // c) + 1):
                yield gx, gy

    def near(self, r):
        seen = set()
        for k in self._keys(r):
            for i in self.cells.get(k, ()):
                if i not in seen:
                    seen.add(i)
                    yield i


BULLETS = set("+-*«•·°o")


def _segments(paragraphs, scale, pool):
    """Tramos de texto: palabras del OCR con los trazos de sus letras, partidas donde hay
    huecos de columna y sin la basura de los extremos."""
    words = []
    for pi, para in enumerate(paragraphs):
        for li, ln in enumerate(para.get("lines", [])):
            for w in ln.get("words", []):
                t = _clean_word(w["text"])
                if t:
                    words.append({"text": t, "conf": float(w["conf"]), "box": pymupdf.Rect([v * scale for v in w["bbox"]]),
                                  "line": (pi, li), "glyphs": []})
    # cada trazo, a la palabra cuyo recuadro (con margen) contiene su centro
    grid = _Grid([w["box"] for w in words])
    for gi, d in enumerate(pool):
        r = d["rect"]
        cx, cy = (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2
        best, best_d = None, None
        for wi in grid.near(pymupdf.Rect(cx - 1, cy - 1, cx + 1, cy + 1)):
            b = words[wi]["box"]
            h = max(b.height, 1)
            if r.height > 1.5 * h or r.width > b.width + h:
                continue
            if b.x0 - 0.2 * h <= cx <= b.x1 + 0.2 * h and b.y0 - 0.3 * h <= cy <= b.y1 + 0.3 * h:
                dd = abs(cy - (b.y0 + b.y1) / 2) + abs(cx - (b.x0 + b.x1) / 2) * 0.1
                if best is None or dd < best_d:
                    best, best_d = wi, dd
        if best is not None:
            words[best]["glyphs"].append(gi)
    for w in words:
        if w["glyphs"]:
            ink = pymupdf.Rect(pool[w["glyphs"][0]]["rect"])
            for g in w["glyphs"][1:]:
                ink |= pool[g]["rect"]
            w["ink"] = ink
    # por línea del OCR: sin palabras sin trazos (texto en imagen), partir en huecos grandes
    by_line = {}
    for w in words:
        if w["glyphs"]:
            by_line.setdefault(w["line"], []).append(w)
    segs = []
    for key, ws in by_line.items():
        ws.sort(key=lambda w: w["ink"].x0)
        h = sorted(w["ink"].height for w in ws)[len(ws) // 2]
        cur = [ws[0]]
        for w in ws[1:]:
            gap = w["ink"].x0 - cur[-1]["ink"].x1
            if gap > max(1.6 * h, 6):
                segs.append(cur)
                cur = []
            cur.append(w)
        segs.append(cur)
    # una palabra dudosa de otro color dentro de la línea (un ícono leído como texto)
    # parte la línea en dos y no se toca
    def word_color(w):
        c = Counter()
        for g in w["glyphs"]:
            c[_rgb_int(pool[g]["fill"])] += 1
        return max(c.items(), key=lambda kv: kv[1])[0]

    split = []
    for ws in segs:
        good = [w for w in ws if not _is_garbage(w)]
        if not good:
            continue
        main = Counter(word_color(w) for w in good).most_common(1)[0][0]
        # en los extremos: palabras de otro color separadas por un hueco (p. ej. el número
        # de página dentro de un círculo junto a una línea de texto)
        def apart(a, b_):
            # más que un espacio entre palabras (≈ 0,3 del cuerpo; la altura de tinta ≈ 0,7)
            return b_["ink"].x0 - a["ink"].x1 > 1.0 * max(a["ink"].height, b_["ink"].height)

        def letters(w):
            return re.search(r"[A-Za-z]", w["text"]) is not None

        def stray(w, other, near):
            # de otro color y separada, o sin letras (dígitos de un ícono) y separada
            return (word_color(w) != main and (near or not letters(w))) or (not letters(w) and near and w["text"] not in BULLETS)

        while len(ws) > 1 and stray(ws[0], ws[1], apart(ws[0], ws[1])):
            ws = ws[1:]
        while len(ws) > 1 and stray(ws[-1], ws[-2], apart(ws[-2], ws[-1])):
            ws = ws[:-1]
        cur = []
        for w in ws:
            # dentro de la línea solo se separan los «textos» sin letras de otro color (íconos);
            # una palabra de color con poca confianza (p. ej. 'a' en rojo) es texto
            if not letters(w) and word_color(w) != main and w["text"] not in BULLETS:
                if cur:
                    split.append(cur)
                cur = []
                continue
            cur.append(w)
        if cur:
            split.append(cur)
    segs = split

    pool_grid = _Grid([d["rect"] for d in pool])
    taken = set()
    out = []
    for ws in segs:
        trimmed = False
        while ws and _is_garbage(ws[0]) and not (ws[0]["text"] in BULLETS and len(ws) > 1):
            ws = ws[1:]
            trimmed = True
        # tras restos de un ícono, una «palabra» sin letras (p. ej. un dígito) también es del ícono
        if trimmed and len(ws) > 1 and not re.search(r"[A-Za-z]", ws[0]["text"]):
            ws = ws[1:]
        while ws and _is_garbage(ws[-1]):
            ws = ws[:-1]
        if not ws or not _seg_ok(ws):
            continue
        glyphs = [g for w in ws for g in w["glyphs"]]
        # fuera los trazos que no tienen tamaño de letra (dibujos de detrás, recuadros)
        hs = sorted(pool[g]["rect"].height for g in glyphs)
        m = hs[len(hs) // 2]
        glyphs = [g for g in glyphs if pool[g]["rect"].height <= 2.2 * m and pool[g]["rect"].width <= 4 * m]
        if not glyphs:
            continue
        ink = pymupdf.Rect(pool[glyphs[0]]["rect"])
        for g in glyphs[1:]:
            ink |= pool[g]["rect"]
        # letras que el OCR dejó fuera de sus palabras: trazos de tamaño de letra dentro del tramo
        zone = pymupdf.Rect(ink.x0 - 0.5, ink.y0 - 0.3 * m, ink.x1 + 0.5, ink.y1 + 0.3 * m)
        have = set(glyphs)
        for gi in pool_grid.near(zone):
            r = pool[gi]["rect"]
            if gi not in have and gi not in taken and zone.contains(r) and r.height <= 1.6 * m:
                glyphs.append(gi)
                have.add(gi)
                ink |= r
        rects = [pool[g]["rect"] for g in glyphs]
        heights = sorted(r.height for r in rects)
        tall = heights[int(len(heights) * 0.85)] if len(heights) > 2 else heights[-1]
        size = max(3.0, tall / CAP_RATIO)
        base = _mode([r.y1 for r in rects])
        # texto sobre una curva (p. ej. dentro de un ícono redondo): se deja como está
        on_base = sum(1 for r in rects if abs(r.y1 - base) <= 0.1 * size) / len(rects)
        if len(rects) >= 4 and on_base < 0.45:
            continue
        taken |= have
        # negrita simulada: letras con relleno y contorno del mismo color
        stroked = [pool[g] for g in glyphs if pool[g].get("type") == "fs" and (pool[g].get("width") or 0) > 0]
        bold = len(stroked) > 0.5 * len(glyphs)
        stroke = max([d.get("width") or 0 for d in stroked] or [0])
        texts = [w["text"] for w in ws]
        joined = " ".join(texts)
        for o, c in ("()", "[]"):
            if texts[0].startswith(o) and c not in joined:
                texts[0] = texts[0][1:] or texts[0]
            if texts[-1].endswith(c) and o not in joined:
                texts[-1] = texts[-1][:-1] or texts[-1]
        # viñeta al principio («·» suele leerse como +, -, *, «)
        if len(texts) > 1 and texts[0] in BULLETS and ws[0]["ink"].height < 0.5 * size:
            texts[0] = "•"
        colors = Counter()
        for g in glyphs:
            colors[_rgb_int(pool[g]["fill"])] += abs(pool[g]["rect"])
        out.append({"words": ws, "text": " ".join(texts), "ink": ink, "glyphs": glyphs, "size": size,
                    "base": base, "colors": colors, "bold": bold, "stroke": stroke,
                    "color": max(colors.items(), key=lambda kv: kv[1])[0],
                    "conf": sum(w["conf"] for w in ws) / len(ws)})
    return out


def _rgb_int(fill):
    c = tuple(fill or (0, 0, 0))
    if len(c) == 1:
        c = c * 3
    elif len(c) == 4:  # CMYK
        k = c[3]
        c = tuple((1 - v) * (1 - k) for v in c[:3])
    r, g, b = (max(0, min(255, round(v * 255))) for v in c[:3])
    return (r << 16) | (g << 8) | b


def _share(seg, color):
    tot = sum(seg["colors"].values()) or 1
    return seg["colors"].get(color, 0) / tot


def _color_ok(a, b):
    """Mismo color, o líneas con color mixto (una frase en rojo dentro de un párrafo negro)."""
    return a["color"] == b["color"] or _share(a, b["color"]) >= 0.2 or _share(b, a["color"]) >= 0.2


def _group(segs, size_tol=0.2):
    """Agrupa tramos en párrafos: misma columna, mismo color, tamaño parecido, sin huecos.
    En las páginas imagen el tamaño se mide con más precisión (tolerancia menor: así los
    títulos no se unen al párrafo que sigue)."""
    units = []
    for s in sorted(segs, key=lambda s: (round(s["ink"].y0, 1), s["ink"].x0)):
        best = None
        for u in units:
            p = u[-1]
            size = max(s["size"], p["size"])
            if not _color_ok(s, p) or s["bold"] != p["bold"] or abs(s["size"] - p["size"]) > size_tol * size:
                continue
            gap = s["ink"].y0 - p["ink"].y1
            pitch = s["base"] - p["base"]
            if gap < -0.2 * size or gap > 0.9 * size or pitch < 0.8 * size or pitch > 2.0 * size:
                continue
            ov = min(s["ink"].x1, p["ink"].x1) - max(s["ink"].x0, p["ink"].x0)
            aligned = abs(s["ink"].x0 - p["ink"].x0) <= 2.5 * size
            if not aligned and ov < 0.6 * min(s["ink"].width, p["ink"].width):
                continue
            if best is None or abs(s["ink"].x0 - p["ink"].x0) < abs(s["ink"].x0 - best[-1]["ink"].x0):
                best = u
        if best is None:
            units.append([s])
        else:
            best.append(s)
    return units


def _join(ls):
    """Une los tramos de un párrafo; las líneas cortas conservan su salto (<br>)."""
    right = max(l["ink"].x1 for l in ls)
    left = min(l["ink"].x0 for l in ls)
    width = right - left
    out = ""
    # listas cortas (una o pocas palabras por línea): cada línea es un elemento
    listy = len(ls) > 1 and all(len(l["text"].split()) <= 4 for l in ls)
    for i, l in enumerate(ls):
        t = l["text"]
        if i == 0:
            out = t
            continue
        prev = ls[i - 1]
        short = prev["ink"].x1 < right - max(2.5 * prev["size"], 0.15 * width)
        # sangría: la línea empieza claramente más adentro que la anterior (nuevo párrafo)
        indent = l["ink"].x0 > prev["ink"].x0 + 0.8 * l["size"] and l["ink"].x0 > left + 0.8 * l["size"]
        if t.startswith("•") or short or indent or listy:
            out += "<br>" + t
        elif out.endswith("-") and len(out) > 1 and out[-2].isalpha() and t[:1].islower():
            out = out[:-1] + t  # palabra partida con guion al final de línea
        else:
            out += " " + t
    return out


def _align(lines):
    if len(lines) < 2:
        return "left"
    x0 = [l["ink"].x0 for l in lines]
    x1 = [l["ink"].x1 for l in lines]
    cx = [(a + b) / 2 for a, b in zip(x0, x1)]
    spread = lambda v: max(v) - min(v)
    if spread(x0) <= 2.5 * lines[0]["size"]:
        return "left"
    if spread(cx) <= 3:
        return "center"
    if spread(x1) <= 2.5:
        return "right"
    return "left"


def _vector_redact(lines, pool, others_grid):
    """Zonas de borrado: el contorno de cada tramo, salvo que dentro quede algún trazo que no
    sea letra (entonces, letra a letra)."""
    zones = []
    for L in lines:
        pad = 0.3 + L["stroke"]  # el contorno de la negrita simulada sobresale de la letra
        z = pymupdf.Rect(L["ink"].x0 - pad, L["ink"].y0 - pad, L["ink"].x1 + pad, L["ink"].y1 + pad)
        if any(z.contains(others_grid.rects[i]) for i in others_grid.near(z)):
            p2 = 0.15 + L["stroke"]
            zones.extend(rnd(tuple(pymupdf.Rect(r.x0 - p2, r.y0 - p2, r.x1 + p2, r.y1 + p2)))
                         for r in (pool[g]["rect"] for g in L["glyphs"]))
        else:
            zones.append(rnd(tuple(z)))
    return zones


def apply(job_dir, results, fm=None):
    """Crea las unidades de las páginas reconocidas por OCR y actualiza ir.json.

    ``results``: {"dpi": 300, "pages": {"<n>": [párrafos…]}} (formato de ``from_tsv``)."""
    job = Path(job_dir)
    fm = fm or FontMap()
    ir = json.loads((job / "ir.json").read_text(encoding="utf-8"))
    doc = pymupdf.open(job / "input.pdf")
    dpi = results.get("dpi", OCR_DPI)
    scale = 72 / dpi
    role = fm.cfg.get("defaultRole", "body")
    added = 0
    pages_done = []
    items = sorted(results.get("pages", {}).items(), key=lambda kv: int(kv[0]))
    for i, (key, paragraphs) in enumerate(items, 1):
        pno = int(key)
        progress("ocr", i, len(items), f"Ubicando los textos de la página {pno}")
        pinfo = ir["pages"][pno - 1]
        page = doc[pno - 1]
        if page.rotation:
            page.remove_rotation()
        draws = page.get_cdrawings()
        pool = _small_fills(draws)
        # letras en trazos o página imagen (escaneo): cambia de dónde salen color y borrado
        raster = len(pool) < MIN_PATHS and page_image(page) is not None
        if raster:
            paragraphs = merge_passes(paragraphs, (results.get("inverted") or {}).get(key))
            segs = raster_segments(page, paragraphs, scale, dpi, _is_garbage, _seg_ok, _clean_word, BULLETS)
        else:
            segs = _segments(paragraphs, scale, pool)
        glyph_keys = {pool[g]["seqno"] for sg in segs for g in sg["glyphs"]}
        # trazos que no son letras: se protegen dentro de las zonas de borrado
        others = [pymupdf.Rect(d["rect"]) for d in draws if d.get("seqno") not in glyph_keys]
        others = [o for o in others if abs(o) > 0]
        others_grid = _Grid(others, cell=48.0)
        images = [pymupdf.Rect(i["bbox"]) & page.rect for i in page.get_image_info()]
        images = [r for r in images if not r.is_empty and abs(r) <= 0.25 * abs(page.rect)]
        containers = [r for r in others if 0.01 * abs(page.rect) < abs(r) < 0.6 * abs(page.rect)]
        taken = {g for sg in segs for g in sg["glyphs"]}
        pool_grid = _Grid([d["rect"] for d in pool])
        start = len(pinfo["units"])
        new_units = []
        for ls in _group(segs, 0.12 if raster else 0.2):
            bbox = pymupdf.Rect(ls[0]["ink"])
            for L in ls[1:]:
                bbox |= L["ink"]
            text = _join(ls)
            plain = re.sub(r"<br>", " ", text)
            size = sorted(L["size"] for L in ls)[len(ls) // 2]
            bold = ls[0]["bold"]
            # la fuente sustituta no tiene el mismo ancho que la original: se calibra el
            # tamaño para que cada línea ocupe lo mismo que en el original
            _, font, _ = fm.resolve("OCR", weight="bold" if bold else "regular", role=role)
            ratios = []
            for L in ls:
                if len(L["text"]) >= 6:
                    w = font.text_length(L["text"], fontsize=size)
                    if w > 0:
                        ratios.append(L["ink"].width / w)
            if ratios:
                size *= max(0.8, min(1.15, sorted(ratios)[len(ratios) // 2]))
            lh = (ls[-1]["base"] - ls[0]["base"]) / (len(ls) - 1) if len(ls) > 1 else size * 1.2
            colors = Counter()
            for L in ls:
                colors.update(L["colors"])
            color = max(colors.items(), key=lambda kv: kv[1])[0]
            u = {
                "id": f"p{pno}-u{start + len(new_units) + 1:02d}",
                "page": pno,
                "kind": "text",
                "translate": True,
                "reason_keep": None,
                "bbox": rnd(tuple(bbox)),
                "redact_rects": [],
                **({"raster_erase": [L["erase"] for L in ls]} if raster else {"vector_redact": _vector_redact(ls, pool, others_grid)}),
                "ocr": {"conf": rnd(sum(L["conf"] for L in ls) / len(ls), 1)},
                "lines": [{"bbox": rnd(tuple(L["ink"])), "origin": rnd((L["ink"].x0, L["base"])), "dir": [1.0, 0.0]} for L in ls],
                "source_text": text.replace("<br>", "\0").replace("<", "&lt;").replace(">", "&gt;").replace("\0", "<br>"),
                "plain_text": plain,
                "style": {
                    "font": "OCR",
                    "role": role,
                    "weight": "bold" if bold else "regular",
                    "bold": bold,
                    "italic": False,
                    "size": rnd(size),
                    "color": hexcolor(color),
                    "line_height": rnd(max(lh, size * 1.05)),
                    "first_baseline": rnd(ls[0]["base"]),
                    "align": _align(ls),
                    "uppercase": plain.isupper() and len(re.sub(r"[^A-Za-z]", "", plain)) > 2,
                    "on_dark_bg": luminance(color) > 0.8,
                },
                "atoms": [],
                "min_size": rnd(size),
            }
            # letras del mismo color dentro de la caja que el OCR no leyó
            missed = sum(l.get("missed", 0) for l in ls) * 3 if raster else sum(
                1 for gi in pool_grid.near(bbox)
                if gi not in taken and bbox.contains(pool[gi]["rect"])
                and pool[gi]["rect"].height <= 1.3 * size and _rgb_int(pool[gi]["fill"]) == color
            )
            if missed >= 3:
                u["ocr"]["missed"] = missed
            classify_unit(u)
            # rótulos en mayúsculas sobre un fondo con dibujo (títulos de cartas, carteles):
            # suelen llevar contorno o sombra, que no se borra bien; se dejan como están
            # salvo que se pida traducirlos
            if raster and u["translate"] and u["style"]["uppercase"] and any(z.get("textured") for z in u.get("raster_erase", [])):
                u["translate"] = False
                u["reason_keep"] = "decor"
            new_units.append(u)
        # espacio libre alrededor de cada texto
        unit_rects = [pymupdf.Rect(u["bbox"]) for u in pinfo["units"] + new_units]
        draw_grid = _Grid([o for o in others if (o.width > 2 or o.height > 2) and (o.width < 0.5 * page.rect.width or o.height < 0.5 * page.rect.height)], cell=48.0)
        for u in new_units:
            r = pymupdf.Rect(u["bbox"])
            reach = pymupdf.Rect(r.x0 - 120, r.y0 - 40, r.x1 + 120, r.y1 + 60)
            near = [draw_grid.rects[i] for i in draw_grid.near(reach)]
            obstacles = images + [ur for ur in unit_rects if ur != r] + [d for d in near if not r.contains(d)]
            grow = compute_grow(r, obstacles, page.rect, containers, len(u["lines"]) > 1)
            if raster:  # en una imagen, el espacio libre es el fondo liso alrededor
                grow = raster_room(page, r, grow)
            u["layout"] = {"max_grow": grow}
            lines_cap = max(1, int((r.height + grow["down"]) / max(u["style"]["line_height"], 1)))
            u["layout"]["char_capacity_est"] = int(max(r.width + grow["right"], 1) / (u["style"]["size"] * 0.5) * lines_cap)
        pinfo["units"].extend(new_units)
        pinfo["ocr"] = True
        pages_done.append(pno)
        added += len(new_units)
    ir["stats"] = {
        "units": sum(len(p["units"]) for p in ir["pages"]),
        "translatable": sum(1 for p in ir["pages"] for u in p["units"] if u["translate"]),
        "chars": sum(len(u["plain_text"]) for p in ir["pages"] for u in p["units"] if u["translate"]),
        "atoms": sum(len(p["atoms"]) for p in ir["pages"]),
        "ocr_pages": sorted(set(ir.get("stats", {}).get("ocr_pages", [])) | set(pages_done)),
    }
    (job / "ir.json").write_text(json.dumps(ir, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"pages": pages_done, "added": added, "stats": ir["stats"]}
