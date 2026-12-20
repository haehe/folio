"""Baseline on left, actual Qt window on right. Never write into docs/ui."""
from pathlib import Path
from PIL import Image, ImageDraw

out=Path(__file__).resolve().parents[1]/"out"
docs=out.parents[1]/"docs"/"ui"
sheet=Image.new("RGB",(1920,1200),"white")
for n,theme in enumerate(("light","dark")):
    ref=Image.open(docs/f"desktop-{theme}.png").convert("RGB").resize((1600,1000))
    actual=Image.open(out/f"native-{theme}.png").convert("RGB")
    assert actual.size==(1600,1000)
    for pt in ((4,7),(268,64),(920,459),(524,63),(615,109),(1065,362)):
        a,b=ref.getpixel(pt),actual.getpixel(pt)
        print(theme,pt,a,b)
        assert max(abs(x-y) for x,y in zip(a,b))<12
    for i,shot in enumerate((ref,actual)):
        sheet.paste(shot.resize((960,600),Image.Resampling.LANCZOS),(i*960,n*600))
sheet.save(out/"comparison.png")
for size,key in [((1512,862),"manuscript"),((1024,768),"tablet"),((390,844),"small"),((390,844),"small-manuscript")]:
    assert Image.open(out/f"native-{key}.png").size==size
# The seed and the archived manuscript have different content. Keep both
# intact for reviewing title, gutter, margin-note and responsive placement.
for actual,reference,result in [
    ("native-manuscript","manuscript-light","r5-manuscript-comparison"),
    ("native-small-manuscript","small-manuscript","r5-narrow-comparison"),
]:
    right=Image.open(out/(actual+".png")).convert("RGB")
    left=Image.open(docs/(reference+".png")).convert("RGB")
    pair=Image.new("RGB",(right.width*2,right.height))
    pair.paste(left.resize(right.size,Image.Resampling.LANCZOS),(0,0))
    pair.paste(right,(right.width,0))
    pair.save(out/(result+".png"))
print("PASS viewports and palette probes")
