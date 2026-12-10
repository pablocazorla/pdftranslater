"""Etapa 3: recomposición del PDF con el texto traducido."""
import copy
import json
import re
import time
from pathlib import Path

import pymupdf

from .atoms import OriginalFonts, badge_line_baseline, badge_width, draw_badge, draw_glyph, draw_path_text, hex_to_rgb, remove_badges
from .extract import open_pdf
from .fonts import FontMap
from .layout import FontSet, apply_height, apply_width, fit, strip_markup
from .raster import erase as erase_raster
from .progress import progress, warning
from .rawtext import RawGlyphWriter

def load_json(path, default=None):
    p = Path(path)
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    return default


def non_overlapping_groups(rects):
    """Reparte rectángulos en grupos sin solapes dentro de cada grupo (coloreado voraz)."""
    groups = []
    for r in sorted(rects, key=lambda r: (r.y0, r.x0)):
        for g in groups:
            # los grupos están ordenados por y: basta mirar los últimos rectángulos
            if not any(r.intersects(o) for o in g[-60:]):
                g.append(r)
                break
        else:
            groups.append([r])
    return groups


def page_shapes(tr_doc):
    """Rectángulos de fondo elegidos a mano, por página: {página: [{rect, color, fill}]}.
    ``fill`` es "color" (se pinta con ``color``) u "original" (se ve la página original)."""
    out = {}
    for sh in (tr_doc or {}).get("shapes") or []:
        try:
            r = pymupdf.Rect([float(v) for v in sh["rect"]])
            color = (sh.get("color") or "#FFFFFF").upper()
            if not re.fullmatch(r"#[0-9A-F]{6}", color):
                continue
            pno = int(sh["page"])
        except Exception:
            continue
        r.normalize()
        if r.width >= 0.5 and r.height >= 0.5:
            fill = "original" if sh.get("fill") == "original" else "color"
            out.setdefault(pno, []).append({"rect": r, "color": color, "fill": fill})
    return out


def clone_units(ir, tr_doc):
    """Copias de textos hechas a mano («Duplicar»), por página: {página: [unidad]}.

    Una copia es la unidad original con otro id: no borra nada del PDF (el original sigue
    en su sitio) y se escribe con su propio texto y ajustes. Lleva consigo los elementos
    en línea (íconos) del original, que se dibujan como copias."""
    by_id = {u["id"]: (p, u) for p in ir["pages"] for u in p["units"]}
    out = {}
    for c in (tr_doc or {}).get("clones") or []:
        src = by_id.get(c.get("of"))
        try:
            pno = int(c.get("page"))
        except (TypeError, ValueError):
            continue
        if not src or not c.get("id") or not 1 <= pno <= len(ir["pages"]) or src[1].get("kind") == "path":
            continue
        sp, su = src
        u = copy.deepcopy(su)
        atoms = {a["id"]: a for a in sp.get("atoms", [])}
        u.update(id=c["id"], clone_of=su["id"], translate=True, reason_keep=None, redact_rects=[], atoms=[],
                 clone_atoms={aid.split("-", 1)[1]: copy.deepcopy(atoms[aid]) for aid in su.get("atoms", []) if aid in atoms})
        u.pop("vector_redact", None)
        u.pop("raster_erase", None)
        out.setdefault(pno, []).append(u)
    return out


def unit_text(unit, translations):
    """Texto a componer: la traducción si existe; si no, el original (aún sin traducir)."""
    t = (translations or {}).get(unit["id"])
    if t is not None and (t.get("status") == "keep" or t.get("deleted")):
        return None
    if t is not None and t.get("text"):
        return t["text"]
    return unit["source_text"]


def effective_translate(unit, translations):
    t = (translations or {}).get(unit["id"])
    if t is not None:
        if t.get("deleted"):  # eliminado a mano: se borra el original y no se escribe nada
            return True
        if t.get("status") == "keep":
            return False
        if t.get("force_translate"):
            return True
    return unit["translate"]


def render(job_dir, fm=None, out_name="out.pdf"):
    t0 = time.time()
    job = Path(job_dir)
    ir = load_json(job / "ir.json")
    if ir is None:
        raise FileNotFoundError("Falta ir.json: ejecuta primero 'extract'.")
    tr_doc = load_json(job / "translations.json", {}) or {}
    translations = tr_doc.get("units", {})
    overrides = tr_doc.get("overrides", {})
    shapes = page_shapes(tr_doc)
    clones = clone_units(ir, tr_doc)
    fm = fm or FontMap()
    doc = open_pdf(job / "input.pdf")
    src = None  # copia intacta del original (para los rectángulos que lo recuperan)
    oc = ir.get("text_ocg") or 0
    ofonts = OriginalFonts(doc)
    metrics = ir.get("font_metrics", {})
    report = {"units": {}, "pages": {}, "summary": {}}
    for pinfo in ir["pages"]:
        pno = pinfo["index"]
        page = doc[pno - 1]
        progress("render", pno, len(ir["pages"]), f"Maquetando página {pno}")
        if page.rotation:
            page.remove_rotation()
        units = [u for u in pinfo["units"] if effective_translate(u, translations)]
        # copias hechas a mano: no borran nada, solo se escriben
        units += [u for u in clones.get(pno, []) if not (translations.get(u["id"]) or {}).get("deleted")]
        # rectángulos de fondo: van detrás de todos los textos. Los de color tapan lo que hay
        # debajo; los de «original» muestran ahí la página original (recuperan el dibujo que
        # el OCR tomó por texto). Los textos que se dejan como están y quedarían tapados por
        # un rectángulo de color se recomponen encima con su texto original.
        rects = [(pymupdf.Rect(sh["rect"]), sh["color"], sh["fill"]) for sh in shapes.get(pno, [])]
        covered = set()
        chosen = {id(u) for u in units}
        if rects:
            for u in pinfo["units"]:
                if id(u) in chosen or u["kind"] == "path" or (translations.get(u["id"]) or {}).get("deleted"):
                    continue
                if any(pymupdf.Rect(u["bbox"]).intersects(r) for r, _, fill in rects if fill == "color"):
                    covered.add(u["id"])
                    units.append(u)
        atoms = {a["id"]: a for a in pinfo.get("atoms", [])}
        # 0) páginas imagen (escaneos): se borra el texto sobre los píxeles de la imagen
        rzones = [z for u in units for z in u.get("raster_erase", [])]
        if rzones:
            erase_raster(doc, page, rzones)
        # 1) redacción del texto original (solo texto; imágenes y vectores intactos)
        for u in units:
            for r in u["redact_rects"]:
                page.add_redact_annot(pymupdf.Rect(r), fill=False)
        if units:
            page.apply_redactions(
                images=pymupdf.PDF_REDACT_IMAGE_NONE,
                graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                text=pymupdf.PDF_REDACT_TEXT_REMOVE,
            )
        # 1b) letras convertidas en trazos (textos del OCR): se borran solo los trazos que
        #     quedan completamente dentro de sus zonas; cajas, íconos y dibujos se conservan
        #     MuPDF decide cada trazo con la primera zona que lo toca: si dos zonas se
        #     solapan (líneas de un párrafo), una letra podría salvarse. Por eso se aplica en
        #     pasadas, cada una con zonas que no se tocan entre sí.
        vzones = [pymupdf.Rect(z) for u in units for z in u.get("vector_redact", [])]
        for group in non_overlapping_groups(vzones):
            for z in group:
                page.add_redact_annot(z, fill=False)
            page.apply_redactions(
                images=pymupdf.PDF_REDACT_IMAGE_NONE,
                graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
                text=pymupdf.PDF_REDACT_TEXT_NONE,
            )
        # 1c) rectángulos de fondo, sobre el dibujo y debajo de los textos
        for r, color, fill in rects:
            if fill == "original":
                if src is None:
                    src = open_pdf(job / "input.pdf")
                if src[pno - 1].rotation:
                    src[pno - 1].remove_rotation()
                clip = r & src[pno - 1].rect
                if not clip.is_empty:
                    page.show_pdf_page(clip, src, pno - 1, clip=clip, overlay=True, keep_proportion=False)
            else:
                page.draw_rect(r, color=None, fill=hex_to_rgb(color), width=0, overlay=True, oc=0)
        # 2) insignias de unidades traducidas: retirar originales
        moving = [atoms[a] for u in units for a in u.get("atoms", []) if a in atoms and u["kind"] != "path"]
        placed = set()
        raw = RawGlyphWriter(doc, page)
        try:
            remove_badges(page, [a for a in moving if a["type"] == "badge"])
        except Exception as e:  # no bloquear la página
            warning(f"No se pudieron retirar insignias en p.{pno}: {e}")
            moving = []
        # 3) composición
        writers = {}
        for u in units:
            text = u["source_text"] if u["id"] in covered else unit_text(u, translations)
            if text is None:
                continue
            ov = overrides.get(u["id"], {})
            # desplazamiento manual de la caja (pt), elegido arrastrándola en la interfaz
            dx = float(ov.get("dx") or 0)
            dy = float(ov.get("dy") or 0)
            if u["kind"] == "path":
                info = draw_path_text(page, u, text, fm, oc, offset=(dx, dy), color=ov.get("color"), role=ov.get("role"))
                b = u["bbox"]
                report["units"][u["id"]] = {"id": u["id"], "status": "ok" if info else "skipped", "font_scale": (info or {}).get("scale", 1), "needs_shorten": False,
                                            "out_bbox": [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy], "offset": [dx, dy], "chars": len(strip_markup(text))}
                continue
            st = dict(u["style"])
            if ov.get("size"):
                st["size"] = float(ov["size"])
            if ov.get("align"):
                st["align"] = ov["align"]
            uu = apply_height(apply_width(dict(u, style=st), ov.get("width")), ov.get("height"))
            font_name = ov.get("font") or st["font"]
            fs = FontSet(fm, font_name, st.get("weight", "bold" if st["bold"] else "regular"), st["italic"], role=ov.get("role"))
            aw = {}
            for aid in u.get("atoms", []):
                a = atoms.get(aid)
                if a:
                    aw[aid.split("-")[-1]] = badge_width(a)
            for marker, a in (u.get("clone_atoms") or {}).items():
                aw[marker.split("-")[-1]] = badge_width(a)
            # corrección de métrica a media fuerza (evita deformar la altura de la letra)
            k = 1.0 if ov.get("size") else 1 + (metrics.get(st["font"], 1.0) - 1) * 0.5
            lay, rep = fit(uu, text, fs, k, aw)
            if dx or dy:
                for ln in lay.lines:
                    ln["y"] += dy
                    ln["x"] += dx
                    ln["runs"] = [(x + dx, t, rel, f) for x, t, rel, f in ln["runs"]]
                    ln["atoms"] = [(m, x + dx, w) for m, x, w in ln["atoms"]]
                if rep.get("out_bbox"):
                    b = rep["out_bbox"]
                    rep["out_bbox"] = [round(b[0] + dx, 1), round(b[1] + dy, 1), round(b[2] + dx, 1), round(b[3] + dy, 1)]
            rep["offset"] = [dx, dy]
            report["units"][u["id"]] = rep
            color = ov.get("color") or st["color"]
            tw = writers.get(color)
            if tw is None:
                tw = writers[color] = pymupdf.TextWriter(page.rect)
            for ln in lay.lines:
                for x, txt, rel, font in ln["runs"]:
                    if txt.strip():
                        if lay.tracking:
                            cx = x
                            for ch in txt:
                                tw.append((cx, ln["y"]), ch, font=font, fontsize=lay.size)
                                cx += font.text_length(ch, fontsize=lay.size) + lay.tracking * lay.size
                        else:
                            tw.append((x, ln["y"]), txt, font=font, fontsize=lay.size)
                for marker, ax, _ in ln["atoms"]:
                    aid = f"p{pno}-{marker}"
                    if u.get("clone_atoms"):  # copia: los íconos del original se dibujan otra vez
                        a = u["clone_atoms"].get(marker)
                        if a:
                            try:
                                if a["type"] == "badge":
                                    draw_badge(page, a, ax, ln["y"], badge_line_baseline(u, a), fm, oc, ofonts, raw)
                                else:
                                    draw_glyph(page, a, ax, ln["y"], badge_line_baseline(u, a), fm, ofonts, oc, raw)
                            except Exception as e:
                                warning(f"Elemento inline {marker} de la copia {u['id']} no dibujado: {e}")
                        continue
                    a = atoms.get(aid)
                    if a and aid not in placed and any(m["id"] == aid for m in moving):
                        try:
                            if a["type"] == "badge":
                                draw_badge(page, a, ax, ln["y"], badge_line_baseline(u, a), fm, oc, ofonts, raw)
                            else:
                                draw_glyph(page, a, ax, ln["y"], badge_line_baseline(u, a), fm, ofonts, oc, raw)
                            placed.add(aid)
                        except Exception as e:
                            warning(f"Elemento inline {aid} no reubicado: {e}")
                            rep.setdefault("warnings", []).append("atom_unmoved")
        # elementos inline cuyo marcador se perdió en la traducción: se dibujan en su sitio original
        # (los de textos eliminados a mano desaparecen con su texto)
        deleted_atoms = {aid for u in units if (translations.get(u["id"]) or {}).get("deleted") for aid in u.get("atoms", [])}
        for a in moving:
            if a["id"] in placed or a["id"] in deleted_atoms:
                continue
            try:
                ob = a["origin"][1]
                if a["type"] == "badge":
                    draw_badge(page, a, a["shape"]["rect"][0] - 0.5, ob, ob, fm, oc, ofonts, raw)
                else:
                    draw_glyph(page, a, a["origin"][0], ob, ob, fm, ofonts, oc, raw)
                owner = next((u["id"] for u in units if a["id"] in u.get("atoms", [])), None)
                if owner and owner in report["units"]:
                    report["units"][owner].setdefault("warnings", []).append("atom_missing_marker")
            except Exception as e:
                warning(f"Elemento inline {a['id']} perdido: {e}")
        for color, tw in writers.items():
            tw.write_text(page, color=hex_to_rgb(color), oc=oc)
        raw.commit()
        report["pages"][pno] = {"units": len(units)}
    try:
        doc.subset_fonts()
    except Exception as e:
        warning(f"No se pudo crear subconjunto de fuentes: {e}")
    meta = doc.metadata or {}
    lang = "es-419"  # destino fijo: español latinoamericano
    meta["title"] = (meta.get("title") or Path(ir["source"]["filename"]).stem) + f" ({lang})"
    meta["producer"] = "PDF Translater (PyMuPDF)"
    try:
        doc.set_metadata(meta)
        doc.xref_set_key(doc.pdf_catalog(), "Lang", pymupdf.get_pdf_str(lang))
    except Exception:
        pass
    out = job / out_name
    tmp = job / (out_name + ".tmp")
    doc.save(tmp, garbage=3, deflate=True)
    doc.close()
    tmp.replace(out)
    vals = list(report["units"].values())
    report["summary"] = {
        "units": len(vals),
        "ok": sum(1 for v in vals if v["status"] == "ok"),
        "tight": sum(1 for v in vals if v["status"] == "tight"),
        "shrunk": sum(1 for v in vals if v["status"] == "shrunk"),
        "overflow": sum(1 for v in vals if v["status"] == "overflow"),
        "needs_shorten": [v["id"] for v in vals if v.get("needs_shorten")],
        "deleted": sum(1 for t in translations.values() if t.get("deleted")),
        "min_font_scale": min([v.get("font_scale", 1) for v in vals] or [1]),
        "seconds": round(time.time() - t0, 2),
        "bytes": out.stat().st_size,
    }
    (job / "render_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    return report
