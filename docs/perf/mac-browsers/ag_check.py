import sys
from PIL import Image

p = sys.argv[1]
im = Image.open(p).convert("RGB")
w, h = im.size
# Left edge strip: Vibe's sidebar is light grey; every Afterglow view is dark art.
strip = im.crop((0, int(h * 0.35), 40, int(h * 0.65))).resize((40, 200))
px = list(strip.getdata())
left = [sum(c[i] for c in px) / len(px) for i in range(3)]
small = im.resize((96, 62))
sp = list(small.getdata())
mean = [sum(c[i] for c in sp) / len(sp) for i in range(3)]
std = (sum((sum(c) / 3 - sum(mean) / 3) ** 2 for c in sp) / len(sp)) ** 0.5
verdict = "valid"
if min(left) > 190:
    verdict = "INVALID: light left edge (desktop/Vibe, not a full-screen view)"
elif max(mean) < 12:
    verdict = "INVALID: near-black screen"
print(f"{verdict} | size={w}x{h} left={left[0]:.0f},{left[1]:.0f},{left[2]:.0f} mean={mean[0]:.0f},{mean[1]:.0f},{mean[2]:.0f} sd={std:.1f}")
