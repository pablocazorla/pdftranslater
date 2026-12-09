"""Texto convertido en trazos: OCR → textos → maquetado (sin Tesseract: resultados simulados)."""
import json
from pathlib import Path

import pymupdf
import pytest
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont

from pdftr.extract import extract
from pdftr.ocr import OCR_DPI, apply, candidate_pages, from_tsv, prepare
from pdftr.render import render

FONTS = Path(__file__).resolve().parents[2] / "fonts"
DARK = (0.14, 0.12, 0.13)
RED = (0.85, 0.1, 0.15)


class _ShapePen(BasePen):
    """Dibuja un glifo de fontTools como trazo de PyMuPDF (y hacia abajo, en puntos)."""

    def __init__(self, glyphset, shape, x, y, scale):
        super().__init__(glyphset)
        self.s, self.x, self.y, self.k = shape, x, y, scale
        self.cur = None

    def _p(self, pt):
        return pymupdf.Point(self.x + pt[0] * self.k, self.y - pt[1] * self.k)

    def _moveTo(self, pt):
        self.cur = self._p(pt)

    def _lineTo(self, pt):
        p = self._p(pt)
        self.s.draw_line(self.cur, p)
        self.cur = p

    def _curveToOne(self, p1, p2, p3):
        a, b, c = self._p(p1), self._p(p2), self._p(p3)
        self.s.draw_bezier(self.cur, a, b, c)
        self.cur = c

    def _qCurveToOne(self, p1, p2):
        q, e = self._p(p1), self._p(p2)
        c1 = self.cur + (q - self.cur) * (2 / 3)
        c2 = e + (q - e) * (2 / 3)
        self.s.draw_bezier(self.cur, c1, c2, e)
        self.cur = e

    def _closePath(self):
        pass


def outline_text(page, text, x, y, size, color, font):
    """Escribe `text` como trazos (un trazo por letra). Devuelve las cajas de cada palabra."""
    gs = font.getGlyphSet()
    cmap = font.getBestCmap()
    k = size / font["head"].unitsPerEm
    words, cur = [], None
    for ch in text:
        gname = cmap.get(ord(ch))
        adv = font["hmtx"][gname][0] * k if gname else size * 0.3
        if ch == " ":
            cur = None
        else:
            shape = page.new_shape()
            pen = _ShapePen(gs, shape, x, y, k)
            gs[gname].draw(pen)
            shape.finish(fill=color, color=None, closePath=True)
            shape.commit()
            box = pymupdf.Rect(x, y - size * 0.75, x + adv, y + size * 0.2)
            if cur is None:
                cur = {"text": "", "box": box}
                words.append(cur)
            cur["text"] += ch
            cur["box"] = cur["box"] | box
        x += adv
    return words


def ocr_line(words, conf=95):
    px = OCR_DPI / 72
    return {"words": [{"text": w["text"], "conf": conf, "bbox": [round(v * px) for v in w["box"]]} for w in words]}


@pytest.fixture(scope="module")
def outlined(tmp_path_factory):
    """Página con: título rojo, párrafo de 4 líneas en una caja de color e ícono redondo."""
    job = tmp_path_factory.mktemp("ocrjob")
    font = TTFont(FONTS / "Barlow-Regular.ttf")
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.draw_rect(pymupdf.Rect(40, 120, 400, 230), color=None, fill=(1, 0.93, 0.7))  # caja de color
    page.draw_circle((420, 92), 12, color=None, fill=(0.2, 0.5, 0.9))  # ícono
    title = outline_text(page, "Using Flavor Effects", 50, 100, 16, RED, font)
    body = [
        "After using a Flavor Effect you must immediately place the",
        "used Flavor Token on the Right Half of the Roast Board. If",
        "there is no unoccupied space to place the Flavor Token then",
        "that Flavor Effect cannot be used.",
    ]
    lines = [outline_text(page, t, 50, 145 + i * 13, 10, DARK, font) for i, t in enumerate(body)]
    doc.save(job / "input.pdf")
    extract(job / "input.pdf", job)
    results = {"dpi": OCR_DPI, "pages": {"1": [
        {"lines": [ocr_line(title)]},
        {"lines": [ocr_line(ws) for ws in lines]},
    ]}}
    return job, results, body


def test_candidate_and_prepare(outlined):
    job, _, _ = outlined
    ir = json.loads((job / "ir.json").read_text())
    assert ir["stats"]["translatable"] == 0  # no hay texto real
    assert candidate_pages(pymupdf.open(job / "input.pdf"), ir) == [1]
    res = prepare(job)
    assert res["pages"] == [1] and (job / res["files"][0]).exists()


def test_apply_builds_units(outlined):
    job, results, body = outlined
    rep = apply(job, results)
    assert rep["added"] == 2 and rep["pages"] == [1]
    ir = json.loads((job / "ir.json").read_text())
    units = ir["pages"][0]["units"]
    title, para = units
    assert title["plain_text"] == "Using Flavor Effects"
    assert title["style"]["color"] == "#D91A26"  # color exacto de los trazos
    assert para["plain_text"] == " ".join(body)
    assert para["style"]["color"] == "#241F21"
    assert len(para["lines"]) == 4 and para["style"]["align"] == "left"
    assert 8.5 < para["style"]["size"] < 11.5  # tamaño estimado desde la altura de las letras
    assert para["vector_redact"] and title["vector_redact"]
    assert ir["pages"][0]["ocr"] is True


def test_render_removes_only_letters(outlined):
    job, _, _ = outlined
    ir = json.loads((job / "ir.json").read_text())
    title, para = ir["pages"][0]["units"]
    tr = {"units": {
        title["id"]: {"text": "Usar efectos de sabor", "status": "edited"},
        para["id"]: {"text": "Después de usar un efecto de sabor, debes colocar de inmediato la ficha usada en la mitad derecha del tablero.", "status": "edited"},
    }, "overrides": {}}
    (job / "translations.json").write_text(json.dumps(tr), encoding="utf-8")
    rep = render(job)
    assert rep["summary"]["overflow"] == 0
    out = pymupdf.open(job / "out.pdf")[0]
    draws = out.get_drawings()
    # no queda ninguna letra original (trazos pequeños de color texto)
    letters = [d for d in draws if d.get("fill") and max(abs(a - b) for a, b in zip(d["fill"], DARK)) < 0.02 and d["rect"].height < 12]
    assert letters == []
    # la caja de color y el ícono siguen ahí
    assert any(abs(d["rect"].width - 360) < 1 and abs(d["rect"].height - 110) < 1 for d in draws)
    assert any(abs(d["rect"].width - 24) < 1 for d in draws)
    text = out.get_text()
    assert "Usar efectos de sabor" in text and "tablero" in text


def test_from_tsv():
    tsv = "\t".join(["level", "page_num", "block_num", "par_num", "line_num", "word_num", "left", "top", "width", "height", "conf", "text"]) + "\n"
    rows = [(5, 1, 1, 1, 1, 10, 20, 30, 12, 96, "Hello"), (5, 1, 1, 1, 2, 50, 20, 40, 12, 95, "world"), (5, 1, 2, 1, 1, 10, 40, 30, 12, 90, "Next")]
    for r in rows:
        tsv += "\t".join(str(v) for v in (r[0], 1) + r[1:]) + "\n"
    paras = from_tsv(tsv)
    assert [[w["text"] for l in p["lines"] for w in l["words"]] for p in paras] == [["Hello", "world"], ["Next"]]
    assert paras[0]["lines"][0]["words"][1]["bbox"] == [50, 20, 90, 32]


# ------------------------------------------------------------------ páginas imagen (escaneos)
@pytest.fixture(scope="module")
def scanned(tmp_path_factory):
    """Página que es una sola imagen JPEG: título rojo, párrafo oscuro en una caja de color."""
    pytest.importorskip("numpy")
    job = tmp_path_factory.mktemp("rasterjob")
    src = pymupdf.open()
    sp = src.new_page(width=595, height=842)
    sp.draw_rect(pymupdf.Rect(0, 0, 595, 842), color=None, fill=(1, 0.97, 0.85))  # papel
    sp.draw_rect(pymupdf.Rect(40, 120, 400, 230), color=None, fill=(0.75, 0.9, 0.8))  # caja
    sp.draw_circle((470, 180), 30, color=None, fill=(0.2, 0.5, 0.9))  # dibujo
    font = pymupdf.Font(fontfile=str(FONTS / "Barlow-Regular.ttf"))
    sp.insert_font(fontname="bar", fontbuffer=font.buffer)
    sp.insert_text((50, 100), "Using Flavor Effects", fontname="bar", fontsize=16, color=RED)
    body = [
        "After using a Flavor Effect you must immediately place the",
        "used Flavor Token on the Right Half of the Roast Board. If",
        "there is no unoccupied space to place the Flavor Token then",
        "that Flavor Effect cannot be used.",
    ]
    for i, t in enumerate(body):
        sp.insert_text((50, 145 + i * 13), t, fontname="bar", fontsize=10, color=DARK)
    words = sp.get_text("words")
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    page.insert_image(page.rect, stream=sp.get_pixmap(dpi=200).tobytes("jpeg", jpg_quality=92))
    doc.save(job / "input.pdf")
    extract(job / "input.pdf", job)

    def line(y):
        return ocr_line([{"text": w[4], "box": w[:4]} for w in words if abs(w[3] - y) < 4])

    results = {"dpi": OCR_DPI, "pages": {"1": [
        {"lines": [line(102)]},
        {"lines": [line(147 + i * 13) for i in range(4)]},
    ]}}
    return job, results, body


def test_raster_candidate_and_units(scanned):
    job, results, body = scanned
    ir = json.loads((job / "ir.json").read_text())
    assert candidate_pages(pymupdf.open(job / "input.pdf"), ir) == [1]
    rep = apply(job, results)
    assert rep["added"] == 2
    title, para = json.loads((job / "ir.json").read_text())["pages"][0]["units"]
    assert title["plain_text"] == "Using Flavor Effects"
    assert para["plain_text"] == " ".join(body)
    rgb = lambda h: [int(h[i:i + 2], 16) for i in (1, 3, 5)]
    assert max(abs(a - b * 255) for a, b in zip(rgb(title["style"]["color"]), RED)) < 40
    assert max(abs(a - b * 255) for a, b in zip(rgb(para["style"]["color"]), DARK)) < 40
    assert 8.5 < para["style"]["size"] < 11.5 and 13.5 < title["style"]["size"] < 18.5
    assert para["raster_erase"] and not para["raster_erase"][0]["textured"]
    assert "vector_redact" not in para
    # el texto no puede crecer sobre el dibujo azul (a la derecha de la caja)
    assert para["layout"]["max_grow"]["right"] < 100


def test_raster_render_erases_pixels(scanned):
    job, _, _ = scanned
    title, para = json.loads((job / "ir.json").read_text())["pages"][0]["units"]
    tr = {"units": {
        title["id"]: {"text": "Usar efectos de sabor", "status": "edited"},
        para["id"]: {"text": "Tras usar un efecto de sabor, coloca la ficha en la mitad derecha.", "status": "edited"},
    }, "overrides": {}}
    (job / "translations.json").write_text(json.dumps(tr), encoding="utf-8")
    rep = render(job)
    assert rep["summary"]["overflow"] == 0
    out = pymupdf.open(job / "out.pdf")[0]
    assert "mitad" in out.get_text() and "derecha" in out.get_text()
    # la última línea original (ahora vacía) quedó del color de la caja
    pix = out.get_pixmap(dpi=100, clip=pymupdf.Rect(50, 176, 220, 186))
    dark = sum(1 for i in range(0, len(pix.samples), 3) if max(pix.samples[i:i + 3]) < 120)
    assert dark == 0
    # el dibujo sigue ahí
    blue = out.get_pixmap(dpi=50, clip=pymupdf.Rect(460, 170, 480, 190)).pixel(5, 5)
    assert blue[2] > 180 and blue[0] < 100
