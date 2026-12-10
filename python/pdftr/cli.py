"""CLI: python -m pdftr <comando> --job <dir>. Progreso en JSON-lines por stdout."""
import argparse
import shutil
import sys
import traceback
from pathlib import Path

from .raster import NeedModule
from .progress import emit


def cmd_extract(a):
    from .extract import extract
    job = Path(a.job)
    ir = extract(job / "input.pdf", job)
    emit("done", stage="extract", stats=ir["stats"], pages=ir["source"]["pages"])


def cmd_render(a):
    from .render import render
    rep = render(a.job)
    emit("done", stage="render", summary=rep["summary"])


def cmd_preview(a):
    from .preview import previews
    files = previews(a.job, a.variant, a.pages, a.dpi)
    emit("done", stage="preview", files=files)


def cmd_qa(a):
    from .qa import run_qa
    rep = run_qa(a.job, ocr=not a.no_ocr)
    emit("done", stage="qa", summary=rep["summary"])


def cmd_ocr_prep(a):
    """Rasteriza para el OCR las páginas cuyo texto está convertido en trazos."""
    from .ocr import prepare
    pages = [int(x) for x in a.pages.split(",")] if a.pages else None
    res = prepare(a.job, pages)
    emit("done", stage="ocr-prep", **res)


def cmd_ocr_apply(a):
    """Crea los textos a partir del resultado del OCR (JSON por stdin)."""
    import json
    from .ocr import apply
    res = apply(a.job, json.loads(sys.stdin.read() or "{}"))
    emit("done", stage="ocr-apply", **res)


def cmd_fit(a):
    """Mide cómo cabe un texto en su caja (sin generar el PDF)."""
    import json
    from pathlib import Path
    from .atoms import badge_width
    from .fonts import FontMap
    from .layout import FontSet, apply_height, apply_width, fit
    job = Path(a.job)
    from .render import clone_units
    ir = json.loads((job / "ir.json").read_text(encoding="utf-8"))
    trp = job / "translations.json"
    clones = clone_units(ir, json.loads(trp.read_text(encoding="utf-8")) if trp.exists() else {})
    req = json.loads(sys.stdin.read() or "{}")
    fm = FontMap()
    out = {}
    for item in req.get("items", []):
        uid = item.get("id")
        page = next((p for p in ir["pages"] for u in p["units"] if u["id"] == uid), None)
        unit = next((u for u in page["units"] if u["id"] == uid), None) if page else None
        if unit is None:  # una copia hecha a mano
            for pno, us in clones.items():
                unit = next((u for u in us if u["id"] == uid), None)
                if unit:
                    page = ir["pages"][pno - 1]
                    break
        if unit is None or unit.get("kind") == "path":
            out[uid] = None
            continue
        st = dict(unit["style"])
        ov = item.get("override") or {}
        if ov.get("size"):
            st["size"] = float(ov["size"])
        if ov.get("align"):
            st["align"] = ov["align"]
        fs = FontSet(fm, ov.get("font") or st["font"], st.get("weight", "regular"), st["italic"], role=ov.get("role"))
        atoms = {x["id"]: x for x in page.get("atoms", [])}
        aw = {aid.split("-")[-1]: badge_width(atoms[aid]) for aid in unit.get("atoms", []) if aid in atoms}
        aw.update({m.split("-")[-1]: badge_width(x) for m, x in (unit.get("clone_atoms") or {}).items()})
        k = 1.0 if ov.get("size") else 1 + (ir.get("font_metrics", {}).get(st["font"], 1.0) - 1) * 0.5
        text = item.get("text") or unit["source_text"]
        _, rep = fit(apply_height(apply_width(dict(unit, style=st), ov.get("width")), ov.get("height")), text, fs, k, aw)
        out[uid] = rep
    emit("done", stage="fit", units=out)


def cmd_fonts_check(a):
    from .fonts import FontMap
    rep = FontMap().check_coverage()
    emit("done", stage="fonts-check", report=rep, ok=all(v.get("ok") for v in rep.values()))


def cmd_info(a):
    import pymupdf
    emit("done", stage="info", pymupdf=pymupdf.__version__, python=sys.version.split()[0],
         tesseract=bool(shutil.which("tesseract")), qpdf=bool(shutil.which("qpdf")))


def main(argv=None):
    p = argparse.ArgumentParser(prog="pdftr")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("extract"); s.add_argument("--job", required=True); s.set_defaults(fn=cmd_extract)
    s = sub.add_parser("render"); s.add_argument("--job", required=True); s.set_defaults(fn=cmd_render)
    s = sub.add_parser("preview"); s.add_argument("--job", required=True)
    s.add_argument("--variant", choices=["orig", "out"], default="out")
    s.add_argument("--pages", default="all"); s.add_argument("--dpi", default="80")
    s.set_defaults(fn=cmd_preview)
    s = sub.add_parser("qa"); s.add_argument("--job", required=True); s.add_argument("--no-ocr", action="store_true")
    s.set_defaults(fn=cmd_qa)
    s = sub.add_parser("fit"); s.add_argument("--job", required=True); s.set_defaults(fn=cmd_fit)
    s = sub.add_parser("ocr-prep"); s.add_argument("--job", required=True); s.add_argument("--pages", default="")
    s.set_defaults(fn=cmd_ocr_prep)
    s = sub.add_parser("ocr-apply"); s.add_argument("--job", required=True); s.set_defaults(fn=cmd_ocr_apply)
    s = sub.add_parser("fonts-check"); s.set_defaults(fn=cmd_fonts_check)
    s = sub.add_parser("info"); s.set_defaults(fn=cmd_info)
    a = p.parse_args(argv)
    try:
        a.fn(a)
    except NeedModule as e:  # el navegador descarga el módulo y repite la orden
        emit("need", module=e.module)  # sin sys.exit: no es un fallo
        return
    except Exception as e:
        emit("error", message=str(e), trace=traceback.format_exc(limit=4))
        sys.exit(1)


if __name__ == "__main__":
    main()
