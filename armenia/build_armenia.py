#!/usr/bin/env python3
"""Builds the data for the Armenia map (site/armenia/data/).

Kept apart from the US build on purpose: if anything here fails, the US map is not affected, and the Armenia map
keeps showing the last data that passed its checks.

Sources (all free and official):
  - State Committee of the Real Estate Cadastre (cadastre.gov.am, formerly cadastre.am): monthly market reports (PDF, Armenian). Apartment
    prices per m2 by Yerevan district and regional town, and transaction counts. Read with the pypdf library.
  - Statistical Committee of Armenia (statbank.armstat.am, PxWeb API): poverty, wages, housing space, new housing
    and population by marz; apartments by Yerevan district; inflation.
  - Central Bank of Armenia (cba.am): mortgage loans outstanding, policy rate, AMD/USD exchange rate.

Saved results live in armenia/cache/ (small JSON files kept in the repository), so each PDF is read only once.
Downloads go to .cache/armenia/ (not kept). Anything that needs attention is added to notices.txt, which the GitHub
workflow turns into an email.

Run:  python armenia/build_armenia.py            (normal run)
      python armenia/build_armenia.py --max-reports 200   (read more old reports in one go)
"""
import argparse, datetime as dt, html, io, json, os, re, shutil, sys, time, unicodedata, urllib.error, urllib.parse
import urllib.request, zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

from read_pictures import report_rows

ROOT = Path(__file__).resolve().parent            # armenia/
REPO = ROOT.parent
STATIC = ROOT / "static"
CACHE = ROOT / "cache"
DL = Path(os.environ.get("ARMENIA_DOWNLOADS") or REPO / ".cache" / "armenia")   # PDFs are deleted once read
OUT = REPO / "site" / "armenia" / "data"
NOTICES = REPO / "notices.txt"
PARSER_VERSION = 5
UA = "OpenHousingAtlas/1.0 (+https://openhousingatlas.com; free public housing data map)"
FIRST_MONTH = "2019-01"   # oldest Cadastre monthly report the build tries to read

notices = []
def notice(msg):
    print("NOTICE:", msg)
    notices.append(msg)

# ---------------------------------------------------------------- downloads
def fetch(url, data=None, headers=None, timeout=120, tries=3):
    h = {"User-Agent": UA}
    h.update(headers or {})
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=h)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (400, 401, 403, 404) or attempt == tries - 1:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == tries - 1:
                raise
        time.sleep(5 * (attempt + 1))

def load_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return default

def save_json(path, obj, pretty=False):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    txt = json.dumps(obj, ensure_ascii=False, indent=1 if pretty else None, separators=None if pretty else (",", ":"))
    path.write_text(txt, encoding="utf-8")

def month_add(ym, n):
    y, m = int(ym[:4]), int(ym[5:7])
    m += n
    while m < 1:
        m += 12; y -= 1
    while m > 12:
        m -= 12; y += 1
    return f"{y:04d}-{m:02d}"

# ---------------------------------------------------------------- names
PLACES = json.loads((STATIC / "places.json").read_text(encoding="utf-8"))

def key(s):
    """Compare Armenian (or English) names loosely: no spaces, dashes or case; old/new spelling of և."""
    s = unicodedata.normalize("NFC", s or "").lower().replace("և", "եւ")
    return re.sub(r"[\s\-‐-―_.'՚’()]", "", s)

DISTRICT_BY_KEY = {key(d["hy"]): d["id"] for d in PLACES["districts"]}
DISTRICT_BY_KEY.update({key(d["en"]): d["id"] for d in PLACES["districts"]})
DISTRICT_BY_KEY.update({key("Nor-Norq"): "nor-nork", key("Norq-Marash"): "nork-marash", key("Qanaqer-Zeytun"): "kanaker-zeytun"})
MARZ_BY_KEY = {key(m["hy"]): m["id"] for m in PLACES["marzes"]}
TOWN_BY_KEY = {key(t["hy"]): t["id"] for t in PLACES["towns"]}

def marz_from_english(text):
    t = (text or "").lower()
    if t.strip() in ("ra", "total ra", "total", "republic of armenia", "national average") or "republic" in t:
        return "armenia"
    for prefix, mid in (("yere", "yerevan"), ("arag", "aragatsotn"), ("arar", "ararat"), ("arma", "armavir"),
                        ("gegh", "gegharkunik"), ("lori", "lori"), ("kota", "kotayk"), ("shir", "shirak"),
                        ("syun", "syunik"), ("vayo", "vayots-dzor"), ("tavu", "tavush")):
        if t.strip().startswith(prefix) or f"-{prefix}" in t.replace(" ", "") or f"- {prefix}" in t:
            return mid
    return None

# ---------------------------------------------------------------- Cadastre reports
HY_MONTHS = ["հունվար", "փետրվար", "մարտ", "ապրիլ", "մայիս", "հունիս", "հուլիս", "օգոստոս", "սեպտեմբեր",
             "հոկտեմբեր", "նոյեմբեր", "դեկտեմբեր"]
# The Cadastre moved to a new website (cadastre.gov.am) in late 2026; the old cadastre.am/en/market_analysis page
# is gone. The new "Market analysis" page (Armenian only) lists every report by year. Its links are written as
# "cms-file:/<id>" inside the page's embedded data and are served as /api/assets/<id>.
LISTING_URL = "https://cadastre.gov.am/" + urllib.parse.quote("շուկայի-վերլուծություն")

def cadastre_monthly_reports():
    """Return {"YYYY-MM": pdf_url} for every monthly report on the Cadastre listing page."""
    page = fetch(LISTING_URL).decode("utf-8", "replace")
    chunks = [page]
    m = re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>', page, flags=re.S)
    if m:   # the year sections are folded, so the links are in the page's embedded data, not its HTML
        try:
            chunks += [s for s in json.loads(m.group(1)) if isinstance(s, str) and "<a" in s]
        except ValueError:
            pass
    found = {}
    links = [a for chunk in chunks for a in re.findall(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', chunk, flags=re.S)]
    for href, title in links:
        href = html.unescape(href)
        if href.startswith("cms-file:"):
            href = "/api/assets/" + href.split(":", 1)[1].strip("/")
        elif not (href.lower().endswith(".pdf") or "/api/assets/" in href):
            continue
        title = html.unescape(re.sub(r"<[^>]+>", " ", title)).strip().lower()
        if "ամս" not in title:       # "ամսվա" = "of the month"; quarterly/annual reports don't have it
            continue
        m = re.search(r"(20\d\d)\s*թ", title)
        mon = next((i + 1 for i, n in enumerate(HY_MONTHS) if n in title), None)
        if not m or not mon:
            continue
        ym = f"{m.group(1)}-{mon:02d}"
        found.setdefault(ym, urllib.parse.urljoin(LISTING_URL, href))
    return found

NUM = r"(?:\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)"
VAL = rf"(?:{NUM}|N/A|-)"
CHG = rf"(?:-?\d+(?:[.,]\d+)?\s*%|\d+(?:[.,]\d+)?\s*անգամ|N/A|-)"
NAME = r"(?P<name>[^\d%]+?(?:\(\s*Գոտի\s*\d+\s*\))?)"   # a place name, optionally "(Գոտի 3)" = price zone 3
# Most tables: same month last year | change | this month | change | previous month
ROW = re.compile(rf"^\s*{NAME}\s+(?P<a>{VAL})\s+(?P<c1>{CHG})\s+(?P<b>{VAL})\s+(?P<c2>{CHG})\s+(?P<c>{VAL})\s*$")
# Some older tables: this month | change | previous month
ROW3 = re.compile(rf"^\s*{NAME}\s+(?P<b>{VAL})\s+(?P<c2>{CHG})\s+(?P<c>{VAL})\s*$")
CAPTION = re.compile(r"^\s*Աղյուսակ\s*\d+(?:\.\d+)*\s*-\s*\d+\s*$")

def num(s):
    if s is None or s.strip() in ("N/A", "-", ""):
        return None
    return float(s.replace(",", ""))

def pdf_text(path):
    from pypdf import PdfReader   # only the Armenia build needs this library
    reader = PdfReader(str(path))
    return "\n".join((p.extract_text() or "") for p in reader.pages)

def split_tables(text):
    """Cut the report into (caption, text_before, rows) for every 'Աղյուսակ N.N-N' table."""
    lines = text.splitlines()
    caps = [i for i, ln in enumerate(lines) if CAPTION.match(ln)]
    out = []
    for n, i in enumerate(caps):
        end = caps[n + 1] if n + 1 < len(caps) else len(lines)
        rows, after = [], []
        for ln in lines[i + 1:end]:
            m = ROW.match(ln) or ROW3.match(ln)
            if m:
                rows.append({"a": None, "c1": None, **m.groupdict()})
            elif not rows:
                after.append(ln)          # the description can come right after the title
        context = " ".join(lines[max(0, i - 12):i] + after[:12])
        out.append((lines[i].strip(), context, rows))
    return out

def classify_rows(rows):
    """Count how many rows name a district / district zone / marz / town."""
    c = {"district": 0, "zone": 0, "avg": 0, "marz": 0, "town": 0}
    for r in rows:
        name = r["name"]
        base = re.sub(r"\(.*?\)", "", name).replace("միջին", "")
        k = key(base)
        if k in DISTRICT_BY_KEY:
            c["district"] += 1
            if "Գոտի" in name:
                c["zone"] += 1
            if "միջին" in name:
                c["avg"] += 1
        if k in MARZ_BY_KEY:
            c["marz"] += 1
        if k in TOWN_BY_KEY:
            c["town"] += 1
    return c

def parse_report(text):
    """Pull the tables the map needs out of one monthly report. Each value comes as
    {"cur": this month, "prev": previous month, "ly": same month last year}."""
    res = {"district_price": {}, "district_zones": {}, "town_price": {}, "district_deals": {}, "marz_deals": {},
           "district_sales": {}, "marz_sales": {}, "order": {}}
    def keep_order(table, k):
        res["order"].setdefault(table, []).append(k)
    for cap, before, rows in split_tables(text):
        if not rows:
            continue
        c = classify_rows(rows)
        b = before.replace("\n", " ")
        is_apartment = "բազմաբնակարան" in b
        is_price = ("գներ" in b or "գին" in b) and all((num(r["b"]) or 0) == 0 or (num(r["b"]) or 0) > 5000 for r in rows)
        is_sales = "առուվաճառք" in b and not is_price
        is_total = "ընդհանուր գործարքների" in b and not is_price
        if is_price and is_apartment and c["district"] >= 8 and not res["district_price"]:
            for r in rows:
                base = re.sub(r"\(.*?\)", "", r["name"]).replace("միջին", "")
                did = DISTRICT_BY_KEY.get(key(base))
                if not did:
                    continue
                vals = {"ly": num(r["a"]), "cur": num(r["b"]), "prev": num(r["c"])}
                z = re.search(r"Գոտի\s*(\d+)", r["name"])
                if z:
                    res["district_zones"].setdefault(did, {})[z.group(1)] = vals
                    keep_order("district_price", f"{did}#{z.group(1)}")
                else:
                    res["district_price"][did] = vals
                    keep_order("district_price", did)
        elif is_price and is_apartment and c["town"] >= 25 and not res["town_price"]:
            for r in rows:
                tid = TOWN_BY_KEY.get(key(r["name"]))
                if tid:
                    res["town_price"][tid] = {"ly": num(r["a"]), "cur": num(r["b"]), "prev": num(r["c"])}
                    keep_order("town_price", tid)
        elif not is_price and c["district"] >= 10 and c["zone"] == 0:
            target = "district_sales" if is_sales else "district_deals" if is_total else None
            if target and not res[target]:
                for r in rows:
                    did = DISTRICT_BY_KEY.get(key(r["name"]))
                    if did:
                        res[target][did] = {"ly": num(r["a"]), "cur": num(r["b"]), "prev": num(r["c"])}
                        keep_order(target, did)
        elif not is_price and c["marz"] >= 10:
            target = "marz_sales" if is_sales else "marz_deals" if is_total else None
            if target and not res[target]:
                for r in rows:
                    k = key(r["name"])
                    mid = MARZ_BY_KEY.get(k) or ("armenia" if k.startswith(key("Հանրապետություն")) else None)
                    if mid:
                        res[target][mid] = {"ly": num(r["a"]), "cur": num(r["b"]), "prev": num(r["c"])}
                        keep_order(target, mid)
    return res

# Rows of numbers in report order, with or without a readable place name in front. Some reports draw the Armenian
# names as pictures, so only the numbers come out; those are matched to places later (see decode_numbers).
NUMROW = re.compile(rf"^\s*(?:{NAME}\s+)?(?P<a>{VAL})\s+(?P<c1>{CHG})\s+(?P<b>{VAL})\s+(?P<c2>{CHG})\s+(?P<c>{VAL})\s*$")

def number_rows(text):
    out = []
    for ln in text.splitlines():
        m = NUMROW.match(ln)
        if m:
            out.append([num(m.group("a")), num(m.group("b")), num(m.group("c"))])   # last year, this month, last month
    return out

WIDEROW = re.compile(rf"^\s*(?:.*?\s)?(?P<a>{VAL})\s+(?P<c1>{CHG}|\d+-ով\s+\S+)\s+(?P<b>{VAL})\s+(?P<c2>{CHG}|\d+-ով\s+\S+)\s+(?P<c>{VAL})\s*$")

def wide_rows(text):
    """Like number_rows, but also rows with more numbers in front: only the last five columns are kept."""
    return [[num(m.group("a")), num(m.group("b")), num(m.group("c"))] for m in map(WIDEROW.match, text.splitlines()) if m]

# Tables by marz (11 marzes + Armenia) or by Yerevan district (12 + Yerevan) that are recognized by their numbers alone.
MARZ_ORDER = ("yerevan", "aragatsotn", "ararat", "armavir", "gegharkunik", "lori", "kotayk", "shirak", "syunik",
              "vayots-dzor", "tavush", "armenia")
DISTRICT_ORDER = ("davtashen", "erebuni", "ajapnyak", "avan", "arabkir", "kentron", "malatia-sebastia", "kanaker-zeytun",
                  "shengavit", "nor-nork", "nork-marash", "nubarashen", "yerevan")
EXTRA_TABLES = {"marz_loans": MARZ_ORDER,          # mortgages registered (table 5.4-1)
                "marz_rentals": MARZ_ORDER,        # leases registered (4.1-1)
                "marz_company_sales": MARZ_ORDER,  # property sold by companies (3.4-2, right half)
                "district_rentals": DISTRICT_ORDER}  # leases registered in Yerevan (4.2-1)

def total_blocks(rows):
    """Every run of 12 or 13 rows whose last row is the exact sum of the others in all three columns."""
    out = []
    for size in (12, 13):
        for i in range(len(rows) - size + 1):
            part = rows[i:i + size]
            if all(part[-1][c] and sum(r[c] or 0 for r in part[:-1]) == part[-1][c] for c in range(3)):
                out.append([[None if v is None else int(v) for v in r] for r in part])
    return out

def find_extra(reports):
    """{table: {month: {place: {"ly", "cur", "prev"}}}}. Every report repeats last month's and last year's numbers, so a
    table is followed from month to month, starting from the ones checked by eye in static/extra_tables.json."""
    found = {t: {} for t in EXTRA_TABLES}
    for t, months in load_json(STATIC / "extra_tables.json", {}).items():
        for ym, block in months.items():
            found[t][ym] = block
    for t, order in EXTRA_TABLES.items():
        known = {}
        def learn(ym, block):
            for col, back in ((1, 0), (2, -1), (0, -12)):
                known.setdefault(month_add(ym, back), []).append([r[col] or 0 for r in block])
        for ym, block in found[t].items():
            learn(ym, block)
        waiting, progress = [ym for ym in sorted(reports, reverse=True) if ym not in found[t]], True
        while progress:
            progress = False
            for ym in list(waiting):
                best = (0, None)
                for block in reports[ym].get("blocks", []):
                    if len(block) != len(order):
                        continue
                    for col, back in ((1, 0), (2, -1), (0, -12)):
                        for k in known.get(month_add(ym, back), []):
                            same = sum((r[col] or 0) == v for r, v in zip(block, k))
                            if same > best[0] and (block[-1][col] or 0) == k[-1]:
                                best = (same, block)
                if best[0] >= len(order) - 2:       # the total and nearly every place are the same
                    found[t][ym] = best[1]
                    learn(ym, best[1])
                    waiting.remove(ym)
                    progress = True
    # Yerevan's districts must add up to the Yerevan figure in the table by marz of the same report
    for ym, block in list(found["district_rentals"].items()):
        marz = found["marz_rentals"].get(ym)
        if not marz or marz[0][1] != block[-1][1]:
            del found["district_rentals"][ym]
    return {t: {ym: {p: {"ly": r[0], "cur": r[1], "prev": r[2]} for p, r in zip(EXTRA_TABLES[t], b)} for ym, b in m.items()} for t, m in found.items()}

TABLES = ("district_price", "town_price", "district_deals", "marz_deals", "district_sales", "marz_sales")

def table_values(res, table):
    """[(key, {"ly","cur","prev"})] in report order for one table of a decoded report."""
    out = []
    for k in res.get("order", {}).get(table, []):
        if "#" in k:
            did, z = k.split("#")
            v = res["district_zones"].get(did, {}).get(z)
        else:
            v = res[table].get(k)
        if v:
            out.append((k, v))
    return out

def align(target, column):
    """Longest common subsequence of two number lists (None never matches). Returns matched (i, j) pairs."""
    n, m = len(target), len(column)
    L = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        ti, Li, Ln = target[i], L[i], L[i + 1]
        for j in range(m - 1, -1, -1):
            Li[j] = Ln[j + 1] + 1 if ti is not None and ti == column[j] else max(Ln[j], Li[j + 1])
    pairs, i, j = [], 0, 0
    while i < n and j < m:
        if target[i] is not None and target[i] == column[j]:
            pairs.append((i, j)); i += 1; j += 1
        elif L[i + 1][j] >= L[i][j + 1]:
            i += 1
        else:
            j += 1
    return pairs

def decode_table(nums, keys, known, month):
    """Find one table inside a report's number rows. keys: the table's rows in order (from a readable report).
    known(key, month) -> value. Lines up this report's 'this month' column with known values for the month (or its
    'last month' / 'last year' column with those months), then fills the rows between matches by position."""
    best = None
    for col, offset in ((1, 0), (2, -1), (0, -12)):
        target = [known(k, month_add(month, offset)) for k in keys]
        if sum(t is not None for t in target) < 5:
            continue
        column = [r[col] for r in nums]
        pairs = align(target, column)
        size = int(len(keys) * 1.3) + 3
        if pairs and pairs[-1][1] - pairs[0][1] + 1 > size:
            # a stray equal number elsewhere in the report pulled the match apart: look for the table in one piece
            starts = sorted({max(0, j - i) for i, t in enumerate(target) if t is not None for j, v in enumerate(column) if v == t})
            hits = lambda u: sum(1 for i, t in enumerate(target) if t is not None and t in column[max(0, u + i - 3):u + i + 4])
            for u in sorted(starts, key=hits, reverse=True)[:5]:
                near = [(i, j + u) for i, j in align(target, column[u:u + size])]
                if len(near) > len(pairs) * 0.8 or len(near) >= 0.6 * len(keys):
                    pairs = near
                    break
        if best is None or len(pairs) > len(best):
            best = pairs
    if not best or len(best) < max(5, 0.6 * len(keys)):
        return None
    span = best[-1][1] - best[0][1] + 1
    if span > len(keys) * 1.3 + 3:          # matches scattered across the report: not this table
        return None
    assign = dict(best)
    for (t1, u1), (t2, u2) in zip(best, best[1:]):
        if t2 - t1 == u2 - u1:
            for k in range(1, t2 - t1):
                assign[t1 + k] = u1 + k
    return {keys[t]: {"ly": nums[u][0], "cur": nums[u][1], "prev": nums[u][2]} for t, u in assign.items()}

def fits_totals(res, table):
    """The marzes must add up to the printed Armenia total, and the districts to the printed Yerevan total."""
    kind = table.split("_")[1]
    if kind not in ("deals", "sales"):
        return True
    total = res["marz_" + kind].get("armenia" if table.startswith("marz") else "yerevan")
    parts = {k: v for k, v in res[table].items() if k != "armenia"}
    if not total or len(parts) < (11 if table.startswith("marz") else 12):
        return True                       # can't be checked
    for col in ("cur", "prev", "ly"):
        vals = [v[col] for v in parts.values()]
        if total[col] and None not in vals and abs(sum(vals) / total[col] - 1) > 0.01:
            return False
    return True

def decode_numbers(reports):
    """Give place names to reports that only have numbers, working outwards from the readable ones."""
    decoded = {ym: r for ym, r in reports.items() if r["status"] == "ok"}
    pending = sorted(ym for ym, r in reports.items() if r["status"] == "numbers" and r.get("nums"))
    known_vals = {}
    def add_known(ym, res):
        for table in TABLES:
            for k, v in table_values(res, table):
                for col, month, prio in (("cur", ym, 3), ("prev", month_add(ym, -1), 2), ("ly", month_add(ym, -12), 1)):
                    if v.get(col) is not None:
                        slot = known_vals.setdefault((table, k), {})
                        if month not in slot or slot[month][0] < prio:
                            slot[month] = (prio, v[col])
    for ym, r in decoded.items():
        add_known(ym, r)
    def templates(ym):
        named = sorted((r for r in reports.values() if r["status"] == "ok"), key=lambda r: abs(int(r["month"][:4]) * 12 + int(r["month"][5:]) - int(ym[:4]) * 12 - int(ym[5:])))
        return {t: next((r["order"][t] for r in named if r.get("order", {}).get(t)), None) for t in TABLES}
    progress = True
    while progress and pending:
        progress = False
        for ym in list(pending):
            nums = reports[ym]["nums"]
            tpl = templates(ym)
            res = {t: {} for t in TABLES}
            res.update({"district_zones": {}, "order": {}})
            for table in TABLES:
                if not tpl[table]:
                    continue
                got = decode_table(nums, tpl[table], lambda k, mo: (known_vals.get((table, k), {}).get(mo) or (None, None))[1], ym)
                if not got:
                    continue
                res["order"][table] = [k for k in tpl[table] if k in got]
                for k, v in got.items():
                    if "#" in k:
                        did, z = k.split("#")
                        res["district_zones"].setdefault(did, {})[z] = v
                    else:
                        res[table][k] = v
            for table in TABLES:
                if not fits_totals(res, table):
                    print(f"  {ym}: {table} does not add up to its printed total, left out")
                    res[table], res["order"][table] = {}, []
            if len(res["district_price"]) >= 11 and not [p for p in check_report(res) if "price" in p and "only" not in p]:
                res.update({"month": ym, "status": "decoded", "source": reports[ym]["source"]})
                decoded[ym] = res
                add_known(ym, res)
                pending.remove(ym)
                progress = True
                print(f"  {ym}: matched by numbers ({len(res['district_price'])} districts, {len(res['town_price'])} towns)")
    return decoded, pending

def check_report(res):
    """Return a list of problems; an empty list means the report passed."""
    problems = []
    dp = res["district_price"]
    if len(dp) < 11:
        problems.append(f"only {len(dp)} Yerevan district prices found")
    for did, v in dp.items():
        if v["cur"] is not None and not (50_000 <= v["cur"] <= 10_000_000):
            problems.append(f"{did} price {v['cur']} looks wrong")
    if len(res["town_price"]) < 30:
        problems.append(f"only {len(res['town_price'])} town prices found")
    for tid, v in res["town_price"].items():
        if v["cur"] is not None and not (5_000 <= v["cur"] <= 5_000_000):
            problems.append(f"{tid} price {v['cur']} looks wrong")
    return problems

CADASTRE_FILE = CACHE / "cadastre.json"     # every report read so far, one entry per month ("YYYY-MM")

def load_cadastre():
    store = load_json(CADASTRE_FILE, {})
    old = CACHE / "cadastre"                 # earlier layout: one file per month
    if old.is_dir():
        for f in old.glob("*.json"):
            r = load_json(f, None)
            if r and r["month"] not in store:
                store[r["month"]] = r
    return store

def save_cadastre(store):
    CADASTRE_FILE.parent.mkdir(parents=True, exist_ok=True)
    # one line per month keeps the file readable and the GitHub changes small
    lines = [f"{json.dumps(ym)}:{json.dumps(store[ym], ensure_ascii=False, separators=(',', ':'))}" for ym in sorted(store)]
    CADASTRE_FILE.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8")

def update_cadastre(max_reports):
    store = load_cadastre()
    try:
        reports = cadastre_monthly_reports()
    except Exception as e:
        notice(f"Armenia: could not read the Cadastre report list ({LISTING_URL}): {e}. The map keeps its saved data.")
        return
    if not reports:
        notice(f"Armenia: no monthly reports found on {LISTING_URL}. The page layout may have changed.")
        return
    print(f"Cadastre: {len(reports)} monthly reports listed, newest {max(reports)}")
    todo = []
    for ym in sorted(reports, reverse=True):     # newest first
        if ym < FIRST_MONTH:
            continue
        saved = store.get(ym)
        if saved and saved.get("parser", 0) >= PARSER_VERSION:
            continue
        todo.append(ym)
    for ym in todo[:max_reports]:
        url = reports[ym]
        pdf = DL / "pdf" / (ym + ".pdf")
        try:
            if not pdf.exists():
                pdf.parent.mkdir(parents=True, exist_ok=True)
                pdf.write_bytes(fetch(url, timeout=300))
                time.sleep(1)
            text = pdf_text(pdf)
        except Exception as e:
            print(f"  {ym}: download/read failed: {e}")
            if ym >= month_add(dt.date.today().strftime("%Y-%m"), -3):
                notice(f"Armenia: the Cadastre report for {ym} could not be downloaded or opened ({url}): {e}")
            continue
        res = parse_report(text)
        problems = check_report(res)
        nums, wide = number_rows(text), wide_rows(text)
        try:                                     # some or all tables can be pictures: read those too
            nums, wide, failed = report_rows(pdf, number_rows, wide_rows)
            if failed:
                print(f"  {ym}: {failed} pictured rows left out (their percentages don't fit their numbers)")
        except Exception as e:
            print(f"  {ym}: the pictured tables could not be read: {e}")
        pdf.unlink(missing_ok=True)
        # ok = names and numbers readable; numbers = the numbers are readable, as text or as pictures of digits, and
        # are matched to places later; unreadable = neither
        status = "ok" if not problems else "numbers" if len(nums) >= 40 else "unreadable"
        entry = {"month": ym, "source": url, "status": status, "problems": problems, "parser": PARSER_VERSION,
                 "text_chars": len(text), "blocks": total_blocks(wide), **res}
        if status == "numbers":
            entry["nums"] = nums
        store[ym] = entry
        save_cadastre(store)
        print(f"  {ym}: {status} ({len(res['district_price'])} districts, {len(res['town_price'])} towns, {len(nums)} number rows)")
        if status == "unreadable" and ym >= month_add(dt.date.today().strftime("%Y-%m"), -3):
            notice(f"Armenia: the Cadastre report for {ym} did not pass the checks ({'; '.join(problems)}). "
                   f"It may be a scanned PDF or the layout changed. The numbers can be typed into "
                   f"armenia/cache/cadastre.json (the \"{ym}\" line) by hand. Report: {url}")
    save_cadastre(store)
    if (CACHE / "cadastre").is_dir():
        shutil.rmtree(CACHE / "cadastre")    # moved into cadastre.json
    if len(todo) > max_reports:
        print(f"  ({len(todo) - max_reports} older reports left for later runs)")

def combine_cadastre():
    """Merge all saved reports into monthly series. A month's own report wins; otherwise use the
    'previous month' column of the next report, then the 'same month last year' column of a report 12 months on."""
    series = {}   # (group, id) -> {month: (priority, value)}
    zones_latest = {}
    reports = load_cadastre()
    decoded, left = decode_numbers(reports)
    meta = {"months_read": sorted(decoded), "months_unreadable": sorted(m for m in reports if m not in decoded)}
    newest = max(reports) if reports else None
    if newest and newest not in decoded:
        notice(f"Armenia: the newest Cadastre report ({newest}) could not be matched to places, so the map still shows "
               f"{max(decoded) if decoded else 'nothing'}. Report: {reports[newest].get('source')}")
    for ym in sorted(decoded):
        r = decoded[ym]
        for group in ("district_price", "town_price", "district_deals", "marz_deals", "district_sales", "marz_sales"):
            for pid, v in r.get(group, {}).items():
                s = series.setdefault((group, pid), {})
                for col, month, prio in (("cur", ym, 3), ("prev", month_add(ym, -1), 2), ("ly", month_add(ym, -12), 1)):
                    val = v.get(col)
                    if val is None:
                        continue
                    if month not in s or s[month][0] < prio:
                        s[month] = (prio, val)
        for did, zs in r.get("district_zones", {}).items():
            for z, v in zs.items():
                s = series.setdefault(("zone_price", f"{did}#{z}"), {})
                for col, month, prio in (("cur", ym, 3), ("prev", month_add(ym, -1), 2), ("ly", month_add(ym, -12), 1)):
                    if v.get(col) is not None and (month not in s or s[month][0] < prio):
                        s[month] = (prio, v[col])
            zones_latest.setdefault(did, {})
            for z, v in zs.items():
                if v.get("cur") is not None:
                    zones_latest[did][z] = (ym, v["cur"], v.get("ly"))
    for group, months in find_extra(reports).items():
        for ym, places in sorted(months.items()):
            for pid, v in places.items():
                s = series.setdefault((group, pid), {})
                for col, month, prio in (("cur", ym, 3), ("prev", month_add(ym, -1), 2), ("ly", month_add(ym, -12), 1)):
                    val = v.get(col) or 0        # a dash in these tables means none
                    if month not in s or s[month][0] < prio:
                        s[month] = (prio, val)
    out = {}
    for (group, pid), s in series.items():
        out.setdefault(group, {})[pid] = {m: round(v[1]) for m, v in sorted(s.items())}
    zones = {}
    for did, zs in zones_latest.items():
        latest = max(v[0] for v in zs.values())
        zones[did] = {"month": latest, "zones": {z: {"price": v[1], "ly": v[2]} for z, v in sorted(zs.items(), key=lambda x: int(x[0])) if v[0] == latest}}
    return out, zones, meta

# ---------------------------------------------------------------- Armstat (PxWeb API)
PX = "https://statbank.armstat.am/api/v1/en/ArmStatBank/"

PX_FOLDERS = {}

def px_newest(path):
    """Armstat puts a year in some table names and publishes the next year under a new name (PS-eu-19-2024.px became
    PS-eu-19-2025.px), so look in the table's folder and use the newest one."""
    folder, _, name = path.rpartition("/")
    m = re.fullmatch(r"(.+-)(20\d\d)\.px", name)
    if not m:
        return path
    if folder not in PX_FOLDERS:
        try:
            PX_FOLDERS[folder] = [t["id"] for t in json.loads(fetch(PX + urllib.parse.quote(folder)).decode("utf-8-sig"))]
        except Exception as e:
            print(f"Armstat folder {folder} could not be listed: {e}")
            PX_FOLDERS[folder] = []
    years = [y.group(1) for t in PX_FOLDERS[folder] if (y := re.fullmatch(re.escape(m.group(1)) + r"(20\d\d)\.px", t))]
    return f"{folder}/{m.group(1)}{max(years)}.px" if years else path

def px_meta(path):
    return json.loads(fetch(PX + urllib.parse.quote(path)).decode("utf-8-sig"))

def px_table(path, pick):
    """Download one table. pick(variable_code, value_text) -> True to keep that value.
    Returns a list of dicts {variable_code: value_text, ..., "value": number}."""
    path = px_newest(path)
    meta = px_meta(path)
    query, names = [], {}
    for v in meta["variables"]:
        keep = [code for code, text in zip(v["values"], v["valueTexts"]) if pick(v["code"], text)]
        if not keep:
            raise ValueError(f"nothing selected for {v['code']} in {path}")
        query.append({"code": v["code"], "selection": {"filter": "item", "values": keep}})
        names[v["code"]] = dict(zip(v["values"], v["valueTexts"]))
    body = json.dumps({"query": query, "response": {"format": "json"}}).encode()
    data = json.loads(fetch(PX + urllib.parse.quote(path), data=body, headers={"Content-Type": "application/json"}).decode("utf-8-sig"))
    dims = [c["code"] for c in data["columns"] if c.get("type") != "c"]
    rows = []
    for d in data["data"]:
        val = d["values"][0]
        try:
            val = float(val)
        except (TypeError, ValueError):
            continue
        row = {code: names[code].get(k, k) for code, k in zip(dims, d["key"])}
        row["value"] = val
        rows.append(row)
    return rows

def year_of(text):
    m = re.match(r"\s*(\d{4})", text)
    return m.group(1) if m else None

def by_marz_year(rows, marz_code, year_code="years"):
    out = {}
    for r in rows:
        mid = marz_from_english(r[marz_code])
        y = year_of(r[year_code])
        if mid and y:
            out.setdefault(mid, {})[y] = round(r["value"], 2)
    return out

def drop_incomplete_years(by_area, name):
    """The number of apartments hardly ever falls. When, in some year, at least a third of the places show a drop of
    more than 5% (as in Armstat's first 2025 tables, where most Yerevan districts lost 90%), that year's table is
    incomplete, so it is left out everywhere (whole country included) until Armstat corrects it."""
    years = sorted({y for v in by_area.values() for y in v})
    bad = set()
    for prev, y in zip(years, years[1:]):
        pairs = [(v[prev], v[y]) for v in by_area.values() if v.get(prev) and v.get(y) is not None]
        if pairs and sum(b < 0.95 * a for a, b in pairs) >= len(pairs) / 3:
            bad.add(y)
    if bad:
        print(f"Armstat {name}: leaving out incomplete year(s) {sorted(bad)}")
    return {k: {y: x for y, x in v.items() if y not in bad} for k, v in by_area.items()}

def fix_misprints(by_area, shares, name):
    """When the marzes don't add up to the printed Armenia total and exactly one marz also disagrees with its own
    printed share of that total, its number is a misprint: use the total minus the other marzes. (Armstat's Yerevan
    new-housing figure for 2024 is 1,313,762 sq. m; its total, share and growth figures all give about 1,009,400.)"""
    for y, total in by_area.get("armenia", {}).items():
        parts = {a: v[y] for a, v in by_area.items() if a != "armenia" and y in v}
        if not total or len(parts) < 11 or abs(sum(parts.values()) / total - 1) < 0.01:
            continue
        off = [a for a, v in parts.items() if y in shares.get(a, {}) and abs(v / total * 100 - shares[a][y]) > 2]
        if len(off) == 1:
            a = off[0]
            fixed = round(total - sum(parts.values()) + parts[a], 2)
            if abs(fixed / total * 100 - shares[a][y]) < 1:
                print(f"Armstat {name}: {a} {y} is misprinted ({parts[a]:,.0f}); using {fixed:,.0f}, which fits the total and share")
                by_area[a][y] = fixed

def update_armstat():
    """Yearly tables: refreshed at most once a week (they change once a year)."""
    saved = load_json(CACHE / "armstat.json", {})
    needed = ("poverty", "space_per_person", "new_housing_m2", "wage", "population", "house_sales", "apartment_sales",
              "district_apartments", "inflation", "cpi_index", "unemployment", "employment_rate", "spending", "new_apartments",
              "new_apartment_size", "new_buildings", "apartments_stock", "houses_stock", "housing_area", "hotels", "hotel_revenue",
              "town_apartments", "town_apartment_area", "construction_volume", "construction_cost", "population_year", "migration",
              "census_homes", "participation", "registrations", "land_sales", "home_gifts", "births", "vacancies", "econ_activity",
              "living_prices", "services", "gdp")
    # refresh weekly, or at once when a table was added since the last download
    if saved.get("fetched") and (dt.date.today() - dt.date.fromisoformat(saved["fetched"])).days < 7 and all(k in saved for k in needed) \
            and "armenia" in saved.get("wage", {}):   # (re-download once to add the national wage)
        return saved
    out = {"fetched": dt.date.today().isoformat()}
    P = "2 Population and social processes/"
    jobs = {
        "poverty": (P + "25 Households/PS-hh-11-2022.px",
                    lambda c, t: (c != "indicators" or t.strip() == "Poor population"), "marzes"),
        "space_per_person": (P + "26 Housing/261 Bnakfond/PS-hs-bn02.px",
                             lambda c, t: (c != "indicators" or t.strip() == "Total"), "marzes"),
        "new_housing_m2": ("3 Industry, Construction, trade and services/31 Construction/IC-co-1-2024.px",
                           lambda c, t: (c != "indicators" or t.strip().startswith("Total space of dwellings put in place, (sq. metres")), "marzes"),
        "wage": (P + "23 Employment and unemployment/PS-eu-19-2024.px",
                 lambda c, t: (c != "indicators" or (re.search(r"by RA Marzes and Yerevan\s*-", t) and "Sectors" not in t)
                               or t.strip().lower() == "average monthly nominal wages, amd"), "indicators"),   # + the national average
        "population": (P + "20 Census/PS-pp-1-1-2.px",
                       lambda c, t: (c not in ("settlement", "sex") or t.strip() == "Total"), "marzes"),
        # sales ("trade transactions") registered in the year, by type of property
        "house_sales": (P + "26 Housing/262 Shuka/PS-hs-rem03.px",
                        lambda c, t: (c != "type of transaction" or t.strip().startswith("Residential houses")), "marzes"),
        "apartment_sales": (P + "26 Housing/262 Shuka/PS-hs-rem03.px",
                            lambda c, t: (c != "type of transaction" or t.strip().startswith("Apartments in multi-apartment")), "marzes"),
    }
    for name, (path, pick, marz_code) in jobs.items():
        try:
            rows = px_table(path, pick)
            vals = by_marz_year(rows, marz_code)
            if name == "wage":   # the whole-country average sits in the same table under its own heading
                nat = {year_of(r["years"]): round(r["value"], 2) for r in rows
                       if r["indicators"].strip().lower() == "average monthly nominal wages, amd" and year_of(r["years"])}
                if nat:
                    vals["armenia"] = dict(sorted(nat.items()))
            if len(vals) < 10:
                raise ValueError(f"only {len(vals)} marzes found")
            if name == "new_housing_m2":
                shares = px_table(path, lambda c, t: c != "indicators" or re.match(r"Total space of dwellings put in place\s+\(in % of total\)", t.strip()))
                fix_misprints(vals, by_marz_year(shares, marz_code), name)
            out[name] = vals
            print(f"Armstat {name}: {len(vals)} areas, years {min(min(v) for v in vals.values())}-{max(max(v) for v in vals.values())}")
        except Exception as e:
            notice(f"Armenia: Armstat table '{name}' ({path}) failed: {e}. The saved copy is used.")
            if name in saved:
                out[name] = saved[name]
        time.sleep(0.5)
    # More marz data: jobs, household spending, new construction, housing stock and hotels. Each table lists the marzes
    # either as their own dimension or inside the indicator's name; the whole-country row is saved as "armenia".
    norm = lambda s: re.sub(r"\s+", " ", s).strip().lower()
    C = "3 Industry, Construction, trade and services/31 Construction/IC-co-1-2024.px"
    extra = {
        # name: (table, keep this indicator?, where the marz is, is this the whole-country row?)
        "unemployment": (P + "23 Employment and unemployment/PS-eu-1-2024.px",
                         lambda s: s.startswith("unemployed- by ra marzes") or s == "unemployment rate, total", "indicators",
                         lambda s: s == "unemployment rate, total"),
        "employment_rate": (P + "23 Employment and unemployment/PS-eu-15-2024.px",
                            lambda s: s.startswith("employment rate-by ra marzes") or s == "employment rate-total", "indicators",
                            lambda s: s == "employment rate-total"),
        "spending": (P + "25 Households/PS-hh-1-2022.px",
                     lambda s: s.startswith("per capita consumer expenditures of the household by marzes"), "indicators",
                     lambda s: s.endswith("national average")),
        "new_apartments": (C, lambda s: s == "number of apartments of operated residential buildings - total (number in units)", "marzes", None),
        "new_apartment_size": (C, lambda s: s == "average space of apartments of operated residential buildings - total (m2)", "marzes", None),
        "new_buildings": (C, lambda s: s == "number of operated residential buildings - total (number in units)", "marzes", None),
        "apartments_stock": (P + "26 Housing/261 Bnakfond/PS-hs-bn08.px", lambda s: s == "total", "marzes", None),
        "houses_stock": (P + "26 Housing/261 Bnakfond/PS-hs-bn29.px", None, "marzes", None),
        "housing_area": (P + "26 Housing/261 Bnakfond/PS-hs-bn01.px", None, "marzes", None),
        "hotels": ("4 Transport and tourism/43 Tourism/TT-tu-1-2025.px", lambda s: s.startswith("number of hotels"), "marzes", None),
        "hotel_revenue": ("4 Transport and tourism/43 Tourism/TT-tu-1-2025.px", lambda s: s.startswith("proceeds"), "marzes", None),
        "construction_volume": (C, lambda s: s.startswith("volume of constructions-total"), "marzes", None),   # mln drams
        "participation": (P + "23 Employment and unemployment/PS-eu-7-2024.px",
                          lambda s: "by ra marzes" in s or s == "labour force participation rate-total", "indicators",   # (Kotayk's label has no space before "-by")
                          lambda s: s == "labour force participation rate-total"),
    }
    for name, (path, keep, marz_code, is_nat) in extra.items():
        try:
            rows = px_table(path, lambda c, s, keep=keep: keep is None or c != "indicators" or keep(norm(s)))
            vals = by_marz_year(rows, marz_code)
            for r in rows:   # the whole-country row ("Total RA", "National average"…)
                label = norm(r[marz_code])
                if (is_nat and is_nat(label)) or label in ("total ra", "total", "republic of armenia"):
                    y = year_of(r["years"])
                    if y:
                        vals.setdefault("armenia", {})[y] = round(r["value"], 2)
            # Armstat fills the new-construction rows for the whole country only (the marz rows are empty)
            if name in ("new_apartments", "new_apartment_size", "new_buildings") and "armenia" in vals:
                vals = {"armenia": vals["armenia"]}
            elif len([k for k in vals if k != "armenia"]) < 10:
                raise ValueError(f"only {len(vals)} areas found")
            out[name] = {k: dict(sorted(v.items())) for k, v in vals.items()}
            print(f"Armstat {name}: {len(vals)} areas, years {min(min(v) for v in vals.values())}-{max(max(v) for v in vals.values())}")
        except Exception as e:
            notice(f"Armenia: Armstat table '{name}' ({path}) failed: {e}. The saved copy is used.")
            if name in saved:
                out[name] = saved[name]
        time.sleep(0.5)
    # Apartments in apartment buildings, and their total floor area, by town ("urban areas"; Armstat spells some
    # names differently from the map)
    TOWN_ALIAS = {"aktala": "akhtala", "charencavan": "charentsavan", "eghegnadzor": "yeghegnadzor", "eghvard": "yeghvard",
                  "nor-hachn": "nor hachn", "qajaran": "kajaran", "tshambarak": "chambarak", "vayq": "vayk",
                  "vagharshapat": "vagharshapat (etchmiadzin)"}
    town_by_name = {t["en"].strip().lower(): t["id"] for t in PLACES["towns"]}
    for name, table in (("town_apartments", "PS-hs-bn09.px"), ("town_apartment_area", "PS-hs-bn12.px")):
        try:
            rows = px_table(P + "26 Housing/261 Bnakfond/" + table, lambda c, s: True)
            vals = {}
            for r in rows:
                nm = r["urban areas"].strip().lower()
                tid = town_by_name.get(TOWN_ALIAS.get(nm, nm))
                y = year_of(r["years"])
                if tid and y:
                    vals.setdefault(tid, {})[y] = round(r["value"], 1)
            if len(vals) < 40:
                raise ValueError(f"only {len(vals)} towns matched")
            # The housing stock barely moves year to year; a year that drops by more than 30% (some towns' early
            # 2025 figures) is a reporting gap, not real, so it is left out.
            for tid, v in vals.items():
                ys = sorted(v)
                for a, b2 in zip(ys, ys[1:]):
                    if v.get(a) and v[b2] < 0.7 * v[a]:
                        v[b2] = None
                vals[tid] = {y: x for y, x in v.items() if x is not None}
            out[name] = {k: dict(sorted(v.items())) for k, v in vals.items()}
            print(f"Armstat {name}: {len(vals)} towns")
        except Exception as e:
            notice(f"Armenia: Armstat town table '{name}' failed: {e}. The saved copy is used.")
            if name in saved:
                out[name] = saved[name]
    # Apartments in apartment buildings by Yerevan district
    try:
        rows = px_table(P + "26 Housing/261 Bnakfond/PS-hs-bn20.px", lambda c, t: True)
        d = {}
        for r in rows:
            did = DISTRICT_BY_KEY.get(key(r["administrative regions"]))
            y = year_of(r["years"])
            if did and y:
                d.setdefault(did, {})[y] = round(r["value"])
        out["district_apartments"] = d
        print(f"Armstat district_apartments: {len(d)} districts")
    except Exception as e:
        notice(f"Armenia: Armstat apartments-by-district table failed: {e}")
        if "district_apartments" in saved:
            out["district_apartments"] = saved["district_apartments"]
    # Inflation: each month vs the same month a year earlier
    try:
        rows = px_table("1 Econnomy and finance/12 Consumer Prices/1.2.1 Monthly indicators/EF-cpi-mi3.px",
                        lambda c, t: (c != "period" or "Each month" in t))
        months = {n: i + 1 for i, n in enumerate(["January", "February", "March", "April", "May", "June", "July",
                                                  "August", "September", "October", "November", "December"])}
        cpi = {}
        for r in rows:
            mo = months.get(r["months"].strip())
            if mo and r["value"] > 0:
                cpi[f"{r['years'].strip()}-{mo:02d}"] = round(r["value"] - 100, 2)   # index (previous year = 100) -> % change
        out["inflation"] = dict(sorted(cpi.items()))
        print(f"Armstat inflation: {len(cpi)} months, latest {max(cpi)}")
    except Exception as e:
        notice(f"Armenia: Armstat inflation table failed: {e}")
        if "inflation" in saved:
            out["inflation"] = saved["inflation"]
    # Consumer price level by month (Jan 2018 = 100), chained from the month-on-month index, for prices in today's drams
    try:
        rows = px_table("1 Econnomy and finance/12 Consumer Prices/1.2.1 Monthly indicators/EF-cpi-mi1.px", lambda c, t: True)
        months = {n: i + 1 for i, n in enumerate(["January", "February", "March", "April", "May", "June", "July",
                                                  "August", "September", "October", "November", "December"])}
        mm = {}
        for r in rows:
            mo, y = months.get(r["months"].strip()), year_of(r["years"])
            if mo and y and r["value"] > 0:
                mm[f"{y}-{mo:02d}"] = r["value"]
        level, ym, v = {}, "2018-01", 100.0
        level[ym] = v
        while True:
            nxt = month_add(ym, 1)
            if nxt not in mm:
                break
            v = v * mm[nxt] / 100
            level[nxt] = round(v, 3)
            ym = nxt
        if len(level) < 24:
            raise ValueError(f"only {len(level)} months")
        out["cpi_index"] = level
        print(f"Armstat price level: {len(level)} months, latest {max(level)}")
    except Exception as e:
        notice(f"Armenia: Armstat month-on-month CPI table failed: {e}")
        if "cpi_index" in saved:
            out["cpi_index"] = saved["cpi_index"]
    # Construction prices (Armstat), each month vs the month before -> a price level, January 2010 = 100
    try:
        rows = px_table("1 Econnomy and finance/16 Producer Prices/165 CPI/EF-PP-CPI-1.px",
                        lambda c, t: c != "indicators" or t.strip() == "Construction price index")
        months = {n: i + 1 for i, n in enumerate(["January", "February", "March", "April", "May", "June", "July",
                                                  "August", "September", "October", "November", "December"])}
        mm = {}
        for r in rows:
            mo, y = months.get(r["months"].strip()), year_of(r["years"])
            if mo and y and r["value"] > 0:
                mm[f"{y}-{mo:02d}"] = r["value"]
        level, lv = {}, 100.0
        for ym in sorted(k for k in mm if k >= "2010-02"):
            lv *= mm[ym] / 100
            level[ym] = round(lv, 2)
        if len(level) < 120:
            raise ValueError(f"only {len(level)} months")
        out["construction_cost"] = {"2010-01": 100.0, **level}
        print(f"Armstat construction prices: {len(level)} months, latest {max(level)}")
    except Exception as e:
        notice(f"Armenia: Armstat construction price table failed: {e}")
        if "construction_cost" in saved:
            out["construction_cost"] = saved["construction_cost"]
    # Population at the start of each year (thousands -> people; "2022¹" = the census count, preferred) and migration
    try:
        rows = px_table(P + "28 Population/PS-pp-7-2025.px", lambda c, t: c != "indicators" or t.startswith("Total Population"))
        pop = {}
        for r in sorted(rows, key=lambda r: "¹" in r["years"]):   # the census row last, so it wins
            y = year_of(r["years"])
            if y and int(y) >= 2000:
                pop[y] = round(r["value"] * 1000)
        out["population_year"] = dict(sorted(pop.items()))
        rows = px_table(P + "28 Population/PS-pp-13-2025.px", lambda c, t: True)
        mig = {}
        for r in rows:
            t, y = r["indicators"].strip().lower(), year_of(r["years"])
            k = "arrived" if t.startswith("ra- total -arrived") else "departed" if t.startswith("ra- total- departed") else "net" if t.startswith("net migration") else None
            if k and y:
                mig.setdefault(k, {})[y] = round(r["value"])
        if not mig.get("net"):
            raise ValueError("no net migration rows")
        out["migration"] = mig
        print(f"Armstat population {max(pop)}: {pop[max(pop)]:,}; net migration {max(mig['net'])}: {mig['net'][max(mig['net'])]:,}")
    except Exception as e:
        notice(f"Armenia: Armstat population/migration tables failed: {e}")
        for k in ("population_year", "migration"):
            if k in saved:
                out[k] = saved[k]
    # Homes in the 2022 census (whole country, towns and villages): household size, water, bath, heating, ownership
    try:
        C22 = P + "20 Census/"
        homes = {}
        def census(table, keep_label):
            m = px_meta(C22 + table)
            area, item, last = (v["code"] for v in m["variables"])
            rows = px_table(C22 + table, lambda c, t: c != last or t.strip() in ("Total",))
            got = {}
            for r in rows:
                a = {"RA": "armenia", "Urban": "urban", "Rural": "rural"}.get(r[area].strip())
                if a:
                    got.setdefault(a, {})[r[item].strip()] = r["value"]
            return got
        size = census("PS-pp-7.1.px", None)
        for a, v in size.items():
            n = sum(v.get(f"{k} person", 0) * k for k in range(1, 10)) + v.get("10+ person", 0) * 10.5
            homes.setdefault(a, {})["households"] = round(v["Total"])
            homes[a]["household_size"] = round(n / v["Total"], 2)
        share = lambda v, pred: round(100 * sum(x for k, x in v.items() if pred(k)) / v["Total"], 1)
        for a, v in census("PS-pp-8.4-1.px", None).items():
            homes[a]["water_inside"] = share(v, lambda k: k.startswith("Central water supply in the housing unit"))
        for a, v in census("PS-pp-8.8-1.px", None).items():
            homes[a]["bath_inside"] = share(v, lambda k: k.startswith("Fixed bath or shower in the housing unit"))
        for a, v in census("PS-pp-8.9-1.px", None).items():
            homes[a]["heat_gas_electric"] = share(v, lambda k: k.startswith("Individual heating system running on natural gas") or k in ("Gas furnace", "Electric heater"))
            homes[a]["heat_wood"] = share(v, lambda k: "wood" in k.lower() or "biofuel" in k.lower())
            homes[a]["heat_central"] = share(v, lambda k: k == "Central heating")
            homes[a]["heat_none"] = share(v, lambda k: k == "Has no main heating")
        for a, v in census("PS-pp-8.11.px", None).items():
            homes[a]["owned"] = share(v, lambda k: k == "Owned by H/H members")
            homes[a]["rented_other"] = share(v, lambda k: k == "Other person/s")
        out["census_homes"] = homes
        print(f"Armstat 2022 census homes: {homes.get('armenia')}")
    except Exception as e:
        notice(f"Armenia: Armstat census housing tables failed: {e}")
        if "census_homes" in saved:
            out["census_homes"] = saved["census_homes"]
    # Property registrations at the Cadastre (Armstat, yearly): rentals, mortgages (pledges), inheritance… for the
    # whole country; by marz, land sales and homes given as gifts
    try:
        S = P + "26 Housing/262 Shuka/"
        reg = {}
        for r in px_table(S + "PS-hs-rem01.px", lambda c, t: True):
            k = {"alienation": "alienation", "rent": "rent", "pledge": "pledge", "inheritance": "inheritance", "total": "total"}.get(r["indicators"].strip().lower())
            y = year_of(r["years"])
            if k and y:
                reg.setdefault(k, {})[y] = round(r["value"])
        if not reg.get("rent"):
            raise ValueError("no rent rows")
        out["registrations"] = reg
        def by_type(table, types):
            vals = {}
            for r in px_table(S + table, lambda c, t: c != "type of transaction" or t.strip() in types):
                label = r["marzes"].strip()
                mid = "armenia" if label.lower() == "total ra" else marz_from_english(label)
                y = year_of(r["years"])
                if mid and y:
                    vals.setdefault(mid, {})[y] = vals.get(mid, {}).get(y, 0) + round(r["value"])
            if len(vals) < 12:
                raise ValueError(f"only {len(vals)} areas in {table}")
            return {k: dict(sorted(v.items())) for k, v in vals.items()}
        out["land_sales"] = by_type("PS-hs-rem03.px", ("Lands (including agricultural purposes)",))
        out["home_gifts"] = by_type("PS-hs-rem04.px", ("Apartments in multi-apartment buildings", "Residential houses (apartments)"))
        print(f"Armstat registrations {max(reg['rent'])}: rentals {reg['rent'][max(reg['rent'])]:,}, mortgages {reg['pledge'][max(reg['pledge'])]:,}")
    except Exception as e:
        notice(f"Armenia: Armstat real-estate registration tables failed: {e}")
        for k in ("registrations", "land_sales", "home_gifts"):
            if k in saved:
                out[k] = saved[k]
    # Births and natural increase (whole country), job vacancies, and the monthly economic activity index
    try:
        b_ = {}
        for r in px_table(P + "28 Population/PS-pp-5-2025.px", lambda c, t: (c != "urban/rural distridution" or t.strip() == "Total Population")
                          and (c != "indicators" or t.startswith("Births, total") or t.startswith("Natural increase, total"))):
            y = year_of(r["years"])
            if y:
                b_.setdefault("births" if r["indicators"].startswith("Births") else "natural_increase", {})[y] = round(r["value"])
        out["births"] = b_
        v_ = {}
        for r in px_table(P + "23 Employment and unemployment/PS-eu-21-2024.px",
                          lambda c, t: c != "indicators" or t.startswith("Number of job vacancies -Total") or t.startswith("Job vacancies ratio on the number of jobs - Total")):
            y = year_of(r["years"])
            if y:
                if r["indicators"].startswith("Number"):
                    v_.setdefault("count", {})[y] = round(r["value"] * 1000)
                else:
                    v_.setdefault("ratio", {})[y] = r["value"]
        out["vacancies"] = v_
        months = {n: i + 1 for i, n in enumerate(["January", "February", "March", "April", "May", "June", "July",
                                                  "August", "September", "October", "November", "December"])}
        ea = {}
        for r in px_table("1 Econnomy and finance/15 National Accounts/EF-NA-01.px",
                          lambda c, t: c != "indicators" or t.startswith("To the same month of previous year")):
            mo, y = months.get(r["months"].strip()), year_of(r["years"])
            if mo and y:
                ea[f"{y}-{mo:02d}"] = round(r["value"] - 100, 2) if r["value"] > 50 else r["value"]   # (index, previous year = 100)
        out["econ_activity"] = dict(sorted(ea.items()))
        print(f"Armstat births {max(b_['births'])}: {b_['births'][max(b_['births'])]:,}; vacancies {max(v_['count'])}: {v_['count'][max(v_['count'])]:,}; activity latest {max(ea)}: {ea[max(ea)]}%")
    except Exception as e:
        notice(f"Armenia: Armstat births/vacancies/economic activity tables failed: {e}")
        for k in ("births", "vacancies", "econ_activity"):
            if k in saved:
                out[k] = saved[k]
    # Average prices paid in the year, whole country (drams; Armstat's consumer-price survey): electricity per kWh,
    # natural gas per m³, drinking water per m³; and the rent part of the consumer price index (% change on the year
    # before). (Armstat's "average rent per m²" is the regulated rent of state-owned flats, 17 ֏ for decades, so it
    # is left out.)
    try:
        items = {"Electricity supply (kWt/hour)": "electricity", "Natural gas (m3)": "gas", "Drinking water (m3)": "water"}
        lp = {}
        for r in px_table("1 Econnomy and finance/12 Consumer Prices/1.2.4 Average annual prices/EF-CPI-av.px",
                          lambda c, t: c != "items" or t.strip() in items):
            y = year_of(r.get("year") or r.get("years") or "")
            if y and r["value"] > 0:
                lp.setdefault(items[r["items"].strip()], {})[y] = round(r["value"], 2)
        if len(lp) < 3:
            raise ValueError(f"only {sorted(lp)} found")
        for r in px_table("1 Econnomy and finance/12 Consumer Prices/1.2.2 Annual indicators/EF-cpi-ai2.px",
                          lambda c, t: c != "name of group" or t.startswith("04.1.1")):
            y = year_of(r["years"])
            if y:
                lp.setdefault("rent_yoy", {})[y] = round(r["value"] - 100, 1)
        out["living_prices"] = {k: dict(sorted(v.items())) for k, v in lp.items()}
        print(f"Armstat electricity {max(lp['electricity'])}: {lp['electricity'][max(lp['electricity'])]} AMD/kWh; rent change {lp.get('rent_yoy', {})}")
    except Exception as e:
        notice(f"Armenia: Armstat average rent/utility prices failed: {e}")
        if "living_prices" in saved:
            out["living_prices"] = saved["living_prices"]
    # Gross domestic product of each year, million drams at that year's prices (for the velocity of money)
    try:
        gdp = {}
        for r in px_table("1 Econnomy and finance/15 National Accounts/151 SNA 2008/1511 Annual data/EF-NA-08A.px", lambda c, t: True):
            y = year_of(r["years"])
            if y and r["value"] > 0 and any(str(v).strip() == "GDP, mil. drams" for v in r.values()):
                gdp[y] = round(r["value"], 1)
        if len(gdp) < 10:
            raise ValueError(f"only {len(gdp)} years found")
        out["gdp"] = dict(sorted(gdp.items()))
        print(f"Armstat GDP {max(gdp)}: {gdp[max(gdp)] / 1000:,.0f} bn AMD")
    except Exception as e:
        notice(f"Armenia: Armstat GDP table failed: {e}")
        if "gdp" in saved:
            out["gdp"] = saved["gdp"]
    # Schools, kindergartens, hospital beds and doctors by marz (Armstat, yearly), and each marz's population worked
    # out from its pensioners (number ÷ pensioners per 1,000 people), since Armstat has no yearly population by marz
    try:
        def marz_ind(path, keep, code="indicators", need=12):
            vals = {}
            for r in px_table(path, lambda c, t: c not in (code, "type of pension") or t.strip() in keep):
                label = r["marzes"].strip()
                mid = "armenia" if label.lower() == "total ra" else marz_from_english(label)
                y = year_of(r["years"])
                if mid and y:
                    vals.setdefault(mid, {})[y] = vals.get(mid, {}).get(y, 0) + r["value"]
            if len(vals) < need:
                raise ValueError(f"only {len(vals)} areas in {path}")
            return vals
        E = P + "22 Education/"
        H = P + "24 Social issues/"
        st = marz_ind(E + "222 General education institutions/ps-ed-gei01.px", ("Number of schools, total",))
        ns = marz_ind(E + "222 General education institutions/ps-ed-gei02.px", ("Number of schools, total",), need=1)   # (private: not in every marz)
        kp = marz_ind(E + "221 Preschool institutions/PS-ed-pi01.px", ("Number of places in institutions",))
        kn = marz_ind(E + "221 Preschool institutions/PS-ed-pi02.px", ("Number of places in institutions",), need=1)
        beds = marz_ind(H + "2401-si-hms/ps-si-hms33.px", ("Number of hospital beds",))
        docs = marz_ind(H + "2401-si-hms/ps-si-hms33.px", ("Number of physicians",))
        pens = marz_ind(H + "2405-si-pasp/ps-si-pasp01.px", ("Number of pensioners, total", "Total"))
        per = {}
        for r in px_table(H + "2405-si-pasp/ps-si-pasp02.px", lambda c, t: True):
            label = r["marzes"].strip()
            mid = "armenia" if label.lower() == "total ra" else marz_from_english(label)
            y = year_of(r["years"])
            if mid and y and r["value"] > 0:
                per.setdefault(mid, {})[y] = r["value"]
        add = lambda a, b: {m: {y: round(a[m].get(y, 0) + b.get(m, {}).get(y, 0)) for y in a[m]} for m in a}
        pop = {m: {y: round(pens[m][y] / per[m][y] * 1000) for y in pens[m] if per.get(m, {}).get(y)} for m in pens}
        out["services"] = {m: {"schools": add(st, ns)[m], "kinder_places": add(kp, kn)[m],
                               "beds": {y: round(v) for y, v in beds.get(m, {}).items()},
                               "doctors": {y: round(v) for y, v in docs.get(m, {}).items()},
                               "population": pop.get(m, {})} for m in st}
        a = out["services"]["armenia"]
        print(f"Armstat services {max(a['beds'])}: {a['schools'][max(a['schools'])]:,} schools, {a['beds'][max(a['beds'])]:,} hospital beds; "
              f"population (from pensioners) {max(a['population'])}: {a['population'][max(a['population'])]:,}")
    except Exception as e:
        notice(f"Armenia: Armstat schools/health tables failed: {e}")
        if "services" in saved:
            out["services"] = saved["services"]
    for k in ("apartments_stock", "district_apartments", "town_apartments", "town_apartment_area"):
        if k in out:
            out[k] = drop_incomplete_years(out[k], k)
    save_json(CACHE / "armstat.json", out, pretty=True)
    return out

def us_cpi_index():
    """US consumer price level by month (BLS CPI-U), for prices in today's dollars. The US map's build saves it in
    data_cache/cpi_index.json just before this script runs; FRED is the backup."""
    try:
        idx = load_json(REPO / "data_cache" / "cpi_index.json", {})
        if len(idx) > 100:
            return {k: v for k, v in idx.items() if k >= "2017-01"}
        data = fetch("https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS").decode("utf-8")
        out = {}
        for line in data.splitlines()[1:]:
            d, _, val = line.partition(",")
            try:
                if d[:7] >= "2017-01":
                    out[d[:7]] = float(val)
            except ValueError:
                pass
        return out
    except Exception as e:
        notice(f"Armenia: US CPI for today's-dollar prices failed: {e}")
        return {}

# ---------------------------------------------------------------- Central Bank of Armenia
CBA_STAT = "http://old.cba.am/stat/stat_data_eng/"

def xlsx_rows(data, sheet_name=None):
    """Minimal .xlsx reader (standard library only): returns the rows of one sheet as lists of values."""
    z = zipfile.ZipFile(io.BytesIO(data))
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", ns):
            shared.append("".join(t.text or "" for t in si.iter("{%s}t" % ns["m"])))
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    rel_target = {r.get("Id"): r.get("Target") for r in rels}
    sheets = [(s.get("name"), rel_target[s.get("{%s}id" % ns["r"])]) for s in wb.find("m:sheets", ns)]
    name, target = next(((n, t) for n, t in sheets if n == sheet_name), sheets[0])
    target = target.lstrip("/")
    target = target if target.startswith("xl/") else "xl/" + target
    rows = []
    for row in ET.fromstring(z.read(target)).iter("{%s}row" % ns["m"]):
        cells = {}
        for c in row.findall("m:c", ns):
            ref = c.get("r")
            col = 0
            for ch in re.match(r"[A-Z]+", ref).group(0):
                col = col * 26 + (ord(ch) - 64)
            v = c.find("m:v", ns)
            t = c.get("t")
            if t == "s" and v is not None:
                val = shared[int(v.text)]
            elif t == "inlineStr":
                val = "".join(x.text or "" for x in c.iter("{%s}t" % ns["m"]))
            elif v is not None:
                try:
                    val = float(v.text)
                except ValueError:
                    val = v.text
            else:
                val = None
            cells[col - 1] = val
        if cells:
            rows.append([cells.get(i) for i in range(max(cells) + 1)])
        else:
            rows.append([])
    return rows

EN_MON = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}

def header_month(v):
    if isinstance(v, float) and 20000 < v < 80000:      # Excel date number
        d = dt.date(1899, 12, 30) + dt.timedelta(days=int(v))
        return d.strftime("%Y-%m")
    if isinstance(v, str):
        m = re.match(r"\s*([A-Za-z]{3})[a-z]*[-\s']*(\d{2,4})", v)
        if m and m.group(1).lower() in EN_MON:
            y = int(m.group(2))
            y = y + 2000 if y < 100 else y
            return f"{y:04d}-{EN_MON[m.group(1).lower()]:02d}"
    return None

# ---- Mortgage interest rates (new mortgage loans to households, % a year) ----
# The CBA's monthly statistical bulletin has a line "Mortgage loans of households" (Armenian: "Ֆիզիկական անձանց
# հիպոտեկային վարկեր") with the rate in drams and in US dollars for the latest 9-13 months. English editions run to
# 2022, Armenian ones after that. There is no separate euro mortgage rate; for euros the closest official figure is
# the rate on new household loans of over 5 years in euros (CBA file 14, from 2018).
ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"]

def bulletin_urls(y, m):
    r, base = ROMAN[m - 1], "https://www.cba.am/file_manager/"
    return [f"{base}Statistical%20overview/Statistical_overview_{r}.{y}.pdf",
            f"{base}Statistical%20overview/Statistical_Overview_{r}.{y}_eng.pdf",
            f"{base}Statistics/Statistical-overview-en/Statistical-Overview-{r}.{y}-en.pdf"]

def rate_numbers(line):
    """The rates on one table line. PDF text sometimes splits a number ("1 1.3", "9 .6", "7. 8"); those are joined."""
    line = line.replace("․", ".").replace(",", ".")      # some issues write the decimal point as "․" (Armenian)
    toks = re.findall(r"\d+\.?\d*|\.\d+", line)
    out, i = [], 0
    while i < len(toks):
        t = toks[i]
        if i + 1 < len(toks) and ((len(t) == 1 and "." in toks[i + 1] and not toks[i + 1].startswith(".") and len(toks[i + 1].split(".")[0]) == 1)
                                  or toks[i + 1].startswith(".") or t.endswith(".")):
            t, i = t + toks[i + 1], i + 1
        i += 1
        try:
            v = float(t)
        except ValueError:
            continue
        if 2 <= v <= 40:
            out.append(v)
    return out

def parse_mortgage_rates(text, issue_ym):
    """{"amd": {month: rate}, "usd": {...}} from one bulletin (the last value is the issue month)."""
    lines = text.splitlines()
    for i, ln in enumerate(lines):
        if not re.search(r"Mortgage loans of households|անձանց\s+հիպոտեկային\s+վարկեր", ln):
            continue
        got = {}
        for ln2 in lines[i + 1:i + 5]:
            m = re.match(r"\s*(AMD|USD|ՀՀ\s*դրամով|ԱՄՆ\s*դոլարով)(.*)", ln2)
            if m:
                cur = "amd" if m.group(1) in ("AMD",) or "դրամ" in m.group(1) else "usd"
                vals = rate_numbers(m.group(2))
                if len(vals) >= 5:
                    got[cur] = {month_add(issue_ym, k - len(vals) + 1): v for k, v in enumerate(vals)}
        if got.get("amd"):
            return got
    return None

def update_mortgage_rates(saved, max_downloads=60):
    rates = saved.get("mortgage_rate", {"amd": {}, "usd": {}})
    tried = set(saved.get("bulletins_tried", []))
    this = dt.date.today().strftime("%Y-%m")
    # every third month from mid-2011 (each issue covers 9-13 months); the last 4 months are always checked again
    want = []
    ym = "2011-06"
    while ym <= this:
        want.append(ym)
        ym = month_add(ym, 3)
    want += [month_add(this, -k) for k in range(1, 5)]
    downloads, written = 0, set()
    try:
        from pypdf import PdfReader  # noqa: F401
    except ImportError:
        notice("Armenia: pypdf is missing, so the mortgage-rate bulletins were not read.")
        return rates, sorted(tried)
    for ym in sorted(set(want), reverse=True):
        recent = ym >= month_add(this, -4)
        if (ym in tried and not recent) or downloads >= max_downloads:
            continue
        y, m = int(ym[:4]), int(ym[5:])
        for url in bulletin_urls(y, m):
            pdf = DL / "cba" / f"bulletin_{ym}.pdf"
            try:
                pdf.parent.mkdir(parents=True, exist_ok=True)
                pdf.write_bytes(fetch(url, timeout=300, tries=1))
            except Exception:
                continue
            downloads += 1
            try:
                got = parse_mortgage_rates(pdf_text(pdf), ym)
            except Exception as e:
                got = None
                print(f"  bulletin {ym}: could not read ({e})")
            pdf.unlink(missing_ok=True)
            if got:
                # issues are read newest first, so the first figure for a month in this run is the latest
                # (revised) one; figures saved by earlier runs are replaced
                for cur, s in got.items():
                    for k, v in s.items():
                        if (cur, k) not in written:
                            rates.setdefault(cur, {})[k] = v
                            written.add((cur, k))
                print(f"  bulletin {ym}: mortgage rates for {len(got['amd'])} months")
            else:
                print(f"  bulletin {ym}: no mortgage-rate table found")
            break
        if not recent:
            tried.add(ym)
        time.sleep(0.5)
    rates = {cur: dict(sorted(s.items())) for cur, s in rates.items()}
    return rates, sorted(tried)

def euro_longterm_rates():
    """New household loans of over 5 years in euros (CBA file 14): average rate per month. Also AMD and USD."""
    rows = xlsx_rows(fetch(CBA_STAT + "14_Deposit_and_lending_rates_eng.xlsx"))
    over5 = 1 + 7 * 5      # maturity buckets of 5 columns (sum, min, average, max, stdev); "Over 5 year" is the 8th
    month = section = sector = None
    out = {}
    for r in rows:
        if not r:
            continue
        c0, c1 = r[0], (r[1] if len(r) > 1 else None)
        if c0 in (None, "") and isinstance(c1, float) and 20000 < c1 < 80000:
            month = header_month(c1)
        elif isinstance(c0, str):
            s = c0.strip()
            if s in ("Loans", "Deposits"):
                section = s
            elif s in ("Households", "Non Financial Corporations"):
                sector = s
            elif s in ("AMD", "USD", "EUR") and section == "Loans" and sector == "Households" and month and len(r) > over5 + 2:
                vol, avg = r[over5], r[over5 + 2]
                if isinstance(avg, float) and isinstance(vol, float) and vol > 0:
                    out.setdefault(s.lower(), {})[month] = round(avg, 2)
    return out

RPPI_URL = "https://www.cba.am/en/statistics/residential-property-price-index/277/export-all/"
# Columns of the CBA price index file -> our keys. The Yerevan areas group the districts like this (CBA RPPI
# methodology, Appendix A): Center = Kentron; North = Arabkir, Davtashen, Kanaker-Zeytun; East = Avan, Nor Nork,
# Nork-Marash; South = Erebuni, Nubarashen, Shengavit; West = Ajapnyak, Malatia-Sebastia.
RPPI_COLS = [("residential property price index, armenia", "all"), ("apartments, armenia", "apt"),
             ("apartments, yerevan-center", "center"), ("apartments, yerevan-east", "east"),
             ("apartments, yerevan-north", "north"), ("apartments, yerevan-south", "south"),
             ("apartments, yerevan-west", "west"), ("apartments, outside yerevan", "outside"),
             ("apartments, yerevan", "yerevan"), ("individual houses, armenia", "houses")]

def update_rppi():
    """The Central Bank's quarterly residential property price index: the index (2018 = 100) and the change from
    the same quarter a year earlier, for Armenia, apartments (Yerevan, its 5 areas, outside Yerevan) and houses.
    Quarters are keyed by their last month ("2026-06" = Q2 2026)."""
    data = fetch(RPPI_URL)
    out = {}
    for sheet, key in (("base index, quarter", "index"), ("compared  to the same period of", "yoy")):
        rows = xlsx_rows(data, sheet)
        head = next(r for r in rows if r and isinstance(r[0], str) and r[0].strip().lower() == "indicators")
        cols = {}
        for i, h in enumerate(head):
            h = re.sub(r"\s+", " ", str(h or "")).lower().replace("index for ", "")
            for label, k in RPPI_COLS:   # longest labels first where they overlap ("yerevan-center" before "yerevan")
                if h.startswith(label) and k not in cols.values():
                    cols[i] = k
                    break
        if len(set(cols.values())) < len(RPPI_COLS):
            raise ValueError(f"{sheet}: found columns {sorted(set(cols.values()))}")
        series = {k: {} for _, k in RPPI_COLS}
        for r in rows:
            m = re.match(r"(\d{4})-(\d{2})-\d{2}", str(r[0] if r else ""))
            if not m:
                continue
            for i, k in cols.items():
                v = r[i] if i < len(r) else None
                if isinstance(v, str):
                    try:
                        v = float(v)
                    except ValueError:
                        v = None
                if isinstance(v, (int, float)):
                    series[k][f"{m.group(1)}-{m.group(2)}"] = round(v, 2)
        if len(series["yerevan"]) < 8:
            raise ValueError(f"{sheet}: only {len(series['yerevan'])} quarters")
        out[key] = series
    return out

CBA_EXT = "https://www.cba.am/file_manager/Statistics_reports/ExtSector/"
MONTH_NO = {n: i + 1 for i, n in enumerate(["january", "february", "march", "april", "may", "june", "july", "august",
                                            "september", "october", "november", "december"])}

def monthly_blocks(rows):
    """The CBA's money-transfer sheets: a row of years, a row of month names, then for each month six columns
    (inflow, outflow, net inflow, then the same "of which" through fast money-transfer systems or non-commercial).
    Returns {column of the month's first value: "YYYY-MM"}. Revised months carry a footnote mark ("April *")."""
    name = lambda v: re.sub(r"[^a-z]", "", v.lower()) if isinstance(v, str) else ""
    mi = next(i for i, r in enumerate(rows) if sum(1 for v in r if name(v) in MONTH_NO) >= 6)
    years, months = rows[mi - 1], rows[mi]
    cols, year = {}, None
    for c, v in enumerate(months):
        y = years[c] if c < len(years) else None
        if isinstance(y, float) and 2000 < y < 2100:
            year = int(y)
        if name(v) in MONTH_NO and year:
            cols[c] = f"{year}-{MONTH_NO[name(v)]:02d}"
    return mi, cols

def update_remittances():
    num = lambda v: v if isinstance(v, float) else None
    # whole country, by sending country
    rows = xlsx_rows(fetch(CBA_EXT + urllib.parse.quote("5_Money_transfers_of_individuals_by_countries-eng.xlsx")), "monthly in USD")
    mi, cols = monthly_blocks(rows)
    nat = {"in": {}, "out": {}, "net": {}, "russia": {}, "usa": {}}
    for r in rows[mi + 1:]:
        label = str((r[0] if r else "") or "").strip().lower()
        key = "total" if label == "total" else "russia" if label.startswith("russia") else "usa" if label in ("usa", "united states") else None
        if not key:
            continue
        for c, ym in cols.items():
            vin, vout = num(r[c]) if c < len(r) else None, num(r[c + 1]) if c + 1 < len(r) else None
            if vin is None:
                continue
            if key == "total":
                nat["in"][ym] = round(vin / 1000, 2)
                if vout is not None:
                    nat["out"][ym] = round(vout / 1000, 2)
                    nat["net"][ym] = round((vin - vout) / 1000, 2)
            else:
                nat[key][ym] = round(vin / 1000, 2)
    if len(nat["in"]) < 60:
        raise ValueError(f"only {len(nat['in'])} months in the by-country file")
    # by marz: all transfers, and the part sent through fast money-transfer systems (closest to family remittances)
    rows = xlsx_rows(fetch(CBA_EXT + urllib.parse.quote("Statistics of individual transfers by region_eng.xlsx")), "monthly (in USD)")
    mi, cols = monthly_blocks(rows)
    marz = {}
    for r in rows[mi + 1:]:
        label = re.sub(r"^\d+\.", "", str((r[0] if r else "") or "")).strip()
        mid = "armenia" if label.lower() == "total" else marz_from_english(label)
        if not mid:
            continue
        for c, ym in cols.items():
            v = [num(r[c + j]) if c + j < len(r) else None for j in range(6)]
            if v[0] is None:
                continue
            d = marz.setdefault(mid, {"in": {}, "net": {}, "fast_in": {}})
            d["in"][ym] = round(v[0] / 1000, 3)
            if v[2] is not None:
                d["net"][ym] = round(v[2] / 1000, 3)
            if v[3] is not None:
                d["fast_in"][ym] = round(v[3] / 1000, 3)
    if len([k for k in marz if k != "armenia"]) < 11:
        raise ValueError(f"only {len(marz)} areas in the by-region file")
    return nat, marz

def update_cba():
    saved = load_json(CACHE / "cba.json", {})
    out = dict(saved)
    # Mortgage loans outstanding (commercial banks, end of month, million AMD): AMD, foreign currency, total
    try:
        rows = xlsx_rows(fetch(CBA_STAT + "7_loans%20by%20branches_eng.xlsx"), "branches")
        header, blocks = None, []
        for r in rows:
            label = r[0].strip().lower() if r and isinstance(r[0], str) else ""
            if label.startswith("mortgage") and header:
                blocks.append({header[i]: round(v, 1) for i, v in enumerate(r) if i and i < len(header) and header[i] and isinstance(v, float)})
            elif r and not label and sum(1 for v in r[1:] if header_month(v)) > 24:   # the row of month headings
                header = [header_month(v) for v in r]
        if len(blocks) != 3:
            raise ValueError(f"expected 3 mortgage rows (AMD, FX, total), found {len(blocks)}")
        amd, fx, total = blocks
        out["mortgage"] = {m: {"amd": amd.get(m), "fx": fx.get(m), "total": total[m]} for m in sorted(total) if total[m]}
        print(f"CBA mortgages: {len(out['mortgage'])} months, latest {max(out['mortgage'])}")
    except Exception as e:
        notice(f"Armenia: CBA mortgage file failed: {e}")
    # Mortgage interest rates (drams and US dollars) and the euro long-term household loan rate
    try:
        out["mortgage_rate"], out["bulletins_tried"] = update_mortgage_rates(saved)
        print(f"CBA mortgage rates: {len(out['mortgage_rate'].get('amd', {}))} months, latest {max(out['mortgage_rate'].get('amd') or {'-': 0})}")
    except Exception as e:
        notice(f"Armenia: CBA mortgage-rate bulletins failed: {e}")
    try:
        out["longterm_rate"] = euro_longterm_rates()
        print(f"CBA long-term household loan rates (AMD/USD/EUR): {len(out['longterm_rate'].get('eur', {}))} months")
    except Exception as e:
        notice(f"Armenia: CBA long-term loan rates failed: {e}")
    # Money supply (monetary aggregates, end of month, million AMD): M2 = money in drams (currency + dram deposits)
    try:
        rows = xlsx_rows(fetch("https://www.cba.am/en/statistics/monetary-aggregates/50/export-all/"))
        head = next(r for r in rows if r and str(r[0]).strip().lower() == "indicators")
        col = {re.sub(r"\s+", " ", str(h)).split(" mln")[0].strip().lower(): i for i, h in enumerate(head)}
        money = {}
        for r in rows:
            m = re.match(r"(\d{4})-(\d{2})-\d{2}", str(r[0] if r else ""))
            if not m:
                continue
            rec = {}
            for k in ("m2", "m2x"):
                try:
                    rec[k] = round(float(r[col[k]]), 1)
                except (KeyError, TypeError, ValueError, IndexError):
                    pass
            if rec.get("m2"):
                money[f"{m.group(1)}-{m.group(2)}"] = rec
        if len(money) < 60:
            raise ValueError(f"only {len(money)} months")
        out["money"] = dict(sorted(money.items()))
        print(f"CBA money supply: {len(money)} months, latest {max(money)}")
    except Exception as e:
        notice(f"Armenia: CBA monetary aggregates failed: {e}")
    # Residential property price index (quarterly since 2018, from the Cadastre's sale records)
    try:
        out["rppi"] = update_rppi()
        print(f"CBA price index: {len(out['rppi']['index'].get('yerevan', {}))} quarters, latest {max(out['rppi']['index']['yerevan'])}")
    except Exception as e:
        notice(f"Armenia: CBA residential property price index failed: {e}")
    # Policy (refinancing) rate history
    try:
        rows = xlsx_rows(fetch(CBA_STAT + "8_policy_rates_eng.xlsx"))
        changes = []
        for r in rows:
            if r and isinstance(r[0], str) and isinstance(r[1] if len(r) > 1 else None, float):
                m = re.match(r"\s*(\d{2})\.(\d{2})\.(\d{4})", r[0])
                if m:
                    changes.append([f"{m.group(3)}-{m.group(2)}-{m.group(1)}", r[1]])
        if len(changes) < 20:
            raise ValueError("too few rows")
        out["policy_rate"] = sorted(changes)
        print(f"CBA policy rate: {len(changes)} changes, latest {changes[-1]}")
    except Exception as e:
        notice(f"Armenia: CBA policy-rate file failed: {e}")
    # Money sent to and from abroad by individuals through Armenian banks (thousand USD -> million USD, by month):
    # the whole country (and from Russia and the USA), from 2013; and by marz, from 2024
    try:
        out["remit"], out["remit_marz"] = update_remittances()
        print(f"CBA money transfers: {len(out['remit']['in'])} months, latest {max(out['remit']['in'])}; by marz {len(out['remit_marz'])} areas")
    except Exception as e:
        notice(f"Armenia: CBA money-transfer files failed: {e}")
    # Interest rates on new bank deposits (% a year, by month): up to 1 year and over 1 year, in drams and dollars
    try:
        rows = xlsx_rows(fetch("https://www.cba.am/file_manager/Statistics_reports/mfs/11_Deposit_rates_eng.xlsx"))
        head = next(r for r in rows if r and len(r) > 15 and isinstance(r[1], str) and r[1].startswith("Average deposit rate"))
        over = next(i for i, h in enumerate(head) if isinstance(h, str) and h.strip().lower().startswith("over 1 year"))
        dep = {"amd": {}, "usd": {}, "amd_long": {}, "usd_long": {}}
        for r in rows:
            if not r or not isinstance(r[0], float) or r[0] < 30000:
                continue
            ym = (dt.date(1899, 12, 30) + dt.timedelta(days=int(r[0]) - 1)).strftime("%Y-%m")   # (dates are month ends)
            for k, c in (("amd", 1), ("usd", 2), ("amd_long", over), ("usd_long", over + 1)):
                if c < len(r) and isinstance(r[c], float):
                    dep[k][ym] = round(r[c], 2)
        if len(dep["amd"]) < 120:
            raise ValueError(f"only {len(dep['amd'])} months")
        out["deposit_rate"] = dep
        print(f"CBA deposit rates: {len(dep['amd'])} months, latest {max(dep['amd'])}: {dep['amd'][max(dep['amd'])]}% in drams")
    except Exception as e:
        notice(f"Armenia: CBA deposit-rate file failed: {e}")
    # AMD per USD, EUR and RUB, monthly average of the official daily rate (web service built for websites)
    rates_saved = {c: dict(saved.get(c, {})) for c in ("usd", "eur", "rub")}
    this_month = dt.date.today().strftime("%Y-%m")
    start = "2018-01"
    ym = start
    fetched = 0
    while ym <= this_month:
        if any(ym not in rates_saved[c] for c in rates_saved) or ym >= month_add(this_month, -1):
            y, m = int(ym[:4]), int(ym[5:])
            last = (dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1))
            body = f"""<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
<soap:Body><ExchangeRatesByDateRangeByISO xmlns="http://www.cba.am/"><ISOCodes>USD,EUR,RUB</ISOCodes>
<DateFrom>{ym}-01</DateFrom><DateTo>{last.isoformat()}</DateTo></ExchangeRatesByDateRangeByISO></soap:Body></soap:Envelope>"""
            try:
                x = fetch("https://api.cba.am/exchangerates.asmx", data=body.encode(),
                          headers={"Content-Type": "text/xml; charset=utf-8", "SOAPAction": '"http://www.cba.am/ExchangeRatesByDateRangeByISO"'})
                got = {}
                for rec in re.findall(rb"<ExchangeRatesByRange\b.*?</ExchangeRatesByRange>", x, re.S):
                    r_ = re.search(rb"<Rate>([\d.]+)</Rate>", rec)
                    a_ = re.search(rb"<Amount>(\d+)</Amount>", rec)
                    iso = re.search(rb"<ISO>(\w+)\s*</ISO>", rec)
                    if r_ and iso:
                        got.setdefault(iso.group(1).decode().lower(), []).append(float(r_.group(1)) / (int(a_.group(1)) if a_ else 1))
                for c, v in got.items():
                    if c in rates_saved and v:
                        rates_saved[c][ym] = round(sum(v) / len(v), 4 if c == "rub" else 2)
                fetched += 1
                time.sleep(0.3)
            except Exception as e:
                notice(f"Armenia: CBA exchange rate for {ym} failed: {e}")
                break
        ym = month_add(ym, 1)
    for c, v in rates_saved.items():
        out[c] = dict(sorted(v.items()))
    usd = out["usd"]
    print(f"CBA AMD/USD, EUR, RUB: {len(usd)} months (fetched {fetched}), latest {max(usd) if usd else None}")
    save_json(CACHE / "cba.json", out, pretty=True)
    return out

# ---------------------------------------------------------------- output
# the newer marz data (Armstat), passed through to the map for each marz and for the whole country
MARZ_EXTRA = ("unemployment", "employment_rate", "spending", "new_apartments", "new_apartment_size", "new_buildings",
              "apartments_stock", "houses_stock", "housing_area", "hotels", "hotel_revenue", "construction_volume",
              "participation", "land_sales", "home_gifts", "services")

def build(max_reports):
    OUT.mkdir(parents=True, exist_ok=True)
    try:
        import pypdf  # noqa: F401
        update_cadastre(max_reports)
    except ImportError:
        notice("Armenia: the pypdf library is missing, so new Cadastre reports were not read (pip install pypdf).")
    series, zones, meta = combine_cadastre()
    armstat = update_armstat()
    cba = update_cba()

    dp = series.get("district_price", {})
    if not dp:
        raise SystemExit("No Cadastre price data at all; not writing the Armenia data file.")
    latest = max(max(s) for s in dp.values())
    if latest < month_add(dt.date.today().strftime("%Y-%m"), -4):
        notice(f"Armenia: the newest Cadastre prices are for {latest}, which is more than 3 months old.")

    data = {
        "built": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
        "latest_month": latest,
        "months_read": meta["months_read"],
        "months_unreadable": meta["months_unreadable"],
        "districts": {}, "towns": {}, "marzes": {}, "national": {},
    }
    for d in PLACES["districts"]:
        i = d["id"]
        data["districts"][i] = {"hy": d["hy"], "en": d["en"],
                                "price": dp.get(i, {}), "deals": series.get("district_deals", {}).get(i, {}),
                                "sales": series.get("district_sales", {}).get(i, {}),
                                "rentals": series.get("district_rentals", {}).get(i, {}), "zones": zones.get(i),
                                "zone_prices": {k.split("#")[1]: v for k, v in sorted(series.get("zone_price", {}).items(), key=lambda kv: int(kv[0].split("#")[1])) if k.split("#")[0] == i},
                                "apartments": armstat.get("district_apartments", {}).get(i, {})}
    for t in PLACES["towns"]:
        i = t["id"]
        data["towns"][i] = {"hy": t["hy"], "en": t["en"], "marz": t["marz"], "lat": t["lat"], "lon": t["lon"],
                            "price": series.get("town_price", {}).get(i, {}),
                            "apartments": armstat.get("town_apartments", {}).get(i, {}), "apartment_area": armstat.get("town_apartment_area", {}).get(i, {})}
    for m in PLACES["marzes"]:
        i = m["id"]
        data["marzes"][i] = {"hy": m["hy"], "en": m["en"],
                             "deals": series.get("marz_deals", {}).get(i, {}), "sales": series.get("marz_sales", {}).get(i, {}),
                             **{k: series.get("marz_" + k, {}).get(i, {}) for k in ("loans", "rentals", "company_sales")},
                             "remit": cba.get("remit_marz", {}).get(i, {}),
                             **{k: armstat.get(k, {}).get(i, {}) for k in ("poverty", "wage", "space_per_person", "new_housing_m2", "population", "house_sales", "apartment_sales", *MARZ_EXTRA)}}
    data["national"] = {
        "usd": cba.get("usd", {}), "mortgage": cba.get("mortgage", {}), "policy_rate": cba.get("policy_rate", []),
        "mortgage_rate": cba.get("mortgage_rate", {}), "longterm_rate": cba.get("longterm_rate", {}),
        "rppi": cba.get("rppi", {}),
        "cpi_am": armstat.get("cpi_index", {}), "cpi_us": us_cpi_index(), "money": cba.get("money", {}),
        "inflation": armstat.get("inflation", {}),
        "eur": cba.get("eur", {}), "rub": cba.get("rub", {}), "remit_all": cba.get("remit", {}),
        "remit": cba.get("remit_marz", {}).get("armenia", {}),
        "construction_cost": armstat.get("construction_cost", {}), "population_year": armstat.get("population_year", {}),
        "migration": armstat.get("migration", {}), "census_homes": armstat.get("census_homes", {}),
        "registrations": armstat.get("registrations", {}), "births": armstat.get("births", {}), "vacancies": armstat.get("vacancies", {}),
        "econ_activity": armstat.get("econ_activity", {}), "deposit_rate": cba.get("deposit_rate", {}),
        "living_prices": armstat.get("living_prices", {}), "gdp": armstat.get("gdp", {}),
        "deals": series.get("marz_deals", {}).get("armenia", {}), "sales": series.get("marz_sales", {}).get("armenia", {}),
        **{k: series.get("marz_" + k, {}).get("armenia", {}) for k in ("loans", "rentals", "company_sales")},
        **{k: armstat.get(k, {}).get("armenia", {}) for k in ("poverty", "wage", "space_per_person", "new_housing_m2", "population", "house_sales", "apartment_sales", *MARZ_EXTRA)},
    }
    save_json(OUT / "armenia.json", data)
    shutil.copyfile(STATIC / "areas.geojson", OUT / "areas.geojson")
    # Yerevan's valuation zones, traced from the official map (see setup/trace_zones.py)
    if (STATIC / "yerevan_zones.geojson").exists():
        shutil.copyfile(STATIC / "yerevan_zones.geojson", OUT / "yerevan_zones.geojson")
    size = (OUT / "armenia.json").stat().st_size
    print(f"Wrote {OUT / 'armenia.json'} ({size // 1024} KB), latest month {latest}, "
          f"{len(meta['months_read'])} reports read, {len(meta['months_unreadable'])} unreadable")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-reports", type=int, default=25, help="most new Cadastre reports to download in one run")
    args = ap.parse_args()
    try:
        build(args.max_reports)
    finally:
        if notices:
            with open(NOTICES, "a", encoding="utf-8") as f:
                f.write("\n".join(["", "### Armenia map", ""] + [f"- {n}" for n in notices]) + "\n")

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
