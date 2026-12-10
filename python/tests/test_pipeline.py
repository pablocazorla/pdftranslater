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


def test_render_color_font_and_delete(job):
    """Color y familia elegidos a mano se aplican; un texto eliminado desaparece con sus íconos."""
    import json as _json

    from pdftr.qa import run_qa

    tr = {
        "units": {
            "p4-u02": {"text": "<b>2.</b> Coloca las fichas ⟦a2⟧ aquí.", "status": "edited"},
            "p4-u03": {"text": "Texto que se elimina", "status": "edited", "deleted": True},
        },
        "overrides": {"p4-u02": {"color": "#FF0000", "role": "serif"}},
    }
    (job / "translations.json").write_text(_json.dumps(tr), encoding="utf-8")
    rep = render(job)
    out = pymupdf.open(job / "out.pdf")
    spans = [s for b in out[3].get_text("dict")["blocks"] for l in b.get("lines", []) for s in l["spans"] if "Coloca las fichas" in s["text"]]
    assert spans, "el texto traducido no aparece"
    assert spans[0]["color"] == 0xFF0000
    assert "Garamond" in spans[0]["font"]
    # el texto eliminado no se escribe, el original desaparece y no cuenta como desborde
    assert "p4-u03" not in rep["units"] and rep["summary"]["deleted"] == 1
    page_text = out[3].get_text()
    assert "Texto que se elimina" not in page_text and "Each player chooses one colour" not in page_text
    q = run_qa(job, ocr=False)
    assert q["summary"]["art_diff_ratio"] < 0.001  # el hueco del texto eliminado no cuenta como arte cambiado
    (job / "translations.json").unlink()


def test_fontmap_role_override():
    from pdftr.fonts import FontMap

    fm = FontMap()
    assert fm.file_for("DIN2014-Bold", weight="bold")[0] == "Barlow-Bold.ttf"
    assert fm.file_for("DIN2014-Bold", weight="bold", role="serif")[0] == "EBGaramond-Bold.ttf"
    assert fm.file_for("DIN2014-Regular", role="display")[0] == "PirataOne-Regular.ttf"
    assert fm.file_for("DIN2014-Regular", role="no-existe")[0] == "Barlow-Regular.ttf"


def test_render_box_width_override(job):
    """Un ancho elegido a mano cambia dónde se parte el texto, anclado según la alineación."""
    import json as _json

    from pdftr.layout import apply_width

    long = "Texto de prueba bastante largo para comprobar que el ancho de la caja cambia el corte de las líneas del párrafo."

    def place(ov):
        tr = {"units": {"p4-u08": {"text": long, "status": "edited"}}, "overrides": {"p4-u08": ov} if ov else {}}
        (job / "translations.json").write_text(_json.dumps(tr), encoding="utf-8")
        return render(job)["units"]["p4-u08"]

    ir = _json.loads((job / "ir.json").read_text())
    u = next(x for p in ir["pages"] for x in p["units"] if x["id"] == "p4-u08")
    narrow = place({"width": 120})
    wide = place({"width": 400})
    assert narrow["lines"] > wide["lines"]
    assert narrow["out_bbox"][2] - narrow["out_bbox"][0] <= 121
    assert abs(narrow["out_bbox"][0] - u["bbox"][0]) < 1  # alineado a la izquierda: conserva x0
    # anclajes según la alineación
    base = {"bbox": [100, 0, 200, 10], "style": {"align": "right"}, "layout": {"max_grow": {"left": 5, "right": 5, "up": 1, "down": 2}}}
    assert apply_width(base, 50)["bbox"][:3:2] == [150, 200]
    assert apply_width(dict(base, style={"align": "center"}), 50)["bbox"][:3:2] == [125, 175]
    assert apply_width(base, 50)["layout"]["max_grow"] == {"left": 0, "right": 0, "up": 1, "down": 2}
    (job / "translations.json").unlink()


def test_render_background_shapes(job):
    """Rectángulos de fondo: tapan el dibujo, quedan detrás de los textos (también de los que
    se dejan como están, que se recomponen encima) y no cuentan como arte cambiado."""
    ir = json.loads((job / "ir.json").read_text())
    page = next(p for p in ir["pages"] if any(not u["translate"] and u["kind"] != "path" for u in p["units"]))
    kept = next(u for u in page["units"] if not u["translate"] and u["kind"] != "path")
    x0, y0, x1, y1 = kept["bbox"]
    rect = [x0 - 15, y0 - 10, x1 + 15, y1 + 10]
    tr = {"units": {}, "overrides": {}, "shapes": [
        {"id": "s1", "page": page["index"], "rect": rect, "color": "#00FF00"},
        {"id": "s2", "page": page["index"], "rect": [1, 1, 1.1, 1.1], "color": "#000000"},  # demasiado pequeño
        {"id": "s3", "page": page["index"], "rect": [10, 10, 20, 20], "color": "verde"},  # color no válido
    ]}
    (job / "translations.json").write_text(json.dumps(tr), encoding="utf-8")
    render(job)
    out = pymupdf.open(job / "out.pdf")[page["index"] - 1]
    # una esquina del rectángulo (sin texto) es del color elegido
    px = out.get_pixmap(dpi=72, clip=pymupdf.Rect(rect[0] + 1, rect[1] + 1, rect[0] + 4, rect[1] + 4)).pixel(1, 1)
    assert px[1] > px[0] + 60 and px[1] > px[2] + 60  # verde (con la gestión de color del PDF)
    # el texto que se deja igual sigue visible encima del rectángulo
    words = " ".join(w[4] for w in out.get_text("words", clip=pymupdf.Rect(rect)))
    first = re.sub(r"<[^>]+>|⟦a\d+⟧", "", kept["source_text"]).split()[0]
    assert first in words
    blocks = out.get_text("dict", clip=pymupdf.Rect(rect))["blocks"]
    assert any(s["text"].strip() for b in blocks for l in b.get("lines", []) for s in l["spans"])
    q = run_qa(job, ocr=False)
    assert q["summary"]["art_diff_ratio"] < 0.001  # el rectángulo es un cambio buscado
    (job / "translations.json").unlink()


def test_render_shape_shows_original(job):
    """Un rectángulo con relleno «original» deja ver la página original, aunque haya debajo
    un rectángulo de color, y los textos siguen encima."""
    ir = json.loads((job / "ir.json").read_text())
    page = ir["pages"][3]
    w, h = page["width"], page["height"]
    rect = [w * 0.05, h * 0.05, w * 0.95, h * 0.95]
    tr = {"units": {}, "overrides": {}, "shapes": [
        {"id": "s1", "page": page["index"], "rect": rect, "color": "#00FF00"},
        {"id": "s2", "page": page["index"], "rect": rect, "fill": "original", "color": "#FFFFFF"},
    ]}
    (job / "translations.json").write_text(json.dumps(tr), encoding="utf-8")
    render(job)
    out = pymupdf.open(job / "out.pdf")[page["index"] - 1]
    orig = pymupdf.open(job / "input.pdf")[page["index"] - 1]
    a = out.get_pixmap(dpi=36, clip=pymupdf.Rect(rect)).samples
    b = orig.get_pixmap(dpi=36, clip=pymupdf.Rect(rect)).samples
    green = sum(1 for i in range(0, len(a), 3) if a[i + 1] > a[i] + 80 and a[i + 1] > a[i + 2] + 80)
    assert green < len(a) // 3 * 0.01  # el verde quedó tapado por el original
    assert sum(abs(x - y) for x, y in zip(a, b)) / len(a) < 25  # se parece a la página original
    (job / "translations.json").unlink()


def test_render_box_height_override(job):
    """Un alto elegido a mano: más bajo obliga a reducir la letra; más alto deja partir un
    rótulo corto en varias líneas sin achicarlo. La caja queda anclada arriba."""
    import json as _json

    from pdftr.layout import apply_height

    long = "Texto de prueba bastante largo para comprobar que el alto de la caja limita el texto del párrafo y obliga a reducir la letra."

    def place(uid, text, ov):
        tr = {"units": {uid: {"text": text, "status": "edited"}}, "overrides": {uid: ov} if ov else {}}
        (job / "translations.json").write_text(_json.dumps(tr), encoding="utf-8")
        return render(job)["units"][uid]

    free = place("p4-u08", long, {"width": 200})
    low = place("p4-u08", long, {"width": 200, "height": 20})
    assert low["font_scale"] < free["font_scale"] or low["status"] in ("shrunk", "overflow")
    ir = _json.loads((job / "ir.json").read_text())
    u = next(x for x in ir["pages"][3]["units"] if x["id"] == "p4-u08")
    assert low["out_bbox"][1] >= u["bbox"][1] - 3  # anclada arriba
    base = {"bbox": [100, 50, 200, 60], "style": {"align": "left"}, "layout": {"max_grow": {"left": 5, "right": 5, "up": 1, "down": 2}}}
    hb = apply_height(base, 40)
    assert hb["bbox"] == [100, 50, 200, 90]
    assert hb["layout"]["max_grow"] == {"left": 5, "right": 5, "up": 0, "down": 0}
    (job / "translations.json").unlink()


def test_render_clone_units(job):
    """Copias de textos («Duplicar»): no borran el original, se escriben con su propio texto
    y ajustes (también en otra página) y llevan consigo los íconos en línea."""
    import json as _json

    ir = _json.loads((job / "ir.json").read_text())
    src = next(u for u in ir["pages"][1]["units"] if u["id"] == "p2-u02")  # «⟦a1⟧ 2-5 players»
    tr = {
        "units": {
            "p2-c1": {"text": "⟦a1⟧ 2-5 jugadores (copia)", "status": "edited"},
            "p3-c2": {"text": "Copia en otra página", "status": "edited"},
        },
        "overrides": {"p2-c1": {"dy": 40}, "p3-c2": {"dx": 10}},
        "clones": [
            {"id": "p2-c1", "of": "p2-u02", "page": 2},
            {"id": "p3-c2", "of": "p2-u02", "page": 3},
            {"id": "p9-c9", "of": "no-existe", "page": 2},  # se ignora
        ],
    }
    (job / "translations.json").write_text(_json.dumps(tr), encoding="utf-8")
    rep = render(job)["units"]
    assert rep["p2-c1"]["status"] in ("ok", "tight", "shrunk")
    assert rep["p2-c1"]["out_bbox"][1] > src["bbox"][1] + 30  # desplazada hacia abajo
    assert "p3-c2" in rep and "p9-c9" not in rep
    out = pymupdf.open(job / "out.pdf")
    assert "players" in out[1].get_text()  # el original sigue (no se tradujo)
    flat = lambda pg: " ".join(pg.get_text().split())
    assert "jugadores" in flat(out[1]) and "(copia)" in flat(out[1])
    assert "Copia en otra" in flat(out[2])
    q = run_qa(job, ocr=False)
    assert q["summary"]["art_diff_ratio"] < 0.002
    (job / "translations.json").unlink()
