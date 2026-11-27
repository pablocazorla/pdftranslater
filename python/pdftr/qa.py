"""Etapa 4: verificación automática del PDF generado."""
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import pymupdf

from .layout import strip_markup
from .progress import progress, warning

EN_STOP = set("""the and of to in is are be for with on that this from by as or at it an
their they you your player players each when must can cannot have has not will one two
if then any all other only more than which there these those turn game take""".split())
QA_DPI = 50


def _gray(page, dpi):
    pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csGRAY)
    return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)


def _mask(shape, rects, scale, pad_px=3):
    m = np.zeros(shape, dtype=bool)
    h, w = shape
    for r in rects:
        x0 = max(0, int(r[0] * scale) - pad_px)
        y0 = max(0, int(r[1] * scale) - pad_px)
        x1 = min(w, int(r[2] * scale) + pad_px + 1)
        y1 = min(h, int(r[3] * scale) + pad_px + 1)
        if x1 > x0 and y1 > y0:
            m[y0:y1, x0:x1] = True
    return m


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
    tr = json.loads(trp.read_text(encoding="utf-8")).get("units", {}) if trp.exists() else {}
    src = pymupdf.open(job / "input.pdf")
    out = pymupdf.open(job / "out.pdf")
    result = {"pages": [], "issues": [], "summary": {}}
    total_diff = total_px = 0
    for p in ir["pages"]:
        pno = p["index"]
        progress("qa", pno, len(ir["pages"]), f"Verificando página {pno}")
        a = _gray(src[pno - 1], QA_DPI)
        b = _gray(out[pno - 1], QA_DPI)
        if a.shape != b.shape:
            result["issues"].append({"type": "page_size", "page": pno, "msg": "Tamaño de página distinto"})
            continue
        rects = []
        for u in p["units"]:
            r = rep["units"].get(u["id"])
            if r is None:
                continue
            rects.append(u["bbox"])
            if u["kind"] == "path":
                x0, y0, x1, y1 = u["bbox"]
                rects.append([x0 - 20, y0 - 20, x1 + 20, y1 + 20])
            if r.get("out_bbox"):
                rects.append(r["out_bbox"])
            for aid in u.get("atoms", []):
                at = next((x for x in p.get("atoms", []) if x["id"] == aid), None)
                if at:
                    rects.append(at.get("shape", {}).get("rect") or at["bbox"])
        mask = _mask(a.shape, rects, QA_DPI / 72)
        diff = (np.abs(a.astype(np.int16) - b.astype(np.int16)) > 24) & ~mask
        outside = int((~mask).sum())
        nd = int(diff.sum())
        total_diff += nd
        total_px += outside
        ratio = nd / max(outside, 1)
        page_res = {"page": pno, "art_diff_ratio": round(ratio, 5)}
        if ratio > 0.005:
            ys, xs = np.nonzero(diff)
            bbox = [round(float(xs.min()) * 72 / QA_DPI, 1), round(float(ys.min()) * 72 / QA_DPI, 1),
                    round(float(xs.max()) * 72 / QA_DPI, 1), round(float(ys.max()) * 72 / QA_DPI, 1)]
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
