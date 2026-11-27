import sys, fitz, collections
doc = fitz.open(sys.argv[1])
print("pages", len(doc), "meta", doc.metadata)
fonts = collections.Counter()
for pno, page in enumerate(doc):
    r = page.rect
    d = page.get_text("dict")
    nt = ni = 0
    sizes = collections.Counter()
    for b in d["blocks"]:
        if b["type"] == 0:
            nt += 1
            for l in b["lines"]:
                for s in l["spans"]:
                    fonts[(s["font"], s["flags"])] += len(s["text"])
                    sizes[round(s["size"],1)] += len(s["text"])
        else:
            ni += 1
    dr = page.get_drawings()
    imgs = page.get_images(full=True)
    print(f"p{pno+1} size={r.width:.0f}x{r.height:.0f} rot={page.rotation} textblocks={nt} imgblocks={ni} xobjImgs={len(imgs)} drawings={len(dr)} annots={len(list(page.annots()))} links={len(page.get_links())} top sizes={sizes.most_common(4)}")
print("\nFONTS (name, flags) -> chars")
for k,v in fonts.most_common(): print(k, v)
print("\nEMBEDDED FONTS")
seen=set()
for page in doc:
    for f in page.get_fonts(full=True):
        if f[3] not in seen:
            seen.add(f[3]); print(f)
print("\nOCGs/layers:", doc.get_ocgs())
print("TOC:", doc.get_toc()[:5])
