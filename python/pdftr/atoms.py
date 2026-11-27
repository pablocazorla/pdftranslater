"""Casos especiales: insignias inline (círculo vectorial + número) y texto sobre curva."""
import math
import re

import pymupdf

from .layout import strip_markup


def hex_to_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


# --------------------------------------------------------------- badges
def badge_width(atom):
    if atom["type"] == "glyph":
        return atom["width"]
    r = atom["shape"]["rect"]
    return (r[2] - r[0]) + 1.0


class OriginalFonts:
    """Fuentes embebidas del PDF original, cargadas por xref (para íconos y números)."""

    def __init__(self, doc):
        self.doc = doc
        self._c = {}

    def get(self, xref):
        if not xref:
            return None
        if xref not in self._c:
            try:
                _, _, _, buf = self.doc.extract_font(xref)
                self._c[xref] = pymupdf.Font(fontbuffer=buf) if buf else None
            except Exception:
                self._c[xref] = None
        return self._c[xref]


def draw_glyph(page, atom, x, baseline, orig_baseline, fm, ofonts, oc=0, raw=None):
    dy = baseline - orig_baseline
    y = atom["origin"][1] + dy
    if raw is not None and atom.get("font_xref") and raw.add(atom["font_xref"], atom["glyph"], x, y, atom["size"], hex_to_rgb(atom["color"]), atom.get("font_codes"), atom.get("char_dx")):
        return
    font = ofonts.get(atom.get("font_xref")) if ofonts else None
    if font is None:
        _, font, _ = fm.resolve(atom["font"])
    tw = pymupdf.TextWriter(page.rect)
    tw.append((x, y), atom["glyph"], font=font, fontsize=atom["size"])
    tw.write_text(page, color=hex_to_rgb(atom["color"]), oc=oc)


def badge_line_baseline(unit, atom):
    ay = (atom["bbox"][1] + atom["bbox"][3]) / 2
    best = None
    for ln in unit["lines"]:
        y0, y1 = ln["bbox"][1], ln["bbox"][3]
        d = 0 if y0 - 2 <= ay <= y1 + 2 else min(abs(ay - y0), abs(ay - y1))
        if best is None or d < best[0]:
            best = (d, ln["origin"][1])
    return best[1] if best else atom["origin"][1]


def remove_badges(page, atoms):
    """Elimina el círculo y el número originales (solo gráficos totalmente cubiertos)."""
    if not atoms:
        return
    for a in atoms:
        r = pymupdf.Rect(a["shape"]["rect"])
        page.add_redact_annot(r + (-0.6, -0.6, 0.6, 0.6), fill=False)
    page.apply_redactions(
        images=pymupdf.PDF_REDACT_IMAGE_NONE,
        graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
        text=pymupdf.PDF_REDACT_TEXT_REMOVE,
    )


def draw_badge(page, atom, x, baseline, orig_baseline, fm, oc=0, ofonts=None, raw=None):
    shp = atom["shape"]
    r = pymupdf.Rect(shp["rect"])
    dx = (x + 0.5) - r.x0
    dy = baseline - orig_baseline
    P = lambda p: pymupdf.Point(p[0] + dx, p[1] + dy)
    shape = page.new_shape()
    for it in shp["items"]:
        op = it[0]
        if op == "l":
            shape.draw_line(P(it[1]), P(it[2]))
        elif op == "c":
            shape.draw_bezier(P(it[1]), P(it[2]), P(it[3]), P(it[4]))
        elif op == "re":
            q = it[1]
            shape.draw_rect(pymupdf.Rect(q[0] + dx, q[1] + dy, q[2] + dx, q[3] + dy))
        elif op == "qu":
            pts = [P(p) for p in it[1]]
            shape.draw_quad(pymupdf.Quad(*pts))
    shape.finish(
        fill=tuple(shp["fill"]) if shp["fill"] else None,
        color=tuple(shp["color"]) if shp["color"] else None,
        width=shp["width"] or 0,
        even_odd=shp["even_odd"],
        closePath=shp["closePath"],
        fill_opacity=shp.get("fill_opacity", 1),
        stroke_opacity=shp.get("stroke_opacity", 1),
        oc=oc,
    )
    shape.commit(overlay=True)
    # número centrado en el círculo, misma línea base relativa (fuente original si existe)
    gx = atom["origin"][0] + dx
    oy0 = atom["origin"][1] + dy
    if raw is not None and atom.get("font_xref") and raw.add(atom["font_xref"], atom["glyph"], gx, oy0, atom["size"], hex_to_rgb(atom["color"]), atom.get("font_codes"), atom.get("char_dx")):
        return pymupdf.Rect(r.x0 + dx, r.y0 + dy, r.x1 + dx, r.y1 + dy)
    font = ofonts.get(atom.get("font_xref")) if ofonts else None
    if font is None:
        _, font, _ = fm.resolve(atom["font"])
    size = atom["size"]
    w = font.text_length(atom["glyph"], fontsize=size)
    cx = (r.x0 + r.x1) / 2 + dx
    oy = atom["origin"][1] + dy
    tw = pymupdf.TextWriter(page.rect)
    tw.append((cx - w / 2, oy), atom["glyph"], font=font, fontsize=size)
    tw.write_text(page, color=hex_to_rgb(atom["color"]), oc=oc)
    return pymupdf.Rect(r.x0 + dx, r.y0 + dy, r.x1 + dx, r.y1 + dy)


# --------------------------------------------------------------- text on path
def _polyline(chars):
    pts = []
    for c in chars:
        if not c["c"].strip():
            continue
        pts.append((c["origin"][0], c["origin"][1], c))
    if not pts:
        return None
    poly = [(p[0], p[1]) for p in pts]
    last = pts[-1][2]
    d = last["dir"]
    w = last["bbox"][2] - last["bbox"][0]
    poly.append((last["origin"][0] + d[0] * w, last["origin"][1] + d[1] * w))
    return poly


def _point_at(poly, cum, s):
    if s <= 0:
        (x0, y0), (x1, y1) = poly[0], poly[1]
        L = max(cum[1], 1e-6)
        return x0 + (x1 - x0) * s / L, y0 + (y1 - y0) * s / L, math.atan2(y1 - y0, x1 - x0)
    for i in range(1, len(poly)):
        if s <= cum[i] or i == len(poly) - 1:
            (x0, y0), (x1, y1) = poly[i - 1], poly[i]
            seg = max(cum[i] - cum[i - 1], 1e-6)
            t = (s - cum[i - 1]) / seg
            return x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, math.atan2(y1 - y0, x1 - x0)


def draw_path_text(page, unit, text, fm, oc=0, offset=(0, 0), color=None, role=None):
    """Coloca el texto traducido a lo largo del arco original, glifo a glifo.
    `color` y `role` (familia del mapa de fuentes) permiten cambiarlos a mano."""
    chars = unit.get("path_chars") or []
    poly = _polyline(chars)
    if poly and (offset[0] or offset[1]):
        poly = [(x + offset[0], y + offset[1]) for x, y in poly]
    plain = strip_markup(text).strip()
    st = unit["style"]
    if not poly or len(poly) < 2 or not plain:
        return None
    if st.get("uppercase"):
        plain = plain.upper()
    cum = [0.0]
    for (x0, y0), (x1, y1) in zip(poly, poly[1:]):
        cum.append(cum[-1] + math.hypot(x1 - x0, y1 - y0))
    L = cum[-1]
    rel, font, _ = fm.resolve(st["font"], weight=st.get("weight"), italic=st["italic"], role=role)
    size = st["size"]
    W = font.text_length(plain, fontsize=size)
    scale = 1.0
    if W > L * 1.04:
        scale = max(0.55, (L * 1.04) / W)
    size *= scale
    W = font.text_length(plain, fontsize=size)
    s = (L - W) / 2
    color = hex_to_rgb(color or st["color"])
    for ch in plain:
        cw = font.text_length(ch, fontsize=size)
        x, y, ang = _point_at(poly, cum, s + cw / 2)
        # retroceder media letra sobre la tangente para obtener el origen
        ox, oy = x - math.cos(ang) * cw / 2, y - math.sin(ang) * cw / 2
        if ch.strip():
            deg = -math.degrees(ang)
            page.insert_text(
                (ox, oy), ch, fontsize=size, fontname="pt" + re.sub(r"\W", "", rel)[:24],
                fontfile=str((fm.dir / rel).resolve()), color=color,
                morph=(pymupdf.Point(ox, oy), pymupdf.Matrix(deg)), oc=oc,
            )
        s += cw
    return {"scale": round(scale, 3)}
