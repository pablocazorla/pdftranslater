"""Páginas que son una imagen (escaneos, PDF «aplanados»): texto leído con OCR y borrado
sobre los píxeles.

  - ``page_image``: la imagen que ocupa la página.
  - ``segments``: tramos de texto a partir del OCR y de los píxeles (color del texto,
    fondo, línea base, tamaño). Mismo formato que los tramos de ``ocr.py``.
  - ``erase``: al maquetar, en cada zona se detectan los píxeles de las letras (los que se
    apartan del color de fondo) y se pintan con el fondo; si el fondo no es liso, se
    rellenan con «inpainting» (OpenCV). La imagen se sustituye dentro del PDF.

numpy y OpenCV se cargan bajo demanda: en el navegador (Pyodide) no vienen con el motor;
si faltan, se lanza ``NeedModule`` y el Web Worker los descarga y repite la orden.
"""
import re
import sys
from collections import Counter

import pymupdf

MIN_COVER = 0.6          # fracción de la página que debe cubrir la imagen


class NeedModule(Exception):
    """Falta un módulo que el navegador puede descargar (numpy, cv2)."""

    def __init__(self, module):
        super().__init__(f"Hace falta el módulo {module}")
        self.module = module


def _need(module):
    try:
        return __import__(module)
    except ImportError:
        if sys.platform == "emscripten" or module == "numpy":
            raise NeedModule(module) from None
        return None  # OpenCV es opcional fuera del navegador: se rellena con el fondo


def page_image(page):
    """La imagen que cubre la página (o None): {xref, rect, width, height}."""
    best = None
    for info in page.get_image_info(xrefs=True):
        r = pymupdf.Rect(info["bbox"]) & page.rect
        if r.is_empty or not info.get("xref"):
            continue
        if best is None or abs(r) > abs(best["rect"]):
            best = {"xref": info["xref"], "rect": r, "width": info["width"], "height": info["height"]}
    if best and abs(best["rect"]) >= MIN_COVER * abs(page.rect):
        return best
    return None


def _rgb_array(pix):
    np = _need("numpy")
    if pix.alpha or pix.n != 3:
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix) if pix.n != 3 else pymupdf.Pixmap(pix, 0)
    return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)


def _background(img, x0, y0, x1, y1):
    """Color de fondo de una zona: el color más frecuente dentro de ella (las letras son
    minoría). Devuelve (color, liso): liso si ese color domina claramente la zona."""
    np = _need("numpy")
    region = img[y0:y1, x0:x1].reshape(-1, 3)
    if len(region) == 0:
        return np.array([255, 255, 255]), True
    q = (region >> 4).astype(np.int32)
    keys = (q[:, 0] << 8) | (q[:, 1] << 4) | q[:, 2]
    mode = np.bincount(keys).argmax()
    near = region[keys == mode].astype(np.int16)
    bg = np.median(near, axis=0)
    close = np.max(np.abs(region.astype(np.int16) - bg), axis=1) < 24
    return bg, bool(close.mean() >= 0.5)


def _ink_mask(region, bg):
    np = _need("numpy")
    dist = np.max(np.abs(region.astype(np.int16) - bg.astype(np.int16)), axis=2)
    return dist > 44, dist


def _drop_long_runs(mask, max_h, max_v):
    """Quita de la máscara las tiradas largas de tinta: reglas y bordes de cajas, no letras."""
    np = _need("numpy")
    m = mask.copy()
    for axis, limit in ((1, max_h), (0, max_v)):
        a = m if axis == 1 else m.T
        # longitud de la tirada que contiene cada píxel (por filas)
        pad = np.zeros((a.shape[0], 1), dtype=bool)
        x = np.concatenate([pad, a, pad], axis=1).astype(np.int8)
        d = np.diff(x, axis=1)
        for r in np.where((a.sum(axis=1) > limit))[0]:
            starts = np.where(d[r] == 1)[0]
            ends = np.where(d[r] == -1)[0]
            for s0, e0 in zip(starts, ends):
                if e0 - s0 > limit:
                    a[r, s0:e0] = False
    return m


def text_mask(img, box, words):
    """Máscara de los píxeles de letras en una zona (px), limitada a las palabras (con un
    pequeño margen) y sin reglas ni bordes. Devuelve (máscara, distancia, fondo, liso)."""
    np = _need("numpy")
    x0, y0, x1, y1 = box
    region = img[y0:y1, x0:x1]
    h = max(1, y1 - y0)
    inside = np.zeros(region.shape[:2], dtype=bool)
    g = max(2, h // 8)
    for a, b, c, d in words:
        inside[max(0, b - g - y0):max(0, d + g - y0), max(0, a - g - x0):max(0, c + g - x0)] = True
    ys, xs = np.where(inside)
    if len(ys) == 0:
        return inside, np.zeros(inside.shape), np.array([255, 255, 255]), True
    bg, flat = _background(img, x0 + xs.min(), y0 + ys.min(), x0 + xs.max() + 1, y0 + ys.max() + 1)
    ink, dist = _ink_mask(region, bg)
    ink &= inside
    ink = _drop_long_runs(ink, max_h=int(2.2 * h) + 4, max_v=int(1.3 * h) + 2)
    return ink, dist, bg, flat


def _runs_mean(mask):
    """Longitud media de las tiradas horizontales de tinta (≈ grosor del trazo vertical)."""
    np = _need("numpy")
    pad = np.zeros((mask.shape[0], 1), dtype=bool)
    d = np.diff(np.concatenate([pad, mask, pad], axis=1).astype(np.int8), axis=1)
    lengths = np.where(d == -1)[1] - np.where(d == 1)[1]
    return float(np.median(lengths)) if len(lengths) else 0.0


def _max_filter(a, r):
    """Máximo en una ventana (2r+1)² (separable, con desplazamientos)."""
    np = _need("numpy")
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r, r)
        p = np.pad(a, pad, mode="edge")
        n = a.shape[axis]
        a = p.take(range(0, n), axis=axis)
        for k in range(1, 2 * r + 1):
            a = np.maximum(a, p.take(range(k, k + n), axis=axis))
    return a


def _box(a, r):
    """Media en una ventana (2r+1)² (sumas acumuladas)."""
    np = _need("numpy")
    a = a.astype(np.float32)
    for axis in (0, 1):
        pad = [(0, 0), (0, 0)]
        pad[axis] = (r + 1, r)
        c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis)
        n = a.shape[axis]
        a = (c.take(range(2 * r + 1, 2 * r + 1 + n), axis=axis) - c.take(range(0, n), axis=axis)) / (2 * r + 1)
    return a


def ocr_gray(page, dpi, invert=False):
    """Imagen en grises para el OCR de una página imagen, con el contraste normalizado por
    zonas: cada píxel se divide por el fondo claro de su entorno. Así el texto oscuro sobre
    cajas de color medio (marrón, naranja) queda negro sobre blanco y el OCR lo lee.

    Con ``invert`` se hace lo mismo con la imagen invertida: el texto claro sobre bandas y
    cajas oscuras queda negro sobre blanco (es la segunda pasada del OCR)."""
    np = _need("numpy")
    pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)
    g = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, :pix.width]
    if invert:
        g = 255 - g
    f = 4  # el fondo se estima a 1/4 de resolución (rápido) y se amplía
    small = g[::f, ::f]
    r = max(2, int(round(dpi / 72 * 6 / f)))  # entorno de ~12 pt: más ancho que un trazo
    bg = _box(_max_filter(small, r), max(1, r // 2))  # suavizado: sin saltos de bloque
    bg = np.repeat(np.repeat(bg, f, axis=0), f, axis=1)[: g.shape[0], : g.shape[1]]
    out = np.clip(g.astype(np.float32) * 255.0 / np.maximum(bg, 24), 0, 255).astype(np.uint8)
    # los bordes de las bandas de color quedan como trazos negros largos que encierran el
    # texto, y el OCR toma la banda por un dibujo: se borran (ninguna letra es tan ancha)
    dark = out < 128
    keep = _drop_long_runs(dark, max_h=int(dpi / 72 * 40), max_v=10 ** 9)
    out[dark & ~keep] = 255
    out = np.ascontiguousarray(out)
    return pymupdf.Pixmap(pymupdf.csGRAY, g.shape[1], g.shape[0], out.tobytes(), False)


def merge_passes(normal, inverted):
    """Une las dos pasadas del OCR. Cada línea de la pasada invertida se compara con las
    palabras de la normal que tapa: gana la que leyó más texto con buena confianza (el texto
    claro sobre fondo oscuro sale bien en la invertida y mal, o nada, en la normal; con el
    texto oscuro pasa al revés)."""
    if not inverted:
        return normal

    def area(b):
        return max(1, (b[2] - b[0]) * (b[3] - b[1]))

    def hit(a, b):
        iw = min(a[2], b[2]) - max(a[0], b[0])
        ih = min(a[3], b[3]) - max(a[1], b[1])
        return iw > 0 and ih > 0 and iw * ih > 0.3 * min(area(a), area(b))

    def legible(w):
        return float(w["conf"]) >= 50 and any(ch.isalnum() for ch in w["text"])

    def score(ws):  # letras de palabras leídas con buena confianza
        return sum(sum(ch.isalnum() for ch in w["text"]) for w in ws if float(w["conf"]) >= 80)

    lines = [[w for w in ln.get("words", []) if w.get("bbox")] for para in normal for ln in para.get("lines", [])]
    lines = [ws for ws in lines if ws]
    for para in inverted:
        for ln in para.get("lines", []):
            inv = [w for w in ln.get("words", []) if w.get("bbox")]
            good = [w for w in inv if legible(w)]
            if not good:
                continue
            theirs = [w for ws in lines for w in ws if any(hit(w["bbox"], v["bbox"]) for v in good)]
            if score(good) > 1.15 * score(theirs) + 2:
                gone = {id(w) for w in theirs}
                lines = [[w for w in ws if id(w) not in gone] for ws in lines]
                lines = [ws for ws in lines if ws]
                lines.append(inv)
    return [{"lines": [{"words": ws} for ws in lines]}]


_LAST = {}  # última página analizada: {"page", "img", "scale"} (para medir el espacio libre)


def room(page, rect, limits):
    """Recorta el espacio libre de un texto (``limits``: down/up/right/left en pt) a la zona
    de la imagen que sigue siendo fondo liso: el texto traducido no debe tapar el dibujo."""
    np = _need("numpy")
    if _LAST.get("page") != page.number:
        return limits
    img, scale = _LAST["img"], _LAST["scale"]
    H, W = img.shape[:2]
    x0, y0 = max(0, int(rect.x0 / scale)), max(0, int(rect.y0 / scale))
    x1, y1 = min(W, int(rect.x1 / scale) + 1), min(H, int(rect.y1 / scale) + 1)
    if x1 - x0 < 2 or y1 - y0 < 2:
        return limits
    bg, _ = _background(img, x0, y0, x1, y1)

    def clear(strip):
        if strip.size == 0:
            return False
        d = np.max(np.abs(strip.reshape(-1, 3).astype(np.int16) - bg), axis=1)
        return (d < 30).mean() >= 0.995

    out = dict(limits)
    step = max(1, int(1 / scale))  # ~1 pt
    for key, n_max, get in (
        ("down", int(limits.get("down", 0) / scale), lambda k: img[y1 + k:y1 + k + step, x0:x1]),
        ("up", int(limits.get("up", 0) / scale), lambda k: img[max(0, y0 - k - step):y0 - k, x0:x1]),
        ("right", int(limits.get("right", 0) / scale), lambda k: img[y0:y1, x1 + k:x1 + k + step]),
        ("left", int(limits.get("left", 0) / scale), lambda k: img[y0:y1, max(0, x0 - k - step):x0 - k]),
    ):
        k = 0
        while k < n_max and clear(get(k)):
            k += step
        # un margen de ~2 pt respecto de lo que haya
        out[key] = max(0.0, min(limits.get(key, 0), k * scale - 2))
    return out


def _merge_lines(paragraphs):
    """Líneas del OCR, uniendo las que el OCR partió en la misma fila (mismo renglón y casi
    pegadas): así un renglón no termina repartido entre dos párrafos."""
    lines = []
    for para in paragraphs:
        for ln in para.get("lines", []):
            ws = [w for w in ln.get("words", []) if w.get("bbox")]
            if ws:
                x0 = min(w["bbox"][0] for w in ws)
                x1 = max(w["bbox"][2] for w in ws)
                hs = sorted(w["bbox"][3] - w["bbox"][1] for w in ws)
                bot = sorted(w["bbox"][3] for w in ws)[len(ws) // 2]
                lines.append({"words": list(ws), "x0": x0, "x1": x1, "h": hs[len(hs) // 2], "bot": bot})
    lines.sort(key=lambda l: (l["bot"], l["x0"]))
    out = []
    for ln in lines:
        for m in reversed(out[-6:]):
            h = max(m["h"], ln["h"])
            gap = ln["x0"] - m["x1"]
            if abs(ln["bot"] - m["bot"]) <= 0.35 * h and -0.5 * h <= gap <= 1.5 * h and abs(ln["h"] - m["h"]) <= 0.4 * h:
                m["words"] += ln["words"]
                m["x1"] = max(m["x1"], ln["x1"])
                break
        else:
            out.append(ln)
    return out


def _reach_missed(img, ws):
    """Letras pegadas al principio o al final del tramo que el OCR no leyó (la «Ex» de
    «Expert»): se suman a la zona que se borra y el tramo queda marcado para revisar."""
    np = _need("numpy")
    H, W = img.shape[:2]
    y0 = max(0, min(w["bbox"][1] for w in ws))
    y1 = min(H, max(w["bbox"][3] for w in ws))
    hh = max(4, y1 - y0)
    union = (min(w["bbox"][0] for w in ws), y0, max(w["bbox"][2] for w in ws), y1)
    bg, _ = _background(img, *union)
    gap_max = max(2, int(0.35 * hh))
    reach = int(2 * hh)

    def text_color(w):
        a, b_, c, d_ = w["bbox"]
        reg = img[b_:d_, a:c].reshape(-1, 3).astype(np.int16)
        if not len(reg):
            return None
        d = np.max(np.abs(reg - bg), axis=1)
        ink = reg[d > 0.6 * max(d.max(), 1)]
        return np.median(ink, axis=0) if len(ink) else None

    out = [dict(w) for w in ws]
    for side in (-1, 1):
        w = out[0] if side < 0 else out[-1]
        tc = text_color(w)
        if tc is None:
            continue

        def col_ink(x):
            px_ = img[y0:y1, x].astype(np.int16)
            d = np.max(np.abs(px_ - bg), axis=1)
            near = np.max(np.abs(px_ - tc), axis=1) < 70  # del color del texto (no un ícono)
            return ((d > 44) & near).mean(), (d > 44).mean()

        edge = w["bbox"][0] - 1 if side < 0 else w["bbox"][2]
        x, last_ink, gap = edge, None, 0
        while 0 <= x < W and abs(x - edge) <= reach:
            f, any_ink = col_ink(x)
            if any_ink > 0.8 or any_ink > f + 0.15:  # borde, dibujo o ícono: no son letras
                break
            if f > 0:
                last_ink, gap = x, 0
            else:
                gap += 1
                if gap > gap_max:
                    break
            x += side
        if last_ink is not None and abs(last_ink - edge) >= 2:
            b = list(w["bbox"])
            if side < 0:
                b[0] = last_ink
            else:
                b[2] = last_ink + 1
            w["bbox"] = b
            # un punto o una coma que quedó fuera de la caja se borra sin avisar; algo del
            # ancho de una letra, sí
            if abs(last_ink - edge) >= 0.35 * hh:
                w["missed_edge"] = True
    return out


def segments(page, paragraphs, scale, dpi, is_garbage, seg_ok, clean_word, bullets):
    """Tramos de texto de una página imagen (coordenadas en puntos)."""
    np = _need("numpy")
    img = _rgb_array(page.get_pixmap(dpi=dpi, alpha=False))
    _LAST.update(page=page.number, img=img, scale=scale)
    base_garbage = is_garbage

    def is_garbage(w):  # una palabra de 3 o más letras se acepta con algo menos de confianza
        if sum(ch.isalpha() for ch in w["text"]) >= 3 and float(w["conf"]) >= 45:
            return False
        return base_garbage(w)

    H, W = img.shape[:2]
    px = 1 / scale  # puntos → píxeles
    out = []
    for ln in _merge_lines(paragraphs):
        words = []
        for w in ln.get("words", []):
            if w["text"].strip() in ("|", "||", "¦"):  # bordes de bandas y cajas, no letras
                continue
            t = clean_word(w["text"])
            if not t:
                continue
            bb = [int(v) for v in w["bbox"]]
            # un icono pegado a la primera letra se lee como «@», «©»…: fuera, y la caja
            # empieza después del icono (más o menos cuadrado)
            if len(t) > 2 and not t[0].isalnum() and t[0] not in "(\"'“‘$#•-–—¿¡[" and t[1].isalpha():
                t = t[1:]
                bb[0] = min(bb[2] - 1, bb[0] + int(1.0 * (bb[3] - bb[1])))
                bb[1] = bb[1] + (bb[3] - bb[1]) // 5
                bb[3] = bb[3] - (bb[3] - bb[1]) // 6
            # una caja mucho más alta de lo que permite el ancho de sus letras: el OCR
            # juntó la palabra con una forma del dibujo (una etiqueta, un globo)
            if len(t) >= 3 and (bb[3] - bb[1]) > 4.0 * (bb[2] - bb[0]) / len(t):
                continue
            words.append({"text": t, "conf": float(w["conf"]), "bbox": bb})
        if not words:
            continue
        words.sort(key=lambda w: w["bbox"][0])
        # íconos leídos como letras sueltas («e», «B»), mucho más altos que las palabras
        # de la línea: fuera
        ref = sorted(w["bbox"][3] - w["bbox"][1] for w in words if len(w["text"]) >= 3)
        if ref:
            hmed = ref[len(ref) // 2]
            kept_words = []
            cut = False
            for w in words:
                if len(w["text"]) < 3 and w["bbox"][3] - w["bbox"][1] > 1.8 * hmed:
                    cut = bool(kept_words)  # un ícono entre palabras separa dos textos
                    continue
                kept_words.append(dict(w, split_before=True) if cut else w)
                cut = False
            words = kept_words
        if not words:
            continue
        hs = sorted(w["bbox"][3] - w["bbox"][1] for w in words)
        h = hs[len(hs) // 2]
        groups, cur = [], [words[0]]
        for w in words[1:]:
            hp = cur[-1]["bbox"][3] - cur[-1]["bbox"][1]
            hw = w["bbox"][3] - w["bbox"][1]
            jump = len(w["text"]) > 2 and len(cur[-1]["text"]) > 2 and max(hp, hw) > 2.2 * min(hp, hw)
            gx0, gx1 = cur[-1]["bbox"][2], w["bbox"][0]
            if w.get("split_before"):
                groups.append(cur)
                cur = []
            elif not jump and gx1 - gx0 > max(1.6 * h, 6 * px):
                # ¿hay letras en el hueco? Entonces el OCR no leyó alguna palabra: la
                # línea sigue entera y se avisa (si no, son dos columnas)
                gy0 = min(cur[-1]["bbox"][1], w["bbox"][1])
                gy1 = max(cur[-1]["bbox"][3], w["bbox"][3])
                band = img[gy0:gy1, gx0 + 2:gx1 - 2]
                bgc, _ = _background(img, gx0, gy0, gx1, gy1) if band.size else (None, True)
                filled = band.size and (np.max(np.abs(band.astype(np.int16) - bgc), axis=2) > 44).any(axis=0).mean() > 0.25
                if filled:
                    w = dict(w, missed_before=True)
                else:
                    groups.append(cur)
                    cur = []
            elif jump:
                groups.append(cur)
                cur = []
            cur.append(w)
        groups.append(cur)
        for ws in groups:
            while ws and is_garbage(ws[0]) and not (ws[0]["text"] in bullets and len(ws) > 1):
                ws = ws[1:]
            while ws and is_garbage(ws[-1]):
                ws = ws[:-1]
            if not ws or not seg_ok(ws):
                continue
            # en una imagen, una palabra suelta puede ser un trozo de ilustración leído como
            # texto: se exige más confianza
            letters = sum(ch.isalpha() for w in ws for ch in w["text"])
            if len(ws) == 1 and (ws[0]["conf"] < 85 or letters < 3):
                continue
            # tramos cortos: al menos una palabra «de verdad» (3 letras seguidas) y buena
            # confianza; si no, suelen ser trozos de una ilustración («SA I»)
            if len(ws) <= 3 and (not any(re.search(r"[A-Za-z]{3}", w["text"]) for w in ws)
                                 or sum(w["conf"] for w in ws) / len(ws) < 75):
                continue
            ws = _reach_missed(img, ws)
            x0 = max(0, min(w["bbox"][0] for w in ws))
            y0 = max(0, min(w["bbox"][1] for w in ws))
            x1 = min(W, max(w["bbox"][2] for w in ws))
            y1 = min(H, max(w["bbox"][3] for w in ws))
            m = max(2, (y1 - y0) // 8)
            box = (max(0, x0 - m), max(0, y0 - m), min(W, x1 + m), min(H, y1 + m))
            wboxes = [tuple(w["bbox"]) for w in ws]
            ink, dist, bg, flat = text_mask(img, box, wboxes)
            inner = np.zeros_like(ink)
            for a, b_, c, d_ in wboxes:
                inner[max(0, b_ - box[1]):d_ - box[1], max(0, a - box[0]):c - box[0]] = True
            core = ink & inner
            if core.sum() < 6:
                continue
            rows = np.where(core.any(axis=1))[0]
            cols = np.where(core.any(axis=0))[0]
            top, bottom = int(rows[0]), int(rows[-1])
            step = max(1, len(cols) // 160)
            bottoms = [int(np.where(core[:, c])[0][-1]) for c in cols[::step]]
            base_row = Counter(bottoms).most_common(1)[0][0]
            size_px = max(3 * px, (base_row - top + 1) / 0.72)
            # color: el de la mayoría de la tinta, palabra por palabra (el formato de
            # salida no admite colores dentro de una línea)
            sub = img[box[1]:box[3], box[0]:box[2]]
            found = []  # (color, tinta) por palabra
            for a, b_, c, d_ in wboxes:
                m_ = np.zeros_like(core)
                m_[max(0, b_ - box[1]):d_ - box[1], max(0, a - box[0]):c - box[0]] = True
                m_ &= core
                if not m_.any():
                    continue
                strong = m_ & (dist >= 0.6 * dist[m_].max())
                found.append((np.median(sub[strong], axis=0), int(m_.sum())))
            # el color con más tinta, sumando las palabras de color parecido
            color = max((c for c, _ in found), key=lambda c: sum(
                n for c2, n in found if np.max(np.abs(c2 - c)) < 48))
            rgb = tuple(int(round(v)) for v in color)
            cint = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]
            # grosor relativo del trazo (la negrita se decide al final, contra la página)
            weight = _runs_mean(core) / size_px
            ink_rect = pymupdf.Rect((box[0] + cols[0]) * scale, (box[1] + top) * scale,
                                    (box[0] + cols[-1] + 1) * scale, (box[1] + bottom + 1) * scale)
            texts = [w["text"] for w in ws]
            if len(texts) > 1 and texts[0] in bullets and (ws[0]["bbox"][3] - ws[0]["bbox"][1]) < 0.5 * size_px:
                texts[0] = "•"
            out.append({
                "words": ws, "text": " ".join(texts), "ink": ink_rect, "glyphs": [],
                "size": size_px * scale, "base": (box[1] + base_row + 1) * scale,
                "colors": Counter({cint: 1}), "color": cint, "bold": False, "stroke": 0, "weight": weight,
                "conf": sum(w["conf"] for w in ws) / len(ws),
                "missed": sum(1 for w in ws[1:] if w.get("missed_before")) + sum(1 for w in ws if w.get("missed_edge")),
                "erase": {"box": [round(v * scale, 2) for v in box],
                          "words": [[round(v * scale, 2) for v in wb] for wb in wboxes],
                          "textured": not flat},
            })
    if out:
        # colores: los píxeles dan valores ligeramente distintos en cada línea; se unifican
        # los parecidos (así las líneas de un mismo párrafo se agrupan)
        ink_by = Counter()
        for o in out:
            ink_by[o["color"]] += len(o["text"])
        reps = []
        for c, _ in ink_by.most_common():
            rgb = ((c >> 16) & 255, (c >> 8) & 255, c & 255)
            if not any(max(abs(rgb[i] - r[i]) for i in range(3)) < 40 for r in reps):
                reps.append(rgb)
        for o in out:
            c = o["color"]
            rgb = ((c >> 16) & 255, (c >> 8) & 255, c & 255)
            r = min(reps, key=lambda r: max(abs(rgb[i] - r[i]) for i in range(3)))
            o["color"] = (r[0] << 16) | (r[1] << 8) | r[2]
            o["colors"] = Counter({o["color"]: 1})
        ws_ = sorted(o["weight"] for o in out)
        normal = ws_[len(ws_) // 2]
        for o in out:
            o["bold"] = o["weight"] > max(1.4 * normal, normal + 0.035)
    return out


def erase(doc, page, zones):
    """Borra el texto de la imagen de la página en esas zonas ({box: pt, textured: bool})."""
    np = _need("numpy")
    info = page_image(page)
    if not info or not zones:
        return 0
    xref = info["xref"]
    orig = pymupdf.Pixmap(doc, xref)
    img = _rgb_array(orig).copy()
    H, W = img.shape[:2]
    r = info["rect"]
    sx, sy = W / r.width, H / r.height
    # OpenCV solo si hay fondos con dibujo (en el navegador se descarga en ese momento)
    cv2 = _need("cv2") if any(z.get("textured") for z in zones) else None
    inpaint_mask = np.zeros((H, W), dtype=np.uint8)
    done = 0
    for z in zones:
        x0, y0, x1, y1 = z["box"]
        X0, Y0 = max(0, int((x0 - r.x0) * sx)), max(0, int((y0 - r.y0) * sy))
        X1, Y1 = min(W, int((x1 - r.x0) * sx) + 1), min(H, int((y1 - r.y0) * sy) + 1)
        if X1 - X0 < 2 or Y1 - Y0 < 2:
            continue
        region = img[Y0:Y1, X0:X1]
        wboxes = [(int((a - r.x0) * sx), int((b - r.y0) * sy), int((c - r.x0) * sx) + 1, int((d - r.y0) * sy) + 1)
                  for a, b, c, d in z.get("words") or [z["box"]]]
        ink, _, bg, _ = text_mask(img, (X0, Y0, X1, Y1), wboxes)
        # ensanchar la máscara 2 px (bordes suavizados de las letras)
        for _ in range(2):
            grown = ink.copy()
            grown[1:, :] |= ink[:-1, :]
            grown[:-1, :] |= ink[1:, :]
            grown[:, 1:] |= ink[:, :-1]
            grown[:, :-1] |= ink[:, 1:]
            ink = grown
        if z.get("textured") and cv2 is not None:
            inpaint_mask[Y0:Y1, X0:X1][ink] = 255
        else:
            region[ink] = bg.astype(np.uint8)
        done += 1
    if inpaint_mask.any():
        img = cv2.inpaint(np.ascontiguousarray(img), inpaint_mask, 3, cv2.INPAINT_TELEA)
    new = pymupdf.Pixmap(pymupdf.csRGB, W, H, np.ascontiguousarray(img).tobytes(), False)
    jpeg = "DCT" in (doc.xref_get_key(xref, "Filter")[1] or "")
    if jpeg:
        page.replace_image(xref, stream=new.tobytes("jpeg", jpg_quality=92))
    else:
        page.replace_image(xref, pixmap=new)
    return done
