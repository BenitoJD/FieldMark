#!/usr/bin/env python3
"""Generate the Grace Wood launcher icon set (legacy + adaptive layers).

Design: deep navy with subtle concentric grain, a warm cream medallion,
gold ring, the brand GW wood mark, and a small verified-check badge.
Everything is deterministic and lives in-repo; no external image model.
"""
from pathlib import Path
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'public' / 'img' / 'icon-512.png'
RES = ROOT / 'android' / 'app' / 'src' / 'main' / 'res'
PREVIEW = ROOT / 'reports' / 'android-icon'
MASTER = 2048

NAVY_DARK = (13, 23, 37)
NAVY_LIGHT = (34, 54, 79)
CREAM_TOP = (249, 242, 231)
CREAM_BOTTOM = (232, 214, 189)
GOLD = (198, 139, 69)
GOLD_LIGHT = (229, 181, 116)
INK = (26, 35, 48)


def radial_background(size: int) -> Image.Image:
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    cx, cy = size * 0.46, size * 0.36
    radius = size * 0.72
    t = np.clip(np.sqrt(((xx - cx) / radius) ** 2 + ((yy - cy) / radius) ** 2), 0, 1)
    t = t ** 1.15
    arr = np.zeros((size, size, 3), dtype=np.float32)
    for i, (a, b) in enumerate(zip(NAVY_LIGHT, NAVY_DARK)):
        arr[:, :, i] = a * (1 - t) + b * t

    # Soft edge vignette.
    dx = (xx - size / 2) / (size / 2)
    dy = (yy - size / 2) / (size / 2)
    edge = np.clip(np.sqrt(dx * dx + dy * dy) - 0.55, 0, 1)
    arr *= (1 - edge[..., None] * 0.28)
    base = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), 'RGB').convert('RGBA')

    # Concentric, low-contrast grain rings, like growth rings / a turned dial.
    texture = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(texture)
    for i in range(58):
        r = size * (0.16 + i * 0.021)
        alpha = 5 + int(4 * (0.5 + 0.5 * math.sin(i * 1.7)))
        color = GOLD_LIGHT if i % 3 == 0 else (110, 145, 180)
        bbox = (size / 2 - r, size / 2 - r * 0.88, size / 2 + r, size / 2 + r * 0.88)
        draw.arc(bbox, start=205 + i * 2.1, end=335 + i * 2.1,
                 fill=color + (alpha,), width=max(1, int(size * 0.0016)))
    texture = texture.filter(ImageFilter.GaussianBlur(size * 0.0012))
    return Image.alpha_composite(base, texture)


def cream_gradient(size: int) -> Image.Image:
    yy = np.linspace(0, 1, size, dtype=np.float32)[:, None]
    arr = np.zeros((size, size, 3), dtype=np.float32)
    for i, (a, b) in enumerate(zip(CREAM_TOP, CREAM_BOTTOM)):
        arr[:, :, i] = a * (1 - yy) + b * yy
    return Image.fromarray(arr.astype(np.uint8), 'RGB').convert('RGBA')


def make_mark(size: int) -> Image.Image:
    """Full icon on a transparent canvas (the foreground layer)."""
    s = size
    canvas = Image.new('RGBA', (s, s), (0, 0, 0, 0))

    # Drop shadow for the medallion.
    shadow = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    cx = cy = s / 2
    r = s * 0.278
    off = s * 0.016
    sd.ellipse((cx - r, cy - r + off, cx + r, cy + r + off), fill=(0, 0, 0, 105))
    shadow = shadow.filter(ImageFilter.GaussianBlur(s * 0.018))
    canvas = Image.alpha_composite(canvas, shadow)

    # Cream disc with a very subtle top-light gradient.
    disc_mask = Image.new('L', (s, s), 0)
    ImageDraw.Draw(disc_mask).ellipse((cx - r, cy - r, cx + r, cy + r), fill=255)
    disc = cream_gradient(s)
    canvas.paste(disc, (0, 0), disc_mask)

    # Fine inner rim.
    draw = ImageDraw.Draw(canvas)
    draw.ellipse((cx - r, cy - r, cx + r, cy + r),
                 outline=GOLD + (255,), width=max(3, int(s * 0.012)))
    inner = r - s * 0.026
    draw.ellipse((cx - inner, cy - inner, cx + inner, cy + inner),
                 outline=(201, 167, 120, 120), width=max(1, int(s * 0.003)))

    # Brand mark, cropped to its alpha bounds and kept comfortably inside the disc.
    logo = Image.open(SOURCE).convert('RGBA')
    logo = logo.crop(logo.getbbox())
    target = int(s * 0.365)
    logo = logo.resize((target, target), Image.LANCZOS)
    canvas.alpha_composite(logo, (int(cx - target / 2), int(cy - target / 2 - s * 0.004)))

    # Verified badge: warm gold, navy check. Kept inside the adaptive safe zone.
    bx = cx + s * 0.182
    by = cy + s * 0.174
    br = s * 0.052
    badge_shadow = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge_shadow)
    bd.ellipse((bx - br, by - br + s * 0.006, bx + br, by + br + s * 0.006), fill=(0, 0, 0, 95))
    canvas = Image.alpha_composite(canvas, badge_shadow.filter(ImageFilter.GaussianBlur(s * 0.006)))
    draw = ImageDraw.Draw(canvas)
    draw.ellipse((bx - br, by - br, bx + br, by + br), fill=GOLD_LIGHT + (255,),
                 outline=(255, 247, 232, 220), width=max(1, int(s * 0.002)))
    # check stroke
    pts = [(bx - br * 0.42, by + br * 0.02), (bx - br * 0.10, by + br * 0.32), (bx + br * 0.46, by - br * 0.30)]
    draw.line(pts, fill=INK + (255,), width=max(2, int(s * 0.012)), joint='curve')
    return canvas


def legacy_icon(size: int, round_mask: bool = False) -> Image.Image:
    bg = radial_background(MASTER)
    mark = make_mark(MASTER)
    icon = Image.alpha_composite(bg, mark)
    mask = Image.new('L', (MASTER, MASTER), 0)
    md = ImageDraw.Draw(mask)
    if round_mask:
        md.ellipse((0, 0, MASTER, MASTER), fill=255)
    else:
        md.rounded_rectangle((0, 0, MASTER, MASTER), radius=int(MASTER * 0.225), fill=255)
    icon.putalpha(mask)
    return icon.resize((size, size), Image.LANCZOS)


def main() -> None:
    PREVIEW.mkdir(parents=True, exist_ok=True)
    densities = {
        'ldpi': (36, 81),
        'mdpi': (48, 108),
        'hdpi': (72, 162),
        'xhdpi': (96, 216),
        'xxhdpi': (144, 324),
        'xxxhdpi': (192, 432),
    }
    mark_master = make_mark(MASTER)
    bg_master = radial_background(MASTER)
    for density, (legacy_size, layer_size) in densities.items():
        out = RES / f'mipmap-{density}'
        legacy_icon(legacy_size, False).save(out / 'ic_launcher.png', optimize=True)
        legacy_icon(legacy_size, True).save(out / 'ic_launcher_round.png', optimize=True)
        mark_master.resize((layer_size, layer_size), Image.LANCZOS).save(
            out / 'ic_launcher_foreground.png', optimize=True)
        bg_master.resize((layer_size, layer_size), Image.LANCZOS).save(
            out / 'ic_launcher_background.png', optimize=True)

    # Human-readable previews.
    preview = Image.new('RGBA', (1200, 560), (245, 241, 235, 255))
    round_icon = legacy_icon(420, False)
    circle_icon = legacy_icon(420, True)
    mark_preview = mark_master.resize((420, 420), Image.LANCZOS)
    bg_preview = bg_master.resize((420, 420), Image.LANCZOS)
    for x, img in [(35, round_icon), (480, circle_icon), (925, bg_preview)]:
        preview.alpha_composite(img, (x, 70))
    preview.alpha_composite(mark_preview, (35, 70)) if False else None
    preview.save(PREVIEW / 'launcher-preview.png')
    mark_preview.save(PREVIEW / 'adaptive-foreground.png')
    bg_preview.save(PREVIEW / 'adaptive-background.png')
    print('Wrote icons for', ', '.join(densities))
    print('Preview:', PREVIEW / 'launcher-preview.png')


if __name__ == '__main__':
    main()
