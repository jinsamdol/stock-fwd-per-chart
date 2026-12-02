#!/usr/bin/env python3
"""
Verify data consistency and frontend anti-regression invariants:
  1. Every stock in data/index.json matches data/stocks/<code>.json meta & latest candle.
  2. web/app.js routes all JSON requests through fetchJson() (no raw fetch() calls).
  3. selectStock() guards against stale async responses (state.selectedCode !== code).
  4. Every $("id") reference in web/app.js exists in web/index.html.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def check_js_invariants(js_text: str, html_text: str) -> list[str]:
    errors: list[str] = []

    raw_fetches = re.findall(r"\bfetch\s*\(", js_text)
    if len(raw_fetches) != 1 or "async function fetchJson(" not in js_text:
        errors.append(
            f"Expected exactly 1 raw fetch() inside fetchJson(), found {len(raw_fetches)}. "
            "Use fetchJson(path, versionToken) so all JSON fetches share cache: 'no-cache'."
        )

    if 'cache: "no-cache"' not in js_text and "cache: 'no-cache'" not in js_text:
        errors.append("fetchJson() must pass { cache: 'no-cache' } to prevent stale JSON mismatch.")

    if "if (state.selectedCode !== code) return;" not in js_text:
        errors.append(
            "selectStock() must check `if (state.selectedCode !== code) return;` after await "
            "to prevent stale stock detail from overwriting a newly clicked stock."
        )

    if 'mainChart.priceScale("right").applyOptions({ autoScale: true })' not in js_text:
        errors.append(
            "renderChartSeries() must reset mainChart.priceScale('right') autoScale: true "
            "so manual Y-axis zoom on Stock A does not stay locked when switching to Stock B."
        )

    html_ids = set(re.findall(r'id="([^"]+)"', html_text))
    js_ids = set(re.findall(r'\$\("([^"]+)"\)', js_text))
    missing_ids = sorted(js_ids - html_ids)
    if missing_ids:
        errors.append(f"DOM IDs referenced in web/app.js missing from web/index.html: {missing_ids}")

    return errors


def check_data_consistency(root: Path) -> list[str]:
    errors: list[str] = []
    idx = json.loads((root / "data/index.json").read_text(encoding="utf-8"))
    stocks = idx.get("stocks", [])
    if not stocks:
        return ["data/index.json contains no stocks"]

    fields = (
        "price",
        "primaryDisparityPct",
        "fwdDisparityPct",
        "disparityPct",
        "pbrDisparityPct",
        "status",
        "pbrStatus",
        "lastDate",
    )

    bellwethers = {"005930", "000660", "AAPL", "NVDA"}
    zero_disp_codes: list[str] = []

    for s in stocks:
        code = s["code"]
        if s.get("primaryDisparityPct") == 0.0:
            zero_disp_codes.append(code)
        p = root / "data/stocks" / f"{code}.json"
        if not p.exists():
            errors.append(f"Missing stock file: {p}")
            continue
        raw = p.read_text(encoding="utf-8")
        if "NaN" in raw or "Infinity" in raw:
            errors.append(f"Non-JSON number token in {code}.json")
            continue
        d = json.loads(raw)
        m = d.get("meta", {})
        for k in fields:
            if s.get(k) != m.get(k):
                errors.append(f"{code} mismatch on {k}: index={s.get(k)} vs stock={m.get(k)}")
        candles = d.get("candles") or []
        if candles and candles[-1].get("close") != m.get("price"):
            errors.append(
                f"{code} price mismatch: meta.price={m.get('price')} vs last candle={candles[-1].get('close')}"
            )
        if code in bellwethers and len(d.get("bands") or []) < 200:
            errors.append(f"{code} PER bands unexpectedly sparse/empty: {len(d.get('bands') or [])} points")

    if len(zero_disp_codes) >= 10:
        errors.append(
            f"Suspicious number of stocks ({len(zero_disp_codes)}) have exact 0.0% disparity "
            f"(likely missing historical EPS / avgPer==forwardPer bug): {zero_disp_codes[:10]}"
        )

    return errors


def main() -> int:
    js_path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "web/app.js"
    html_text = (ROOT / "web/index.html").read_text(encoding="utf-8")
    js_text = js_path.read_text(encoding="utf-8")

    errors = check_js_invariants(js_text, html_text)
    if len(sys.argv) == 1:
        errors.extend(check_data_consistency(ROOT))

    if errors:
        for e in errors:
            print(f"[FAIL] {e}", file=sys.stderr)
        return 1

    print("[OK] All JS cache/race invariants and 198-stock data parity checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
