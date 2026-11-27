import hashlib
import json

import pymupdf

from pdftr.qa import run_qa
import re

from pdftr.render import render


def test_extract_ir(job):
    ir = json.loads((job / "ir.json").read_text())
    assert ir["source"]["pages"] == 12
    assert ir["text_ocg"]
    units = [u for p in ir["pages"] for u in p["units"]]
    assert sum(u["translate"] for u in units) > 200
    # el texto de portada en curva se agrupa en una sola unidad
    p1 = [u for u in ir["pages"][0]["units"] if u["translate"]]
    assert len(p1) == 1 and p1[0]["kind"] == "path" and p1[0]["plain_text"] == "Rulebook"
    # insignias de la página 4 detectadas con su fuente original
    badges = [a for a in ir["pages"][3]["atoms"] if a["type"] == "badge"]
    assert len(badges) == 7 and all(a["font_codes"] for a in badges)
    # íconos de la página 2 (espadas, persona, reloj)
    glyphs = [a for a in ir["pages"][1]["atoms"] if a["type"] == "glyph"]
    assert len(glyphs) == 3
    # texto minúsculo decorativo no se toca
    assert any(u["reason_keep"] == "tiny" for u in ir["pages"][3]["units"])


def test_render_identity_preserves_art(job):
    rep = render(job)
    assert rep["summary"]["overflow"] == 0
    src = pymupdf.open(job / "input.pdf")
    out = pymupdf.open(job / "out.pdf")
    assert out.page_count == src.page_count
    for i, (a, b) in enumerate(zip(src, out)):
        # las imágenes originales siguen presentes y sin recomprimir (mismo contenido)
        da = {hashlib.md5(src.xref_stream_raw(x[0])).hexdigest() for x in a.get_images(full=True)}
        db = {hashlib.md5(out.xref_stream_raw(x[0])).hexdigest() for x in b.get_images(full=True)}
        assert da <= db, f"página {i + 1}"
    assert (job / "out.pdf").stat().st_size < 1.1 * (job / "input.pdf").stat().st_size
    qa = run_qa(job, ocr=False)
    assert qa["summary"]["art_diff_ratio"] < 0.005


ACCENT = str.maketrans({"a": "á", "e": "é", "i": "í", "o": "ó", "u": "ú", "n": "ñ", "A": "Á", "E": "É"})


def pseudo_translate(text, factor):
    """Pseudo-traducción de prueba: alarga el texto y añade acentos, conservando el marcado."""
    def word(m):
        w = m.group(0)
        extra = max(0, round(len(w) * (factor - 1)))
        return (w + (w * 3)[:extra].lower()).translate(ACCENT)
    parts = re.split(r"(<[^>]+>|⟦a\d+⟧|&\w+;)", text)
    return "".join(p if p[:1] in "<⟦&" and p else re.sub(r"[A-Za-z]+", word, p) for p in parts)


def test_render_expanded_text_fits(job):
    """Prueba de estrés: con todos los textos un 30 % más largos, casi todo debe caber."""
    ir = json.loads((job / "ir.json").read_text())
    tr = {"units": {u["id"]: {"text": pseudo_translate(u["source_text"], 1.3), "status": "imported"}
                    for p in ir["pages"] for u in p["units"] if u["translate"]}, "overrides": {}}
    (job / "translations.json").write_text(json.dumps(tr), encoding="utf-8")
    rep = render(job)
    (job / "translations.json").unlink()
    s = rep["summary"]
    assert (s["ok"] + s["tight"]) / s["units"] >= 0.95
    out = pymupdf.open(job / "out.pdf")
    assert "ñ" in out[5].get_text() or "á" in out[5].get_text()


def test_pseudo_translate_keeps_markup():
    t = pseudo_translate("<b>Note:</b> place ⟦a1⟧ here", 1.3)
    assert "<b>" in t and "⟦a1⟧" in t


def test_render_moves_unit_with_offset(job):
    """Un desplazamiento manual mueve el texto (y sus insignias) exactamente lo indicado."""
    import json as _json

    def place(ov):
        tr = {"units": {"p4-u02": {"text": "<b>2.</b> Coloca las fichas ⟦a2⟧ aquí.", "status": "edited"}}, "overrides": {"p4-u02": ov} if ov else {}}
        (job / "translations.json").write_text(_json.dumps(tr), encoding="utf-8")
        rep = render(job)
        out = pymupdf.open(job / "out.pdf")
        hit = out[3].search_for("Coloca las fichas")
        assert hit, "el texto traducido no aparece"
        return rep["units"]["p4-u02"], hit[0]

    r0, a = place(None)
    r1, b = place({"dx": 40, "dy": 25})
    assert r1["offset"] == [40, 25]
    assert abs((b.x0 - a.x0) - 40) < 0.5 and abs((b.y0 - a.y0) - 25) < 0.5
    assert abs(r1["out_bbox"][0] - r0["out_bbox"][0] - 40) < 0.2
    (job / "translations.json").unlink()
