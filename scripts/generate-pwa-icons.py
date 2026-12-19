#!/usr/bin/env python3
"""Makes the PWA icons in public/icons/ from public/favicon.png (run once, by hand,
when the favicon changes: python3 scripts/generate-pwa-icons.py). The PNGs are
committed; the build only copies them. No firm name: the icon is the favicon."""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "public" / "favicon.png"
OUT = ROOT / "public" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

logo = Image.open(SRC).convert("RGBA")

def make(size: int, scale: float, name: str) -> None:
    """The logo centred on white at `scale` of the side (opaque: iOS fills transparency black)."""
    canvas = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    side = round(size * scale)
    art = logo.resize((side, side), Image.LANCZOS)
    off = (size - side) // 2
    canvas.alpha_composite(art, (off, off))
    canvas.convert("RGB").save(OUT / name, optimize=True)

make(192, 0.86, "icon-192.png")
make(512, 0.86, "icon-512.png")
# Maskable: the platform may crop to a circle; keep the art inside the 80% safe zone.
make(512, 0.66, "maskable-512.png")
make(180, 0.84, "apple-touch-icon-180.png")
print("written:", ", ".join(sorted(p.name for p in OUT.glob("*.png"))))
