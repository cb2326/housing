"""Reads the numbers in Cadastre reports whose tables are pictures instead of text.

Some monthly reports (July and October 2026, for example) are saved so that every table cell is its own small
black-and-white picture. The digits are drawn by the computer, so the same digit always looks the same: each one is
compared with the samples in static/digits.json. Every table row also holds the percentage changes between its own
numbers, so a row is used only if that arithmetic works out; a misread digit can't slip through. Only pypdf is needed."""
import json
import re
from pathlib import Path

GRID_W, GRID_H = 8, 12
SAMPLES = Path(__file__).resolve().parent / "static" / "digits.json"
DRAW = re.compile(r"([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) cm\s*/([^\s/]+) Do")


def cut_glyphs(data, w, h):
    """The separate shapes in a one-bit picture, left to right: (width, height, rows as numbers)."""
    rb, pad = (w + 7) // 8, -w % 8
    rows = [int.from_bytes(data[y * rb:(y + 1) * rb], "big") >> pad for y in range(h)]
    ink = 0
    for r in rows:
        ink |= r
    out, x = [], w
    while x > 0:
        x -= 1
        if not ink >> x & 1:
            continue
        end = x
        while x > 0 and ink >> (x - 1) & 1:
            x -= 1
        gw = end - x + 1
        g = [r >> x & ((1 << gw) - 1) for r in rows]
        while not g[0]:
            g.pop(0)
        while not g[-1]:
            g.pop()
        out.append((gw, len(g), tuple(g)))
    return out


def shape(gw, gh, rows):
    """How much ink is in each square of an 8 x 12 grid (0-9), so the same digit in another size looks alike."""
    cells = []
    for j in range(GRID_H):
        y0 = j * gh // GRID_H
        y1 = max(y0 + 1, (j + 1) * gh // GRID_H)
        for i in range(GRID_W):
            x0 = i * gw // GRID_W
            x1 = max(x0 + 1, (i + 1) * gw // GRID_W)
            m = ((1 << (x1 - x0)) - 1) << (gw - x1)
            cells.append(round(9 * sum((r & m).bit_count() for r in rows[y0:y1]) / ((x1 - x0) * (y1 - y0))))
    return cells


class Reader:
    def __init__(self, samples=None):
        self.samples = samples if samples is not None else [(c, a, [int(x) for x in s]) for c, a, s in json.loads(SAMPLES.read_text(encoding="utf-8"))]
        self.seen = {}

    def char(self, g, height):
        gw, gh, _ = g
        if gh < 0.3 * height and gw < 0.4 * height:      # small marks
            return "-" if gw > 2 * gh else "." if gw > 0.8 * gh else ","
        if g not in self.seen:
            s, best = shape(*g), {}
            for c, aspect, t in self.samples:
                d = sum((a - b) ** 2 for a, b in zip(s, t)) + (400 * (gw / gh - aspect)) ** 2 / 100
                if d < best.get(c, 1e9):
                    best[c] = d
            order = sorted(best.items(), key=lambda x: x[1])
            sure = order and order[0][1] < 260 and (len(order) == 1 or order[1][1] > 1.5 * order[0][1])
            self.seen[g] = order[0][0] if sure else "?"
        return self.seen[g]

    def cells(self, page):
        """[(height on the page, left, right, text)] for every pictured cell on a page."""
        objects = page.get("/Resources", {}).get("/XObject")
        if not objects:
            return []
        objects, done, out = objects.get_object(), {}, []
        c = page["/Contents"].get_object()
        code = b"\n".join(x.get_object().get_data() for x in (c if isinstance(c, list) else [c])).decode("latin1")
        for m in DRAW.finditer(code):
            name = "/" + m.group(7)
            if name not in done:
                done[name] = None
                o = objects[name].get_object() if name in objects else {}
                s = o["/SMask"].get_object() if o.get("/Subtype") == "/Image" and "/SMask" in o else None
                if s is not None and o["/Width"] <= 2 and s["/BitsPerComponent"] == 1:
                    w, h = s["/Width"], s["/Height"]
                    done[name] = "".join(self.char(g, h) for g in cut_glyphs(s.get_data(), w, h))
            if done[name]:
                out.append((float(m.group(6)) + float(m.group(4)) / 2, float(m.group(5)), float(m.group(5)) + float(m.group(1)), done[name]))
        return out


def value(t):
    """A number cell -> (True, number); a dash or N/A -> (True, None); anything else -> (False, None)."""
    if re.fullmatch(r"\d{1,3}(,\d{3})+|\d+", t):
        return True, float(t.replace(",", ""))
    return t in ("-", "???", "N/A"), None


def numberlike(t):
    return "?" in t and len(t) <= 11 and 2 * sum(ch in "0123456789,." for ch in t) >= len(t)


def change_ok(t, before, after):
    """Does the printed change fit the two numbers next to it? '4.9%' or '2.2 times' (the word reads as question marks)."""
    if before is None or after is None:
        return True
    m = re.fullmatch(r"(\d+)-\?+", t)          # "10 fewer" / "5 more", used when a number is zero
    if m:
        return abs(after - before) == int(m.group(1)) or not after or not before
    if not before:
        return True
    m = re.fullmatch(r"(-?)(\d+(?:[.,]\d+)?)(%|\D.*)?", t)
    if not m:
        return False
    x = float(m.group(2).replace(",", "."))
    if m.group(3) == "%":
        return abs((after / before - 1) * 100 - (-x if m.group(1) else x)) < 0.16
    return abs(after / before - x) < 0.06


def table_rows(page_cells):
    """Rows that end in: last year | change | this month | change | last month. Returns (good, rejected)."""
    lines = []
    for top, *cell in sorted(page_cells, key=lambda c: -c[0]):
        if lines and abs(lines[-1][0] - top) < 3:
            lines[-1][1].append(cell)
        else:
            lines.append((top, [cell]))
    good, bad = [], []
    for _, cells in lines:
        t, end = [], None
        for left, right, text in sorted(cells):      # a cell can be cut into pieces that touch: "295," + "050"
            if t and left - end < 2:
                t[-1] += text
            else:
                t.append(text)
            end = right
        if len(t) < 5:
            continue
        a, c1, b, c2, c = t[-5:]
        if not ("%" in c1 + c2 or "?" in c1 + c2) or not all(re.match(r"-?\d", q) or value(q)[0] for q in (c1, c2)):
            continue
        cells3 = [value(q) for q in (a, b, c)]
        if not all(ok for ok, _ in cells3):
            if all(ok or numberlike(q) for (ok, _), q in zip(cells3, (a, b, c))):
                bad.append(t)                        # a number with a digit it doesn't know
            continue
        a, b, c = (v for _, v in cells3)
        if change_ok(c1, a, b) and change_ok(c2, c, b):
            good.append([a, b, c])
        else:
            bad.append(t)
    return good, bad


def report_rows(path, text_rows, wide_rows):
    """Every table row in a report as [last year, this month, last month], in report order. Pages whose tables are
    pictures are read here; the other pages with text_rows(page text), and once more with wide_rows, which also keeps
    rows that have other numbers in front. Returns (rows, wide rows, how many pictured rows failed)."""
    from pypdf import PdfReader
    reader, out, wide, failed = Reader(), [], [], 0
    for page in PdfReader(str(path)).pages:
        good, bad = table_rows(reader.cells(page))
        failed += len(bad)
        text = page.extract_text() or ""
        for rows, typed in ((out, text_rows(text)), (wide, wide_rows(text))):
            rows += good if len(good) >= len(typed) else typed
    return out, wide, failed
