import pymupdf, json
F="fonts/"
doc = pymupdf.open("barony.pdf")

# --- Page 4: does redaction reach text inside Form XObjects? ---
p4 = doc[3]
sp = [(s["size"], s["text"]) for b in p4.get_text("dict")["blocks"] if b["type"]==0 for l in b["lines"] for s in l["spans"]]
tiny = [t for t in sp if t[0] < 5]
print("p4 tiny spans (<5pt):", len(tiny), tiny[:6])
for b in p4.get_text("blocks"):
    if b[6]==0: p4.add_redact_annot(pymupdf.Rect(b[:4]))
p4.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE, text=pymupdf.PDF_REDACT_TEXT_REMOVE)
print("p4 remaining text after redact:", repr(p4.get_text().strip()[:80]))

# --- Page 6: block-level extraction + reinsertion with fitting ---
p = doc[5]
d = p.get_text("dict")
blocks=[]
for b in d["blocks"]:
    if b["type"]!=0: continue
    spans=[s for l in b["lines"] for s in l["spans"]]
    if not spans: continue
    text=" ".join("".join(s["text"] for s in l["spans"]).strip() for l in b["lines"])
    dom=max(spans,key=lambda s:len(s["text"]))
    blocks.append(dict(bbox=b["bbox"],text=text,size=dom["size"],font=dom["font"],color=dom["color"],flags=dom["flags"],nlines=len(b["lines"])))
print("p6 blocks:",len(blocks))
for i,b in enumerate(blocks[:8]): print(i,b["font"],round(b["size"],1),hex(b["color"]),b["nlines"],b["text"][:60])

es = {
 "The player replaces any (or all!)": "El jugador reemplaza cualquiera (¡o todos!) de sus caballeros en el tablero por una aldea o fortaleza de su reserva personal. Los caballeros reemplazados vuelven a la reserva del jugador.",
 "Notes:": "Notas: si 2 caballeros del mismo color están en el mismo espacio, solo se reemplazará uno de ellos.",
 "You cannot construct": "No puedes construir…",
 "If an opponent": "Si hay un caballero de un oponente en el espacio.",
}
for b in blocks:
    p.add_redact_annot(pymupdf.Rect(b["bbox"]))
p.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE, graphics=pymupdf.PDF_REDACT_LINE_ART_NONE, text=pymupdf.PDF_REDACT_TEXT_REMOVE)

def rgb(c): return ((c>>16&255)/255,(c>>8&255)/255,(c&255)/255)
fits=0
for b in blocks:
    tr=next((v for k,v in es.items() if b["text"].startswith(k)),None)
    if not tr: continue
    fn = "barlow-400i" if b["flags"]&2 else ("barlow-700" if "Bold" in b["font"] else "barlow-400")
    rect=pymupdf.Rect(b["bbox"]); rect.x1+=2; rect.y1+=6
    size=b["size"]
    while size>=5:
        rc=p.insert_textbox(rect,tr,fontsize=size,fontname=fn,fontfile=F+fn+".ttf",color=rgb(b["color"]),align=0)
        if rc>=0: break
        # rc<0 => did not fit: need to retry on clean page; use shape trial instead
        size-=0.5
        break
    print(f"{tr[:30]!r}: rc={rc:.1f} size={size}")
doc.save("render/proto.pdf", garbage=3, deflate=True)
doc2=pymupdf.open("render/proto.pdf"); doc2[5].get_pixmap(dpi=70).save("render/p06_proto.png")
