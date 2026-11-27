"""Parámetros ajustables. Todos se pueden sobrescribir con variables de entorno."""
import os
from pathlib import Path


def _f(name, default):
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return float(default)


ROOT = Path(__file__).resolve().parents[2]


class Config:
    # Texto por debajo de este tamaño se considera decorativo y no se toca.
    MIN_READABLE_PT = _f("MIN_READABLE_PT", 4)
    # Cascada de ajuste (ver PLAN.md 6.4.1)
    MIN_FONT_SCALE = _f("MIN_FONT_SCALE", 0.85)
    HARD_MIN_FONT_SCALE = _f("HARD_MIN_FONT_SCALE", 0.70)
    MIN_LINE_SCALE = _f("MIN_LINE_SCALE", 0.92)
    MAX_TRACKING = _f("MAX_TRACKING", -0.02)
    MAX_GROW_PT = _f("MAX_GROW_PT", 14)
    MAX_GROW_H_PT = _f("MAX_GROW_H_PT", 80)
    PAGE_MARGIN_PT = _f("PAGE_MARGIN_PT", 12)
    # Separación mínima respecto a obstáculos al crecer
    OBSTACLE_PAD_PT = _f("OBSTACLE_PAD_PT", 2)
    # Separación horizontal mínima entre textos vecinos (≈ un espacio ancho)
    OBSTACLE_PAD_H_PT = _f("OBSTACLE_PAD_H_PT", 6)
    FONTS_DIR = Path(os.environ.get("FONTS_DIR", ROOT / "fonts"))
    FONT_MAP = Path(os.environ.get("FONT_MAP", FONTS_DIR / "font-map.json"))


CFG = Config()
