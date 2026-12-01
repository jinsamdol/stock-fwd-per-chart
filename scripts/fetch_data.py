#!/usr/bin/env python3
"""
KOSPI Top 50 & KOSDAQ Top 50 Valuation Data Collector.

Fetches market cap top 50 stocks from KOSPI and KOSDAQ, downloads 3-year daily
OHLCV prices and fundamental EPS/PER metrics via yfinance, computes historical
PER valuation bands and valuation disparity (%), and writes static JSON files
for the web MVP.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import requests
import yfinance as yf

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
STOCKS_DIR = DATA_DIR / "stocks"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    )
}


def safe_float(val: Any) -> float | None:
    """Convert a value to a finite float or return None."""
    if val is None:
        return None
    if isinstance(val, str):
        cleaned = val.replace(",", "").replace("%", "").strip()
        if not cleaned or cleaned in {"N/A", "-", "nan", "None"}:
            return None
        try:
            num = float(cleaned)
        except ValueError:
            return None
    else:
        try:
            num = float(val)
        except (TypeError, ValueError):
            return None
    if math.isnan(num) or math.isinf(num):
        return None
    return num


def fetch_top_market_cap(market: str, limit: int = 50) -> list[dict[str, Any]]:
    """Fetch top market-cap ordinary stocks from Naver Stock JSON API (KOSPI or KOSDAQ)."""
    stocks: list[dict[str, Any]] = []
    seen_codes: set[str] = set()

    url = f"https://m.stock.naver.com/api/stocks/marketValue/{market}?page=1&pageSize={limit + 30}"
    resp = requests.get(url, headers=HEADERS, timeout=15)
    resp.raise_for_status()
    payload = resp.json()

    for item in payload.get("stocks", []):
        code = str(item.get("itemCode", "")).strip()
        name = str(item.get("stockName", "")).strip()
        if not re.fullmatch(r"\d{6}", code) or not name:
            continue
        if code in seen_codes:
            continue
        # Skip preferred shares so we capture distinct companies
        if re.search(r"우[A-Z0-9]*$", name) and not code.endswith("0"):
            continue

        price = safe_float(item.get("closePrice"))
        change_pct = safe_float(item.get("fluctuationsRatio"))
        mcap_100m = safe_float(item.get("marketValue"))

        seen_codes.add(code)
        stocks.append(
            {
                "code": code,
                "ticker": f"{code}.KS" if market == "KOSPI" else f"{code}.KQ",
                "name": name,
                "market": market,
                "rank": len(stocks) + 1,
                "naverPrice": price,
                "naverChangePct": change_pct,
                "marketCapKRW": int(mcap_100m * 1e8) if mcap_100m else None,
                "naverPer": None,
                "naverRoe": None,
            }
        )
        if len(stocks) >= limit:
            break

    return stocks


def extract_eps_series(ticker_obj: yf.Ticker, info: dict[str, Any]) -> pd.Series:
    """
    Build a time-indexed historical TTM EPS series from quarterly & annual
    income statements. Falls back to trailingEps if statements are sparse.
    """
    points: dict[pd.Timestamp, float] = {}

    def _get_row(df: pd.DataFrame, candidates: list[str]) -> pd.Series | None:
        if df is None or df.empty:
            return None
        for key in candidates:
            if key in df.index:
                return df.loc[key]
        return None

    # 1. Annual EPS (gives 3-4 years of history)
    try:
        annual = ticker_obj.income_stmt
        if annual is not None and not annual.empty:
            eps_row = _get_row(annual, ["Diluted EPS", "Basic EPS"])
            if eps_row is not None:
                for dt, val in eps_row.items():
                    v = safe_float(val)
                    if v is not None:
                        points[pd.Timestamp(dt).tz_localize(None)] = v
            else:
                ni = _get_row(annual, ["Net Income", "Net Income Common Stockholders"])
                sh = _get_row(annual, ["Diluted Average Shares", "Basic Average Shares"])
                if ni is not None and sh is not None:
                    for dt in ni.index:
                        n_v = safe_float(ni.get(dt))
                        s_v = safe_float(sh.get(dt))
                        if n_v is not None and s_v and s_v > 0:
                            points[pd.Timestamp(dt).tz_localize(None)] = n_v / s_v
    except Exception:
        pass

    # 2. Quarterly EPS -> rolling 4-quarter TTM EPS (more granular recent curve)
    try:
        q_stmt = ticker_obj.quarterly_income_stmt
        if q_stmt is not None and not q_stmt.empty:
            q_eps = _get_row(q_stmt, ["Diluted EPS", "Basic EPS"])
            if q_eps is None:
                q_ni = _get_row(q_stmt, ["Net Income", "Net Income Common Stockholders"])
                q_sh = _get_row(q_stmt, ["Diluted Average Shares", "Basic Average Shares"])
                if q_ni is not None and q_sh is not None:
                    q_vals = {}
                    for dt in q_ni.index:
                        n_v = safe_float(q_ni.get(dt))
                        s_v = safe_float(q_sh.get(dt))
                        if n_v is not None and s_v and s_v > 0:
                            q_vals[pd.Timestamp(dt).tz_localize(None)] = n_v / s_v
                    q_eps = pd.Series(q_vals)
            if q_eps is not None and not q_eps.empty:
                q_clean = pd.Series(
                    {
                        pd.Timestamp(dt).tz_localize(None): safe_float(val)
                        for dt, val in q_eps.items()
                    }
                ).dropna().sort_index()
                if len(q_clean) >= 4:
                    ttm = q_clean.rolling(4).sum().dropna()
                    for dt, val in ttm.items():
                        points[dt] = float(val)
    except Exception:
        pass

    # 3. Anchor latest trailingEps from info if available
    trailing_eps = safe_float(info.get("trailingEps"))
    if trailing_eps is not None:
        points[pd.Timestamp.now().normalize()] = trailing_eps

    if not points:
        return pd.Series(dtype=float)

    series = pd.Series(points).sort_index()
    series = series[~series.index.duplicated(keep="last")]
    return series


def classify_status(disparity: float | None) -> str:
    if disparity is None:
        return "n/a"
    if disparity <= -15.0:
        return "undervalued"
    if disparity >= 15.0:
        return "overvalued"
    return "fair"


def process_stock(stock: dict[str, Any], period: str = "3y") -> dict[str, Any] | None:
    """Download price history & fundamentals for one stock and compute valuation bands."""
    ticker_str = stock["ticker"]
    code = stock["code"]

    try:
        tk = yf.Ticker(ticker_str)
        hist = tk.history(period=period, interval="1d", auto_adjust=False)
        if hist is None or hist.empty or len(hist) < 20:
            return None

        hist.index = pd.to_datetime(hist.index).tz_localize(None)
        hist = hist.dropna(subset=["Open", "High", "Low", "Close"]).sort_index()

        try:
            info = tk.info or {}
        except Exception:
            info = {}

        latest_close = float(hist["Close"].iloc[-1])
        prev_close = float(hist["Close"].iloc[-2]) if len(hist) >= 2 else latest_close
        change_pct = (
            ((latest_close - prev_close) / prev_close) * 100.0
            if prev_close > 0
            else (stock.get("naverChangePct") or 0.0)
        )

        # Fundamentals
        trailing_eps = safe_float(info.get("trailingEps"))
        forward_eps = safe_float(info.get("forwardEps"))
        trailing_per = safe_float(info.get("trailingPE")) or stock.get("naverPer")
        forward_per = safe_float(info.get("forwardPE"))
        pbr = safe_float(info.get("priceToBook"))
        roe = safe_float(info.get("returnOnEquity"))
        if roe is not None:
            roe = round(roe * 100.0, 2)
        else:
            roe = stock.get("naverRoe")

        # Derive missing EPS/PER consistently
        if trailing_eps is None and trailing_per and trailing_per > 0:
            trailing_eps = latest_close / trailing_per
        if trailing_per is None and trailing_eps and trailing_eps > 0:
            trailing_per = latest_close / trailing_eps
        if forward_eps is None and forward_per and forward_per > 0:
            forward_eps = latest_close / forward_per
        if forward_per is None and forward_eps and forward_eps > 0:
            forward_per = latest_close / forward_eps

        # Build daily EPS curve by interpolating historical EPS points onto trading days
        eps_points = extract_eps_series(tk, info)
        if eps_points.empty and trailing_eps is not None:
            eps_points = pd.Series({hist.index[-1]: trailing_eps})

        # Fallback: populate trailing_eps / trailing_per from latest extracted statement EPS
        if trailing_eps is None and not eps_points.empty:
            latest_stmt_eps = safe_float(eps_points.iloc[-1])
            if latest_stmt_eps is not None:
                trailing_eps = latest_stmt_eps
                if trailing_per is None and trailing_eps > 0:
                    trailing_per = latest_close / trailing_eps

        daily_eps = pd.Series(index=hist.index, dtype=float)
        if not eps_points.empty:
            combined_idx = hist.index.union(eps_points.index).sort_values()
            reindexed = eps_points.reindex(combined_idx).interpolate(method="time").bfill().ffill()
            daily_eps = reindexed.reindex(hist.index)

        # Compute daily PER where EPS > 0 and filter extreme outliers
        daily_per = pd.Series(index=hist.index, dtype=float)
        valid_mask = (daily_eps > 0) & (hist["Close"] > 0)
        raw_per = hist.loc[valid_mask, "Close"] / daily_eps.loc[valid_mask]
        reasonable_per = raw_per[(raw_per > 1.0) & (raw_per < 150.0)]
        daily_per.loc[reasonable_per.index] = reasonable_per

        avg_per = None
        low_per = None
        high_per = None
        per_percentile = None

        if len(reasonable_per) >= 20:
            avg_per = float(np.median(reasonable_per))
            low_per = float(np.percentile(reasonable_per, 20))
            high_per = float(np.percentile(reasonable_per, 80))
            # Ensure a clean band spread even if EPS was flat
            if high_per - low_per < avg_per * 0.12:
                low_per = avg_per * 0.85
                high_per = avg_per * 1.15

            ref_per_now = forward_per if (forward_per and 0 < forward_per < 200) else trailing_per
            if ref_per_now is not None:
                per_percentile = round(float((reasonable_per <= ref_per_now).mean() * 100.0), 1)
        elif trailing_per and 1.0 < trailing_per < 150.0:
            avg_per = float(trailing_per)
            low_per = avg_per * 0.8
            high_per = avg_per * 1.2

        # Build candle & band arrays
        candles: list[dict[str, Any]] = []
        bands: list[dict[str, Any]] = []

        for dt, row in hist.iterrows():
            t_str = dt.strftime("%Y-%m-%d")
            o, h, l, c = (
                round(float(row["Open"]), 2),
                round(float(row["High"]), 2),
                round(float(row["Low"]), 2),
                round(float(row["Close"]), 2),
            )
            v = int(row["Volume"]) if not math.isnan(row["Volume"]) else 0
            candles.append({"time": t_str, "open": o, "high": h, "low": l, "close": c, "volume": v})

            eps_val = safe_float(daily_eps.loc[dt]) if dt in daily_eps.index else None
            per_val = safe_float(daily_per.loc[dt]) if dt in daily_per.index else None

            if avg_per and eps_val and eps_val > 0:
                fair = round(eps_val * avg_per, 2)
                upper = round(eps_val * high_per, 2) if high_per else None
                lower = round(eps_val * low_per, 2) if low_per else None
                disp = round(((c - fair) / fair) * 100.0, 2) if fair > 0 else None
                bands.append(
                    {
                        "time": t_str,
                        "fair": fair,
                        "upper": upper,
                        "lower": lower,
                        "eps": round(eps_val, 2),
                        "per": round(per_val, 2) if per_val else None,
                        "disparity": disp,
                    }
                )

        # Latest TTM & 12M Forward valuation metrics
        ttm_fair = round(trailing_eps * avg_per, 2) if (trailing_eps and trailing_eps > 0 and avg_per) else None
        ttm_disp = (
            round(((latest_close - ttm_fair) / ttm_fair) * 100.0, 2)
            if (ttm_fair and ttm_fair > 0)
            else None
        )

        fwd_fair = round(forward_eps * avg_per, 2) if (forward_eps and forward_eps > 0 and avg_per) else None
        fwd_upper = round(forward_eps * high_per, 2) if (forward_eps and forward_eps > 0 and high_per) else None
        fwd_lower = round(forward_eps * low_per, 2) if (forward_eps and forward_eps > 0 and low_per) else None
        fwd_disp = (
            round(((latest_close - fwd_fair) / fwd_fair) * 100.0, 2)
            if (fwd_fair and fwd_fair > 0)
            else None
        )

        primary_disp = fwd_disp if fwd_disp is not None else ttm_disp
        metric_basis = "12M Forward PER" if fwd_disp is not None else ("TTM PER" if ttm_disp is not None else "N/A")

        market_cap = safe_float(info.get("marketCap")) or stock.get("marketCapKRW")
        sector = info.get("sector") or info.get("industry") or "기타"

        meta = {
            "code": code,
            "ticker": ticker_str,
            "name": stock["name"],
            "market": stock["market"],
            "rank": stock["rank"],
            "sector": sector,
            "price": round(latest_close, 2),
            "changePct": round(change_pct, 2),
            "marketCap": int(market_cap) if market_cap else None,
            "trailingPer": round(trailing_per, 2) if trailing_per else None,
            "forwardPer": round(forward_per, 2) if forward_per else None,
            "trailingEps": round(trailing_eps, 2) if trailing_eps else None,
            "forwardEps": round(forward_eps, 2) if forward_eps else None,
            "pbr": round(pbr, 2) if pbr else None,
            "roe": round(roe, 2) if roe is not None else None,
            "avgPer": round(avg_per, 2) if avg_per else None,
            "lowPer": round(low_per, 2) if low_per else None,
            "highPer": round(high_per, 2) if high_per else None,
            "fairPrice": ttm_fair,
            "fwdFairPrice": fwd_fair,
            "disparityPct": ttm_disp,
            "fwdDisparityPct": fwd_disp,
            "primaryDisparityPct": primary_disp,
            "metricBasis": metric_basis,
            "perPercentile": per_percentile,
            "status": classify_status(primary_disp),
            "lastDate": candles[-1]["time"],
        }

        detail = {
            "meta": meta,
            "candles": candles,
            "bands": bands,
            "forwardProjection": (
                {
                    "fair": fwd_fair,
                    "upper": fwd_upper,
                    "lower": fwd_lower,
                    "forwardEps": round(forward_eps, 2) if forward_eps else None,
                    "forwardPer": round(forward_per, 2) if forward_per else None,
                    "disparity": fwd_disp,
                }
                if fwd_fair is not None
                else None
            ),
        }

        return detail
    except Exception as exc:
        print(f"  [WARN] {ticker_str} ({stock['name']}): {exc}", file=sys.stderr)
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch KOSPI/KOSDAQ Top 50 valuation data.")
    parser.add_argument("--limit", type=int, default=50, help="Top N stocks per market (default: 50)")
    parser.add_argument("--period", type=str, default="3y", help="History period for yfinance (default: 3y)")
    parser.add_argument("--workers", type=int, default=6, help="Concurrent download workers (default: 6)")
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    STOCKS_DIR.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    print(f"[1/3] Fetching Top {args.limit} market-cap lists for KOSPI & KOSDAQ...")
    kospi = fetch_top_market_cap("KOSPI", limit=args.limit)
    kosdaq = fetch_top_market_cap("KOSDAQ", limit=args.limit)
    universe = kospi + kosdaq
    print(f"      Found {len(kospi)} KOSPI + {len(kosdaq)} KOSDAQ = {len(universe)} stocks.")

    if not universe:
        print("[ERROR] Failed to fetch stock universe.", file=sys.stderr)
        return 1

    print(f"[2/3] Downloading {args.period} price history & computing PER bands (workers={args.workers})...")
    summaries: list[dict[str, Any]] = []
    completed = 0

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(process_stock, s, args.period): s for s in universe}
        for fut in as_completed(futures):
            completed += 1
            res = fut.result()
            if res is not None:
                meta = res["meta"]
                summaries.append(meta)
                out_path = STOCKS_DIR / f"{meta['code']}.json"
                out_path.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
            if completed % 10 == 0 or completed == len(universe):
                print(f"      Progress: {completed}/{len(universe)} (saved: {len(summaries)})")

    # Sort summaries by market (KOSPI first) then rank
    summaries.sort(key=lambda x: (0 if x["market"] == "KOSPI" else 1, x["rank"]))

    index_payload = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "period": args.period,
        "counts": {
            "total": len(summaries),
            "KOSPI": sum(1 for s in summaries if s["market"] == "KOSPI"),
            "KOSDAQ": sum(1 for s in summaries if s["market"] == "KOSDAQ"),
            "withForwardPer": sum(1 for s in summaries if s["fwdDisparityPct"] is not None),
        },
        "stocks": summaries,
    }
    (DATA_DIR / "index.json").write_text(
        json.dumps(index_payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    elapsed = time.time() - t0
    print(
        f"[3/3] Done in {elapsed:.1f}s. Saved {len(summaries)} stocks "
        f"(Forward PER available: {index_payload['counts']['withForwardPer']})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
