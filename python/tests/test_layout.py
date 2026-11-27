from pdftr.fonts import FontMap
from pdftr.layout import FontSet, compose, fit, parse_markup, strip_markup, tokenize


def test_parse_markup_tags_and_atoms():
    toks = parse_markup("Hola <b>mundo</b> ⟦a1⟧ y<br>adiós &lt;x&gt;")
    kinds = [t[0] for t in toks]
    assert "atom" in kinds and "br" in kinds
    assert ("t", "mundo", True, False) in toks
    assert strip_markup("<b>a</b>⟦a2⟧ b") == "a b"


def test_tokenize_merges_fragments_and_trims():
    items = tokenize(parse_markup("  <b>Nota:</b>texto  final  "))
    assert items[0].kind == "word" and len(items[0].frags) == 2
    assert items[-1].kind == "word"


def _unit(text_lines=3, width=200, size=10, align="left"):
    return {
        "id": "t-u1", "bbox": [50, 100, 50 + width, 100 + 12 * text_lines], "lines": [{}] * text_lines,
        "style": {"font": "DIN2014-Regular", "role": "body", "weight": "regular", "bold": False, "italic": False,
                  "size": size, "line_height": 12, "first_baseline": 109, "align": align, "color": "#000000"},
        "layout": {"max_grow": {"down": 10, "up": 0, "left": 0, "right": 0}},
    }


def test_fit_ok_and_shrink():
    fm = FontMap()
    fs = FontSet(fm, "DIN2014-Regular", "regular", False)
    u = _unit()
    lay, rep = fit(u, "Texto corto que cabe.", fs)
    assert lay.ok and rep["status"] == "ok"
    long = "palabra " * 120
    lay, rep = fit(u, long, fs)
    assert rep["status"] in ("shrunk", "overflow") and rep["needs_shorten"]
    assert rep["target_chars"] < len(long)


def test_compose_reports_atom_positions():
    fm = FontMap()
    fs = FontSet(fm, "DIN2014-Regular", "regular", False)
    items = tokenize(parse_markup("Coloca el tablero ⟦a1⟧. Fin"))
    lines, bottom, w, ow = compose(fs, items, 10, 12, 0, 0, 500, 10, "left", {"a1": 12})
    atoms = [a for l in lines for a in l["atoms"]]
    assert atoms and atoms[0][0] == "a1" and atoms[0][1] > 50


def test_fonts_cover_spanish():
    rep = FontMap().check_coverage()
    assert all(v["ok"] for v in rep.values()), rep


def test_english_ratio_spanish_accents():
    from pdftr.qa import english_ratio
    assert english_ratio("8 - El Espía") == 0
    assert english_ratio("Place all of the tokens on the board") > 0.25
