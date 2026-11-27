"""El análisis y la verificación no deben depender de detalles de la versión de PyMuPDF."""
import json

import pymupdf

from pdftr.extract import breaks_paragraph, merge_line_groups
from pdftr.qa import art_diff


def _line(x0, y0, x1, size=10.0, font="DIN", bold=False, color=0):
    return {"bbox": pymupdf.Rect(x0, y0, x1, y0 + size * 1.2), "origin": (x0, y0 + size),
            "size": size, "font": font, "bold": bold, "color": color, "dir": (1.0, 0.0)}


def test_hanging_indent_split_into_blocks_is_merged():
    # Viñeta y su continuación con sangría francesa, en bloques distintos de MuPDF.
    bullet = _line(43.7, 595.3, 347.9)
    cont = _line(52.2, 609.5, 359.6)
    assert not breaks_paragraph(bullet, cont)
    assert merge_line_groups([[bullet], [cont]]) == [[bullet, cont]]


def test_separate_paragraphs_stay_separate():
    a = _line(43.7, 595.3, 347.9)
    far = _line(43.7, 627.8, 351.2)              # hueco mayor que el cuerpo: párrafo nuevo
    other_col = _line(400, 609.5, 560)           # otra columna
    bold = _line(43.7, 609.5, 347.9, bold=True)  # cambio de estilo
    assert len(merge_line_groups([[a], [far]])) == 2
    assert len(merge_line_groups([[a], [other_col]])) == 2
    assert len(merge_line_groups([[a], [bold]])) == 2


def test_barony_bullet_paragraph_is_one_unit(job):
    ir = json.loads((job / "ir.json").read_text())
    texts = [u["source_text"] for u in ir["pages"][4]["units"]]
    assert any("can co-exist as long" in t and "doesn’t have more than one knight" in t for t in texts)
    # La lista de preparación de la página 9 ya no se parte a mitad de frase.
    p9 = [u["source_text"] for u in ir["pages"][8]["units"]]
    assert any("corresponding to their colour." in t and "general supply." in t for t in p9)


def _gray(w, h, fill):
    pix = pymupdf.Pixmap(pymupdf.csGRAY, pymupdf.IRect(0, 0, w, h), False)
    pix.clear_with(fill)
    return pix


def test_art_diff_without_numpy():
    a, b = _gray(40, 30, 200), _gray(40, 30, 200)
    assert art_diff(a, b, []) == (0, 1200, None)
    # Cambio fuera del texto: se cuenta con su recuadro.
    b = _gray(40, 30, 200)
    for x in range(5, 10):
        for y in range(3, 6):
            b.set_pixel(x, y, (0,))
    nd, outside, bbox = art_diff(a, b, [])
    assert (nd, outside, bbox) == (15, 1200, [5, 3, 9, 5])
    # El mismo cambio dentro de una zona de texto se ignora.
    nd, outside, bbox = art_diff(a, b, [pymupdf.IRect(0, 0, 20, 10)])
    assert (nd, outside, bbox) == (0, 1000, None)
    # Diferencias pequeñas (antialiasing) por debajo del umbral no cuentan.
    c = _gray(40, 30, 210)
    assert art_diff(a, c, [])[0] == 0
