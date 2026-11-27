"""Previsualizaciones PNG renderizadas en servidor (idénticas al PDF real)."""
from pathlib import Path

import pymupdf

from .progress import progress


def previews(job_dir, variant="out", pages="all", dpi=80):
    """dpi puede ser un entero o una lista separada por comas ("60,110")."""
    job = Path(job_dir)
    src = job / ("input.pdf" if variant == "orig" else "out.pdf")
    if not src.exists():
        raise FileNotFoundError(f"No existe {src.name}")
    out_dir = job / "previews" / variant
    out_dir.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open(src)
    if pages == "all":
        nums = list(range(1, doc.page_count + 1))
    else:
        nums = [int(x) for x in str(pages).split(",") if x.strip()]
    dpis = [int(x) for x in str(dpi).split(",") if x.strip()]
    files = []
    for i, n in enumerate(nums, 1):
        if not 1 <= n <= doc.page_count:
            continue
        progress("preview", i, len(nums))
        for d in dpis:
            pix = doc[n - 1].get_pixmap(dpi=d)
            f = out_dir / f"p{n}@{d}.png"
            tmp = out_dir / f".p{n}@{d}.tmp.png"
            pix.save(tmp)
            tmp.replace(f)
            files.append(str(f.relative_to(job)))
    return files
