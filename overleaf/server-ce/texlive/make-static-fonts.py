"""Static copies of the variable Google Fonts that cover Vietnamese.

XeTeX cannot use variable fonts (09-texlive.conf hides them), so each variable
font in the given directory that covers Vietnamese gets static Regular, Bold,
Italic and Bold Italic copies next to it.

    python3 make-static-fonts.py /usr/share/fonts/truetype/google-fonts
"""

import multiprocessing
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

# Vietnamese letters beyond Latin-1: Ă Đ Ĩ Ũ Ơ Ư and the Ạ..ỹ block
VIETNAMESE = {0x102, 0x103, 0x110, 0x111, 0x128, 0x129, 0x168, 0x169,
              0x1A0, 0x1A1, 0x1AF, 0x1B0, *range(0x1EA0, 0x1EFA)}
CJK = {0x4E00, 0xAC00}  # 一 and 가


def make_static(path):
    try:
        font = TTFont(path)
        cmap = font.getBestCmap() or {}
        # CJK fonts are large and fonts-noto-cjk already has static ones
        if "fvar" not in font or not VIETNAMESE.issubset(cmap) or CJK & cmap.keys():
            return
        axes = {axis.axisTag: axis for axis in font["fvar"].axes}
        wght = axes.get("wght")
        name = path.name.split("[")[0]  # Lora or Lora-Italic
        family = name.removesuffix("-Italic")
        italic = "Italic" if name != family else ""
        for weight, style in ((400, italic or "Regular"), (700, "Bold" + italic)):
            if not (wght.minValue <= weight <= wght.maxValue if wght else weight == 400):
                continue
            out = path.with_name(f"{family}-{style}.ttf")
            if out.exists():
                continue
            location = {tag: axis.defaultValue for tag, axis in axes.items()}
            if wght:
                location["wght"] = weight
            instantiateVariableFont(TTFont(path), location, updateFontNames=True).save(out)
    except Exception as error:
        print(f"skip {path.name}: {error}")


if __name__ == "__main__":
    # fork: workers share the loaded fontTools instead of importing it again
    with multiprocessing.get_context("fork").Pool() as pool:
        pool.map(make_static, sorted(Path(sys.argv[1]).glob("*[[]*].ttf")), chunksize=1)
