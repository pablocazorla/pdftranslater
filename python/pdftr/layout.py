"""Motor de composición: parseo de marcado, partición en líneas, alineación y ajuste.

Se usa un motor propio (en lugar de insert_htmlbox) porque:
- permite medir sin dibujar (rápido, sin páginas temporales),
- devuelve la posición exacta de cada palabra y de cada insignia inline (⟦aN⟧).
"""
import html
import re
from dataclasses import dataclass, field

from .config import CFG

TOKEN_RE = re.compile(r"(<b>|</b>|<i>|</i>|<br\s*/?>|⟦a\d+⟧)")


# --------------------------------------------------------------- parsing
def parse_markup(text):
    """Devuelve una lista de tokens: ('t', texto, bold, italic) | ('br',) | ('atom', 'aN')."""
    bold = italic = 0
    out = []
    for part in TOKEN_RE.split(text or ""):
        if not part:
            continue
        if part == "<b>":
            bold += 1
        elif part == "</b>":
            bold = max(0, bold - 1)
        elif part == "<i>":
            italic += 1
        elif part == "</i>":
            italic = max(0, italic - 1)
        elif part.startswith("<br"):
            out.append(("br",))
        elif part.startswith("⟦"):
            out.append(("atom", part[1:-1]))
        else:
            # etiquetas desconocidas se eliminan
            clean = re.sub(r"</?[a-zA-Z][^>]*>", "", part)
            out.append(("t", html.unescape(clean), bold > 0, italic > 0))
    return out


def strip_markup(text):
    return html.unescape(re.sub(r"<[^>]+>|⟦a\d+⟧", "", text or ""))


@dataclass
class Frag:
    text: str
    bold: bool
    italic: bool


@dataclass
class Item:
    kind: str  # word | space | br | atom
    frags: list = field(default_factory=list)
    atom: str = None
    width: float = 0.0


def tokenize(tokens, uppercase=False):
    items = []
    for tok in tokens:
        if tok[0] == "br":
            items.append(Item("br"))
        elif tok[0] == "atom":
            items.append(Item("atom", atom=tok[1]))
        else:
            _, text, b, i = tok
            if uppercase:
                text = text.upper()
            for piece in re.split(r"(\s+)", text):
                if not piece:
                    continue
                if piece.isspace():
                    if "\n" in piece:
                        items.append(Item("br"))
                    elif not items or items[-1].kind != "space":
                        items.append(Item("space"))
                else:
                    if items and items[-1].kind == "word":
                        items[-1].frags.append(Frag(piece, b, i))
                    else:
                        items.append(Item("word", [Frag(piece, b, i)]))
    # eliminar espacios iniciales/finales y antes/después de saltos
    clean = []
    for it in items:
        if it.kind == "space" and (not clean or clean[-1].kind == "br"):
            continue
        if it.kind == "br" and clean and clean[-1].kind == "space":
            clean.pop()
        clean.append(it)
    while clean and clean[-1].kind == "space":
        clean.pop()
    return clean


# --------------------------------------------------------------- fonts / measuring
class FontSet:
    """Fuentes concretas (Font de PyMuPDF) para un estilo base de unidad."""

    def __init__(self, fm, original_font, base_weight, base_italic, role=None):
        self.fm = fm
        self.orig = original_font
        self.role = role  # familia elegida a mano (rol del mapa de fuentes) o None
        self.base_weight = base_weight
        self.base_italic = base_italic
        self._c = {}

    def get(self, bold, italic):
        key = (bold, italic)
        if key not in self._c:
            weight = self.base_weight if self.base_weight != "regular" else ("bold" if bold else "regular")
            if bold and weight == "regular":
                weight = "bold"
            rel, font, _ = self.fm.resolve(self.orig, weight=weight, italic=italic or self.base_italic, role=self.role)
            self._c[key] = (rel, font)
        return self._c[key]

    def runs(self, frag):
        """Divide un fragmento en sub-runs por disponibilidad de glifos (fallback)."""
        rel, font = self.get(frag.bold, frag.italic)
        fb_rel, fb = self.fm.fallback_file, self.fm.fallback()
        out, cur, cur_f = [], "", None
        for ch in frag.text:
            use = (rel, font) if font.has_glyph(ord(ch)) or ch.isspace() else (fb_rel, fb)
            if cur_f is not None and use[0] != cur_f[0]:
                out.append((cur, cur_f))
                cur = ""
            cur += ch
            cur_f = use
        if cur:
            out.append((cur, cur_f))
        return out


def measure(fs, items, size, tracking, atom_widths):
    _, sp_font = fs.get(False, False)
    space_w = sp_font.text_length(" ", fontsize=size)
    for it in items:
        if it.kind == "word":
            w = 0.0
            for f in it.frags:
                for txt, (rel, font) in fs.runs(f):
                    w += font.text_length(txt, fontsize=size) + tracking * size * len(txt)
            it.width = w
        elif it.kind == "space":
            it.width = space_w
        elif it.kind == "atom":
            it.width = atom_widths.get(it.atom, size)
    return space_w


def break_lines(items, width):
    lines, cur, cur_w = [], [], 0.0
    overflow_word = False
    for it in items:
        if it.kind == "br":
            lines.append((cur, True))
            cur, cur_w = [], 0.0
            continue
        if it.kind == "space":
            if cur:
                cur.append(it)
                cur_w += it.width
            continue
        # palabra o insignia
        if cur and cur_w + it.width > width + 0.01:
            while cur and cur[-1].kind == "space":
                cur_w -= cur[-1].width
                cur.pop()
            lines.append((cur, False))
            cur, cur_w = [], 0.0
        if not cur and it.width > width + 0.01:
            overflow_word = True
        cur.append(it)
        cur_w += it.width
    while cur and cur[-1].kind == "space":
        cur.pop()
    if cur or not lines:
        lines.append((cur, True))
    return lines, overflow_word


@dataclass
class Layout:
    ok: bool
    size: float
    line_height: float
    tracking: float
    x0: float
    width: float
    lines: list  # [{"y":..., "runs":[(x, text, rel, font)], "atoms":[(aid,x,w)], "w":...}]
    bottom: float
    max_line_w: float
    overflow_word: bool
    font_scale: float = 1.0
    line_scale: float = 1.0
    grew: dict = None
    nlines: int = 0


def compose(fs, items, size, line_height, tracking, x0, width, first_baseline, align, atom_widths):
    measure(fs, items, size, tracking, atom_widths)
    raw_lines, overflow_word = break_lines(items, width)
    out = []
    y = first_baseline
    max_w = 0.0
    for li, (line, hard) in enumerate(raw_lines):
        natural = sum(it.width for it in line)
        max_w = max(max_w, natural)
        n_spaces = sum(1 for it in line if it.kind == "space")
        extra_space = 0.0
        if align == "center":
            x = x0 + (width - natural) / 2
        elif align == "right":
            x = x0 + width - natural
        else:
            x = x0
            if align == "justify" and not hard and n_spaces and natural < width:
                extra_space = (width - natural) / n_spaces
                if extra_space > size * 0.6:
                    extra_space = 0.0
        runs, atoms = [], []
        for it in line:
            if it.kind == "space":
                x += it.width + extra_space
            elif it.kind == "atom":
                atoms.append((it.atom, x, it.width))
                x += it.width
            else:
                for f in it.frags:
                    for txt, (rel, font) in fs.runs(f):
                        runs.append((x, txt, rel, font))
                        x += font.text_length(txt, fontsize=size) + tracking * size * len(txt)
        out.append({"y": y, "runs": runs, "atoms": atoms, "w": natural, "x": x0})
        y += line_height
    bottom = out[-1]["y"] if out else first_baseline
    return out, bottom, max_w, overflow_word


# --------------------------------------------------------------- fitting
def apply_width(unit, width):
    """Caja con el ancho elegido a mano (pt). Se ancla según la alineación: a la izquierda
    crece hacia la derecha, a la derecha hacia la izquierda y centrada hacia ambos lados.
    Con ancho fijo la caja ya no crece en horizontal (sí en vertical)."""
    if not width:
        return unit
    w = max(5.0, float(width))
    x0, y0, x1, y1 = unit["bbox"]
    align = unit["style"].get("align", "left")
    if align == "right":
        x0 = x1 - w
    elif align == "center":
        c = (x0 + x1) / 2
        x0, x1 = c - w / 2, c + w / 2
    else:
        x1 = x0 + w
    lay = dict(unit.get("layout") or {})
    grow = dict(lay.get("max_grow") or {"down": 0, "up": 0, "left": 0, "right": 0})
    grow["left"] = grow["right"] = 0
    lay["max_grow"] = grow
    return dict(unit, bbox=[x0, y0, x1, y1], layout=lay)


def apply_height(unit, height):
    """Caja con el alto elegido a mano (pt), anclada arriba. Con alto fijo la caja ya no
    crece en vertical: si el texto no cabe, se reduce la letra."""
    if not height:
        return unit
    h = max(3.0, float(height))
    x0, y0, x1, _ = unit["bbox"]
    lay = dict(unit.get("layout") or {})
    grow = dict(lay.get("max_grow") or {"down": 0, "up": 0, "left": 0, "right": 0})
    grow["up"] = grow["down"] = 0
    lay["max_grow"] = grow
    lay["manual_height"] = True
    return dict(unit, bbox=[x0, y0, x1, y0 + h], layout=lay)


def fit(unit, text, fs, metric_k=1.0, atom_widths=None, cfg=CFG):
    """Aplica la cascada de ajuste. Devuelve (Layout, informe)."""
    st = unit["style"]
    atom_widths = atom_widths or {}
    bbox = unit["bbox"]
    x0, y0, x1, y1 = bbox
    grow = unit.get("layout", {}).get("max_grow", {"down": 0, "up": 0, "left": 0, "right": 0})
    align = st["align"]
    multi = len(unit["lines"]) > 1
    base_size = st["size"] * max(0.9, min(1.1, metric_k))
    base_lh = st["line_height"] if multi else st["size"] * 1.2
    first_baseline = st["first_baseline"]
    items = tokenize(parse_markup(text), st.get("uppercase", False))
    fonts_desc = abs(fs.get(st["bold"], st["italic"])[1].descender or 0.2)
    is_display = st["role"] in ("display", "gothic")

    one_line_only = False

    def attempt(fsc, lsc, trk, allow_grow):
        size = base_size * fsc
        lh = base_lh * lsc * fsc
        if allow_grow:
            if align == "center":
                g = min(grow["left"], grow["right"])
                gx0, gw = x0 - g, (x1 - x0) + 2 * g
            elif align == "right":
                gx0, gw = x0 - grow["left"], (x1 - x0) + grow["left"]
            else:
                gx0, gw = x0, (x1 - x0) + grow["right"]
            limit_bottom = y1 + grow["down"]
        else:
            gx0, gw, limit_bottom = x0, (x1 - x0), y1
        fb = first_baseline
        if not multi and fsc < 1:
            fb = first_baseline - (1 - fsc) * st["size"] * 0.3  # conservar centro visual
        lines, bottom, max_w, ow = compose(fs, items, size, lh, trk, gx0, gw + 1.0, fb, align, atom_widths)
        ok = (not ow) and max_w <= gw + 1.0 and bottom + fonts_desc * size * 0.6 <= limit_bottom + 1.5
        if one_line_only and len(lines) > 1:
            ok = False
        lay = Layout(ok, size, lh, trk, gx0, gw, lines, bottom, max_w, ow, fsc, lsc,
                     {"applied": allow_grow, "width": round(gw - (x1 - x0), 1), "down": round(max(0, bottom - y1 + fonts_desc * size * 0.6), 1)},
                     len(lines))
        return lay

    # Rótulos y títulos de una línea: se prefiere reducir algo la letra antes que partirlos
    one_line_only = False
    # con un alto elegido a mano que da para dos líneas o más, se parte antes que achicar
    tall = unit.get("layout", {}).get("manual_height") and (y1 - y0) >= 2 * st["size"] * 1.15
    if not multi and not tall and len(strip_markup(text)) <= 60:
        one_line_only = True
        for fsc in (1, 0.95, 0.9, cfg.MIN_FONT_SCALE):
            for trk in ((0, cfg.MAX_TRACKING) if not is_display else (0,)):
                lay = attempt(fsc, 1, trk, True)
                if lay.ok:
                    status = "ok" if fsc == 1 and trk == 0 else "tight"
                    return lay, _report(unit, lay, status, False, text, None)
        one_line_only = False

    trk_min = 0 if is_display else cfg.MAX_TRACKING
    seq = [(1, 1, 0, False)]
    if multi:
        seq.append((1, cfg.MIN_LINE_SCALE, 0, False))
    seq.append((1, 1, 0, True))
    if multi:
        seq.append((1, cfg.MIN_LINE_SCALE, 0, True))
    if trk_min:
        seq.append((1, cfg.MIN_LINE_SCALE if multi else 1, trk_min, True))
    for a in seq:
        lay = attempt(*a)
        if lay.ok:
            status = "ok" if a[2] == 0 else "tight"
            return lay, _report(unit, lay, status, False, text, None)
    # reducir fuente hasta MIN_FONT_SCALE
    fsc = 0.975
    lsc = cfg.MIN_LINE_SCALE if multi else 1
    while fsc >= cfg.MIN_FONT_SCALE - 1e-6:
        lay = attempt(fsc, lsc, trk_min, True)
        if lay.ok:
            return lay, _report(unit, lay, "tight", False, text, None)
        fsc -= 0.025
    # estimar capacidad para pedir una versión más corta
    lay_min = attempt(cfg.MIN_FONT_SCALE, lsc, trk_min, True)
    target = _target_chars(unit, text, lay_min)
    fsc = cfg.MIN_FONT_SCALE - 0.025
    while fsc >= cfg.HARD_MIN_FONT_SCALE - 1e-6:
        lay = attempt(fsc, lsc, trk_min, True)
        if lay.ok:
            return lay, _report(unit, lay, "shrunk", True, text, target)
        fsc -= 0.025
    lay = attempt(cfg.HARD_MIN_FONT_SCALE, lsc, trk_min, True)
    return lay, _report(unit, lay, "overflow", True, text, target)


def _target_chars(unit, text, lay):
    n = len(strip_markup(text))
    x0, y0, x1, y1 = unit["bbox"]
    grow = unit.get("layout", {}).get("max_grow", {})
    avail_h = (y1 + grow.get("down", 0)) - unit["style"]["first_baseline"] + lay.line_height
    lines_allowed = max(1, int(avail_h / max(lay.line_height, 1)))
    if lay.nlines > lines_allowed:
        ratio = lines_allowed / lay.nlines
    else:
        ratio = lay.width / max(lay.max_line_w, 1)
    return max(1, int(n * min(ratio, 1) * 0.92))


def _report(unit, lay, status, needs_shorten, text, target):
    out_bbox = None
    if lay.lines:
        out_bbox = [round(lay.x0, 1), round(lay.lines[0]["y"] - lay.size, 1), round(lay.x0 + lay.width, 1), round(lay.bottom + lay.size * 0.3, 1)]
    return {
        "id": unit["id"],
        "status": status,
        "font_scale": round(lay.font_scale, 3),
        "line_scale": round(lay.line_scale, 3),
        "tracking": lay.tracking,
        "size": round(lay.size, 2),
        "lines": lay.nlines,
        "grew": lay.grew,
        "needs_shorten": needs_shorten,
        "target_chars": target,
        "chars": len(strip_markup(text)),
        "out_bbox": out_bbox,
    }
