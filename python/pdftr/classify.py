"""Clasificación determinista de unidades: qué se traduce y qué se mantiene."""
import re

from .config import CFG

URL_RE = re.compile(r"(https?://|www\.)\S+|\S+@\S+\.\w+|\b[\w-]+\.(com|net|org|games|io|fr|de|es)\b", re.I)
COPYRIGHT_RE = re.compile(r"©|\(c\)\s*\d{4}|™|®")
LETTERS_RE = re.compile(r"[A-Za-zÀ-ÿ]")


def classify_unit(u):
    plain = u["plain_text"]
    letters = LETTERS_RE.findall(plain)
    st = u["style"]
    reason = None
    if u.get("min_size", st["size"]) < CFG.MIN_READABLE_PT or st["size"] < CFG.MIN_READABLE_PT:
        reason = "tiny"
    elif len(letters) < 2:
        reason = "numeric" if re.search(r"\d", plain) else "symbol"
    elif re.fullmatch(r"[\W\d_]*[A-Za-z][\W\d_]*[A-Za-z]?[\W\d_]*", plain) and len(letters) <= 2 and len(plain) <= 4:
        reason = "symbol"
    elif URL_RE.fullmatch(plain.strip()):
        reason = "url"
    elif re.fullmatch(r"[A-Z]{1,3}\d{0,3}", plain.strip()):
        reason = "symbol"
    if reason:
        u["translate"] = False
        u["reason_keep"] = reason
        u["kind"] = "keep" if u["kind"] != "path" else "path"
        return u
    # tipo para el traductor y el ajuste
    nlines = len(u["lines"])
    if u["kind"] == "path":
        pass
    elif st["role"] in ("display", "gothic") or st["size"] >= 12.5:
        u["kind"] = "heading"
    elif nlines == 1 and len(plain) < 40:
        u["kind"] = "label"
    elif st["italic"] and nlines <= 4:
        u["kind"] = "caption"
    else:
        u["kind"] = "paragraph"
    if COPYRIGHT_RE.search(plain) or URL_RE.search(plain):
        u["notes"] = ["contiene marcas/URL: conservar nombres propios y direcciones"]
    return u
