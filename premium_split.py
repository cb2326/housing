"""Open Housing Atlas - moves Premium data out of the public files.

Runs at the very end of build_data.py (after every file in site/data/ is written). Every data point whose source is
purely government is Premium (see drafts/premium-data-lock-plan.md). This script takes those numbers out of the
public files in site/data/ and writes them, in the same layout, to premium_out/ (NOT part of the website, and never
committed). The GitHub workflow then uploads premium_out/ to the private Supabase storage bucket "premium", which
only signed-in Premium members can read.

The list of Premium data points comes from the map itself: each entry of the map's table (site/us/index.html, `M`)
names its source, so a new data point is sorted automatically by where it comes from.

Run on its own (python premium_split.py) to split an existing site/data/ folder. Standard library only.
"""
import gzip
import json
import os
import re
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(HERE, "site", "data")
PRIVATE = os.path.join(HERE, "premium_out")
MAP = os.path.join(HERE, "site", "us", "index.html")

# Sources that are government only: their data points are Premium.
PREMIUM_SRC = {"acs", "dod", "age", "bea", "bls", "epa", "epa_air", "fema", "fhfa", "hmda", "hud", "income", "ins", "irs", "nfip",
               "nmdb", "mpt", "cpi", "permits", "pop", "rstar", "curve", "fedreal", "schools", "temp", "units", "z1",
               "m2", "fedgdp", "nwgdp", "nwpc", "scf", "sipp",  # (money supply growth: Federal Reserve; Fed rate minus nominal GDP growth, net worth vs. GDP: Fed or Census + BEA)
               "recession", "dsr", "sloos", "delinq",  # (New York Fed recession model; Fed debt payments, lending survey, delinquency)
               "nyfed_debt",  # (New York Fed state household debt and late payments)
               "places", "cdc_le"}  # (CDC health estimates and life expectancy)
# Government, but free by the owner's choice (or needed by a free tool).
FREE_ANYWAY = {"t10", "fed_funds",
               "prop_tax", "prop_tax_rate",  # the free "Can I afford it?" uses the local property-tax rate
               # FHFA's index scaled to Zillow's home value (and, for payments, Freddie Mac's rate): private inputs
               "hv_long", "hv_real", "mtg_long", "mtg_real",
               # home value in today's money supply, in gold and in Bitcoin: Zillow-based too, free (owner's choice)
               "hv_m2", "mtg_m2", "hv_gold", "hv_btc"}
# Government data points that aren't map layers themselves, kept with their layers.
PREMIUM_EXTRA = {"mig_out_income", "flood_zone_pct", "flood_claims_rate", "hurricane_risk",
                 "apps_yoy", "fmr_yoy",  # (yearly change in HMDA applications and HUD rent: inputs to the outlook scores)
                 "bah_3y", "bah_vs_market",  # (military housing allowance, DoD: inputs to the rent outlook)
                 "ins_prem", "ins_est", "land_share",  # (Treasury home insurance, FHFA land share: "Buy now or wait a year?")
                 "hpi_fc", "hpi_fc_lo", "hpi_fc_hi",  # (our own price forecast for ZIP codes and counties, FHFA-based)
                 "rent_idx", "rent_idx0", "rent_idx1", "rent_idx3", "rent_idx4",  # (HUD's rent history: 2 bedrooms, then studio, 1, 3 and 4)
                 "rent_0br", "rent_1br", "rent_2br", "rent_5br"}  # (Census median rent by bedrooms: the Deal analyzer)  # (HUD's Fair Market Rent history as a local rent index: "Buy, or rent and invest the difference?")
# Pieces of a place's history bundle that are government-only (besides its yearly "a" figures).
PREMIUM_HIST_PARTS = {"mig", "sch"}
# Nationwide Premium series in meta.json.
PREMIUM_META = {"rstar", "equity", "rate_mix", "ins_index", "stocks", "money", "credit"}  # ("assets", the M2 / gold / Bitcoin prices for the home-value-in-… charts, stays public)
# ZIP rankings lists built on government data.
PREMIUM_RANKINGS = {"schools_under_500k", "walkable", "low_risk"}


def premium_keys():
    """Reads the map's data-point table and returns the keys whose source is Premium."""
    html = open(MAP, encoding="utf-8").read()
    keys = set()
    for key, src in re.findall(r"(?m)^\s+([a-z_0-9]+):\s+\{ l: '(?:[^'\\]|\\.)*'[^\n]*?src: '([a-z0-9_]+)'", html):
        if src in PREMIUM_SRC and key not in FREE_ANYWAY:
            keys.add(key)
    if len(keys) < 50:  # the map's table could not be read: stop rather than publish everything
        raise SystemExit(f"premium_split: only {len(keys)} Premium data points found in {MAP}; not splitting.")
    return keys | PREMIUM_EXTRA


def national_keys(keys):
    """Premium data points the map works out itself from the nationwide series in meta.json (marked `national` in
    the map's table, plus the mortgage rate mix): the map lists them on the US level only."""
    html = open(MAP, encoding="utf-8").read()
    nat = set(re.findall(r"(?m)^\s+([a-z_0-9]+):\s+\{ l: '(?:[^'\\]|\\.)*'[^\n]*?national: 1", html))
    return (nat | {"rate_mix"}) & keys


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))


def read_gz(path):
    with gzip.open(path, "rt", encoding="utf-8") as f:
        return json.load(f)


def write_gz(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(obj, f, separators=(",", ":"))


def take(d, keys):
    """Removes keys from dict d; returns what was removed."""
    out = {k: d.pop(k) for k in [k for k in d if k in keys]}
    return out


def split_places(path, out_path, keys, seen=None):
    """{id: {n, s, v: {...}, ...}} -> public keeps its free v; private gets {id: {premium v}}.
    `seen` collects the Premium keys this level has (so the map can show them locked)."""
    if not os.path.exists(path):
        return 0
    places = read_json(path)
    private = {}
    for pid, p in places.items():
        got = take(p.get("v") or {}, keys)
        if got:
            private[pid] = got
            if seen is not None:
                seen.update(k for k, x in got.items() if x is not None)
    write_json(path, places)
    write_json(out_path, private)
    return len(private)


def split_bundle(bundle, keys):
    """One place's history: {series..., a: {key: {year: value}}, mig: ..., sch: ...} -> the Premium part."""
    got = {}
    a = bundle.get("a")
    if isinstance(a, dict):
        ga = take(a, keys)
        if ga:
            got["a"] = ga
    for part in PREMIUM_HIST_PARTS:
        if part in bundle:
            got[part] = bundle.pop(part)
    for k in [k for k in bundle if k in keys]:  # any Premium monthly series stored under its own key
        got[k] = bundle.pop(k)
    return got


def split_hist_file(path, pid_of_file, keys, grouped, collect):
    """Splits one public history file; the Premium parts are added to `collect` ({place id: Premium bundle})."""
    data = read_gz(path)
    if grouped:  # {id: bundle, ...}
        for pid, b in data.items():
            g = split_bundle(b, keys)
            if g:
                collect[pid] = g
    else:  # one place's bundle
        g = split_bundle(data, keys)
        if g:
            collect[pid_of_file] = g
    write_gz(path, data)


def hist_group(lvl, pid):
    """Premium history is stored in fewer, bigger files (quicker to upload): counties and ZIP codes by their first
    two digits (a state for counties, a region for ZIPs), metros by the first two digits of their code, and all
    states (and the US) in one file each. The map loads the group a place is in."""
    return "all" if lvl in ("us", "state") else pid[:2]


def main():
    keys = premium_keys()
    if os.path.isdir(PRIVATE):
        shutil.rmtree(PRIVATE)
    os.makedirs(PRIVATE)
    counts = {}
    levels = {lvl: set() for lvl in ("us", "state", "metro", "county", "zip")}
    # 1. latest values of every place
    for lvl in ("us", "state", "metro", "county"):
        counts[lvl] = split_places(os.path.join(PUBLIC, f"{lvl}.json"), os.path.join(PRIVATE, f"{lvl}.json"), keys,
                                   levels[lvl])
    # 2. ZIP codes, one file per state
    zdir = os.path.join(PUBLIC, "zip")
    if os.path.isdir(zdir):
        n = 0
        for name in sorted(os.listdir(zdir)):
            if re.fullmatch(r"[A-Z]{2}\.json", name):
                n += split_places(os.path.join(zdir, name), os.path.join(PRIVATE, "zip", name), keys, levels["zip"])
        counts["zip"] = n
        rk = os.path.join(zdir, "rankings.json")
        if os.path.exists(rk):
            r = read_json(rk)
            write_json(os.path.join(PRIVATE, "zip", "rankings.json"), take(r, PREMIUM_RANKINGS))
            write_json(rk, r)
    # 2b. neighborhoods (census tracts), one file per state: every figure is government data, so all of v is Premium
    #     (the outlines in tract/shapes/ stay public)
    tdir = os.path.join(PUBLIC, "tract")
    if os.path.isdir(tdir):
        n = 0
        for name in sorted(os.listdir(tdir)):
            if re.fullmatch(r"[A-Z]{2}\.json", name):
                places = read_json(os.path.join(tdir, name))
                private = {t: p.pop("v") for t, p in places.items() if p.get("v")}
                write_json(os.path.join(tdir, name), places)
                write_json(os.path.join(PRIVATE, "tract", name), private)
                n += len(private)
        counts["tract"] = n
    # 3. history for the charts
    hdir = os.path.join(PUBLIC, "hist")
    files = 0
    for lvl in ("us", "state", "metro", "county", "zip"):
        d = os.path.join(hdir, lvl)
        if not os.path.isdir(d):
            continue
        collect = {}
        for name in os.listdir(d):
            if not name.endswith(".json.gz"):
                continue
            # bundles of several places: county b####, metro b###, every ZIP file (first 3 digits)
            grouped = lvl == "zip" or name.startswith("b")
            split_hist_file(os.path.join(d, name), name[:-len(".json.gz")], keys, grouped, collect)
            files += 1
        groups = {}
        for pid, g in collect.items():
            groups.setdefault(hist_group(lvl, pid), {})[pid] = g
        for gk, g in groups.items():
            write_gz(os.path.join(PRIVATE, "hist", lvl, f"{gk}.json.gz"), g)
    counts["history files"] = files
    # 4. nationwide Premium series
    mp = os.path.join(PUBLIC, "meta.json")
    if os.path.exists(mp):
        meta = read_json(mp)
        write_json(os.path.join(PRIVATE, "meta.json"), take(meta, PREMIUM_META))
        write_json(mp, meta)
    # the list itself, so the map and the Premium page agree with this split: every Premium key, and the ones each
    # map level has (the map shows those with a 🔒)
    nat = national_keys(keys)
    for lvl, s in levels.items():
        s -= nat
    levels["us"] |= nat
    write_json(os.path.join(PUBLIC, "premium_keys.json"),
               {"keys": sorted(keys), "levels": {lvl: sorted(s) for lvl, s in levels.items()}})
    print(f"Premium split: {len(keys)} data points moved to premium_out/ ({counts})")


if __name__ == "__main__":
    main()
