"""Housing Map - data builder.

Downloads free public housing data and writes small JSON files the map reads:
  site/data/meta.json                 when it was built, latest months/years, mortgage rate
  site/data/{state,metro,county}.json latest value of every data point for every place
  site/data/hist/{level}/{id}.json.gz history for the charts (gzip) (monthly series + yearly data points)
  site/data/zip/...                   the same for ~30,000 ZIP codes, one file per state

Sources (no accounts needed; the Census API key is optional but unlocks the American Community Survey):
  Zillow Research      home values (all homes, single-family, condos), rents, 1-year forecast
  Realtor.com          listings, pending sales, days on market, price cuts, new listings, listing prices
  U.S. Census Bureau   population, births/deaths/migration, age (Population Estimates); income + poverty (SAIPE);
                       housing units; building permits; land area; American Community Survey (with a key)
  CFPB / FFIEC HMDA    every home-purchase mortgage application in the US (Mortgage Quality data points)
  NOAA                 average temperature by county
  MIT Election Lab     county presidential results (via the tonmcg/US_County_Level_Election_Results_08-24 copy)
  Freddie Mac          30-year mortgage rate

Things that change once a year (mortgage data, Census survey answers, Zillow forecasts so far) are kept in
data_cache/, which the GitHub workflow saves back into the repository, so they are only worked out once.

Runs on GitHub (see .github/workflows/update.yml) twice a month, or locally:  python build_data.py
Only uses the Python standard library.
"""
import csv
import gzip
import io
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections import Counter
from datetime import date, datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "site", "data")
CACHE = os.path.join(HERE, ".cache")  # downloads are reused for 20 hours when testing locally
DCACHE = os.path.join(HERE, "data_cache")  # yearly results, saved in the repository by the workflow
UA = {"User-Agent": "Mozilla/5.0 (compatible; HousingMapBuilder/1.0; personal non-commercial use)"}
PLAIN = {"User-Agent": "HousingMapBuilder/1.0"}
CENSUS_KEY = os.environ.get("CENSUS_API_KEY", "").strip()
HMDA_YEARS_PER_RUN = int(os.environ.get("HMDA_YEARS_PER_RUN", "4"))
csv.field_size_limit(10_000_000)

ZILLOW = "https://files.zillowstatic.com/research/public_csvs"
REALTOR = "https://econdata.s3-us-west-2.amazonaws.com/Reports/Core"
CENSUS = "https://www2.census.gov/programs-surveys"
THIS_YEAR = date.today().year

STATES = {  # FIPS: (abbreviation, name)
    "01": ("AL", "Alabama"), "02": ("AK", "Alaska"), "04": ("AZ", "Arizona"), "05": ("AR", "Arkansas"),
    "06": ("CA", "California"), "08": ("CO", "Colorado"), "09": ("CT", "Connecticut"), "10": ("DE", "Delaware"),
    "11": ("DC", "District of Columbia"), "12": ("FL", "Florida"), "13": ("GA", "Georgia"), "15": ("HI", "Hawaii"),
    "16": ("ID", "Idaho"), "17": ("IL", "Illinois"), "18": ("IN", "Indiana"), "19": ("IA", "Iowa"),
    "20": ("KS", "Kansas"), "21": ("KY", "Kentucky"), "22": ("LA", "Louisiana"), "23": ("ME", "Maine"),
    "24": ("MD", "Maryland"), "25": ("MA", "Massachusetts"), "26": ("MI", "Michigan"), "27": ("MN", "Minnesota"),
    "28": ("MS", "Mississippi"), "29": ("MO", "Missouri"), "30": ("MT", "Montana"), "31": ("NE", "Nebraska"),
    "32": ("NV", "Nevada"), "33": ("NH", "New Hampshire"), "34": ("NJ", "New Jersey"), "35": ("NM", "New Mexico"),
    "36": ("NY", "New York"), "37": ("NC", "North Carolina"), "38": ("ND", "North Dakota"), "39": ("OH", "Ohio"),
    "40": ("OK", "Oklahoma"), "41": ("OR", "Oregon"), "42": ("PA", "Pennsylvania"), "44": ("RI", "Rhode Island"),
    "45": ("SC", "South Carolina"), "46": ("SD", "South Dakota"), "47": ("TN", "Tennessee"), "48": ("TX", "Texas"),
    "49": ("UT", "Utah"), "50": ("VT", "Vermont"), "51": ("VA", "Virginia"), "53": ("WA", "Washington"),
    "54": ("WV", "West Virginia"), "55": ("WI", "Wisconsin"), "56": ("WY", "Wyoming"),
}
ABBR_TO_FIPS = {a: f for f, (a, n) in STATES.items()}
NAME_TO_FIPS = {n.lower(): f for f, (a, n) in STATES.items()}


# ---------- downloading ----------
STALLED = {}  # {website: downloads in a row that timed out or couldn't connect, this run}
STALL_LIMIT = 3


def fetch(url, name=None, headers=None, timeout=180, tries=3):
    """Download a file (cached for 20 hours under .cache/ so local test runs are quick). Returns bytes.
    A website whose last 3 downloads in a row all timed out (or couldn't connect) is skipped for the rest of the run,
    so callers fall back to their saved copies at once: on 2026-12-11 FRED stopped answering GitHub's servers and
    17 downloads waiting about 70 seconds each made the build 40 minutes longer."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name or url.rsplit("/", 1)[-1])
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < 20 * 3600:
        with open(path, "rb") as f:
            return f.read()
    host = urllib.parse.urlsplit(url).hostname or ""
    if STALLED.get(host, 0) >= STALL_LIMIT:
        raise TimeoutError(f"{host} skipped this run (its last {STALL_LIMIT} downloads timed out)")
    last = None
    for attempt in range(tries):
        try:
            print(f"  downloading {url.split('&key=')[0]}", flush=True)
            data = urllib.request.urlopen(urllib.request.Request(url, headers=headers or UA), timeout=timeout).read()
            if url.endswith(".gz") or data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            with open(path, "wb") as f:
                f.write(data)
            STALLED.pop(host, None)
            return data
        except Exception as e:  # network hiccup: try again (but a missing file stays missing)
            last = e
            if getattr(e, "code", None) in (400, 404):
                break
            time.sleep(5 * (attempt + 1))
    # only "no answer" failures count (timeouts, refused connections), not an HTTP error the website did send back
    if not isinstance(last, urllib.error.HTTPError):
        STALLED[host] = STALLED.get(host, 0) + 1
        if STALLED[host] == STALL_LIMIT:
            print(f"  ({host} did not answer {STALL_LIMIT} downloads in a row: skipping it for the rest of this run)", flush=True)
    raise last


def fetch_first(urls, name, must_have=None):
    """The first of several URLs that works (e.g. this year's Census file, else last year's). must_have: text the
    file has to contain near its start, so an error or maintenance page sent in place of the file is skipped."""
    for url in urls:
        try:
            data = fetch(url, name)
        except Exception as e:
            print(f"  (not available: {url.split('&key=')[0]} - {e})")
            continue
        if must_have and must_have not in data[:20000]:
            print(f"  (not a real data file, skipped: {url.split('&key=')[0]})")
            try:
                os.remove(os.path.join(CACHE, name))
            except OSError:
                pass
            continue
        return data, url
    return None, None


def try_fetch(url, name, headers=None):
    try:
        return fetch(url, name, headers)
    except Exception as e:
        print(f"  (skipped {url.split('&key=')[0]}: {e})")
        return None


def rows(data, encoding="utf-8"):
    return csv.reader(io.StringIO(data.decode(encoding, "replace")))


def num(s):
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def load_dcache(name):
    path = os.path.join(DCACHE, name)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    return None


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))


def write_json_gz(path, obj):
    """The same JSON, gzip-compressed (about 3x smaller). Used for the per-place history files, which make up most of
    the site: keeping them small lets GitHub Pages publish the site within its 10-minute limit. The map unpacks them
    in the browser (DecompressionStream). mtime=0 keeps the file identical when the data hasn't changed."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with gzip.GzipFile(path, "wb", compresslevel=9, mtime=0) as f:
        f.write(json.dumps(obj, separators=(",", ":")).encode("utf-8"))


def save_dcache(name, obj):
    write_json(os.path.join(DCACHE, name), obj)


# ---------- Zillow (wide CSVs: one column per month) ----------
def zillow(path, level):
    """{place id: {"name":..., "series": {"YYYY-MM": value}}} for one Zillow file ({} if Zillow doesn't publish it)."""
    data = try_fetch(f"{ZILLOW}/{path}", f"zillow_{path.replace('/', '_')}")
    if not data:
        return {}
    r = rows(data)
    head = next(r)
    month_cols = [(i, h[:7]) for i, h in enumerate(head) if len(h) == 10 and h[4] == "-"]
    col = {h: i for i, h in enumerate(head)}
    out = {}
    for row in r:
        if not row:
            continue
        if level == "county":
            pid = row[col["StateCodeFIPS"]].zfill(2) + row[col["MunicipalCodeFIPS"]].zfill(3)
        elif level == "state":
            pid = NAME_TO_FIPS.get(row[col["RegionName"]].lower())
        else:
            pid = row[col["RegionName"]]  # Zillow metro name, matched to a Census metro later
        if not pid:
            continue
        series = {m: v for i, m in month_cols if (v := num(row[i])) is not None}
        out[pid] = {"name": row[col["RegionName"]], "series": series, "row": {h: row[i] for h, i in col.items() if i < len(row) and h in ("Metro", "State")}}
    return out


# ---------- Realtor.com (long CSVs: one row per place per month) ----------
REALTOR_FIELDS = {
    "inv": "active_listing_count", "dom": "median_days_on_market", "newl": "new_listing_count",
    "cut": "price_reduced_share", "lp": "median_listing_price", "pend": "pending_listing_count",
    "ppsf": "median_listing_price_per_square_foot", "sqft": "median_square_feet",
    "inc": "price_increased_share",
}


def realtor(level):
    name = {"county": "County", "metro": "Metro", "state": "State", "us": "Country"}[level]
    data = fetch(f"{REALTOR}/RDC_Inventory_Core_Metrics_{name}_History.csv", f"realtor_{level}.csv")
    r = rows(data)
    head = next(r)
    col = {h: i for i, h in enumerate(head)}
    out = {}
    for row in r:
        if len(row) < len(head) - 1 or not row[0].isdigit():
            continue  # notes at the bottom of the file
        ym = f"{row[0][:4]}-{row[0][4:6]}"
        if level == "county":
            pid = row[col["county_fips"]].zfill(5)
        elif level == "metro":
            pid = row[col["cbsa_code"]]
        elif level == "us":
            pid = "US"
        else:
            pid = ABBR_TO_FIPS.get(row[col["state_id"]].upper())
        if not pid:
            continue
        rec = out.setdefault(pid, {k: {} for k in REALTOR_FIELDS})
        for k, field in REALTOR_FIELDS.items():
            v = num(row[col[field]])
            if v is not None:
                rec[k][ym] = v
    return out


# ---------- Redfin: single-family homes for sale (monthly since 2012) ----------
# Redfin's Data Center "property types" files: one row per place, month and property type. "INVENTORY" = active
# listings on the last day of the month. Only the "Single Family Residential" rows are kept. The ZIP file is about
# 2.7 GB, so files are streamed line by line and never saved. ZIP codes come as rolling 3-month periods (the month
# shown is the last month of the period).
REDFIN_PT = "https://redfin-public-data.s3.us-west-2.amazonaws.com/redfin_data_center/property_types/monthly"
REDFIN_FROM = "2012-01"


def redfin_sfr(name, key_of, packed=False):
    """{place id: {"YYYY-MM": single-family homes for sale}} from one Redfin file, or {} if it can't be read.
    key_of(row, col) returns the place id for a row (or None to skip it). Where a place has both seasonally adjusted
    and unadjusted rows, the unadjusted ones are used (Redfin adjusts some places and not others)."""
    from array import array
    lo = int(REDFIN_FROM[:4]) * 12 + int(REDFIN_FROM[5:]) - 1
    size = (THIS_YEAR + 1) * 12 - lo + 1
    tmp = {}  # pid -> {"false"/"true": array of months}
    try:
        req = urllib.request.Request(f"{REDFIN_PT}/{name}", headers=PLAIN)
        with urllib.request.urlopen(req, timeout=600) as resp:
            text = io.TextIOWrapper(resp, encoding="utf-8", errors="replace", newline="")
            header = next(text)
            lines = (ln for ln in text if '"Single Family Residential"' in ln)
            r = csv.reader([header])
            head = next(r)
            col = {h: i for i, h in enumerate(head)}
            ci, ce, csa = col["INVENTORY"], col["PERIOD END"], col["IS SEASONALLY ADJUSTED"]
            for row in csv.reader(lines):
                if len(row) < len(head) - 1:
                    continue
                v = num(row[ci])
                pid = key_of(row, col) if v is not None else None
                if not pid:
                    continue
                end = row[ce]
                m = int(end[:4]) * 12 + int(end[5:7]) - 1 - lo
                if not 0 <= m < size:
                    continue
                flags = tmp.setdefault(pid, {})
                a = flags.get(row[csa])
                if a is None:
                    a = flags[row[csa]] = array("f", [float("nan")] * size)
                a[m] = v
    except Exception as e:
        print(f"  (Redfin {name} not available: {e})")
        return {}
    out = {}
    for pid, flags in tmp.items():
        counts = {f: sum(1 for x in a if x == x) for f, a in flags.items()}
        best = "false" if counts.get("false", 0) >= counts.get("true", 0) else "true"
        a = flags[best]
        if packed:  # ZIP codes: kept as compact arrays, the way the other ZIP data is (see to_dict)
            out[pid] = (lo - MONTH0, a)
            continue
        series = {f"{(lo + i) // 12:04d}-{(lo + i) % 12 + 1:02d}": round(x) for i, x in enumerate(a) if x == x}
        if series:
            out[pid] = series
    return out


def redfin_all(metro_names, pop_names, county_to_cbsa):
    """Single-family homes for sale for the whole country, states, metros and counties."""
    norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower().replace("saint ", "st ").replace("ñ", "n"))
    name_to_state = {name.lower(): fips for fips, (abbr, name) in STATES.items()}
    # Names differ a little: Redfin writes "Alexandria, VA" and "Baltimore City County, MD" where the Census writes
    # "Alexandria city" and "Baltimore city"; "&" vs "and"; Alaska's boroughs. A second, looser key without words like
    # county/city/borough is used when it points to a single county in that state.
    loose = lambda s: re.sub(r"(cityandborough|county|city|borough|municipality|parish|censusarea)", "", norm(s.replace("&", "and")))
    county_key, loose_key = {}, {}
    for fips, cname in pop_names.items():
        if len(fips) == 5 and fips[:2] in STATES:
            st = STATES[fips[:2]][0]
            county_key[(norm(cname), st)] = fips
            lk = (loose(cname), st)
            loose_key[lk] = fips if lk not in loose_key else None   # None = more than one match: don't guess

    def county_of(row, col):
        name, _, st = row[col["REGION NAME"]].rpartition(", ")
        st = st.strip().upper()
        for cand in (name, name.replace(" City County", " city"), name + " city"):
            if (norm(cand), st) in county_key:
                return county_key[(norm(cand), st)]
        return loose_key.get((loose(name), st))

    county = redfin_sfr("all_counties.csv", county_of)
    # Redfin's metro "REGION ID" is the Census CBSA code. Some metros aren't in Redfin's file under today's Census
    # definitions (the largest ones come split into "divisions", and 2023 redrew several); those are the sum of their
    # counties, for the months every county has (each listing is in exactly one county).
    metro = redfin_sfr("all_metros.csv", lambda row, col: row[col["REGION ID"]] if row[col["REGION ID"]] in metro_names else None)
    members = {}
    for fips, cbsa in county_to_cbsa.items():
        members.setdefault(cbsa, []).append(fips)
    summed = 0
    for cbsa in metro_names:
        parts = [county.get(f) for f in members.get(cbsa, [])]
        if cbsa in metro or not parts or any(p is None for p in parts):
            continue
        months = set.intersection(*(set(p) for p in parts))
        if months:
            metro[cbsa] = {m: sum(p[m] for p in parts) for m in sorted(months)}
            summed += 1
    print(f"  ({summed} metros added up from their counties)")
    out = {
        "us": redfin_sfr("country.csv", lambda row, col: "US"),
        "state": redfin_sfr("all_states.csv", lambda row, col: name_to_state.get(row[col["REGION NAME"]].lower())),
        "metro": metro,
        "county": county,
    }
    print("  Redfin single-family homes for sale: " + ", ".join(f"{len(v)} {k}" for k, v in out.items()))
    return out


def sfr_inv_metrics(s, newest):
    """Latest single-family homes for sale and its 1-year change (only when the place's data is recent)."""
    k, v = latest(s)
    if v is None or (newest and k < months_back(newest, 6)):
        return {}
    return {"sfr_inv": rnd(v, 0), "sfr_inv_yoy": rnd(change(s, 12), 1)}


# ---------- Census: metros ----------
def census_metros():
    """County -> metro (CBSA code) list and metro names (Census Population Estimates, metro file)."""
    urls = [f"{CENSUS}/popest/datasets/2020-{y}/metro/totals/cbsa-est{y}-alldata.csv" for y in range(THIS_YEAR, THIS_YEAR - 4, -1)]
    data, url = fetch_first(urls, "census_cbsa.csv", b"POPESTIMATE")
    r = rows(data, "latin-1")
    head = next(r)
    col = {h: i for i, h in enumerate(head)}
    names, county_to_cbsa = {}, {}
    for row in r:
        if not row:
            continue
        cbsa, stcou, lsad = row[col["CBSA"]], row[col["STCOU"]], row[col["LSAD"]]
        if not stcou and not row[col["MDIV"]] and "Metropolitan Statistical Area" in lsad:
            names[cbsa] = row[col["NAME"]]
        elif stcou:
            county_to_cbsa[stcou.zfill(5)] = cbsa
    county_to_cbsa = {c: m for c, m in county_to_cbsa.items() if m in names}  # metros only (not micro areas)
    return names, county_to_cbsa


# ---------- yearly data, collected as raw numbers per county (and state) so metros can be added up ----------
# R[pid][field][year] = value.  pid = 2-digit state FIPS or 5-digit county FIPS.
def rput(R, pid, field, year, v):
    if v is not None:
        R.setdefault(pid, {}).setdefault(field, {})[year] = v


def census_population(R):
    """Population, births, deaths and migration for every year since 2010 (two Census vintages). Returns the latest year."""
    old = try_fetch(f"{CENSUS}/popest/datasets/2010-2019/counties/totals/co-est2019-alldata.csv", "census_pop_2010s.csv")
    new, _ = fetch_first([f"{CENSUS}/popest/datasets/2020-{y}/counties/totals/co-est{y}-alldata.csv" for y in range(THIS_YEAR, THIS_YEAR - 4, -1)], "census_pop.csv", b"POPESTIMATE")
    latest = None
    names = {}
    for data, first in ((old, 2010), (new, 2020)):
        if not data:
            continue
        r = rows(data, "latin-1")
        head = next(r)
        col = {h: i for i, h in enumerate(head)}
        last = max(int(h[-4:]) for h in head if h.startswith("POPESTIMATE") and h[-4:].isdigit())
        if first == 2020:
            latest = last
        for row in r:
            if not row:
                continue
            sumlev, st, co = row[col["SUMLEV"]], row[col["STATE"]].zfill(2), row[col["COUNTY"]].zfill(3)
            if st not in STATES or sumlev not in ("040", "050"):
                continue
            pid = st if sumlev == "040" else st + co
            names[pid] = row[col["CTYNAME"]]
            g = lambda name: num(row[col[name]]) if name in col else None
            for y in range(first, last + 1):
                if first == 2010 and y >= 2020:
                    continue
                rput(R, pid, "pop", y, g(f"POPESTIMATE{y}"))
                if y in (2010, 2020):
                    continue  # those years' births etc. only cover a few months
                rput(R, pid, "births", y, g(f"BIRTHS{y}"))
                rput(R, pid, "deaths", y, g(f"DEATHS{y}"))
                rput(R, pid, "natural", y, g(f"NATURALCHG{y}") if f"NATURALCHG{y}" in col else g(f"NATURALINC{y}"))
                rput(R, pid, "dom_mig", y, g(f"DOMESTICMIG{y}"))
                rput(R, pid, "intl_mig", y, g(f"INTERNATIONALMIG{y}"))
    return latest, names


def census_age(R):
    """Age groups and median age by county for every year since 2010 (Population Estimates by age). Returns the latest year."""
    # The 2010s file never changes: its figures are also saved in data_cache, so a blocked download (Census sometimes
    # sends a "Request Rejected" page instead of the file) doesn't lose the 2010-2019 history.
    old, _ = fetch_first([f"{CENSUS}/popest/datasets/2010-2020/counties/asrh/CC-EST2020-AGESEX-ALL.csv"], "census_age_2010s.csv", b"SUMLEV")
    new, url = fetch_first([f"{CENSUS}/popest/datasets/2020-{y}/counties/asrh/cc-est{y}-agesex-all.csv" for y in range(THIS_YEAR, THIS_YEAR - 4, -1)], "census_age.csv", b"POPESTIMATE")
    saved_2010s = load_dcache("census_age_2010s.json") or {}
    if not old and saved_2010s:
        print("  (2010s age file not available: using the saved figures)")
        for pid, fields in saved_2010s.items():
            for field, years in fields.items():
                for y, v in years.items():
                    rput(R, pid, field, int(y), v)
    keep_2010s = {}
    latest = None
    for data, year_of in ((old, lambda k: 2007 + k if 3 <= k <= 12 else None), (new, lambda k: 2018 + k if k >= 2 else None)):
        if not data:
            continue
        r = rows(data, "latin-1")
        head = next(r)
        col = {h: i for i, h in enumerate(head)}
        if not all(h in col for h in ("SUMLEV", "STATE", "COUNTY", "YEAR")):
            print(f"  (Census age file has unexpected columns, skipped: {head[:6]})")
            continue
        if data is old:  # remember the 2010s figures as they are written
            put = lambda pid, field, y, v: (rput(R, pid, field, y, v), v is not None and keep_2010s.setdefault(pid, {}).setdefault(field, {}).__setitem__(str(y), v))
        else:
            put = lambda pid, field, y, v: rput(R, pid, field, y, v)
        for row in r:
            if not row or row[col["SUMLEV"]].zfill(3) != "050":  # the 2010s file writes "50", not "050"
                continue
            y = year_of(int(row[col["YEAR"]]))
            if y is None:
                continue
            pid = row[col["STATE"]].zfill(2) + row[col["COUNTY"]].zfill(3)
            if pid[:2] not in STATES:
                continue
            g = lambda *names: sum(num(row[col[n]]) or 0 for n in names if n in col)
            pop = g("POPESTIMATE")
            if not pop:
                continue
            put(pid, "agepop", y, pop)
            put(pid, "u18", y, g("UNDER5_TOT", "AGE513_TOT", "AGE1417_TOT"))
            put(pid, "a2544", y, g("AGE2544_TOT"))
            put(pid, "a65", y, g("AGE65PLUS_TOT"))
            put(pid, "a75", y, g("AGE7579_TOT", "AGE8084_TOT", "AGE85PLUS_TOT"))
            med = num(row[col["MEDIAN_AGE_TOT"]]) if "MEDIAN_AGE_TOT" in col else None
            if med:
                put(pid, "medage", y, med)
                put(pid, "medage_w", y, med * pop)
            if data is new:
                latest = max(latest or 0, y)
    if keep_2010s and len(keep_2010s) >= len(saved_2010s) * 0.9:
        save_dcache("census_age_2010s.json", keep_2010s)
    return latest


def census_income(R):
    """Median household income and poverty rate by county and state for every year since 2005 (Census SAIPE)."""
    latest = None
    for y in range(2005, THIS_YEAR + 1):
        yy = str(y)[2:]
        data = None
        if y < THIS_YEAR - 2 and os.path.exists(os.path.join(CACHE, f"saipe{yy}.txt")):
            data = open(os.path.join(CACHE, f"saipe{yy}.txt"), "rb").read()
        if data is None:
            try:
                data = fetch(f"{CENSUS}/saipe/datasets/{y}/{y}-state-and-county/est{yy}all.txt", f"saipe{yy}.txt")
            except Exception:
                continue
        latest = y
        for line in data.decode("latin-1").splitlines():
            t = line.split()
            if len(t) < 23 or not t[0].isdigit():
                continue
            st, co = t[0].zfill(2), t[1].zfill(3)
            if st not in STATES and st != "00":
                continue
            pid = "US" if st == "00" else st if co == "000" else st + co  # (row "00" is the whole country)
            inc, pov = num(t[20]), num(t[5])
            if inc and 5000 < inc < 500000:
                rput(R, pid, "income", y, inc)
            if pov is not None and 0 <= pov <= 100:
                rput(R, pid, "poverty", y, pov)
    return latest


def census_permits(R):
    """New homes authorised by building permits, by county, every year since 2000 (Census Building Permits Survey)."""
    latest = None
    for y in range(2000, THIS_YEAR + 1):
        data = try_fetch(f"https://www2.census.gov/econ/bps/County/co{y}a.txt", f"bps_co{y}.txt")
        if not data:
            continue
        latest = y
        for row in rows(data, "latin-1"):
            if len(row) < 17 or not row[0].strip()[:4].isdigit() or not row[1].strip().isdigit():
                continue
            pid = row[1].strip().zfill(2) + row[2].strip().zfill(3)
            if pid[:2] not in STATES:
                continue
            units = sum(num(row[i]) or 0 for i in (7, 10, 13, 16))
            rput(R, pid, "permits", y, units)
    return latest


def census_housing_units(R):
    """Housing units by county: Census estimates for 2010-2020, then rolled forward with each year's building permits."""
    data = try_fetch(f"{CENSUS}/popest/datasets/2010-2020/housing/HU-EST2020_ALL.csv", "census_hu.csv")
    if not data:
        return None
    r = rows(data, "latin-1")
    head = next(r)
    col = {h: i for i, h in enumerate(head)}
    for row in r:
        if not row or row[col["SUMLEV"]] != "050":
            continue
        pid = row[col["STATE"]].zfill(2) + row[col["COUNTY"]].zfill(3)
        for y in range(2010, 2021):
            rput(R, pid, "units", y, num(row[col[f"HUESTIMATE{y}"]]))
    latest = 2020
    for pid, rec in R.items():
        u, p = rec.get("units"), rec.get("permits", {})
        if not u or 2020 not in u:
            continue
        y = 2021
        while y in p:
            u[y] = u[y - 1] + p[y]
            latest = max(latest, y)
            y += 1
    return latest


def land_area():
    """Land area in square miles by county and ZIP (Census Gazetteer)."""
    out = {}
    for kind in ("counties", "zcta"):
        for y in range(THIS_YEAR, THIS_YEAR - 5, -1):
            data = try_fetch(f"https://www2.census.gov/geo/docs/maps-data/data/gazetteer/{y}_Gazetteer/{y}_Gaz_{kind}_national.zip", f"gaz_{kind}.zip")
            if data:
                break
        if not data:
            continue
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            text = z.read(z.namelist()[0]).decode("latin-1")
        lines = text.splitlines()
        sep = "|" if "|" in lines[0] else "\t"  # tab-separated until 2025, then |
        head = [h.strip() for h in lines[0].split(sep)]
        gi, ai = head.index("GEOID"), head.index("ALAND_SQMI")
        for line in lines[1:]:
            t = line.split(sep)
            if len(t) > ai and (a := num(t[ai])):
                out[("z" if kind == "zcta" else "") + t[gi].strip()] = a  # ZIPs get a "z" (county 06037 ≠ ZIP 06037)
    return out


NOAA_STATES = "AL AZ AR CA CO CT DE FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split()


def noaa_temperature(R):
    """Average yearly temperature (°F) by county and state since 1990 (NOAA climate divisional data)."""
    base = "https://www.ncei.noaa.gov/pub/data/cirs/climdiv/"
    listing = try_fetch(base, "noaa_listing.html")
    if not listing:
        return None
    names = re.findall(r"climdiv-tmpc(?:cy|st)-v[\d.]+-\d{8}", listing.decode("latin-1"))
    latest = None
    for kind in ("cy", "st"):
        fname = max((n for n in names if f"tmpc{kind}" in n), default=None)
        data = fname and try_fetch(base + fname, f"noaa_tmp{kind}.txt")
        if not data:
            continue
        for line in data.decode("latin-1").splitlines():
            if len(line) < 11:
                continue
            code, y = line[:11], int(line[7:11]) if kind == "cy" else int(line[6:10])
            vals = [num(v) for v in line[11:].split()] if kind == "cy" else [num(v) for v in line[10:].split()]
            if y < 1990 or len(vals) < 12 or any(v is None or v < -90 for v in vals[:12]):
                continue  # this year isn't complete yet
            if kind == "cy":
                n = int(code[:2])
                abbr = "AK" if n == 50 else NOAA_STATES[n - 1] if 1 <= n <= 48 else None
                if not abbr:
                    continue
                pid = ABBR_TO_FIPS[abbr] + code[2:5]
            else:
                n = int(line[:3])
                abbr = "AK" if n == 50 else NOAA_STATES[n - 1] if 1 <= n <= 48 else None
                if not abbr or line[3] != "0":
                    continue
                pid = ABBR_TO_FIPS[abbr]
            rput(R, pid, "temp", y, round(sum(vals[:12]) / 12, 1))
            latest = max(latest or 0, y)
    return latest


def election_results(R):
    """Presidential vote by county, 2008-2024."""
    base = "https://raw.githubusercontent.com/tonmcg/US_County_Level_Election_Results_08-24/master/"
    latest = None
    data = try_fetch(base + "US_County_Level_Presidential_Results_08-16.csv", "votes_08_16.csv")
    if data:
        r = rows(data)
        head = next(r)
        col = {h: i for i, h in enumerate(head)}
        for row in r:
            if not row:
                continue
            pid = row[col["fips_code"]].zfill(5)
            for y in (2008, 2012, 2016):
                t, d, g = (num(row[col[f"{k}_{y}"]]) for k in ("total", "dem", "gop"))
                if t:
                    rput(R, pid, "votes_t", y, t); rput(R, pid, "votes_d", y, d); rput(R, pid, "votes_r", y, g)
                    latest = y
    for y in range(2020, THIS_YEAR + 1, 4):
        data = try_fetch(base + f"{y}_US_County_Level_Presidential_Results.csv", f"votes_{y}.csv")
        if not data:
            continue
        r = rows(data)
        head = next(r)
        col = {h: i for i, h in enumerate(head)}
        for row in r:
            if not row:
                continue
            pid = row[col["county_fips"]].zfill(5)
            t = num(row[col["total_votes"]])
            if t:
                rput(R, pid, "votes_t", y, t); rput(R, pid, "votes_d", y, num(row[col["votes_dem"]])); rput(R, pid, "votes_r", y, num(row[col["votes_gop"]]))
                latest = y
    return latest


# ---------- American Community Survey (needs a free Census API key) ----------
ACS_VARS = {
    "units": "B25001_001E", "occ": "B25003_001E", "own": "B25003_002E", "rentocc": "B25003_003E",
    "mtg_tot": "B25081_001E", "mtg_yes": "B25081_002E",
    "hh": "B11001_001E", "fam": "B11001_002E", "alone": "B11001_008E",
    "work": "B08301_001E", "wfh": "B08301_021E",
    "vac_rent": "B25004_002E", "vac_rented": "B25004_003E", "vac_other": "B25004_008E",
    "o_tot": "B25007_002E", "o_2534": "B25007_004E", "o_3544": "B25007_005E", "o_6574": "B25007_009E", "o_7584": "B25007_010E", "o_85": "B25007_011E",
    "r_tot": "B25007_012E", "r_2534": "B25007_014E", "r_3544": "B25007_015E",
    "income": "B19013_001E", "pop": "B01003_001E",
}
# Version 2 added these (unemployment, housing-cost burden, second homes, age of homes, commute, rent by bedrooms).
# Version 3 added median rent for studios, 1, 2 and 5+ bedrooms (the Deal analyzer's likely rent by bedroom count).
ACS_V = 3
ACS_BEDS = {"rent0": "B25031_002E", "rent1": "B25031_003E", "rent2": "B25031_004E", "rent5": "B25031_007E"}
ACS_MORE = {
    "lf": "B23025_003E", "unemp": "B23025_005E",
    "rb_tot": "B25070_001E", "rb_30": "B25070_007E", "rb_35": "B25070_008E", "rb_40": "B25070_009E", "rb_50": "B25070_010E", "rb_nc": "B25070_011E",
    "obm_tot": "B25091_002E", "obm_30": "B25091_008E", "obm_35": "B25091_009E", "obm_40": "B25091_010E", "obm_50": "B25091_011E", "obm_nc": "B25091_012E",
    "obn_tot": "B25091_013E", "obn_30": "B25091_019E", "obn_35": "B25091_020E", "obn_40": "B25091_021E", "obn_50": "B25091_022E", "obn_nc": "B25091_023E",
    "units2": "B25001_001E", "seasonal": "B25004_006E", "yrbuilt": "B25035_001E",
    "tt_agg": "B08013_001E", "w_tot": "B08301_001E", "w_home": "B08301_021E",
    "rent_med": "B25064_001E", "rent3": "B25031_005E", "rent4": "B25031_006E",
    **ACS_BEDS,
}


def acs_derive_more(v):
    g = v.get
    s = lambda *ks: sum(g(k) or 0 for k in ks) if all(g(k) is not None for k in ks) else None
    def pct(a, b):
        return a / b * 100 if a is not None and b else None
    m = {
        "unemployment": pct(g("unemp"), g("lf")),
        "rent_burden": pct(s("rb_30", "rb_35", "rb_40", "rb_50"), (g("rb_tot") or 0) - (g("rb_nc") or 0)),
        "owner_burden": pct(s("obm_30", "obm_35", "obm_40", "obm_50", "obn_30", "obn_35", "obn_40", "obn_50"),
                            (g("obm_tot") or 0) - (g("obm_nc") or 0) + (g("obn_tot") or 0) - (g("obn_nc") or 0)),
        "seasonal_pct": pct(g("seasonal"), g("units2")),
        "year_built": g("yrbuilt") if g("yrbuilt") and 1900 < g("yrbuilt") < 2100 else None,
        "commute": g("tt_agg") / (g("w_tot") - (g("w_home") or 0)) if g("tt_agg") and g("w_tot") and g("w_tot") > (g("w_home") or 0) else None,
        "rent_census": g("rent_med"), "rent_3br": g("rent3"), "rent_4br": g("rent4"),
        "rent_0br": g("rent0"), "rent_1br": g("rent1"), "rent_2br": g("rent2"), "rent_5br": g("rent5"),
    }
    return {k: round(x, 2) for k, x in m.items() if x is not None and math.isfinite(x)}


# Monthly electricity and gas bills (Census tables B25132 and B25133, in the 5-year survey since 2021). The Census counts
# the homes in each price range; the typical bill is worked out from those.
ACS_ENERGY_FROM = 2021
ACS_ENERGY = {"el_n": "B25132_003E", **{f"el{i}": f"B25132_{i + 4:03d}E" for i in range(6)},
              "gs_n": "B25133_003E", **{f"gs{i}": f"B25133_{i + 4:03d}E" for i in range(6)}}
ELEC_EDGES, GAS_EDGES = (0, 50, 100, 150, 200, 250), (0, 25, 50, 75, 100, 150)  # where each range starts; the last is "or more"


def bracket_median(counts, edges):
    """The middle value of homes counted by price range (evenly spread inside a range). When the middle home is in the
    last, open-ended range, that range's start is returned (the map shows it as "$250+")."""
    half, run = sum(counts) / 2, 0
    for i, n in enumerate(counts):
        if n and run + n >= half:
            if i == len(edges) - 1:
                return edges[i]
            return edges[i] + (edges[i + 1] - edges[i]) * (half - run) / n
        run += n
    return None


def energy_derive(v):
    """Typical monthly electricity and gas bill of the homes that get one, and the share paying $200+ for electricity.
    Places with fewer than 50 such homes are left out (too few to say)."""
    out = {}
    for pre, edges, key in (("el", ELEC_EDGES, "elec_bill"), ("gs", GAS_EDGES, "gas_bill")):
        cells = [v.get(f"{pre}{i}") for i in range(6)]
        if (v.get(f"{pre}_n") or 0) < 50 or any(c is None for c in cells) or not sum(cells):
            continue
        m = bracket_median(cells, edges)
        if m is not None:
            out[key] = round(m)
        if pre == "el":
            out["elec_high"] = round((cells[4] + cells[5]) / sum(cells) * 100, 1)
    return out


def add_energy(y, cached):
    """Adds the energy bills to one saved survey year. Each kind of place is marked once it worked, so a failed download
    is simply tried again at the next build. Returns True if anything was added."""
    changed = False
    for geo in ("state", "county", "metro", "zip"):
        recs = cached.get(geo)
        if not recs or geo in cached.get("energy", []):
            continue
        try:
            got = acs_call(y, geo, ACS_ENERGY)
        except Exception as e:
            print(f"  (ACS {y} {geo} energy bills not available: {str(e).replace(CENSUS_KEY, '***') if CENSUS_KEY else e})")
            continue
        n = 0
        for pid, vals in got.items():
            d = energy_derive(vals)
            if d and pid in recs:
                recs[pid].update(d)
                n += 1
        if n:
            cached.setdefault("energy", []).append(geo)
            changed = True
            print(f"  ACS {y}: energy bills for {n:,} places ({geo})")
    return changed


ACS_EXTRA = {"tax": "B25103_001E", "value": "B25077_001E", "edu": "B15003_001E", "ba": "B15003_022E", "ma": "B15003_023E", "prof": "B15003_024E", "phd": "B15003_025E"}
# Age groups for ZIP codes (counties and states get these from the yearly population estimates instead).
_AGE_CELLS = [3, 4, 5, 6, 11, 12, 13, 14, 20, 21, 22, 23, 24, 25, 27, 28, 29, 30, 35, 36, 37, 38, 44, 45, 46, 47, 48, 49]
ACS_AGE = {"agepop": "B01001_001E", "medage": "B01002_001E", **{f"c{n}": f"B01001_{n:03d}E" for n in _AGE_CELLS}}
ACS_GEOS = {"state": "state:*", "county": "county:*", "tract": "tract:*", "metro": "metropolitan%20statistical%20area/micropolitan%20statistical%20area:*", "zip": "zip%20code%20tabulation%20area:*"}


def acs_call(year, geo, varmap, within=None):
    names = list(varmap)
    if geo == "zip" and year < 2020 and within is None:
        # before 2020 the Census may only give ZIP codes state by state: try the whole country first, else each state
        try:
            return acs_call(year, geo, varmap, within="")
        except Exception:
            out = {}
            for st in STATES:
                try:
                    for pid, vals in acs_call(year, geo, varmap, within=st).items():
                        if len(vals) > len(out.get(pid, {})):
                            out[pid] = vals
                except Exception:
                    continue
            if not out:
                raise ValueError("no ZIP codes")
            return out
    inn = (f"&in=state:{within}" + ("&in=county:*" if geo == "tract" else "")) if within else ""
    url = f"https://api.census.gov/data/{year}/acs/acs5?get={','.join(varmap[n] for n in names)}&for={ACS_GEOS[geo]}{inn}&key={CENSUS_KEY}"
    data = fetch(url, f"acs_{year}_{geo}{within or ''}_{len(names)}.json", PLAIN, timeout=240, tries=2)
    table = json.loads(data)
    head = table[0]
    out = {}
    for row in table[1:]:
        if geo == "county":
            pid = row[head.index("state")] + row[head.index("county")]
        elif geo == "tract":
            pid = row[head.index("state")] + row[head.index("county")] + row[head.index("tract")]
        else:
            pid = row[-1]
        vals = {}
        for i, n in enumerate(names):
            v = num(row[i])
            if v is not None and v >= 0:  # the Census marks missing values with big negative numbers
                vals[n] = v
        out[pid] = vals
    return out


def acs_derive(v):
    """Survey counts -> data points (all in %, except the two ratios)."""
    def pct(a, b):
        return a / b * 100 if a is not None and b else None
    g = v.get
    s = lambda *ks: sum(g(k) or 0 for k in ks) if all(g(k) is not None for k in ks) else None
    m = {
        "college": pct(s("ba", "ma", "prof", "phd"), g("edu")),
        "remote": pct(g("wfh"), g("work")),
        "homeown": pct(g("own"), g("occ")),
        "mortgaged": pct(g("mtg_yes"), g("mtg_tot")),
        "family_hh": pct(g("fam"), g("hh")),
        "single_hh": pct(g("alone"), g("hh")),
        "vacancy": pct(g("vac_rent"), s("rentocc", "vac_rent", "vac_rented")),
        "shadow": pct(g("vac_other"), g("units")),
        "prop_tax_rate": pct(g("tax"), g("value")),
        "own_2544_pct": pct(s("o_2534", "o_3544"), g("o_tot")),
        "own_65_pct": pct(s("o_6574", "o_7584", "o_85"), g("o_tot")),
        "own_75_pct": pct(s("o_7584", "o_85"), g("o_tot")),
        "rent_2544_pct": pct(s("r_2534", "r_3544"), g("r_tot")),
    }
    young, old65, old75 = s("r_2534", "r_3544"), s("o_6574", "o_7584", "o_85"), s("o_7584", "o_85")
    m["r_rent2544_own65"] = young / old65 if young is not None and old65 else None
    m["r_rent2544_own75"] = young / old75 if young is not None and old75 else None
    m["acs_income"] = g("income")
    m["acs_pop"] = g("pop")
    m["acs_units"] = g("units")
    p = g("agepop")
    if p and g("c3") is not None:
        cells = lambda ns: sum(g(f"c{n}") or 0 for n in ns)
        u18, a2544 = cells((3, 4, 5, 6, 27, 28, 29, 30)), cells((11, 12, 13, 14, 35, 36, 37, 38))
        a65, a75 = cells((20, 21, 22, 23, 24, 25, 44, 45, 46, 47, 48, 49)), cells((23, 24, 25, 47, 48, 49))
        m.update({"u18_pct": u18 / p * 100, "a2544_pct": a2544 / p * 100, "a65_pct": a65 / p * 100, "a75_pct": a75 / p * 100,
                  "med_age": g("medage")})
        if a65:
            m["r_u18_65"], m["r_2544_65"] = u18 / a65, a2544 / a65
        if a75:
            m["r_u18_75"], m["r_2544_75"] = u18 / a75, a2544 / a75
    return {k: round(x, 3) for k, x in m.items() if x is not None and math.isfinite(x)}


ACS_ZIP_FROM = 2011  # the first 5-year survey (2007-2011) the Census gives for ZIP codes


def _acs_geo(y, geo):
    """One survey year for one kind of place: {id: data points}, or None if the Census doesn't have it."""
    try:
        base = acs_call(y, geo, ACS_VARS)
    except Exception as e:
        print(f"  (ACS {y} {geo} not available: {e})")
        return None
    try:
        extra = acs_call(y, geo, ACS_EXTRA if y >= 2012 else {k: v for k, v in ACS_EXTRA.items() if k in ("tax", "value")})
    except Exception:
        extra = {}
    try:
        more = acs_call(y, geo, ACS_MORE)
    except Exception:
        more = {}
    if geo == "zip":
        try:
            for pid, vals in acs_call(y, geo, ACS_AGE).items():
                extra.setdefault(pid, {}).update(vals)
        except Exception as e:
            print(f"  (ACS {y} ZIP ages not available: {e})")
    return {pid: d for pid, vals in base.items() if (d := {**acs_derive({**vals, **extra.get(pid, {})}), **acs_derive_more(more.get(pid, {}))})}


def acs_years():
    """Data points from the American Community Survey (5-year), for every year since 2010; ZIP codes since 2011.
    Each year is saved in data_cache/acs/ so it is only downloaded once."""
    if not CENSUS_KEY:
        print("  (no CENSUS_API_KEY set: only American Community Survey years saved earlier are used)")
    out, latest = {}, None
    for y in range(2010, THIS_YEAR):
        cached = load_dcache(f"acs/{y}.json")
        if cached is not None and cached.get("v", 1) < ACS_V and CENSUS_KEY:
            # saved by an older version: fetch only the newer questions and add them
            # (version 2 had everything but the rent for studios, 1, 2 and 5+ bedrooms)
            newer = ACS_BEDS if cached.get("v", 1) == 2 else ACS_MORE
            for geo, recs in cached.items():
                if geo in ("v", "energy"):
                    continue
                try:
                    more = acs_call(y, geo, newer)
                except Exception as e:
                    print(f"  (ACS {y} {geo} extra questions not available: {e})")
                    continue
                for pid, vals in more.items():
                    d = acs_derive_more(vals)
                    if d and pid in recs:
                        recs[pid].update(d)
            cached["v"] = ACS_V
            save_dcache(f"acs/{y}.json", cached)
        if cached is not None and "zip" not in cached and y >= ACS_ZIP_FROM and CENSUS_KEY:
            # years saved before ZIP codes went back to 2011: add their ZIP codes once (tried again next build if it fails)
            zd = _acs_geo(y, "zip")
            if zd:
                cached["zip"] = zd
                print(f"  ACS {y}: added {len(zd):,} ZIP codes")
                save_dcache(f"acs/{y}.json", cached)
        if cached is None:
            if not CENSUS_KEY:
                continue
            res = {}
            for geo in ("state", "county", "metro", "zip"):
                if geo == "zip" and y < ACS_ZIP_FROM:
                    continue
                d = _acs_geo(y, geo)
                if d is not None:
                    res[geo] = d
            if not res.get("county"):
                continue  # not published yet
            res["v"] = ACS_V
            save_dcache(f"acs/{y}.json", res)
            cached = res
        if CENSUS_KEY and y >= ACS_ENERGY_FROM and add_energy(y, cached):
            save_dcache(f"acs/{y}.json", cached)
        out[y] = cached
        latest = y
    return out, latest


# ---------- HMDA: every home-purchase mortgage application (yearly, published each spring) ----------
def dti_number(s):
    s = s.strip()
    table = {"<20%": 15, "20%-<30%": 25, "30%-<36%": 33, "50%-60%": 55, ">60%": 65}
    if s in table:
        return table[s]
    return num(s)


def median_of(counter):
    total = sum(counter.values())
    if not total:
        return None
    half, run = total / 2, 0
    for k in sorted(counter):
        run += counter[k]
        if run >= half:
            return k
    return None


class Loans:
    __slots__ = ("act", "lt", "occ", "rate", "rate_n", "dti43", "dti_n", "ltv", "dti", "inc", "amt", "val", "cc", "cc_inv")

    def __init__(self):
        self.act = [0] * 6
        self.lt = [0] * 5
        self.occ = [0] * 4
        self.rate = self.rate_n = self.dti43 = self.dti_n = 0
        self.ltv, self.dti, self.inc, self.amt, self.val = Counter(), Counter(), Counter(), Counter(), Counter()
        self.cc, self.cc_inv = Counter(), Counter()  # closing costs as % of the loan (all loans; investors only)

    def result(self):
        a = self.act
        orig = a[1]
        m = {"apps": sum(a[1:6]), "origs": orig}
        decided = a[1] + a[2] + a[3]
        if decided >= 10:
            m["denial"] = a[3] / decided * 100
        if orig >= 10:
            m.update({"conv_pct": self.lt[1] / orig * 100, "fha_pct": self.lt[2] / orig * 100, "va_pct": self.lt[3] / orig * 100,
                      "usda_pct": self.lt[4] / orig * 100, "govt_pct": sum(self.lt[2:5]) / orig * 100,
                      "second_pct": self.occ[2] / orig * 100, "investor_pct": self.occ[3] / orig * 100, "si_pct": (self.occ[2] + self.occ[3]) / orig * 100})
            if self.rate_n:
                m["avg_rate"] = self.rate / self.rate_n
            if self.dti_n:
                m["dti43"] = self.dti43 / self.dti_n * 100
            for k, c, mult in (("ltv", self.ltv, 1), ("dti", self.dti, 1), ("buyer_income", self.inc, 1000), ("loan_amt", self.amt, 1), ("price_med", self.val, 1)):
                med = median_of(c)
                if med is not None:
                    m[k] = med * mult
        # the lender's closing costs (Closing Disclosure "total loan costs", less lender credits), as % of the loan
        for k, c in (("close_loan_pct", self.cc), ("close_loan_pct_inv", self.cc_inv)):
            if sum(c.values()) >= 10:
                m[k] = median_of(c) / 100
        m = {k: round(v, 3) for k, v in m.items()}
        # the investor closing costs themselves, kept for small places so several years can be put together (pool_investor_costs)
        if 0 < sum(self.cc_inv.values()) <= 300:
            m["_ci"] = {str(k): n for k, n in self.cc_inv.items()}
        return m


HMDA_CC = 2  # version of the closing costs in the saved years (2 = every year, with the investor loans kept for pooling)
CC_POOL_YEARS = 3


def pool_investor_costs(out):
    """Lenders leave closing costs blank on most rental-property loans, so one year is often too few for a typical figure.
    Where a year has fewer than 10, the loans of up to CC_POOL_YEARS years (that year and the ones before) are put
    together. Then drops the kept loans from memory (the saved files keep them)."""
    years, added = sorted(out), {}
    for y in years:
        for lvl in ("state", "metro", "county", "zip"):
            for pid, d in (out[y].get(lvl) or {}).items():
                if "close_loan_pct_inv" in d or not d.get("_ci"):
                    continue
                pool = Counter()
                for back in range(CC_POOL_YEARS):
                    for k, n in (((out.get(y - back) or {}).get(lvl) or {}).get(pid) or {}).get("_ci", {}).items():
                        pool[int(k)] += n
                    if sum(pool.values()) >= 10:
                        added[(y, lvl, pid)] = round(median_of(pool) / 100, 3)
                        break
    for (y, lvl, pid), v in added.items():
        out[y][lvl][pid]["close_loan_pct_inv"] = v
    for y in years:
        for lvl in ("state", "metro", "county", "zip"):
            for d in (out[y].get(lvl) or {}).values():
                d.pop("_ci", None)
        z = (out[y].get("zip") or {}).values()
        print(f"  closing costs {y}: {sum('close_loan_pct' in d for d in z):,} ZIP codes, investors {sum('close_loan_pct_inv' in d for d in z):,}")


def tract_zips():
    """Census tract -> the ZIP code (ZCTA) that holds most of its land (Census 2020 relationship file)."""
    rel = fetch("https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_tract20_natl.txt", "zcta_tract20.txt")
    lines = rel.decode("utf-8-sig", "replace").splitlines()
    head = lines[0].split("|")
    zi, ti, ai = head.index("GEOID_ZCTA5_20"), head.index("GEOID_TRACT_20"), head.index("AREALAND_PART")
    best = {}
    for line in lines[1:]:
        t = line.split("|")
        if len(t) <= ai or not t[zi] or not t[ti]:
            continue
        land = num(t[ai]) or 0
        if land > best.get(t[ti], ("", -1))[1]:
            best[t[ti]] = (t[zi], land)
    return {tr: z for tr, (z, _) in best.items()}


HMDA_ZIP_MIN = 20  # ZIP codes with fewer home-purchase mortgages in a year get no figures (too few for a typical price)


def hmda_year(y, county_to_cbsa, t2z=None):
    """Stream one year of purchase-mortgage applications (about 2 GB) and add them up by county, metro and state, and
    (through each loan's census tract) by ZIP code."""
    url = f"https://ffiec.cfpb.gov/v2/data-browser-api/view/nationwide/csv?years={y}&actions_taken=1,2,3,4,5&loan_purposes=1"
    print(f"  streaming HMDA {y} (takes a few minutes)", flush=True)
    # The CFPB serves these files compressed only: a request that doesn't accept gzip is refused (403).
    resp = io.BufferedReader(urllib.request.urlopen(urllib.request.Request(url, headers={**PLAIN, "Accept-Encoding": "gzip"}), timeout=600), 1 << 20)
    stream = gzip.GzipFile(fileobj=resp) if resp.peek(2)[:2] == b"\x1f\x8b" else resp
    text = io.TextIOWrapper(stream, encoding="utf-8", errors="replace", newline="")
    r = csv.reader(text)
    head = next(r)
    c = {h: i for i, h in enumerate(head)}
    ci, si, ai, li, oi, lni = c["county_code"], c["state_code"], c["action_taken"], c["loan_type"], c["occupancy_type"], c["lien_status"]
    # (the data browser calls it loan_to_value_ratio; the bulk files call it combined_loan_to_value_ratio)
    vi = c["combined_loan_to_value_ratio"] if "combined_loan_to_value_ratio" in c else c["loan_to_value_ratio"]
    ri, di, ii, mi_, pi = c["interest_rate"], c["debt_to_income_ratio"], c["income"], c["loan_amount"], c["property_value"]
    ti = c.get("census_tract")
    tci, lci = c.get("total_loan_costs"), c.get("lender_credits")  # (closing costs: loans under the 2018 rules)
    t2z = t2z if ti is not None else None
    buckets = {"county": {}, "metro": {}, "state": {}, "zip": {}}
    n = 0
    for row in r:
        if len(row) < len(head) or row[lni] != "1":
            continue
        n += 1
        county = row[ci]
        st = ABBR_TO_FIPS.get(row[si])
        targets = []
        if st:
            targets.append(buckets["state"].setdefault(st, Loans()))
        if len(county) == 5 and county.isdigit():
            targets.append(buckets["county"].setdefault(county, Loans()))
            if county in county_to_cbsa:
                targets.append(buckets["metro"].setdefault(county_to_cbsa[county], Loans()))
        if t2z:
            z = t2z.get(row[ti])
            if z:
                targets.append(buckets["zip"].setdefault(z, Loans()))
        if not targets:
            continue
        act = int(row[ai]) if row[ai].isdigit() else 0
        if not 1 <= act <= 5:
            continue
        for b in targets:
            b.act[act] += 1
        if act != 1:
            continue
        lt, occ = row[li], row[oi]
        rate, ltv, dti, inc, amt, val = num(row[ri]), num(row[vi]), dti_number(row[di]), num(row[ii]), num(row[mi_]), num(row[pi])
        cc = None
        if tci is not None and amt and amt >= 20000:
            tc = num(row[tci])
            if tc is not None and tc >= 0:
                cr = (num(row[lci]) or 0) if lci is not None else 0
                p = (tc - max(0, cr)) / amt * 100
                if -2 <= p <= 15:
                    cc = round(p * 20) * 5  # (hundredths of a percent, in steps of 0.05%)
        for b in targets:
            if lt in ("1", "2", "3", "4"):
                b.lt[int(lt)] += 1
            if occ in ("1", "2", "3"):
                b.occ[int(occ)] += 1
            if rate is not None and 1 <= rate <= 15:
                b.rate += rate
                b.rate_n += 1
            if ltv is not None and 1 <= ltv <= 150:
                b.ltv[round(ltv)] += 1
            if dti is not None:
                b.dti[round(dti)] += 1
                b.dti_n += 1
                if dti > 43:
                    b.dti43 += 1
            if inc is not None and 0 < inc < 10000:
                b.inc[round(inc)] += 1
            if amt:
                b.amt[round(amt / 5000) * 5000] += 1
            if val:
                b.val[round(val / 5000) * 5000] += 1
            if cc is not None:
                b.cc[cc] += 1
                if occ == "3":
                    b.cc_inv[cc] += 1
    print(f"  HMDA {y}: {n:,} first-lien purchase applications", flush=True)
    res = {lvl: {pid: b.result() for pid, b in bs.items() if lvl != "zip" or b.act[1] >= HMDA_ZIP_MIN} for lvl, bs in buckets.items()}
    if t2z:
        res["cc"] = HMDA_CC
    return res


def hmda_available(y):
    try:
        data = urllib.request.urlopen(urllib.request.Request(
            f"https://ffiec.cfpb.gov/v2/data-browser-api/view/nationwide/aggregations?years={y}&actions_taken=1&loan_purposes=1",
            headers={**PLAIN, "Accept-Encoding": "gzip"}), timeout=60).read()
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        return json.loads(data)["aggregations"][0]["count"] > 100000
    except Exception:
        return False


def hmda_years(county_to_cbsa):
    """Every year of mortgage data since 2018 (when the current format began). New years are worked out at most
    HMDA_YEARS_PER_RUN at a time (newest first) and saved in data_cache/hmda/."""
    out, todo, no_zip, no_cc = {}, [], [], []
    for y in range(THIS_YEAR, 2017, -1):
        cached = load_dcache(f"hmda/{y}.json")
        if cached:
            out[y] = cached
            if "zip" not in cached:
                no_zip.append(y)  # saved before ZIP codes were added: redone one year a run, newest first
            elif cached.get("cc", 1) < HMDA_CC:
                no_cc.append(y)  # saved before closing costs covered every year: redone once, newest first
        elif y >= THIS_YEAR - 2 and not hmda_available(y):
            continue
        else:
            todo.append(y)
    todo = todo[:HMDA_YEARS_PER_RUN] or no_zip[:1] or no_cc[:HMDA_YEARS_PER_RUN]
    t2z = None
    if todo:
        try:
            t2z = tract_zips()
        except Exception as e:
            print(f"  (ZIP codes left out of the mortgage data: {e})")
    for y in todo:
        try:
            res = hmda_year(y, county_to_cbsa, t2z)
        except Exception as e:
            print(f"  (HMDA {y} failed: {e})")
            continue
        if y in out and ("cc" not in res or len(res["county"]) < 0.9 * len(out[y].get("county") or {})):
            print(f"  (HMDA {y} came back incomplete; keeping the saved copy)")
            continue
        save_dcache(f"hmda/{y}.json", res)
        out[y] = res
    pool_investor_costs(out)
    return out, max(out, default=None)


# ---------- schools: state test results (U.S. Department of Education, EDFacts) + the NCES school list ----------
# School-level results as published by the Department of Education, from the Education Data Center's public archive
# of the EDFacts files. Years are the spring of the school year (2022 = 2021-22). 2020 and 2021 are left out: testing
# was cancelled or patchy during the pandemic.
EDFACTS = "https://storage.googleapis.com/edc-education-exports/edfacts/"
SCHOOL_FILES = {
    2017: ("math-achievement-sch-sy2016-17.csv", "rla-achievement-sch-sy2016-17.csv"),
    2018: ("math-achievement-sch-sy2017-18.csv", "rla-achievement-sch-sy2017-18.csv"),
    2019: ("math-achievement-sch-sy2018-19-long.zip", "rla-achievement-sch-sy2018-19-long.zip"),
    2022: ("EDFacts_2022_School_math.csv", "EDFacts_2022_School_ela.csv"),
}


def pct_mid(s):
    """'45', '40-44', 'GE50', '<=5%', 'PS' (hidden for privacy) -> a number of percent (the middle of a range)."""
    s = (s or "").strip().replace("%", "").upper()
    if not s or s in ("PS", "N/A", "NA", ".", "-"):
        return None
    for pre, f in ((">=", lambda x: (x + 100) / 2), ("GE", lambda x: (x + 100) / 2), (">", lambda x: (x + 100) / 2), ("GT", lambda x: (x + 100) / 2),
                   ("<=", lambda x: x / 2), ("LE", lambda x: x / 2), ("<", lambda x: x / 2), ("LT", lambda x: x / 2)):
        if s.startswith(pre):
            x = num(s[len(pre):])
            return f(x) if x is not None else None
    if "-" in s:
        a, b = (num(t) for t in s.split("-", 1))
        return (a + b) / 2 if a is not None and b is not None else None
    return num(s)


def school_results(year):
    """{NCES school id: share of students proficient (math and reading together)} for one year."""
    acc = {}
    for fname in SCHOOL_FILES[year]:
        path = fetch_file(EDFACTS + fname, "edf_" + fname)
        if fname.endswith(".zip"):
            zf = zipfile.ZipFile(path)
            fh = io.TextIOWrapper(zf.open(next(n for n in zf.namelist() if n.lower().endswith(".csv"))), encoding="latin-1", newline="")
        else:
            fh = open(path, encoding="latin-1", newline="")
        with fh:
            r = csv.reader(fh)
            head = [h.strip() for h in next(r)]
            c = {h: i for i, h in enumerate(head)}
            if "NCESSCHID" in c:  # 2022 layout: one row per grade and group; many schools have no "All Grades" row,
                # so their grades are added up instead (see `whole` below)
                pick = lambda row: (row[c["NCESSCHID"]].zfill(12), row[c["Denominator"]], row[c["ProficientOrAbove_percent"]],
                                    row[c["AgeGrade"]] == "All Grades") \
                    if row[c["Subgroup"]] == "All Students in School" else None
            elif "CATEGORY" in c:  # 2019 layout: one row per grade and group
                pick = lambda row: (row[c["NCESSCH"]].zfill(12), row[c["NUMVALID"]], row[c["PCTPROF"]]) \
                    if row[c["CATEGORY"]] == "ALL" and row[c["GRADE"]] == "00" else None
            else:  # older layout: one wide row per school
                ni = next(i for h, i in c.items() if h.startswith("ALL_") and "00NUMVALID" in h)
                pi = next(i for h, i in c.items() if h.startswith("ALL_") and "00PCTPROF" in h)
                pick = lambda row: (row[c["NCESSCH"]].zfill(12), row[ni], row[pi])
            whole, by_grade = {}, {}  # this subject: the school's all-grades figure, and its grades added up
            for row in r:
                if len(row) < len(head) - 1:
                    continue
                got = pick(row)
                if not got:
                    continue
                sid, n, p = got[0], num(got[1]), pct_mid(got[2])
                if p is None or not n:
                    continue
                if len(got) == 4 and not got[3]:
                    a = by_grade.setdefault(sid, [0.0, 0.0])
                    a[0] += p * n
                    a[1] += n
                else:
                    whole[sid] = (p * n, n)
            for sid, (s, n) in {**by_grade, **whole}.items():
                if n >= 10:
                    a = acc.setdefault(sid, [0.0, 0.0])
                    a[0] += s
                    a[1] += n
    return {sid: s / n for sid, (s, n) in acc.items() if n}


def school_scores():
    """{year: {school id: 1-10}}: each school's proficiency ranked against the other schools in its state
    (states use different tests, so schools are only compared within their state). Saved in data_cache/schools/."""
    out = {}
    for year in SCHOOL_FILES:
        cached = load_dcache(f"schools/scores_{year}.json")
        if cached is None:
            try:
                res = school_results(year)
            except Exception as e:
                print(f"  (school results {year} failed: {e})")
                continue
            by_state = {}
            for sid, p in res.items():
                by_state.setdefault(sid[:2], {})[sid] = p
            cached = {}
            for items in by_state.values():
                for sid, rank in percentile_ranks(items).items():
                    cached[sid] = min(10, 1 + int(rank * 10))
            save_dcache(f"schools/scores_{year}.json", cached)
            print(f"  school scores {year}: {len(cached):,} schools")
        out[year] = cached
    return out


def school_directory():
    """Every open regular public school (NCES Common Core of Data, via the Urban Institute's Education Data API):
    {id: [name, ZIP, county, lowest grade, highest grade, students, charter]}. The latest edition is saved once."""
    for y in range(THIS_YEAR, THIS_YEAR - 5, -1):
        cached = load_dcache(f"schools/directory_{y}.json")
        if cached:
            return cached, y
    for y in range(THIS_YEAR, THIS_YEAR - 5, -1):
        out = {}
        try:
            for fips in STATES:
                url, page = f"https://educationdata.urban.org/api/v1/schools/ccd/directory/{y}/?fips={int(fips)}", 1
                while url:
                    d = json.loads(fetch(url, f"ccd_{y}_{fips}_{page}.json", PLAIN, timeout=300))
                    for s in d.get("results", []):
                        if s.get("school_type") != 1 or s.get("school_status") not in (1, 3, 4, 5, 8):
                            continue  # regular schools that are open
                        enr = s.get("enrollment")
                        out[s["ncessch"]] = [s.get("school_name") or "", (s.get("zip_location") or "")[:5], s.get("county_code") or "",
                                             s.get("lowest_grade_offered"), s.get("highest_grade_offered"),
                                             enr if isinstance(enr, int) and enr > 0 else None, 1 if s.get("charter") == 1 else 0]
                    url, page = d.get("next"), page + 1
                if fips == "01" and not out:
                    raise ValueError("not published yet")
        except Exception as e:
            print(f"  (school list {y} not available: {e})")
            continue
        if len(out) > 50000:
            save_dcache(f"schools/directory_{y}.json", out)
            return out, y
    return {}, None


def grade_label(g):
    return None if g is None or g < -1 else "PK" if g == -1 else "K" if g == 0 else str(min(g, 12))


def school_ratings(directory, scores, county_to_cbsa):
    """Enrollment-weighted average school score for every ZIP, county and metro, for each year: {level: {id: {year: v}}}."""
    out = {"zip": {}, "county": {}, "metro": {}}
    for year, sc in scores.items():
        sums = {"zip": {}, "county": {}, "metro": {}}
        for sid, (name, zp, county, lo, hi, enr, charter) in directory.items():
            s = sc.get(sid)
            if s is None:
                continue
            county = str(county).zfill(5) if county else ""  # the school list drops the leading zero ("1095")
            w = enr or 100
            for lvl, key in (("zip", zp), ("county", county), ("metro", county_to_cbsa.get(county))):
                if key:
                    a = sums[lvl].setdefault(key, [0.0, 0.0])
                    a[0] += s * w
                    a[1] += w
        for lvl in sums:
            for key, (t, w) in sums[lvl].items():
                out[lvl].setdefault(key, {})[str(year)] = round(t / w, 1)
    return out


# ---------- natural hazards (FEMA National Risk Index) and walkability (EPA) ----------
# FEMA publishes the National Risk Index on its official ArcGIS account (FEMA_NationalRiskIndex), which programs can
# query. Scores are national percentiles, 0-100 (higher = more risk). Counties come straight from FEMA; ZIP codes are an
# area-weighted average of the census tracts they overlap; metros and states are population-weighted county averages.
NRI_QUERY = "https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/{}/FeatureServer/0/query"
NRI_FIELDS = {"risk": ("RISK_SCORE",), "flood_risk": ("IFLD_RISKS", "CFLD_RISKS"), "fire_risk": ("WFIR_RISKS",), "hurricane_risk": ("HRCN_RISKS",),
              "tornado_risk": ("TRND_RISKS",), "heat_risk": ("HWAV_RISKS",), "quake_risk": ("ERQK_RISKS",)}


def nri_layer(service, id_field):
    from urllib.parse import urlencode
    fields = [id_field, "POPULATION", "NRI_VER"] + sorted({f for fs in NRI_FIELDS.values() for f in fs})
    out, offset, ver = {}, 0, None
    while True:
        url = NRI_QUERY.format(service) + "?" + urlencode({"where": "1=1", "outFields": ",".join(fields), "returnGeometry": "false",
                                                             "orderByFields": id_field, "resultOffset": offset, "resultRecordCount": 2000, "f": "json"})
        d = json.loads(fetch(url, f"nri_{service}_{offset}.json", PLAIN, timeout=240))
        feats = d.get("features", [])
        for f in feats:
            a = f["attributes"]
            ver = ver or a.get("NRI_VER")
            rec = {"pop": a.get("POPULATION") or 0}
            for key, flds in NRI_FIELDS.items():
                vals = [a.get(x) for x in flds if isinstance(a.get(x), (int, float))]
                if vals:
                    rec[key] = round(max(vals), 1)  # flood = the worse of inland and coastal flooding
            out[str(a[id_field])] = rec
        if len(feats) < 2000 and not d.get("exceededTransferLimit"):
            break
        offset += len(feats)
    return out, ver


def hazards():
    """{"county": {fips: {...}}, "zip": {zip: {...}}, "ver": "December 2025"}, kept in data_cache/ until FEMA updates it."""
    cached = load_dcache("hazards.json")
    try:
        probe = json.loads(urllib.request.urlopen(urllib.request.Request(
            NRI_QUERY.format("National_Risk_Index_Counties") + "?where=1%3D1&outFields=NRI_VER&resultRecordCount=1&returnGeometry=false&f=json",
            headers=PLAIN), timeout=60).read())
        ver = probe["features"][0]["attributes"]["NRI_VER"]
    except Exception as e:
        print(f"  (FEMA risk index unavailable: {e})")
        return cached or {}
    if cached and cached.get("ver") == ver and "tract" in cached:
        return cached
    counties, ver = nri_layer("National_Risk_Index_Counties", "STCOFIPS")
    tracts, _ = nri_layer("National_Risk_Index_Census_Tracts", "TRACTFIPS")
    # ZIP codes: average of their tracts, weighted by how much land each tract shares with the ZIP
    rel = fetch("https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_tract20_natl.txt", "zcta_tract20.txt")
    lines = rel.decode("utf-8-sig", "replace").splitlines()
    head = lines[0].split("|")
    zi, ti, ai = head.index("GEOID_ZCTA5_20"), head.index("GEOID_TRACT_20"), head.index("AREALAND_PART")
    acc = {}
    for line in lines[1:]:
        t = line.split("|")
        if len(t) <= ai or not t[zi] or t[ti] not in tracts:
            continue
        w = num(t[ai]) or 0
        if not w:
            continue
        z = acc.setdefault(t[zi], {})
        for k, v in tracts[t[ti]].items():
            if k != "pop":
                s = z.setdefault(k, [0.0, 0.0])
                s[0] += v * w
                s[1] += w
    zips = {z: {k: round(s / w, 1) for k, (s, w) in d.items() if w} for z, d in acc.items()}
    # census tracts themselves too: the map's neighborhood layer (Premium)
    res = {"ver": ver, "county": counties, "zip": zips, "tract": {t: {k: v for k, v in rec.items() if k != "pop"} for t, rec in tracts.items()}}
    save_dcache("hazards.json", res)
    print(f"  FEMA risk index ({ver}): {len(counties):,} counties, {len(zips):,} ZIPs")
    return res


def walkability():
    """EPA National Walkability Index (1 = least walkable, 20 = most), averaged by population from neighbourhood block
    groups up to counties and (through census tracts) to ZIP codes. Kept in data_cache/ (the EPA file is from 2021)."""
    cached = load_dcache("walk.json")
    if cached and "tract" in cached:
        return cached
    path = fetch_file("https://edg.epa.gov/EPADataCommons/public/OA/EPA_SmartLocationDatabase_V3_Jan_2021_Final.csv", "epa_sld.csv")
    county, tract = {}, {}
    with open(path, encoding="utf-8", errors="replace", newline="") as f:
        r = csv.reader(f)
        head = next(r)
        c = {h: i for i, h in enumerate(head)}
        for row in r:
            if len(row) < len(head) - 2:
                continue
            w, pop = num(row[c["NatWalkInd"]]), num(row[c["TotPop"]]) or 0
            if w is None:
                continue
            st, co, tr = row[c["STATEFP"]].zfill(2), row[c["COUNTYFP"]].zfill(3), row[c["TRACTCE"]].zfill(6)
            for d, key in ((county, st + co), (tract, st + co + tr)):
                a = d.setdefault(key, [0.0, 0.0])
                a[0] += w * pop
                a[1] += pop
    county = {k: round(s / p, 1) for k, (s, p) in county.items() if p}
    tract = {k: s / p for k, (s, p) in tract.items() if p}
    rel = fetch("https://www2.census.gov/geo/docs/maps-data/data/rel/zcta_tract_rel_10.txt", "zcta_tract10.txt")
    lines = rel.decode("utf-8-sig", "replace").splitlines()
    head = lines[0].split(",")
    zi, gi, pi = head.index("ZCTA5"), head.index("GEOID"), head.index("POPPT")
    acc = {}
    for line in lines[1:]:
        t = line.split(",")
        if len(t) <= pi or t[gi] not in tract:
            continue
        w = num(t[pi]) or 0
        if w:
            a = acc.setdefault(t[zi], [0.0, 0.0])
            a[0] += tract[t[gi]] * w
            a[1] += w
    res = {"county": county, "zip": {z: round(s / w, 1) for z, (s, w) in acc.items() if w},
           "tract": {t: round(v, 1) for t, v in tract.items()}}  # (the map's neighborhood layer)
    save_dcache("walk.json", res)
    print(f"  walkability: {len(county):,} counties, {len(res['zip']):,} ZIPs")
    return res


# ---------- military housing allowance (Department of Defense, Basic Allowance for Housing, yearly) ----------
BAH_URL = "https://www.travel.dod.mil/Portals/119/Documents/BAH/BAH_Rates_All_Locations_All_Pay_Grades/ASCII/BAH-ASCII-{y}.zip"
# Rate files list a military housing area (MHA) and then one monthly rate per pay grade, in this order:
BAH_GRADES = ["E01", "E02", "E03", "E04", "E05", "E06", "E07", "E08", "E09", "W01", "W02", "W03", "W04", "W05",
              "O01E", "O02E", "O03E", "O01", "O02", "O03", "O04", "O05", "O06", "O07"]
# What the map shows: a junior enlisted family, a mid-career enlisted family and a junior officer family.
BAH_KEYS = {"bah_e4_dep": ("E04", True), "bah_e6_dep": ("E06", True), "bah_o3_dep": ("O03", True)}


BAH_DIR = os.path.join(HERE, "sources")  # the yearly DoD file, uploaded by hand (see below)


def bah_rates():
    """{"year": 2027, "zip": {ZIP: {"bah_e4_dep": {"2013": 1650, ..., "2027": 3720}, ...}}}: each ZIP's monthly housing
    allowance (rent and average utilities), every year there's a DoD file for (the DoD publishes 2013 onward).
    The DoD's site refuses automated downloads, so once a year (the rates come out in mid-December, for the next
    year) the file is downloaded in a browser from BAH Rate Lookup (ASCII, that year) and uploaded to sources/ as
    BAH-ASCII-<year>.zip. The files are read each run (a few seconds), so nothing is cached."""
    import zipfile
    files = {}
    for n in (os.listdir(BAH_DIR) if os.path.isdir(BAH_DIR) else []):
        mt = re.fullmatch(r"BAH-ASCII-(\d{4})\.zip", n, re.I)
        if mt:
            files[int(mt.group(1))] = os.path.join(BAH_DIR, n)
    if not files:
        print(f"  (no BAH file: download BAH-ASCII-<year>.zip from {BAH_URL.split('/Portals')[0]}/Allowances/Basic-Allowance-for-Housing/BAH-Rate-Lookup/ and upload it to sources/)")
        old = load_dcache("bah.json") or {}  # (an earlier build's single year)
        if old.get("zip"):
            return {"year": old["year"], "zip": {z: {k: {str(old["year"]): v} for k, v in r.items()} for z, r in old["zip"].items()}}
        return {}
    res = {"zip": {}}
    for y in sorted(files):
        with open(files[y], "rb") as f:
            data = f.read()
        if data[:2] != b"PK":
            print(f"  (BAH {y}: {files[y]} is not a zip file)")
            continue
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
            names = [n for n in z.namelist() if "old" not in n.rsplit("/", 1)[-1].lower()]  # (some years keep "(old)" copies)
            def read(pat):
                n = next((n for n in names if re.search(pat, n.rsplit("/", 1)[-1], re.I)), None)
                return z.read(n).decode("latin-1").splitlines() if n else None
            zm, wd = read(r"zipmha.*\.txt$"), read(r"^bahw_?\d*\.txt$")  # (2027: "bahw_27.txt"; "bahwo" is without family)
            if not zm or not wd:
                print(f"  (BAH {y}: files not recognised: {names})")
                continue
            zip_mha = {}
            for line in zm:
                t = re.split(r"[\s,]+", line.strip())
                if len(t) >= 2 and re.fullmatch(r"\d{5}", t[0]):
                    zip_mha[t[0]] = t[1].upper()
            rates = {}
            for line in wd:
                t = [s for s in re.split(r"[\s,]+", line.strip()) if s]
                if len(t) < len(BAH_GRADES) + 1 or not re.fullmatch(r"[A-Z]{2}\d{3}", t[0].upper()):
                    continue
                vals = [num(s) for s in t[1:len(BAH_GRADES) + 1]]
                if all(v is not None for v in vals):
                    rates[t[0].upper()] = dict(zip(BAH_GRADES, vals))
            # sanity check before trusting the column order: rates rise with rank almost everywhere
            ok = [r for r in rates.values() if 300 <= r["E04"] <= r["E06"] <= r["O03"] <= 20000]
            if len(rates) < 200 or len(ok) < len(rates) * 0.9 or len(zip_mha) < 20000:
                print(f"  (BAH {y}: unexpected layout: {len(rates)} areas, {len(ok)} in rank order, {len(zip_mha)} ZIPs)")
                continue
            n = 0
            for zc, mha in zip_mha.items():
                r = rates.get(mha)
                if r:
                    rec = res["zip"].setdefault(zc, {})
                    for k, (g, _) in BAH_KEYS.items():
                        rec.setdefault(k, {})[str(y)] = round(r[g])
                    n += 1
            res["year"] = y
            print(f"  BAH {y}: {len(rates)} housing areas, {n:,} ZIP codes")
        except Exception as e:
            print(f"  (BAH {y} not read: {e})")
    return res if res.get("year") else {}


# ---------- jobs and pay (BLS Quarterly Census of Employment and Wages, yearly averages) ----------
def qcew_years():
    """{year: {area: [jobs, average yearly pay]}} for every county ("06037"), state ("06000") and metro ("C3108").
    Finished years are kept in data_cache/qcew.json."""
    cache = load_dcache("qcew.json") or {}
    for y in range(2010, THIS_YEAR):
        if str(y) in cache:
            continue
        data = try_fetch(f"https://data.bls.gov/cew/data/api/{y}/a/industry/10.csv", f"qcew_{y}.csv", PLAIN)
        if not data:
            continue
        r = rows(data)
        head = next(r)
        c = {h: i for i, h in enumerate(head)}
        out = {}
        for row in r:
            if len(row) < len(head) or row[c["own_code"]] != "0" or row[c["agglvl_code"]] not in ("70", "50", "40"):
                continue
            emp, pay = num(row[c["annual_avg_emplvl"]]), num(row[c["avg_annual_pay"]])
            if emp:
                out[row[c["area_fips"]]] = [emp, pay]
        if len(out) > 1000:
            cache[str(y)] = out
    save_dcache("qcew.json", cache)
    return {int(y): v for y, v in cache.items()}


# ---------- flood insurance (FEMA's National Flood Insurance Program, via OpenFEMA) ----------
def flood_insurance():
    """County shares of homes in high-risk flood zones and with flood insurance, plus every flood claim since 2000
    (count and dollars paid) by county and ZIP code and year. Claims are refreshed every 6 months (data_cache/flood.json)."""
    cached = load_dcache("flood.json")
    if cached and cached.get("built"):
        age = (date.today().year - int(cached["built"][:4])) * 12 + date.today().month - int(cached["built"][5:7])
        if age < 6:
            return cached
    from urllib.parse import urlencode
    base = "https://www.fema.gov/api/open/"
    res = {"built": date.today().isoformat()[:7], "pen": {}, "county": {}, "zip": {}}
    try:
        d = json.loads(fetch(base + "v1/NfipResidentialPenetrationRates?" + urlencode({"$top": 10000}), "fema_pen.json", PLAIN, timeout=240, tries=6))
        for rec in d.get("NfipResidentialPenetrationRates", []):
            f = (rec.get("fipsCode") or "").zfill(5)
            if f[:2] in STATES:
                res["pen"][f] = [rec.get("resContractsInForce") or 0, rec.get("resContractsInForceSfha") or 0,
                                 rec.get("totalResStructures") or 0, rec.get("totalResStructuresSfha") or 0]
    except Exception as e:
        print(f"  (FEMA flood-zone shares unavailable: {e})")
    try:
        skip = 0
        while True:
            q = urlencode({"$select": "countyCode,reportedZipCode,yearOfLoss,amountPaidOnBuildingClaim,amountPaidOnContentsClaim",
                           "$filter": "yearOfLoss ge 2000", "$top": 10000, "$skip": skip, "$orderby": "id"})
            d = json.loads(fetch(base + "v3/NfipClaims?" + q, f"fema_claims_{skip}.json", PLAIN, timeout=300, tries=8))
            time.sleep(0.5)  # be gentle with FEMA's servers
            batch = d.get("NfipClaims", [])
            for c in batch:
                y = c.get("yearOfLoss")
                if not y:
                    continue
                paid = (c.get("amountPaidOnBuildingClaim") or 0) + (c.get("amountPaidOnContentsClaim") or 0)
                for lvl, key in (("county", (c.get("countyCode") or "")[:5]), ("zip", (c.get("reportedZipCode") or "")[:5])):
                    if len(key) == 5 and key.isdigit():
                        a = res[lvl].setdefault(key, {}).setdefault(str(int(y)), [0, 0])
                        a[0] += 1
                        a[1] += paid
            if len(batch) < 10000:
                break
            skip += len(batch)
        print(f"  FEMA flood insurance: {len(res['pen']):,} counties, {skip + len(batch):,} claims")
    except Exception as e:
        # Claims didn't finish: use the last complete set if there is one, and try again next run (nothing saved).
        print(f"  (FEMA flood claims unavailable: {e})")
        res["county"], res["zip"] = (cached or {}).get("county", {}), (cached or {}).get("zip", {})
        if not res["pen"]:
            res["pen"] = (cached or {}).get("pen", {})
        return res
    for lvl in ("county", "zip"):
        for k, ys in res[lvl].items():
            for y in ys:
                ys[y][1] = round(ys[y][1])
    save_dcache("flood.json", res)
    return res


def flood_metrics(claims_by_year, homes, last_year):
    """Yearly 10-year totals of flood claims and dollars paid (and claims per 1,000 homes)."""
    out = {}
    if not claims_by_year:
        return out
    for y in range(2009, last_year + 1):
        window = [claims_by_year.get(str(x)) for x in range(y - 9, y + 1)]
        n = sum(w[0] for w in window if w)
        paid = sum(w[1] for w in window if w)
        out.setdefault("flood_claims", {})[str(y)] = n
        out.setdefault("flood_paid", {})[str(y)] = paid
        if homes:
            out.setdefault("flood_claims_rate", {})[str(y)] = round(n / homes * 1000, 2)
    return out


# ---------- home insurance (Treasury's Federal Insurance Office, ZIP codes 2018-2022) ----------
FIO_URL = ("https://home.treasury.gov/system/files/311/"
           "Supporting_Underlying_Metrics_and_Disclaimer_for_Analyses_of_US_Homeowners_Insurance_Markets_2018-2022.xlsx")


def home_insurance():
    """Average yearly homeowners insurance premium per policy, by ZIP code and year (written premium / policies in
    force, most common owner-occupied policies; ZIPs with 10+ insurers and 50+ policies). {zip: {"YYYY": dollars}}.
    It's a one-time release, so it's read once and saved (data_cache/home_insurance.json). The map brings these
    up to today with BLS's homeowners-insurance price index (meta "ins_index")."""
    cached = load_dcache("home_insurance.json")
    if cached:
        return cached
    try:
        with open(fetch_file(FIO_URL, "fio_homeowners.xlsx"), "rb") as f:
            book = f.read()
        out, head = {}, None
        for r in xlsx_rows(book, 3):
            if head is None:
                if "ZIP Code" in r:
                    head = {h: i for i, h in enumerate(r)}
                continue
            try:
                z, y, prem = r[head["ZIP Code"]].zfill(5), r[head["Year"]], float(r[head["Premiums Per Policy"]])
            except (ValueError, IndexError, KeyError):
                continue
            if 100 <= prem <= 50000 and re.fullmatch(r"20\d\d", y):
                out.setdefault(z, {})[y] = int(round(prem))
        if len(out) < 10000:
            raise ValueError(f"only {len(out)} ZIP codes")
        save_dcache("home_insurance.json", out)
        print(f"  Treasury home insurance: {len(out):,} ZIP codes")
        return out
    except Exception as e:
        print(f"  (Treasury home insurance unavailable: {e})")
        return {}


def insurance_index():
    """BLS producer price index for homeowners insurance (FRED PCU5241265241262): its 2022 average (the year of the
    Treasury premiums) and its latest month, so premiums can be brought up to date."""
    s = fred_series("PCU5241265241262", 100)
    base = [v for d, v in s.items() if d.startswith("2022")]
    if not s or len(base) < 12:
        return None
    last = max(s)
    years = {}
    for d, v in s.items():
        years.setdefault(d[:4], []).append(v)
    return {"base_year": "2022", "base": round(sum(base) / len(base), 3), "now": s[last], "date": last[:7],
            # yearly averages since 1998: the map's "What did owning here really earn?" scales today's premium back with them
            "years": {y: round(sum(v) / len(v), 2) for y, v in sorted(years.items()) if len(v) >= 6 or y == last[:4]}}


MPT_URL = "https://files.consumerfinance.gov/data/mortgage-performance/downloads/{lvl}MortgagesPercent-{b}-thru-{ym}.csv"
MPT_KEYS = {"30-89DaysLate": "mtg_late30", "90-plusDaysLate": "mtg_late90"}


def mortgage_delinquency(A):
    """Share of mortgages 30-89 days late and 90+ days late (not in foreclosure), every month since January 2008, for
    the US, states, metro areas and counties (CFPB and FHFA Mortgage Performance Trends, from the National Mortgage
    Database: a 5% sample of first mortgages; places with 1,000+ mortgages in the sample). Published about every three
    months, months behind: the newest file is found by trying the months before today. Returns its last month."""
    os.makedirs(os.path.join(CACHE, "cfpb_mpt"), exist_ok=True)
    now = datetime.now(timezone.utc)
    ym, last_err = None, None
    for back in range(1, 25):
        y, m = now.year, now.month - back
        while m <= 0:
            m, y = m + 12, y - 1
        cand = f"{y:04d}-{m:02d}"
        try:
            fetch(MPT_URL.format(lvl="State", b="90-plusDaysLate", ym=cand), f"cfpb_mpt/StateMortgagesPercent-90-plusDaysLate-thru-{cand}.csv", PLAIN, timeout=60, tries=1)
            ym = cand
            break
        except Exception as e:
            if getattr(e, "code", None) != 404:
                last_err = e
            continue
    # The last good download is kept in data_cache/mpt.json: if the CFPB's site can't be reached, its numbers stay.
    cached = load_dcache("mpt.json") or {}
    if not ym or (cached.get("ym") or "") > ym:
        if not ym:
            print(f"  (CFPB mortgage performance not available: {last_err}); using the saved copy")
        for lv, places in (cached.get("data") or {}).items():
            for pid, keys in places.items():
                A[lv].setdefault(pid, {}).update(keys)
        if cached.get("ym"):
            print(f"  CFPB mortgages late (saved copy), through {cached['ym']}")
        return cached.get("ym")
    got, saved = {}, {}
    for lvl, site_lvl in (("State", "state"), ("MetroArea", "metro"), ("County", "county")):
        for b, key in MPT_KEYS.items():
            name = f"{lvl}MortgagesPercent-{b}-thru-{ym}.csv"
            try:
                data = fetch(MPT_URL.format(lvl=lvl, b=b, ym=ym), f"cfpb_mpt/{name}", PLAIN, timeout=120, tries=2)
            except Exception as e:
                print(f"  (CFPB {name} not available: {e})")
                continue
            r = rows(data)
            head = next(r, [])
            months = [(i, h) for i, h in enumerate(head) if re.fullmatch(r"\d{4}-\d{2}", h)]
            code_col = head.index("CBSACode") if "CBSACode" in head else head.index("FIPSCode") if "FIPSCode" in head else None
            if code_col is None or not months:
                continue
            for row in r:
                if len(row) <= months[-1][0]:
                    continue
                if row[0] == "National":
                    lv, pid = "us", "US"
                else:
                    lv, pid = site_lvl, row[code_col].strip("'\" ")
                    if not pid.isdigit():
                        continue  # (non-metro parts of states have no code on the map)
                s = {h: v for i, h in months if (v := num(row[i])) is not None}
                if s:
                    A[lv].setdefault(pid, {})[key] = s
                    saved.setdefault(lv, {}).setdefault(pid, {})[key] = s
                    got.setdefault(lv, set()).add(pid)
    print(f"  CFPB mortgages late, through {ym}: " + ", ".join(f"{len(n):,} {lv}" for lv, n in got.items()))
    if got:
        save_dcache("mpt.json", {"ym": ym, "data": saved})
    return ym if got else None


def rent_index():
    """BLS consumer price index for rent of primary residence (FRED CUUR0000SEHA, since 1914), yearly averages since
    1975 + latest month. The map uses it to estimate a place's rent before Zillow's rent data starts there."""
    s = fred_series("CUUR0000SEHA", 500)
    if not s:
        return None
    years = {}
    for d, v in s.items():
        if d >= "1975":
            years.setdefault(d[:4], []).append(v)
    last = max(s)
    return {"years": {y: round(sum(v) / len(v), 2) for y, v in sorted(years.items())}, "now": s[last], "date": last[:7]}


HUD_FMR_HIST_URL = "https://www.huduser.gov/portal/datasets/FMR/FMR_All_1983_2027.csv"
RENT_IDX_KEYS = ("rent_idx0", "rent_idx1", "rent_idx", "rent_idx3", "rent_idx4")  # studio to 4 bedrooms (2 bedrooms: the first one made)


def fmr_history(us_rent_years, hud_years=None):
    """HUD's Fair Market Rent history (studio to 4 bedrooms, every county, FY1983 to the latest) as rent indexes for each
    county: {fips: [{"YYYY": index} for each size]}, the year being the calendar year before the fiscal year (FY2027 rents
    are set in 2026). Saved in data_cache/hud_hist.json: HUD's website often refuses automatic downloads, so the file is
    asked for only when a newer year should be out, and until then newer years follow hud_fmr()'s yearly rents."""
    saved = load_dcache("hud_hist.json") or {}
    want = THIS_YEAR + (1 if date.today().month >= 9 else 0)
    if saved.get("last", 0) < want:
        for last in range(want, max(saved.get("last", 0), THIS_YEAR - 2), -1):
            try:
                text = fetch(HUD_FMR_HIST_URL.replace("2027", str(last)), f"fmr_all_1983_{last}.csv", PLAIN, timeout=120, tries=1)
            except Exception:
                continue
            text = (text or b"").removeprefix(b"\xef\xbb\xbf")
            if text[:4] != b"fips":
                continue
            got = fmr_history_read(text, us_rent_years)
            if len(got["idx"]) > 2500:
                saved = got
                save_dcache("hud_hist.json", saved)
                break
    out = {f: [{y: v for y, v in zip(saved["years"], s) if v is not None} for s in sizes]
           for f, sizes in (saved.get("idx") or {}).items()}
    extra = 0
    for fy in sorted(int(y) for y in (hud_years or {}) if int(y) > saved.get("last", 9999)):
        now, before = hud_years[str(fy)], hud_years.get(str(fy - 1)) or {}
        for f, sizes in out.items():
            if f in now and f in before:
                for b, s in enumerate(sizes):
                    if s.get(str(fy - 2)) and before[f][b]:
                        s[str(fy - 1)] = round(s[str(fy - 2)] * now[f][b] / before[f][b], 2)
        extra += 1
    if out:
        print(f"  HUD FMR history: {len(out):,} counties, 5 sizes, {saved['years'][0]}-{saved['last'] - 1 + extra}")
    else:
        print("  (HUD FMR history unavailable)")
    return out


def fmr_history_read(text, us_rent_years):
    """HUD's history file -> {"last": fiscal year, "years": [...], "idx": {fips: [[index for each year] for each size]}}.
    Years when HUD changed which percentile it uses (45th to 40th in 1995, 50th in some areas) aren't rent changes:
    those years move with the BLS US rent index instead. New England counties average their towns."""
    rs = list(rows(text))
    head = {h: i for i, h in enumerate(rs[0])}
    full = lambda x: x + (1900 if x >= 80 else 2000)
    fy = sorted({int(h[3:5]) for h in head if re.fullmatch(r"fmr\d\d_2", h)}, key=full)
    usr = {int(y): v for y, v in (us_rent_years or {}).items()}
    years = [str(full(x) - 1) for x in fy]
    idx = {}
    for b in range(5):
        towns = {}  # county -> list of {year: (rent, percentile)}
        for r in rs[1:]:
            if len(r) < len(head):
                continue
            f = r[head["fips"]][:5]
            if f[:2] not in STATES:
                continue
            s = {}
            for x in fy:
                v, p = num(r[head[f"fmr{x:02d}_{b}"]]), num(r[head[f"fmr{x:02d}"]]) if f"fmr{x:02d}" in head else None
                if v and v > 0:
                    s[full(x) - 1] = (v, p)
            if s:
                towns.setdefault(f, []).append(s)
        for f, lst in towns.items():
            ys = sorted({y for s in lst for y in s})
            val = 100.0
            one = {str(ys[0]): val}
            for y0, y1 in zip(ys, ys[1:]):
                ch = []
                for s in lst:
                    if y0 in s and y1 in s:
                        (va, pa), (vb, pb) = s[y0], s[y1]
                        if pa == pb or pa is None or pb is None:
                            ch.append(math.log(vb / va))
                        elif usr.get(y0) and usr.get(y1):  # HUD changed its percentile: use the national rent change
                            ch.append(math.log(usr[y1] / usr[y0]))
                if not ch:
                    continue
                val *= math.exp(sum(ch) / len(ch))
                one[str(y1)] = round(val, 2)
            if len(one) >= 15:
                idx.setdefault(f, []).append([one.get(y) for y in years])
    return {"last": full(fy[-1]), "years": years, "idx": {f: v for f, v in idx.items() if len(v) == 5}}


def weighted_index(series, weights):
    """Joins several yearly indexes into one: each year's change is the weighted average of the members' changes."""
    years = sorted({y for s in series for y in s})
    out, val = {}, 100.0
    for a, b in zip(years, years[1:]):
        acc = [(math.log(s[b] / s[a]), w) for s, w in zip(series, weights) if a in s and b in s and w]
        tw = sum(w for _, w in acc)
        if not tw:
            continue
        if not out:
            out[a] = 100.0
        val *= math.exp(sum(c * w for c, w in acc) / tw)
        out[b] = round(val, 2)
    return out


# ---------- land share of home values (FHFA Working Paper 19-01, "Land Prices", June 2024) ----------
FHFA_LAND_URL = "https://fhfa.gov/document/land-prices_2024_20_june.xlsx"


def land_shares():
    """Share of a single-family home's value that is the land, latest year (2022), for ZIP codes, counties, metros,
    states and the US: {"year": "2022", "zip": {...}, "county": {...}, "metro": {...}, "state": {...}, "us": x}.
    Saved once (data_cache/land_share.json); FHFA updates it rarely."""
    cached = load_dcache("land_share.json")
    if cached:
        return cached
    try:
        with open(fetch_file(FHFA_LAND_URL, "fhfa_land.xlsx"), "rb") as f:
            path = f.read()
        # panel sheets: 3 ZIP codes, 4 counties, 5 metros (CBSAs), 6 states, 7 nation
        specs = {"zip": (3, "ZIP Code", 5), "county": (4, "FIPS", 5), "metro": (5, "CBSA Code", 5), "state": (6, "State FIPS", 2)}
        res = {}
        for lvl, (sheet, idcol, width) in specs.items():
            best, head = {}, None
            for r in xlsx_rows(path, sheet):
                if head is None:
                    if idcol in r:
                        head = {h.split("\r")[0].split("\n")[0]: i for i, h in enumerate(r)}
                    continue
                try:
                    pid, y, sh = r[head[idcol]].split(".")[0].zfill(width), int(r[head["Year"]]), float(r[head["Land Share of Property Value"]])
                except (ValueError, IndexError, KeyError):
                    continue
                if 0 < sh < 1 and (pid not in best or y > best[pid][0]):
                    best[pid] = (y, sh)
            res[lvl] = {pid: round(sh, 3) for pid, (y, sh) in best.items()}
            res.setdefault("_years", set()).update(y for y, _ in best.values())
        nat, head = None, None
        for r in xlsx_rows(path, 7):
            if head is None:
                if "Year" in r:
                    head = {h.split("\r")[0].split("\n")[0]: i for i, h in enumerate(r)}
                continue
            try:
                y, sh = int(r[head["Year"]]), float(r[head["Land Share of Property Value"]])
            except (ValueError, IndexError, KeyError):
                continue
            if nat is None or y > nat[0]:
                nat = (y, sh)
        years = res.pop("_years")
        if len(res.get("zip", {})) < 5000 or not nat:
            raise ValueError(f"only {len(res.get('zip', {}))} ZIP codes")
        res["us"], res["year"] = round(nat[1], 3), str(max(years))
        save_dcache("land_share.json", res)
        print(f"  FHFA land share: {len(res['zip']):,} ZIPs, {len(res['county']):,} counties ({res['year']}), US {res['us']}")
        return res
    except Exception as e:
        print(f"  (FHFA land share unavailable: {e})")
        return {}


# ZIP-level insurance and land share, filled in by insurance_and_land() and read by build_zips()
ZIP_INS, ZIP_LAND, COUNTY_FALLBACK = {}, {}, {}


def insurance_and_land(A, metro_counties):
    """Home insurance and land share for every place (Premium; used by "Buy now or wait a year?").
    ins_prem: the average yearly premium per policy, 2018-2022 (Treasury). Counties = the median of their ZIP codes;
    metros and states = averages of their counties weighted by homes; the US = the average of all ZIP codes.
    ins_est: the same 2018-2022 premiums, plus today's estimate (the map's "Home insurance per year"). The 2022 premium is brought up to date with BLS's homeowners-insurance price index
    (which matched the national premium change in 2018-2022: +7.0% vs +6.5%), plus the state's own extra yearly
    trend over 2018-2022 (premiums in California rose 21% while the index rose 7%), kept within -3% and +5% a year.
    land_share: FHFA's share of a single-family home's value that is the land (ZIP, else county, metro, state)."""
    global ZIP_INS, ZIP_LAND
    ins, ix, land = home_insurance(), insurance_index(), land_shares()
    try:
        zc = zcta_counties()
    except Exception:
        zc = {}
    if ins and ix:
        idx = {d: v for d, v in load_dcache("fred_PCU5241265241262.json").items()}
        pyear = lambda y: sum(v for d, v in idx.items() if d.startswith(y)) / max(1, sum(1 for d in idx if d.startswith(y)))
        ppi_4y = pyear("2022") / pyear("2018")
        by_st = {}
        for z, s in ins.items():
            if s.get("2018") and s.get("2022") and zc.get(z):
                by_st.setdefault(zc[z][:2], []).append(s["2022"] / s["2018"])
        trend = {}
        for st, g in by_st.items():
            g.sort()
            if len(g) >= 20:
                trend[st] = min(1.05, max(0.97, (g[len(g) // 2] / ppi_4y) ** 0.25))
        yrs = (int(ix["date"][:4]) + (int(ix["date"][5:7]) - 0.5) / 12) - 2022.5  # mid-2022 to the latest month
        price = ix["now"] / ix["base"]
        today = lambda p, st: int(round(p * price * trend.get(st, 1) ** yrs / 10) * 10)
        est_year = ix["date"][:4]
        # the full years between 2022 and this year (2023, 2024, 2025...): the 2022 premium moved with that year's
        # average of the index and the state's trend, so the chart has no gap between 2022 and today
        mid = [y for y in sorted(ix.get("years") or {}) if "2022" < y < est_year]
        between = lambda p, st: {y: int(round(p * ix["years"][y] / ix["base"] * trend.get(st, 1) ** (int(y) - 2022) / 10) * 10)
                                 for y in mid}
        ZIP_INS = {}
        for z, s in ins.items():
            st = (zc.get(z) or "")[:2]
            if s.get("2022") and st:
                ZIP_INS[z] = {"ins_prem": dict(s), "ins_est": {**s, **between(s["2022"], st), est_year: today(s["2022"], st)}}
        by_county = {}
        for z, s in ins.items():
            if s.get("2022") and zc.get(z):
                by_county.setdefault(zc[z], []).append(s)
        for c, lst in by_county.items():
            a = A["county"].setdefault(c, {})
            prem = {}
            for y in ("2018", "2019", "2020", "2021", "2022"):
                vals = sorted(s[y] for s in lst if s.get(y))
                if vals:
                    prem[y] = vals[len(vals) // 2]
            a["ins_prem"] = prem
            a["ins_est"] = {**prem, **between(prem["2022"], c[:2]), est_year: today(prem["2022"], c[:2])}
        st_groups = {}
        for c in by_county:
            st_groups.setdefault(c[:2], []).append(c)
        for lvl, groups in (("metro", metro_counties), ("state", st_groups)):
            for pid, members in groups.items():
                acc = [(A["county"][c], latest_annual(A["county"][c]).get("units") or 1) for c in members
                       if c in A["county"] and A["county"][c].get("ins_prem")]
                if not acc:
                    continue
                tw = sum(w for _, w in acc)
                a = A[lvl].setdefault(pid, {})
                a["ins_prem"] = {y: int(round(sum(x["ins_prem"].get(y, x["ins_prem"]["2022"]) * w for x, w in acc) / tw))
                                 for y in ("2018", "2019", "2020", "2021", "2022")}
                a["ins_est"] = {**a["ins_prem"], **{y: int(round(sum(x["ins_est"][y] * w for x, w in acc) / tw / 10) * 10)
                                                    for y in mid + [est_year]}}
        us = {y: int(round(sum(s[y] for s in ins.values() if s.get(y)) / max(1, sum(1 for s in ins.values() if s.get(y)))))
              for y in ("2018", "2019", "2020", "2021", "2022")}
        A["us"]["US"]["ins_prem"] = us
        A["us"]["US"]["ins_est"] = {**us, **between(us["2022"], ""), est_year: int(round(us["2022"] * price / 10) * 10)}
        print(f"  home insurance today ({ix['date']}): index x{price:.3f}, {len(ZIP_INS):,} ZIPs, "
              f"{len(by_county):,} counties, US ${A['us']['US']['ins_est'][est_year]:,}")
    if land:
        ly = land.get("year") or "2022"
        for lvl in ("county", "metro", "state"):
            for pid, sh in (land.get(lvl) or {}).items():
                A[lvl].setdefault(pid, {})["land_share"] = {ly: sh}
        if land.get("us"):
            A["us"]["US"]["land_share"] = {ly: land["us"]}
        ZIP_LAND = {z: {ly: sh} for z, sh in (land.get("zip") or {}).items()}
    # ZIP codes without their own figures use their county's (kept here for build_zips)
    for c, a in A["county"].items():
        COUNTY_FALLBACK[c] = {k: a[k] for k in ("ins_prem", "ins_est", "land_share") if a.get(k)}
    return {"ins_index": ix} if ix else {}


# ---------- transportation noise (BTS National Transportation Noise Map, by census tract) ----------
def read_dbf(data, wanted):
    """Yield {field: text} for each record of a .dbf table (the attribute table of a shapefile)."""
    import struct
    nrec, hlen, rlen = struct.unpack("<IHH", data[4:12])
    fields, pos, off = [], 32, 1
    while data[pos] != 0x0D:
        name = data[pos:pos + 11].split(b"\x00")[0].decode("latin-1")
        flen = data[pos + 16]
        fields.append((name, off, flen))
        off += flen
        pos += 32
    keep = [(n, o, l) for n, o, l in fields if n in wanted]
    for i in range(nrec):
        start = hlen + i * rlen
        if data[start:start + 1] == b"*":
            continue  # deleted record
        yield {n: data[start + o:start + o + l].decode("latin-1").strip() for n, o, l in keep}


def noise_levels():
    """Population-weighted road, rail and aircraft noise (dB) and the share of residents exposed to 60 dB or more,
    by county and ZIP code. Tract figures from Seto and Huang (2023), University of Washington, built on the US DOT
    National Transportation Noise Map. Kept in data_cache/noise.json."""
    cached = load_dcache("noise.json")
    if cached:
        return cached
    bands = [("ns4050n", 47.5), ("ns5060n", 55), ("ns6070n", 65), ("ns7080n", 75), ("ns8090n", 85), ("ns90n", 90)]
    tracts = {}
    for name in ("conus_shp.zip", "AK_HI_shp.zip"):
        try:
            path = fetch_file("https://www.edmundseto.com/NTNE_map/" + name, "noise_" + name)
        except Exception as e:
            print(f"  (noise data unavailable: {e})")
            continue
        with zipfile.ZipFile(path) as z:
            for n in z.namelist():
                if not n.lower().endswith(".dbf"):
                    continue
                for rec in read_dbf(z.read(n), {"GEOID", "estimat"} | {b for b, _ in bands}):
                    pop = num(rec.get("estimat")) or 0
                    ns = [(num(rec.get(b)) or 0, mid) for b, mid in bands]
                    exposed = sum(x for x, _ in ns)
                    if not rec.get("GEOID") or not pop:
                        continue
                    db = sum(x * mid for x, mid in ns) / exposed if exposed else None
                    loud = sum(x for (x, mid) in ns if mid >= 65) / pop * 100
                    tracts[rec["GEOID"].zfill(11)] = (pop, db, min(loud, 100))
    if not tracts:
        return {}
    county = {}
    for t, (pop, db, loud) in tracts.items():
        a = county.setdefault(t[:5], [0.0, 0.0, 0.0, 0.0])
        if db is not None:
            a[0] += db * pop
            a[1] += pop
        a[2] += loud * pop
        a[3] += pop
    rel = fetch("https://www2.census.gov/geo/docs/maps-data/data/rel/zcta_tract_rel_10.txt", "zcta_tract10.txt")
    lines = rel.decode("utf-8-sig", "replace").splitlines()
    head = lines[0].split(",")
    zi, gi, pi = head.index("ZCTA5"), head.index("GEOID"), head.index("POPPT")
    zips = {}
    for line in lines[1:]:
        t = line.split(",")
        if len(t) <= pi or t[gi] not in tracts:
            continue
        w = num(t[pi]) or 0
        if not w:
            continue
        pop, db, loud = tracts[t[gi]]
        a = zips.setdefault(t[zi], [0.0, 0.0, 0.0, 0.0])
        if db is not None:
            a[0] += db * w
            a[1] += w
        a[2] += loud * w
        a[3] += w
    pack = lambda d: {k: {"noise_db": round(a[0] / a[1], 1) if a[1] else None, "noise_loud": round(a[2] / a[3], 1)} for k, a in d.items() if a[3]}
    res = {"county": pack(county), "zip": pack(zips)}
    save_dcache("noise.json", res)
    print(f"  noise: {len(tracts):,} tracts, {len(res['county']):,} counties, {len(res['zip']):,} ZIPs")
    return res


def archive_forecasts(fc_hist, zmetro):
    """Earlier Zillow metro forecasts (2022 onwards) from the Internet Archive's saved copies of Zillow's file.
    Runs once; the results are kept in data_cache/forecast.json."""
    cdx = ("https://web.archive.org/cdx/search/cdx?url=files.zillowstatic.com/research/public_csvs/zhvf_growth/Metro_zhvf_growth_uc_sfrcondo"
           "&matchType=prefix&filter=statuscode:200&fl=timestamp,original&collapse=digest")
    try:
        listing = fetch(cdx, "wayback_fc.txt", PLAIN, timeout=120, tries=2).decode()
    except Exception as e:
        print(f"  (Internet Archive unavailable: {e})")
        return False
    snaps = [line.split(" ", 1) for line in listing.splitlines() if " " in line]
    snaps.sort(key=lambda s: ("_sm_sa_" in s[1], s[0]))  # the seasonally adjusted file wins for the same month
    got = 0
    for ts, orig in snaps:
        try:
            data = fetch(f"https://web.archive.org/web/{ts}id_/{orig}", f"wayback_fc_{ts}.csv", PLAIN, timeout=120, tries=2)
        except Exception:
            continue
        time.sleep(1)
        r = rows(data)
        head = next(r)
        if "BaseDate" not in head or "RegionName" not in head:
            continue
        bi, ni, last = head.index("BaseDate"), head.index("RegionName"), len(head) - 1  # last column: 12 months ahead
        recs = {}
        for row in r:
            if len(row) > last and row[bi] and (v := num(row[last])) is not None:
                recs[row[ni]] = (row[bi][:7], v)
        for cbsa, (month, v) in zmetro(recs).items():
            fc_hist.setdefault(cbsa, {})[month] = round(v, 2)
        got += 1
    print(f"  {got} archived Zillow forecasts")
    return got > 0


def mortgage_rate():
    """Latest weekly 30-year fixed rate (Freddie Mac's weekly survey) and its monthly history.
    Freddie Mac's own file first (FRED often stalls requests from GitHub's servers), then FRED."""
    weekly = []  # (YYYY-MM-DD, rate)
    try:
        data = fetch("https://www.freddiemac.com/pmms/docs/PMMS_history.csv", "pmms_history.csv", PLAIN, timeout=60, tries=2)
        r = rows(data)
        head = [h.strip().lower() for h in next(r)]
        di, vi = head.index("date"), head.index("pmms30")
        for row in r:
            if len(row) > vi and (v := num(row[vi])) is not None:
                m, d, y = (row[di].split("/") + ["", "", ""])[:3]
                if y:
                    weekly.append((f"{y}-{int(m):02d}-{int(d):02d}", v))
        weekly.sort()
    except Exception as e:
        print(f"  (Freddie Mac unavailable: {e}); trying FRED")
    if not weekly:
        data = fetch("https://fred.stlouisfed.org/graph/fredgraph.csv?id=MORTGAGE30US", "fred_mortgage.csv", PLAIN, timeout=40, tries=2)
        weekly = [(r[0], num(r[1])) for r in list(rows(data))[1:] if len(r) == 2 and num(r[1]) is not None]
    by_month = {}
    for day, v in weekly:
        by_month.setdefault(day[:7], []).append(v)
    monthly = {m: round(sum(vs) / len(vs), 2) for m, vs in sorted(by_month.items())}  # each month's average (since April 1971)
    return monthly, weekly[-1][1], weekly[-1][0]


def home_equity():
    """US households' homes: market value, mortgage debt and owners' equity, every quarter since 1945, in trillions of
    dollars (Federal Reserve Financial Accounts, Z.1, table B.101). Keyed by the quarter's last month ("2026-06")."""
    cached = load_dcache("equity.json") or {}
    try:
        data = fetch("https://www.federalreserve.gov/releases/z1/current/z1_csv_files.zip", "fed_z1.zip", PLAIN, timeout=180, tries=2)
        zf = zipfile.ZipFile(io.BytesIO(data))
        name = next(n for n in zf.namelist() if n.endswith("S1M_b.csv"))  # households and nonprofits, balance sheet
        r = csv.reader(io.StringIO(zf.read(name).decode("utf-8", "replace")))
        head = next(r)
        ix = {k: next(i for i, h in enumerate(head) if h.startswith(k)) for k in ("LM155035015", "FL153165105")}
        out = {}
        for row in r:
            m = re.match(r"(\d{4}):Q([1-4])$", row[0] if row else "")
            if not m:
                continue
            val, debt = num(row[ix["LM155035015"]]), num(row[ix["FL153165105"]])
            if val and debt is not None:
                out[f"{m.group(1)}-{int(m.group(2)) * 3:02d}"] = [round(val / 1e6, 3), round(debt / 1e6, 3)]
        if len(out) < 200:
            raise ValueError(f"only {len(out)} quarters")
        save_dcache("equity.json", out)
        print(f"  Home equity (Fed Z.1): {min(out)} to {max(out)}")
        return out
    except Exception as e:
        print(f"  (Fed Z.1 not available: {e}); using the saved copy")
        return cached


def stock_market():
    """The market value of all US corporate stocks (Federal Reserve Financial Accounts, Z.1, series LM893064105, all
    sectors' corporate equities, $ millions), as yearly averages of its quarters since 1945 plus the latest quarter.
    A government yardstick for the stock market ("In US stocks" in the Premium "What did owning here really earn?").
    It also grows when new shares are issued, so it is a rough stand-in for a stock index, not a fund's return."""
    cached = load_dcache("stocks.json") or {}
    try:
        data = fetch("https://www.federalreserve.gov/releases/z1/current/z1_csv_files.zip", "fed_z1.zip", PLAIN, timeout=180, tries=2)
        zf = zipfile.ZipFile(io.BytesIO(data))
        q = {}
        for name in zf.namelist():
            if not name.endswith(".csv"):
                continue
            r = csv.reader(io.StringIO(zf.read(name).decode("utf-8", "replace")))
            head = next(r)
            col = next((i for i, h in enumerate(head) if h == "LM893064105.Q"), None)
            if col is None:
                continue
            for row in r:
                m = re.match(r"(\d{4}):Q([1-4])$", row[0] if row else "")
                v = num(row[col]) if m and len(row) > col else None
                if v:
                    q[(int(m.group(1)), int(m.group(2)))] = v
            break
        if len(q) < 200:
            raise ValueError(f"only {len(q)} quarters")
        by = {}
        for (y, _), v in q.items():
            by.setdefault(y, []).append(v)
        last = max(q)
        out = {"y": {str(y): round(sum(v) / len(v)) for y, v in sorted(by.items()) if len(v) == 4},
               "now": round(q[last]), "now_q": f"{last[0]}-Q{last[1]}"}
        save_dcache("stocks.json", out)
        print(f"  US stocks (Fed Z.1): {min(out['y'])} to {out['now_q']}")
        return out
    except Exception as e:
        print(f"  (Fed Z.1 stocks not available: {e}); using the saved copy")
        return cached or None


RATE_MIX_KEYS = ("PCT_INTRATE_LT_3", "PCT_INTRATE_3_4", "PCT_INTRATE_4_5", "PCT_INTRATE_5_6", "PCT_INTRATE_GE_6", "AVE_INTRATE")


def rate_mix():
    """Share of all outstanding mortgages by interest rate (<3%, 3-4, 4-5, 5-6, 6%+) and their average rate, every
    quarter since 2013, for the US and each state (FHFA National Mortgage Database). {"US"|state fips: {"YYYY-MM": [6 values]}}."""
    cached = load_dcache("rate_mix.json") or {}
    out = {}
    try:
        for name, level in (("nmdb-outstanding-mortgage-statistics-national-census-areas-quarterly", "National"),
                            ("nmdb-outstanding-mortgage-statistics-states-quarterly", "State")):
            data = fetch(f"https://www.fhfa.gov/document/d/nmdb/{name}.zip", f"{name}.zip", PLAIN, timeout=180, tries=2)
            zf = zipfile.ZipFile(io.BytesIO(data))
            with zf.open(zf.namelist()[0]) as f:
                for row in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
                    if row["GEOLEVEL"] != level or row["MARKET"] != "All Mortgages" or row["SERIESID"] not in RATE_MIX_KEYS or row["SUPPRESSED"] == "1":
                        continue
                    pid = "US" if level == "National" else ABBR_TO_FIPS.get(row["GEOID"].upper())
                    v = num(row["VALUE1"])
                    m = re.match(r"(\d{4})Q([1-4])$", row["PERIOD"])
                    if not pid or v is None or not m:
                        continue
                    rec = out.setdefault(pid, {}).setdefault(f"{m.group(1)}-{int(m.group(2)) * 3:02d}", [None] * 6)
                    rec[RATE_MIX_KEYS.index(row["SERIESID"])] = v
        if len(out.get("US", {})) < 20:
            raise ValueError("national figures missing")
        save_dcache("rate_mix.json", out)
        print(f"  Mortgage rate mix (FHFA): {len(out) - 1} states, through {max(out['US'])}")
        return out
    except Exception as e:
        print(f"  (FHFA mortgage rate mix not available: {e}); using the saved copy")
        return cached


def treasury_10y():
    """The 10-year Treasury yield (constant maturity), every month's average since January 1962, plus the latest day,
    from the Federal Reserve's H.15 release. Saved, so a failed download keeps the last copy."""
    cached = load_dcache("t10.json") or {}
    url = ("https://www.federalreserve.gov/datadownload/Output.aspx?rel=H15&series=bf17364827e38702b42a58cf8eaa3f78"
           "&lastobs=&from=&to=&filetype=csv&label=include&layout=seriescolumn")
    try:
        data = fetch(url, "fed_h15.csv", PLAIN, timeout=120, tries=2)
        r = rows(data)
        col = None
        days = []
        for row in r:
            if row and row[0] == "Time Period":
                col = next(i for i, h in enumerate(row) if h.startswith("RIFLGFCY10"))
                continue
            if col is not None and len(row) > col and re.match(r"\d{4}-\d\d-\d\d$", row[0]) and (v := num(row[col])) is not None:
                days.append((row[0], v))
        if len(days) < 5000:
            raise ValueError(f"only {len(days)} days")
        by_month = {}
        for d, v in days:
            by_month.setdefault(d[:7], []).append(v)
        out = {"monthly": {m: round(sum(vs) / len(vs), 2) for m, vs in sorted(by_month.items())}, "now": days[-1][1], "date": days[-1][0]}
        save_dcache("t10.json", out)
        print(f"  10-year Treasury: {min(out['monthly'])} to {out['date']} ({out['now']}%)")
        return out
    except Exception as e:
        print(f"  (10-year Treasury not available: {e}); using the saved copy")
        return cached


def fred_series(sid, min_rows=50):
    """One FRED series as {"YYYY-MM-DD": value} (free CSV, no key). Saved, so a failed download keeps the last copy."""
    cached = load_dcache(f"fred_{sid}.json") or {}
    try:
        data = fetch(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}", f"fred_{sid}.csv", PLAIN, timeout=60, tries=2)
        out = {r[0]: num(r[1]) for r in list(rows(data))[1:] if len(r) == 2 and re.match(r"\d{4}-\d\d-\d\d$", r[0]) and num(r[1]) is not None}
        if len(out) < max(min_rows, len(cached) * 0.9):
            raise ValueError(f"only {len(out)} rows")
        save_dcache(f"fred_{sid}.json", out)
        return out
    except Exception as e:
        print(f"  (FRED {sid} not available: {e}); using the saved copy")
        return cached


# Existing homes sold in the whole country each year: the National Association of REALTORS® year-end totals, as
# published in its January press releases (one figure a year, rounded to 10,000). Add the new year's total each
# January; a year without one is left off the cash vs. mortgage chart.
NAR_EXISTING = {2018: 5_340_000, 2019: 5_340_000, 2020: 5_640_000, 2021: 6_120_000, 2022: 5_030_000,
                2023: 4_090_000, 2024: 4_060_000, 2025: 4_060_000}


def cash_vs_mortgage(hmda):
    """How the country's home purchases were paid for, each year (estimate): all homes sold = new homes (Census,
    FRED HSN1FNSA) + existing homes (NAR); bought with a mortgage = first-lien purchase mortgages made (HMDA), split by
    loan type; the rest = cash. Plus the cash share of new homes alone (Census, quarterly since 1988, summed by year).
    {"YYYY": [cash %, conventional %, FHA %, VA %, USDA %, new-home cash % or None, mortgages, homes sold]}."""
    def by_year(s, n):
        y = {}
        for d, v in s.items():
            y.setdefault(int(d[:4]), []).append(v)
        return {k: sum(v) * 1000 for k, v in y.items() if len(v) == n}
    new = by_year(fred_series("HSN1FNSA", 100), 12)
    fin = {sid: by_year(fred_series(sid, 100), 4) for sid in ("HSTFC", "HSTFCM", "HSTFFHAI", "HSTFVAG")}
    out = {}
    for y, h in sorted((hmda or {}).items()):
        st = h.get("state") or {}
        loans = sum((a.get("origs") or 0) for a in st.values())
        sold = (new.get(y) or 0) + (NAR_EXISTING.get(y) or 0)
        if not loans or not new.get(y) or not NAR_EXISTING.get(y):
            if loans and not NAR_EXISTING.get(y):
                print(f"  (cash vs. mortgage: no existing-home sales total for {y} yet; add it to NAR_EXISTING)")
            continue
        typ = [sum((a.get("origs") or 0) * (a.get(k) or 0) / 100 for a in st.values()) for k in ("conv_pct", "fha_pct", "va_pct", "usda_pct")]
        tot = sum(typ) or loans
        typ = [t / tot * loans / sold * 100 for t in typ]  # each loan type as a share of all homes sold
        newall = sum(fin[s].get(y) or 0 for s in fin)
        new_cash = fin["HSTFC"][y] / newall * 100 if fin["HSTFC"].get(y) and newall else None
        out[str(y)] = [round(max(0, 100 - loans / sold * 100), 2)] + [round(t, 2) for t in typ] + [
            None if new_cash is None else round(new_cash, 2), loans, round(sold)]
    if out:
        last = max(out)
        print(f"  Cash vs. mortgage: {min(out)} to {last}; {last}: {out[last][0]}% cash")
    return out


def _xlsx_quarters(data, sheet_no, date_col, val_col):
    """{"YYYY-Qn": value} from an Excel sheet whose date column holds Excel day numbers."""
    out = {}
    for row in xlsx_rows(data, sheet_no):
        if len(row) <= max(date_col, val_col):
            continue
        d, v = num(row[date_col]), num(row[val_col])
        if d is None or v is None or d < 10000:
            continue
        day = date.fromordinal(date(1899, 12, 30).toordinal() + int(d))  # Excel day number -> date
        out[f"{day.year}-Q{(day.month - 1) // 3 + 1}"] = round(v, 2)
    return out


def rstar_estimates():
    """Two model estimates of R*, the neutral real interest rate, quarterly: the New York Fed's Holston-Laubach-Williams
    (since 1961) and the Richmond Fed's Lubik-Matthes (median, since 1967). Saved, so a failed download keeps the last copy."""
    cached = load_dcache("rstar_models.json") or {}
    out = {"hlw": cached.get("hlw", {}), "lm": cached.get("lm", {})}
    try:
        data = fetch("https://www.newyorkfed.org/medialibrary/media/research/economists/williams/data/Holston_Laubach_Williams_current_estimates.xlsx",
                     "nyfed_hlw.xlsx", UA, timeout=90, tries=2)
        hlw = _xlsx_quarters(data, 2, 0, 10)  # sheet "HLW Estimates": column A = date, column K = US r*
        if len(hlw) < 200:
            raise ValueError(f"only {len(hlw)} quarters")
        out["hlw"] = hlw
    except Exception as e:
        print(f"  (NY Fed R* not available: {e}); using the saved copy")
    try:
        data = fetch("https://www.richmondfed.org/-/media/RichmondFedOrg/research/economists/bios/data/lubik_matthes_natural_rate_interest.xlsx",
                     "richfed_lm.xlsx", UA, timeout=90, tries=2)
        lm = _xlsx_quarters(data, 1, 0, 2)  # column A = date, column C = median estimate
        if len(lm) < 150:
            raise ValueError(f"only {len(lm)} quarters")
        out["lm"] = lm
    except Exception as e:
        print(f"  (Richmond Fed R* not available: {e}); using the saved copy")
    save_dcache("rstar_models.json", out)
    return out


def policy_rates():
    """The Fed funds rate (monthly since 1954; this month = average of the days so far) and the "Real Fed rate vs. R*"
    chart: the Fed funds rate minus expected inflation over the next 12 months (Cleveland Fed, since 1982; before that the
    past 12 months of core PCE inflation), against four R* estimates: [NY Fed model, Richmond Fed model,
    Fed officials' longer-run rate minus the 2% target, bond market 5-year real rate 5 years ahead (TIPS)].
    Rows: [period ("YYYY-Qn", then "YYYY-MM" after the last model quarter), real rate, Fed rate, expected inflation,
    1 if this month's expectation isn't out yet, [4 R* values or null], real rate with past inflation, "c"|"p"]."""
    ff_m, dff = fred_series("FEDFUNDS", 500), fred_series("DFF", 20000)
    cle, pce = fred_series("EXPINF1YR", 400), fred_series("PCEPILFE", 600)
    sep, d5, d10 = fred_series("FEDTARMDLR", 20), fred_series("DFII5", 4000), fred_series("DFII10", 4000)
    models = rstar_estimates()
    if not ff_m or not models.get("hlw"):
        return {}, {}
    def by_month(d):  # daily values -> monthly averages
        g = {}
        for k, v in d.items():
            g.setdefault(k[:7], []).append(v)
        return {m: sum(v) / len(v) for m, v in g.items()}
    ffm = {k[:7]: v for k, v in ff_m.items()}
    ffm.update({m: v for m, v in by_month(dff).items() if m not in ffm or m >= max(ffm)})  # newest month from the daily rate
    clem, pcem = {k[:7]: v for k, v in cle.items()}, {k[:7]: v for k, v in pce.items()}
    mkt_d = {k: 2 * d10[k] - d5[k] for k in d10 if k in d5}
    mktm = by_month(mkt_d)
    sep_pts = sorted((k, v - 2.0) for k, v in sep.items())

    def avg(d, ms):
        v = [d[m] for m in ms if m in d]
        return sum(v) / len(v) if len(v) == len(ms) else None

    def past_infl(ms):  # core PCE over these months vs the same months a year earlier, in %
        a, b = avg(pcem, ms), avg(pcem, [months_back(m, 12) for m in ms])
        return (a / b - 1) * 100 if a and b else None

    def sep_at(m):
        v = None
        for k, x in sep_pts:
            if k[:7] <= m:
                v = x
        return v

    hlw, lm = models["hlw"], models["lm"]
    last_q = max(max(hlw), max(lm) if lm else "")
    rows_out, last_cle = [], None
    q = "1961-Q1"
    while q <= last_q:
        y, n = int(q[:4]), int(q[-1])
        ms = [f"{y}-{m:02d}" for m in range(3 * n - 2, 3 * n + 1)]
        f, e_c, e_p = avg(ffm, ms), avg(clem, ms), past_infl(ms)
        carry = lambda d: d.get(q, d[max(d)] if d and q > max(d) else None)
        r = [carry(hlw), carry(lm) if lm else None, sep_at(ms[-1]), avg(mktm, ms)]
        if f is not None and (e_c is not None or e_p is not None):
            e, src = (e_c, "c") if e_c is not None else (e_p, "p")
            rows_out.append([q, round(f - e, 2), round(f, 2), round(e, 2), 0, [None if x is None else round(x, 2) for x in r],
                             None if e_p is None else round(f - e_p, 2), src])
        y, n = (y, n + 1) if n < 4 else (y + 1, 1)
        q = f"{y}-Q{n}"
    m = f"{last_q[:4]}-{int(last_q[-1]) * 3 + 1:02d}" if int(last_q[-1]) < 4 else f"{int(last_q[:4]) + 1}-01"
    last_pce = None
    while m <= max(ffm):
        f = ffm[m]
        e_p = past_infl([months_back(m, 2), months_back(m, 1), m])
        if e_p is not None:
            last_pce = e_p
        if m in clem:
            e, est = clem[m], 0
            last_cle = e
        else:
            e, est = (last_cle if last_cle is not None else clem[max(clem)]), 1
        r = [hlw[max(hlw)], lm[max(lm)] if lm else None, sep_at(m), mktm.get(m)]
        rows_out.append([m, round(f - e, 2), round(f, 2), round(e, 2), est, [None if x is None else round(x, 2) for x in r],
                         None if last_pce is None else round(f - last_pce, 2), "c"])
        y, mo = int(m[:4]), int(m[5:])
        m = f"{y}-{mo + 1:02d}" if mo < 12 else f"{y + 1}-01"
    fed = {"monthly": {k: round(v, 2) for k, v in sorted(ffm.items())}, "now": dff[max(dff)] if dff else None, "date": max(dff) if dff else None}
    rstar = {"rows": rows_out, "last": {"hlw": max(hlw), "lm": max(lm) if lm else None, "sep": sep_pts[-1][0] if sep_pts else None,
                                        "mkt": max(mkt_d) if mkt_d else None, "cle": max(clem) if clem else None, "ff": fed["date"]}}
    print(f"  Fed funds rate since {min(ffm)}; R* chart {rows_out[0][0]} to {rows_out[-1][0]}")
    return fed, rstar


def money_supply_growth(m2):
    """The M2 money supply (Federal Reserve H.6, seasonally adjusted, monthly since 1959, via FRED M2SL): its change from
    the same month a year earlier in % (monthly since 1960), the latest month and the latest level ($ billions)."""
    mm = {k[:7]: v for k, v in (m2 or {}).items() if v}
    yoy = {m: round((v / mm[months_back(m, 12)] - 1) * 100, 2) for m, v in sorted(mm.items()) if mm.get(months_back(m, 12))}
    if len(yoy) < 100:
        print(f"  (money supply growth: only {len(yoy)} months; left out)")
        return {}
    last = max(yoy)
    print(f"  Money supply (M2) growth {min(yoy)} to {last}; {last}: {yoy[last]}%")
    return {"yoy": yoy, "date": last, "level": round(mm[last], 1)}


def nominal_gdp():
    """Nominal GDP, quarterly, $ billions, as {"YYYY-MM-01": value} (FRED GDP). When FRED is down or its saved copy is
    over 7 months old, the BEA's own file of all quarterly national accounts (about 35 MB, series A191RC, $ millions)
    is read instead and saved as FRED's copy: on 2026-12-11 FRED stopped answering for hours."""
    s = fred_series("GDP", min_rows=200)
    if s and max(s) >= date.fromordinal(date.today().toordinal() - 215).isoformat():
        return s
    try:
        data = fetch("https://apps.bea.gov/national/Release/TXT/NipaDataQ.txt", "bea_nipa_q.txt", UA, timeout=180, tries=2)
        out = {}
        for r in csv.reader(io.StringIO(data.decode("utf-8", "replace"))):
            if len(r) == 3 and r[0] == "A191RC" and re.fullmatch(r"\d{4}Q[1-4]", r[1]):
                v = num(r[2].replace(",", ""))
                if v:
                    out[f"{r[1][:4]}-{(int(r[1][-1]) - 1) * 3 + 1:02d}-01"] = round(v / 1000, 3)
        if len(out) < max(200, len(s) * 0.9):
            raise ValueError(f"only {len(out)} quarters")
        save_dcache("fred_GDP.json", out)
        print(f"  Nominal GDP from the BEA's file (FRED unavailable), to {max(out)}")
        return out
    except Exception as e:
        print(f"  (BEA GDP not available: {e})")
        return s


# ---------- all the money, debt and dollars in the world (free charts: BIS data may only be shown without a charge) ----------
BIS_BULK = "https://data.bis.org/static/bulk/{}_csv_col.zip"
EURO_AREA = set("AUT BEL BGR CYP DEU ESP EST FIN FRA GRC HRV IRL ITA LTU LUX LVA MLT NLD PRT SVK SVN".split())
# China's M2 at the end of the year (trillion yuan, People's Bank of China), for years the World Bank doesn't have yet.
CHINA_M2 = {2025: 340.29}
# The euro area's M2 at the end of the years before world_money() starts ($ trillions, European Central Bank)
EURO_EARLY = {"1999": 4.098, "2000": 3.933}


def bis_series(dataset, keep, timeout=60, tries=2):
    """Series from one of the BIS's bulk files (one row per series, one column per quarter):
    {keep(row as a dict of its codes): {"YYYY-MM": value}}, for the rows where keep() returns a name."""
    zf = zipfile.ZipFile(io.BytesIO(fetch(BIS_BULK.format(dataset), f"bis_{dataset}.zip", PLAIN, timeout=timeout, tries=tries)))
    out = {}
    with zf.open(zf.namelist()[0]) as raw:
        r = csv.reader(io.TextIOWrapper(raw, encoding="utf-8-sig"))
        head = next(r)
        codes = [(i, h) for i, h in enumerate(head) if re.fullmatch(r"[A-Z][A-Z0-9_]+", h)]
        quarters = [(i, f"{h[:4]}-{int(h[6]) * 3:02d}") for i, h in enumerate(head) if re.fullmatch(r"\d{4}-Q[1-4]", h)]
        for row in r:
            name = keep({h: row[i] for i, h in codes})
            if name:
                out[name] = {q: v for i, q in quarters if i < len(row) and (v := num(row[i])) is not None}
    return out


def world_debt():
    """Everything the world owes (governments, companies and households; not banks), quarterly since 2001 in $ trillions,
    split by currency (our estimate from two BIS datasets): each country's own debt counts in its own currency (total
    credit), and dollars, euros and yen borrowed by people outside those countries (global liquidity indicators) are moved
    to that currency. {"debt": {"YYYY-MM": [dollar, yuan, euro, yen, others]}, "owed": {"YYYY-MM": $ borrowed outside the US}}"""
    cached = load_dcache("world_debt.json") or {}
    try:
        g = bis_series("WS_GLI", lambda s: s["CURR_DENOM"] if s["CURR_DENOM"] == s["UNIT_MEASURE"] and s["BORROWERS_CTY"] == "3P"
                       and s["BORROWERS_SECTOR"] == "N" and s["LENDERS_SECTOR"] == "A" and s["L_POS_TYPE"] == "I" and s["L_INSTR"] == "B" else None)
        c = bis_series("WS_TC", lambda s: f"{s['BORROWERS_CTY']}.{s['UNIT_TYPE']}" if s["BORROWERS_CTY"] in ("5A", "US", "CN", "XM", "JP") and s["TC_BORROWERS"] == "C"
                       and s["TC_LENDERS"] == "A" and s["TC_ADJUST"] == "A" and s["VALUATION"] == "M" and s["UNIT_TYPE"] in ("USD", "XDC") else None)
        debt = {}
        for q, total in sorted(c["5A.USD"].items()):  # (credit: $ billions; borrowed abroad: millions of the currency)
            try:
                usd = c["US.USD"][q] + g["USD"][q] / 1000
                eur = c["XM.USD"][q] + g["EUR"][q] / 1000 * c["XM.USD"][q] / c["XM.XDC"][q]
                jpy = c["JP.USD"][q] + g["JPY"][q] / 1000 * c["JP.USD"][q] / c["JP.XDC"][q]
                parts = [usd, c["CN.USD"][q], eur, jpy]
            except KeyError:
                continue
            parts.append(total - sum(parts))
            if min(parts) <= 0:
                raise ValueError(f"a negative share in {q}")
            debt[q] = [round(x / 1000, 2) for x in parts]
        # each home's own debt at the end of every year it is known, for the debt-to-money chart
        home = {k: {q[:4]: round(v / 1000, 4) for q, v in c[a].items() if q[5:] == "12" and q >= "1959"}
                for k, a in (("USD", "US.USD"), ("CNY", "CN.XDC"), ("EUR", "XM.USD"), ("JPY", "JP.XDC"))}
        # China's and Japan's money in their own currency (trillions, World Bank), so exchange rates don't move their lines.
        # (Japan's figures are counted another way before 2001: they fall 17% in one year)
        own = dict(cached.get("own") or {})
        try:
            for x in json.loads(fetch(f"https://api.worldbank.org/v2/country/JPN;CHN/indicator/FM.LBL.BMNY.CN?date=1995:{date.today().year}&format=json&per_page=500", "wb_own_money.json", PLAIN, timeout=45, tries=2))[1]:
                k = {"JPN": "JPY", "CHN": "CNY"}[x["countryiso3code"]]
                if x["value"] and (k == "CNY" or x["date"] > "2000"):
                    own.setdefault(k, {})[x["date"]] = round(x["value"] / 1e12, 2)
        except Exception as e:
            print(f"  (Japan's and China's own money not available: {e})")
        owed = {q: round(v / 1e6, 3) for q, v in g["USD"].items()}
        last = sum(debt[max(debt)])
        if len(debt) < max(80, len(cached.get("debt") or {}) * 0.9) or not 200 < last < 600 or len(owed) < 100 or not 8 < owed[max(owed)] < 50:
            raise ValueError(f"only {len(debt)} quarters, or an implausible total ({last})")
        cached = {"debt": debt, "owed": owed, "home": home, "own": own, "cny": {q: round(c["CN.XDC"][q] / v, 4) for q, v in c["CN.USD"].items() if q >= "2000" and v and c["CN.XDC"].get(q)}}
        save_dcache("world_debt.json", cached)
    except Exception as e:
        print(f"  (world debt not available: {e}); using the saved copy")
    if cached:
        q = max(cached["debt"])
        print(f"  World debt {min(cached['debt'])} to {q}: ${sum(cached['debt'][q]):.1f}T, {cached['debt'][q][0]:.1f} of it in dollars; ${cached['owed'][max(cached['owed'])]:.1f}T owed outside the US")
    return cached


def money_abroad():
    """Money that customers other than banks keep at a bank in another country, quarterly since 1995 in $ trillions (BIS
    locational banking statistics, deposits and loans to banks): {currency: {quarter: amount}}, for
    dollars, euros and yen, and "TO1" for every currency together.
    The BIS file is big (about 125 MB), so it is only read when a new quarter should be out."""
    off = load_dcache("world_abroad.json") or {}
    y, m = (int(x) for x in max(off["USD"]).split("-")) if off else (1990, 12)
    if date.today().toordinal() >= date(y + (m + 3 > 12), (m + 2) % 12 + 1, 28).toordinal() + 125:
        try:
            s = bis_series("WS_LBS_D_PUB", lambda s: s["L_DENOM"] if s["L_DENOM"] in ("USD", "EUR", "JPY", "TO1") and s["L_MEASURE"] == "S" and s["L_POSITION"] == "L"
                           and s["L_INSTR"] == "G" and s["L_CURR_TYPE"] == "A" and s["L_PARENT_CTY"] == "5J" and s["L_REP_BANK_TYPE"] == "A"
                           and s["L_REP_CTY"] == "5A" and s["L_CP_SECTOR"] == "N" and s["L_CP_COUNTRY"] == "5J" and s["L_POS_TYPE"] == "N" else None, timeout=120, tries=1)
            new = {k: {q: round(v / 1e6, 3) for q, v in s[k].items()} for k in ("USD", "EUR", "JPY", "TO1")}
            last = max(new["USD"])
            if min(len(v) for v in new.values()) < max(80, len(off.get("USD") or {}) * 0.9) or not 3 < new["USD"][last] < new["TO1"][last] < 80:
                raise ValueError(f"only {len(new['USD'])} quarters, or an implausible value")
            off = new
            save_dcache("world_abroad.json", off)
        except Exception as e:
            print(f"  (money in banks abroad not available: {e}); using the saved copy")
    return off


def world_dollars(m2, off):
    """All the dollars in the world (estimate), quarterly since 1995 in $ trillions: [US money supply M2 (Federal Reserve),
    dollars that customers keep at a bank in another country (see money_abroad)]. Some of the second part sits at banks in
    the US and is in M2 too, while dollar accounts at a bank in the holder's own country are missing."""
    mm = {k[:7]: v for k, v in (m2 or {}).items() if v}
    out = {q: [round(mm[q] / 1000, 3), v] for q, v in sorted((off.get("USD") or {}).items()) if q in mm}
    if out:
        q = max(out)
        print(f"  All dollars {min(out)} to {q}: ${out[q][0]:.1f}T in the US + ${out[q][1]:.1f}T in banks abroad")
    return out


def world_money(m2, cny):
    """All the money in the world at the end of each year since 2001 (Japan counted its money another way before), in $ trillions (estimate): [US, China, euro area,
    Japan, all other countries, how much of that is carried forward from a country's older figure]. US: Fed M2; euro area:
    ECB M2; the others: World Bank broad money (% of GDP) x GDP. A country missing a year keeps its last known percentage."""
    cached = load_dcache("world_money.json") or {}
    try:
        def ecb(key, name):
            r = csv.DictReader(io.StringIO(fetch(f"https://data-api.ecb.europa.eu/service/data/{key}?format=csvdata", name, PLAIN, timeout=45, tries=2).decode("utf-8")))
            return {x["TIME_PERIOD"]: float(x["OBS_VALUE"]) for x in r if x["OBS_VALUE"]}

        def bank(path, name):
            j = json.loads(fetch(f"https://api.worldbank.org/v2/{path}{'&' if '?' in path else '?'}format=json&per_page=20000", name, PLAIN, timeout=60, tries=3))
            if j[0]["pages"] != 1:
                raise ValueError("the World Bank sent more than one page")
            return j[1]
        eur, fx = ecb("BSI/M.U2.Y.V.M20.X.1.U2.2300.Z01.E", "ecb_m2.csv"), ecb("EXR/M.USD.EUR.SP00.E", "ecb_usd.csv")
        # (the World Bank's figures for Syria are wrong: money worth 58 times GDP)
        skip = EURO_AREA | {"USA", "SYR"} | {x["id"] for x in bank("country", "wb_countries.json") if x["region"]["id"] == "NA"}
        ratio, gdp = {}, {}
        for d, ind in ((ratio, "FM.LBL.BMNY.GD.ZS"), (gdp, "NY.GDP.MKTP.CD")):
            for x in bank(f"country/all/indicator/{ind}?date=1983:{date.today().year}", f"wb_{ind}.json"):
                if x["value"] is not None and x["countryiso3code"] and x["countryiso3code"] not in skip:
                    d.setdefault(x["countryiso3code"], {})[int(x["date"])] = x["value"]
        us, out = {k[:7]: v for k, v in (m2 or {}).items() if v}, {}
        for y in range(2001, date.today().year):
            dec = f"{y}-12"
            if dec not in us or dec not in eur or dec not in fx or sum(y in g for g in gdp.values()) < 130:
                continue
            row = {"CHN": 0, "JPN": 0, "other": 0}
            old = 0
            for c, z in ratio.items():
                last = max((k for k in z if y - 17 <= k <= y), default=None)
                gy = max((k for k in gdp.get(c, {}) if k <= y), default=None)
                if last is None or gy is None:
                    continue
                v = z[last] / 100 * gdp[c][gy] / 1e12
                if c == "CHN" and last < y and y in CHINA_M2 and (cny or {}).get(dec):
                    v, last = CHINA_M2[y] / cny[dec], y
                row[c if c in row else "other"] += v
                old += v if last < y else 0
            out[str(y)] = [round(x, 2) for x in (us[dec] / 1000, row["CHN"], eur[dec] / 1e6 * fx[dec], row["JPN"], row["other"], old)]
        last = out[max(out)]
        if len(out) < max(25, len(cached)) or min(last[:5]) <= 0 or not 100 < sum(last[:5]) < 400:
            raise ValueError(f"only {len(out)} years, or an implausible total ({sum(last[:5])})")
        cached = out
        save_dcache("world_money.json", out)
    except Exception as e:
        print(f"  (world money not available: {e}); using the saved copy")
    if cached:
        y = max(cached)
        print(f"  World money {min(cached)} to {y}: ${sum(cached[y][:5]):.1f}T (US {cached[y][0]}, China {cached[y][1]}, euro area {cached[y][2]}, Japan {cached[y][3]})")
    return cached


def debt_per_money(m2, d, money, both):
    """Debt for every $1 of money at the end of each year since 1959 (our estimate): {year: [whole world, dollar, yuan, euro,
    yen]}, None where a part isn't published that far back. A currency is the debt and the money in its home (US, China, euro
    area, Japan), so each line means the same thing in every year; the whole world has all debt and all money, abroad too."""
    home, own, mm, out = d.get("home") or {}, {"CNY": {}, "JPY": {}, **(d.get("own") or {})}, {k[:7]: v for k, v in (m2 or {}).items() if v}, {}
    for y in sorted(home.get("USD") or {}):
        if f"{y}-12" not in mm:
            continue
        r, m, w = money.get(y) or [None] * 6, both.get(y), (d.get("debt") or {}).get(f"{y}-12")
        parts = (("USD", mm[f"{y}-12"] / 1000), ("CNY", own["CNY"].get(y) or CHINA_M2.get(int(y))), ("EUR", r[2] or EURO_EARLY.get(y)), ("JPY", own["JPY"].get(y)))
        out[y] = [round(sum(w) / sum(m[:5]), 2) if w and m else None] + [round(home[k][y] / v, 2) if v and home[k].get(y) else None for k, v in parts]
    if out:
        print(f"  Debt for every $1 of money {min(out)} to {max(out)}: {out[max(out)]}")
    return out


def world_charts(m2):
    """meta.json's "world": the free charts of the world's money, debt and dollars."""
    d, off = world_debt(), money_abroad()
    money, both = world_money(m2, d.get("cny")), {}
    # the "unofficial" total, by currency: what each country counts (in its own currency) plus the money people keep at a
    # bank in another country, which most countries leave out: [dollar, yuan, euro, yen, others, how much of it is that uncounted money]
    for y, r in money.items():
        try:
            usd, eur, jpy, every = (off[c][f"{y}-12"] for c in ("USD", "EUR", "JPY", "TO1"))
        except KeyError:
            continue
        both[y] = [round(v, 2) for v in (r[0] + usd, r[1], r[2] + eur, r[3] + jpy, r[4] + every - usd - eur - jpy, every)]
    if both:
        y = max(both)
        print(f"  World money with uncounted money abroad, {y}: ${sum(both[y][:5]):.1f}T ({both[y][5]:.1f} of it uncounted)")
    return {"debt": d.get("debt") or {}, "owed": d.get("owed") or {}, "usd": world_dollars(m2, off), "money": money, "money_all": both, "ratio": debt_per_money(m2, d, money, both)}


def money_velocity(m2, gdp):
    """The US money supply itself (M2, $ trillions, monthly since 1959) and its velocity: nominal GDP (annual rate) divided by
    the quarter's average M2, the same sum as FRED's M2V. 1.4 = each dollar is spent about 1.4 times a year."""
    mm = {k[:7]: v for k, v in (m2 or {}).items() if v}
    vel = {}
    for k, g in (gdp or {}).items():
        y, q1 = k[:4], int(k[5:7])
        ms = [mm.get(f"{y}-{q1 + i:02d}") for i in range(3)]
        if g and all(ms):
            vel[f"{y}-{q1 + 2:02d}"] = round(g / (sum(ms) / 3), 3)
    if len(vel) < 200:
        return {}
    print(f"  Velocity of money {min(vel)} to {max(vel)}: {vel[max(vel)]}")
    return {"level_m": {k: round(v / 1000, 3) for k, v in sorted(mm.items())}, "vel": vel}


def real_gdp():
    """What the US economy really makes: GDP with price changes taken out (BEA, chained dollars, $ billions, annual rate),
    quarterly since 1947, from FRED or, when that fails or is old, from the BEA's own file."""
    s = fred_series("GDPC1", min_rows=200)
    if s and max(s) >= date.fromordinal(date.today().toordinal() - 215).isoformat():
        return s
    try:
        data = fetch("https://apps.bea.gov/national/Release/TXT/NipaDataQ.txt", "bea_nipa_q.txt", UA, timeout=180, tries=2)
        out = {}
        for r in csv.reader(io.StringIO(data.decode("utf-8", "replace"))):
            if len(r) == 3 and r[0] == "A191RX" and re.fullmatch(r"\d{4}Q[1-4]", r[1]) and (v := num(r[2].replace(",", ""))):
                out[f"{r[1][:4]}-{(int(r[1][-1]) - 1) * 3 + 1:02d}-01"] = round(v / 1000, 3)
        if len(out) < max(200, len(s) * 0.9):
            raise ValueError(f"only {len(out)} quarters")
        save_dcache("fred_GDPC1.json", out)
        return out
    except Exception as e:
        print(f"  (real GDP not available: {e}); using the saved copy")
        return s


def inflation_drivers(m2, gdp, real, cpi):
    """What drives inflation, for each full year since 1960 (% change of the yearly average): {year: [spending = money x
    velocity = nominal GDP, production = real GDP, inflation = the gap between them (GDP price index), money (M2), velocity, consumer price inflation (CPI) to compare]}."""
    def yearly(s, n):
        by = {}
        for k, v in (s or {}).items():
            if v:
                by.setdefault(k[:4], []).append(v)
        return {y: sum(v) / n for y, v in by.items() if len(v) == n}
    c = dict(cpi or {})
    for k in list(cpi or {}):  # a month the BLS never published (October 2025): the midpoint of the months around it
        gap, after = months_back(k, -1), months_back(k, -2)
        if gap not in c and after in c:
            c[gap] = (c[k] * c[after]) ** 0.5
    g, q, m, ci, out = yearly(gdp, 4), yearly(real, 4), yearly(m2, 12), yearly(c, 12), {}
    for y in sorted(g):
        p = str(int(y) - 1)
        if all(y in s and p in s for s in (g, q, m)):
            a, b, mg = g[y] / g[p], q[y] / q[p], m[y] / m[p]
            out[y] = [round((v - 1) * 100, 2) for v in (a, b, a / b, mg, a / mg)] + [round((ci[y] / ci[p] - 1) * 100, 2) if y in ci and p in ci else None]
    if len(out) < 50:
        return {}
    print(f"  What drives inflation {min(out)} to {max(out)}: {out[max(out)]}")
    # the same by quarter, against a year earlier: the gap (inflation) for every quarter, and all the parts for the newest
    gap_q, now = {}, []
    for k in sorted(gdp):
        p, months = f"{int(k[:4]) - 1}{k[4:]}", [f"{k[:5]}{int(k[5:7]) + i:02d}-01" for i in range(3)]
        before = [f"{int(x[:4]) - 1}{x[4:]}" for x in months]
        if real.get(k) and real.get(p) and gdp.get(p) and all(m2.get(x) for x in months + before):
            a, b = gdp[k] / gdp[p], real[k] / real[p]
            mg = sum(m2[x] for x in months) / sum(m2[x] for x in before)
            gap_q[months[2][:7]] = round((a / b - 1) * 100, 2)
            now = [months[2][:7]] + [round((v - 1) * 100, 2) for v in (a / b, mg, a / mg, b)]
    return {"drivers": out, "gap_q": gap_q, "gap_now": now}


def net_worth_gdp(gdp):
    """The "Buffett indicator" for all wealth: US households' and nonprofits' net worth (everything they own, homes
    included, minus everything they owe; Fed Z.1 table B.101, FL152090005, $ millions) divided by nominal GDP (annual
    rate) in the same quarter: 6.015 = six times GDP. Fourth quarters only from 1947, every quarter since the end of 1951."""
    cached = load_dcache("nw_gdp.json") or {}
    try:
        data = fetch("https://www.federalreserve.gov/releases/z1/current/z1_csv_files.zip", "fed_z1.zip", PLAIN, timeout=180, tries=2)
        zf = zipfile.ZipFile(io.BytesIO(data))
        r = csv.reader(io.StringIO(zf.read(next(n for n in zf.namelist() if n.endswith("S1M_b.csv"))).decode("utf-8", "replace")))
        col = next(i for i, h in enumerate(next(r)) if h == "FL152090005.Q")
        out = {}
        for row in r:
            m = re.match(r"(\d{4}):Q([1-4])$", row[0] if row else "")
            if not m:
                continue
            q = int(m.group(2))
            nw, g = num(row[col]), (gdp or {}).get(f"{m.group(1)}-{q * 3 - 2:02d}-01")
            if nw and g:
                out[f"{m.group(1)}-{q * 3:02d}"] = round(nw / 1000 / g, 3)
        if len(out) < 200:
            raise ValueError(f"only {len(out)} quarters")
        save_dcache("nw_gdp.json", out)
    except Exception as e:
        print(f"  (net worth vs. GDP not available: {e}); using the saved copy")
        out = cached
    if not out:
        return {}
    last = max(out)
    print(f"  Household net worth / GDP {min(out)} to {last}; {last}: {out[last]}x")
    return {"nw_gdp": out}


def net_worth_per_person(cpi_index):
    """Average net worth per person in the US, in the latest quarter's dollars: households' and nonprofits' net worth
    (Fed Z.1, FL152090005, $ millions, end of quarter) over the BEA's quarterly population (B230RC, thousands), brought
    to the latest quarter's prices with the BLS CPI-U of each quarter's last month. Fourth quarters only before the end of 1951."""
    cached = load_dcache("nw_pc.json") or {}
    try:
        pop = {}
        for line in fetch("https://apps.bea.gov/national/Release/TXT/NipaDataQ.txt", "bea_nipa_q.txt", UA, timeout=180, tries=2).decode("latin-1").splitlines():
            if line.startswith("B230RC,"):
                p = next(csv.reader([line]))
                pop[f"{p[1][:4]}-{int(p[1][5]) * 3:02d}"] = num(p[2].replace(",", ""))
        zf = zipfile.ZipFile(io.BytesIO(fetch("https://www.federalreserve.gov/releases/z1/current/z1_csv_files.zip", "fed_z1.zip", PLAIN, timeout=180, tries=2)))
        r = csv.reader(io.StringIO(zf.read(next(n for n in zf.namelist() if n.endswith("S1M_b.csv"))).decode("utf-8", "replace")))
        col = next(i for i, h in enumerate(next(r)) if h == "FL152090005.Q")
        raw = {}
        for row in r:
            m = re.match(r"(\d{4}):Q([1-4])$", row[0] if row else "")
            if m:
                k = f"{m.group(1)}-{int(m.group(2)) * 3:02d}"
                nw = num(row[col])
                if nw and pop.get(k) and (cpi_index or {}).get(k):
                    raw[k] = nw * 1000 / pop[k] / cpi_index[k]
        if len(raw) < 200:
            raise ValueError(f"only {len(raw)} quarters")
        now = cpi_index[max(raw)]
        out = {k: round(v * now) for k, v in raw.items()}
        if not 200000 < out[max(out)] < 3000000:
            raise ValueError(f"implausible value {out[max(out)]}")
        save_dcache("nw_pc.json", out)
    except Exception as e:
        print(f"  (net worth per person not available: {e}); using the saved copy")
        out = cached
    if not out:
        return {}
    last = max(out)
    print(f"  Household net worth per person {min(out)} to {last}; {last}: ${out[last]:,}")
    return {"nw_pc": out}


# Median net worth in the Fed's two earlier wealth surveys, as a share of its 1989 median (all in 1989 dollars, CPI-U).
# 1983: $42.7K against $47.2K, the Fed's own comparison (Federal Reserve Bulletin, January 1992, table 2).
# 1962: $7,078 at the time, our calculation from the Fed's file of the 1962 Survey of Financial Characteristics of
# Consumers (all assets minus all debts, like the modern survey; weighted), x 124.0 / 30.4 = $28.9K against $47.2K.
EARLY_NET_WORTH = {"1962": 7078 * 124.0 / 30.4 / 47200, "1983": 42.7 / 47.2}


def median_net_worth():
    """Net worth of the typical (median) US household, in the latest survey year's dollars: every three years since 1989
    (Federal Reserve, Survey of Consumer Finances: the chartbook's own file, $ thousands), plus 1962 and 1983 from the
    Fed's earlier surveys (EARLY_NET_WORTH). To the nearest $100, as the Fed prints it."""
    cached = load_dcache("nw_med.json") or {}
    try:
        r = csv.DictReader(io.StringIO(fetch("https://www.federalreserve.gov/econres/scf/dataviz/download/interactive_bulletin_charts_all_median.csv",
                                             "fed_scf_median.csv", PLAIN, timeout=60, tries=2).decode("utf-8-sig")))
        out = {x["year"]: round(v * 10) * 100 for x in r if x["Category"] == "All families" and re.fullmatch(r"\d{4}", x["year"]) and (v := num(x["Net_Worth"]))}
        out = {**{y: round(out["1989"] * r, -2) for y, r in EARLY_NET_WORTH.items()}, **out}
        out = {y: int(v) for y, v in sorted(out.items())}
        if len(out) < max(14, len(cached)) or not 50000 < out[max(out)] < 2000000:
            raise ValueError(f"only {len(out)} surveys, or an implausible value")
        save_dcache("nw_med.json", out)
    except Exception as e:
        print(f"  (median net worth not available: {e}); using the saved copy")
        out = cached
    if not out:
        return {}
    print(f"  Median household net worth {min(out)} to {max(out)}: ${out[max(out)]:,}")
    return {"nw_med": out}


def _quarter_month(period):
    """'2026-06-30' or '1991:4' or '1991Q4' -> '2026-06' / '1991-12' (the quarter's last month, like the other quarterly series)."""
    m = re.match(r"(\d{4})-(\d\d)", period)
    if m:
        return f"{m[1]}-{m[2]}"
    m = re.match(r"(\d{4})\s*[:Q]\s*([1-4])$", period.strip())
    return f"{m[1]}-{int(m[2]) * 3:02d}" if m else None


def fed_sdmx(url, cache_name, wanted):
    """Series from one of the Federal Reserve Board's release XML files (the format the Board points users to now that
    its Data Download Program is being retired): {series name: {"YYYY-MM": value}} for the names in `wanted`, quarterly
    periods keyed by the quarter's last month. Saved, so a failed download keeps the last copy."""
    import xml.etree.ElementTree as ET
    cached = load_dcache(cache_name) or {}
    try:
        zf = zipfile.ZipFile(io.BytesIO(fetch(url, cache_name.replace(".json", ".zip"), UA, timeout=180, tries=2)))
        name = next(n for n in zf.namelist() if n.lower().endswith("_data.xml"))
        out = {}
        for _, el in ET.iterparse(io.BytesIO(zf.read(name))):
            if el.tag.endswith("Series"):
                sid = el.get("SERIES_NAME")
                if sid in wanted:
                    s = {}
                    for o in el:
                        if o.tag.endswith("Obs"):
                            v, k = num(o.get("OBS_VALUE")), _quarter_month(o.get("TIME_PERIOD") or "")
                            if v is not None and v > -9000 and k:
                                s[k] = round(v, 2)
                    out[sid] = s
                el.clear()
        if any(len(out.get(w, {})) < len(cached.get(w, {})) * 0.9 or w not in out for w in wanted):
            raise ValueError(f"missing series: {[w for w in wanted if w not in out]}")
        save_dcache(cache_name, out)
        return out
    except Exception as e:
        print(f"  ({url.rsplit('/', 1)[-1]} not available: {e}); using the saved copy")
        return cached


def recession_probability(t10_monthly):
    """The New York Fed's recession model: the chance of a US recession 12 months ahead, from the gap between the 10-year
    Treasury yield and the 3-month Treasury bill (bond-equivalent), P = N(-0.5333 - 0.6330 x gap), as published with
    its data (reproduces the New York Fed's figures exactly). Keyed by the month the reading is taken; complete months
    only. The 3-month bill: FRED TB3MS (Federal Reserve H.15), with the Treasury's own daily bill rates for months it
    lacks. Returns {"prob": {...}, "gap": {...}, "date": last month}."""
    tb = {k[:7]: v for k, v in fred_series("TB3MS", min_rows=700).items()}
    this_month = date.today().strftime("%Y-%m")
    for y in sorted({int(max(tb)[:4]) if tb else date.today().year - 1, date.today().year}):
        try:
            data = fetch("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
                         f"{y}/all?type=daily_treasury_bill_rates&field_tdr_date_value={y}&page&_format=csv",
                         f"treasury_bills_{y}.csv", UA, timeout=90, tries=2)
            r = list(rows(data))
            col = r[0].index("13 WEEKS BANK DISCOUNT")
            days = {}
            for row in r[1:]:
                if len(row) > col and (v := num(row[col])) is not None and re.match(r"\d\d/\d\d/\d{4}$", row[0]):
                    days.setdefault(f"{row[0][6:]}-{row[0][:2]}", []).append(v)
            for m, vs in days.items():
                if m not in tb:
                    tb[m] = round(sum(vs) / len(vs), 2)
        except Exception as e:
            print(f"  (Treasury bill rates {y} not available: {e})")
    gap, prob = {}, {}
    for m in sorted(set(tb) & set(t10_monthly or {})):
        if m >= this_month:
            continue
        d = tb[m] / 100
        g = t10_monthly[m] - 365 * d / (360 - 91 * d) * 100
        gap[m] = round(g, 2)
        prob[m] = round(50 * (1 + math.erf((-0.5333 - 0.6330 * g) / math.sqrt(2))), 1)
    if len(prob) < 500:
        print(f"  (recession probability: only {len(prob)} months; left out)")
        return {}
    print(f"  Recession probability {min(prob)} to {max(prob)}: {prob[max(prob)]}%")
    return {"prob": prob, "gap": gap, "date": max(prob)}


NYFED_DEBT = {"total": "debt_pc", "mortgage": "debt_mtg_pc", "creditcard": "debt_cc_pc", "auto": "debt_auto_pc",
              "studentloan": "debt_student_pc", "mortgage_delinq": "late90_mtg", "creditcard_delinq": "late90_cc",
              "auto_delinq": "late90_auto", "studentloan_delinq": "late90_student"}


def state_household_debt(A, cpi_years=None, cpi_now=None):
    """Household debt per person and the share of it 90+ days late, by state and for the US, at the end of each year since
    2003 (New York Fed Consumer Credit Panel / Equifax, its yearly state file): total, mortgage, credit card, auto and
    student loans (Premium). Added to A["state"] and A["us"]; saved, so a failed download keeps the last copy."""
    cached = load_dcache("nyfed_state_debt.json") or {}
    try:
        data = fetch("https://www.newyorkfed.org/medialibrary/interactives/householdcredit/data/xls/area_report_by_year.xlsx",
                     "nyfed_area_report_by_year.xlsx", UA, timeout=120, tries=2)
        zf = zipfile.ZipFile(io.BytesIO(data))
        sheets = re.findall(r'<sheet [^>]*name="([^"]+)"', zf.read("xl/workbook.xml").decode("utf-8"))
        out = {}
        for i, name in enumerate(sheets, 1):
            key = NYFED_DEBT.get(name.strip().lower())
            if not key:
                continue
            years = None
            for row in xlsx_rows(data, i):
                if row and row[0].strip().lower() == "state":
                    years = [(j, h[3:]) for j, h in enumerate(row) if re.fullmatch(r"Q4_\d{4}", h.strip())]
                    continue
                if years and row and row[0].strip():
                    pid = "US" if row[0].strip() == "allUS" else ABBR_TO_FIPS.get(row[0].strip().upper())
                    if not pid:
                        continue
                    s = {y: (round(v) if key.startswith("debt") else round(v, 2)) for j, y in years
                         if len(row) > j and (v := num(row[j])) is not None}
                    if s:
                        out.setdefault(pid, {})[key] = s
        n = sum(1 for p in out if p != "US")
        if n < 50 or len(out.get("US", {})) < len(NYFED_DEBT) or len(out) < len(cached) * 0.9:
            raise ValueError(f"only {n} states, {len(out.get('US', {}))} US series")
        save_dcache("nyfed_state_debt.json", out)
    except Exception as e:
        print(f"  (New York Fed state debt not available: {e}); using the saved copy")
        out = cached
    for pid, series in out.items():
        lvl = "us" if pid == "US" else "state"
        if pid in A[lvl]:
            A[lvl][pid].update(series)
            # real debt per person: each year's dollars restated in today's (BLS CPI yearly average -> latest month)
            for k in ("debt_pc", "debt_mtg_pc", "debt_cc_pc", "debt_auto_pc", "debt_student_pc"):
                if cpi_years and cpi_now and series.get(k):
                    A[lvl][pid][k + "_real"] = {y: round(v * cpi_now / cpi_years[y]) for y, v in series[k].items() if cpi_years.get(y)}
    us = out.get("US", {})
    if us.get("debt_pc"):
        y = max(us["debt_pc"])
        print(f"  Household debt by state: {len(out) - 1} states to {y}; US ${us['debt_pc'][y]:,} per person, "
              f"{us.get('late90_mtg', {}).get(y)}% of mortgage debt 90+ days late")


def state_net_worth(A):
    """Households' total net worth divided by the state's GDP, each year since 2018 (Premium). Net worth = the average per
    household x the number of households, from the Census Bureau's yearly state wealth tables (Survey of Income and Program
    Participation, SIPP); GDP = BEA, current dollars. The survey's averages leave out the richest 1% of households, so this
    runs far below the nationwide Federal Reserve figure (nw_gdp) and is only for comparing states. States Census blanks
    out, or whose standard error is over 30% of the average, are left out for that year. Saved in data_cache."""
    saved = load_dcache("state_net_worth.json") or {}
    wealth, gdp = saved.get("wealth") or {}, saved.get("gdp") or {}
    base = "https://www2.census.gov/programs-surveys/demo/tables/wealth"
    for y in range(2018, date.today().year):
        if str(y) in wealth:
            continue
        for folder, stem in ((y, "state"), (y, "State"), (y - 1, "state")):  # (2024's file sits in the 2023 folder)
            name = f"{stem}_{'wealth' if stem == 'state' else 'Wealth'}_tables_dy{y}.xlsx"
            try:
                data = fetch(f"{base}/{folder}/wealth-asset-ownership/{name}", f"sipp_state_{y}.xlsx", PLAIN, timeout=60, tries=2)
                mean, hh, se = {}, {}, {}
                for sheet, title, into in ((5, "Table 5. Mean Value", mean), (3, "Table 3. Ownership Rates", hh), (10, "Table 5A. Standard Error for Mean", se)):
                    rows_ = list(xlsx_rows(data, sheet))
                    if not any(r and r[0].startswith(title) for r in rows_[:4]):
                        raise ValueError(f"sheet {sheet} is not '{title}'")
                    for r in rows_:
                        pid = NAME_TO_FIPS.get(r[0].strip().lower()) if r else None
                        v = num(r[1]) if pid and len(r) > 1 else None
                        if v is not None:
                            into[pid] = v
                got = {p: [round(mean[p]), round(hh[p])] for p in mean if hh.get(p) and se.get(p) is not None and mean[p] > 0 and se[p] <= 0.3 * mean[p]}
                if len(got) < 35:
                    raise ValueError(f"only {len(got)} states")
                wealth[str(y)] = got
                break
            except Exception as e:
                if getattr(e, "code", None) != 404:
                    print(f"  (state net worth {y} not read: {e})")
    try:
        zf = zipfile.ZipFile(io.BytesIO(fetch("https://apps.bea.gov/regional/zip/SAGDP.zip", "bea_SAGDP.zip", PLAIN, timeout=90, tries=2)))
        fname = next(n for n in zf.namelist() if n.startswith("SAGDP2__ALL_AREAS") and n.endswith(".csv"))
        r = csv.reader(io.StringIO(zf.read(fname).decode("latin-1")), skipinitialspace=True)
        head, new = next(r), {}
        years = [(i, h) for i, h in enumerate(head) if h.isdigit() and int(h) >= 2018]
        for row in r:
            geo = row[0].strip().strip('"') if row else ""
            if len(row) >= len(head) and row[4].strip() == "1" and geo.endswith("000") and geo[:2] in STATES:
                new[geo[:2]] = {h: v for i, h in years if (v := num(row[i]))}
        if len(new) < 50:
            raise ValueError(f"only {len(new)} states")
        gdp = new
    except Exception as e:
        print(f"  (BEA state GDP not available: {e}); using the saved copy")
    if wealth and gdp:
        save_dcache("state_net_worth.json", {"wealth": wealth, "gdp": gdp})
    n = 0
    for pid, a in A["state"].items():
        s = {y: round(w[pid][0] * w[pid][1] / 1000 / gdp[pid][y], 2) for y, w in sorted(wealth.items()) if pid in w and (gdp.get(pid) or {}).get(y)}
        if s and int(max(s)) >= int(max(wealth)) - 1:  # (states blank for the last two years: nothing rather than an old figure)
            a["nw_gdp_st"], n = s, n + 1
    print(f"  Net worth / GDP by state: {n} states, {min(wealth, default='-')} to {max(wealth, default='-')}")


HEALTH_FIELDS = {"obesity": "h_obesity", "csmoking": "h_smoking", "diabetes": "h_diabetes", "bphigh": "h_bp",
                 "depression": "h_depression", "lpa": "h_inactive", "access2": "h_uninsured", "ghlth": "h_poor_health",
                 "housinsecu": "h_housing_insecure"}


def cdc_places_release(kind, year, did):
    """One CDC PLACES release (kind "County" / "ZCTA"): {"data": {id: {key: % of adults}}, "pop": {id: population}}.
    A release never changes once out, so each is saved in data_cache/cdc_places/ and downloaded only once."""
    cache = f"cdc_places/{kind.lower()}_{year}.json"
    cached = load_dcache(cache)
    if cached:
        return cached
    # only the columns used (the full ZIP code files are tens of MB and timed out on GitHub's servers): read the
    # release's column names first, then ask the CDC's data API for just those, every row at once
    idn = "countyfips" if kind == "County" else "zcta5"
    first = list(rows(fetch(f"https://data.cdc.gov/resource/{did}.csv?$limit=1", f"cdc_places_{kind.lower()}_{year}_head.csv", UA, timeout=60, tries=2)))
    have = {h.strip().lower() for h in first[0]}
    want = [idn, "totalpopulation"] + [f"{f}_crudeprev" for f in HEALTH_FIELDS if f"{f}_crudeprev" in have]
    data = fetch(f"https://data.cdc.gov/resource/{did}.csv?$select={','.join(want)}&$limit=100000",
                 f"cdc_places_{kind.lower()}_{year}_cols.csv", UA, timeout=300, tries=2)
    r = list(rows(data))
    head = [h.strip().lower() for h in r[0]]
    idc = head.index("countyfips" if kind == "County" else "zcta5")
    popc = head.index("totalpopulation")
    # the share of adults as it is (crude): the only kind published for ZIP codes, so every level matches
    cols = {key: head.index(f"{f}_crudeprev") for f, key in HEALTH_FIELDS.items() if f"{f}_crudeprev" in head}
    out, pop = {}, {}
    for row in r[1:]:
        if len(row) < len(head):
            continue
        pid = row[idc].strip().zfill(5)
        vals = {key: v for key, c in cols.items() if (v := num(row[c])) is not None}
        if vals:
            out[pid] = vals
            pop[pid] = num(row[popc]) or 0
    if len(out) < (2500 if kind == "County" else 25000):
        raise ValueError(f"only {len(out)} places")
    res = {"data": out, "pop": pop}
    save_dcache(cache, res)
    print(f"  CDC PLACES {kind}: {year} release, {len(out)} places, {len(cols)} measures")
    return res


CDC_STATUS = {}  # what happened with the CDC downloads this run: saved to data_cache/cdc_places/_status.json


def cdc_places(kind):
    """CDC PLACES health estimates (% of adults) for every county or ZIP code (kind "County" / "ZCTA"), from every
    yearly release on data.cdc.gov (each release is its own dataset, found through the site's catalog; the first is
    2020). Each release is labeled with its survey year, the release year - 2. Returns {survey year: release}."""
    rel = {}
    try:
        q = urllib.parse.quote(f"PLACES: {kind} Data (GIS Friendly Format)")
        cat = json.loads(fetch(f"https://data.cdc.gov/api/catalog/v1?q={q}&limit=40&domains=data.cdc.gov", f"cdc_places_cat_{kind}.json", UA, timeout=60, tries=2))
        for r in cat.get("results", []):
            m = re.fullmatch(rf"PLACES: {kind} Data \(GIS Friendly Format\),? (\d{{4}}) release", r["resource"]["name"].strip())
            if m:
                rel[int(m[1])] = r["resource"]["id"]
    except Exception as e:
        print(f"  (CDC PLACES {kind} list not available: {e}); using saved releases")
        CDC_STATUS.setdefault(kind, {})["list"] = f"{type(e).__name__}: {e}"
    CDC_STATUS.setdefault(kind, {})["releases found"] = sorted(rel)
    out = {}
    for year in range(2020, THIS_YEAR + 2):
        got = None
        for attempt in range(3):  # (the CDC's site asks busy visitors to slow down: wait and try again)
            try:
                got = cdc_places_release(kind, year, rel[year]) if year in rel else load_dcache(f"cdc_places/{kind.lower()}_{year}.json")
                CDC_STATUS[kind].pop(str(year), None)
                break
            except Exception as e:
                print(f"  (CDC PLACES {kind} {year} release not available: {e})")
                CDC_STATUS[kind][str(year)] = f"{type(e).__name__}: {e}"
                if attempt < 2:
                    time.sleep(30 * (attempt + 1))
        if got:
            out[str(year - 2)] = got
    CDC_STATUS[kind]["years kept"] = sorted(out)
    return out


def life_expectancy(county_names):
    """Life expectancy at birth, 2010-15 (CDC/NCHS small-area estimates, the newest it publishes below the state): each
    county is the average of its census tracts' estimates, matched by name ("Autauga County, AL"); states use the CDC's
    own state figure. county_names: {fips: "Autauga County, AL"}. Returns {"county": {...}, "state": {...}}."""
    cached = load_dcache("cdc_life_expectancy.json") or {}
    try:
        data = fetch("https://data.cdc.gov/api/views/5h56-n989/rows.csv?accessType=DOWNLOAD", "cdc_life_expectancy.csv", UA, timeout=300, tries=2)
        r = list(rows(data))
        head = r[0]
        si, ci, li = head.index("State"), head.index("County"), head.index("Life Expectancy")
        by_name = {n.lower(): f for f, n in county_names.items()}
        state_fips = {n.lower(): f for f, (a, n) in STATES.items()}
        acc, st = {}, {}
        for row in r[1:]:
            if len(row) <= li or (v := num(row[li])) is None:
                continue
            state, county = row[si].strip(), row[ci].strip()
            if county in ("", "(blank)"):
                if (f := state_fips.get(state.lower())):
                    st[f] = v
                continue
            if "," not in county and (f := state_fips.get(state.lower())):
                county = f"{county}, {STATES[f][0]}"
            f = by_name.get(county.lower())
            if f:
                acc.setdefault(f, []).append(v)
        out = {"county": {f: round(sum(v) / len(v), 1) for f, v in acc.items()}, "state": st}
        if len(out["county"]) < 2500 or len(st) < 50:
            raise ValueError(f"only {len(out['county'])} counties, {len(st)} states matched")
        save_dcache("cdc_life_expectancy.json", out)
        print(f"  Life expectancy (2010-15): {len(out['county'])} counties, {len(st)} states")
        return out
    except Exception as e:
        print(f"  (life expectancy not available: {e}); using the saved copy")
        return cached


def health_data(A, metro_counties, by_state, county_pop, county_names):
    """CDC health (Premium): the PLACES measures for counties (metros and states: population-weighted averages of their
    counties) and life expectancy for counties and states. Returns the ZIP codes' own PLACES measures for the ZIP files."""
    places = cdc_places("County")
    A_us = {"us": {}}  # (the nation: added to A["us"] by main once that exists)
    for y, rel in places.items():
        data, pops = rel.get("data") or {}, rel.get("pop") or {}
        for f, vals in data.items():
            a = A["county"].setdefault(f, {})
            for k, v in vals.items():
                a.setdefault(k, {})[y] = v
        for lvl, groups in (("metro", metro_counties), ("state", by_state), ("us", {"US": list(data)})):
            store = A_us if lvl == "us" else A
            for pid, members in groups.items():
                for k in HEALTH_FIELDS.values():
                    acc = [(data[c][k], pops.get(c) or county_pop.get(c) or 1) for c in members if k in data.get(c, {})]
                    if acc:
                        store[lvl].setdefault(pid, {}).setdefault(k, {})[y] = round(sum(v * w for v, w in acc) / sum(w for _, w in acc), 1)
    le = life_expectancy(county_names)
    for lvl in ("county", "state"):
        for f, v in (le.get(lvl) or {}).items():
            A[lvl].setdefault(f, {})["life_exp"] = {"2015": v}
    out = {}
    for y, rel in cdc_places("ZCTA").items():
        for z, vals in (rel.get("data") or {}).items():
            rec = out.setdefault(z, {})
            for k, v in vals.items():
                rec.setdefault(k, {})[y] = v
    return {"zip": out, "us": A_us["us"].get("US", {})}


def bank_mortgage_delinquency():
    """Delinquency rate on single-family residential mortgages at all US banks, seasonally adjusted, quarterly since 1991
    (Federal Reserve, charge-off and delinquency rates release; read from the Board's own table)."""
    cached = load_dcache("fed_delinquency.json") or {}
    try:
        page = fetch("https://www.federalreserve.gov/releases/chargeoff/delallsa.htm", "fed_delallsa.htm", UA, timeout=90, tries=2).decode("utf-8", "replace")
        labels = dict(re.findall(r'<th id="(date\d+)">\s*(\d{4}:[1-4])\s*</th>', page))
        out = {}
        for hdr, v in re.findall(r'<td[^>]*headers="[^"]*\bRERES\b[^"]*\b(date\d+)"[^>]*>\s*([-\d.]+)', page):
            if hdr in labels and (x := num(v)) is not None:
                out[_quarter_month(labels[hdr])] = x
        if len(out) < max(100, len(cached) * 0.9):
            raise ValueError(f"only {len(out)} quarters")
        save_dcache("fed_delinquency.json", out)
        print(f"  Mortgage delinquency (banks) {min(out)} to {max(out)}: {out[max(out)]}%")
        return out
    except Exception as e:
        print(f"  (mortgage delinquency not available: {e}); using the saved copy")
        return cached


def credit_conditions(t10_monthly):
    """Nationwide credit charts (Premium): recession probability, household debt payments as a share of income (total and
    mortgage, Fed, since 2005), banks tightening mortgage standards (Fed survey, since 1990: all mortgages to 2007,
    prime 2007-14, GSE-eligible since 2015, joined as one line) and bank mortgage delinquency since 1991."""
    dsr = fed_sdmx("https://www.federalreserve.gov/releases/dsr/data/FRB_dsr_xml.zip", "fed_dsr.json",
                   {"DSR_RATIO", "MORTGAGE_DSR_RATIO"})
    sl = fed_sdmx("https://www.federalreserve.gov/releases/sloos/data/FRB_SLOOS_xml.zip", "fed_sloos.json",
                  {"H0.SUBLPDHMS_N.Q", "SUBLPDHMSP_N.Q", "SUBLPDHMSE_N.Q"})
    lending = {}
    for sid in ("H0.SUBLPDHMS_N.Q", "SUBLPDHMSP_N.Q", "SUBLPDHMSE_N.Q"):  # later series take over from earlier ones
        lending.update(sl.get(sid) or {})
    out = {"recession": recession_probability(t10_monthly), "dsr": dsr.get("DSR_RATIO") or {},
           "dsr_mtg": dsr.get("MORTGAGE_DSR_RATIO") or {}, "lending": lending, "delinq": bank_mortgage_delinquency()}
    for k in ("dsr", "lending"):
        if out[k]:
            print(f"  {k}: {min(out[k])} to {max(out[k])}: {out[k][max(out[k])]}")
    return {k: v for k, v in out.items() if v}


def gdp_growth(gdp):
    """Nominal GDP (BEA, quarterly, seasonally adjusted, via FRED GDP): its change from the same quarter a year earlier
    in %, keyed by the quarter's last month ("YYYY-03", like the other quarterly series), since 1948."""
    qs = {k[:7]: v for k, v in (gdp or {}).items() if v}
    out = {}
    for k, v in sorted(qs.items()):
        prev = qs.get(f"{int(k[:4]) - 1}{k[4:]}")
        if prev:
            out[f"{k[:4]}-{int(k[5:7]) + 2:02d}"] = round((v / prev - 1) * 100, 2)
    if len(out) < 100:
        print(f"  (nominal GDP growth: only {len(out)} quarters; left out)")
        return {}
    last = max(out)
    print(f"  Nominal GDP growth {min(out)} to {last}; {last}: {out[last]}%")
    return {"gdp_yoy": out, "gdp_date": last}


def xlsx_rows(data, sheet_no=1):
    """Rows of one sheet of an Excel file (the first by default), as lists of text (empty cells are ''). Standard library only."""
    import xml.etree.ElementTree as ET
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    zf = zipfile.ZipFile(io.BytesIO(data))
    shared = []
    if "xl/sharedStrings.xml" in zf.namelist():
        for si in ET.fromstring(zf.read("xl/sharedStrings.xml")).iter(ns + "si"):
            shared.append("".join(t.text or "" for t in si.iter(ns + "t")))
    sheet = f"xl/worksheets/sheet{sheet_no}.xml"
    if sheet not in zf.namelist():
        sheet = sorted(n for n in zf.namelist() if n.startswith("xl/worksheets/sheet"))[0]
    with zf.open(sheet) as f:
        for _, el in ET.iterparse(f):
            if el.tag != ns + "row":
                continue
            out = []
            for c in el.iter(ns + "c"):
                ref = c.get("r", "")
                col = 0
                for ch in ref:
                    if ch.isalpha():
                        col = col * 26 + ord(ch.upper()) - 64
                while len(out) < col - 1:
                    out.append("")
                v = c.find(ns + "v")
                text = "" if v is None else v.text or ""
                if c.get("t") == "s" and text:
                    text = shared[int(text)]
                elif c.get("t") == "inlineStr":
                    text = "".join(t.text or "" for t in c.iter(ns + "t"))
                out.append(text)
            el.clear()
            yield out


def price_parities():
    """BEA Regional Price Parities (US = 100): overall prices and housing costs, every year since 2008, for states,
    metros, and each state's area outside metros. Returns {"state"|"metro"|"nonmetro": {id: {key: {year: v}}}}."""
    out = {"state": {}, "metro": {}, "nonmetro": {}}
    lines = {"1": "rpp_all", "3": "rpp_housing"}
    for name in ("SARPP", "MARPP", "PARPP"):
        try:
            data = fetch(f"https://apps.bea.gov/regional/zip/{name}.zip", f"bea_{name}.zip", PLAIN, timeout=60, tries=2)
            zf = zipfile.ZipFile(io.BytesIO(data))
            fname = next(n for n in zf.namelist() if n.startswith(name) and n.endswith(".csv"))
            text = zf.read(fname)
        except Exception as e:
            print(f"  (BEA {name} not available: {e})")
            continue
        r = csv.reader(io.StringIO(text.decode("latin-1")), skipinitialspace=True)
        head = next(r)
        years = [(i, h) for i, h in enumerate(head) if h.isdigit()]
        for row in r:
            if len(row) < len(head) or row[4].strip() not in lines:
                continue
            geo = row[0].strip().strip('"')
            if name == "SARPP" and geo.endswith("000") and geo[:2] in STATES:
                lvl, pid = "state", geo[:2]
            elif name == "MARPP" and geo not in ("00000", "00999"):
                lvl, pid = "metro", geo
            elif name == "PARPP" and geo.endswith("999") and geo[:2] in STATES:
                lvl, pid = "nonmetro", geo[:2]
            else:
                continue
            series = {y: round(v, 1) for i, y in years if (v := num(row[i])) is not None}
            if series:
                out[lvl].setdefault(pid, {})[lines[row[4].strip()]] = series
    print(f"  BEA price parities: {len(out['state'])} states, {len(out['metro'])} metros")
    return out


def fhfa_saved(lvl, d=None):
    """The last good FHFA index for one level, kept in data_cache/fhfa/ (saved by the workflow). With d: save it.
    FHFA's site sometimes refuses or times out for GitHub's servers; without this, every long-run data point
    (home value since 1975, in gold, in Bitcoin, in money supply, mortgage payment since 1975...) would vanish."""
    path = os.path.join(DCACHE, "fhfa", f"{lvl}.json.gz")
    if d is not None:
        write_json_gz(path, d)
        return d
    try:
        with gzip.open(path, "rt", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def fhfa_hpi():
    """FHFA house price index (all transactions), one value a year back to 1975, for states, metros, counties and ZIPs.
    Returns {"state"|"metro"|"county"|"zip": {id: {year: index}}}. A level FHFA can't send this time (site down,
    blocked, or an error page in place of the file) uses the last good copy."""
    out = {}
    MIN = {"us": 1, "state": 40, "metro": 300, "county": 1500, "zip": 5000}  # fewer places than this: not a real file

    def keep(lvl, d):
        if len(d) >= MIN[lvl]:
            out[lvl] = fhfa_saved(lvl, d)
            print(f"  FHFA {lvl}: {len(d)} places")
            return
        old = fhfa_saved(lvl)
        if old:
            out[lvl] = old
            print(f"  (FHFA {lvl}: only {len(d)} places this time; using the last good copy, {len(old)} places)")
        elif d:
            out[lvl] = d
            print(f"  FHFA {lvl}: {len(d)} places (no saved copy to fall back on)")
        else:
            print(f"  (FHFA {lvl}: not available and no saved copy)")

    d = {}
    try:  # the whole country: year, change, index
        data = fetch("https://www.fhfa.gov/hpi/download/annual/hpi_at_national.xlsx", "fhfa_hpi_at_national.xlsx", PLAIN, timeout=120, tries=3)
        s = {row[0]: round(num(row[2]), 2) for row in xlsx_rows(data) if len(row) > 2 and row[0].isdigit() and num(row[2])}
        if s:
            d = {"US": s}
    except Exception as e:
        print(f"  (FHFA national not available: {e})")
    keep("us", d)
    for lvl, name, idc, yc in (("state", "hpi_at_state", 2, 3), ("metro", "hpi_at_cbsa", 0, 2), ("county", "hpi_at_county", 2, 3),
                               ("zip", "hpi_at_zip5", 0, 1)):
        d = {}
        try:
            data = fetch(f"https://www.fhfa.gov/hpi/download/annual/{name}.xlsx", f"fhfa_{name}.xlsx", PLAIN, timeout=180, tries=3)
            for row in xlsx_rows(data):
                if len(row) <= yc + 2 or not row[yc].isdigit():
                    continue
                pid = row[idc].strip()
                hpi = num(row[yc + 2])
                if hpi is None or (lvl == "metro" and len(pid) != 5):
                    continue
                d.setdefault(pid, {})[row[yc]] = round(hpi, 2)
        except Exception as e:
            print(f"  (FHFA {name} not available: {e})")
        keep(lvl, d)
    return out


def hpi_long(hpi, z):
    """FHFA's index turned into dollars: scaled so its latest year matches Zillow's typical value that year.
    Gives an estimated typical home value for every year back to 1975 (or whenever FHFA starts)."""
    if not hpi or not z:
        return None
    for y in sorted(hpi, reverse=True):
        months = [v for k, v in z.items() if k.startswith(y + "-")]
        if len(months) >= 6 and hpi[y]:
            f = sum(months) / len(months) / hpi[y]
            return {yy: tidy(v * f) for yy, v in hpi.items()}
    return None


def hpi_change(hpi):
    return {y: round((v / hpi[str(int(y) - 1)] - 1) * 100, 2) for y, v in hpi.items() if hpi.get(str(int(y) - 1))}


# Our own home price forecast (Premium), for ZIP codes and counties only: next year's FHFA price change, from last year's
# change and an adjustment learned from every place's history since 1976 (the two years before, the US's change, the
# change in the 10-year Treasury yield, and the 5-year run-up above inflation and above the US). Government data only.
# Back-tested on every year 1978-2025 without peeking ahead (drafts/forecast_backtest.py, version v5): average miss
# 4.1 points for counties (5.4 for ZIP codes) vs 4.8 (6.3) for "last year's change repeats", better in every decade.
# For metros, states and the US it did not beat that rule, so they get no forecast (the Premium page shows last year's
# change and its range instead). The likely range is the forecast's own past misses, 8 years out of 10 (10th-90th %).
FC_RANGE = {"county": (-5.8, 6.7), "zip": (-8.3, 8.4)}
FC_KEYS_A = ("h1", "h2", "us1", "dt10")
FC_KEYS_B = FC_KEYS_A + ("real5", "rel5", "h35")
FC = {"county": {}, "zip": {}}  # level -> {id: (forecast year, forecast %, low %, high %)}


def _fc_feats(H, y, USH, T10, CPI):
    """A place's inputs at the end of year y (ints), and whether the 5-year ones exist."""
    if y not in H or (y - 1) not in H or y not in USH or y not in T10 or (y - 1) not in T10:
        return None, False
    f = {"h1": H[y], "h2": H[y - 1], "us1": USH[y], "dt10": T10[y] - T10[y - 1]}
    if all(t in H and t in USH for t in range(y - 4, y + 1)) and y in CPI and (y - 5) in CPI:
        lg = lambda x: math.log(1 + x / 100)
        run = sum(lg(H[t]) for t in range(y - 4, y + 1))
        f["real5"] = 100 * (run - math.log(CPI[y] / CPI[y - 5]))
        f["rel5"] = 100 * (run - sum(lg(USH[t]) for t in range(y - 4, y + 1)))
        f["h35"] = sum(H[t] for t in range(y - 4, y - 1)) / 3
        return f, True
    return f, False


def _fc_fit(rows, keys):
    """Least squares (a light ridge brake, as in the back-test) of (next year's change - last year's) on the inputs."""
    k = len(keys) + 1
    A = [[0.0] * k for _ in range(k)]
    b = [0.0] * k
    for f, t in rows:
        x = [1.0] + [f[q] for q in keys]
        for i in range(k):
            b[i] += x[i] * t
            for j in range(k):
                A[i][j] += x[i] * x[j]
    for i in range(1, k):
        A[i][i] += len(rows) / 100
    M = [A[i] + [b[i]] for i in range(k)]
    for c in range(k):
        p = max(range(c, k), key=lambda r: abs(M[r][c]))
        M[c], M[p] = M[p], M[c]
        if abs(M[c][c]) < 1e-12:
            continue
        for r in range(k):
            if r != c:
                fct = M[r][c] / M[c][c]
                for j in range(c, k + 1):
                    M[r][j] -= fct * M[c][j]
    return [M[i][k] / M[i][i] if abs(M[i][i]) > 1e-12 else 0 for i in range(k)]


def price_forecast(lvl, series, us_index, t10_monthly, cpi_yearly):
    """Fills FC[lvl]: {id: (year, forecast %, low %, high %)} for next year, from FHFA indexes ({id: {"YYYY": index}})."""
    USH = {int(y): v for y, v in hpi_change(us_index or {}).items()}
    T = {}
    for m, x in (t10_monthly or {}).items():
        if x is not None:
            T.setdefault(int(m[:4]), []).append(x)
    T10 = {y: sum(v) / len(v) for y, v in T.items() if len(v) >= 6}
    CPI = {int(y): v for y, v in (cpi_yearly or {}).items() if v}
    places = {pid: {int(y): v for y, v in hpi_change(s).items()} for pid, s in (series or {}).items()}
    rows_a, rows_b = [], []
    for H in places.values():
        for y in H:
            if (y + 1) in H:
                f, five = _fc_feats(H, y, USH, T10, CPI)
                if f:
                    t = H[y + 1] - H[y]
                    rows_a.append((f, t))
                    if five:
                        rows_b.append((f, t))
    if len(rows_a) < 1000:
        print(f"  (price forecast {lvl}: too little history, {len(rows_a)} rows; none made)")
        return
    ca, cb = _fc_fit(rows_a, FC_KEYS_A), _fc_fit(rows_b, FC_KEYS_B) if len(rows_b) >= 1000 else None
    lo, hi = FC_RANGE[lvl]
    for pid, H in places.items():
        y = max(H) if H else None
        f, five = _fc_feats(H, y, USH, T10, CPI) if y else (None, False)
        if not f:
            continue
        keys, c = (FC_KEYS_B, cb) if five and cb else (FC_KEYS_A, ca)
        p = f["h1"] + c[0] + sum(ci * f[q] for ci, q in zip(c[1:], keys))
        FC[lvl][pid] = (str(y + 1), round(p, 1), round(p + lo, 1), round(p + hi, 1))
    print(f"  price forecast {lvl}: {len(FC[lvl])} places, for {max((v[0] for v in FC[lvl].values()), default='-')}")


def fc_series(lvl, pid):
    """The forecast as yearly series for a place's history bundle: hpi_fc, hpi_fc_lo, hpi_fc_hi (Premium)."""
    x = FC[lvl].get(pid)
    return {} if not x else {"hpi_fc": {x[0]: x[1]}, "hpi_fc_lo": {x[0]: x[2]}, "hpi_fc_hi": {x[0]: x[3]}}


HUD_TOKEN = os.environ.get("HUD_API_TOKEN", "").strip()
FMR_KEYS = ("fmr_0br", "fmr_1br", "fmr_2br", "fmr_3br", "fmr_4br")


def hud_fmr():
    """HUD Fair Market Rents (studio to 4 bedrooms) by county, every year since 2017, and by ZIP code for the latest year
    where HUD sets them by ZIP (Small Area FMRs). Needs a free HUD API token (repository secret HUD_API_TOKEN).
    Saved in data_cache/hud.json: past years never change, so each is downloaded once."""
    cache = load_dcache("hud.json") or {"years": {}, "zip": {}, "zip_year": None}
    if not HUD_TOKEN:
        print("  (no HUD_API_TOKEN set: HUD Fair Market Rents saved earlier are used)")
        return cache
    base = "https://www.huduser.gov/hudapi/public/fmr/"

    def get(path):
        for attempt in range(4):
            try:
                req = urllib.request.Request(base + path, headers={**PLAIN, "Authorization": f"Bearer {HUD_TOKEN}", "Accept": "application/json"})
                return json.loads(urllib.request.urlopen(req, timeout=90).read())["data"]
            except urllib.error.HTTPError as e:
                if e.code in (401, 403):
                    raise RuntimeError(f"HUD refused the token ({e.code}): check the HUD_API_TOKEN secret and that the FMR API is selected on your HUD account")
                if e.code == 404:
                    return None
                time.sleep(10 * (attempt + 1))  # 429 / 5xx: wait and try again
            except Exception:
                time.sleep(5 * (attempt + 1))
        return False  # no answer (None = HUD has nothing there)

    bed = ("Efficiency", "One-Bedroom", "Two-Bedroom", "Three-Bedroom", "Four-Bedroom")
    try:
        latest = None
        for y in [None] + list(range(THIS_YEAR, 2016, -1)):
            if y is not None and (str(y) in cache["years"] or (latest and y >= int(latest))):
                continue
            counties, sa_metros, year = {}, [], None
            for st, (abbr, _) in STATES.items():
                d = get(f"statedata/{abbr}" + (f"?year={y}" if y else ""))
                time.sleep(0.4)
                if not d:
                    continue
                year = str(d.get("year") or y)
                for c in d.get("counties") or []:
                    f = str(c.get("fips_code") or "")[:5]
                    vals = [num(c.get(b)) for b in bed]
                    if len(f) == 5 and all(v is not None for v in vals):
                        counties.setdefault(f, []).append(vals)
                if y is None:
                    sa_metros += [m["code"] for m in d.get("metroareas") or [] if str(m.get("smallarea_status")) == "1"]
            if not counties:
                continue
            # New England towns: one county can have several; use their average
            cache["years"][year] = {f: [round(sum(v[i] for v in vs) / len(vs)) for i in range(5)] for f, vs in counties.items()}
            print(f"  HUD Fair Market Rents {year}: {len(counties)} counties")
            if y is None:
                latest = year
                if cache.get("zip_year") != year:
                    zips = {}
                    for code in sorted(set(sa_metros)):
                        d = get(f"data/{code}")
                        time.sleep(0.4)
                        for row in (d or {}).get("basicdata") or []:
                            z = str(row.get("zip_code", ""))
                            vals = [num(row.get(b)) for b in bed]
                            if len(z) == 5 and z.isdigit() and all(v is not None for v in vals):
                                zips[z] = [round(v) for v in vals]
                    if zips:
                        if cache.get("zip") and cache.get("zip_year"):  # last year's become history
                            cache.setdefault("zip_hist", {}).setdefault(cache["zip_year"], cache["zip"])
                        cache["zip"], cache["zip_year"] = zips, year
                        print(f"  HUD Small Area FMRs {year}: {len(zips)} ZIP codes in {len(set(sa_metros))} metro areas")
            save_dcache("hud.json", cache)
            if y is None:
                this_sa = sorted(set(sa_metros))
        # Earlier years of the ZIP codes' own rents, from the same service: each metro and year once, at most about 10 minutes
        # a run. Metros it didn't get to, or that didn't answer, are asked for next time ("zip_todo"). A metro HUD didn't set
        # by ZIP that year has none.
        hist, todo, stop = cache.setdefault("zip_hist", {}), cache.setdefault("zip_todo", {}), time.time() + 600
        for y in range(int(latest) - 1, 2017, -1) if latest else ():
            ys = str(y)
            if ys in hist and not todo.get(ys):
                continue
            zips, left = hist.setdefault(ys, {}), []
            for code in todo.get(ys) or this_sa:
                d = get(f"data/{code}?year={y}") if time.time() < stop else False
                if d is False:
                    left.append(code)
                    continue
                time.sleep(0.7)
                rows_ = (d or {}).get("basicdata")
                if not isinstance(rows_, list) or str(d.get("year") or y) != ys:
                    continue
                got = {}
                for row in rows_:
                    z, vals = str(row.get("zip_code", "")), [num(row.get(b)) for b in bed]
                    if len(z) == 5 and z.isdigit() and all(v is not None for v in vals):
                        got[z] = [round(v) for v in vals]
                if len(got) > 4 and all(cache["zip"].get(z) == v for z, v in got.items()):
                    continue  # the latest year's figures again, not this year's
                zips.update(got)
            todo[ys] = left
            print(f"  HUD Small Area FMRs {y}: {len(zips)} ZIP codes" + (f" ({len(left)} metro areas left for next time)" if left else ""))
            save_dcache("hud.json", cache)
            if time.time() >= stop:
                break
    except Exception as e:
        print(f"  (HUD Fair Market Rents: {e})")
    return cache


HUD_ZIP_URL = "https://www.huduser.gov/portal/datasets/fmr/fmr{0}/FY{1}_safmrs.xlsx"


def zip_rent_history(hud):
    """HUD's rent for nearly every ZIP code (Small Area FMRs, studio to 4 bedrooms), FY2011 to the latest, from HUD's yearly
    files. Saved in data_cache/hud_zip.json as {zip: [first year, 5 rents, 5 rents, ...]} (0 = none that year). HUD's website
    often refuses automatic downloads, so a file is asked for only when hud_fmr() has a newer year; if it is refused, the
    ZIP codes in areas where HUD requires these rents still get that year from hud_fmr(). 2011-2017 are HUD's
    "hypothetical" figures, published before it set any area's rents this way."""
    saved = load_dcache("hud_zip.json") or {}
    zips, to, latest = saved.get("zip") or {}, int(saved.get("to") or 0), int(hud.get("zip_year") or 0)
    for y in range(to + 1, latest + 1) if to else ():
        try:
            rs = list(xlsx_rows(fetch(HUD_ZIP_URL.format(y, y % 100), f"hud_safmr_{y}.xlsx", PLAIN, timeout=120, tries=1)))
            head = [re.sub(r"\s+", " ", h).strip().lower() for h in rs[0]]
            cols = [head.index(f"safmr {b}br") for b in range(5)]
            new = {}
            for r in rs[1:]:
                v = [num(r[c]) if c < len(r) else None for c in cols]
                if re.fullmatch(r"\d{5}", r[0]) and all(v):
                    new[r[0]] = [round(x) for x in v]
            if len(new) < 20000 or sum(new.get(z) == v for z, v in hud["zip"].items()) < 0.95 * len(hud["zip"]):
                raise ValueError("not the file expected")
        except Exception as e:
            print(f"  (HUD ZIP rents {y}, every ZIP code: {e}; only the areas where HUD requires them have {y})")
            break
        for z, v in new.items():
            row = zips.setdefault(z, [y])
            row += [0] * (5 * (y - row[0]) - (len(row) - 1)) + v
        saved["to"] = str(y)
        save_dcache("hud_zip.json", saved)
        print(f"  HUD ZIP rents {y}: {len(new)} ZIP codes")
    return zips


def zip_own_rents(hud, z, files=None):
    """A ZIP code's own HUD rents by year, {year: [studio .. 4 bedrooms]}: HUD's yearly files, and hud_fmr()'s years."""
    row = (files or {}).get(z)
    out = {str(row[0] + i): row[1 + 5 * i:6 + 5 * i] for i in range((len(row) - 1) // 5) if row[1 + 5 * i]} if row else {}
    for y, d in (hud.get("zip_hist") or {}).items():
        if z in d:
            out[y] = d[z]
    if z in (hud.get("zip") or {}) and hud.get("zip_year"):
        out[hud["zip_year"]] = hud["zip"][z]
    return dict(sorted(out.items()))


def irs_migration(county_to_cbsa, names):
    """Who moves in and out of each place, from IRS tax returns (one file per year, people = exemptions, income = AGI).
    Metros and states leave out moves between their own counties. Saved by year, so each year is downloaded once.
    Returns {year: {"county"|"metro"|"state": {id: {key: value}}}} and the latest year's top origins and destinations."""
    cache = load_dcache("irs.json") or {}
    years = cache.setdefault("years", {})
    flows_out = cache.get("flows") or {}
    for y in range(THIS_YEAR - 1, 2014, -1):
        ys = str(y)
        if ys in years:
            if int(ys) < THIS_YEAR - 3:
                break  # everything older is saved already
            continue
        tag = f"{(y - 1) % 100:02d}{y % 100:02d}"
        try:
            inflow = fetch(f"https://www.irs.gov/pub/irs-soi/countyinflow{tag}.csv", f"irs_in_{tag}.csv", PLAIN, timeout=90, tries=2)
            outflow = fetch(f"https://www.irs.gov/pub/irs-soi/countyoutflow{tag}.csv", f"irs_out_{tag}.csv", PLAIN, timeout=90, tries=2)
        except Exception as e:
            print(f"  (IRS migration {y} not available: {e})")
            continue
        tot = {}    # county -> [in returns, in people, in agi, out returns, out people, out agi, same-state in (3), same-state out (3)]
        pairs = {}  # (from county, to county) -> [returns, people, agi]
        top = {}    # county -> {"in": [...], "out": [...]}
        for data, inbound in ((inflow, True), (outflow, False)):
            r = rows(data, "latin-1")
            next(r)
            for row in r:
                if len(row) < 9:
                    continue
                a, b = row[0].zfill(2) + row[1].zfill(3), row[2].zfill(2) + row[3].zfill(3)  # the county, the other place
                if a[:2] not in STATES:
                    continue
                n1, n2, agi = num(row[6]), num(row[7]), num(row[8])
                if n1 is None or n1 < 0 or n2 is None or n2 < 0:
                    continue
                agi = agi if agi is not None and agi >= 0 else 0
                t = tot.setdefault(a, [0] * 12)
                off = 0 if inbound else 3
                if b == "96000":
                    t[off:off + 3] = [n1, n2, agi]
                elif b == "97001":
                    t[6 + off:9 + off] = [n1, n2, agi]
                elif b[:2] in STATES and b != a:
                    if inbound:
                        pairs[(b, a)] = [n1, n2, agi]
                    lst = top.setdefault(a, {"in": [], "out": []})["in" if inbound else "out"]
                    lst.append([b, int(n2), round(agi * 1000 / n1) if n1 else None])
        res = {"county": {}, "metro": {}, "state": {}}

        def put(lvl, pid, n):
            if n[1] or n[4]:
                res[lvl][pid] = {"mig_in": int(n[1]), "mig_out": int(n[4]), "mig_net": int(n[1] - n[4]),
                                 "mig_in_income": round(n[2] * 1000 / n[0]) if n[0] else None,
                                 "mig_out_income": round(n[5] * 1000 / n[3]) if n[3] else None}
        for c, t in tot.items():
            put("county", c, t)
        groups = {}
        for c, m in county_to_cbsa.items():
            groups.setdefault(m, []).append(c)
        for m, cs in groups.items():
            members = set(cs)
            n = [sum(tot.get(c, [0] * 12)[i] for c in cs) for i in range(6)]
            for (src, dst), v in pairs.items():
                if src in members and dst in members:  # a move between two of the metro's own counties
                    for i in range(3):
                        n[i] -= v[i]
                        n[3 + i] -= v[i]
            put("metro", m, n)
        for st in STATES:
            cs = [c for c in tot if c[:2] == st]
            n = [sum(tot[c][i] - tot[c][6 + i] for c in cs) for i in range(6)]  # minus moves within the state
            put("state", st, n)
        years[ys] = res
        if not flows_out or y >= int(cache.get("flows_year") or 0):
            flows_out, cache["flows_year"] = {}, y
            for c, d in top.items():
                flows_out[c] = {k: [[f, n, inc] for f, n, inc in sorted(v, key=lambda x: -x[1])[:8]] for k, v in d.items()}
        print(f"  IRS migration {y}: {len(res['county'])} counties")
    cache["flows"] = flows_out
    save_dcache("irs.json", cache)
    return years, flows_out, cache.get("flows_year")


def _plain_name(s):
    """'Doña Ana County' -> 'dona ana', 'Baltimore city' / 'Baltimore (City)' -> 'baltimore city': for matching names."""
    import unicodedata
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    s = s.replace("(city)", "city").replace(".", "").replace("'", "")
    for suffix in (" county", " parish", " borough", " census area", " city and borough", " municipality", " municipio"):
        if s.endswith(suffix):
            s = s[: -len(suffix)]
    return " ".join(s.split())


def air_quality(names):
    """EPA's yearly air quality by county: unhealthy days per year (scaled to a full year of readings) and median AQI.
    Counties are matched by name (EPA's file has no codes); counties without a monitor have no figures."""
    cache = load_dcache("aqi.json") or {}
    lookup = {}
    for pid, n in names.items():
        if len(pid) == 5:
            lookup[(pid[:2], _plain_name(n))] = pid
    by_state_name = {n.lower(): f for f, (a, n) in STATES.items()}
    cache.pop(str(THIS_YEAR), None)
    for y in range(2015, THIS_YEAR):  # full years only (this year's file covers just the months so far)
        ys = str(y)
        if ys in cache and y < THIS_YEAR - 2:
            continue  # the last two years are refreshed, as EPA adds late readings
        try:
            data = fetch(f"https://aqs.epa.gov/aqsweb/airdata/annual_aqi_by_county_{y}.zip", f"aqi_{y}.zip", PLAIN, timeout=60, tries=2)
        except Exception as e:
            print(f"  (EPA air quality {y} not available: {e})")
            continue
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            text = zf.read(zf.namelist()[0])
        r = rows(text, "latin-1")
        head = next(r)
        col = {h: i for i, h in enumerate(head)}
        out = {}
        for row in r:
            st = by_state_name.get(row[col["State"]].lower())
            pid = st and lookup.get((st, _plain_name(row[col["County"]])))
            days = num(row[col["Days with AQI"]])
            if not pid or not days or days < 90:
                continue
            bad = sum(num(row[col[k]]) or 0 for k in ("Unhealthy for Sensitive Groups Days", "Unhealthy Days", "Very Unhealthy Days", "Hazardous Days"))
            out[pid] = [round(bad / days * 365, 1), num(row[col["Median AQI"]])]
        if out:
            cache[ys] = out
            print(f"  EPA air quality {y}: {len(out)} counties")
    save_dcache("aqi.json", cache)
    return cache


def cpi_inflation():
    """US consumer price inflation, % change from a year earlier, by month (BLS CPI-U, all items, not seasonally adjusted).
    BLS's public API first (10 years per request), FRED as a backup; saved, so a failed download keeps the last copy."""
    cached = load_dcache("cpi.json") or {}
    cached_index = load_dcache("cpi_index.json") or {}
    index = {}
    # With a saved copy, only the last two years are asked for (one request): the BLS's keyless API allows few
    # requests a day per address, and GitHub's build machines share addresses. The new months are added to the copy.
    first = THIS_YEAR - 1 if cached_index and min(cached_index) <= "1913-01" else 1913
    try:
        for start in range(first, THIS_YEAR + 1, 10):  # from 1913, when the BLS index starts (inflation from 1914)
            body = json.dumps({"seriesid": ["CUUR0000SA0"], "startyear": str(start), "endyear": str(min(start + 9, THIS_YEAR))}).encode()
            req = urllib.request.Request("https://api.bls.gov/publicAPI/v1/timeseries/data/", data=body,
                                         headers={**PLAIN, "Content-Type": "application/json"})
            res = json.loads(urllib.request.urlopen(req, timeout=60).read())
            if res.get("status") != "REQUEST_SUCCEEDED":
                raise ValueError(res.get("message"))
            for d in res["Results"]["series"][0]["data"]:
                if d["period"].startswith("M") and d["period"] != "M13" and num(d["value"]) is not None:
                    index[f"{d['year']}-{d['period'][1:]}"] = num(d["value"])
            time.sleep(1)
    except Exception as e:
        print(f"  (BLS CPI unavailable: {e}); trying FRED")
        try:
            data = fetch("https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS", "fred_cpi.csv", PLAIN, timeout=40, tries=2)
            index = {r[0][:7]: num(r[1]) for r in list(rows(data))[1:] if len(r) == 2 and num(r[1]) is not None}
        except Exception as e2:
            print(f"  (FRED CPI unavailable: {e2})")
    if index and cached_index:
        index = {**cached_index, **index}  # (new and revised months over the saved ones)
    # A month the BLS never published (October 2025, government shutdown): the midpoint of the months before and after
    # (geometric mean), only to compare against a year later, so October 2026's inflation can be shown.
    base = dict(index)
    for k, v in list(index.items()):
        gap, after = months_back(k, -1), months_back(k, -2)
        if gap not in index and after in index:
            base[gap] = round((v * index[after]) ** 0.5, 3)
    yoy = {k: round((v / base[months_back(k, 12)] - 1) * 100, 2) for k, v in index.items() if base.get(months_back(k, 12))}
    if len(yoy) < len(cached) * 0.9 or len(index) < len(cached_index) * 0.9:
        print("  CPI: keeping the saved copy")
        return cached, cached_index
    yoy, index = dict(sorted(yoy.items())), dict(sorted(index.items()))
    save_dcache("cpi.json", yoy)
    save_dcache("cpi_index.json", index)
    print(f"  CPI inflation through {max(yoy) if yoy else None}, index since {min(index) if index else None}")
    return yoy, index


ASSET_KEYS = ("m2", "gold", "btc", "wage")  # yardsticks for home values (meta["assets"], public)
# ("wage": US average hourly earnings, BLS via FRED, monthly since 2006. A nationwide figure: the map uses its growth
# to carry each place's latest Census income forward to this year, as an estimate, for the income-in-gold / -in-money
# supply charts, until the Census publishes the real figure.)


def long_view(rate_hist, cpi_index, m2=None, gold=None, btc=None, wage=None):
    """Yearly averages for the long-run charts: the 30-year mortgage rate (Freddie Mac, since 1971) and the CPI index,
    plus the latest CPI month, used to restate past prices and payments in today's dollars. Also three yardsticks for
    the charts, each as yearly averages + the latest value: the M2 money supply (Federal Reserve, $ billions,
    monthly since 1959), the gold price (World Bank, $ per troy ounce, monthly since 1960) and the Bitcoin price
    (daily since August 2010, see btc_prices; years with at least 6 months of prices, 5 for Bitcoin)."""
    by = lambda d: {y: round(sum(v) / len(v), 3) for y, v in _group_years(d).items()}
    cpi_year = {y: v for y, v in by(cpi_index).items() if int(y) >= 1975}
    now_k = max(cpi_index) if cpi_index else None
    out = {"rate": {y: round(v, 2) for y, v in by(rate_hist).items()}, "cpi": cpi_year,
           "cpi_now": cpi_index.get(now_k) if now_k else None, "cpi_now_month": now_k,
           "rate_now": rate_hist[max(rate_hist)] if rate_hist else None}  # (latest monthly rate: this year's payment)
    for name, s, digits in (("m2", m2, 1), ("gold", gold, 2), ("btc", btc, 4), ("wage", wage, 3)):
        if not s:
            continue
        months = {}
        for k in s:
            months.setdefault(k[:4], set()).add(k[:7])
        # (Bitcoin: 5 months is enough, so 2010, its first year with a market price from August on, shows too)
        need = 5 if name == "btc" else 6
        yearly = {y: round(v, digits) for y, v in by(s).items() if int(y) >= 1975 and len(months.get(y, ())) >= need}
        k = max(s)
        out.update({name: yearly, f"{name}_now": s[k], f"{name}_now_month": k[:7]})
    return out


def btc_prices():
    """Daily Bitcoin price in $: Coinbase via FRED (CBBTCUSD) from December 2014, and before that Blockchain.com's
    market price, which starts in August 2010 (Bitcoin began in January 2009 but had no market price until 2010).
    Saved, so a failed download keeps the last copy."""
    fred = fred_series("CBBTCUSD", min_rows=1000)
    cached = load_dcache("btc_early.json") or {}
    early = {}
    try:
        raw = fetch("https://api.blockchain.info/charts/market-price?timespan=all&format=json&sampled=false",
                    "btc_blockchain.json", PLAIN, timeout=60, tries=2)
        for p in json.loads(raw)["values"]:
            if p.get("y"):
                early[time.strftime("%Y-%m-%d", time.gmtime(p["x"]))] = float(p["y"])
        if len(early) < 1000:
            raise ValueError(f"only {len(early)} days")
        start = min(fred) if fred else "9999"
        early = {k: v for k, v in early.items() if k < start}
        save_dcache("btc_early.json", early)
        print(f"  Bitcoin before FRED: {len(early)} days from {min(early)}")
    except Exception as e:
        print(f"  ! Blockchain.com Bitcoin price failed ({e}); using the saved copy")
        early = cached
    return {**early, **(fred or {})}


def market_returns():
    """What $100 put in at the start of 1928 grew to by the end of each year: {"YYYY": [US stocks (S&P 500 with
    dividends), home prices (Case-Shiller), gold]}. From Aswath Damodaran's yearly table (NYU Stern), which adds a year
    each January. Saved, so a failed download (or a table that changed its layout) keeps the last copy."""
    cached = load_dcache("market_returns.json") or {}
    try:
        page = fetch("https://pages.stern.nyu.edu/~adamodar/New_Home_Page/datafile/histretSP.html",
                     "damodaran_histretSP.html", PLAIN, timeout=60, tries=2).decode("utf-8", "replace")
        cell = lambda c: re.sub(r"\s+", " ", re.sub(r"<[^>]+>|&nbsp;", " ", c).replace("&amp;", "&")).strip()
        table = [[cell(c) for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", r, flags=re.S)]
                 for r in re.findall(r"<tr[^>]*>(.*?)</tr>", page, flags=re.S)]
        head = next(r for r in table if r and r[0] == "Year" and len(r) > 12 and r[1].startswith("S&P 500"))
        col = {n: [i for i, h in enumerate(head) if h.startswith(n)] for n in ("S&P 500", "Real Estate", "Gold")}
        if any(len(c) != 2 for c in col.values()):   # (each has its yearly change first, then what $100 grew to)
            raise ValueError(f"unexpected columns {head}")
        out = {}
        for r in table:
            if len(r) == len(head) and re.fullmatch(r"(19|20)\d\d", r[0]):
                out[r[0]] = [float(re.sub(r"[$, ]", "", r[col[n][1]])) for n in ("S&P 500", "Real Estate", "Gold")]
                pct = [float(r[col[n][0]].rstrip("%")) for n in ("S&P 500", "Real Estate", "Gold")]
                prev = out.get(str(int(r[0]) - 1))
                if prev and any(abs((b / a - 1) * 100 - c) > 0.1 for a, b, c in zip(prev, out[r[0]], pct)):
                    raise ValueError(f"the value and the yearly change disagree in {r[0]}")
        years = sorted(out)
        if len(years) < 95 or int(years[-1]) - int(years[0]) + 1 != len(years):
            raise ValueError(f"only {len(years)} years read")
        save_dcache("market_returns.json", out)
        print(f"  stock, home and gold returns (Damodaran, NYU): {years[0]}-{years[-1]}")
        return out
    except Exception as e:
        print(f"  (Damodaran's yearly returns not available: {e}); using the saved copy")
        return cached


# The years before today's series begin, for beat_money (finished history, so it never needs updating):
# M2 before 1959: December money stock of Friedman and Schwartz, billions, 1927-1958 (NBER Macrohistory m14144a, m14144c),
# moved onto today's M2 where both exist (January 1959: 207.6). Their M2 leaves out savings banks.
OLD_M2 = dict(zip(range(1927, 1959), [
               45, 46.6, 45.9, 44, 37.3, 34, 30.8, 35.1, 40.3, 45, 44, 46.6, 51.2, 57.7, 64.1, 78.9, 99, 115,
               132.7, 141.5, 148.5, 147.5, 147.6, 152.9, 160.9, 168.6, 173.4, 180.7, 185.2, 188.8, 193.3,
               206.5]))
OLD_M2_JAN59 = 207.6
# BLS rent index (CUUR0000SEHA), yearly averages 1928-1974.
OLD_RENT = dict(zip(range(1928, 1975), [
               32.7, 31.95, 31, 29.15, 25.7, 22.25, 21.3, 21.4, 21.9, 23, 23.675, 23.7, 23.767, 24.15,
               24.692, 24.692, 24.74, 24.825, 24.975, 25.792, 27.5, 28.692, 29.758, 30.925, 32.217, 33.908,
               35.117, 35.608, 36.258, 36.958, 37.642, 38.175, 38.742, 39.233, 39.717, 40.117, 40.533,
               40.933, 41.492, 42.242, 43.25, 44.65, 46.5, 48.65, 50.325, 52.525, 55.15]))
# Census: a year's median rent (with utilities) as a share of the median owner-occupied home's value. Rent and value:
# 2000 $602, $119,600; 1990 $447, $79,100; 1980 $243, $47,200; 1970 $108, $17,000; 1960 $71, $11,900; 1950 $42, $7,354;
# 1940 $27, $2,938; 1930 $27.15 without utilities (about $34.60 with them, as in 1940), $4,778.
CENSUS_YIELD = {y: r * 12 / v for y, r, v in ((1930, 34.6, 4778), (1940, 27, 2938), (1950, 42, 7354), (1960, 71, 11900),
                                               (1970, 108, 17000), (1980, 243, 47200), (1990, 447, 79100), (2000, 602, 119600))}
# Mortgage rates before Freddie Mac's survey (1971), by the year the home is bought. 1935-1949: the FHA's maximum rate
# (5%, then 4.5% from 1939); 1950-1963: yields on FHA loans the December before (NBER Macrohistory m13045); both plus the
# FHA's 0.5% yearly insurance. 1964-1970: new-home mortgages (Economic Report of the President 2000, table B-71), the
# average of the year before and the year itself. Before the FHA (1934) loans like this one did not exist.
# OLD_FHA: the same FHA yields as yearly averages (for the charts by year).
OLD_FHA = {1949: 4.34, 1950: 4.16, 1951: 4.23, 1952: 4.3, 1953: 4.63, 1954: 4.6, 1955: 4.65,
           1956: 4.85, 1957: 5.44, 1958: 5.49, 1959: 5.81, 1960: 6.16, 1961: 5.76, 1962: 5.6}
_NEW_HOME = {1963: 5.89, 1964: 5.83, 1965: 5.81, 1966: 6.25, 1967: 6.46, 1968: 6.97, 1969: 7.81, 1970: 8.45}
OLD_MORTGAGE = {**{y: 5.5 for y in range(1935, 1940)}, **{y: 5.0 for y in range(1940, 1950)},
                **{y: round(v + 0.5, 2) for y, v in zip(range(1950, 1964), [
               4.32, 4.08, 4.26, 4.32, 4.78, 4.56, 4.73, 5.15, 5.61, 5.6, 6.23, 6.04, 5.69, 5.53])},
                **{y: round((_NEW_HOME[y - 1] + _NEW_HOME[y]) / 2, 2) for y in range(1964, 1971)}}
RENT_COSTS = 0.35  # share of rent that goes to taxes, insurance, upkeep and vacancy (same as the cap rate)

# Private mortgage insurance for a down payment under 20%, % of the loan a year, paid until the loan is down to 80% of the
# price (typical costs are about 0.5% to 1.5% a year). Loans before 1963 already carry the FHA's insurance in their rate.
SMALL_DOWN = {5: 0.8, 10: 0.5}


def yearly_return(flows):
    """The average yearly return (%) of money put in (-) and taken out (+) once a month: the internal rate of return."""
    lo, hi = -0.15, 0.1
    for _ in range(50):
        r = (lo + hi) / 2
        v = 0.0
        for c in reversed(flows):
            v = v / (1 + r) + c
        lo, hi = (r, hi) if v > 0 else (lo, r)
    return ((1 + r) ** 12 - 1) * 100


def beat_money(m2, market, btc, rate_hist, homes, rents, rent_cpi):
    """The chart "Which investments beat the money supply?" (free: it uses Zillow). Average yearly growth from the start
    of each year since 1928 to the end of the last full year: {"end": "2025", "y": {"2000": [money supply (M2), US stocks
    with dividends, gold, Bitcoin, then the typical US home: bought with cash, with a mortgage, with cash and rented
    out, with a mortgage and rented out]}, "rate": {"2000": the mortgage rate used}}; None where there is no data.
    Homes: Zillow's typical home value since 2000, moved back with the Case-Shiller index. Mortgage: 20% down, 30-year
    fixed at the average rate of the month before (1971: April, the first one published), never refinanced; the return
    is on the owner's own money (down payment and monthly payments). Rent: Zillow since 2015, before that moved back
    with the BLS rent index, minus RENT_COSTS. The index alone makes old rents too high (the BLS says it missed part of
    the increases then), so before 2000 it is tied to the Census every ten years: rent compared with home values changed
    as much as CENSUS_YIELD did. Before 1971: OLD_M2, OLD_RENT and OLD_MORTGAGE above; no mortgage before 1935.
    Income tax and the costs of buying and selling are left out."""
    m2 = {d[:7]: v for d, v in (m2 or {}).items()}
    if m2.get("1959-01"):
        m2.update({f"{y}-12": v * m2["1959-01"] / OLD_M2_JAN59 for y, v in OLD_M2.items()})
    if not (m2 and market and homes and rents and rent_cpi):
        return None
    end = min(int(max(market)), *(int(max(s)[:4]) - (max(s)[5:7] != "12") for s in (m2, homes, rents)))
    dec, e = (lambda y: f"{y}-12"), str(end)
    btc_end = {}
    for d in sorted(btc or {}):
        btc_end[d[:4]] = btc[d]   # (the last price of each year)
    if market:
        market = {"1927": [100.0, 100.0, 100.0], **market}   # (the table counts from $100 at the start of 1928)
    def home(y):   # the typical home's price at the end of year y
        if y >= 2000:
            return homes.get(dec(y))
        return homes[dec(2000)] * market[str(y)][1] / market["2000"][1] if homes.get(dec(2000)) else None
    base = [v for k, v in rents.items() if k[:4] == "2015"]
    base, idx = sum(base) / len(base), {**{str(y): v for y, v in OLD_RENT.items()}, **rent_cpi["years"]}
    def rent(ym):   # monthly rent; before 2015 the yearly index, in a straight line between the middles of the years
        if ym in rents:
            return rents[ym]
        t = int(ym[:4]) + (int(ym[5:]) - 6.5) / 12
        y = max(1928, math.floor(t))
        r = base * (idx[str(y)] * (1 - (t - y)) + idx[str(min(y + 1, 2015))] * (t - y)) / idx["2015"]
        if t >= 2000:
            return r
        d = min(6, max(0, math.floor(t / 10) - 193))   # (between two censuses the correction moves in a straight line)
        w = min(1, max(0, (t - 1930 - d * 10) / 10))
        return r * fix[1930 + d * 10] ** (1 - w) * fix[1940 + d * 10] ** w
    mid = lambda y: (home(y - 1) + home(y)) / 2
    fix = {y: (CENSUS_YIELD[y] / CENSUS_YIELD[2000]) * (mid(y) / mid(2000)) / (idx[str(y)] / idx["2000"]) for y in CENSUS_YIELD}
    first_rate = min(rate_hist)
    grow = lambda a, b, n: round(((b / a) ** (1 / n) - 1) * 100, 1) if a and b else None
    out, used, small = {}, {}, {str(d): {} for d in SMALL_DOWN}
    for y in range(1928, end - 1):   # (at least three years)
        p, n = y - 1, end - y + 1
        row = [grow(m2.get(dec(p)), m2.get(dec(end)), n), grow(market[str(p)][0], market[e][0], n),
               grow(market[str(p)][2], market[e][2], n), grow(btc_end.get(str(p)), btc_end.get(e), n)]
        price, worth = home(p), home(end)
        row.append(grow(price, worth, n))
        rate = rate_hist.get(dec(p)) or (rate_hist[first_rate] if first_rate[:4] == str(y) else OLD_MORTGAGE.get(y))
        months = n * 12
        flows = lambda put, pay, get, sale: yearly_return([-put] + [g - (pay if i < 360 else 0) + (sale if i == months - 1 else 0) for i, g in enumerate(get)])
        none = [0.0] * months
        net = [rent(f"{y + i // 12}-{i % 12 + 1:02d}") * (1 - RENT_COSTS) for i in range(months)]
        mort = mort_rent = None
        if price and worth and rate:
            i, loan = rate / 1200, price * 0.8
            pay = loan * i / (1 - (1 + i) ** -360)
            owed = max(0.0, loan * (1 + i) ** months - pay * ((1 + i) ** months - 1) / i) if months < 360 else 0.0
            mort = round(flows(price * 0.2, pay, none, worth - owed), 1)
            if net:
                mort_rent = round(flows(price * 0.2, pay, net, worth - owed), 1)
            used[str(y)] = round(rate, 1)
            for d, fee in SMALL_DOWN.items():   # the same two loans with a smaller down payment: [with a mortgage, and rented out]
                put, owe = price * d / 100, price * (1 - d / 100)
                pay = owe * i / (1 - (1 + i) ** -360)
                pmi, out_go = owe * fee / 1200 if y >= 1963 else 0.0, []
                for _ in range(months):
                    if len(out_go) >= 360:
                        out_go.append(0.0)
                        continue
                    out_go.append(pay + (pmi if owe > price * 0.8 else 0.0))
                    owe = owe * (1 + i) - pay
                left = worth - (owe if months < 360 else 0.0)
                run = lambda get: round(yearly_return([-put] + [g - c + (left if n_ == months - 1 else 0) for n_, (g, c) in enumerate(zip(get, out_go))]), 1)
                small[str(d)][str(y)] = [run(none), run(net)]
        row += [mort, round(flows(price, 0, net, worth), 1) if net and price and worth else None, mort_rent]
        if row[0] is not None:
            out[str(y)] = row
    print(f"  what beat the money supply: {min(out)}-{end}; since 2000: {out.get('2000')}; since {min(out)}: {out[min(out)]}")
    # the typical US rent, yearly averages ("Rent since 1928"): estimates until 2014, Zillow from 2015
    rent_year = {str(y): round(sum(rent(f"{y}-{i:02d}") for i in range(1, 13)) / 12) for y in range(1928, end + 1)}
    # Bitcoin began in January 2009 but had no market price until August 2010: for the start years 2009 and 2010 the map
    # shows its growth since that first price, next to the money supply's over the same months.
    first = min(btc) if btc else None
    since = None
    if first and first[:4] in ("2009", "2010") and btc_end.get(e) and m2.get(first[:7]):
        n = (date(end, 12, 31) - date.fromisoformat((first + "-01")[:10])).days / 365.25
        since = {"from": first[:7], "v": grow(btc[first], btc_end[e], n), "m2": grow(m2[first[:7]], m2[dec(end)], (end - int(first[:4])) + (12 - int(first[5:7])) / 12)}
    return {"end": e, "y": out, "rate": used, "rent": rent_year, "btc_first": since, "down": small}


def old_years(market, m2, gold, cpi_index):
    """1928-1974 for the whole US, so the long-run charts (which start in 1975 with FHFA's index) can go further back:
    yearly {"hv": home prices with 1975 = 1 (Case-Shiller, as in market_returns), "rate": mortgage rate since 1935 (see
    OLD_MORTGAGE), "cpi", "m2" ($ billions, see OLD_M2), "gold" ($ per ounce)}. Free charts only."""
    if not (market and market.get("1975") and m2 and gold and cpi_index):
        return None
    market = {"1927": [100.0, 100.0, 100.0], **market}
    mid = lambda i, y: (market[str(y - 1)][i] + market[str(y)][i]) / 2   # (a year's average from its two ends)
    by = lambda s: {int(y): sum(v) / len(v) for y, v in _group_years(s).items()}
    m2_year, gold_year, cpi_year = by(m2), by(gold), by(cpi_index)
    join = next(v for d, v in sorted(m2.items()) if d[:7] == "1959-01") / OLD_M2_JAN59
    fha = {y: v + 0.5 for y, v in OLD_FHA.items()}
    years = range(1928, 1975)
    return {
        "hv": {str(y): round(mid(1, y) / mid(1, 1975), 4) for y in years},
        "rate": {str(y): round(v, 2) for y, v in sorted({**{y: 5.5 for y in range(1935, 1939)}, 1939: 5.3,
                 **{y: 5.0 for y in range(1940, 1949)}, **fha, **_NEW_HOME}.items())},
        "cpi": {str(y): round(cpi_year[y], 3) for y in years if y in cpi_year},
        "m2": {str(y): round(m2_year[y] if y in m2_year else (OLD_M2[y - 1] + OLD_M2[y]) / 2 * join, 1) for y in years},
        # (1934: the new price of $35 held from January 31)
        "gold": {str(y): round(gold_year[y] if y in gold_year else (market["1934"][2] if y == 1934 else mid(2, y)) * gold_year[1960] / mid(2, 1960), 2) for y in years},
    }


def gold_prices():
    """Monthly gold price, $ per troy ounce (London fixing), from the World Bank's commodity prices ("Pink Sheet"),
    since 1960. The file's address changes when the World Bank republishes it, so it's looked up on their page first.
    Saved, so a failed download keeps the last copy."""
    cached = load_dcache("gold.json") or {}
    try:
        page = fetch("https://www.worldbank.org/en/research/commodity-markets", "wb_commodity_page.html", PLAIN, timeout=60, tries=2)
        page = page.decode("utf-8", "ignore") if isinstance(page, bytes) else page
        link = re.search(r'https?://[^"\s]*CMO-Historical-Data-Monthly\.xlsx', page).group(0)
        data = fetch(link, "wb_cmo_monthly.xlsx", PLAIN, timeout=120, tries=2)
        out = {}
        for sh in range(1, 6):
            col = None
            for row in xlsx_rows(data, sh):
                if col is None:
                    col = next((i for i, x in enumerate(row) if str(x).strip() == "Gold"), None)
                    continue
                m = re.fullmatch(r"(\d{4})M(\d\d)", (row[0] if row else "").strip())
                if m and len(row) > col and num(row[col]) is not None:
                    out[f"{m.group(1)}-{m.group(2)}"] = num(row[col])
            if out:
                break
        if len(out) < max(500, len(cached) * 0.9):
            raise ValueError(f"only {len(out)} months")
        save_dcache("gold.json", out)
        print(f"  gold price: {len(out)} months through {max(out)}")
        return out
    except Exception as e:
        print(f"  (World Bank gold price not available: {e}); using the saved copy")
        return cached


def _group_years(d):
    out = {}
    for k, v in (d or {}).items():
        if v is not None:
            out.setdefault(k[:4], []).append(v)
    return out


def long_values(a, lv, hv_now=None):
    """Latest-year values of the long-run data points (the charts show every year since 1975):
    mortgage payment on the typical home (20% down, that year's average rate), the same in today's dollars,
    and the home value in today's dollars."""
    hl = (a or {}).get("hv_long")
    if not hl or not lv or not lv.get("cpi_now"):
        return {}
    y = max(hl)
    rate, c = lv["rate"].get(y), lv["cpi"].get(y)
    out = {}
    if hv_now:  # this year so far, from Zillow's latest value (the map's charts end with the same point)
        out["hv_long"] = out["hv_real"] = rnd(hv_now, 0)  # (in today's dollars, today's value is itself)
        r_now = lv.get("rate_now") or rate
        if r_now:
            out["mtg_long"] = out["mtg_real"] = rnd(payment(hv_now, r_now), 0)
            if lv.get("m2_now"):
                out["mtg_m2"] = out["mtg_long"]  # (today's payment in today's money supply is today's payment)
    if rate and not hv_now:
        out["mtg_long"] = rnd(payment(hl[y], rate), 0)
        if c:
            out["mtg_real"] = rnd(payment(hl[y], rate) * lv["cpi_now"] / c, 0)
    if c and not hv_now:
        out["hv_real"] = rnd(hl[y] * lv["cpi_now"] / c, 0)
    # Free (Zillow-based, owner's choice): the home value in today's money supply, in ounces of gold and in bitcoins. Latest value
    # = Zillow's latest typical home value with the latest M2 / gold / Bitcoin price (the map's charts end with the same
    # point); without a Zillow value, the latest yearly figure (that year's averages).
    if hv_now:
        if lv.get("m2_now"):
            out["hv_m2"] = rnd(hv_now, 0)  # (today's value in today's money supply is today's value)
        if lv.get("gold_now"):
            out["hv_gold"] = rnd(hv_now / lv["gold_now"], 1)
        if lv.get("btc_now"):
            out["hv_btc"] = rnd(hv_now / lv["btc_now"], 2)
        return out
    m = (lv.get("m2") or {}).get(y)
    if m and lv.get("m2_now"):
        out["hv_m2"] = rnd(hl[y] * lv["m2_now"] / m, 0)
        if rate:
            out["mtg_m2"] = rnd(payment(hl[y], rate) * lv["m2_now"] / m, 0)
    g = (lv.get("gold") or {}).get(y)
    if g:
        out["hv_gold"] = rnd(hl[y] / g, 1)
    bt = (lv.get("btc") or {}).get(y)
    if bt:
        out["hv_btc"] = rnd(hl[y] / bt, 2)
    return out


# ---------- metric math ----------
def latest(series):
    if not series:
        return None, None
    k = max(series)
    return k, series[k]


def months_back(ym, n):
    y, m = int(ym[:4]), int(ym[5:])
    m -= n
    while m <= 0:
        m += 12
        y -= 1
    while m > 12:  # (n below 0: months ahead)
        m -= 12
        y += 1
    return f"{y:04d}-{m:02d}"


def change(series, n):
    """% change over n months, from the latest month."""
    k, v = latest(series)
    if k is None:
        return None
    old = series.get(months_back(k, n))
    return (v / old - 1) * 100 if old else None


def trend_gap(series, min_points=120):
    """How far today's value sits above (+) or below (-) its pre-2020 long-term trend line (log-linear fit)."""
    pts = [(i, math.log(v)) for i, (k, v) in enumerate(sorted(series.items())) if k < "2020-01" and v > 0]
    if len(pts) < min_points:
        return None
    n = len(pts)
    mx, my = sum(p[0] for p in pts) / n, sum(p[1] for p in pts) / n
    sxx = sum((p[0] - mx) ** 2 for p in pts)
    slope = sum((p[0] - mx) * (p[1] - my) for p in pts) / sxx
    i_now = len(series) - 1
    fair = math.exp(my + slope * (i_now - mx))
    return (latest(series)[1] / fair - 1) * 100


def income_month(inc, ym):
    """Household income for a month: each year's figure sits at mid-year, months in between are interpolated, and months
    after the last published year grow at the last 3 years' average pace (kept between 0% and 4% a year)."""
    yrs = sorted(int(y) for y, v in (inc or {}).items() if v)
    if not yrs:
        return None
    t = int(ym[:4]) + (int(ym[5:7]) - 7) / 12
    first, last = yrs[0], yrs[-1]
    if t >= last:
        prev = inc.get(str(last - 3))
        g = min(0.04, max(0.0, (inc[str(last)] / prev) ** (1 / 3) - 1)) if prev else 0.03
        return inc[str(last)] * (1 + g) ** (t - last)
    if t <= first:
        return inc[str(first)] if t > first - 1 else None
    lo = max(y for y in yrs if y <= t)
    hi = min(y for y in yrs if y > t)
    return inc[str(lo)] + (inc[str(hi)] - inc[str(lo)]) * (t - lo) / (hi - lo)


def fair_ratio(series, inc, years=20, min_months=60):
    """The place's average price-to-income ratio over the last 20 years (or as far back as both go). Fair value for any
    month = that month's income x this ratio; today's price above it = overvalued. Same idea Reventure describes."""
    if not series or not inc:
        return None
    last = max(series)
    start = months_back(last, years * 12)
    ratios = [v / i for k, v in series.items() if k > start and v and (i := income_month(inc, k))]
    return sum(ratios) / len(ratios) if len(ratios) >= min_months else None


def fair_gap(series, inc, years=20, min_months=60):
    r = fair_ratio(series, inc, years, min_months)
    if not r:
        return None
    k, v = latest(series)
    return (v / (income_month(inc, k) * r) - 1) * 100


def house_rent(rent, ratio):
    """Estimated rent for houses: a place's typical rent x its metro's house-to-all-homes rent ratio, month by month."""
    if not rent or not ratio:
        return None
    out = {k: round(v * ratio[k]) for k, v in rent.items() if ratio.get(k)}
    return out or None


US_SUM = {"pop", "births", "deaths", "natural", "intl_mig", "permits", "units", "jobs", "flood_claims", "flood_paid", "apps", "origs"}
# Mortgage-lending rates and medians: combined weighted by each state's loans (not its population).
US_BY_LOANS = {"avg_rate", "conv_pct", "govt_pct", "fha_pct", "va_pct", "usda_pct", "ltv", "dti", "dti43", "buyer_income", "loan_amt",
               "price_med", "second_pct", "investor_pct", "si_pct", "close_loan_pct", "close_loan_pct_inv"}
# ...except medians, which come from the counties (see us_yearly).
US_MEDIANS = {"price_med", "loan_amt", "buyer_income", "ltv", "dti"}
US_SKIP = {"dom_mig", "dom_mig_pct", "growth_score", "density", "income", "poverty", "income_growth", "income_real", "pop_growth",
           "pop_growth_5y", "job_growth", "pay_growth", "avg_pay", "hv_long", "hpi_change", "prop_tax", "rpp_all", "rpp_housing"}


def us_yearly(A, R, hpi):
    """Yearly figures for the whole country. Official national numbers where they exist (Census income and poverty,
    BLS jobs and pay, FHFA prices); otherwise counts are added up over the 50 states and DC, and rates and averages
    are combined weighted by each state's population. Net moves between states cancel out nationally, so they are left
    out; the US shows how many people moved between states instead."""
    states = {s: A["state"][s] for s in STATES if s in A["state"]}
    pops = {s: a.get("pop") or {} for s, a in states.items()}
    keys = {k for a in states.values() for k, v in a.items() if isinstance(v, dict)}
    us = {}
    for k in keys - US_SKIP:
        if k.startswith("mig_"):
            continue
        for y in {y for a in states.values() for y in (a.get(k) if isinstance(a.get(k), dict) else {})}:
            wk = "origs" if k in US_BY_LOANS else "apps" if k == "denial" else None
            vals = [(a[k][y], ((a.get(wk) or {}).get(y) or 0) if wk else (pops[s].get(y) or latest(pops[s])[1] or 0)) for s, a in states.items()
                    if isinstance(a.get(k), dict) and a[k].get(y) is not None]
            if len(vals) < 40:  # most of the country has to report it
                continue
            if k in US_SUM:
                us.setdefault(k, {})[y] = tidy(sum(v for v, _ in vals))
            else:
                tw = sum(w for _, w in vals)
                if tw:
                    us.setdefault(k, {})[y] = tidy(sum(v * w for v, w in vals) / tw)
    # Mortgage medians (price, loan, buyer income, LTV, DTI): an average of the states' medians leans toward the
    # expensive big states (2025: about $401,000-422,000 for the price, against a national middle near $375,000).
    # Instead: the middle of all counties' medians, each weighted by its number of mortgages, close to the median of
    # every loan in the country.
    counties = A.get("county") or {}
    for k in US_MEDIANS:
        for y in {y for a in counties.values() for y in (a.get(k) if isinstance(a.get(k), dict) else {})}:
            vals = sorted((a[k][y], (a.get("origs") or {}).get(y) or 0) for a in counties.values()
                          if isinstance(a.get(k), dict) and a[k].get(y) is not None)
            tot = sum(w for _, w in vals)
            if len(vals) < 1000 or not tot:
                continue
            acc = 0
            for v, w in vals:
                acc += w
                if acc >= tot / 2:
                    us.setdefault(k, {})[y] = tidy(v)
                    break
    for k in ("income", "poverty"):
        if (R.get("US") or {}).get(k):
            us[k] = {str(y): v for y, v in R["US"][k].items()}
    qa = A["state"].pop("US", None) or {}  # BLS publishes national jobs and pay as area "US000"
    for k in ("jobs", "avg_pay", "job_growth", "pay_growth"):
        if qa.get(k):
            us[k] = qa[k]
    # When BLS's national row isn't there: average pay over the states weighted by jobs; growth from the US totals.
    if not us.get("avg_pay"):
        for y in {y for a in states.values() for y in (a.get("avg_pay") or {})}:
            vals = [(a["avg_pay"][y], (a.get("jobs") or {}).get(y) or 0) for a in states.values() if (a.get("avg_pay") or {}).get(y)]
            tw = sum(w for _, w in vals)
            if len(vals) >= 40 and tw:
                us.setdefault("avg_pay", {})[y] = round(sum(v * w for v, w in vals) / tw)
    for k, g in (("jobs", "job_growth"), ("avg_pay", "pay_growth")):
        if not us.get(g):
            s = us.get(k) or {}
            for y, v in s.items():
                old = s.get(str(int(y) - 1))
                if old:
                    us.setdefault(g, {})[y] = round((v / old - 1) * 100, 2)
    # Density: everyone in the country over the country's land (each state's land = its people / its density).
    for y in {y for a in states.values() for y in (a.get("density") or {})}:
        land = sum(pops[s].get(y) / a["density"][y] for s, a in states.items() if (a.get("density") or {}).get(y) and pops[s].get(y))
        people = sum(pops[s].get(y) for s, a in states.items() if (a.get("density") or {}).get(y) and pops[s].get(y))
        if land:
            us.setdefault("density", {})[y] = tidy(people / land)
    # Moves between states (IRS): everyone who moved into a state from another one, and their average income.
    # (Net moves cancel out for the country as a whole, so they are left out.)
    for k, w_key in (("mig_in", None), ("mig_out", None), ("mig_in_income", "mig_in"), ("mig_out_income", "mig_out")):
        for y in {y for a in states.values() for y in (a.get(k) or {})}:
            vals = [(a[k][y], (a.get(w_key) or {}).get(y) or 0 if w_key else 1) for a in states.values() if (a.get(k) or {}).get(y) is not None]
            if len(vals) < 40:
                continue
            if w_key is None:
                us.setdefault(k, {})[y] = int(sum(v for v, _ in vals))
            elif sum(w for _, w in vals):
                us.setdefault(k, {})[y] = round(sum(v * w for v, w in vals) / sum(w for _, w in vals))
    # Growth outlook: the states' scores, weighted by population (the score ranks places against each other).
    for y in {y for a in states.values() for y in (a.get("growth_score") or {})}:
        vals = [(a["growth_score"][y], pops[s].get(y) or latest(pops[s])[1] or 0) for s, a in states.items() if (a.get("growth_score") or {}).get(y) is not None]
        tw = sum(w for _, w in vals)
        if len(vals) >= 40 and tw:
            us.setdefault("growth_score", {})[y] = round(sum(v * w for v, w in vals) / tw)
    for k, g, back in (("pop", "pop_growth", 1), ("pop", "pop_growth_5y", 5), ("income", "income_growth", 1)):
        s = us.get(k) or {}
        for y, v in s.items():
            old = s.get(str(int(y) - back))
            if old:
                us.setdefault(g, {})[y] = tidy((v / old - 1) * 100)
    years = {y for a in states.values() for y in (a.get("rpp_all") or {})}
    if years:  # prices compared with the US average: the US itself is 100 by definition
        us["rpp_all"] = {y: 100.0 for y in years}
        us["rpp_housing"] = {y: 100.0 for y in years}
        us["income_real"] = {y: v for y, v in (us.get("income") or {}).items() if y in years}
    if (hpi.get("us") or {}).get("US"):
        us["hpi_change"] = hpi_change(hpi["us"]["US"])
    return us


def window_extreme(series, start, end, fn):
    vals = [v for k, v in series.items() if start <= k <= end]
    return fn(vals) if vals else None


def payment(price, rate):
    """Monthly principal + interest: 30-year fixed, 20% down."""
    loan, r = price * 0.8, rate / 100 / 12
    return loan * r / (1 - (1 + r) ** -360)


def vs_prepandemic(series):
    """Latest value vs the same calendar month's 2017-2019 average, in %."""
    k, v = latest(series)
    if k is None:
        return None
    base = [series.get(f"{y}-{k[5:]}") for y in (2017, 2018, 2019)]
    base = [b for b in base if b]
    return (v / (sum(base) / len(base)) - 1) * 100 if base else None


def rnd(v, digits):
    if v is None or not math.isfinite(v):
        return None
    return round(v, digits) if digits else int(round(v))


def tidy(v):
    """Round for storage: big numbers to whole numbers, small ones to a few decimals."""
    if v is None or not math.isfinite(v):
        return None
    a = abs(v)
    return int(round(v)) if a >= 1000 else round(v, 1) if a >= 100 else round(v, 2) if a >= 1 else round(v, 4)


EXPENSES = 0.35  # share of rent assumed to go to taxes, insurance, upkeep and vacancy (for the cap rate)


def metrics_for(z, zr, rt, income, rate, forecast=None, sfr=None, condo=None, rent_sfr=None, units=None, tax_rate=None, inc_series=None):
    """Monthly-data metrics for one place. z/zr/sfr/condo/rent_sfr: Zillow series, rt: Realtor.com series."""
    m = {}
    hv_k, hv = latest(z or {})
    rent_k, rent = latest(zr or {})
    if hv:
        m["hv"] = rnd(hv, 0)
        m["hv_mom"] = rnd(change(z, 1), 2)
        m["hv_yoy"] = rnd(change(z, 12), 1)
        m["hv_5y"] = rnd(change(z, 60), 1)
        m["overvalued"] = rnd(fair_gap(z, inc_series), 1)
        r = fair_ratio(z, inc_series)
        if r:
            m["fair_value"] = rnd(income_month(inc_series, max(z)) * r, 0)
        peak22 = window_extreme(z, "2022-01", "2022-12", max)
        m["from_2022_peak"] = rnd((hv / peak22 - 1) * 100, 1) if peak22 else None
        peak = window_extreme(z, "2005-01", "2008-12", max)
        trough = window_extreme(z, "2008-01", "2013-12", min)
        m["crash_2007"] = rnd((trough / peak - 1) * 100, 1) if peak and trough else None
        pmt = payment(hv, rate)
        m["mtg_pmt"] = rnd(pmt, 0)
        if income:
            m["hv_income"] = rnd(hv / income, 1)
            m["mtg_pct_income"] = rnd(pmt * 12 / income * 100, 1)
        m["salary_needed"] = rnd(pmt * 12 / 0.30, 0)  # payment at 30% of gross income
        if tax_rate:
            m["prop_tax"] = rnd(hv * tax_rate / 100, 0)
    for key, s in (("sfr", sfr), ("condo", condo)):
        k, v = latest(s or {})
        if v:
            m[key] = rnd(v, 0)
            m[key + "_yoy"] = rnd(change(s, 12), 1)
    if forecast is not None:
        m["fc_1y"] = rnd(forecast, 1)
    if rent:
        m["rent"] = rnd(rent, 0)
        m["rent_yoy"] = rnd(change(zr, 12), 1)
        m["rent_overvalued"] = rnd(fair_gap(zr, inc_series, min_months=48), 1)
        if income:
            m["rent_pct_income"] = rnd(rent * 12 / income * 100, 1)
        if hv:
            m["price_rent"] = rnd(hv / (rent * 12), 1)
            m["gross_yield"] = rnd(rent * 12 / hv * 100, 2)
            m["cap_rate"] = rnd(rent * 12 * (1 - EXPENSES) / hv * 100, 2)
            m["buy_vs_rent"] = rnd(payment(hv, rate) - rent, 0)
    k, v = latest(rent_sfr or {})
    if v:
        m["rent_sfr"] = rnd(v, 0)
        m["rent_sfr_yoy"] = rnd(change(rent_sfr, 12), 1)  # (for the monthly watchlist email)
    if rt:
        for k in ("inv", "dom", "newl", "lp"):
            kk, v = latest(rt[k])
            if v is not None:
                m[k] = rnd(v, 0)
                m[k + "_yoy"] = rnd(change(rt[k], 12), 1)
        m["inv_mom"] = rnd(change(rt["inv"], 1), 1)
        _, ppsf = latest(rt.get("ppsf") or {})
        _, sqft = latest(rt.get("sqft") or {})
        if ppsf:
            m["ppsf"] = rnd(ppsf, 0)
        if sqft:
            m["med_sqft"] = rnd(sqft, 0)
        kk, v = latest(rt["cut"])
        if v is not None:
            m["cut"] = rnd(v * 100, 1)
        kk, v = latest(rt.get("inc") or {})
        if v is not None:
            m["price_up"] = rnd(v * 100, 1)
        m["inv_vs_2019"] = rnd(vs_prepandemic(rt["inv"]), 1)
        _, pend = latest(rt["pend"])
        _, inv = latest(rt["inv"])
        if pend:
            m["sales"] = rnd(pend, 0)
            m["sales_yoy"] = rnd(change(rt["pend"], 12), 1)
            m["sales_vs_2019"] = rnd(vs_prepandemic(rt["pend"]), 1)
        if pend and inv:
            m["months_supply"] = rnd(inv / pend, 1)  # rough: active listings per pending sale
            m["pending_ratio"] = rnd(pend / inv * 100, 0)  # pending sales per 100 listings
        if inv and units:
            m["inv_pct_houses"] = rnd(inv / units * 100, 2)
    return {k: v for k, v in m.items() if v is not None}


def trim_series(s, start):
    return {k: (round(v) if v >= 1000 else round(v, 4)) for k, v in sorted(s.items()) if k >= start}


# ---------- yearly data points ----------
SUMMABLE = ("pop", "births", "deaths", "natural", "dom_mig", "intl_mig", "agepop", "u18", "a2544", "a65", "a75", "medage_w",
            "permits", "units", "votes_t", "votes_d", "votes_r")


def add_up(R, members):
    """Raw yearly numbers for a group of counties (a metro, or a state where the source has no state rows)."""
    out = {}
    for f in SUMMABLE:
        acc = {}
        for c in members:
            for y, v in R.get(c, {}).get(f, {}).items():
                acc[y] = acc.get(y, 0) + v
        if acc:
            out[f] = acc
    # Weighted averages: income and poverty by population, temperature by land area.
    for f, wf in (("income", "pop"), ("poverty", "pop"), ("temp", "area")):
        acc, wts = {}, {}
        for c in members:
            rec = R.get(c, {})
            for y, v in rec.get(f, {}).items():
                w = rec.get("area_") if wf == "area" else (rec.get("pop", {}).get(y) or (latest({str(k): x for k, x in rec.get("pop", {}).items()})[1]))
                if w:
                    acc[y] = acc.get(y, 0) + v * w
                    wts[y] = wts.get(y, 0) + w
        if acc:
            out[f] = {y: acc[y] / wts[y] for y in acc if wts[y]}
    area = sum(R.get(c, {}).get("area_") or 0 for c in members)
    if area:
        out["area_"] = area
    return out


def derive(r):
    """Raw yearly numbers -> yearly data points {metric: {"YYYY": value}}."""
    out = {}

    def put(k, y, v):
        if v is not None and math.isfinite(v):
            out.setdefault(k, {})[str(y)] = tidy(v)
    g = lambda f: r.get(f) or {}
    pop, area = g("pop"), r.get("area_")
    for y, p in sorted(pop.items()):
        if not p:
            continue
        put("pop", y, p)
        if pop.get(y - 1):
            put("pop_growth", y, (p / pop[y - 1] - 1) * 100)
        if pop.get(y - 5):
            put("pop_growth_5y", y, (p / pop[y - 5] - 1) * 100)
        if area:
            put("density", y, p / area)
        for f in ("births", "deaths", "natural", "dom_mig", "intl_mig"):
            v = g(f).get(y)
            if v is not None:
                put(f, y, v)
                put(f + "_pct", y, v / p * 100)
        b, d = g("births").get(y), g("deaths").get(y)
        if b and d:
            put("birth_death", y, b / d)
    for y, p in sorted(g("agepop").items()):
        if not p:
            continue
        u18, a2544, a65, a75 = (g(f).get(y) for f in ("u18", "a2544", "a65", "a75"))
        if u18 is not None:
            put("u18_pct", y, u18 / p * 100)
        if a2544 is not None:
            put("a2544_pct", y, a2544 / p * 100)
        if a65 is not None:
            put("a65_pct", y, a65 / p * 100)
        if a75 is not None:
            put("a75_pct", y, a75 / p * 100)
        if a65:
            put("r_u18_65", y, (u18 or 0) / a65)
            put("r_2544_65", y, (a2544 or 0) / a65)
        if a75:
            put("r_u18_75", y, (u18 or 0) / a75)
            put("r_2544_75", y, (a2544 or 0) / a75)
        med = g("medage").get(y) or (g("medage_w").get(y, 0) / p or None)
        put("med_age", y, med)
    inc = g("income")
    for y, v in sorted(inc.items()):
        put("income", y, v)
        if inc.get(y - 1):
            put("income_growth", y, (v / inc[y - 1] - 1) * 100)
    for y, v in g("poverty").items():
        put("poverty", y, v)
    units = g("units")
    for y, v in sorted(units.items()):
        put("units", y, v)
        if units.get(y - 1):
            put("units_growth", y, (v / units[y - 1] - 1) * 100)
    for y, v in g("permits").items():
        put("permits", y, v)
        base = units.get(y - 1) or units.get(y)
        if base:
            put("permits_pct", y, v / base * 100)
    for y, t in g("votes_t").items():
        if t:
            put("vote_r", y, (g("votes_r").get(y) or 0) / t * 100)
            put("vote_d", y, (g("votes_d").get(y) or 0) / t * 100)
    for y, v in g("temp").items():
        put("temp", y, v)
    return out


def percentile_ranks(values):
    """{id: value} -> {id: 0..1} (ties share a rank)."""
    items = sorted(values.items(), key=lambda kv: kv[1])
    n = len(items)
    return {k: (i / (n - 1) if n > 1 else 0.5) for i, (k, _) in enumerate(items)}


def growth_scores(A):
    """Long-Term Growth Score (0-100), yearly, for one level: the average percentile rank of 5-year population growth,
    net domestic migration (as % of population) and 5-year median income growth."""
    years = sorted({y for rec in A.values() for y in rec.get("pop_growth_5y", {})})
    for y in years:
        y5 = str(int(y) - 5)
        parts = []
        for key in ("pop_growth_5y", "dom_mig_pct"):
            parts.append(percentile_ranks({pid: rec[key][y] for pid, rec in A.items() if y in rec.get(key, {})}))
        inc = {pid: rec["income"][y] / rec["income"][y5] - 1 for pid, rec in A.items() if y in rec.get("income", {}) and rec["income"].get(y5)}
        parts.append(percentile_ranks(inc))
        for pid in parts[0]:
            got = [p[pid] for p in parts if pid in p]
            if len(got) == 3:
                A[pid].setdefault("growth_score", {})[y] = round(sum(got) / 3 * 100)


def yoy_series(s):
    """{year: value} -> {year: % change from the year before} (only for back-to-back years)."""
    return {y: tidy((v / s[str(int(y) - 1)] - 1) * 100) for y, v in (s or {}).items() if v and s.get(str(int(y) - 1))}


def bah_series(a):
    """The military housing allowance in the rent outlook (Department of Defense; the E-6 with-family rate, about a
    3-bedroom, as in the Deal analyzer): its 3-year change, and the latest rate vs. the rent tenants actually pay
    (latest Census survey). Back-tested with drafts/tune.py [long] on 2017-2019, checked on 2020-2024."""
    b = {int(y): v for y, v in (a.get("bah_e6_dep") or {}).items() if isinstance(v, (int, float)) and v}
    rc = {int(y): v for y, v in (a.get("rent_census") or {}).items() if isinstance(v, (int, float)) and v}
    out = {}
    if b:
        out["bah_3y"] = {str(y): tidy((v / b[y - 3] - 1) * 100) for y, v in b.items() if b.get(y - 3)}
        if rc:
            out["bah_vs_market"] = {str(max(b)): tidy((b[max(b)] / rc[max(rc)] - 1) * 100)}
    return {k: s for k, s in out.items() if s}


def outlook_series(a):
    """Extra yearly figures the Premium outlook scores use, from a place's own yearly series (nothing borrowed):
    3-year changes in FHFA prices, jobs, income, HUD 2-bedroom rent and Census median rent; last year's Census rent
    change; HUD rent vs. the rent tenants actually pay; HUD rent growth minus income growth; and Overvaluation %
    (FHFA index / household income vs. this place's own long-run average)."""
    def ser(k):
        return {int(y): v for y, v in (a.get(k) or {}).items() if isinstance(v, (int, float))}

    def change(s, n):
        return {str(y): tidy((v / s[y - n] - 1) * 100) for y, v in s.items() if v and s.get(y - n)}

    hc = ser("hpi_change")
    hpi3 = {}
    for y in hc:
        if all(hc.get(t) is not None for t in (y - 1, y - 2)):
            hpi3[str(y)] = tidy(((1 + hc[y] / 100) * (1 + hc[y - 1] / 100) * (1 + hc[y - 2] / 100) - 1) * 100)
    fmr, rc, inc = ser("fmr_2br"), ser("rent_census"), ser("income")
    out = {"hpi_3y": hpi3, "jobs_3y": change(ser("jobs"), 3), "income_3y": change(inc, 3), "fmr_3y": change(fmr, 3),
           "rent_census_yoy": change(rc, 1), "rent_census_3y": change(rc, 3)}
    if fmr and rc:  # latest HUD year vs the latest Census survey
        out["fmr_vs_market"] = {str(max(fmr)): tidy((fmr[max(fmr)] / rc[max(rc)] - 1) * 100)}
    out.update(bah_series(a))
    if out["fmr_3y"] and out["income_3y"]:
        fy, iy = max(out["fmr_3y"], key=int), max(out["income_3y"], key=int)
        out["rent_vs_income_3y"] = {fy: tidy(out["fmr_3y"][fy] - out["income_3y"][iy])}
    # Overvaluation %: the FHFA index rebuilt from its yearly changes, divided by income (carried one year forward
    # at its recent growth when the price year is newer), vs. the average of that ratio over earlier years
    idx, v_ = {}, 100.0
    for y in sorted(hc):
        if idx and y - 1 not in idx:
            break
        v_ *= 1 + hc[y] / 100
        idx[y] = v_
    if idx and inc:
        y = max(idx)
        ratios = [idx[t] / inc[t] for t in range(1990, y) if t in idx and inc.get(t)]
        last = max(t for t in inc if t <= y) if any(t <= y for t in inc) else None
        if len(ratios) >= 8 and last is not None:
            g = [x for x in (ser("income_growth").get(t) for t in range(last - 2, last + 1)) if x is not None]
            est = inc[last] * (1 + (sum(g) / len(g) if g else 0) / 100) ** (y - last)
            out["overval"] = {str(y): tidy((idx[y] / est / (sum(ratios) / len(ratios)) - 1) * 100)}
    for k, s in out.items():
        s = {y: x for y, x in s.items() if x is not None}
        if s:
            a[k] = s


def latest_annual(a):
    return {k: s[max(s)] for k, s in a.items() if s}


def county_name(fips, zv, rt, names):
    z = zv["county"].get(fips)
    if z:
        return z["name"]
    if names.get(fips):
        return names[fips]
    return f"County {fips}"


# ---------- main ----------
def main():
    print("Census: metros, population, age, income, housing, permits, land area")
    metro_names, county_to_cbsa = census_metros()
    R = {}
    pop_year, pop_names = census_population(R)
    age_year = census_age(R)
    inc_year = census_income(R)
    permit_year = census_permits(R)
    unit_year = census_housing_units(R)
    area = land_area()
    for pid, a in area.items():
        if len(pid) == 5 and pid in R:
            R[pid]["area_"] = a
    print("NOAA temperatures, election results")
    temp_year = noaa_temperature(R)
    vote_year = election_results(R)
    print("American Community Survey")
    acs, acs_year = acs_years()
    print("Mortgage data (HMDA)")
    hmda, hmda_year_ = hmda_years(county_to_cbsa)
    cash = cash_vs_mortgage(hmda)
    print("Mortgage rate")
    rate_hist, rate, rate_day = mortgage_rate()
    t10 = treasury_10y()
    equity, rmix = home_equity(), rate_mix()
    fed_funds, rstar = policy_rates()
    print("Credit: recession probability, debt payments, lending standards, delinquency")
    credit = credit_conditions(t10.get("monthly") or {})
    print("Inflation (CPI)")
    cpi, cpi_index = cpi_inflation()
    # yardsticks for the home-value-in-… charts: M2 money supply (Federal Reserve H.6), gold (World Bank), Bitcoin (Coinbase via FRED)
    m2_raw = fred_series("M2SL", min_rows=500)
    btc_raw = btc_prices()
    gold_raw = gold_prices()
    LONG = long_view(rate_hist, cpi_index, m2_raw, gold_raw, btc_raw,
                     fred_series("CES0500000003", min_rows=200))
    gdp = nominal_gdp()
    money = {**money_supply_growth(m2_raw), **money_velocity(m2_raw, gdp), **inflation_drivers(m2_raw, gdp, real_gdp(), cpi_index), **gdp_growth(gdp), **net_worth_gdp(gdp), **net_worth_per_person(cpi_index), **median_net_worth()}

    print("Zillow")
    LV = (("county", "County"), ("metro", "Metro"), ("state", "State"))
    zv = {lvl: zillow(f"zhvi/{name}_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv", lvl) for lvl, name in LV}
    zs = {lvl: zillow(f"zhvi/{name}_zhvi_uc_sfr_tier_0.33_0.67_sm_sa_month.csv", lvl) for lvl, name in LV}
    zc = {lvl: zillow(f"zhvi/{name}_zhvi_uc_condo_tier_0.33_0.67_sm_sa_month.csv", lvl) for lvl, name in LV}
    zr = {lvl: zillow(f"zori/{name}_zori_uc_sfrcondomfr_sm_month.csv", lvl) for lvl, name in LV[:2]}
    zrs = {"metro": zillow("zori/Metro_zori_uc_sfr_sm_month.csv", "metro")}
    fc_raw = zillow("zhvf_growth/Metro_zhvf_growth_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv", "metro")
    zx = {key: {lvl: zillow(path.format(name), lvl) for lvl, name in LV} for key, path in ZILLOW_EXTRA.items()}
    print("Realtor.com")
    rt = {lvl: realtor(lvl) for lvl in ("county", "metro", "state")}
    try:
        rt["us"] = realtor("us")
    except Exception as e:
        print(f"  (Realtor.com national file not available: {e})")
        rt["us"] = {}
    print("Redfin (single-family homes for sale)")
    rf = redfin_all(metro_names, pop_names, county_to_cbsa)
    rf_month = max((max(s) for s in rf["us"].values()), default=None) if rf.get("us") else None

    # Zillow names metros like "Los Angeles, CA"; the Census says "Los Angeles-Long Beach-Anaheim, CA".
    # Match on (first city, first state); where the Census renamed a metro, fall back to Zillow's own
    # county-to-metro column (counties vote for the Census metro they belong to).
    def short_key(name):
        city, _, st = name.rpartition(", ")
        return (city.split("-")[0].strip().lower(), st.split("-")[0].strip().upper())
    key_to_cbsa = {short_key(n): c for c, n in metro_names.items()}
    votes = {}
    for fips, rec in zv["county"].items():
        zname = rec["row"].get("Metro")
        if zname and fips in county_to_cbsa:
            v = votes.setdefault(short_key(zname), {})
            v[county_to_cbsa[fips]] = v.get(county_to_cbsa[fips], 0) + 1
    for k, v in votes.items():
        key_to_cbsa.setdefault(k, max(v, key=v.get))

    def zmetro(src):
        out = {}
        for zname, rec in src.items():
            cbsa = key_to_cbsa.get(short_key(zname)) if ", " in zname else None
            if cbsa and cbsa not in out:
                out[cbsa] = rec
        return out
    # The whole country: Zillow's metro files carry a "United States" row (kept before metros are matched to the Census).
    for d in (zv, zs, zc, zr, zrs, *zx.values()):
        if d["metro"].get("United States"):
            d["us"] = {"US": d["metro"]["United States"]}
    us_fc = (fc_raw.get("United States") or {}).get("series") or {}
    for d in (zv, zs, zc, zr, zrs, *zx.values()):
        d["metro"] = zmetro(d["metro"])
    forecast = {}
    for cbsa, rec in zmetro(fc_raw).items():
        s = rec["series"]
        if s:
            forecast[cbsa] = s[max(s)]  # the last column is the 12-month-ahead forecast
    zillow_month = max((max(r["series"]) for r in zv["state"].values() if r["series"]), default=None)
    # Zillow only publishes today's forecast, so each one is saved to build up a history; earlier ones come once
    # from the Internet Archive's saved copies of Zillow's file.
    fc_hist = load_dcache("forecast.json") or {}
    if not fc_hist.get("_archive") and archive_forecasts(fc_hist, zmetro):
        fc_hist["_archive"] = 1
    for cbsa, v in forecast.items():
        fc_hist.setdefault(cbsa, {})[zillow_month] = round(v, 2)
    if us_fc:
        fc_hist.setdefault("US", {})[zillow_month] = round(us_fc[max(us_fc)], 2)
    save_dcache("forecast.json", fc_hist)
    # Rent for houses: Zillow publishes single-family rents for metros only. Counties and ZIP codes get an estimate:
    # their own typical rent x their metro's house-to-all-homes rent ratio for the same month.
    rent_ratio = {}
    for cbsa, rec in zrs["metro"].items():
        allr = (zr["metro"].get(cbsa) or {}).get("series") or {}
        r = {k: v / allr[k] for k, v in (rec.get("series") or {}).items() if v and allr.get(k)}
        if r:
            rent_ratio[cbsa] = r

    # ----- yearly data points for every place -----
    metro_counties = {}
    for c, m in county_to_cbsa.items():
        metro_counties.setdefault(m, []).append(c)
    counties_by_state = {}
    for pid in R:
        if len(pid) == 5:
            counties_by_state.setdefault(pid[:2], []).append(pid)
    A = {"state": {}, "metro": {}, "county": {}}
    for pid, rec in R.items():
        if len(pid) == 5:
            A["county"][pid] = derive(rec)
    for st in STATES:
        summed = add_up(R, counties_by_state.get(st, []))
        own = R.get(st, {})
        for f in ("pop", "births", "deaths", "natural", "dom_mig", "intl_mig", "income", "poverty", "temp"):
            if own.get(f):
                summed[f] = own[f]  # the source's own state figures where it has them
        A["state"][st] = derive(summed)
    for cbsa, cs in metro_counties.items():
        A["metro"][cbsa] = derive(add_up(R, cs))
    for y, res in acs.items():
        for lvl in ("state", "county", "metro"):
            for pid, d in (res.get(lvl) or {}).items():
                rec = A[lvl].setdefault(pid, {})
                for k, v in d.items():
                    if not k.startswith("acs_"):
                        rec.setdefault(k, {})[str(y)] = v
    for y, res in hmda.items():
        for lvl in ("state", "county", "metro"):
            for pid, d in res.get(lvl, {}).items():
                rec = A[lvl].setdefault(pid, {})
                for k, v in d.items():
                    rec.setdefault(k, {})[str(y)] = tidy(v)
    print("Schools")
    sdir, sdir_year = school_directory()
    sscores = school_scores()
    srat = school_ratings(sdir, sscores, county_to_cbsa)
    for lvl in ("county", "metro"):
        for pid, s in srat[lvl].items():
            A[lvl].setdefault(pid, {})["school_score"] = s
    # Each ZIP's schools for the list in the side panel: [name, grades, students, score, charter], best first.
    latest_scores = sscores.get(max(sscores)) if sscores else {}
    zip_schools = {}
    for sid, (name, zp, county, lo, hi, enr, charter) in sdir.items():
        if zp:
            lo_l, hi_l = grade_label(lo), grade_label(hi)
            grades = f"{lo_l}–{hi_l}" if lo_l and hi_l and lo_l != hi_l else lo_l or hi_l or ""
            zip_schools.setdefault(zp, []).append([name, grades, enr, latest_scores.get(sid), charter])
    for lst in zip_schools.values():
        lst.sort(key=lambda s: (-(s[3] or 0), s[0]))
    print(f"  {len(sdir):,} schools ({sdir_year} list), scores for {sorted(sscores)}")

    print("Jobs and pay, flood insurance, noise")
    qcew, flood, noise = qcew_years(), flood_insurance(), noise_levels()
    for y, areas in qcew.items():
        for code, (emp, pay) in areas.items():  # (not "area": that name holds the land areas used for ZIP density)
            lvl, pid = ("metro", code[1:] + "0") if code.startswith("C") else ("state", code[:2]) if code.endswith("000") else ("county", code)
            a = A[lvl].setdefault(pid, {})
            a.setdefault("jobs", {})[str(y)] = emp
            if pay:
                a.setdefault("avg_pay", {})[str(y)] = pay
    for lvl in A:
        for a in A[lvl].values():
            for k, g in (("jobs", "job_growth"), ("avg_pay", "pay_growth")):
                s_ = a.get(k) or {}
                for y, v in s_.items():
                    if s_.get(str(int(y) - 1)):
                        a.setdefault(g, {})[y] = round((v / s_[str(int(y) - 1)] - 1) * 100, 2)
    print("Moves in and out (IRS), air quality (EPA)")
    mig_years, mig_flows, mig_flows_year = irs_migration(county_to_cbsa, pop_names)
    for y, res in mig_years.items():
        for lvl in ("county", "metro", "state"):
            for pid, d in res.get(lvl, {}).items():
                a = A[lvl].setdefault(pid, {})
                for k, v in d.items():
                    if v is not None:
                        a.setdefault(k, {})[y] = v
                p = (a.get("pop") or {}).get(y) or (a.get("pop") or {}).get(str(int(y) - 1))
                if p:
                    a.setdefault("mig_net_pct", {})[y] = round(d["mig_net"] / p * 100, 2)
    aqi = air_quality(pop_names)
    for y, d in aqi.items():
        for fips, (bad, med) in d.items():
            a = A["county"].setdefault(fips, {})
            a.setdefault("aqi_bad_days", {})[y] = bad
            if med is not None:
                a.setdefault("aqi_median", {})[y] = med
    # metros and states: population-weighted averages of their monitored counties
    st_groups = {}
    for f in A["county"]:
        st_groups.setdefault(f[:2], []).append(f)
    for lvl, groups in (("metro", metro_counties), ("state", st_groups)):
        for pid, members in groups.items():
            for y, d in aqi.items():
                for i, k in ((0, "aqi_bad_days"), (1, "aqi_median")):
                    acc = [(d[c][i], (A["county"].get(c, {}).get("pop") or {}).get(y) or latest_annual(A["county"].get(c, {})).get("pop") or 0)
                           for c in members if c in d and d[c][i] is not None]
                    acc = [(v, w) for v, w in acc if w]
                    if acc:
                        A[lvl].setdefault(pid, {}).setdefault(k, {})[y] = round(sum(v * w for v, w in acc) / sum(w for _, w in acc), 1)
    print("Cost of living (BEA), price history (FHFA), Fair Market Rents (HUD)")
    rpp = price_parities()
    for lvl in ("state", "metro"):
        for pid, d in rpp[lvl].items():
            A[lvl].setdefault(pid, {}).update(d)
    for f in list(A["county"]):  # counties use their metro's figures, or their state's figures outside metros
        src = rpp["metro"].get(county_to_cbsa.get(f)) or rpp["nonmetro"].get(f[:2])
        if src:
            A["county"][f].update(src)
    for lvl in A:
        for a in A[lvl].values():
            inc, r = a.get("income"), a.get("rpp_all")
            if inc and r:
                a["income_real"] = {y: round(v / r[y] * 100) for y, v in inc.items() if r.get(y)}
    hpi = fhfa_hpi()
    for lvl in ("state", "metro", "county"):
        for pid, s in (hpi.get(lvl) or {}).items():
            if lvl != "county" or pid[:2] in STATES:
                A[lvl].setdefault(pid, {})["hpi_change"] = hpi_change(s)
    # our own price forecast for next year (Premium): counties here, ZIP codes in the ZIP step
    for lvl in ("county", "zip"):
        price_forecast(lvl, hpi.get(lvl), (hpi.get("us") or {}).get("US"), (t10 or {}).get("monthly"), LONG.get("cpi"))
    for f in FC["county"]:
        if f in A["county"]:
            A["county"][f].update(fc_series("county", f))
    hud = hud_fmr()
    for y, d in (hud.get("years") or {}).items():
        for f, vals in d.items():
            if f[:2] in STATES:
                a = A["county"].setdefault(f, {})
                for i, k in enumerate(FMR_KEYS):
                    a.setdefault(k, {})[y] = vals[i]
        cpop = {f: latest_annual(A["county"].get(f, {})).get("pop") or 0 for f in d}
        for lvl, groups in (("metro", metro_counties), ("state", {s: [f for f in d if f[:2] == s] for s in STATES})):
            for pid, members in groups.items():
                acc = [(d[f], cpop.get(f) or 0) for f in members if f in d and cpop.get(f)]
                tw = sum(w for _, w in acc)
                if tw:
                    a = A[lvl].setdefault(pid, {})
                    for i, k in enumerate(FMR_KEYS):
                        a.setdefault(k, {})[y] = round(sum(v[i] * w for v, w in acc) / tw)
    # HUD's rent history since 1982 as a rent index for every county, and (weighted by population) every metro and
    # state: the local rent growth in "Buy, or rent and invest the difference?" (Premium)
    rent_us = rent_index()
    fh = fmr_history((rent_us or {}).get("years"), hud.get("years"))
    for f, sizes in fh.items():
        A["county"].setdefault(f, {}).update(zip(RENT_IDX_KEYS, sizes))
    hpop = {f: latest_annual(A["county"].get(f, {})).get("pop") or 0 for f in fh}
    for lvl, groups in (("metro", metro_counties), ("state", {s: [f for f in fh if f[:2] == s] for s in STATES})):
        for pid, members in groups.items():
            ms = [f for f in members if f in fh and hpop.get(f)]
            for b, k in enumerate(RENT_IDX_KEYS if ms else ()):
                s = weighted_index([fh[f][b] for f in ms], [hpop[f] for f in ms])
                if len(s) >= 15:
                    A[lvl].setdefault(pid, {})[k] = s
    # Year-over-year changes for the outlook scores: home-purchase mortgage applications (HMDA) and HUD's 2-bedroom rent
    for lvl in ("state", "metro", "county"):
        for a in A[lvl].values():
            for src, key in (("apps", "apps_yoy"), ("fmr_2br", "fmr_yoy")):
                ch = yoy_series(a.get(src))
                if ch:
                    a[key] = ch
    # flood insurance: shares of homes in high-risk zones and insured (counts add up to metros and states), and claims
    flood_year = (flood.get("built") or str(THIS_YEAR))[:4]
    pen = flood.get("pen") or {}
    groups_of = {"county": {f: [f] for f in pen}, "metro": metro_counties, "state": {}}
    for f in pen:
        groups_of["state"].setdefault(f[:2], []).append(f)
    for lvl, groups in groups_of.items():
        for pid, members in groups.items():
            tot = [sum(pen[c][i] for c in members if c in pen) for i in range(4)]
            if tot[2]:
                a = A[lvl].setdefault(pid, {})
                a["flood_ins_pct"] = {flood_year: round(tot[0] / tot[2] * 100, 2)}
                a["flood_zone_pct"] = {flood_year: round(tot[3] / tot[2] * 100, 2)}
    claims_county = flood.get("county") or {}
    by_state_all = {}
    for f in A["county"]:
        by_state_all.setdefault(f[:2], []).append(f)
    for lvl, groups in (("county", {f: [f] for f in A["county"]}), ("metro", metro_counties), ("state", by_state_all)):
        for pid, members in groups.items():
            years = {}
            for c in members:
                for y, (n, paid) in (claims_county.get(c) or {}).items():
                    acc = years.setdefault(y, [0, 0])
                    acc[0] += n
                    acc[1] += paid
            if years:
                homes = latest_annual(A[lvl].get(pid, {})).get("units")
                A[lvl].setdefault(pid, {}).update(flood_metrics(years, homes, THIS_YEAR - 1))
    # noise: counties from the tract figures; metros and states weighted by population
    for fips, d in (noise.get("county") or {}).items():
        a = A["county"].setdefault(fips, {})
        for k, v in d.items():
            if v is not None:
                a[k] = {"2020": v}
    for lvl, groups in (("metro", metro_counties), ("state", by_state_all)):
        for pid, members in groups.items():
            for k in ("noise_db", "noise_loud"):
                acc = [((noise.get("county") or {}).get(c, {}).get(k), latest_annual(A["county"].get(c, {})).get("pop") or 0) for c in members]
                acc = [(v, w) for v, w in acc if v is not None and w]
                if acc:
                    A[lvl].setdefault(pid, {})[k] = {"2020": round(sum(v * w for v, w in acc) / sum(w for _, w in acc), 1)}

    print("Natural hazards and walkability")
    haz, walk = hazards(), walkability()
    haz_year = (re.findall(r"\d{4}", haz.get("ver") or "") or [str(THIS_YEAR)])[0]
    county_pop = {c: latest_annual(a).get("pop") or 0 for c, a in A["county"].items()}
    for fips, rec in haz.get("county", {}).items():
        a = A["county"].setdefault(fips, {})
        for k, v in rec.items():
            if k != "pop":
                a[k] = {haz_year: v}
        county_pop.setdefault(fips, rec.get("pop") or 0)
    for fips, w in walk.get("county", {}).items():
        A["county"].setdefault(fips, {})["walk"] = {"2021": w}
    # Metros and states: population-weighted averages of their counties.
    haz_keys = list(NRI_FIELDS) + ["walk"]
    by_state = {}
    for fips in A["county"]:
        by_state.setdefault(fips[:2], []).append(fips)
    for lvl, groups in (("metro", metro_counties), ("state", by_state)):
        for pid, members in groups.items():
            for k in haz_keys:
                acc = [(next(iter(A["county"][c][k].values())), county_pop.get(c) or 1) for c in members if c in A["county"] and A["county"][c].get(k)]
                if acc:
                    yr = next(iter(A["county"][[c for c in members if c in A["county"] and A["county"][c].get(k)][0]][k]))
                    A[lvl].setdefault(pid, {})[k] = {yr: round(sum(v * w for v, w in acc) / sum(w for _, w in acc), 1)}
    print("Health (CDC PLACES) and life expectancy (CDC)")
    health_zip, health_us = {}, {}
    try:
        cn = {f: f"{n}, {STATES[f[:2]][0]}" for f, n in (pop_names or {}).items() if f[:2] in STATES}
        h = health_data(A, metro_counties, by_state, county_pop, cn)
        health_zip, health_us = h["zip"], h["us"]
    except Exception as e:
        print(f"  (health data skipped: {e})")
        CDC_STATUS["stopped"] = f"{type(e).__name__}: {e}"
    CDC_STATUS["ZIP codes with health data"] = len(health_zip)
    try:
        save_dcache("cdc_places/_status.json", CDC_STATUS)
    except Exception:
        pass
    print("Military housing allowance (DoD)")
    bah = {}
    try:
        bah = bah_rates()
        if bah.get("zip"):
            # counties: their ZIP codes' rates weighted by population; metros and states: their counties' the same way
            # (every year; the weights are today's populations, so a change from one year to the next is the rates')
            zpop = ((acs.get(acs_year) or {}).get("zip") or {}) if acs_year else {}
            acc = {}
            for bz, c in zcta_counties().items():  # (not "zc": that name holds Zillow's county data)
                r = bah["zip"].get(bz)
                if r:
                    w = (zpop.get(bz) or {}).get("pop") or 1
                    for k, ser in r.items():
                        for by, v in ser.items():
                            s = acc.setdefault(c, {}).setdefault(k, {}).setdefault(by, [0.0, 0.0])
                            s[0] += v * w
                            s[1] += w
            for c, ks in acc.items():
                for k, yrs in ks.items():
                    A["county"].setdefault(c, {})[k] = {by: round(s / w) for by, (s, w) in sorted(yrs.items())}
            for lvl, groups in (("metro", metro_counties), ("state", by_state)):
                for pid, members in groups.items():
                    for k in BAH_KEYS:
                        yrs = {}
                        for c in members:
                            for by, v in ((A["county"].get(c) or {}).get(k) or {}).items():
                                s = yrs.setdefault(by, [0.0, 0.0])
                                s[0] += v * (county_pop.get(c) or 1)
                                s[1] += county_pop.get(c) or 1
                        if yrs:
                            A[lvl].setdefault(pid, {})[k] = {by: round(s / w) for by, (s, w) in sorted(yrs.items())}
    except Exception as e:
        print(f"  (military housing allowance skipped: {e})")
    for lvl in A:
        growth_scores(A[lvl])
    A["us"] = {"US": us_yearly(A, R, hpi)}
    A["us"]["US"].update(health_us)  # (CDC health, nationwide)
    # Premium outlook scores: each place's own extra figures (the whole US from its national series)
    for src, key in (("apps", "apps_yoy"), ("fmr_2br", "fmr_yoy")):
        ch = yoy_series(A["us"]["US"].get(src))
        if ch:
            A["us"]["US"][key] = ch
    print("Home insurance (Treasury, BLS) and land share (FHFA)")
    ins_meta = insurance_and_land(A, metro_counties)
    print("Mortgages behind on payments (CFPB)")
    mpt_month = mortgage_delinquency(A)
    print("Household debt and late payments by state (New York Fed)")
    state_household_debt(A, LONG.get("cpi"), LONG.get("cpi_now"))
    print("Net worth vs. GDP by state (Census SIPP, BEA)")
    state_net_worth(A)
    for lvl in ("us", "state", "metro", "county"):
        for a in A[lvl].values():
            outlook_series(a)
    # Local real mortgage rate and rate spread (Premium): each place's average rate on the home-purchase loans made that
    # year (HMDA) minus that year's inflation (BLS CPI, yearly average vs the year before), and minus that year's
    # average 10-year Treasury yield (Federal Reserve). Only finished years are used, with at least 10 months of data
    # (BLS published no CPI for October 2025, during the government shutdown).
    def full_years(monthly):
        g = _group_years(monthly or {})
        return {y: sum(vs) / len(vs) for y, vs in g.items() if len(vs) >= 10 and int(y) < THIS_YEAR}
    cpi_avg, t10_avg = full_years(cpi_index), full_years(t10.get("monthly"))
    infl = {y: (v / cpi_avg[str(int(y) - 1)] - 1) * 100 for y, v in cpi_avg.items() if cpi_avg.get(str(int(y) - 1))}
    for lvl in ("us", "state", "metro", "county"):
        for a in A[lvl].values():
            ar = a.get("avg_rate") or {}
            rr = {y: round(r - infl[y], 2) for y, r in ar.items() if r is not None and y in infl}
            sp = {y: round(r - t10_avg[y], 2) for y, r in ar.items() if r is not None and y in t10_avg}
            if rr:
                a["hmda_real_rate"] = rr
            if sp:
                a["hmda_spread"] = sp

    def yearly_tax(a, z):
        """Property tax on the typical home: that year's tax rate x the home value that December."""
        rates = a.get("prop_tax_rate")
        if not rates or not z:
            return
        for y, r in rates.items():
            hv = z.get(f"{y}-12") or latest({k: v for k, v in z.items() if k <= f"{y}-12"})[1]
            if hv:
                a.setdefault("prop_tax", {})[y] = tidy(hv * r / 100)

    places = {"us": {}, "state": {}, "metro": {}, "county": {}}
    hist = {"us": {}, "state": {}, "metro": {}, "county": {}}
    HSTART = "2000-01"
    srcs = lambda d, lvl, pid: (d.get(lvl) or {}).get(pid, {}).get("series")

    # States: Zillow has no state forecast, so each month's is the average of the state's metros, weighted by population.
    state_fc = {}
    for fips, (abbr, _) in STATES.items():
        ms = [c for c, n in metro_names.items() if n.rsplit(", ", 1)[-1].split("-")[0] == abbr and c in fc_hist]
        wts = {c: latest_annual(A["metro"].get(c, {})).get("pop") or 0 for c in ms}
        series = {}
        for month in {mm for c in ms for mm in fc_hist[c]}:
            pairs = [(fc_hist[c][month], wts[c]) for c in ms if month in fc_hist[c] and wts[c]]
            tw = sum(w for _, w in pairs)
            if tw:
                series[month] = round(sum(v * w for v, w in pairs) / tw, 2)
        if series:
            state_fc[fips] = series

    # States: Zillow publishes no rents by state, so a state's rent is the average of its counties' rents (houses:
    # of its metros'), weighted by renter households (people x the share who rent), over the places Zillow covers.
    # Everything built on rent (rent change, rent vs income, price-to-rent, yield, cap rate, owning vs renting) follows.
    def renters(a):
        la_ = latest_annual(a)
        own = la_.get("homeown")
        return (la_.get("pop") or 0) * ((1 - own / 100) if own is not None else 0.35)

    def state_blend(src, weight_of, state_of):
        sums = {}
        for pid, rec in (src or {}).items():
            st, s, w = state_of(pid), (rec or {}).get("series"), weight_of(pid)
            if st not in STATES or not s or not w:
                continue
            for k, v in s.items():
                if v is not None:
                    acc = sums.setdefault(st, {}).setdefault(k, [0.0, 0.0])
                    acc[0] += v * w
                    acc[1] += w
        return {st: {"series": {k: round(a_[0] / a_[1], 1) for k, a_ in sorted(ms.items()) if a_[1]}} for st, ms in sums.items()}

    metro_state = lambda c: ABBR_TO_FIPS.get(metro_names.get(c, "").rsplit(", ", 1)[-1].split("-")[0])
    if not zr.get("state"):
        zr["state"] = state_blend(zr.get("county"), lambda f: renters(A["county"].get(f, {})), lambda f: f[:2])
    if not zrs.get("state"):
        zrs["state"] = state_blend(zrs.get("metro"), lambda c: renters(A["metro"].get(c, {})), metro_state)
    print(f"  state rents (county-weighted estimate): {len(zr['state'])} states; houses: {len(zrs['state'])}")

    def build(lvl, pid, name, st, extra, fc_key):
        a = A[lvl].get(pid, {})
        z = srcs(zv, lvl, pid)
        hl = hpi_long((hpi.get(lvl) or {}).get(pid), z)
        if hl:
            a = A[lvl].setdefault(pid, a)
            a["hv_long"] = hl
        la = latest_annual(a)
        yearly_tax(a, z)
        fc_series = state_fc.get(pid) if lvl == "state" else fc_hist.get(fc_key)
        rs = srcs(zrs, lvl, pid) or (house_rent(srcs(zr, lvl, pid), rent_ratio.get(fc_key)) if lvl == "county" else None)
        m = metrics_for(z, srcs(zr, lvl, pid), rt[lvl].get(pid), la.get("income"), rate, (fc_series or {}).get(zillow_month),
                        srcs(zs, lvl, pid), srcs(zc, lvl, pid), rs, la.get("units"), la.get("prop_tax_rate"), a.get("income"))
        xs = {key: srcs(zx[key], lvl, pid) for key in ZILLOW_EXTRA}
        m.update(extra_metrics(xs))
        sf = rf[lvl].get(pid)
        if sf:
            m.update(sfr_inv_metrics(sf, rf_month))
        m.update(long_values(a, LONG, m.get("hv")))
        v = {**{k: x for k, x in la.items() if k not in ("prop_tax",)}, **m}
        if not v:
            return
        places[lvl][pid] = {"n": name, "s": st, "v": v, **extra}
        b = {}
        for key, src in (("hv", zv), ("sfr", zs), ("condo", zc), ("rent", zr)):
            s = srcs(src, lvl, pid)
            if s:
                b[key] = trim_series(s, HSTART)
        if rs:
            b["rent_sfr"] = trim_series(rs, HSTART)
        rr = rt[lvl].get(pid)
        if rr:
            for k in ("inv", "dom", "cut", "lp", "newl", "pend", "ppsf", "sqft", "inc"):
                if rr.get(k):
                    b[k] = trim_series(rr[k], HSTART)
        if fc_series:
            b["fc"] = dict(sorted(fc_series.items()))
        if sf:
            b["sfr_inv"] = dict(sorted(sf.items()))
        for key, sx in xs.items():
            if sx:
                b[key] = trim_series(sx, HSTART)
        if a:
            b["a"] = a
        if lvl == "county" and mig_flows.get(pid):
            b["mig"] = mig_flows[pid]  # top places people came from and moved to
        hist[lvl][pid] = b

    build("us", "US", "United States", "US", {}, "US")
    for fips, (abbr, name) in STATES.items():
        build("state", fips, name, abbr, {}, fips)
    for cbsa, name in metro_names.items():
        build("metro", cbsa, name, name.rsplit(", ", 1)[-1].split("-")[0], {"c": sorted(metro_counties.get(cbsa, []))}, cbsa)
    county_ids = set(zv["county"]) | set(rt["county"]) | {k for k in R if len(k) == 5}
    for fips in sorted(county_ids):
        if fips[:2] not in STATES:
            continue
        cbsa = county_to_cbsa.get(fips)
        build("county", fips, county_name(fips, zv, rt, pop_names), STATES[fips[:2]][0], {"m": cbsa} if cbsa else {}, cbsa)

    # Yearly snapshots for the map's time slider: each December's home value and its 1-year change (latest month for
    # this year), for every state, metro and county.
    last_year = int(zillow_month[:4])
    years = list(range(2000, last_year + 1))
    for lvl in ("state", "metro", "county"):
        ts_hv, ts_yoy = {}, {}
        for pid in places[lvl]:
            s = srcs(zv, lvl, pid)
            if not s:
                continue
            hv_row, yoy_row = [], []
            for y in years:
                k = zillow_month if y == last_year else f"{y}-12"
                v, old = s.get(k), s.get(months_back(k, 12))
                hv_row.append(round(v) if v else None)
                yoy_row.append(round((v / old - 1) * 100, 1) if v and old else None)
            if any(hv_row):
                ts_hv[pid], ts_yoy[pid] = hv_row, yoy_row
        write_json(os.path.join(OUT, "time", f"{lvl}.json"), {"years": years, "last": zillow_month, "hv": ts_hv, "hv_yoy": ts_yoy})

    realtor_month = max((max(r["inv"]) for r in rt["state"].values() if r["inv"]), default=None)
    beat = old = None
    try:
        market = market_returns()
        old = old_years(market, m2_raw, gold_raw, cpi_index)
        beat = beat_money(m2_raw, market, btc_raw, rate_hist, ((zv.get("us") or {}).get("US") or {}).get("series"),
                          ((zr.get("us") or {}).get("US") or {}).get("series"), rent_us)
    except Exception as e:  # (one chart must never stop the whole build)
        print(f"  ! what beat the money supply, or the years before 1975: {e}")
    meta = {
        "built": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "months": {"zillow": zillow_month, "realtor": realtor_month, "redfin": rf_month, "income": inc_year, "population": pop_year},
        "years": {"pop": pop_year, "age": age_year, "income": inc_year, "permits": permit_year, "units": unit_year, "temp": temp_year,
                  "votes": vote_year, "acs": acs_year, "hmda": hmda_year_, "schools": max(sscores) if sscores else None,
                  "school_list": sdir_year, "hazards": haz.get("ver"), "walk": 2021, "jobs": max(qcew) if qcew else None,
                  "migration": max(mig_years) if mig_years else None, "air": max(aqi) if aqi else None,
                  "hud": max(hud.get("years") or {"": 0}) or None, "mpt": mpt_month, "bah": bah.get("year")},
        "mortgage": {"rate": rate, "date": rate_day, "history": trim_series(rate_hist, "2000-01")},
        "cpi": cpi,  # (monthly since 1914: the Inflation chart; also the real mortgage rate and real Fed funds charts)
        "long": {k: x for k, x in LONG.items() if not k.startswith(ASSET_KEYS)},
        # M2 money supply, gold and Bitcoin by year + latest, for the charts "Home value in today's money supply /
        # in gold / in Bitcoin" (free data points, so this stays in the public meta.json)
        "assets": {k: x for k, x in LONG.items() if k.startswith(ASSET_KEYS)},
        # nationwide rates for the rate charts: the 30-year mortgage rate (monthly average since April 1971) and the
        # 10-year Treasury yield (monthly average since January 1962), with the latest week / day
        "rates": {"mortgage": rate_hist, "t10": t10.get("monthly") or {}, "t10_now": t10.get("now"), "t10_date": t10.get("date")},
        # homes' value and mortgage debt ($ trillions, quarterly since 1945) and the rate mix of outstanding mortgages
        # (% in each rate band + average rate, quarterly since 2013, for the US and each state)
        "equity": equity, "rate_mix": rmix, "fed_funds": fed_funds, "rstar": rstar,
        # M2 money supply growth over the past year (%, monthly since 1960) and nominal GDP growth (%, quarterly since 1948)
        # for the charts "Money supply growth" and "Fed funds rate minus nominal GDP growth" (Premium)
        "money": money,
        # all the money, debt and dollars in the world, $ trillions (free: see world_charts)
        "world": world_charts(m2_raw),
        # homes, stocks, gold and Bitcoin against the growth of the money supply (free: see beat_money)
        "beat": beat,
        "old": old,  # (the US before 1975, for the long-run charts: see old_years)
        # recession probability, debt payments vs income, banks' mortgage standards, bank mortgage delinquency (Premium; see credit_conditions)
        "credit": credit,
        # the market value of all US stocks (Fed Z.1), yearly + latest quarter: a yardstick in "What did owning earn?" (Premium)
        "stocks": stock_market(),
        # how the country's home purchases were paid for, each year: cash vs. mortgage by loan type (see cash_vs_mortgage)
        "cash": cash,
        # BLS homeowners-insurance price index: 2022 average and latest month (how "ins_est" was brought up to date)
        **ins_meta,
        # BLS rent index by year (public): rent before Zillow's rent data starts, for "What did owning here really earn?"
        "rent_cpi": rent_us,
        "counts": {k: len(v) for k, v in places.items()},
    }
    # A small list of place names for the homepage search (the full place files are megabytes): [[id, name], ...]
    write_json(os.path.join(OUT, "places.json"), {lvl: [[pid, f"{p.get('n', '')}, {p.get('s', '')}" if lvl == "county" else p.get("n", "")]
                                                       for pid, p in places[lvl].items()] for lvl in ("state", "metro", "county") if lvl in places})
    for lvl, ps in places.items():
        write_json(os.path.join(OUT, f"{lvl}.json"), ps)
        if lvl in ("county", "metro"):
            # small bundles of neighboring places (counties by the first 4 digits of the FIPS code, about 5 each;
            # metros by the first 3 digits of the CBSA code): far fewer files, so GitHub Pages can publish the site
            # within its 10-minute limit, while each bundle stays small and quick to load. The map reads them.
            n = 4 if lvl == "county" else 3
            groups = {}
            for pid, bundle in hist[lvl].items():
                groups.setdefault(pid[:n], {})[pid] = bundle
            for key, group in groups.items():
                write_json_gz(os.path.join(OUT, "hist", lvl, f"b{key}.json.gz"), group)
            continue
        for pid, bundle in hist[lvl].items():  # one small file per place, loaded when you click it
            write_json_gz(os.path.join(OUT, "hist", lvl, f"{pid}.json.gz"), bundle)
    print(f"Done: {meta['counts']} - Zillow {zillow_month}, Realtor.com {realtor_month}, mortgage {rate}% ({rate_day})")
    try:
        write_pages(places, hist, meta, metro_names, metro_counties, county_to_cbsa)
    except Exception as e:  # the pages are extra: never let them stop the data update
        import traceback
        traceback.print_exc()
        print(f"  (pages not written: {e})")

    # ZIP codes: the biggest files, so the state/metro/county data is let go of first.
    county_income = {pid: latest_annual(a).get("income") for pid, a in A["county"].items()}
    county_inc_hist = {pid: a["income"] for pid, a in A["county"].items() if a.get("income")}
    # ZIP codes show their county's weather and election results (neither is published by ZIP).
    # (and the county's moves in and out, and its air quality: neither is published by ZIP either)
    shared_keys = ("temp", "vote_r", "vote_d", "mig_in", "mig_out", "mig_net", "mig_net_pct", "mig_in_income", "mig_out_income",
                   "aqi_bad_days", "aqi_median", "rpp_all", "rpp_housing")  # (not HUD rents: only the ZIP codes HUD sets itself have them)
    county_shared = {pid: {k: a[k] for k in shared_keys if a.get(k)} for pid, a in A["county"].items()}
    acs_zip = {y: res.get("zip", {}) for y, res in acs.items() if res.get("zip")}
    zip_hmda = {}  # {ZIP: {data point: {year: value}}}, the ZIP's own home-purchase mortgages
    for y, res in hmda.items():
        for z, d in (res.get("zip") or {}).items():
            rec = zip_hmda.setdefault(z, {})
            for k, v in d.items():
                rec.setdefault(k, {})[str(y)] = tidy(v)
    for z, r in (bah.get("zip") or {}).items():  # (the ZIP's own military housing allowance)
        for k, ser in r.items():
            zip_hmda.setdefault(z, {})[k] = dict(ser)
    for z, r in health_zip.items():  # (the ZIP's own CDC health estimates)
        zip_hmda.setdefault(z, {}).update(r)
    for rec in zip_hmda.values():
        ch = yoy_series(rec.get("apps"))
        if ch:
            rec["apps_yoy"] = ch
    del zv, zs, zc, zr, zrs, rt, hist, A, R
    zip_count, zip_breaks = build_zips(county_to_cbsa, county_income, rate, fc_hist, zillow_month, acs_zip, area, county_shared,
                                       srat["zip"], zip_schools, haz.get("zip", {}), haz_year, walk.get("zip", {}),
                                       flood.get("zip") or {}, noise.get("zip") or {}, rent_ratio, county_inc_hist,
                                       hpi.get("zip") or {}, hud.get("zip") or {}, hud.get("zip_year"), LONG, zip_hmda, hud=hud)
    meta["counts"]["zip"] = zip_count
    meta["zipBreaks"] = zip_breaks
    try:  # the neighborhood layer is extra: never let it stop the data update
        meta["counts"]["tract"] = build_tracts(acs_year, haz.get("tract") or {}, walk.get("tract") or {})
    except Exception as e:
        print(f"  (neighborhoods skipped: {e})")
    write_json(os.path.join(OUT, "meta.json"), meta)
    print(f"ZIP codes: {zip_count}")
    data_check(meta, cpi, sscores)


# ---------- search-friendly pages (one per state, metro and county) ----------
SITE_URL = "https://openhousingatlas.com"
# Each section's first 3 rows are the most important ones and always show; the rest sit under "Show more".
PAGE_SECTIONS = [
    ("Prices and affordability", [("hv", "Typical home value", "usd"), ("hv_yoy", "Change in 1 year", "spct"), ("overvalued", "Overvalued %", "spct"),
                                  ("fair_value", "Fair home value", "usd"), ("hv_5y", "Change in 5 years", "spct"),
                                  ("fc_1y", "Zillow forecast, next 12 months", "spct"), ("hv_income", "Home value to income", "x"),
                                  ("mtg_pmt", "Monthly mortgage payment (20% down)", "usd"), ("salary_needed", "Income needed to afford it", "usd"),
                                  ("prop_tax_rate", "Property tax rate", "pct2")]),
    ("Rent and investing", [("rent", "Typical rent", "usd"), ("rent_sfr", "Typical rent for houses", "usd"), ("price_rent", "Price-to-rent ratio", "x"),
                            ("fmr_0br", "HUD Fair Market Rent, studio", "usd"), ("fmr_1br", "HUD Fair Market Rent, 1 bedroom", "usd"),
                            ("fmr_2br", "HUD Fair Market Rent, 2 bedrooms", "usd"), ("fmr_3br", "HUD Fair Market Rent, 3 bedrooms", "usd"),
                            ("fmr_4br", "HUD Fair Market Rent, 4 bedrooms", "usd"), ("gross_yield", "Gross rental yield", "pct2"), ("cap_rate", "Cap rate (estimate)", "pct2")]),
    ("Market activity", [("inv_yoy", "Listings vs a year ago", "spct"), ("dom", "Days on market", "num"), ("cut", "Listings with a price cut", "pct"),
                         ("inv", "Homes for sale / inventory", "num"), ("pending_ratio", "Pending sales per 100 listings", "num"), ("ppsf", "Asking price per sq ft", "usd")]),
    ("People and jobs", [("income", "Median household income", "usd"), ("pop_growth", "Population change (1 year)", "spct"), ("unemployment", "Unemployment rate", "pct"),
                         ("pop", "Population", "num"), ("income_real", "Income adjusted for cost of living", "usd"),
                         ("mig_net", "Net moves in (IRS)", "snum"), ("rpp_all", "Cost of living (US = 100)", "n1")]),
    ("Schools, risk and environment", [("school_score", "School rating (1 to 10)", "n1"), ("risk", "FEMA hazard risk score (0 to 100)", "n1"),
                                       ("aqi_bad_days", "Unhealthy air days a year", "num"), ("flood_risk", "Flood risk score", "n1"),
                                       ("fire_risk", "Wildfire risk score", "n1"), ("walk", "Walkability (1 to 20)", "n1"),
                                       ("noise_db", "Road, rail and air noise", "db")]),
]


def _market(v):
    """Buyer's, seller's or balanced market, from listings per pending sale, the change in listings, the price trend,
    price cuts and days on market. Returns (label, tone, reason) or None."""
    ms, inv_yoy, dom, yoy, cut = v.get("months_supply"), v.get("inv_yoy"), v.get("dom"), v.get("hv_yoy"), v.get("cut")
    if not ms and not dom:
        return None
    buyer = sum([bool(ms and ms > 4), bool(inv_yoy and inv_yoy > 10), bool(yoy is not None and yoy < 0), bool(cut and cut > 20)])
    seller = sum([bool(ms and ms < 2.5), bool(inv_yoy is not None and inv_yoy < 0), bool(yoy and yoy > 4), bool(dom and dom < 30)])
    if buyer - seller >= 2:
        label, tone = "Buyer's market", "dn"
    elif seller - buyer >= 2:
        label, tone = "Seller's market", "up"
    elif buyer > seller:
        label, tone = "Balanced, leaning buyers", "dn"
    elif seller > buyer:
        label, tone = "Balanced, leaning sellers", "up"
    else:
        label, tone = "Balanced market", ""
    bits = []
    if inv_yoy is not None:
        bits.append(f"{'more' if inv_yoy > 0 else 'fewer'} homes for sale than last year")
    if cut is not None:
        bits.append(f"{cut:.0f}% have cut their price")
    reason = (", ".join(bits)[:1].upper() + ", ".join(bits)[1:]) if bits else ""
    return label, tone, reason
MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def _slug(s):
    import unicodedata
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


def _fmt(v, kind):
    if v is None:
        return "—"
    if kind == "usd":
        return f"${v:,.0f}"
    if kind == "spct":
        return f"{'+' if v > 0 else '−' if v < 0 else ''}{abs(v):.1f}%"
    if kind == "pct":
        return f"{v:.1f}%"
    if kind == "pct2":
        return f"{v:.2f}%"
    if kind == "x":
        return f"{v:.1f}×"
    if kind == "num":
        return f"{v:,.0f}"
    if kind == "snum":
        return f"{'+' if v > 0 else '−' if v < 0 else ''}{abs(v):,.0f}"
    if kind == "n1":
        return f"{v:.1f}"
    if kind == "db":
        return f"{v:.0f} dB"
    return str(v)


def _chart_svg(points, fair):
    """A small line chart (inline SVG): typical home value by year, and fair value as a dashed line."""
    if len(points) < 3:
        return ""
    W, H, L, R, T, B = 640, 210, 58, 12, 12, 26
    ys = [v for _, v in points] + [v for _, v in fair]
    lo, hi = 0, max(ys) * 1.06
    x0, x1 = points[0][0], points[-1][0]
    X = lambda y: L + (W - L - R) * (y - x0) / max(1, x1 - x0)
    Y = lambda v: T + (H - T - B) * (1 - (v - lo) / (hi - lo))
    path = lambda pts: " ".join(f"{X(y):.1f},{Y(v):.1f}" for y, v in pts)
    step = 10 ** max(0, len(str(int(hi))) - 1)
    for m in (1, 2, 2.5, 5, 10):
        if hi / (step * m / 10) <= 6:
            step = step * m / 10
            break
    ticks = [t * step for t in range(0, int(hi // step) + 1)]
    lab = lambda v: f"${v / 1e6:.1f}M" if v >= 1e6 else f"${v / 1e3:.0f}K"
    years = [y for y in range(x0, x1 + 1) if y % (10 if x1 - x0 > 30 else 5) == 0]
    out = [f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Typical home value by year">']
    out += [f'<line x1="{L}" x2="{W - R}" y1="{Y(t):.1f}" y2="{Y(t):.1f}" stroke="#e7e2d8"/><text x="{L - 6}" y="{Y(t) + 4:.1f}" text-anchor="end">{lab(t)}</text>' for t in ticks]
    out += [f'<text x="{X(y):.1f}" y="{H - 6}" text-anchor="middle">{y}</text>' for y in years]
    if len(fair) > 2:
        out.append(f'<polyline fill="none" stroke="#8a94a3" stroke-width="2" stroke-dasharray="5 4" points="{path(fair)}"/>')
    out.append(f'<polyline fill="none" stroke="#1e40af" stroke-width="2.4" points="{path(points)}"/>')
    out.append("</svg>")
    return "".join(out)


def _summary(name, v, rate):
    """Plain-English sentences built from the numbers (a template, not generated text), plus FAQ answers."""
    s, faq = [], []
    hv, yoy = v.get("hv"), v.get("hv_yoy")
    if hv:
        trend = "about the same as" if yoy is None or abs(yoy) < 0.5 else f"{'up' if yoy > 0 else 'down'} {abs(yoy):.1f}% from"
        s.append(f"The typical home in {name} is worth {_fmt(hv, 'usd')}, {trend} a year ago.")
    ov = v.get("overvalued")
    if ov is not None:
        word = ("well above" if ov > 10 else "slightly above" if ov > 0 else "slightly below" if ov > -10 else "well below")
        s.append(f"That is {word} what local incomes have historically supported: fair value is about {_fmt(v.get('fair_value'), 'usd')}, "
                 f"so the area is {abs(ov):.1f}% {'overvalued' if ov > 0 else 'undervalued'}.")
        faq.append((f"Is {name} overvalued?", s[-1].replace("That is", f"Home prices in {name} are")))
    inv_yoy, dom = v.get("inv_yoy"), v.get("dom")
    mk = _market(v)
    if mk:
        kind = {"Buyer's market": "a buyer's market", "Seller's market": "a seller's market", "Balanced, leaning buyers": "a balanced market, leaning toward buyers",
                "Balanced, leaning sellers": "a balanced market, leaning toward sellers"}.get(mk[0], "a balanced market")
        bits = [f"homes take about {dom:.0f} days to sell" if dom else "",
                f"listings are {'up' if inv_yoy > 0 else 'down'} {abs(inv_yoy):.0f}% from a year ago" if inv_yoy is not None else "",
                f"{v['cut']:.0f}% of listings have had a price cut" if v.get("cut") is not None else ""]
        bits = [b for b in bits if b]
        s.append(f"It is {kind}: " + ", ".join(bits) + "." if bits else f"It is {kind}.")
        faq.append((f"Is {name} a buyer's or seller's market?", s[-1].replace("It is", f"{name} is", 1)))
    if yoy is not None:
        fc = v.get("fc_1y")
        ans = f"Home values in {name} are {'down' if yoy < 0 else 'up'} {abs(yoy):.1f}% over the last year."
        if fc is not None:
            ans += f" Zillow's forecast for the next 12 months is {_fmt(fc, 'spct')}."
        faq.append((f"Are home prices going down in {name}?", ans))
        if fc is not None:
            s.append(f"Zillow expects prices to {'rise' if fc > 0 else 'fall'} about {abs(fc):.1f}% over the next year.")
    sal = v.get("salary_needed")
    if sal:
        inc = v.get("income")
        txt = (f"A household needs about {_fmt(sal, 'usd')} a year to afford the typical home here at today's {rate}% mortgage rate "
               f"(20% down, payment at 30% of income)" + (f"; the median household earns {_fmt(inc, 'usd')}." if inc else "."))
        s.append(txt)
        faq.append((f"How much do you need to earn to buy a home in {name}?", txt.replace(" here", f" in {name}")))
    if v.get("rent"):
        s.append(f"Typical rent is {_fmt(v['rent'], 'usd')} a month" + (f", or {_fmt(v['rent_sfr'], 'usd')} for a house." if v.get("rent_sfr") else "."))
    if v.get("mig_net") is not None:
        n = v["mig_net"]
        s.append(f"In the latest IRS figures, {abs(n):,.0f} more people moved {'in than out' if n > 0 else 'out than in'}.")
    return s, faq


PAGE_CSS = """*{box-sizing:border-box}body{margin:0;font:16px/1.6 Inter,'Segoe UI',system-ui,sans-serif;color:#1d1b17;background:#faf7f1}
a{color:#1e40af}header.top{background:#fff;border-bottom:1px solid #e7e2d8}header.top div{max-width:960px;margin:0 auto;padding:12px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px}
.logo{font:600 20px "Roboto Slab",Georgia,serif;color:#172b6b;text-decoration:none}.btn{background:#1e40af;color:#fff;padding:8px 14px;border-radius:999px;text-decoration:none;font-weight:600;font-size:14px;white-space:nowrap}
main{max-width:960px;margin:0 auto;padding:20px}.crumbs{font-size:13px;color:#6b6457}.crumbs a{color:#6b6457}
h1{font:600 32px/1.2 "Roboto Slab",Georgia,serif;margin:6px 0 4px;color:#172b6b}h2{font:600 21px "Roboto Slab",Georgia,serif;margin:28px 0 10px;color:#172b6b}
.sub{color:#6b6457;font-size:14px;margin:0 0 18px}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.kpi{background:#fff;border:1px solid #e7e2d8;border-radius:12px;padding:12px 14px}.kpi span{display:block;font-size:13px;color:#6b6457}.kpi b{font-size:22px}
.kpi small{display:block;font-size:13px;color:#4b463d;line-height:1.4;margin-top:3px}.kpi small em{font-style:normal;font-weight:600}.up{color:#9c2f1c}.dn{color:#1e3a8a}
.kpi b{display:block;line-height:1.25}.kpi .word{font-size:18px}.more{margin-top:6px}.more summary{cursor:pointer;color:#1e40af;font-weight:600;font-size:14px;padding:4px 2px}.more table{margin-top:6px}.lede{background:#fff;border:1px solid #e7e2d8;border-radius:12px;padding:16px 18px;margin-top:16px}
.chart{background:#fff;border:1px solid #e7e2d8;border-radius:12px;padding:12px 14px}.chart svg{width:100%;height:auto;font-size:11px;fill:#6b6457}
.legend{font-size:12.5px;color:#6b6457}table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e7e2d8;border-radius:12px;overflow:hidden}
td{padding:8px 14px;border-bottom:1px solid #efeae0;font-size:15px}td:last-child{text-align:right;font-variant-numeric:tabular-nums;font-weight:600}
.links{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:15px}.faq dt{font-weight:600;margin-top:12px}.faq dd{margin:4px 0 0}
tr.lk td:last-child a{font-weight:600;font-size:14px;text-decoration:none;color:#1e40af;white-space:nowrap}
footer{max-width:960px;margin:30px auto 0;padding:18px 20px 40px;font-size:13px;color:#6b6457;border-top:1px solid #e7e2d8}
@media(max-width:600px){h1{font-size:26px}}
@media(min-width:760px){.kpis{grid-template-columns:repeat(5,minmax(0,1fr))}.secs{columns:2;column-gap:16px}.sec{break-inside:avoid;display:inline-block;width:100%}.sec h2{margin-top:18px}td{padding:6px 12px;font-size:14px}}
.acts{display:flex;gap:8px;align-items:center}.btn.ghost{background:#fff;color:#1e40af;border:1px solid #9db4ef;cursor:pointer;font:600 14px Inter,'Segoe UI',system-ui,sans-serif}
.btn.ghost:hover{background:#e8eefc}.print-only{display:none}
@media(max-width:520px){header.top div{flex-wrap:wrap;gap:8px}.logo{white-space:nowrap}.acts{width:100%;gap:6px}.acts .btn{padding:7px 10px;font-size:13px;flex:1;text-align:center}}a.btn.ghost{display:inline-block;font:600 14px Inter,'Segoe UI',system-ui,sans-serif}
@media print{@page{size:letter;margin:9mm 10mm}body{background:#fff;font-size:9pt;line-height:1.35}
header.top,.btn,.links,footer a,.more summary,.sub{display:none!important}.faq{margin:0;break-inside:avoid}.faq dt{margin-top:6px;font-size:9pt}.faq dd{font-size:9pt}
main{padding:0;max-width:none}.print-only{display:block;font-size:7.5pt;color:#6b6457;margin:0 0 6px}
h1{font-size:18pt;margin:0 0 2px}h2{font-size:11pt;margin:8px 0 4px;break-after:avoid}h2:has(+ .links){display:none}
.kpis{grid-template-columns:repeat(5,1fr);gap:6px}.kpi{padding:6px 8px;border-radius:8px}.kpi span{font-size:7.5pt}.kpi b{font-size:13pt}
.kpi .word{font-size:11pt}.kpi small{font-size:7.5pt;line-height:1.3}.lede{padding:8px 10px;margin-top:8px}.lede p{font-size:9pt}
.chart{padding:6px 8px}.chart svg{height:48mm}.legend{font-size:7.5pt}
.secs{columns:2;column-gap:12px}.sec{break-inside:avoid}.sec h2{margin-top:4px}
td{padding:2.5px 8px;font-size:8.5pt}tr.lk td:last-child a{font-size:8pt}.more{margin-top:0}.more table{margin-top:0;border-top:0}table{border-radius:0}
.kpi,.lede,.chart,table{border-color:#ccc;break-inside:avoid}a{color:#1d1b17;text-decoration:none}
footer{margin:8px 0 0;padding:6px 0 0;font-size:7pt}}"""


def article_pages(root):
    """The Articles page and every article (site/articles/<name>/index.html) with its publish date, for sitemap.xml.
    The pages themselves are written by hand; a new article's folder is picked up here by itself."""
    found, base = [], os.path.join(root, "articles")
    for name in sorted(os.listdir(base)) if os.path.isdir(base) else []:
        page = os.path.join(base, name, "index.html")
        if os.path.isfile(page):
            with open(page, encoding="utf-8") as f:
                m = re.search(r'"datePublished": ?"(\d{4}-\d\d-\d\d)"', f.read())
            if m:
                found.append((f"/articles/{name}/", m.group(1)))
    return [("/articles/", max(d for _, d in found))] + found if found else []


def write_pages(places, hist, meta, metro_names, metro_counties, county_to_cbsa):
    """One static, search-friendly page per state, metro and county (site/state/…, site/metro/…, site/county/…),
    a list of every market (site/markets/), sitemap.xml and robots.txt. Rebuilt on every run from the same data."""
    from html import escape as esc
    import shutil
    root = os.path.dirname(OUT)
    # Premium (switched on in the workflow once the Supabase secret exists): government numbers are Premium, so these
    # pages show their rows as "🔒 Premium" and leave them out of the summary. Same list as premium_split.py.
    locked = set()
    if os.environ.get("PREMIUM_ON") == "1":
        import premium_split
        locked = premium_split.premium_keys()
    for d in ("state", "metro", "county", "markets"):
        shutil.rmtree(os.path.join(root, d), ignore_errors=True)
    zm = meta["months"].get("zillow") or ""
    data_month = f"{MONTH_NAMES[int(zm[5:7]) - 1]} {zm[:4]}" if zm else ""
    built = meta["built"][:10]
    rate = meta["mortgage"]["rate"]
    st_name = {f: n for f, (a, n) in STATES.items()}
    st_abbr = {f: a for f, (a, n) in STATES.items()}
    try:
        zip_county = zcta_counties()
    except Exception:
        zip_county = {}
    zips_of = {}
    for z, c in zip_county.items():
        zips_of.setdefault(c, []).append(z)

    def url(lvl, pid):
        p = places[lvl][pid]
        if lvl == "us":
            return "/united-states/"
        if lvl == "state":
            return f"/state/{_slug(st_name.get(pid, p['n']))}/"
        if lvl == "metro":
            return f"/metro/{_slug(p['n'])}/"
        return f"/county/{st_abbr[pid[:2]].lower()}/{_slug(p['n'])}/"

    def title(lvl, pid):
        p = places[lvl][pid]
        return st_name.get(pid, p["n"]) if lvl == "state" else p["n"] if lvl in ("metro", "us") else f"{p['n']}, {p['s']}"

    used, urls = set(), []
    LVLS = [l for l in ("us", "state", "metro", "county") if places.get(l)]
    for lvl in LVLS:
        for pid, p in places[lvl].items():
            if lvl == "county" and pid[:2] not in STATES:
                continue
            if not p["v"].get("hv") and sum(1 for x in p["v"].values() if x is not None) < 15:
                continue  # too little data for a useful page (search engines penalise near-empty pages)
            u = url(lvl, pid)
            if u in used:  # two places with the same name: keep both by adding the code
                u = u.rstrip("/") + f"-{pid}/"
            used.add(u)
            p["_url"] = u
    us_url = (places.get("us", {}).get("US") or {}).get("_url")
    for lvl in LVLS:
        for pid, p in places[lvl].items():
            if "_url" not in p:
                continue
            full, name = p["v"], title(lvl, pid)
            v = {k: x for k, x in full.items() if k not in locked}  # what this page may print
            b = hist[lvl].get(pid, {})
            a = b.get("a") or {}
            # chart: FHFA history since 1975 (scaled to Zillow), else Zillow yearly averages (home value only: free data)
            if a.get("hv_long"):
                pts = sorted((int(y), val) for y, val in a["hv_long"].items())
            else:
                yrs = {}
                for k, val in (b.get("hv") or {}).items():
                    yrs.setdefault(int(k[:4]), []).append(val)
                pts = sorted((y, sum(vs) / len(vs)) for y, vs in yrs.items())
            chart = _chart_svg(pts, [])
            lines, faq = _summary("the United States" if lvl == "us" else name, v, rate)
            if lvl == "us":  # sentences that start with the name
                lines = [s[0].upper() + s[1:] for s in lines]
                faq = [(q, a[0].upper() + a[1:]) for q, a in faq]
            # breadcrumbs and links
            crumbs = [("Open Housing Atlas", "/"), ("All markets", "/markets/")]
            if us_url and lvl != "us":
                crumbs.append(("United States", us_url))
            if lvl not in ("state", "us"):
                st = pid[:2] if lvl == "county" else next((c[:2] for c in metro_counties.get(pid, [])), None)
                if st and st in places["state"]:
                    crumbs.append((st_name[st], places["state"][st]["_url"]))
            if lvl == "county" and county_to_cbsa.get(pid) in places["metro"] and "_url" in places["metro"][county_to_cbsa[pid]]:
                m = county_to_cbsa[pid]
                crumbs.append((places["metro"][m]["n"], places["metro"][m]["_url"]))
            link_groups = []
            if lvl == "us":
                ss = sorted((s for s in places["state"] if "_url" in places["state"][s]), key=lambda s: st_name.get(s, ""))
                ms = sorted((m for m in places["metro"] if "_url" in places["metro"][m]), key=lambda m: -(places["metro"][m]["v"].get("pop") or 0))[:50]
                link_groups += [("States", [(st_name[s], places["state"][s]["_url"]) for s in ss]),
                                ("Largest metro areas", [(places["metro"][m]["n"], places["metro"][m]["_url"]) for m in ms])]
            elif lvl == "state":
                ms = sorted((m for m in places["metro"] if "_url" in places["metro"][m] and any(c[:2] == pid for c in metro_counties.get(m, []))),
                            key=lambda m: -(places["metro"][m]["v"].get("pop") or 0))
                cs = sorted((c for c in places["county"] if c[:2] == pid and "_url" in places["county"][c]), key=lambda c: places["county"][c]["n"])
                link_groups += [("Metro areas", [(places["metro"][m]["n"], places["metro"][m]["_url"]) for m in ms]),
                                ("Counties", [(places["county"][c]["n"], places["county"][c]["_url"]) for c in cs])]
            elif lvl == "metro":
                cs = sorted((c for c in metro_counties.get(pid, []) if c in places["county"] and "_url" in places["county"][c]),
                            key=lambda c: -(places["county"][c]["v"].get("pop") or 0))
                link_groups.append(("Counties in this metro", [(title("county", c), places["county"][c]["_url"]) for c in cs]))
            else:
                m = county_to_cbsa.get(pid)
                near = [c for c in metro_counties.get(m, []) if c != pid and c in places["county"] and "_url" in places["county"][c]]
                if len(near) < 6 and v.get("hv"):
                    same = [c for c in places["county"] if c[:2] == pid[:2] and c != pid and c not in near and "_url" in places["county"][c]
                            and places["county"][c]["v"].get("hv")]
                    same.sort(key=lambda c: abs(places["county"][c]["v"]["hv"] - v["hv"]))
                    near += same[: 8 - len(near)]
                link_groups.append(("Nearby and similar counties", [(title("county", c), places["county"][c]["_url"]) for c in near[:10]]))
                zl = sorted(zips_of.get(pid, []))
                if zl:
                    link_groups.append((f"ZIP code reports in {p['n']}", [(z, f"/zip/?{z}") for z in zl]))
            # five headline tiles, each with a plain-English line, for readers new to housing data
            tile = lambda label, big, note="", tone="": f'<div class="kpi"><span>{label}</span><b class="{tone}">{big}</b><small>{note}</small></div>'
            tiles = []
            yo = v.get("hv_yoy")
            if v.get("hv"):
                trend = "" if yo is None else ("prices are rising fast" if yo > 3 else "prices are rising" if yo > 0.5 else
                                               "prices are flat" if yo >= -0.5 else "prices are falling" if yo >= -3 else "prices are falling fast")
                tiles.append(tile("Typical home value", _fmt(v["hv"], "usd"),
                                  f'<em class="{"up" if (yo or 0) > 0 else "dn"}">{_fmt(yo, "spct")} YoY</em> · {trend}' if yo is not None else ""))
            mk = _market(v)
            if mk:
                tiles.append(tile("Market right now", f'<span class="word">{mk[0]}</span>', mk[2], mk[1]))
            sal, inc = v.get("salary_needed"), v.get("income")
            if sal:
                note = ""
                if inc:
                    x = sal / inc
                    verdict = "affordable for a typical household" if x <= 1 else "a stretch for a typical household" if x <= 1.5 else "hard to afford"
                    note = f"About {x:.1f}× the local median income ({_fmt(inc, 'usd')}): {verdict}"
                tiles.append(tile("Income needed to buy, per year", _fmt(sal, "usd"), note, "up" if inc and sal > 1.5 * inc else ""))
            if v.get("dom") is not None:
                dy = v.get("dom_yoy")
                note = "" if dy is None else ("About the same pace as a year ago" if abs(dy) < 5 else
                                              "Slower than a year ago: buyers have time to negotiate" if dy > 0 else
                                              "Faster than a year ago: sellers have the edge")
                tiles.append(tile("Days on market", f"{v['dom']:.0f} days", note))
            fc = v.get("fc_1y")
            if fc is not None:
                note = ("Zillow expects prices to rise strongly" if fc > 4 else "Zillow expects prices to rise slightly" if fc > 0.5 else
                        "Zillow expects prices to stay about flat" if fc >= -0.5 else "Zillow expects prices to dip slightly" if fc >= -4 else
                        "Zillow expects prices to fall")
                tiles.append(tile("Next 12 months", _fmt(fc, "spct"), note, "up" if fc > 0.5 else "dn" if fc < -0.5 else ""))
            kpis = "".join(tiles)
            tables = ""
            for title_s, rows in PAGE_SECTIONS:
                trs = [f"<tr><td>{lab}</td><td>{_fmt(v[k], kind)}</td></tr>" if k not in locked else
                       f'<tr class="lk" data-k="{k}" data-f="{kind}"><td>{lab}</td><td><a href="/premium/" title="Part of Open Housing Atlas Premium">🔒 Premium</a></td></tr>'
                       for k, lab, kind in rows if full.get(k) is not None]
                if trs:
                    tables += f"<section class=\"sec\"><h2>{title_s}</h2><table>{''.join(trs)}</table></section>"
            links = "".join(f"<h2>{esc(t)}</h2><div class=\"links\">" + "".join(f'<a href="{h}">{esc(n)}</a>' for n, h in items) + "</div>"
                            for t, items in link_groups if items)
            faq_html = "".join(f"<dt>{esc(q)}</dt><dd>{esc(ans)}</dd>" for q, ans in faq)
            ld = [{"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
                {"@type": "ListItem", "position": i + 1, "name": n, "item": SITE_URL + h} for i, (n, h) in enumerate(crumbs + [(name, p["_url"])])]}]
            if faq:
                ld.append({"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
                    {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": ans}} for q, ans in faq]})
            desc = (f"{name} housing market: typical home value {_fmt(v.get('hv'), 'usd')}"
                    + (f" ({_fmt(yo, 'spct')} in a year)" if yo is not None else "")
                    + (f", fair value {_fmt(v.get('fair_value'), 'usd')}" if v.get("fair_value") else "")
                    + (f", rent {_fmt(v.get('rent'), 'usd')}" if v.get("rent") else "")
                    + ". Forecast, schools, risk and more. Free, updated twice a month.")
            hash_link = f"/us/#{lvl}/{pid}"
            page = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(name)} Housing Market: Home Prices, Rent and Forecast ({zm[:4]}) | Open Housing Atlas</title>
<meta name="description" content="{esc(desc)}"><link rel="canonical" href="{SITE_URL}{p['_url']}">
<meta property="og:title" content="{esc(name)} housing market"><meta property="og:description" content="{esc(desc)}">
<meta property="og:url" content="{SITE_URL}{p['_url']}"><meta property="og:image" content="{SITE_URL}/og.png?v=3"><meta name="twitter:card" content="summary_large_image">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Roboto+Slab:wght@600;700&display=swap" rel="stylesheet">
<style>{PAGE_CSS}</style><script type="application/ld+json">{json.dumps(ld, separators=(",", ":"))}</script>
<script data-goatcounter="https://openhousingatlas.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script></head><body>
<header class="top"><div><a class="logo" href="/">Open Housing Atlas</a><span class="acts"><a class="btn ghost back" href="{hash_link}" title="Back to the previous page" onclick="if(document.referrer.indexOf(location.origin)===0&&history.length>1){{history.back();return false}}">← Back</a><button type="button" class="btn ghost" id="dlPdf" title="Save this report as a PDF (choose “Save as PDF” in the print window)">⤓ Download PDF</button><a class="btn" href="{hash_link}">Open on the map</a></span></div></header>
<main><nav class="crumbs">{" › ".join(f'<a href="{h}">{esc(n)}</a>' for n, h in crumbs)}</nav>
<h1>{esc(name)} housing market</h1><p class="sub">Data through {data_month} · updated {built} · free, from Zillow, Realtor.com{" and other public sources" if locked else ", the Census Bureau and other public sources"}</p>
<p class="print-only">Open Housing Atlas · {SITE_URL}{p['_url']} · data through {data_month}, printed from the report updated {built}</p>
<div class="kpis">{kpis}</div>
{f'<div class="lede"><p style="margin:0">{esc(" ".join(lines))}</p></div>' if lines else ""}
{f'<h2>Home value over time</h2><div class="chart">{chart}<div class="legend">Typical home value{" since " + str(pts[0][0]) if pts else ""}. Sources: {"FHFA (scaled to Zillow), Zillow" if a.get("hv_long") else "Zillow"}.</div></div>' if chart else ""}
<div class="secs" data-prem-lvl="{lvl}" data-prem-id="{pid}">{tables}</div>
{f'<h2 class="faq-h">Questions people ask</h2><dl class="faq">{faq_html}</dl>' if faq_html else ""}
{links}
<p style="margin-top:26px"><a class="btn" href="{hash_link}">See every chart for {esc(name)} on the map</a></p></main>
<footer>Open Housing Atlas is free, with no ads. Data: Zillow Research, Realtor.com, U.S. Census Bureau, BLS, IRS, FEMA, EPA, FHFA, BEA, HUD, U.S. Department of Education, Freddie Mac.
Estimates are rough guides, not appraisals or financial advice. <a href="https://ko-fi.com/chrisbogh">Support this site on Ko-fi.</a></footer>
<script>
// "Download PDF": the browser's own print window, where "Save as PDF" is one of the printers. Every "Show more" opens first.
const openAll = () => document.querySelectorAll('details').forEach(d => d.open = true);
addEventListener('beforeprint', openAll);
document.getElementById('dlPdf').addEventListener('click', () => {{
  openAll();
  if (window.goatcounter && goatcounter.count) goatcounter.count({{ path: 'report-pdf', title: 'Report downloaded', event: true }});
  setTimeout(() => window.print(), 50);
}});
</script>{'<script src="/premium/unlock.js" defer></script>' if locked else ''}</body></html>"""
            path = os.path.join(root, *p["_url"].strip("/").split("/"), "index.html")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(page)
            urls.append(p["_url"])
    # every market, by state
    rows = [f'<p style="font-size:17px"><a href="{us_url}"><b>United States: the national housing market →</b></a></p>'] if us_url else []
    for st in sorted(places["state"], key=lambda s: st_name.get(s, "")):
        if "_url" not in places["state"][st]:
            continue
        cs = sorted((c for c in places["county"] if c[:2] == st and "_url" in places["county"][c]), key=lambda c: places["county"][c]["n"])
        rows.append(f'<h2><a href="{places["state"][st]["_url"]}">{esc(st_name[st])}</a></h2><div class="links">'
                    + "".join(f'<a href="{places["county"][c]["_url"]}">{esc(places["county"][c]["n"])}</a>' for c in cs) + "</div>")
    ms = sorted((m for m in places["metro"] if "_url" in places["metro"][m]), key=lambda m: places["metro"][m]["n"])
    rows.append('<h2>Metro areas</h2><div class="links">' + "".join(f'<a href="{places["metro"][m]["_url"]}">{esc(places["metro"][m]["n"])}</a>' for m in ms) + "</div>")
    hub = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Housing markets by state, metro and county ({zm[:4]}) | Open Housing Atlas</title><meta name="description" content="Home values, rent, forecasts and more for every US state, metro area and county. Free, updated twice a month.">
<link rel="canonical" href="{SITE_URL}/markets/"><link href="https://fonts.googleapis.com/css2?family=Roboto+Slab:wght@600;700&display=swap" rel="stylesheet"><style>{PAGE_CSS}</style>
<script data-goatcounter="https://openhousingatlas.goatcounter.com/count" async src="//gc.zgo.at/count.js"></script></head><body>
<header class="top"><div><a class="logo" href="/">Open Housing Atlas</a><a class="btn" href="/us/">Open the map</a></div></header>
<main><h1>US housing markets</h1><p class="sub">Every state, metro area and county · data through {data_month}</p>{"".join(rows)}</main></body></html>"""
    os.makedirs(os.path.join(root, "markets"), exist_ok=True)
    with open(os.path.join(root, "markets", "index.html"), "w", encoding="utf-8") as f:
        f.write(hub)
    with open(os.path.join(root, "sitemap.xml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')
        for u in ["/", "/us/", "/markets/", "/armenia/", "/premium/", "/zip/", "/accessibility/", "/privacy/", "/terms/"] + urls:
            f.write(f"<url><loc>{SITE_URL}{u}</loc><lastmod>{built}</lastmod></url>\n")
        for u, day in article_pages(root):
            f.write(f"<url><loc>{SITE_URL}{u}</loc><lastmod>{day}</lastmod></url>\n")
        f.write("</urlset>\n")
    with open(os.path.join(root, "robots.txt"), "w", encoding="utf-8") as f:
        f.write(f"User-agent: *\nAllow: /\nSitemap: {SITE_URL}/sitemap.xml\n")
    # which place has which page, for the map's "Full report" button
    write_json(os.path.join(OUT, "pages.json"), {lvl: {pid: p["_url"] for pid, p in places[lvl].items() if "_url" in p} for lvl in places})
    # one report page for every ZIP code (/zip/?78704): the browser builds it from the ZIP files the map uses, with the
    # same look, sections and print layout as the pages above (template: zip_page.html)
    tpl = os.path.join(os.path.dirname(os.path.abspath(__file__)), "zip_page.html")
    if os.path.exists(tpl):
        zp = (open(tpl, encoding="utf-8").read().replace("%CSS%", PAGE_CSS)
              .replace("%SECTIONS%", json.dumps([[s, [list(r) for r in rows]] for s, rows in PAGE_SECTIONS], ensure_ascii=False)))
        os.makedirs(os.path.join(root, "zip"), exist_ok=True)
        with open(os.path.join(root, "zip", "index.html"), "w", encoding="utf-8") as f:
            f.write(zp)
    for lvl in places:
        for p in places[lvl].values():
            p.pop("_url", None)
    print(f"  pages: {len(urls)} (states, metros, counties) + markets list + sitemap")


def data_check(meta, cpi, sscores):
    """Looks for data that is late (a download that keeps failing, or a release that changed its address) and for new
    releases this site can only add by hand. New findings go to notices.txt; the workflow turns that into a GitHub
    issue, which GitHub emails to the repository owner. Each finding is reported once, until it is resolved."""
    today = date.today()
    mo, yr = today.month, today.year
    found = {}

    def months_old(ym):
        return (yr - int(ym[:4])) * 12 + mo - int(ym[5:7]) if ym else 99

    m, y = meta.get("months", {}), meta.get("years", {})
    for name, ym, limit in (("Zillow", m.get("zillow"), 2), ("Realtor.com", m.get("realtor"), 2),
                            ("CPI inflation (BLS)", max(cpi) if cpi else None, 3)):
        if months_old(ym) > limit:
            found[f"late:{name}"] = f"**{name}** is late: the newest month on the site is {ym or 'missing'}. The download may be failing; check the latest run's log."
    rate_day = (meta.get("mortgage") or {}).get("date")
    if rate_day and (today - date.fromisoformat(rate_day)).days > 21:
        found["late:rate"] = f"**Mortgage rate (Freddie Mac)** is late: the newest rate is from {rate_day}."
    # yearly sources: (label, newest year on the site, year expected by now)
    expect = [
        ("Household income (Census SAIPE)", y.get("income"), yr - 2 if mo >= 2 else yr - 3),
        ("American Community Survey (Census)", y.get("acs"), yr - 2 if mo >= 2 else yr - 3),
        ("Population (Census)", y.get("pop"), yr - 1 if mo >= 5 else yr - 2),
        ("Building permits (Census)", y.get("permits"), yr - 1 if mo >= 7 else yr - 2),
        ("Jobs and pay (BLS QCEW)", y.get("jobs"), yr - 1 if mo >= 11 else yr - 2),
        ("Moves in and out (IRS)", y.get("migration"), yr - 3 if mo >= 9 else yr - 4),
        ("Air quality (EPA)", y.get("air"), yr - 1 if mo >= 8 else yr - 2),
    ]
    for label, have, want in expect:
        if have is None or int(have) < want:
            found[f"late:{label}:{want}"] = f"**{label}** is late: the site has {have or 'nothing'}, and {want} figures are normally out by now. The release may be delayed, or its download address changed."
    # sources added by hand
    votes = y.get("votes")
    if votes and (today >= date(int(votes) + 4, 12, 1)):
        found[f"new:votes:{int(votes) + 4}"] = f"**New presidential election results ({int(votes) + 4})** should be available. Ask Claude to add them (the site only has up to {votes})."
    last_school = max(SCHOOL_FILES)
    for sy in range(last_school + 1, yr + 1):
        try:
            urllib.request.urlopen(urllib.request.Request(f"{EDFACTS}EDFacts_{sy}_School_math.csv", headers=PLAIN, method="HEAD"), timeout=30)
            found[f"new:schools:{sy}"] = f"**Newer school test scores ({sy - 1}–{str(sy)[2:]})** are available. Ask Claude to add them (the site uses {last_school - 1}–{str(last_school)[2:]})."
            break
        except Exception:
            pass
    # report each finding once; forget the ones that were resolved, so they are reported again if they come back
    seen = set(load_dcache("notices.json") or [])
    new = [msg for key, msg in found.items() if key not in seen]
    save_dcache("notices.json", sorted(found))
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "notices.txt")
    if new:
        with open(path, "w", encoding="utf-8") as f:
            f.write("The twice-monthly update found something that needs your attention:\n\n")
            f.write("\n".join(f"- {msg}" for msg in new))
            f.write("\n\nEverything else on the site updates by itself. This was posted automatically by the update workflow.\n")
        print(f"  data check: {len(new)} new notice(s)")
    elif os.path.exists(path):
        os.remove(path)


# ---------- ZIP codes ----------
# ~30,000 ZIPs: values are kept in compact arrays (one slot per month) instead of dictionaries, the 840 MB
# Realtor.com file is read line by line, and the map shapes are simplified and split into one file per state.
from array import array

MONTH0 = 2000 * 12  # month index 0 = Jan 2000


def mi(ym):
    return int(ym[:4]) * 12 + int(ym[5:7]) - 1 - MONTH0


def im(i):
    i += MONTH0
    return f"{i // 12:04d}-{i % 12 + 1:02d}"


def fetch_file(url, name):
    """Stream a large download to .cache/ and return its path."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name)
    if os.path.exists(path) and time.time() - os.path.getmtime(path) < 20 * 3600:
        return path
    import shutil
    for attempt in range(3):
        try:
            print(f"  downloading {url}", flush=True)
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r, open(path + ".part", "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            os.replace(path + ".part", path)
            return path
        except Exception as e:
            last = e
            time.sleep(10 * (attempt + 1))
    raise last


def compact(d, start):
    """{YYYY-MM: v} -> [first month, [v, v, null, ...]]: a third of the size of month-labelled values."""
    keys = sorted(k for k in d if k >= start)
    if not keys:
        return None
    lo, hi = mi(keys[0]), mi(keys[-1])
    vals = [None] * (hi - lo + 1)
    for k in keys:
        v = d[k]
        v = round(v) if abs(v) >= 1000 else round(v, 3)
        vals[mi(k) - lo] = int(v) if v == int(v) else v  # 35 rather than 35.0
    return [keys[0], vals]


def to_dict(d, start="0000"):
    if not d:
        return {}
    lo, a = d
    return {im(lo + i): float(v) for i, v in enumerate(a) if v == v and im(lo + i) >= start}


def zillow_zip(path):
    data = try_fetch(f"{ZILLOW}/{path}", f"zillow_{path.replace('/', '_')}")
    if not data:
        return {}, {}
    r = rows(data)
    head = next(r)
    col = {h: i for i, h in enumerate(head)}
    months = [(i, mi(h[:7])) for i, h in enumerate(head) if len(h) == 10 and h[4] == "-"]
    out, info = {}, {}
    for row in r:
        if not row:
            continue
        z = row[col["RegionName"]].zfill(5)
        vals = [(m, num(row[i])) for i, m in months]
        vals = [(m, v) for m, v in vals if v is not None]
        if not vals:
            continue
        lo, hi = vals[0][0], vals[-1][0]
        a = array("f", [float("nan")] * (hi - lo + 1))
        for m, v in vals:
            a[m - lo] = v
        out[z] = (lo, a)
        info[z] = (row[col.get("City", 0)] if "City" in col else "", row[col["State"]] if "State" in col else "")
    del data
    return out, info


def realtor_zip():
    path = fetch_file(f"{REALTOR}/RDC_Inventory_Core_Metrics_Zip_History.csv", "realtor_zip.csv")
    tmp = {}  # zip -> metric -> {month index: v}
    names = {}
    with open(path, encoding="utf-8", errors="replace", newline="") as f:
        r = csv.reader(f)
        head = next(r)
        col = {h: i for i, h in enumerate(head)}
        cols = {k: col[v] for k, v in REALTOR_FIELDS.items()}
        zc, nc = col["postal_code"], col.get("zip_name")
        for row in r:
            if len(row) < len(head) - 1 or not row[0].isdigit():
                continue
            m = mi(f"{row[0][:4]}-{row[0][4:6]}")
            z = row[zc].zfill(5)
            rec = tmp.get(z)
            if rec is None:
                rec = tmp[z] = {k: {} for k in REALTOR_FIELDS}
                if nc is not None:
                    names[z] = row[nc]
            for k, i in cols.items():
                v = num(row[i])
                if v is not None:
                    rec[k][m] = v
    out = {}
    for z, rec in tmp.items():
        packed = {}
        for k, d in rec.items():
            if d:
                lo, hi = min(d), max(d)
                a = array("f", [float("nan")] * (hi - lo + 1))
                for i, v in d.items():
                    a[i - lo] = v
                packed[k] = (lo, a)
        out[z] = packed
    return out, names


def zcta_counties():
    """ZIP (ZCTA) -> the county that holds most of its land (Census 2020 relationship file)."""
    data = fetch("https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt", "zcta_county.txt")
    lines = data.decode("utf-8-sig", "replace").splitlines()
    head = lines[0].split("|")
    zi, ci, ai = head.index("GEOID_ZCTA5_20"), head.index("GEOID_COUNTY_20"), head.index("AREALAND_PART")
    best = {}
    for line in lines[1:]:
        t = line.split("|")
        if len(t) <= ai or not t[zi]:
            continue
        a = num(t[ai]) or 0
        if t[zi] not in best or a > best[t[zi]][1]:
            best[t[zi]] = (t[ci], a)
    return {z: c for z, (c, a) in best.items()}


# ----- ZIP shapes: read the Census shapefile with plain Python, simplify, and pack per state -----
def read_shapefile(zip_path):
    import struct
    with zipfile.ZipFile(zip_path) as zf:
        shp_name = next(n for n in zf.namelist() if n.endswith(".shp"))
        dbf = zf.read(shp_name[:-4] + ".dbf")
        shp = zf.read(shp_name)
    # attribute table: find the ZIP column
    nrec, hlen, rlen = struct.unpack("<IHH", dbf[4:12])
    fields, pos, off = [], 32, 1
    while dbf[pos] != 0x0D:
        name = dbf[pos:pos + 11].split(b"\x00")[0].decode()
        flen = dbf[pos + 16]
        fields.append((name, off, flen))
        off += flen
        pos += 32
    # the ZIP column, else the plain GEOID (newer files also have GEOIDFQ, "1400000US..." - not that one)
    zf_ = next((f for f in fields if f[0].startswith("ZCTA5CE")), None) or next((f for f in fields if f[0] == "GEOID"), None) \
        or next(f for f in fields if f[0].startswith("GEOID"))
    zips = [dbf[hlen + i * rlen + zf_[1]: hlen + i * rlen + zf_[1] + zf_[2]].decode().strip() for i in range(nrec)]
    # geometry
    out, p, n = {}, 100, 0
    while p < len(shp) and n < nrec:
        clen = struct.unpack(">i", shp[p + 4:p + 8])[0] * 2
        c = p + 8
        stype = struct.unpack("<i", shp[c:c + 4])[0]
        if stype == 5:
            nparts, npts = struct.unpack("<ii", shp[c + 36:c + 44])
            parts = struct.unpack(f"<{nparts}i", shp[c + 44:c + 44 + 4 * nparts])
            pts = struct.unpack(f"<{2 * npts}d", shp[c + 44 + 4 * nparts:c + 44 + 4 * nparts + 16 * npts])
            bounds = list(parts) + [npts]
            rings = [[(pts[2 * j], pts[2 * j + 1]) for j in range(bounds[k], bounds[k + 1])] for k in range(nparts)]
            out[zips[n]] = rings
        p = c + clen
        n += 1
    return out


def simplify(ring, tol):
    """Douglas-Peucker line simplification (iterative)."""
    if len(ring) < 5:
        return ring
    keep = [False] * len(ring)
    keep[0] = keep[-1] = True
    stack = [(0, len(ring) - 1)]
    t2 = tol * tol
    while stack:
        a, b = stack.pop()
        ax, ay = ring[a]
        bx, by = ring[b]
        dx, dy = bx - ax, by - ay
        dd = dx * dx + dy * dy
        best, bi = -1, -1
        for i in range(a + 1, b):
            px, py = ring[i]
            if dd:
                t = ((px - ax) * dx + (py - ay) * dy) / dd
                t = 0 if t < 0 else 1 if t > 1 else t
                qx, qy = ax + t * dx - px, ay + t * dy - py
            else:
                qx, qy = ax - px, ay - py
            d = qx * qx + qy * qy
            if d > best:
                best, bi = d, i
        if best > t2:
            keep[bi] = True
            stack.append((a, bi))
            stack.append((bi, b))
    return [pt for pt, k in zip(ring, keep) if k]


def ring_area(r):
    return sum((r[i + 1][0] - r[i][0]) * (r[i + 1][1] + r[i][1]) for i in range(len(r) - 1)) / 2  # >0: clockwise


def pack_shape(rings, tol=0.0004, q=10000):
    """Rings -> polygons (shapefile outer rings are clockwise, holes counter-clockwise), simplified and
    stored as delta-encoded integers (1/10,000 of a degree, about 10 m)."""
    polys = []
    for r in rings:
        a = ring_area(r)
        if abs(a) < tol * tol * 2 and len(rings) > 1:
            continue  # specks
        s = simplify(r, tol)
        if len(s) < 4:
            continue
        flat, px, py = [], 0, 0
        for x, y in s:
            ix, iy = round(x * q), round(y * q)
            flat += [ix - px, iy - py]
            px, py = ix, iy
        if a > 0 or not polys:
            polys.append([flat])
        else:
            polys[-1].append(flat)
    return polys


def scale_breaks(vals, diverging):
    """Same colour breaks the map uses (see buildScale in index.html), computed over every ZIP nationwide."""
    vals = sorted(v for v in vals if v is not None and math.isfinite(v))
    if not vals:
        return None

    def q(s, p):
        i = (len(s) - 1) * p
        lo, hi = math.floor(i), math.ceil(i)
        return s[lo] + (s[hi] - s[lo]) * (i - lo)

    def nice(v):
        if not v:
            return 0
        p = 10 ** (math.floor(math.log10(abs(v))) - 1)
        return round(v / p) * p
    if diverging:
        a = sorted(abs(v) for v in vals)
        t = [nice(q(a, p)) for p in (0.2, 0.5, 0.8)]
        if not t[0]:
            t[0] = t[1] / 2 or a[-1] / 10 or 0.1
        for i in (1, 2):
            if t[i] <= t[i - 1]:
                t[i] = t[i - 1] * 1.5 or 1
        b = [-t[2], -t[1], -t[0], t[0], t[1], t[2]]
    else:
        raw = [q(vals, i / 7) for i in range(1, 7)]
        b = [nice(v) for v in raw]
        if len(set(b)) < 6 and raw[5] - raw[0] >= 6 and raw[0] > 1000:  # big numbers close together (years): whole numbers
            b = [round(v) for v in raw]
        for i in range(1, 6):
            if b[i] <= b[i - 1]:
                b[i] = b[i - 1] + abs(b[i - 1] or 1) * 0.01
    return [round(x, 6) for x in b]


# Data points coloured blue-to-red around zero (same list as the "d: 1" entries in index.html).
DIVERGING = {"hpi_change", "mig_net", "mig_net_pct", "hv_yoy", "hv_mom", "hv_5y", "fc_1y", "overvalued", "from_2022_peak", "crash_2007", "buy_vs_rent", "inv_yoy",
             "inv_vs_2019", "newl_yoy", "dom_yoy", "lp_yoy", "rent_yoy", "sfr_yoy", "condo_yoy", "inv_mom", "sales_yoy",
             "sales_vs_2019", "rent_overvalued"}


# More Zillow market data: actual sale prices, how close homes sell to asking, how fast, market heat, and the values of
# starter (bottom third) and high-end (top third) homes.
ZILLOW_EXTRA = {
    "sp": "median_sale_price/{}_median_sale_price_uc_sfrcondo_sm_month.csv",
    "stl": "mean_sale_to_list/{}_mean_sale_to_list_uc_sfrcondo_sm_month.csv",
    "pal": "pct_sold_above_list/{}_pct_sold_above_list_uc_sfrcondo_sm_month.csv",
    "dtp": "med_doz_pending/{}_med_doz_pending_uc_sfrcondo_sm_month.csv",
    "heat": "market_temp_index/{}_market_temp_index_uc_sfrcondo_month.csv",
    "hvlo": "zhvi/{}_zhvi_uc_sfrcondo_tier_0.0_0.33_sm_sa_month.csv",
    "hvhi": "zhvi/{}_zhvi_uc_sfrcondo_tier_0.67_1.0_sm_sa_month.csv",
}


def extra_metrics(xs):
    m = {}
    k, v = latest(xs.get("sp") or {})
    if v:
        m["sale_price"] = rnd(v, 0)
        m["sale_price_yoy"] = rnd(change(xs["sp"], 12), 1)
    for key, out, mult, digits in (("stl", "sale_to_list", 100, 1), ("pal", "pct_above_list", 100, 1), ("dtp", "days_to_pending", 1, 0),
                                   ("heat", "market_heat", 1, 0), ("hvlo", "hv_low", 1, 0), ("hvhi", "hv_high", 1, 0)):
        k, v = latest(xs.get(key) or {})
        if v is not None:
            m[out] = rnd(v * mult, digits)
    return {k: v for k, v in m.items() if v is not None}


# Ready-made ZIP code rankings (counties, metros and states are ranked in the browser, which has all of them loaded):
# list -> (data point, 1 = lowest first / -1 = highest first, which ZIPs qualify).
ZIP_RANKINGS = {
    "price_drop": ("hv_yoy", 1, lambda v: True),
    "price_gain": ("hv_yoy", -1, lambda v: True),
    "schools_under_500k": ("school_score", -1, lambda v: 0 < (v.get("hv") or 0) < 500000),
    "cheapest": ("hv", 1, lambda v: True),
    "fast_selling": ("dom", 1, lambda v: (v.get("inv") or 0) >= 10),
    "price_cuts": ("cut", -1, lambda v: (v.get("inv") or 0) >= 10),
    "rent_yield": ("gross_yield", -1, lambda v: True),
    "walkable": ("walk", -1, lambda v: True),
    "low_risk": ("risk", 1, lambda v: True),
}


def build_zips(county_to_cbsa, county_income, rate, fc_hist, zillow_month, acs_zip, area, county_shared, zip_school_scores, zip_schools,
               zip_haz, haz_year, zip_walk, zip_claims, zip_noise, rent_ratio, county_inc_hist, zip_hpi, safmr, safmr_year, long_view_=None,
               zip_hmda=None, hud=None):
    print("ZIP codes: Zillow, Realtor.com, Census shapes")
    zip_files = zip_rent_history(hud or {})
    # Zillow's own ZIP forecasts, saved each run to build up a history (the chart uses the metro's until there are two).
    zfc_raw, _ = zillow_zip("zhvf_growth/Zip_zhvf_growth_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv")
    zfc_hist = load_dcache("forecast_zip.json") or {}
    for z, d in zfc_raw.items():
        k, v = latest(to_dict(d))
        if v is not None:
            zfc_hist.setdefault(z, {})[zillow_month] = round(v, 2)
    save_dcache("forecast_zip.json", zfc_hist)
    del zfc_raw
    zhv, zinfo = zillow_zip("zhvi/Zip_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv")
    zxz = {key: zillow_zip(path.format("Zip"))[0] for key, path in ZILLOW_EXTRA.items()}
    zsfr, _ = zillow_zip("zhvi/Zip_zhvi_uc_sfr_tier_0.33_0.67_sm_sa_month.csv")
    zcondo, _ = zillow_zip("zhvi/Zip_zhvi_uc_condo_tier_0.33_0.67_sm_sa_month.csv")
    zrent, _ = zillow_zip("zori/Zip_zori_uc_sfrcondomfr_sm_month.csv")
    rtz, rnames = realtor_zip()
    # Redfin single-family homes for sale by ZIP (rolling 3-month periods; region name = the ZIP code)
    rfz = redfin_sfr("all_zips.csv", lambda row, col: row[col["REGION NAME"]].strip().zfill(5) if row[col["REGION NAME"]].strip().isdigit() else None, packed=True)
    rfz_month = None
    for lo, a in rfz.values():
        last = max((i for i, x in enumerate(a) if x == x), default=None)
        if last is not None and (rfz_month is None or im(lo + last) > rfz_month):
            rfz_month = im(lo + last)
    print(f"  Redfin single-family homes for sale: {len(rfz)} ZIPs, latest {rfz_month}")
    zc = zcta_counties()
    shapes = read_shapefile(fetch_file("https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_zcta520_500k.zip", "zcta_shapes.zip"))
    print(f"  {len(zhv)} Zillow ZIPs, {len(rtz)} Realtor.com ZIPs, {len(shapes)} shapes, ACS years {sorted(acs_zip)}")
    acs_years_ = sorted(acs_zip)

    by_state, index, hist_groups, all_vals, ranked = {}, {}, {}, {}, []
    for z in sorted(set(zhv) | set(rtz)):
        county = zc.get(z)
        if not county or county[:2] not in STATES or z not in shapes:
            continue
        st = STATES[county[:2]][0]
        hv_d, rent_d, sfr_d, condo_d = to_dict(zhv.get(z)), to_dict(zrent.get(z)), to_dict(zsfr.get(z)), to_dict(zcondo.get(z))
        rt_d = {k: to_dict(rtz[z].get(k)) for k in REALTOR_FIELDS} if z in rtz else None
        # Yearly survey data for the ZIP itself (needs the Census key); income falls back to the county's.
        a = {}
        for y in acs_years_:
            for k, v in acs_zip[y].get(z, {}).items():
                key = {"acs_income": "income", "acs_pop": "pop", "acs_units": "units"}.get(k, k)
                a.setdefault(key, {})[str(y)] = v
        pops = a.get("pop", {})
        if pops and area.get("z" + z):
            a["density"] = {y: tidy(p / area["z" + z]) for y, p in pops.items()}
        for y, p in pops.items():
            for back, key in ((1, "pop_growth"), (5, "pop_growth_5y")):
                old = pops.get(str(int(y) - back))
                if old:
                    a.setdefault(key, {})[y] = tidy((p / old - 1) * 100)
        inc_s = a.get("income", {})
        for y, v in inc_s.items():
            if inc_s.get(str(int(y) - 1)):
                a.setdefault("income_growth", {})[y] = tidy((v / inc_s[str(int(y) - 1)] - 1) * 100)
        for k, s in county_shared.get(county, {}).items():
            a[k] = s
        own = zip_own_rents(hud or {}, z, zip_files)  # HUD's rents for the ZIP itself (Small Area FMRs), never the county's
        if z in ((hud or {}).get("zip") or {}):  # HUD requires housing authorities here to use the ZIP code's rents
            a["fmr_req"] = {hud["zip_year"]: 1}
        for i, k in enumerate(FMR_KEYS if own else ()):
            a[k] = {y: v[i] for y, v in own.items()}
        if a.get("income") and a.get("rpp_all"):
            a["income_real"] = {y: round(v / a["rpp_all"][y] * 100) for y, v in a["income"].items() if a["rpp_all"].get(y)}
        if zip_hpi.get(z):
            a["hpi_change"] = hpi_change(zip_hpi[z])
            a.update(fc_series("zip", z))  # our price forecast for next year (Premium)
            hl = hpi_long(zip_hpi[z], hv_d)
            if hl:
                a["hv_long"] = hl
        if zip_school_scores.get(z):
            a["school_score"] = zip_school_scores[z]
        for k, ser in ((zip_hmda or {}).get(z) or {}).items():  # the ZIP's own mortgages (CFPB HMDA, by census tract)
            a[k] = ser
        a.update(bah_series(a))  # (the ZIP's own military housing allowance vs. its own Census rent)
        for k, v in (zip_haz.get(z) or {}).items():
            a[k] = {haz_year: v}
        if z in zip_walk:
            a["walk"] = {"2021": zip_walk[z]}
        for k, v in (zip_noise.get(z) or {}).items():
            if v is not None:
                a[k] = {"2020": v}
        if zip_claims.get(z):
            zu = latest_annual(a).get("units")
            a.update(flood_metrics(zip_claims[z], zu, THIS_YEAR - 1))
        # home insurance (Treasury, brought up to date) and land share (FHFA): the ZIP's own, else its county's
        cf = COUNTY_FALLBACK.get(county) or {}
        for k, v in (ZIP_INS.get(z) or {k: cf[k] for k in ("ins_prem", "ins_est") if k in cf}).items():
            a[k] = dict(v)
        if ZIP_LAND.get(z) or cf.get("land_share"):
            a["land_share"] = dict(ZIP_LAND.get(z) or cf["land_share"])
        zx_d = {key: to_dict(zxz[key].get(z)) for key in ZILLOW_EXTRA}
        own_fc, metro_fc = zfc_hist.get(z, {}), fc_hist.get(county_to_cbsa.get(county), {})
        fc_now = own_fc.get(zillow_month, metro_fc.get(zillow_month))
        la = latest_annual(a)
        income = la.get("income") or county_income.get(county)
        if a.get("prop_tax_rate") and hv_d:
            for y, r in a["prop_tax_rate"].items():
                hv = hv_d.get(f"{y}-12") or latest({k: v for k, v in hv_d.items() if k <= f"{y}-12"})[1]
                if hv:
                    a.setdefault("prop_tax", {})[y] = tidy(hv * r / 100)
        rs_d = house_rent(rent_d, rent_ratio.get(county_to_cbsa.get(county)))
        # Income history for fair value: the ZIP's own survey years, and before them its county's income scaled by how the
        # ZIP compared with the county in the years both exist (saved as "inc_est" so the charts use the same figures).
        zinc, cinc = a.get("income") or {}, county_inc_hist.get(county) or {}
        both = [y for y in zinc if cinc.get(y)]
        scale = sum(zinc[y] / cinc[y] for y in both) / len(both) if both else 1
        est = {y: round(v * scale) for y, v in cinc.items() if y not in zinc and v and (not zinc or int(y) < int(min(zinc)))}
        if est:
            a["inc_est"] = est
        v = metrics_for(hv_d, rent_d, rt_d, income, rate, fc_now, sfr_d, condo_d, rs_d, la.get("units"), la.get("prop_tax_rate"),
                        {**est, **zinc})
        if not v:
            continue
        v.update({k: x for k, x in la.items() if k not in ("prop_tax",)})
        v.update(extra_metrics(zx_d))
        sf_d = to_dict(rfz.get(z))
        if sf_d:
            v.update(sfr_inv_metrics(sf_d, rfz_month))
        v.update(long_values(a, long_view_, v.get("hv")))
        city = (zinfo.get(z) or ("", ""))[0] or (rnames.get(z, "").rsplit(",", 1)[0].title())
        rec = {"c": city, "k": county}
        if county_to_cbsa.get(county):
            rec["m"] = county_to_cbsa[county]
        rec["v"] = v
        by_state.setdefault(st, {})[z] = rec
        ranked.append((z, city, st, v))
        index[z] = [city, st]
        for k, x in v.items():
            all_vals.setdefault(k, []).append(x)
        b = {}
        for key, d, start in (("hv", hv_d, "2008-01"), ("sfr", sfr_d, "2008-01"), ("condo", condo_d, "2008-01"), ("rent", rent_d, "2015-01"), ("rent_sfr", rs_d, "2015-01")):
            if d:
                b[key] = compact(d, start)
        if rt_d:
            for k in ("inv", "dom", "cut", "lp", "newl", "pend", "ppsf", "inc"):  # all of it (from 2016), so 2017-19 can be the baseline
                if rt_d.get(k):
                    b[k] = compact(rt_d[k], "2016-01")
        if sf_d:
            b["sfr_inv"] = compact(sf_d, REDFIN_FROM)
        fc_s = own_fc if len(own_fc) >= 2 else {**metro_fc, **own_fc}  # metro's past forecasts, ZIP's own for now
        if fc_s:
            b["fc"] = compact(fc_s, "2000-01")
        for key, d in zx_d.items():
            if d:
                b[key] = compact(d, "2008-01")
        if a:
            b["a"] = a
        if zip_schools.get(z):
            b["sch"] = zip_schools[z]
        hist_groups.setdefault(z[:3], {})[z] = {k: x for k, x in b.items() if x}

    for st, recs in by_state.items():
        write_json(os.path.join(OUT, "zip", f"{st}.json"), recs)
        write_json(os.path.join(OUT, "zip", "shapes", f"{st}.json"), {z: pack_shape(shapes[z]) for z in recs})
    for prefix, group in hist_groups.items():
        write_json_gz(os.path.join(OUT, "hist", "zip", f"{prefix}.json.gz"), group)
    write_json(os.path.join(OUT, "zip", "index.json"), index)
    rankings = {}
    for name, (key, direction, ok) in ZIP_RANKINGS.items():
        rows = [(v[key], z, city, st) for z, city, st, v in ranked if v.get(key) is not None and ok(v)]
        rows.sort(key=lambda r: r[0] * direction)
        rankings[name] = [[z, city, st, val] for val, z, city, st in rows[:50]]
    write_json(os.path.join(OUT, "zip", "rankings.json"), rankings)
    breaks = {k: scale_breaks(vals, k in DIVERGING) for k, vals in all_vals.items()}
    return len(index), breaks


# ---------- neighborhoods (census tracts): the map's Premium neighborhood layer ----------
# Census survey figures kept for each tract (all from the American Community Survey 5-year estimates).
TRACT_ACS = ("income", "pop", "homeown", "rent_census", "value_census","rent_burden", "owner_burden", "vacancy", "college",
             "remote", "unemployment", "year_built", "commute", "mortgaged")


def acs_tracts(year):
    """{tract GEOID: {data point: value}} for one survey year, every state (needs the Census key). Saved once per year
    in data_cache/acs_tract/ (the Census asks for tracts one state at a time)."""
    if not year:
        return {}
    cached = load_dcache(f"acs_tract/{year}.json")
    if cached:
        return cached
    if not CENSUS_KEY:
        print("  (no CENSUS_API_KEY: no neighborhood survey data)")
        return {}
    out = {}
    for st in STATES:
        try:
            base = acs_call(year, "tract", ACS_VARS, within=st)
        except Exception as e:
            print(f"  (ACS {year} tracts in {st} not available: {e})")
            continue
        try:
            extra = acs_call(year, "tract", {k: v for k, v in ACS_EXTRA.items() if k in ("tax", "value", "edu", "ba", "ma", "prof", "phd")}, within=st)
        except Exception:
            extra = {}
        try:
            more = acs_call(year, "tract", ACS_MORE, within=st)
        except Exception:
            more = {}
        for pid, vals in base.items():
            x = extra.get(pid, {})
            d = {**acs_derive({**vals, **x}), **acs_derive_more(more.get(pid, {}))}
            d["income"], d["pop"] = d.pop("acs_income", None), d.pop("acs_pop", None)
            hv = x.get("value")  # (median home value, owners' estimate; the Census marks "no figure" with negative numbers)
            d["value_census"] = hv if isinstance(hv, (int, float)) and hv > 0 else None
            rec = {k: (round(v, 1) if isinstance(v, float) else v) for k, v in d.items() if k in TRACT_ACS and v is not None}
            if rec.get("pop"):
                out[pid] = rec
    if len(out) > 50000:
        save_dcache(f"acs_tract/{year}.json", out)
    print(f"  ACS {year}: {len(out):,} census tracts")
    return out


def build_tracts(acs_year, haz_tract, walk_tract):
    """data/tract/{ST}.json ({tract: {k: county, v: {...}}}) and data/tract/shapes/{ST}.json, for the map's
    neighborhood layer. Every figure is government data, so premium_split.py moves all of v to Premium storage."""
    print("Neighborhoods (census tracts)")
    acs = acs_tracts(acs_year)
    shapes = None
    for y in range(int(acs_year or THIS_YEAR), 2021, -1):  # the Census's simplified tract outlines (2020 tracts)
        try:
            shapes = read_shapefile(fetch_file(f"https://www2.census.gov/geo/tiger/GENZ{y}/shp/cb_{y}_us_tract_500k.zip", f"tract_shapes_{y}.zip"))
            break
        except Exception as e:
            print(f"  (tract outlines {y} not available: {e})")
    if not shapes:
        return 0
    by_state, n = {}, 0
    for t, rings in shapes.items():
        if len(t) != 11 or t[:2] not in STATES:
            continue
        v = dict(acs.get(t) or {})
        for k, x in (haz_tract.get(t) or {}).items():
            v[k] = x
        if walk_tract.get(t) is not None:
            v["walk"] = walk_tract[t]
        if not v:
            continue
        st = STATES[t[:2]][0]
        recs, shp = by_state.setdefault(st, ({}, {}))
        recs[t] = {"k": t[:5], "v": v}
        shp[t] = pack_shape(rings, tol=0.0002)
        n += 1
    for st, (recs, shp) in by_state.items():
        write_json(os.path.join(OUT, "tract", f"{st}.json"), recs)
        write_json(os.path.join(OUT, "tract", "shapes", f"{st}.json"), shp)
    print(f"  {n:,} census tracts in {len(by_state)} states")
    return n


if __name__ == "__main__":
    sys.exit(main())
