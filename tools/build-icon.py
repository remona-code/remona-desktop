#!/usr/bin/env python3
"""reMona — uygulama simgesi üreticisi.

Kaynak: desktop/assets/icon.svg (elle düzenlenir).
Çıktı: desktop/assets/icon.png (1024) + desktop/assets/icon.ico (16…256).

Vektör rasterizasyonu sistemdeki Chrome/Edge ile yapılır (Pillow SVG çizemez).
Her ICO boyutu KENDİ çözünürlüğünde rasterize edilir — 1024 px indirgeme
yerine piksel mükemmelliği; 16 px'te de temiz görünür.

Küçük boyut optimizasyonu (≤32 px): "M" stroke'u kalınlaştırılır, iç kenar ve
iç gölge atlanır — ince detı 16 px'te gürültü yapar.

Kullanım:  python desktop/tools/build-icon.py [--master-size 1024]
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SVG = ROOT / "assets" / "icon.svg"
PNG = ROOT / "assets" / "icon.png"
ICO = ROOT / "assets" / "icon.ico"

ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
SIMPLE_MAX = 32          # bu boyut ve altı basitleştirilmiş varyant
SIMPLE_STROKE = 96       # basit varyant "M" stroke genişliği (512 ölçeği)

BROWSERS = (
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)


def find_browser() -> str:
    for cand in BROWSERS:
        if os.path.exists(cand):
            return cand
    for name in ("google-chrome", "chromium", "chrome", "msedge"):
        found = shutil.which(name)
        if found:
            return found
    sys.exit("Chrome/Edge bulunamadı — SVG rasterizasyonu için gerekli.")


def svg_variant(simple: bool) -> str:
    """SVG kaynağını oku; basit varyantta stroke kalınlaştırılır ve
    iç kenar + iç gölge katmanları atlanır."""
    body = SVG.read_text(encoding="utf-8")
    if simple:
        body = body.replace('stroke-width="78"', 'stroke-width="%d"' % SIMPLE_STROKE)
        # iç kenar çizgisi ve alt iç gölge katmanlarını düşür
        body = re.sub(r'\s*<rect x="2"[^>]*/>', "", body)
        body = re.sub(r'\s*<rect width="512" height="512" rx="112" fill="url\(#rm-inner\)"\s*/>', "", body)
    return body


def render(body: str, size: int, out: Path) -> None:
    # SVG sayfaya gömülür: headless tarayıcı dosyadan dosyaya <img> yüklemesini
    # engellediği için harici referans kullanılmaz.
    body = re.sub(r'(<svg[^>]*?)\swidth="[^"]*"\sheight="[^"]*"', r'\1 width="100%" height="100%"', body, count=1)
    html = (
        "<!doctype html><meta charset=\"utf-8\">"
        "<style>html,body{margin:0;padding:0;background:transparent}"
        "svg{display:block;width:%dpx;height:%dpx}</style>%s" % (size, size, body)
    )
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "icon.html"
        page.write_text(html, encoding="utf-8")
        subprocess.run(
            [
                find_browser(),
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--default-background-color=00000000",
                "--force-device-scale-factor=1",
                "--window-size=%d,%d" % (size, size),
                "--screenshot=" + str(out),
                page.as_uri(),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--master-size", type=int, default=1024)
    args = ap.parse_args()

    try:
        from PIL import Image
    except ImportError:
        sys.exit("Pillow gerekli: pip install pillow")
    if not SVG.exists():
        sys.exit(f"kaynak yok: {SVG}")

    full = svg_variant(simple=False)
    simple = svg_variant(simple=True)

    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)

        # PNG — tam detaylı master (macOS Retina + Linux yüksek DPI)
        master_path = tmpdir / "master.png"
        render(full, args.master_size, master_path)
        Image.open(master_path).convert("RGBA").save(PNG)

        # ICO — her boyut kendi çözünürlüğünde; küçükler basit varyant
        frames = []
        for s in ICO_SIZES:
            p = tmpdir / f"f{s}.png"
            render(simple if s <= SIMPLE_MAX else full, s, p)
            frames.append(Image.open(p).convert("RGBA"))
        frames[-1].save(
            ICO,
            format="ICO",
            sizes=[(s, s) for s in ICO_SIZES],
            append_images=frames[:-1],
        )

    print(f"icon.png {args.master_size}  → {PNG}")
    print(f"icon.ico {'/'.join(str(s) for s in ICO_SIZES)}  → {ICO}")
    print(f"  (≤{SIMPLE_MAX} px basit varyant: stroke {SIMPLE_STROKE}, iç detay yok)")


if __name__ == "__main__":
    main()
