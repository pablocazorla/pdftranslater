"""Emisión de progreso en JSON-lines por stdout (lo lee el Web Worker del navegador)."""
import json
import sys


def emit(event, **kw):
    kw["event"] = event
    sys.stdout.write(json.dumps(kw, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def progress(stage, page, total, msg=""):
    emit("progress", stage=stage, page=page, total=total, msg=msg)


def warning(msg, **kw):
    emit("warning", msg=msg, **kw)
