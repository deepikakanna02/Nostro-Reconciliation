"""Draws the made-up banknote and coin artwork used by scene.py. Usage: textures.py <out dir> <serif font file>"""
import math, sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

out, serif = sys.argv[1:3]
S = 2


def rosette(d, cx, cy, r, petals, colour, width=1, rings=9):
    for k in range(rings):
        a = r * (0.35 + 0.65 * k / rings)
        pts = []
        for i in range(721):
            t = math.radians(i / 2)
            q = a * (1 + 0.22 * math.sin(petals * t + k * 0.7))
            pts.append((cx + q * math.cos(t), cy + q * math.sin(t)))
        d.line(pts, fill=colour, width=width)


def note(path, serial='NR 0481 7726', red_serial=False):
    w, h = 1560 * S, 664 * S
    im = Image.new('RGB', (w, h), '#d5d6cf')
    d = ImageDraw.Draw(im)
    ink, soft = '#2f3633', '#9aa39c'
    for k in range(46):  # fine waves across the background
        pts = [(x, h * k / 45 + 26 * S * math.sin(x / (95 * S) + k * 0.45)) for x in range(0, w + 8, 8)]
        d.line(pts, fill='#b9c0b8', width=S)
    m = 34 * S
    d.rectangle((m, m, w - m, h - m), outline=ink, width=5 * S)
    d.rectangle((m + 12 * S, m + 12 * S, w - m - 12 * S, h - m - 12 * S), outline=ink, width=S)
    rosette(d, w * .5, h * .5, 215 * S, 12, soft, S, 14)
    rosette(d, w * .5, h * .5, 150 * S, 8, ink, S, 10)
    for x, y in ((.115, .2), (.885, .8), (.885, .2), (.115, .8)):
        rosette(d, w * x, h * y, 72 * S, 9, ink, S, 7)
    f = lambda s: ImageFont.truetype(serif, s * S)
    d.ellipse((w * .5 - 104 * S, h * .5 - 104 * S, w * .5 + 104 * S, h * .5 + 104 * S), fill='#d5d6cf', outline=ink, width=4 * S)
    d.text((w * .5, h * .5 - 6 * S), 'N', font=f(190), fill=ink, anchor='mm')
    d.text((w * .5, h * .135), 'NOSTRO  RECONCILIATION', font=f(50), fill=ink, anchor='mm')
    d.text((w * .5, h * .865), 'MADE-UP MONEY  ·  ONE HUNDRED', font=f(38), fill=ink, anchor='mm')
    for x, y in ((.115, .2), (.885, .8), (.885, .2), (.115, .8)):
        d.ellipse((w * x - 46 * S, h * y - 46 * S, w * x + 46 * S, h * y + 46 * S), fill='#d5d6cf')
        d.text((w * x, h * y - 2 * S), '100', font=f(62), fill=ink, anchor='mm')
    for x, y in ((.25, .36), (.75, .66)):
        d.text((w * x, h * y), serial, font=f(50), fill='#d3121f' if red_serial else ink, anchor='mm')
    im.resize((w // S, h // S), Image.LANCZOS).save(path)


def coin(path):
    n = 1024 * S
    im = Image.new('L', (n, n), 90)
    d = ImageDraw.Draw(im)
    c = n / 2
    for i in range(96):
        t = math.tau * i / 96
        x, y = c + c * .87 * math.cos(t), c + c * .87 * math.sin(t)
        d.ellipse((x - 9 * S, y - 9 * S, x + 9 * S, y + 9 * S), fill=210)
    rosette(d, c, c, c * .76, 24, 150, 3 * S, 5)
    d.ellipse((c - c * .5, c - c * .5, c + c * .5, c + c * .5), fill=90, outline=220, width=9 * S)
    d.text((c, c - 20 * S), 'N', font=ImageFont.truetype(serif, 560 * S), fill=235, anchor='mm')
    im.resize((1024, 1024), Image.LANCZOS).filter(ImageFilter.GaussianBlur(1.6)).save(path)


def dial(path):
    n = 1024 * S
    im = Image.new('RGB', (n, n), '#e4e2dc')
    d = ImageDraw.Draw(im)
    c = n / 2
    for i in range(72):
        t = math.tau * i / 72 - math.pi / 2
        a, b = c * .93, c * (.80 if i % 6 == 0 else .87)
        d.line((c + a * math.cos(t), c + a * math.sin(t), c + b * math.cos(t), c + b * math.sin(t)), fill='#111', width=(9 if i % 6 == 0 else 3) * S)
    f = ImageFont.truetype(serif, 120 * S)
    for i in range(12):
        t = math.tau * i / 12 - math.pi / 2
        d.text((c + c * .64 * math.cos(t), c + c * .64 * math.sin(t)), str(i * 10 or 120), font=f, fill='#111', anchor='mm')
    d.text((c, c * 1.32), 'HOURS', font=ImageFont.truetype(serif, 54 * S), fill='#111', anchor='mm')
    im.resize((1024, 1024), Image.LANCZOS).save(path)


note(f'{out}/note.png', 'NR 2290 1153')
note(f'{out}/note-red.png', red_serial=True)
coin(f'{out}/coin.png')
dial(f'{out}/dial.png')
