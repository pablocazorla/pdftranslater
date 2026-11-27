"""Identificación exacta del subset de fuente usado por un glifo.

Varios subsets embebidos pueden compartir nombre (p.ej. 'Fleisch-Wolf') y asignar el
mismo carácter a glifos distintos (un número o un ícono). Se reproduce la cadena del
PDF: carácter -> código (ToUnicode) -> nombre de glifo (Encoding/Differences) -> ID en
el CFF, y se compara con el ID real que reporta get_texttrace().
"""
import io
import re

from .rawtext import _tounicode_multi

try:
    from fontTools.agl import UV2AGL
    from fontTools.cffLib import CFFFontSet
except Exception:  # fontTools opcional
    CFFFontSet = None
    UV2AGL = {}


class FontMatcher:
    def __init__(self, doc):
        self.doc = doc
        self._c = {}

    def _info(self, xref):
        if xref in self._c:
            return self._c[xref]
        info = None
        try:
            _, ext, _, buf = self.doc.extract_font(xref)
            charset = None
            if ext == "cff" and CFFFontSet is not None and buf:
                fs = CFFFontSet()
                fs.decompile(io.BytesIO(buf), None)
                charset = list(fs[fs.fontNames[0]].charset)
            diffs = {}
            t, v = self.doc.xref_get_key(xref, "Encoding")
            enc_src = None
            if t == "xref":
                enc_src = self.doc.xref_object(int(v.split()[0]))
            elif t == "dict":
                enc_src = v
            if enc_src:
                m = re.search(r"/Differences\s*\[(.*?)\]", enc_src, re.S)
                if m:
                    code = 0
                    for tok in re.findall(r"\d+|/[^\s/\[\]]+", m.group(1)):
                        if tok[0] == "/":
                            diffs[code] = tok[1:]
                            code += 1
                        else:
                            code = int(tok)
            info = {"charset": charset, "diffs": diffs, "tu": _tounicode_multi(self.doc, xref)}
        except Exception:
            info = None
        self._c[xref] = info
        return info

    def _gid_of_code(self, info, c):
        name = info["diffs"].get(c)
        if name is None:
            try:
                name = UV2AGL.get(ord(bytes([c]).decode("cp1252")))
            except Exception:
                name = None
        if name is None or name not in info["charset"]:
            return None
        return info["charset"].index(name)

    def codes_for(self, xref, ch, gid):
        """Código (bytes) del carácter en esta fuente cuyo glifo es 'gid', o None."""
        info = self._info(xref)
        if not info or not info["charset"]:
            return None
        cands = list(info["tu"].get(ch, []))
        try:
            cands.append(ch.encode("cp1252"))
        except UnicodeEncodeError:
            pass
        for code in cands:
            if len(code) == 1 and self._gid_of_code(info, code[0]) == gid:
                return code
        return None

    def match(self, xref, chars_with_gids):
        """Devuelve la lista de códigos (hex, uno por carácter) si todos los glifos
        coinciden; None si no."""
        out = []
        for ch, gid in chars_with_gids:
            if gid is None:
                return None
            code = self.codes_for(xref, ch, gid)
            if code is None:
                return None
            out.append(code.hex())
        return out
