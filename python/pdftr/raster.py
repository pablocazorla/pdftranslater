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


def ocr_gray(page, dpi):
    """Imagen en grises para el OCR de una página imagen, con el contraste normalizado por
    zonas: cada píxel se divide por el fondo claro de su entorno. Así el texto oscuro sobre
    cajas de color medio (marrón, naranja) queda negro sobre blanco y el OCR lo lee."""
    np = _need("numpy")
    pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)
    g = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
    if pix.stride != pix.width:
        g = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, :pix.width]
    f = 6  # el fondo se estima a 1/6 de resolución (rápido) y se amplía
    small = g[::f, ::f].astype(np.uint8)
    r = max(2, int(round(dpi / 72 * 6 / f)))  # ventana de ~12 pt: más ancha que un trazo
    bg = _max_filter(small, r)
    bg = np.repeat(np.repeat(bg, f, axis=0), f, axis=1)[: g.shape[0], : g.shape[1]]
    out = np.clip(g.astype(np.float32) * 255.0 / np.maximum(bg, 24), 0, 255).astype(np.uint8)
    return pymupdf.Pixmap(pymupdf.csGRAY, g.shape[1], g.shape[0], np.ascontiguousarray(out).tobytes(), False)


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


def segments(page, paragraphs, scale, dpi, is_garbage, seg_ok, clean_word, bullets):
    """Tramos de texto de una página imagen (coordenadas en puntos)."""
    np = _need("numpy")
    img = _rgb_array(page.get_pixmap(dpi=dpi, alpha=False))
    _LAST.update(page=page.number, img=img, scale=scale)
    H, W = img.shape[:2]
    px = 1 / scale  # puntos → píxeles
    out = []
    for para in paragraphs:
        for ln in para.get("lines", []):
            words = []
            for w in ln.get("words", []):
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
            hs = sorted(w["bbox"][3] - w["bbox"][1] for w in words)
            h = hs[len(hs) // 2]
            groups, cur = [], [words[0]]
            for w in words[1:]:
                hp = cur[-1]["bbox"][3] - cur[-1]["bbox"][1]
                hw = w["bbox"][3] - w["bbox"][1]
                jump = len(w["text"]) > 2 and len(cur[-1]["text"]) > 2 and max(hp, hw) > 2.2 * min(hp, hw)
                gx0, gx1 = cur[-1]["bbox"][2], w["bbox"][0]
                if not jump and gx1 - gx0 > max(1.6 * h, 6 * px):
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
                    "missed": sum(1 for w in ws[1:] if w.get("missed_before")),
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
