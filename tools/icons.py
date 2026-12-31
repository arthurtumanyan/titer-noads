# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 Arthur Tumanyan
"""Makes the plugin's icons and the stores' pictures from titer's butterfly symbol, art/titer-symbol.png of the
press kit on titer.network: python3 tools/icons.py"""
from PIL import Image

PAPER = (247, 246, 242)                                        # titer's colour for light backgrounds
symbol = Image.open("art/titer-symbol.png")
symbol = symbol.crop(symbol.getchannel("A").getbbox())


def picture(width, height, art, paper=None):
    """The symbol, `art` pixels wide, in the middle of a picture without a background or on paper."""
    small = symbol.resize((art, round(art * symbol.height / symbol.width)), Image.LANCZOS)
    out = Image.new("RGBA", (width, height), (*paper, 255) if paper else (0, 0, 0, 0))
    out.alpha_composite(small, ((width - small.width) // 2, (height - small.height) // 2))
    return out.convert("RGB") if paper else out


for size, art in ((16, 16), (32, 32), (48, 48), (128, 104)):    # the stores want a margin around the largest
    picture(size, size, art).save(f"src/icons/{size}.png", optimize=True)
picture(300, 300, 240, PAPER).save("store/logo.png", optimize=True)
picture(440, 280, 220, PAPER).save("store/tile.png", optimize=True)
