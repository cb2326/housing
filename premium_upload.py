"""Open Housing Atlas - uploads premium_out/ to the private Supabase storage bucket "premium" (folder data/).

Runs in the GitHub workflow after premium_split.py. Needs two settings, kept as GitHub repository secrets:
  SUPABASE_URL          https://<project>.supabase.co
  SUPABASE_SERVICE_KEY  the project's secret key (Supabase -> Project Settings -> API Keys -> Secret keys)
The secret key never appears in the website; only this upload uses it.
Exits with an error if any file fails, so the workflow stops before publishing a site whose Premium data is missing.
Standard library only.
"""
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "premium_out")
BUCKET, PREFIX = "premium", "data"


def main():
    url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not url or not key:
        sys.exit("premium_upload: SUPABASE_URL and SUPABASE_SERVICE_KEY are needed.")
    files = [os.path.join(r, f) for r, _, fs in os.walk(SRC) for f in fs]
    if len(files) < 10:
        sys.exit(f"premium_upload: only {len(files)} files in premium_out/; not uploading.")

    def put(path):
        rel = os.path.relpath(path, SRC).replace(os.sep, "/")
        body = open(path, "rb").read()
        ctype = "application/gzip" if rel.endswith(".gz") else "application/json"
        req = urllib.request.Request(f"{url}/storage/v1/object/{BUCKET}/{PREFIX}/{rel}", data=body, method="POST", headers={
            "Authorization": f"Bearer {key}", "apikey": key, "Content-Type": ctype, "x-upsert": "true",
            "Cache-Control": "max-age=300"})  # 5 minutes: members see each update soon after it's published
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    r.read()
                return None
            except urllib.error.HTTPError as e:
                err = f"{rel}: HTTP {e.code} {e.read()[:200]!r}"
                if e.code < 500 and e.code != 429:
                    return err
            except Exception as e:  # network hiccup
                err = f"{rel}: {e}"
            time.sleep(2 ** attempt)
        return err

    with ThreadPoolExecutor(max_workers=8) as pool:
        errors = [e for e in pool.map(put, files) if e]
    if errors:
        print("\n".join(errors[:20]))
        sys.exit(f"premium_upload: {len(errors)} of {len(files)} files failed.")
    print(f"premium_upload: {len(files)} files uploaded to {BUCKET}/{PREFIX}/")


if __name__ == "__main__":
    main()
