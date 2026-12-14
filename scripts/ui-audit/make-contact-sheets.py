#!/usr/bin/env python3
"""Compose per-route contact sheets so a full responsive sweep can be reviewed
at a glance. Each column is one viewport; columns are labelled."""
import os
import sys
from PIL import Image, ImageDraw, ImageFont

VIEW_ORDER = ['phone-sm', 'phone', 'phone-lg', 'phone-land', 'phone-sm-land', 'tablet', 'tablet-lg', 'laptop', 'desktop', 'wide', 'tv', 'tv-4k']
HEIGHT = 520
LABEL_H = 26
GAP = 8
BG = (245, 247, 250)

def font(size=14):
    for path in ['/System/Library/Fonts/Helvetica.ttc', '/System/Library/Fonts/SFNS.ttf']:
        try:
            return ImageFont.truetype(path, size)
        except Exception:
            continue
    return ImageFont.load_default()

def main():
    src = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(src, 'sheets')
    os.makedirs(out, exist_ok=True)
    files = [f for f in os.listdir(src) if f.endswith('.png') and 'full' not in f and 'bottom' not in f]
    routes = {}
    for f in files:
        if '@' not in f:
            continue
        route, view = f[:-4].rsplit('@', 1)
        routes.setdefault(route, {})[view] = f
    label_font = font(13)
    for route, by_view in sorted(routes.items()):
        cols = [v for v in VIEW_ORDER if v in by_view]
        if not cols:
            continue
        thumbs = []
        for view in cols:
            im = Image.open(os.path.join(src, by_view[view])).convert('RGB')
            w = max(1, int(im.width * HEIGHT / im.height))
            thumbs.append((view, im.resize((w, HEIGHT), Image.LANCZOS)))
        total_w = sum(t.width for _, t in thumbs) + GAP * (len(thumbs) + 1)
        sheet = Image.new('RGB', (total_w, HEIGHT + LABEL_H + GAP * 2), BG)
        draw = ImageDraw.Draw(sheet)
        x = GAP
        for view, thumb in thumbs:
            draw.text((x + 4, GAP + 5), view, fill=(30, 41, 59), font=label_font)
            sheet.paste(thumb, (x, LABEL_H + GAP))
            draw.rectangle([x, LABEL_H + GAP, x + thumb.width - 1, LABEL_H + GAP + thumb.height - 1], outline=(203, 213, 225))
            x += thumb.width + GAP
        name = route.replace('/', '_') + '.jpg'
        sheet.save(os.path.join(out, name), quality=82, optimize=True)
        print(name, sheet.size)
    print('written to', out)

if __name__ == '__main__':
    main()
