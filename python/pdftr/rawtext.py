"""Dibujo de glifos con la fuente ORIGINAL del PDF (objeto /Font existente).

Sirve para íconos y números decorativos (p.ej. espadas, insignias): se reutiliza
exactamente el mismo glifo del documento, escribiendo los códigos de carácter
originales en un content stream nuevo.
"""
import re

import pymupdf


def _tounicode_map(doc, font_xref):
    """Invierte el /ToUnicode: {texto_unicode: bytes_codigo} (primer código)."""
    return {k: v[0] for k, v in _tounicode_multi(doc, font_xref).items()}


def _tounicode_multi(doc, font_xref):
    """Invierte el /ToUnicode: {texto_unicode: [bytes_codigo, ...]} (puede haber varios)."""
    try:
        t, v = doc.xref_get_key(font_xref, "ToUnicode")
        if t != "xref":
            return {}
        data = doc.xref_stream(int(v.split()[0])).decode("latin-1")
    except Exception:
        return {}
    out = {}
    for block in re.findall(r"beginbfchar(.*?)endbfchar", data, re.S):
        for src, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
            try:
                out.setdefault(bytes.fromhex(dst).decode("utf-16-be"), []).append(bytes.fromhex(src))
            except Exception:
                pass
    for block in re.findall(r"beginbfrange(.*?)endbfrange", data, re.S):
        for a, b, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
            lo, hi, start = int(a, 16), int(b, 16), int(dst, 16)
            n = len(a) // 2
            for i, code in enumerate(range(lo, hi + 1)):
                try:
                    out.setdefault(chr(start + i), []).append(code.to_bytes(n, "big"))
                except Exception:
                    pass
    return out


class RawGlyphWriter:
    """Acumula operaciones de texto con fuentes originales para una página."""

    def __init__(self, doc, page):
        self.doc = doc
        self.page = page
        self.ops = []
        self._names = {}
        self._maps = {}

    def _font_name(self, font_xref):
        if font_xref in self._names:
            return self._names[font_xref]
        name = f"PTOrig{font_xref}"
        doc, page = self.doc, self.page
        t, v = doc.xref_get_key(page.xref, "Resources")
        if t == "xref":
            target, prefix = int(v.split()[0]), ""
        else:
            target, prefix = page.xref, "Resources/"
        ft, fv = doc.xref_get_key(target, prefix + "Font")
        if ft == "xref":
            doc.xref_set_key(int(fv.split()[0]), name, f"{font_xref} 0 R")
        elif ft == "null":
            doc.xref_set_key(target, prefix + "Font", f"<</{name} {font_xref} 0 R>>")
        else:
            doc.xref_set_key(target, f"{prefix}Font/{name}", f"{font_xref} 0 R")
        self._names[font_xref] = name
        return name

    def codes(self, font_xref, text):
        if font_xref not in self._maps:
            self._maps[font_xref] = _tounicode_map(self.doc, font_xref)
        m = self._maps[font_xref]
        out = b""
        for ch in text:
            if ch in m:
                out += m[ch]
            else:
                try:
                    out += ch.encode("cp1252")
                except UnicodeEncodeError:
                    return None
        return out

    def add(self, font_xref, text, x, y, size, rgb, codes_hex=None, char_dx=None):
        """(x, y) en coordenadas de PyMuPDF (origen arriba-izquierda).
        codes_hex: lista de códigos por carácter; char_dx: desplazamiento de cada uno."""
        if codes_hex:
            parts = [(bytes.fromhex(c), (char_dx or [0] * len(codes_hex))[i] if char_dx and i < len(char_dx) else None)
                     for i, c in enumerate(codes_hex)]
        else:
            code = self.codes(font_xref, text)
            if code is None:
                return False
            parts = [(code, 0)]
        name = self._font_name(font_xref)
        r, g, b = rgb
        ops = [f"BT /{name} {size:.3f} Tf {r:.4f} {g:.4f} {b:.4f} rg"]
        if all(dx is not None for _, dx in parts):
            for code, dx in parts:
                p = pymupdf.Point(x + dx, y) * ~self.page.transformation_matrix
                ops.append(f"1 0 0 1 {p.x:.3f} {p.y:.3f} Tm <{code.hex()}> Tj")
        else:
            p = pymupdf.Point(x, y) * ~self.page.transformation_matrix
            ops.append(f"1 0 0 1 {p.x:.3f} {p.y:.3f} Tm <{b''.join(c for c, _ in parts).hex()}> Tj")
        ops.append("ET")
        self.ops.append(" ".join(ops))
        return True

    def commit(self):
        if not self.ops:
            return
        doc, page = self.doc, self.page
        page.wrap_contents()
        data = ("q\n" + "\n".join(self.ops) + "\nQ\n").encode("latin-1")
        xref = doc.get_new_xref()
        doc.update_object(xref, "<<>>")
        doc.update_stream(xref, data)
        contents = page.get_contents() + [xref]
        doc.xref_set_key(page.xref, "Contents", "[" + " ".join(f"{c} 0 R" for c in contents) + "]")
        self.ops = []
