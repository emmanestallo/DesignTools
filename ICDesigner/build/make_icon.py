#!/usr/bin/env python3
"""Writes build/icon.png (256x256): a MOSFET symbol on a dark rounded square, in the accent blue of the dark theme.
Pure Python (zlib + struct), no imaging library needed.  python3 build/make_icon.py"""
import os
import struct
import zlib

N = 256
img = [[(0, 0, 0, 0) for _ in range(N)] for _ in range(N)]


def blend(x, y, c, a):
    if 0 <= x < N and 0 <= y < N:
        r, g, b, aa = img[y][x]
        na = a + aa * (1 - a)
        if na <= 0:
            return
        img[y][x] = tuple(int((c[i] * a + (r, g, b)[i] * aa * (1 - a)) / na) for i in range(3)) + (na,)


def rounded_rect(x0, y0, x1, y1, rad, c):
    for y in range(y0, y1):
        for x in range(x0, x1):
            dx = max(x0 + rad - x, 0, x - (x1 - 1 - rad))
            dy = max(y0 + rad - y, 0, y - (y1 - 1 - rad))
            d = (dx * dx + dy * dy) ** 0.5
            a = min(1.0, max(0.0, rad - d + 0.5))
            if a > 0:
                blend(x, y, c, a)


def line(x0, y0, x1, y1, w, c):
    """thick line with round caps (supersampled distance)"""
    xmin, xmax = int(min(x0, x1) - w), int(max(x0, x1) + w) + 1
    ymin, ymax = int(min(y0, y1) - w), int(max(y0, y1) + w) + 1
    dx, dy = x1 - x0, y1 - y0
    l2 = dx * dx + dy * dy or 1
    for y in range(ymin, ymax):
        for x in range(xmin, xmax):
            t = max(0, min(1, ((x - x0) * dx + (y - y0) * dy) / l2))
            d = ((x - x0 - t * dx) ** 2 + (y - y0 - t * dy) ** 2) ** 0.5
            a = min(1.0, max(0.0, w / 2 - d + 0.5))
            if a > 0:
                blend(x, y, c, a)


BG = (0x1F, 0x1F, 0x1F)
BLUE = (0x37, 0x94, 0xFF)
TEAL = (0x4E, 0xC9, 0xB0)
YEL = (0xDC, 0xDC, 0xAA)
rounded_rect(8, 8, 248, 248, 44, BG)
# grid dots
for gy in range(40, 230, 24):
    for gx in range(40, 230, 24):
        rounded_rect(gx, gy, gx + 3, gy + 3, 1, (0x3A, 0x3A, 0x3A))
# nmos: gate lead, gate, channel, drain and source
W = 12
line(52, 128, 100, 128, W, TEAL)          # gate wire
line(100, 84, 100, 172, W, YEL)           # gate
line(120, 76, 120, 180, W, YEL)           # channel
line(120, 92, 170, 92, W, YEL)            # drain lead
line(170, 92, 170, 44, W, TEAL)           # drain wire
line(120, 164, 170, 164, W, YEL)          # source lead
line(170, 164, 170, 212, W, TEAL)         # source wire
# source arrow
for i in range(18):
    line(160 - i, 164 - i * 0.55, 160 - i, 164 + i * 0.55, 2.2, BLUE)
# accent bar
rounded_rect(52, 206, 132, 216, 5, BLUE)

raw = b''.join(b'\x00' + bytes(v for p in row for v in (p[0], p[1], p[2], int(p[3] * 255))) for row in img)


def chunk(t, d):
    return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)


png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', N, N, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'icon.png')
open(out, 'wb').write(png)
print(out)
