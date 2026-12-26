"""Fixtures for e2e/scan-reading.spec.ts: a scanned PDF (drawn strokes, no text layer, page 3
blank) and two photos of "handwritten" notes. Run: python3 e2e/fixtures/make-scan-fixtures.py"""
import math
import os
import random

from PIL import Image, ImageDraw
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

HERE = os.path.dirname(os.path.abspath(__file__))
random.seed(7)


def scribble_lines(draw_line, width, height, rows, margin):
    """Wavy strokes that look like lines of handwriting (drawn, so there's no text to extract)."""
    for r in range(rows):
        y = margin + r * (height - 2 * margin) / rows
        x = margin
        while x < width - margin - 40:
            w = random.randint(25, 70)
            pts = [(x + i, y + 6 * math.sin(i / 4 + r)) for i in range(0, w, 3)]
            draw_line(pts)
            x += w + random.randint(10, 22)


def make_pdf(name="scanned-notes.pdf", pages=3, blank_last=True):
    path = os.path.join(HERE, name)
    c = canvas.Canvas(path, pagesize=A4)
    w, h = A4
    for page in range(pages):
        if not (blank_last and page == pages - 1):
            c.setLineWidth(1.6)
            def line(pts):
                p = c.beginPath()
                p.moveTo(*pts[0])
                for q in pts[1:]:
                    p.lineTo(*q)
                c.drawPath(p, stroke=1, fill=0)
            scribble_lines(line, w, h, 14, 70)
            c.rect(70, 90, 160, 90)  # a "diagram"
        c.showPage()  # the last page of scanned-notes.pdf stays blank
    c.save()


def make_photo(name, fmt, tint):
    img = Image.new("RGB", (1200, 1600), tint)
    d = ImageDraw.Draw(img)
    scribble_lines(lambda pts: d.line(pts, fill=(25, 25, 60), width=4), 1200, 1600, 16, 120)
    img.save(os.path.join(HERE, name), fmt, quality=85) if fmt == "JPEG" else img.save(os.path.join(HERE, name), fmt)


make_pdf()
make_pdf("scanned-12.pdf", 12, blank_last=False)
make_photo("notes-1.jpg", "JPEG", (250, 248, 240))
make_photo("notes-2.png", "PNG", (245, 245, 250))
