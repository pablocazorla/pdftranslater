"""Etapa 1: extracción del PDF a la representación intermedia (IR)."""
import hashlib
import json
import re
import statistics
from pathlib import Path

import pymupdf

from . import IR_VERSION
from .classify import classify_unit
from .config import CFG
from .fontmatch import FontMatcher
from .fonts import FontMap, clean_name, is_italic, weight_of
from .progress import progress, warning

HYPHEN_END = re.compile(r"[A-Za-zÀ-ÿ]-$")


# ----------------------------------------------------------------- helpers
def hexcolor(c):
    return "#%06X" % (c & 0xFFFFFF)


def luminance(c):
    r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255


def rnd(v, n=2):
    if isinstance(v, (list, tuple)):
        return [round(float(x), n) for x in v]
    return round(float(v), n)


def rect_union(rects):
    r = pymupdf.Rect(rects[0])
    for x in rects[1:]:
        r |= pymupdf.Rect(x)
    return r


def span_text(s):
    return "".join(c["c"] for c in s["chars"])


def is_horizontal(d):
    return abs(d[0] - 1) < 1e-3 and abs(d[1]) < 1e-3


def open_pdf(path):
    doc = pymupdf.open(path)
    if doc.needs_pass:
        raise ValueError("El PDF está protegido con contraseña.")
    if doc.is_encrypted:
        raise ValueError("El PDF está cifrado.")
    return doc


def text_ocg(doc):
    try:
        ocgs = doc.get_ocgs() or {}
    except Exception:
        return None, {}
    named = {v["name"]: k for k, v in ocgs.items()}
    xref = None
    for name, k in named.items():
        if name.strip().lower() in ("text", "texto", "texte", "textes"):
            xref = k
    return xref, {v["name"]: k for k, v in ocgs.items()}


# ----------------------------------------------------------------- obstacles
def collect_graphics(page):
    page_area = abs(page.rect)
    images = []
    for info in page.get_image_info():
        r = pymupdf.Rect(info["bbox"]) & page.rect
        if r.is_empty or abs(r) > 0.25 * page_area:
            continue
        images.append(r)
    drawings = []
    containers = []
    try:
        # get_cdrawings: mismos datos que get_drawings, en tuplas (mucho más rápido en
        # páginas con miles de trazos, como el texto convertido en trazos)
        draws = page.get_cdrawings()
    except Exception:
        draws = []
    for d in draws:
        r = pymupdf.Rect(d["rect"]) & page.rect
        if r.is_empty and not (r.width or r.height):
            continue
        a = abs(r)
        if d.get("fill") is not None and 0.01 * page_area < a < 0.6 * page_area:
            containers.append(r)
        if a < 0.3 * page_area:
            drawings.append({"rect": r, "draw": d})
    return images, drawings, containers


# ----------------------------------------------------------------- segmentation
def _sub_span(s, chars):
    xs0 = [c["bbox"][0] for c in chars]
    xs1 = [c["bbox"][2] for c in chars]
    d = dict(s)
    d["chars"] = chars
    d["bbox"] = (min(xs0), s["bbox"][1], max(xs1), s["bbox"][3])
    d["origin"] = chars[0]["origin"]
    return d


def split_line_segments(line):
    """Divide una línea en segmentos cuando hay huecos horizontales grandes (columnas,
    tabulaciones o rellenos de espacios), trabajando a nivel de carácter."""
    horizontal = is_horizontal(line["dir"])
    segs, cur, last_x1 = [], [], None
    for s in line["spans"]:
        part = []
        for c in s["chars"]:
            if c["c"].strip() and horizontal:
                if last_x1 is not None and c["bbox"][0] - last_x1 > max(1.5 * s["size"], 8):
                    if part:
                        cur.append(_sub_span(s, part))
                        part = []
                    if cur:
                        segs.append(cur)
                        cur = []
                last_x1 = c["bbox"][2]
            part.append(c)
        if part:
            cur.append(_sub_span(s, part))
    if cur:
        segs.append(cur)
    out = []
    for seg in segs:
        while seg and span_text(seg[-1]).strip() == "":
            seg.pop()
        while seg and span_text(seg[0]).strip() == "":
            seg.pop(0)
        if seg:
            out.append(seg)
    return out


def find_badge_shape(span, drawings):
    """Busca un gráfico vectorial pequeño (círculo) bajo un glifo blanco."""
    bb = pymupdf.Rect(span["bbox"])
    c = pymupdf.Point((bb.x0 + bb.x1) / 2, (bb.y0 + bb.y1) / 2)
    best = None
    for d in drawings:
        r = d["rect"]
        if r.contains(c) and r.width < 3.2 * span["size"] and r.height < 3.2 * span["size"] and d["draw"].get("fill") is not None:
            if best is None or abs(r) < abs(best["rect"]):
                best = d
    return best


def serialize_drawing(d):
    items = []
    for it in d["items"]:
        op = it[0]
        if op == "l":
            items.append(["l", rnd(tuple(it[1]), 3), rnd(tuple(it[2]), 3)])
        elif op == "c":
            items.append(["c"] + [rnd(tuple(p), 3) for p in it[1:5]])
        elif op == "re":
            items.append(["re", rnd(tuple(it[1]), 3)])
        elif op == "qu":
            q = it[1]
            pts = (q.ul, q.ur, q.ll, q.lr) if hasattr(q, "ul") else q
            items.append(["qu", [rnd(tuple(p), 3) for p in pts]])
    return {
        "items": items,
        "fill": rnd(d.get("fill"), 4) if d.get("fill") is not None else None,
        "color": rnd(d.get("color"), 4) if d.get("color") is not None else None,
        "width": d.get("width") or 0,
        "even_odd": bool(d.get("even_odd")),
        "fill_opacity": d.get("fill_opacity") if d.get("fill_opacity") is not None else 1,
        "stroke_opacity": d.get("stroke_opacity") if d.get("stroke_opacity") is not None else 1,
        "closePath": bool(d.get("closePath")),
        "rect": rnd(tuple(d["rect"]), 3),
    }


def load_original_fonts(doc, page):
    """Fuentes embebidas de la página (subset): {nombre_limpio: [(xref, Font)]}."""
    out = {}
    for f in page.get_fonts(full=True):
        xref, name = f[0], clean_name(f[3])
        try:
            _, ext, _, buf = doc.extract_font(xref)
            if not buf:
                continue
            out.setdefault(name, []).append((xref, pymupdf.Font(fontbuffer=buf)))
        except Exception:
            continue
    return out


def _okey(o):
    return (round(o[0], 1), round(o[1], 1))


def trace_glyph_ids(page):
    """{origen_del_carácter: id_de_glifo} a partir de get_texttrace()."""
    out = {}
    try:
        for t in page.get_texttrace():
            for ch in t["chars"]:
                out[_okey(ch[2])] = ch[1]
    except Exception:
        pass
    return out


def match_original_font(span, orig_fonts, gids=None, matcher=None):
    """Elige el subset embebido correcto: debe contener los IDs de glifo usados
    (varios subsets pueden compartir nombre) y dar un ancho parecido."""
    t = span_text(span).rstrip()
    cands = orig_fonts.get(clean_name(span["font"]), [])
    best = None
    chars = [c for c in span["chars"] if c["c"].strip()]
    if not chars:
        return None
    used = [g for g in ((gids or {}).get(_okey(c["origin"])) for c in chars) if g is not None]
    w_org = chars[-1]["bbox"][2] - chars[0]["bbox"][0]
    if matcher is not None and used:
        pairs = [(c["c"], (gids or {}).get(_okey(c["origin"]))) for c in chars]
        for x, _ in cands:
            codes = matcher.match(x, pairs)
            if codes:
                return x, codes
    for xref, font in cands:
        if used:
            if max(used) >= getattr(font, "glyph_count", 10**6):
                continue
            covered = sum(1 for c in chars if font.has_glyph(ord(c["c"])))
            d = -covered
            if best is None or d < best[0]:
                best = (d, xref)
            continue
        if not all(font.has_glyph(ord(c["c"])) for c in chars):
            continue
        w = font.text_length(t.strip(), fontsize=span["size"])
        d = abs(w - w_org)
        if best is None or d < best[0]:
            best = (d, xref)
    return (best[1], None) if best else (None, None)


def is_glyph_atom(span, line_spans, fm):
    """Íconos / letras de otra familia incrustados en una línea (p.ej. '3' de espadas, 'C -')."""
    t = span_text(span).strip()
    if not t or len(t) > 3:
        return False
    others = [s for s in line_spans if s is not span and len(span_text(s).strip()) > 3]
    if not others:
        return False
    role = fm.role_for(span["font"])
    other_role = fm.role_for(max(others, key=lambda s: len(span_text(s)))["font"])
    if role == other_role:
        return False
    return True


def is_badge(span, line_spans):
    t = span_text(span).strip()
    if not t or len(t) > 2 or luminance(span["color"]) < 0.85:
        return False
    others = [s for s in line_spans if s is not span and span_text(s).strip()]
    if not others:
        return False
    return any(luminance(o["color"]) < 0.6 for o in others)


# ----------------------------------------------------------------- unit building
def ink_runs(spans):
    """Tramos de caracteres con tinta que comparten línea base y cuerpo, en orden.

    Se calculan carácter a carácter para no depender de cómo parta MuPDF la línea en
    spans. Devuelve [(x0, x1, línea_base, cuerpo)]."""
    runs = []
    for s in spans:
        sz = s["size"]
        for c in s["chars"]:
            if not c["c"].strip():
                continue
            base = c["origin"][1]
            r = runs[-1] if runs else None
            if r and abs(r[2] - base) < 0.05 and abs(r[3] - sz) < 0.05 and c["bbox"][0] >= r[0]:
                r[1] = max(r[1], c["bbox"][2])
            else:
                runs.append([c["bbox"][0], c["bbox"][2], base, sz])
    return [tuple(r) for r in runs]


def line_origin(spans, ref):
    """Origen de una línea: x del primer carácter con tinta y la línea base que comparten
    más caracteres de texto. Se calcula por carácter, no por span, porque cada versión
    de MuPDF puede partir la misma línea en spans distintos."""
    count = {}
    first = None
    for s in spans:
        for c in s["chars"]:
            if not c["c"].strip():
                continue
            if first is None or c["origin"][0] < first:
                first = c["origin"][0]
            y = round(c["origin"][1], 2)
            count[y] = count.get(y, 0) + 1
    if not count:
        return ref["origin"]
    base = max(count.items(), key=lambda kv: (kv[1], -kv[0]))[0]
    return (first, base)


def line_record(seg, line, badge_drawings, atoms, pno, atom_counter, fm, orig_fonts, gids=None, matcher=None):
    spans, items = [], []
    horizontal = is_horizontal(line["dir"])
    for s in seg:
        t = span_text(s)
        if horizontal and is_badge(s, seg):
            shape = find_badge_shape(s, badge_drawings)
            if shape is not None:
                atom_counter[0] += 1
                aid = f"p{pno}-a{atom_counter[0]}"
                atoms.append({
                    "id": aid, "type": "badge", "glyph": t.strip(), "font": clean_name(s["font"]),
                    **dict(zip(("font_xref", "font_codes"), match_original_font(s, orig_fonts, gids, matcher))),
                    "char_dx": [rnd(c["origin"][0] - s["chars"][0]["origin"][0]) for c in s["chars"] if c["c"].strip()],
                    "size": rnd(s["size"]), "color": hexcolor(s["color"]), "bbox": rnd(tuple(s["bbox"])),
                    "origin": rnd(tuple(s["origin"])), "shape": serialize_drawing(shape["draw"]),
                })
                items.append(("atom", aid, s))
                continue
        if horizontal and is_glyph_atom(s, seg, fm):
            xref, codes = match_original_font(s, orig_fonts, gids, matcher)
            if xref:
                chars = [c for c in s["chars"] if c["c"].strip()]
                atom_counter[0] += 1
                aid = f"p{pno}-a{atom_counter[0]}"
                atoms.append({
                    "id": aid, "type": "glyph", "glyph": t.strip(), "font": clean_name(s["font"]), "font_xref": xref, "font_codes": codes,
                    "char_dx": [rnd(c["origin"][0] - chars[0]["origin"][0]) for c in chars],
                    "size": rnd(s["size"]), "color": hexcolor(s["color"]),
                    "bbox": rnd((chars[0]["bbox"][0], s["bbox"][1], chars[-1]["bbox"][2], s["bbox"][3])),
                    "origin": rnd((chars[0]["origin"][0], chars[0]["origin"][1])),
                    "width": rnd(chars[-1]["bbox"][2] - chars[0]["bbox"][0]),
                })
                items.append(("atom", aid, s))
                continue
        spans.append(s)
        items.append(("span", t, s))
    nonws = [s for s in spans if span_text(s).strip()]
    if not nonws and not any(i[0] == "atom" for i in items):
        return None
    ref = max(nonws, key=lambda s: len(span_text(s).strip())) if nonws else seg[0]
    ink = [c for s in seg for c in s["chars"] if c["c"].strip()]
    if ink and horizontal:
        bb = pymupdf.Rect(min(c["bbox"][0] for c in ink), min(s["bbox"][1] for s in seg),
                          max(c["bbox"][2] for c in ink), max(s["bbox"][3] for s in seg))
    else:
        bb = rect_union([s["bbox"] for s in nonws] or [seg[0]["bbox"]])
    return {
        "items": items,
        "spans": nonws,
        "bbox": bb,
        "origin": line_origin(nonws, ref) if horizontal else ref["origin"],
        "size": ref["size"],
        "font": clean_name(ref["font"]),
        "color": ref["color"],
        "bold": all(weight_of(s["font"], s["flags"]) != "regular" for s in nonws) if nonws else False,
        "dir": line["dir"],
        "text": "".join(span_text(s) for s in spans).strip(),
    }


def cluster_columns(block_lines):
    """block_lines: list of list-of-segments. Agrupa segmentos por columna (solapamiento en x)."""
    clusters = []
    for segs in block_lines:
        for seg in segs:
            x0 = min(s["bbox"][0] for s in seg)
            x1 = max(s["bbox"][2] for s in seg)
            placed = False
            for c in clusters:
                ov = min(c["x1"], x1) - max(c["x0"], x0)
                if ov > 0.3 * min(c["x1"] - c["x0"], x1 - x0):
                    c["segs"].append(seg)
                    c["x0"], c["x1"] = min(c["x0"], x0), max(c["x1"], x1)
                    placed = True
                    break
            if not placed:
                clusters.append({"x0": x0, "x1": x1, "segs": [seg]})
    return clusters


def breaks_paragraph(prev, ln):
    """¿Empieza `ln` una unidad nueva respecto de la línea anterior `prev`?

    Es el único criterio para separar párrafos: se usa igual dentro de un bloque de
    MuPDF y entre bloques distintos, para que el resultado no dependa de cómo agrupe
    los bloques cada versión de PyMuPDF."""
    gap = ln["bbox"].y0 - prev["bbox"].y1
    path_prev = not is_horizontal(prev["dir"])
    path_cur = not is_horizontal(ln["dir"])
    return (
        abs(ln["size"] - prev["size"]) > 0.8
        or ln["bold"] != prev["bold"]
        or path_prev != path_cur
        or gap > 1.0 * max(ln["size"], prev["size"])
        or (not (path_prev and path_cur) and ln["bbox"].y0 < prev["bbox"].y1 - 0.4 * ln["size"])
    )


def group_lines(lines):
    """Divide una secuencia de líneas en unidades según cambios de estilo o huecos."""
    units, cur = [], []
    for ln in lines:
        if cur and breaks_paragraph(cur[-1], ln):
            units.append(cur)
            cur = []
        cur.append(ln)
    if cur:
        units.append(cur)
    return units


def _style_key(ln):
    return (ln["font"], round(ln["size"], 1), ln["color"], ln["bold"])


def merge_line_groups(groups):
    """Une grupos que son en realidad líneas consecutivas del mismo párrafo (InDesign
    suele exportar cada línea centrada como bloque propio) y trozos de texto en curva."""
    out = []
    for g in groups:
        first = g[0]
        merged = False
        for prev in reversed(out[-6:]):
            last = prev[-1]
            if _style_key(last) != _style_key(first):
                continue
            ph, fh = is_horizontal(last["dir"]), is_horizontal(first["dir"])
            if not ph and not fh:
                if abs(first["bbox"].x0 - last["bbox"].x1) < 2 * first["size"]:
                    prev.extend(g)
                    merged = True
                    break
                continue
            if not (ph and fh):
                continue
            dy = first["origin"][1] - last["origin"][1]
            size = first["size"]
            if not (0.95 * size <= dy <= 1.45 * size):
                continue
            lcx = (last["bbox"].x0 + last["bbox"].x1) / 2
            fcx = (first["bbox"].x0 + first["bbox"].x1) / 2
            aligned = abs(lcx - fcx) < 3 or abs(last["bbox"].x0 - first["bbox"].x0) < 1.5 or abs(last["bbox"].x1 - first["bbox"].x1) < 1.5
            overlap = min(last["bbox"].x1, first["bbox"].x1) - max(last["bbox"].x0, first["bbox"].x0)
            same_column = overlap > 0.3 * min(last["bbox"].width, first["bbox"].width)
            # Misma columna y sin ruptura de párrafo: es lo que habría unido group_lines
            # si MuPDF hubiera puesto las dos líneas en el mismo bloque (sangría francesa
            # de viñetas, párrafos partidos en bloques, etc.).
            if same_column and (aligned or not breaks_paragraph(last, first)):
                prev.extend(g)
                merged = True
                break
        if not merged:
            out.append(list(g))
    return out


def detect_align(lines, images):
    if len(lines) >= 2:
        bb = rect_union([l["bbox"] for l in lines])
        cx = (bb.x0 + bb.x1) / 2
        lefts = [l["bbox"].x0 for l in lines]
        rights = [l["bbox"].x1 for l in lines]
        centers = [(l["bbox"].x0 + l["bbox"].x1) / 2 for l in lines]
        if max(lefts) - min(lefts) < 1.5:
            if len(lines) >= 3 and max(rights[:-1]) - min(rights[:-1]) < 1.5:
                return "justify"
            return "left"
        if all(abs(c - cx) < 2 for c in centers):
            return "center"
        if max(rights) - min(rights) < 1.5:
            return "right"
        return "left"
    l = lines[0]
    bb = l["bbox"]
    cx = (bb.x0 + bb.x1) / 2
    # imagen alineada arriba/abajo -> rótulo centrado
    for r in images:
        if abs((r.x0 + r.x1) / 2 - cx) < 3 and (abs(r.y1 - bb.y0) < 25 or abs(bb.y1 - r.y0) < 25) and r.width > bb.width * 0.5:
            return "center"
    return "left"


def compute_grow(rect, obstacles, page_rect, containers, multi_line):
    pad = CFG.OBSTACLE_PAD_PT
    m = CFG.PAGE_MARGIN_PT
    lim = {
        "down": page_rect.y1 - m - rect.y1,
        "up": rect.y0 - (page_rect.y0 + m),
        "right": page_rect.x1 - m - rect.x1,
        "left": rect.x0 - (page_rect.x0 + m),
    }
    # contenedor (caja de color) que encierra el texto
    cont = None
    for c in containers:
        if c.contains(rect) and (cont is None or abs(c) < abs(cont)):
            cont = c
    if cont is not None:
        lim["down"] = min(lim["down"], cont.y1 - 4 - rect.y1)
        lim["right"] = min(lim["right"], cont.x1 - 4 - rect.x1)
        lim["left"] = min(lim["left"], rect.x0 - (cont.x0 + 4))
        lim["up"] = min(lim["up"], rect.y0 - (cont.y0 + 4))
    rcy = (rect.y0 + rect.y1) / 2
    rcx = (rect.x0 + rect.x1) / 2
    for o in obstacles:
        if o.intersects(rect):
            # cajas que apenas se tocan (p.ej. dos rótulos apilados): limitan en su dirección
            inter = o & rect
            if inter.height < 0.5 * min(o.height, rect.height) and inter.width > 0:
                if (o.y0 + o.y1) / 2 > rcy:
                    lim["down"] = min(lim["down"], 0.0)
                else:
                    lim["up"] = min(lim["up"], 0.0)
            elif inter.width < 0.5 * min(o.width, rect.width) and inter.height > 0:
                if (o.x0 + o.x1) / 2 > rcx:
                    lim["right"] = min(lim["right"], 0.0)
                else:
                    lim["left"] = min(lim["left"], 0.0)
            continue
        if o.x0 < rect.x1 and o.x1 > rect.x0:  # solapa en x
            if o.y0 >= rect.y1 - 1:
                lim["down"] = min(lim["down"], o.y0 - rect.y1 - pad)
            if o.y1 <= rect.y0 + 1:
                lim["up"] = min(lim["up"], rect.y0 - o.y1 - pad)
        if o.y0 < rect.y1 and o.y1 > rect.y0:  # solapa en y
            if o.x0 >= rect.x1 - 1:
                lim["right"] = min(lim["right"], o.x0 - rect.x1 - CFG.OBSTACLE_PAD_H_PT)
            if o.x1 <= rect.x0 + 1:
                lim["left"] = min(lim["left"], rect.x0 - o.x1 - CFG.OBSTACLE_PAD_H_PT)
    out = {}
    for k, v in lim.items():
        cap = CFG.MAX_GROW_PT if k in ("down", "up") else (0 if multi_line else CFG.MAX_GROW_H_PT)
        out[k] = rnd(max(0.0, min(v, cap)), 1)
    return out


def build_unit(pno, idx, lines, images, fm, glyph_atom_ids=()):
    spans_all = [s for l in lines for s in l["spans"]]
    if not spans_all and not any(i[0] == "atom" for l in lines for i in l["items"]):
        return None
    dom = max(spans_all, key=lambda s: len(span_text(s).strip())) if spans_all else None
    if dom is None:
        return None
    base_font = clean_name(dom["font"])
    base_weight = weight_of(dom["font"], dom["flags"])
    base_bold = base_weight != "regular"
    base_italic = is_italic(dom["font"], dom["flags"])
    path = not is_horizontal(lines[0]["dir"])

    # texto con marcado
    parts, plain_parts = [], []
    atoms = []
    for li, ln in enumerate(lines):
        line_txt, line_plain = [], []
        for kind, val, s in ln["items"]:
            if kind == "atom":
                raw_t = span_text(s)
                lead = " " if raw_t[:1].isspace() else ""
                trail = " " if raw_t[-1:].isspace() else ""
                line_txt.append(f"{lead}⟦{val.split('-')[-1]}⟧{trail}")
                line_plain.append(f"{lead}{raw_t.strip()}{trail}")
                atoms.append(val)
                continue
            t = val.replace("\xad", "")
            if not t:
                continue
            b = weight_of(s["font"], s["flags"]) != "regular"
            it = is_italic(s["font"], s["flags"])
            esc = t.replace("<", "&lt;").replace(">", "&gt;")
            if t.strip():
                if b and not base_bold:
                    esc = f"<b>{esc}</b>"
                if it and not base_italic:
                    esc = f"<i>{esc}</i>"
            line_txt.append(esc)
            line_plain.append(t)
        lt = "".join(line_txt).strip()
        lp = "".join(line_plain).strip()
        if li > 0 and parts:
            prev = parts[-1]
            prev_plain = plain_parts[-1]
            starts_bullet = re.match(r"^(•|·|–|-\s|\d+\.\s)", lp or "") is not None
            if starts_bullet:
                parts.append("<br>")
                plain_parts.append("\n")
            elif HYPHEN_END.search(prev_plain) and lp[:1].islower():
                parts[-1] = re.sub(r"-(</[bi]>)*$", lambda m: m.group(1) or "", prev)
                plain_parts[-1] = prev_plain[:-1]
            else:
                parts.append(" ")
                plain_parts.append(" ")
        parts.append(lt)
        plain_parts.append(lp)
    if path:
        parts = ["".join(span_text(s) for s in ln["spans"]) for ln in lines]
        plain_parts = list(parts)
    source = re.sub(r"[ \t]+", " ", "".join(parts)).strip()
    source = re.sub(r"</b>(\s*)<b>", r"\1", source)
    source = re.sub(r"</i>(\s*)<i>", r"\1", source)
    plain = re.sub(r"[ \t]+", " ", "".join(plain_parts)).strip()

    bbox = rect_union([l["bbox"] for l in lines])
    origins = [l["origin"][1] for l in lines]
    diffs = [b - a for a, b in zip(origins, origins[1:]) if b > a]
    lh = statistics.median(diffs) if diffs else dom["size"] * 1.2

    # rectángulos de redacción: banda central de cada tramo de texto (no toca glifos vecinos)
    redact = []
    for ln in lines:
        for kind, val, s in ln["items"]:
            if kind == "atom" and val in glyph_atom_ids:
                o, sz, bb = s["origin"], s["size"], s["bbox"]
                redact.append(rnd((bb[0] + 0.3, o[1] - 0.55 * sz, bb[2] - 0.3, o[1] - 0.12 * sz)))
    if path:
        for s in spans_all:
            for c in s["chars"]:
                if c["c"].strip():
                    r = pymupdf.Rect(c["bbox"])
                    redact.append(rnd(tuple(pymupdf.Rect(r.x0 + 0.3, r.y0 + r.height * 0.3, r.x1 - 0.3, r.y1 - r.height * 0.3))))
    else:
        for ln in lines:
            for x0, x1, base, sz in ink_runs(ln["spans"]):
                redact.append(rnd((x0 + 0.3, base - 0.55 * sz, x1 - 0.3, base - 0.12 * sz)))

    unit = {
        "id": f"p{pno}-u{idx:02d}",
        "page": pno,
        "kind": "path" if path else "text",
        "translate": True,
        "reason_keep": None,
        "bbox": rnd(tuple(bbox)),
        "redact_rects": redact,
        "lines": [{"bbox": rnd(tuple(l["bbox"])), "origin": rnd(tuple(l["origin"])), "dir": rnd(tuple(l["dir"]), 4)} for l in lines],
        "source_text": source,
        "plain_text": plain,
        "style": {
            "font": base_font,
            "role": fm.role_for(base_font),
            "weight": base_weight,
            "bold": base_bold,
            "italic": base_italic,
            "size": rnd(dom["size"]),
            "color": hexcolor(dom["color"]),
            "line_height": rnd(lh),
            "first_baseline": rnd(lines[0]["origin"][1]),
            "align": "left",
            "uppercase": plain.isupper() and len(re.sub(r"[^A-Za-z]", "", plain)) > 2,
            "on_dark_bg": luminance(dom["color"]) > 0.8,
        },
        "atoms": atoms,
        "min_size": rnd(min(s["size"] for s in spans_all)),
    }
    if path:
        chars = []
        for ln in lines:
            for s in ln["spans"]:
                for c in s["chars"]:
                    chars.append({"c": c["c"], "origin": rnd(tuple(c["origin"])), "bbox": rnd(tuple(c["bbox"])), "dir": rnd(tuple(ln["dir"]), 4)})
        unit["path_chars"] = chars
    return unit


# ----------------------------------------------------------------- main
def extract(pdf_path, out_dir, fm=None):
    out_dir = Path(out_dir)
    fm = fm or FontMap()
    data = Path(pdf_path).read_bytes()
    doc = open_pdf(pdf_path)
    if doc.page_count == 0:
        raise ValueError("El PDF no tiene páginas.")
    ocg_text, ocgs = text_ocg(doc)
    ir = {
        "ir_version": IR_VERSION,
        "source": {
            "filename": Path(pdf_path).name,
            "sha256": hashlib.sha256(data).hexdigest(),
            "pages": doc.page_count,
            "producer": doc.metadata.get("producer", ""),
            "creator": doc.metadata.get("creator", ""),
            "bytes": len(data),
        },
        "ocgs": ocgs,
        "text_ocg": ocg_text,
        "font_metrics": {},
        "pages": [],
    }
    metric_acc = {}
    matcher = FontMatcher(doc)
    total_chars = 0
    for pno, page in enumerate(doc, start=1):
        progress("extract", pno, doc.page_count, f"Analizando página {pno}")
        if page.rotation:
            page.remove_rotation()
        images, drawings, containers = collect_graphics(page)
        raw = page.get_text("rawdict", flags=pymupdf.TEXT_PRESERVE_LIGATURES | pymupdf.TEXT_PRESERVE_WHITESPACE)
        atoms, atom_counter = [], [0]
        orig_fonts = load_original_fonts(doc, page)
        gids = trace_glyph_ids(page)
        units_lines = []
        for b in raw["blocks"]:
            if b["type"] != 0:
                continue
            block_lines = []
            for line in b["lines"]:
                segs = split_line_segments(line)
                if segs:
                    block_lines.append([(seg, line) for seg in segs])
            if not block_lines:
                continue
            path_block = any(not is_horizontal(segs[0][1]["dir"]) for segs in block_lines)
            if path_block:
                groups = [[x for segs in block_lines for x in segs]]
            else:
                flat = [[seg for seg, _ in segs] for segs in block_lines]
                line_of = {id(seg): ln for segs in block_lines for seg, ln in segs}
                cols = cluster_columns(flat)
                groups = [[(seg, line_of[id(seg)]) for seg in c["segs"]] for c in cols]
            for g in groups:
                recs = []
                for seg, line in g:
                    rec = line_record(seg, line, drawings, atoms, pno, atom_counter, fm, orig_fonts, gids, matcher)
                    if rec:
                        recs.append(rec)
                if not path_block:
                    recs.sort(key=lambda r: (round(r["bbox"].y0), r["bbox"].x0))
                units_lines.extend(group_lines(recs))
        units_lines = merge_line_groups(units_lines)
        glyph_ids = {a["id"] for a in atoms if a["type"] == "glyph"}

        units = []
        for ls in units_lines:
            u = build_unit(pno, len(units) + 1, ls, images, fm, glyph_ids)
            if u:
                u["_lines"] = ls
                units.append(u)
        # alineación y clasificación
        for u in units:
            u["style"]["align"] = detect_align(u.pop("_lines"), images)
            classify_unit(u)
            total_chars += len(u["plain_text"]) if u["translate"] else 0
        # alineación centrada por simetría (títulos entre ornamentos / centrados en página)
        for u in units:
            if len(u["lines"]) == 1 and u["style"]["align"] == "left":
                bb = pymupdf.Rect(u["bbox"])
                cx = (bb.x0 + bb.x1) / 2
                if abs(cx - page.rect.width / 2) < 3 and u["style"]["size"] >= 11:
                    u["style"]["align"] = "center"
        # espacio libre
        unit_rects = [pymupdf.Rect(u["bbox"]) for u in units]
        draw_rects = [d["rect"] for d in drawings if d["rect"].width > 2 or d["rect"].height > 2]
        for i, u in enumerate(units):
            r = pymupdf.Rect(u["bbox"])
            obstacles = images + [ur for j, ur in enumerate(unit_rects) if j != i] + [
                d for d in draw_rects if d.width < 0.5 * page.rect.width or d.height < 0.5 * page.rect.height
            ]
            grow = compute_grow(r, obstacles, page.rect, containers, len(u["lines"]) > 1)
            if len(u["lines"]) == 1 and u["style"]["size"] >= 12 and u["style"]["align"] == "left" and grow["left"] < 10 and grow["right"] < 10:
                u["style"]["align"] = "center"
            u["layout"] = {"max_grow": grow}
            area_w = r.width + (grow["right"] if u["style"]["align"] == "left" else 0)
            lines_cap = max(1, int((r.height + grow["down"]) / max(u["style"]["line_height"], 1)) + 0)
            avg_char = u["style"]["size"] * 0.5
            u["layout"]["char_capacity_est"] = int(max(area_w, 1) / avg_char * lines_cap)
        # métricas de fuente (ancho original / ancho sustituta) por fuente original
        for b in raw["blocks"]:
            if b["type"] != 0:
                continue
            for line in b["lines"]:
                if not is_horizontal(line["dir"]):
                    continue
                for s in line["spans"]:
                    t = span_text(s)
                    if len(t.strip()) < 4 or "  " in t or s["size"] < CFG.MIN_READABLE_PT:
                        continue
                    name = clean_name(s["font"])
                    _, font, _ = fm.resolve(name, weight=weight_of(s["font"], s["flags"]), italic=is_italic(s["font"], s["flags"]))
                    w_sub = font.text_length(t, fontsize=s["size"])
                    w_org = s["bbox"][2] - s["bbox"][0]
                    if w_sub > 0:
                        acc = metric_acc.setdefault(name, [0.0, 0.0])
                        acc[0] += w_org
                        acc[1] += w_sub
        ir["pages"].append({
            "index": pno,
            "width": rnd(page.rect.width),
            "height": rnd(page.rect.height),
            "rotation": 0,
            "units": units,
            "atoms": atoms,
            "obstacles": [{"kind": "image", "bbox": rnd(tuple(r))} for r in images],
        })
    for name, (wo, ws) in metric_acc.items():
        ir["font_metrics"][name] = rnd(max(0.85, min(1.15, wo / ws)), 3)
    if total_chars == 0:
        pass  # sin texto real: puede estar en trazos (lo decide el OCR, ver ocr.py)
    ir["stats"] = {
        "units": sum(len(p["units"]) for p in ir["pages"]),
        "translatable": sum(1 for p in ir["pages"] for u in p["units"] if u["translate"]),
        "chars": total_chars,
        "atoms": sum(len(p["atoms"]) for p in ir["pages"]),
    }
    (out_dir / "ir.json").write_text(json.dumps(ir, ensure_ascii=False, indent=1), encoding="utf-8")
    return ir
