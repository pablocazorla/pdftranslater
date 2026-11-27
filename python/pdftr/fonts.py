"""Mapa de fuentes: fuente original (subset, no reutilizable) -> fuente sustituta TTF."""
import json
import re
from pathlib import Path

import pymupdf

from .config import CFG

SUBSET_PREFIX = re.compile(r"^[A-Z]{6}\+")
BOLD_RE = re.compile(r"bold|black|heavy|extrabold|ultra", re.I)
SEMI_RE = re.compile(r"demi|semi|medium", re.I)
ITALIC_RE = re.compile(r"italic|oblique|kursiv", re.I)

# Caracteres del español (idioma de destino) que toda fuente sustituta debe tener
SPANISH_CHARS = "ñáéíóúüÑÁÉÍÓÚÜ¿¡«»—…“”‘’"


def clean_name(name):
    return SUBSET_PREFIX.sub("", name or "")


def weight_of(fontname, flags=0):
    n = clean_name(fontname)
    if SEMI_RE.search(n):
        return "semibold"
    if BOLD_RE.search(n) or (flags & 16):
        return "bold"
    return "regular"


def is_italic(fontname, flags=0):
    return bool(ITALIC_RE.search(clean_name(fontname))) or bool(flags & 2)


class FontMap:
    """Resuelve (fuente original, negrita, cursiva) -> objeto pymupdf.Font + clave."""

    def __init__(self, path=None, fonts_dir=None):
        self.path = Path(path or CFG.FONT_MAP)
        self.dir = Path(fonts_dir or self.path.parent)
        self.cfg = json.loads(self.path.read_text(encoding="utf-8"))
        self._cache = {}
        self.fallback_file = self.cfg.get("fallback", "Barlow-Regular.ttf")

    # ------------------------------------------------------------------ roles
    def role_for(self, original):
        n = clean_name(original)
        for rule in self.cfg.get("rules", []):
            if re.search(rule["match"], n, re.I):
                return rule["role"]
        return self.cfg.get("defaultRole", "body")

    def _override(self, original):
        n = clean_name(original)
        for ov in self.cfg.get("overrides", []):
            if re.search(ov["match"], n, re.I):
                return ov
        return None

    def file_for(self, original, bold=None, italic=None, weight=None, role=None):
        """Devuelve (ruta_relativa, rol). `role` fuerza una familia del mapa (elegida a mano
        para un texto); si no, se decide por el nombre de la fuente original."""
        if not (role and role in self.cfg["roles"]):
            ov = self._override(original)
            if ov and ov.get("file"):
                return ov["file"], ov.get("role", "custom")
            role = (ov or {}).get("role") or self.role_for(original)
        variants = self.cfg["roles"].get(role) or self.cfg["roles"][self.cfg.get("defaultRole", "body")]
        if weight is None:
            weight = "bold" if bold else "regular"
        it = bool(italic)
        order = []
        if weight == "semibold":
            order += ["semiboldItalic" if it else "semibold"]
        if weight in ("bold", "semibold"):
            order += ["boldItalic" if it else "bold", "semibold" if not it else "semiboldItalic"]
        order += ["italic" if it else "regular", "regular"]
        for key in order:
            if key in variants:
                return variants[key], role
        return next(iter(variants.values())), role

    # ------------------------------------------------------------------ fonts
    def font(self, relfile):
        if relfile not in self._cache:
            p = (self.dir / relfile).resolve()
            if not p.exists():
                p = (self.dir / self.fallback_file).resolve()
            self._cache[relfile] = pymupdf.Font(fontfile=str(p))
        return self._cache[relfile]

    def fallback(self):
        return self.font(self.fallback_file)

    def resolve(self, original, bold=False, italic=False, weight=None, role=None):
        rel, role = self.file_for(original, bold, italic, weight, role)
        return rel, self.font(rel), role

    def check_coverage(self):
        chars = SPANISH_CHARS + "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,;:!?()-'\""
        report = {}
        files = set()
        for role in self.cfg["roles"].values():
            files.update(role.values())
        for ov in self.cfg.get("overrides", []):
            if ov.get("file"):
                files.add(ov["file"])
        for f in sorted(files):
            try:
                font = self.font(f)
                missing = [c for c in chars if not font.has_glyph(ord(c))]
                report[f] = {"ok": not missing, "missing": "".join(missing)}
            except Exception as e:  # archivo dañado o inexistente
                report[f] = {"ok": False, "error": str(e)}
        return report
