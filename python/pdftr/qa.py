"""Etapa 4: verificación automática del PDF generado."""
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pymupdf

from .render import clone_units, page_shapes
from .layout import strip_markup
from .progress import progress, warning

EN_STOP = set("""the and of to in is are be for with on that this from by as or at it an
their they you your player players each when must can cannot have has not will one two
if then any all other only more than which there these those turn game take""".split())
QA_DPI = 50


def _gray(page, dpi):
    return page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY, alpha=False)


def _mask_rects(pix, rects, scale, pad_px=3):
    """Rectángulos de píxeles (ya recortados a la imagen) que cubren el texto."""
    w, h = pix.width, pix.height
    out = []
    for r in rects:
        x0 = max(0, int(r[0] * scale) - pad_px)
        y0 = max(0, int(r[1] * scale) - pad_px)
        x1 = min(w, int(r[2] * scale) + pad_px + 1)
        y1 = min(h, int(r[3] * scale) + pad_px + 1)
        if x1 > x0 and y1 > y0:
            out.append(pymupdf.IRect(x0, y0, x1, y1))
    return out


def art_diff(a, b, rects, threshold=24):
    """Compara dos páginas en gris fuera de las zonas de texto, sin numpy.

    Borra las zonas de texto en ambas imágenes (asignando rebanadas de bytes, que es
    rápido) y compara fila a fila; solo recorre píxel a píxel las filas que difieren.
    Devuelve
    (píxeles_distintos, píxeles_fuera_del_texto, bbox_en_píxeles | None)."""
    w, h = a.width, a.height
    sa, sb = bytearray(a.samples), bytearray(b.samples)
    stride_a, stride_b = a.stride, b.stride
    mask = bytearray(w * h)
    for r in rects:
        n = r.x1 - r.x0
        blank, full = bytes(n), b"\xff" * n
        for y in range(r.y0, r.y1):
            sa[y * stride_a + r.x0: y * stride_a + r.x1] = blank
            sb[y * stride_b + r.x0: y * stride_b + r.x1] = blank
            mask[y * w + r.x0: y * w + r.x1] = full
    outside = w * h - mask.count(255)
    nd, bbox = 0, None
    if sa == sb:
        return 0, outside, None
    for y in range(h):
        ra = sa[y * stride_a: y * stride_a + w]
        rb = sb[y * stride_b: y * stride_b + w]
        if ra == rb:
            continue
        for x, (pa, pb) in enumerate(zip(ra, rb)):
            if pa - pb > threshold or pb - pa > threshold:
                nd += 1
                if bbox is None:
                    bbox = [x, y, x, y]
                else:
                    bbox = [min(bbox[0], x), bbox[1], max(bbox[2], x), y]
    return nd, outside, bbox


def english_ratio(text):
    # palabras completas (con letras acentuadas: "Espía" no debe partirse en "Esp" + "a")
    words = re.findall(r"[A-Za-zÀ-ÿ]+", text.lower())
    if len(words) < 3:
        return 0.0
    return sum(1 for w in words if w in EN_STOP) / len(words)


def _ocr_page(page, cover_rects, dpi=150):
    if not shutil.which("tesseract"):
        return None
    pix = page.get_pixmap(dpi=dpi)
    scale = dpi / 72
    with tempfile.TemporaryDirectory() as td:
        img = Path(td) / "p.png"
        # tapar el texto real (ya conocido) para quedarnos con el texto de las imágenes
        doc = pymupdf.open()
        tmp = doc.new_page(width=page.rect.width, height=page.rect.height)
        tmp.insert_image(tmp.rect, pixmap=pix)
        for r in cover_rects:
            tmp.draw_rect(pymupdf.Rect(r) + (-2, -2, 2, 2), color=None, fill=(1, 1, 1))
        tmp.get_pixmap(dpi=dpi).save(img)
        try:
            out = subprocess.run(["tesseract", str(img), "stdout", "-l", "eng", "--psm", "11", "tsv"],
                                 capture_output=True, text=True, timeout=120).stdout
        except Exception:
            return None
    lines = {}
    for row in out.splitlines()[1:]:
        c = row.split("\t")
        if len(c) < 12:
            continue
        try:
            conf = float(c[10])
        except ValueError:
            continue
        word = c[11].strip()
        if conf < 80 or len(word) < 3 or not re.fullmatch(r"[A-Za-z][A-Za-z'’-]+[.,:;!?]?", word):
            continue
        key = (c[2], c[3], c[4])
        x, y, w, h = (int(v) / scale for v in c[6:10])
        L = lines.setdefault(key, {"words": [], "bbox": [x, y, x + w, y + h]})
        L["words"].append(word)
        b = L["bbox"]
        L["bbox"] = [min(b[0], x), min(b[1], y), max(b[2], x + w), max(b[3], y + h)]
    regions = []
    for L in lines.values():
        text = " ".join(L["words"])
        if len(L["words"]) >= 2 or (len(L["words"]) == 1 and L["words"][0].lower() in EN_STOP | {"player", "points", "action"}):
            regions.append({"text": text, "bbox": [round(v, 1) for v in L["bbox"]]})
    return regions


def run_qa(job_dir, ocr=True):
    job = Path(job_dir)
    ir = json.loads((job / "ir.json").read_text(encoding="utf-8"))
    rep = json.loads((job / "render_report.json").read_text(encoding="utf-8")) if (job / "render_report.json").exists() else {"units": {}}
    trp = job / "translations.json"
    tr_doc = json.loads(trp.read_text(encoding="utf-8")) if trp.exists() else {}
    tr = tr_doc.get("units", {})
    shapes = page_shapes(tr_doc)
    clones = clone_units(ir, tr_doc)
    src = pymupdf.open(job / "input.pdf")
    out = pymupdf.open(job / "out.pdf")
    result = {"pages": [], "issues": [], "summary": {}}
    total_diff = total_px = 0
    for p in ir["pages"]:
        pno = p["index"]
        progress("qa", pno, len(ir["pages"]), f"Verificando página {pno}")
        a = _gray(src[pno - 1], QA_DPI)
        b = _gray(out[pno - 1], QA_DPI)
        if (a.width, a.height) != (b.width, b.height):
            result["issues"].append({"type": "page_size", "page": pno, "msg": "Tamaño de página distinto"})
            continue
        rects = []
        for u in p["units"]:
            r = rep["units"].get(u["id"])
            deleted = (tr.get(u["id"]) or {}).get("deleted")
            if r is None and not deleted:
                continue
            rects.append(u["bbox"])
            r = r or {}
            if u["kind"] == "path":
                x0, y0, x1, y1 = u["bbox"]
                rects.append([x0 - 20, y0 - 20, x1 + 20, y1 + 20])
            if r.get("out_bbox"):
                rects.append(r["out_bbox"])
            for aid in u.get("atoms", []):
                at = next((x for x in p.get("atoms", []) if x["id"] == aid), None)
                if at:
                    rects.append(at.get("shape", {}).get("rect") or at["bbox"])
        # copias de textos hechas a mano: donde se escribieron también es un cambio buscado
        for cu in clones.get(pno, []):
            r = rep["units"].get(cu["id"]) or {}
            if r.get("out_bbox"):
                rects.append(r["out_bbox"])
        # rectángulos de fondo puestos a mano: son cambios buscados
        rects += [list(sh["rect"]) for sh in shapes.get(pno, [])]
        nd, outside, pbox = art_diff(a, b, _mask_rects(a, rects, QA_DPI / 72))
        total_diff += nd
        total_px += outside
        ratio = nd / max(outside, 1)
        page_res = {"page": pno, "art_diff_ratio": round(ratio, 5)}
        if ratio > 0.005:
            bbox = [round(v * 72 / QA_DPI, 1) for v in pbox]
            result["issues"].append({"type": "art_changed", "page": pno, "ratio": round(ratio, 4), "bbox": bbox,
                                     "msg": f"Cambios visuales fuera del texto ({ratio:.2%})"})
        # residuos en inglés
        for u in p["units"]:
            if u["id"] not in rep["units"]:
                continue
            t = tr.get(u["id"], {})
            text = strip_markup(t.get("text") or "")
            if not text:
                result["issues"].append({"type": "untranslated", "page": pno, "unit": u["id"], "msg": "Sin traducción (se mantuvo el original)", "text": u["plain_text"][:120]})
            elif english_ratio(text) > 0.25:
                result["issues"].append({"type": "english_residue", "page": pno, "unit": u["id"], "msg": "La traducción parece contener inglés", "text": text[:120]})
            r = rep["units"][u["id"]]
            if r["status"] in ("shrunk", "overflow"):
                result["issues"].append({"type": r["status"], "page": pno, "unit": u["id"],
                                         "msg": "No cabe: texto reducido al mínimo" if r["status"] == "shrunk" else "Desborde: el texto excede su caja",
                                         "font_scale": r.get("font_scale")})
            for w in r.get("warnings", []):
                result["issues"].append({"type": w, "page": pno, "unit": u["id"], "msg": "Elemento inline (ícono/insignia) no reubicado"})
        # texto en imágenes
        if ocr:
            cover = [u["bbox"] for u in p["units"]] + [r.get("out_bbox") for r in rep["units"].values() if r.get("out_bbox") and r["id"].startswith(f"p{pno}-")]
            regions = _ocr_page(out[pno - 1], [c for c in cover if c])
            if regions is None and pno == 1:
                warning("tesseract no está instalado: se omite la detección de texto en imágenes")
            for reg in regions or []:
                result["issues"].append({"type": "image_text", "page": pno, "bbox": reg["bbox"], "text": reg["text"],
                                         "msg": "Posible texto en inglés dentro de una imagen (no traducible automáticamente)"})
        tiny = sum(1 for u in p["units"] if u.get("reason_keep") == "tiny")
        page_res["decorative_untouched"] = tiny
        result["pages"].append(page_res)
    # validez del PDF
    qpdf = None
    if shutil.which("qpdf"):
        try:
            r = subprocess.run(["qpdf", "--check", str(job / "out.pdf")], capture_output=True, text=True, timeout=120)
            qpdf = r.returncode in (0, 3)
            if not qpdf:
                result["issues"].append({"type": "pdf_invalid", "msg": "qpdf --check informó errores", "detail": r.stdout[-500:]})
        except Exception:
            pass
    size_ratio = (job / "out.pdf").stat().st_size / max((job / "input.pdf").stat().st_size, 1)
    counts = {}
    for i in result["issues"]:
        counts[i["type"]] = counts.get(i["type"], 0) + 1
    units = rep.get("units", {})
    result["summary"] = {
        "art_diff_ratio": round(total_diff / max(total_px, 1), 5),
        "size_ratio": round(size_ratio, 3),
        "qpdf_ok": qpdf,
        "issue_counts": counts,
        "units": len(units),
        "tight_or_worse_pct": round(100 * sum(1 for v in units.values() if v["status"] in ("shrunk", "overflow")) / max(len(units), 1), 1),
        "ocr": bool(ocr and shutil.which("tesseract")),
    }
    (job / "qa_report.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    return result
