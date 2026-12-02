#!/usr/bin/env python3
"""
Global Valuation Data Collector (KOSPI 50, KOSDAQ 50, NASDAQ 50, DOW 30).

Fetches top stocks across Korean and US markets, downloads 3-year daily OHLCV
prices and fundamental EPS/BPS/PER/PBR metrics via yfinance, computes historical
PER and PBR valuation bands + valuation disparity (%), and writes static JSON
files for the web MVP.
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

# Dow Jones Industrial Average 30 constituents
DOW_30: list[tuple[str, str]] = [
    ("AAPL", "Apple"),
    ("AMGN", "Amgen"),
    ("AMZN", "Amazon"),
    ("AXP", "American Express"),
    ("BA", "Boeing"),
    ("CAT", "Caterpillar"),
    ("CRM", "Salesforce"),
    ("CSCO", "Cisco Systems"),
    ("CVX", "Chevron"),
    ("DIS", "Walt Disney"),
    ("GS", "Goldman Sachs"),
    ("HD", "Home Depot"),
    ("HON", "Honeywell"),
    ("IBM", "IBM"),
    ("JNJ", "Johnson & Johnson"),
    ("JPM", "JPMorgan Chase"),
    ("KO", "Coca-Cola"),
    ("MCD", "McDonald's"),
    ("MMM", "3M"),
    ("MRK", "Merck & Co."),
    ("MSFT", "Microsoft"),
    ("NKE", "Nike"),
    ("NVDA", "NVIDIA"),
    ("PG", "Procter & Gamble"),
    ("SHW", "Sherwin-Williams"),
    ("TRV", "Travelers"),
    ("UNH", "UnitedHealth"),
    ("V", "Visa"),
    ("VZ", "Verizon"),
    ("WMT", "Walmart"),
]

# Top NASDAQ-100 / mega-cap leaders (including SpaceX IPO)
NASDAQ_50: list[tuple[str, str]] = [
    ("SPCX", "SpaceX"),
    ("NVDA", "NVIDIA"),
    ("AAPL", "Apple"),
    ("MSFT", "Microsoft"),
    ("AMZN", "Amazon"),
    ("GOOGL", "Alphabet"),
    ("META", "Meta Platforms"),
    ("AVGO", "Broadcom"),
    ("TSLA", "Tesla"),
    ("COST", "Costco"),
    ("NFLX", "Netflix"),
    ("ASML", "ASML Holding"),
    ("AMD", "AMD"),
    ("PEP", "PepsiCo"),
    ("LIN", "Linde"),
    ("CSCO", "Cisco Systems"),
    ("TMUS", "T-Mobile US"),
    ("ADBE", "Adobe"),
    ("QCOM", "Qualcomm"),
    ("TXN", "Texas Instruments"),
    ("INTU", "Intuit"),
    ("AMGN", "Amgen"),
    ("ISRG", "Intuitive Surgical"),
    ("AMAT", "Applied Materials"),
    ("BKNG", "Booking Holdings"),
    ("HON", "Honeywell"),
    ("VRTX", "Vertex Pharma"),
    ("PANW", "Palo Alto Networks"),
    ("ADP", "ADP"),
    ("GILD", "Gilead Sciences"),
    ("MU", "Micron Technology"),
    ("ADI", "Analog Devices"),
    ("LRCX", "Lam Research"),
    ("KLAC", "KLA Corp"),
    ("MELI", "MercadoLibre"),
    ("SNPS", "Synopsys"),
    ("CDNS", "Cadence Design"),
    ("CRWD", "CrowdStrike"),
    ("MAR", "Marriott Intl"),
    ("PYPL", "PayPal"),
    ("ORLY", "O'Reilly Auto"),
    ("CTAS", "Cintas"),
    ("CSX", "CSX Corp"),
    ("REGN", "Regeneron"),
    ("MRVL", "Marvell Tech"),
    ("FTNT", "Fortinet"),
    ("NXPI", "NXP Semi"),
    ("ABNB", "Airbnb"),
    ("PDD", "PDD Holdings"),
    ("PLTR", "Palantir"),
    ("APP", "AppLovin"),
]

# Additional custom watchlist stocks (always included alongside top market-cap lists)
CUSTOM_STOCKS: list[tuple[str, str, str]] = [
    # (code, name, market)
    ("011070", "LG이노텍", "KOSPI"),
    ("011790", "SKC", "KOSPI"),
    ("272210", "한화시스템", "KOSPI"),
    ("064350", "현대로템", "KOSPI"),
    ("079550", "LIG넥스원", "KOSPI"),
    ("009830", "한화솔루션", "KOSPI"),
    ("003230", "삼양식품", "KOSPI"),
    ("278470", "에이피알", "KOSPI"),
    ("071050", "한국금융지주", "KOSPI"),
    ("003670", "포스코퓨처엠", "KOSPI"),
    ("088980", "맥쿼리인프라", "KOSPI"),
    ("121600", "나노신소재", "KOSDAQ"),
    ("403870", "HPSP", "KOSDAQ"),
    ("319400", "현대무벡스", "KOSDAQ"),
    ("MRNA", "Moderna", "NASDAQ"),
    ("AVAV", "AeroVironment", "NASDAQ"),
    ("SNDK", "SanDisk", "NASDAQ"),
    ("WDC", "Western Digital", "NASDAQ"),
    ("TEM", "Tempus AI", "NASDAQ"),
    ("RXRX", "Recursion Pharma", "NASDAQ"),
    ("ANT", "Anthropic", "NASDAQ"),
    ("PFE", "Pfizer", "NYSE"),
    ("MO", "Altria Group", "NYSE"),
    ("GLW", "Corning", "NYSE"),
    ("STZ", "Constellation Brands", "NYSE"),
    ("GEV", "GE Vernova", "NYSE"),
    ("LLY", "Eli Lilly", "NYSE"),
]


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


def fetch_kr_top_market_cap(market: str, limit: int = 50) -> list[dict[str, Any]]:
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
                "markets": [market],
                "currency": "KRW",
                "rank": len(stocks) + 1,
                "fallbackPrice": price,
                "fallbackChangePct": change_pct,
                "fallbackMarketCap": int(mcap_100m * 1e8) if mcap_100m else None,
            }
        )
        if len(stocks) >= limit:
            break

    return stocks


def build_us_universe(nasdaq_limit: int = 50) -> list[dict[str, Any]]:
    """Build deduplicated NASDAQ + DOW stock universe with multi-market membership."""
    by_code: dict[str, dict[str, Any]] = {}

    for idx, (sym, name) in enumerate(NASDAQ_50[:nasdaq_limit], start=1):
        by_code[sym] = {
            "code": sym,
            "ticker": sym,
            "name": name,
            "market": "NASDAQ",
            "markets": ["NASDAQ"],
            "currency": "USD",
            "rank": idx,
            "fallbackPrice": None,
            "fallbackChangePct": None,
            "fallbackMarketCap": None,
        }

    for idx, (sym, name) in enumerate(DOW_30, start=1):
        if sym in by_code:
            by_code[sym]["markets"].append("DOW")
        else:
            by_code[sym] = {
                "code": sym,
                "ticker": sym,
                "name": name,
                "market": "DOW",
                "markets": ["DOW"],
                "currency": "USD",
                "rank": idx,
                "fallbackPrice": None,
                "fallbackChangePct": None,
                "fallbackMarketCap": None,
            }

    return list(by_code.values())


def build_custom_entries(existing_codes: set[str]) -> list[dict[str, Any]]:
    """Build stock entries for CUSTOM_STOCKS not already in the top-N universe."""
    entries: list[dict[str, Any]] = []
    for idx, (code, name, market) in enumerate(CUSTOM_STOCKS, start=51):
        if code in existing_codes:
            continue
        is_kr = market in ("KOSPI", "KOSDAQ")
        ticker = f"{code}.KS" if market == "KOSPI" else (f"{code}.KQ" if market == "KOSDAQ" else code)
        entries.append(
            {
                "code": code,
                "ticker": ticker,
                "name": name,
                "market": market,
                "markets": [market],
                "currency": "KRW" if is_kr else "USD",
                "rank": idx,
                "fallbackPrice": None,
                "fallbackChangePct": None,
                "fallbackMarketCap": None,
            }
        )
    return entries


def _get_row(df: pd.DataFrame | None, candidates: list[str]) -> pd.Series | None:
    if df is None or df.empty:
        return None
    for key in candidates:
        if key in df.index:
            return df.loc[key]
    return None


def extract_eps_series(ticker_obj: yf.Ticker, info: dict[str, Any]) -> pd.Series:
    """Build a time-indexed historical TTM EPS series from quarterly & annual statements."""
    points: dict[pd.Timestamp, float] = {}
    share_keys = ["Ordinary Shares Number", "Share Issued"]
    fallback_shares = safe_float(info.get("sharesOutstanding"))

    def _build_share_lookup(bs: pd.DataFrame | None) -> dict[pd.Timestamp, float]:
        lookup: dict[pd.Timestamp, float] = {}
        if bs is None or bs.empty:
            return lookup
        sh_row = _get_row(bs, share_keys)
        if sh_row is None:
            return lookup
        for dt, val in sh_row.items():
            s_v = safe_float(val)
            if s_v and s_v > 0:
                lookup[pd.Timestamp(dt).tz_localize(None)] = s_v
        return lookup

    def _resolve_shares(dt_norm: pd.Timestamp, sh_row: pd.Series | None, bs_lookup: dict[pd.Timestamp, float]) -> float | None:
        if sh_row is not None:
            for raw_dt, val in sh_row.items():
                if pd.Timestamp(raw_dt).tz_localize(None) == dt_norm:
                    s_v = safe_float(val)
                    if s_v and s_v > 0:
                        return s_v
        if dt_norm in bs_lookup:
            return bs_lookup[dt_norm]
        if bs_lookup:
            nearest = min(bs_lookup.keys(), key=lambda k: abs((k - dt_norm).days))
            if abs((nearest - dt_norm).days) <= 120:
                return bs_lookup[nearest]
        return fallback_shares

    try:
        annual = ticker_obj.income_stmt
        annual_bs_shares = _build_share_lookup(getattr(ticker_obj, "balance_sheet", None))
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
                if ni is not None:
                    for dt in ni.index:
                        dt_norm = pd.Timestamp(dt).tz_localize(None)
                        n_v = safe_float(ni.get(dt))
                        s_v = _resolve_shares(dt_norm, sh, annual_bs_shares)
                        if n_v is not None and s_v and s_v > 0:
                            points[dt_norm] = n_v / s_v
    except Exception:
        pass

    try:
        q_stmt = ticker_obj.quarterly_income_stmt
        q_bs_shares = _build_share_lookup(getattr(ticker_obj, "quarterly_balance_sheet", None))
        if not q_bs_shares:
            q_bs_shares = _build_share_lookup(getattr(ticker_obj, "balance_sheet", None))
        if q_stmt is not None and not q_stmt.empty:
            q_eps = _get_row(q_stmt, ["Diluted EPS", "Basic EPS"])
            if q_eps is None:
                q_ni = _get_row(q_stmt, ["Net Income", "Net Income Common Stockholders"])
                q_sh = _get_row(q_stmt, ["Diluted Average Shares", "Basic Average Shares"])
                if q_ni is not None:
                    q_vals = {}
                    for dt in q_ni.index:
                        dt_norm = pd.Timestamp(dt).tz_localize(None)
                        n_v = safe_float(q_ni.get(dt))
                        s_v = _resolve_shares(dt_norm, q_sh, q_bs_shares)
                        if n_v is not None and s_v and s_v > 0:
                            q_vals[dt_norm] = n_v / s_v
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

    trailing_eps = safe_float(info.get("trailingEps"))
    if trailing_eps is not None:
        points[pd.Timestamp.now().normalize()] = trailing_eps

    if not points:
        return pd.Series(dtype=float)

    series = pd.Series(points).sort_index()
    return series[~series.index.duplicated(keep="last")]


def extract_bps_series(ticker_obj: yf.Ticker, info: dict[str, Any]) -> pd.Series:
    """Build a time-indexed historical BPS (Book Value Per Share) series from balance sheets."""
    points: dict[pd.Timestamp, float] = {}
    equity_keys = [
        "Common Stock Equity",
        "Stockholders Equity",
        "Total Equity Gross Minority Interest",
    ]
    share_keys = ["Ordinary Shares Number", "Share Issued"]

    for attr in ("balance_sheet", "quarterly_balance_sheet"):
        try:
            bs = getattr(ticker_obj, attr, None)
            if bs is None or bs.empty:
                continue
            eq_row = _get_row(bs, equity_keys)
            sh_row = _get_row(bs, share_keys)
            if eq_row is None or sh_row is None:
                continue
            for dt in eq_row.index:
                e_v = safe_float(eq_row.get(dt))
                s_v = safe_float(sh_row.get(dt))
                if e_v is not None and s_v and s_v > 0:
                    points[pd.Timestamp(dt).tz_localize(None)] = e_v / s_v
        except Exception:
            pass

    book_val = safe_float(info.get("bookValue"))
    if book_val is not None and book_val > 0:
        points[pd.Timestamp.now().normalize()] = book_val

    if not points:
        return pd.Series(dtype=float)

    series = pd.Series(points).sort_index()
    return series[~series.index.duplicated(keep="last")]


def extract_profitability_trend(ticker_obj: yf.Ticker, info: dict[str, Any]) -> dict[str, Any]:
    """Extract annual & quarterly Operating Margin (%) and annual ROE (%) trends."""
    annual_hist: list[dict[str, Any]] = []
    quarterly_hist: list[dict[str, Any]] = []

    rev_keys = ["Total Revenue", "Operating Revenue"]
    op_keys = ["Operating Income", "Total Operating Income As Reported", "EBIT"]
    ni_keys = ["Net Income", "Net Income Common Stockholders"]
    eq_keys = ["Common Stock Equity", "Stockholders Equity", "Total Equity Gross Minority Interest"]

    try:
        inc = ticker_obj.income_stmt
        bs = ticker_obj.balance_sheet
        if inc is not None and not inc.empty:
            rev_row = _get_row(inc, rev_keys)
            op_row = _get_row(inc, op_keys)
            ni_row = _get_row(inc, ni_keys)
            eq_row = _get_row(bs, eq_keys) if (bs is not None and not bs.empty) else None

            cols = sorted(list(inc.columns))[-4:]
            for dt in cols:
                rev = safe_float(rev_row.get(dt)) if rev_row is not None else None
                op = safe_float(op_row.get(dt)) if op_row is not None else None
                ni = safe_float(ni_row.get(dt)) if ni_row is not None else None
                eq = safe_float(eq_row.get(dt)) if (eq_row is not None and dt in eq_row.index) else None

                op_margin = round((op / rev) * 100.0, 2) if (op is not None and rev and rev > 0) else None
                roe_val = round((ni / eq) * 100.0, 2) if (ni is not None and eq and eq > 0) else None
                if op_margin is not None or roe_val is not None:
                    annual_hist.append(
                        {
                            "period": pd.Timestamp(dt).strftime("%Y"),
                            "opMargin": op_margin,
                            "roe": roe_val,
                        }
                    )
    except Exception:
        pass

    try:
        q_inc = ticker_obj.quarterly_income_stmt
        q_bs = ticker_obj.quarterly_balance_sheet
        if q_inc is not None and not q_inc.empty:
            rev_row = _get_row(q_inc, rev_keys)
            op_row = _get_row(q_inc, op_keys)
            ni_row = _get_row(q_inc, ni_keys)
            eq_row = _get_row(q_bs, eq_keys) if (q_bs is not None and not q_bs.empty) else None
            cols = sorted(list(q_inc.columns))[-4:]
            for dt in cols:
                rev = safe_float(rev_row.get(dt)) if rev_row is not None else None
                op = safe_float(op_row.get(dt)) if op_row is not None else None
                ni = safe_float(ni_row.get(dt)) if ni_row is not None else None
                eq = safe_float(eq_row.get(dt)) if (eq_row is not None and dt in eq_row.index) else None
                op_margin = round((op / rev) * 100.0, 2) if (op is not None and rev and rev > 0) else None
                q_roe = round((ni * 4.0 / eq) * 100.0, 2) if (ni is not None and eq and eq > 0) else None
                if op_margin is not None or q_roe is not None:
                    ts = pd.Timestamp(dt)
                    q_num = (ts.month - 1) // 3 + 1
                    quarterly_hist.append(
                        {
                            "period": f"{ts.year}-Q{q_num}",
                            "opMargin": op_margin,
                            "roe": q_roe,
                        }
                    )
    except Exception:
        pass

    # Latest metrics & period-over-period deltas (%p)
    info_op_margin = safe_float(info.get("operatingMargins"))
    if info_op_margin is not None:
        info_op_margin = round(info_op_margin * 100.0, 2)
    info_roe = safe_float(info.get("returnOnEquity"))
    if info_roe is not None:
        info_roe = round(info_roe * 100.0, 2)

    valid_om = [x["opMargin"] for x in annual_hist if x["opMargin"] is not None]
    valid_roe = [x["roe"] for x in annual_hist if x["roe"] is not None]

    latest_om = valid_om[-1] if valid_om else info_op_margin
    om_chg = round(valid_om[-1] - valid_om[-2], 2) if len(valid_om) >= 2 else None
    latest_roe = valid_roe[-1] if valid_roe else info_roe
    roe_chg = round(valid_roe[-1] - valid_roe[-2], 2) if len(valid_roe) >= 2 else None

    return {
        "latestOpMargin": latest_om,
        "opMarginChange": om_chg,
        "latestRoe": latest_roe,
        "roeChange": roe_chg,
        "annual": annual_hist,
        "quarterly": quarterly_hist,
    }


def extract_guidance_revisions(ticker_obj: yf.Ticker) -> dict[str, Any] | None:
    """Extract analyst EPS estimate trend & 30-day up/down revision counts (0y and +1y)."""
    try:
        trend = ticker_obj.eps_trend
    except Exception:
        trend = None
    try:
        revs = ticker_obj.eps_revisions
    except Exception:
        revs = None

    if (trend is None or trend.empty) and (revs is None or revs.empty):
        return None

    periods_out: dict[str, Any] = {}
    for p_key in ("0y", "+1y"):
        entry: dict[str, Any] = {}
        if trend is not None and not trend.empty and p_key in trend.index:
            row = trend.loc[p_key]
            cur = safe_float(row.get("current"))
            d30 = safe_float(row.get("30daysAgo"))
            d90 = safe_float(row.get("90daysAgo"))
            entry["current"] = round(cur, 2) if cur is not None else None
            entry["d30"] = round(d30, 2) if d30 is not None else None
            entry["d90"] = round(d90, 2) if d90 is not None else None
            entry["chg30dPct"] = (
                round(((cur - d30) / abs(d30)) * 100.0, 2) if (cur is not None and d30 and abs(d30) > 1e-6) else None
            )
            entry["chg90dPct"] = (
                round(((cur - d90) / abs(d90)) * 100.0, 2) if (cur is not None and d90 and abs(d90) > 1e-6) else None
            )
        if revs is not None and not revs.empty and p_key in revs.index:
            rrow = revs.loc[p_key]
            up30 = safe_float(rrow.get("upLast30days"))
            dn30 = safe_float(rrow.get("downLast30days"))
            up7 = safe_float(rrow.get("upLast7days"))
            dn7 = safe_float(rrow.get("downLast7Days"))
            entry["up30d"] = int(up30) if up30 is not None else 0
            entry["down30d"] = int(dn30) if dn30 is not None else 0
            entry["up7d"] = int(up7) if up7 is not None else 0
            entry["down7d"] = int(dn7) if dn7 is not None else 0
        if entry:
            periods_out[p_key] = entry

    if not periods_out:
        return None

    # Primary direction based on +1y (next year forward), fallback to 0y
    primary = periods_out.get("+1y") or periods_out.get("0y") or {}
    chg90 = primary.get("chg90dPct")
    chg30 = primary.get("chg30dPct")
    up30 = primary.get("up30d", 0)
    dn30 = primary.get("down30d", 0)

    direction = "flat"
    if (chg90 is not None and chg90 >= 2.0) or (chg30 is not None and chg30 >= 1.5) or (up30 > dn30 and up30 >= 2):
        direction = "up"
    elif (chg90 is not None and chg90 <= -2.0) or (chg30 is not None and chg30 <= -1.5) or (dn30 > up30 and dn30 >= 2):
        direction = "down"

    return {
        "direction": direction,
        "primaryPeriod": "+1y" if "+1y" in periods_out else "0y",
        "chg30dPct": chg30,
        "chg90dPct": chg90,
        "up30d": up30,
        "down30d": dn30,
        "periods": periods_out,
    }


def extract_ir_info(ticker_obj: yf.Ticker, info: dict[str, Any]) -> dict[str, Any]:
    """Extract official company IR/website URLs and next scheduled earnings date."""
    ir_url = info.get("irWebsite")
    web_url = info.get("website")
    next_earnings = None
    try:
        cal = ticker_obj.calendar
        if isinstance(cal, dict):
            ed = cal.get("Earnings Date")
            if isinstance(ed, list) and ed:
                next_earnings = str(ed[0])[:10]
            elif ed is not None:
                next_earnings = str(ed)[:10]
    except Exception:
        pass
    return {
        "irWebsite": ir_url if isinstance(ir_url, str) and ir_url.startswith("http") else None,
        "website": web_url if isinstance(web_url, str) and web_url.startswith("http") else None,
        "nextEarningsDate": next_earnings,
    }


def classify_status(disparity: float | None) -> str:
    if disparity is None:
        return "n/a"
    if disparity <= -15.0:
        return "undervalued"
    if disparity >= 15.0:
        return "overvalued"
    return "fair"


def compute_multiple_bands(
    closes: pd.Series,
    fundamental_points: pd.Series,
    min_mult: float,
    max_mult: float,
    current_mult_fallback: float | None,
) -> tuple[pd.Series, pd.Series, float | None, float | None, float | None]:
    """Interpolate fundamental per-share metric onto trading days & compute median/20%/80% multiples."""
    daily_fund = pd.Series(index=closes.index, dtype=float)
    if not fundamental_points.empty:
        combined_idx = closes.index.union(fundamental_points.index).sort_values()
        reindexed = fundamental_points.reindex(combined_idx).interpolate(method="time").bfill().ffill()
        daily_fund = reindexed.reindex(closes.index)

    daily_mult = pd.Series(index=closes.index, dtype=float)
    valid_mask = (daily_fund > 0) & (closes > 0)
    raw_mult = closes.loc[valid_mask] / daily_fund.loc[valid_mask]
    reasonable = raw_mult[(raw_mult > min_mult) & (raw_mult < max_mult)]
    daily_mult.loc[reasonable.index] = reasonable

    avg_m = low_m = high_m = None
    if len(reasonable) >= 20:
        avg_m = float(np.median(reasonable))
        low_m = float(np.percentile(reasonable, 20))
        high_m = float(np.percentile(reasonable, 80))
        if high_m - low_m < avg_m * 0.12:
            low_m = avg_m * 0.85
            high_m = avg_m * 1.15
    elif current_mult_fallback and min_mult < current_mult_fallback < max_mult:
        avg_m = float(current_mult_fallback)
        low_m = avg_m * 0.8
        high_m = avg_m * 1.2

    return daily_fund, daily_mult, avg_m, low_m, high_m


def process_stock(stock: dict[str, Any], period: str = "3y") -> dict[str, Any] | None:
    """Download price history & fundamentals for one stock and compute PER + PBR bands."""
    ticker_str = stock["ticker"]
    code = stock["code"]

    try:
        tk = yf.Ticker(ticker_str)
        hist = tk.history(period=period, interval="1d", auto_adjust=False)
        if hist is None or hist.empty or len(hist) < 3:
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
            else (stock.get("fallbackChangePct") or 0.0)
        )

        # Fundamentals (PER / EPS)
        trailing_eps = safe_float(info.get("trailingEps"))
        forward_eps = safe_float(info.get("forwardEps"))
        trailing_per = safe_float(info.get("trailingPE"))
        forward_per = safe_float(info.get("forwardPE"))

        # Fundamentals (PBR / BPS / ROE)
        pbr = safe_float(info.get("priceToBook"))
        bps = safe_float(info.get("bookValue"))
        roe = safe_float(info.get("returnOnEquity"))
        if roe is not None:
            roe = round(roe * 100.0, 2)

        if trailing_eps is None and trailing_per and trailing_per > 0:
            trailing_eps = latest_close / trailing_per
        if trailing_per is None and trailing_eps and trailing_eps > 0:
            trailing_per = latest_close / trailing_eps
        if forward_eps is None and forward_per and forward_per > 0:
            forward_eps = latest_close / forward_per
        if forward_per is None and forward_eps and forward_eps > 0:
            forward_per = latest_close / forward_eps
        if bps is None and pbr and pbr > 0:
            bps = latest_close / pbr
        if pbr is None and bps and bps > 0:
            pbr = latest_close / bps

        # 1. PER Bands
        eps_points = extract_eps_series(tk, info)
        if eps_points.empty and trailing_eps is not None:
            eps_points = pd.Series({hist.index[-1]: trailing_eps})
        if trailing_eps is None and not eps_points.empty:
            latest_stmt_eps = safe_float(eps_points.iloc[-1])
            if latest_stmt_eps is not None:
                trailing_eps = latest_stmt_eps
                if trailing_per is None and trailing_eps > 0:
                    trailing_per = latest_close / trailing_eps

        daily_eps, daily_per, avg_per, low_per, high_per = compute_multiple_bands(
            hist["Close"], eps_points, 1.0, 150.0, trailing_per
        )

        per_percentile = None
        valid_per = daily_per.dropna()
        if len(valid_per) >= 20:
            ref_per_now = forward_per if (forward_per and 0 < forward_per < 200) else trailing_per
            if ref_per_now is not None:
                per_percentile = round(float((valid_per <= ref_per_now).mean() * 100.0), 1)

        # 2. PBR Bands
        bps_points = extract_bps_series(tk, info)
        if bps_points.empty and bps is not None and bps > 0:
            bps_points = pd.Series({hist.index[-1]: bps})
        if bps is None and not bps_points.empty:
            latest_stmt_bps = safe_float(bps_points.iloc[-1])
            if latest_stmt_bps is not None and latest_stmt_bps > 0:
                bps = latest_stmt_bps
                if pbr is None:
                    pbr = latest_close / bps

        daily_bps, daily_pbr, avg_pbr, low_pbr, high_pbr = compute_multiple_bands(
            hist["Close"], bps_points, 0.1, 60.0, pbr
        )

        pbr_percentile = None
        valid_pbr = daily_pbr.dropna()
        if len(valid_pbr) >= 20 and pbr is not None:
            pbr_percentile = round(float((valid_pbr <= pbr).mean() * 100.0), 1)

        # Build time-series arrays
        candles: list[dict[str, Any]] = []
        bands: list[dict[str, Any]] = []
        pbr_bands: list[dict[str, Any]] = []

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

            bps_val = safe_float(daily_bps.loc[dt]) if dt in daily_bps.index else None
            pbr_val = safe_float(daily_pbr.loc[dt]) if dt in daily_pbr.index else None
            if avg_pbr and bps_val and bps_val > 0:
                pfair = round(bps_val * avg_pbr, 2)
                pupper = round(bps_val * high_pbr, 2) if high_pbr else None
                plower = round(bps_val * low_pbr, 2) if low_pbr else None
                pdisp = round(((c - pfair) / pfair) * 100.0, 2) if pfair > 0 else None
                pbr_bands.append(
                    {
                        "time": t_str,
                        "fair": pfair,
                        "upper": pupper,
                        "lower": plower,
                        "bps": round(bps_val, 2),
                        "pbr": round(pbr_val, 2) if pbr_val else None,
                        "disparity": pdisp,
                    }
                )

        # Latest summary valuation metrics
        ttm_fair = round(trailing_eps * avg_per, 2) if (trailing_eps and trailing_eps > 0 and avg_per) else None
        ttm_disp = round(((latest_close - ttm_fair) / ttm_fair) * 100.0, 2) if (ttm_fair and ttm_fair > 0) else None

        fwd_fair = round(forward_eps * avg_per, 2) if (forward_eps and forward_eps > 0 and avg_per) else None
        fwd_upper = round(forward_eps * high_per, 2) if (forward_eps and forward_eps > 0 and high_per) else None
        fwd_lower = round(forward_eps * low_per, 2) if (forward_eps and forward_eps > 0 and low_per) else None
        fwd_disp = round(((latest_close - fwd_fair) / fwd_fair) * 100.0, 2) if (fwd_fair and fwd_fair > 0) else None

        pbr_fair = round(bps * avg_pbr, 2) if (bps and bps > 0 and avg_pbr) else None
        pbr_disp = round(((latest_close - pbr_fair) / pbr_fair) * 100.0, 2) if (pbr_fair and pbr_fair > 0) else None

        primary_disp = fwd_disp if fwd_disp is not None else ttm_disp
        metric_basis = "12M Forward PER" if fwd_disp is not None else ("TTM PER" if ttm_disp is not None else "N/A")

        market_cap = safe_float(info.get("marketCap")) or stock.get("fallbackMarketCap")
        sector = info.get("sector") or info.get("industry") or "기타"
        profitability = extract_profitability_trend(tk, info)
        guidance = extract_guidance_revisions(tk)
        ir_info = extract_ir_info(tk, info)

        meta = {
            "code": code,
            "ticker": ticker_str,
            "name": stock["name"],
            "market": stock["market"],
            "markets": stock["markets"],
            "currency": stock["currency"],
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
            "bps": round(bps, 2) if bps else None,
            "roe": round(roe, 2) if roe is not None else profitability.get("latestRoe"),
            "opMargin": profitability.get("latestOpMargin"),
            "opMarginChange": profitability.get("opMarginChange"),
            "roeChange": profitability.get("roeChange"),
            "guidanceDir": guidance["direction"] if guidance else None,
            "guidanceChg90d": guidance["chg90dPct"] if guidance else None,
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
            "avgPbr": round(avg_pbr, 2) if avg_pbr else None,
            "lowPbr": round(low_pbr, 2) if low_pbr else None,
            "highPbr": round(high_pbr, 2) if high_pbr else None,
            "pbrFairPrice": pbr_fair,
            "pbrDisparityPct": pbr_disp,
            "pbrPercentile": pbr_percentile,
            "pbrStatus": classify_status(pbr_disp),
            "lastDate": candles[-1]["time"],
        }

        detail = {
            "meta": meta,
            "candles": candles,
            "bands": bands,
            "pbrBands": pbr_bands,
            "profitability": profitability,
            "guidance": guidance,
            "ir": ir_info,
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


def compute_cycle_stats(bands: list[dict[str, Any]], threshold: float = 15.0) -> dict[str, Any]:
    """
    Compute valuation mean-reversion cycle durations (calendar days):
      - overToUnder: Overvalued (>= +threshold%) -> Undervalued (<= -threshold%)
      - underToOver: Undervalued (<= -threshold%) -> Overvalued (>= +threshold%)
    """
    over_to_under: list[int] = []
    under_to_over: list[int] = []
    over_start: datetime | None = None
    under_start: datetime | None = None

    for row in bands:
        disp = row.get("disparity")
        t_str = row.get("time")
        if disp is None or not t_str:
            continue
        dt = datetime.strptime(t_str, "%Y-%m-%d")

        if disp >= threshold:
            if over_start is None:
                over_start = dt
            if under_start is not None:
                days = (dt - under_start).days
                if days > 0:
                    under_to_over.append(days)
                under_start = None
        elif disp <= -threshold:
            if under_start is None:
                under_start = dt
            if over_start is not None:
                days = (dt - over_start).days
                if days > 0:
                    over_to_under.append(days)
                over_start = None

    def _summarize(vals: list[int]) -> dict[str, Any]:
        if not vals:
            return {"count": 0, "avgDays": None, "minDays": None, "maxDays": None}
        return {
            "count": len(vals),
            "avgDays": int(round(sum(vals) / len(vals))),
            "minDays": min(vals),
            "maxDays": max(vals),
        }

    return {
        "overToUnder": _summarize(over_to_under),
        "underToOver": _summarize(under_to_over),
        "_rawOverToUnder": over_to_under,
        "_rawUnderToOver": under_to_over,
    }


def aggregate_sector_cycle_stats(
    per_by_sector: dict[str, dict[str, list[int]]],
    pbr_by_sector: dict[str, dict[str, list[int]]],
) -> dict[str, Any]:
    """Aggregate valuation transition durations per sector and overall ('ALL')."""
    all_sectors = sorted(set(per_by_sector.keys()) | set(pbr_by_sector.keys()))
    result: dict[str, Any] = {}

    def _pack(bucket: dict[str, list[int]] | None) -> dict[str, Any]:
        b = bucket or {"overToUnder": [], "underToOver": []}
        o2u = b["overToUnder"]
        u2o = b["underToOver"]
        return {
            "overToUnder": {
                "count": len(o2u),
                "avgDays": int(round(sum(o2u) / len(o2u))) if o2u else None,
            },
            "underToOver": {
                "count": len(u2o),
                "avgDays": int(round(sum(u2o) / len(u2o))) if u2o else None,
            },
        }

    for sec in all_sectors:
        result[sec] = {
            "PER": _pack(per_by_sector.get(sec)),
            "PBR": _pack(pbr_by_sector.get(sec)),
        }
    return result


def _clamp_score(val: float, low: float, high: float) -> float:
    """Linearly map val from [low, high] to [0, 100] and clamp."""
    if high == low:
        return 50.0
    score = ((val - low) / (high - low)) * 100.0
    return round(max(0.0, min(100.0, score)), 1)


def classify_sentiment(score: float) -> str:
    if score < 25:
        return "극단적 공포"
    if score < 45:
        return "공포"
    if score <= 55:
        return "중립"
    if score <= 75:
        return "탐욕"
    return "극단적 탐욕"


def build_sentiment_dataset(period: str = "3y") -> dict[str, Any] | None:
    """
    Build a 3-year daily Market Sentiment Index (0-100) from public market data:
      1) S&P 500 125-day momentum (^GSPC)
      2) Market volatility inverse (^VIX)
      3) Risk appetite (HYG / TLT 125-day relative strength)
      4) Internal valuation breadth (overvalued vs undervalued ratio across saved stocks)
    """
    try:
        print("[Sentiment] Downloading ^GSPC, ^VIX, HYG, TLT daily closes...")
        syms = ["^GSPC", "^VIX", "HYG", "TLT"]
        closes: dict[str, pd.Series] = {}
        for sym in syms:
            h = yf.Ticker(sym).history(period="4y", interval="1d", auto_adjust=False)
            if h is None or h.empty:
                continue
            h.index = pd.to_datetime(h.index).tz_localize(None)
            closes[sym] = h["Close"].dropna()

        if "^GSPC" not in closes or "^VIX" not in closes:
            print("  [WARN] Missing ^GSPC or ^VIX history; skipping sentiment.json.", file=sys.stderr)
            return None

        df = pd.DataFrame(closes).sort_index().ffill()

        # 1. S&P 500 125-day momentum disparity (%)
        sp_ma125 = df["^GSPC"].rolling(125).mean()
        df["sp_disp"] = ((df["^GSPC"] - sp_ma125) / sp_ma125) * 100.0

        # 2. HYG / TLT 125-day relative strength (%)
        if "HYG" in df.columns and "TLT" in df.columns:
            ratio = df["HYG"] / df["TLT"]
            r_ma125 = ratio.rolling(125).mean()
            df["risk_disp"] = ((ratio - r_ma125) / r_ma125) * 100.0
        else:
            df["risk_disp"] = 0.0

        # 3. Internal valuation breadth across saved stocks
        over_cnt: dict[str, int] = {}
        under_cnt: dict[str, int] = {}
        tot_cnt: dict[str, int] = {}
        for p in STOCKS_DIR.glob("*.json"):
            try:
                d = json.loads(p.read_text(encoding="utf-8"))
                for b in d.get("bands", []):
                    t = b.get("time")
                    disp = b.get("disparity")
                    if not t or disp is None:
                        continue
                    tot_cnt[t] = tot_cnt.get(t, 0) + 1
                    if disp >= 15.0:
                        over_cnt[t] = over_cnt.get(t, 0) + 1
                    elif disp <= -15.0:
                        under_cnt[t] = under_cnt.get(t, 0) + 1
            except Exception:
                continue

        # Trim to roughly last 3 years (~760 trading days) where 125-day MAs are valid
        df = df.dropna(subset=["^GSPC", "^VIX", "sp_disp"]).tail(760)
        if df.empty:
            return None

        series: list[dict[str, Any]] = []
        last_breadth_score = 50.0
        last_over_pct = 0.0
        last_under_pct = 0.0

        for dt, row in df.iterrows():
            t_str = dt.strftime("%Y-%m-%d")
            sp_disp = float(row["sp_disp"])
            vix_val = float(row["^VIX"])
            risk_disp = float(row["risk_disp"]) if not math.isnan(row["risk_disp"]) else 0.0

            mom_score = _clamp_score(sp_disp, -12.0, 12.0)
            # Lower VIX => calmer / greedier; higher VIX => fearful
            vix_score = _clamp_score(35.0 - vix_val, 0.0, 24.0)
            risk_score = _clamp_score(risk_disp, -10.0, 10.0)

            tot = tot_cnt.get(t_str, 0)
            if tot >= 20:
                ov = over_cnt.get(t_str, 0)
                un = under_cnt.get(t_str, 0)
                net = (ov - un) / tot
                last_breadth_score = _clamp_score(net, -0.5, 0.5)
                last_over_pct = round((ov / tot) * 100.0, 1)
                last_under_pct = round((un / tot) * 100.0, 1)

            composite = round((mom_score + vix_score + risk_score + last_breadth_score) / 4.0, 1)
            series.append(
                {
                    "time": t_str,
                    "composite": composite,
                    "momentum": mom_score,
                    "vixScore": vix_score,
                    "riskAppetite": risk_score,
                    "breadth": last_breadth_score,
                    "vix": round(vix_val, 2),
                    "sp500Disp": round(sp_disp, 2),
                    "riskDisp": round(risk_disp, 2),
                    "overPct": last_over_pct,
                    "underPct": last_under_pct,
                }
            )

        latest = series[-1]
        prev = series[-2] if len(series) >= 2 else latest
        payload = {
            "updatedAt": datetime.now(timezone.utc).isoformat(),
            "latest": {
                **latest,
                "label": classify_sentiment(latest["composite"]),
                "compositeChange": round(latest["composite"] - prev["composite"], 1),
                "vixChange": round(latest["vix"] - prev["vix"], 2),
            },
            "series": series,
        }
        (DATA_DIR / "sentiment.json").write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8"
        )
        print(
            f"[Sentiment] Saved {len(series)} days. Latest: {latest['composite']} "
            f"({payload['latest']['label']}), VIX={latest['vix']}."
        )
        return payload
    except Exception as exc:
        print(f"  [WARN] Failed to build sentiment dataset: {exc}", file=sys.stderr)
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch KOSPI/KOSDAQ/NASDAQ/DOW valuation data.")
    parser.add_argument("--limit", type=int, default=50, help="Top N stocks for KOSPI/KOSDAQ/NASDAQ (default: 50)")
    parser.add_argument("--period", type=str, default="3y", help="History period for yfinance (default: 3y)")
    parser.add_argument("--workers", type=int, default=8, help="Concurrent download workers (default: 8)")
    parser.add_argument(
        "--recompute-only",
        action="store_true",
        help="Recompute cycle & sector statistics from existing data/stocks/*.json without downloading",
    )
    parser.add_argument(
        "--add-missing",
        action="store_true",
        help="Download only missing CUSTOM_STOCKS, merge with existing dataset, and recompute stats",
    )
    parser.add_argument(
        "--enrich-fundamentals",
        action="store_true",
        help="Enrich all existing stocks with operating margin, ROE trends, and EPS revision guidance",
    )
    args = parser.parse_args()

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    STOCKS_DIR.mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    summaries: list[dict[str, Any]] = []
    per_by_sector: dict[str, dict[str, list[int]]] = {"ALL": {"overToUnder": [], "underToOver": []}}
    pbr_by_sector: dict[str, dict[str, list[int]]] = {"ALL": {"overToUnder": [], "underToOver": []}}

    def _record_cycles(detail: dict[str, Any]) -> None:
        meta = detail["meta"]
        sec = meta.get("sector") or "기타"
        per_c = compute_cycle_stats(detail.get("bands", []))
        pbr_c = compute_cycle_stats(detail.get("pbrBands", []))

        meta["cycleStats"] = {
            "PER": {
                "overToUnder": per_c["overToUnder"],
                "underToOver": per_c["underToOver"],
            },
            "PBR": {
                "overToUnder": pbr_c["overToUnder"],
                "underToOver": pbr_c["underToOver"],
            },
        }

        for target_sec in ("ALL", sec):
            per_by_sector.setdefault(target_sec, {"overToUnder": [], "underToOver": []})
            per_by_sector[target_sec]["overToUnder"].extend(per_c["_rawOverToUnder"])
            per_by_sector[target_sec]["underToOver"].extend(per_c["_rawUnderToOver"])
            pbr_by_sector.setdefault(target_sec, {"overToUnder": [], "underToOver": []})
            pbr_by_sector[target_sec]["overToUnder"].extend(pbr_c["_rawOverToUnder"])
            pbr_by_sector[target_sec]["underToOver"].extend(pbr_c["_rawUnderToOver"])

    if args.enrich_fundamentals:
        print(f"[1/2] Enriching profitability (OP Margin, ROE) & guidance revisions (workers={args.workers})...")
        existing_idx = json.loads((DATA_DIR / "index.json").read_text(encoding="utf-8"))
        stock_list = existing_idx.get("stocks", [])

        def _enrich_one(st: dict[str, Any]) -> dict[str, Any] | None:
            p = STOCKS_DIR / f"{st['code']}.json"
            if not p.exists():
                return None
            detail = json.loads(p.read_text(encoding="utf-8"))
            tk = yf.Ticker(detail["meta"]["ticker"])
            try:
                info = tk.info or {}
            except Exception:
                info = {}
            prof = extract_profitability_trend(tk, info)
            guid = extract_guidance_revisions(tk)
            ir_info = extract_ir_info(tk, info)
            detail["profitability"] = prof
            detail["guidance"] = guid
            detail["ir"] = ir_info
            meta = detail["meta"]
            meta["opMargin"] = prof.get("latestOpMargin")
            meta["opMarginChange"] = prof.get("opMarginChange")
            meta["roeChange"] = prof.get("roeChange")
            if meta.get("roe") is None:
                meta["roe"] = prof.get("latestRoe")
            meta["guidanceDir"] = guid["direction"] if guid else None
            meta["guidanceChg90d"] = guid["chg90dPct"] if guid else None
            _record_cycles(detail)
            p.write_text(json.dumps(detail, ensure_ascii=False), encoding="utf-8")
            return meta

        completed = 0
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futures = {pool.submit(_enrich_one, st): st for st in stock_list}
            for fut in as_completed(futures):
                completed += 1
                m = fut.result()
                if m is not None:
                    summaries.append(m)
                if completed % 25 == 0 or completed == len(stock_list):
                    print(f"      Progress: {completed}/{len(stock_list)}")
        updated_at = datetime.now(timezone.utc).isoformat()
    elif args.recompute_only or args.add_missing:
        existing_idx = json.loads((DATA_DIR / "index.json").read_text(encoding="utf-8"))
        existing_codes = {st["code"] for st in existing_idx.get("stocks", [])}

        if args.add_missing:
            missing_entries = build_custom_entries(existing_codes)
            print(f"[1/2] Downloading {len(missing_entries)} missing custom stocks...")
            with ThreadPoolExecutor(max_workers=args.workers) as pool:
                futures = {pool.submit(process_stock, s, args.period): s for s in missing_entries}
                for fut in as_completed(futures):
                    res = fut.result()
                    if res is not None:
                        _record_cycles(res)
                        meta = res["meta"]
                        out_path = STOCKS_DIR / f"{meta['code']}.json"
                        out_path.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
                        summaries.append(meta)
                        print(f"      Added: {meta['code']} ({meta['name']}, {meta['market']})")

        print("[2/2] Recomputing cycle & sector statistics across all stocks...")
        for st in existing_idx.get("stocks", []):
            p = STOCKS_DIR / f"{st['code']}.json"
            if not p.exists():
                continue
            detail = json.loads(p.read_text(encoding="utf-8"))
            detail["meta"]["rank"] = st.get("rank", detail["meta"].get("rank", 1))
            detail["meta"]["markets"] = st.get("markets", detail["meta"].get("markets", [st["market"]]))
            _record_cycles(detail)
            p.write_text(json.dumps(detail, ensure_ascii=False), encoding="utf-8")
            summaries.append(detail["meta"])

        for mkt in ("NASDAQ", "NYSE", "DOW"):
            mkt_list = [s for s in summaries if mkt in s["markets"]]
            mkt_list.sort(key=lambda x: x["marketCap"] or 0, reverse=True)
            for i, s in enumerate(mkt_list, start=1):
                if s["market"] == mkt:
                    s["rank"] = i
        updated_at = datetime.now(timezone.utc).isoformat() if args.add_missing else existing_idx.get("updatedAt", datetime.now(timezone.utc).isoformat())
    else:
        print(f"[1/3] Building universe: KOSPI {args.limit}, KOSDAQ {args.limit}, NASDAQ {args.limit}, DOW 30 + Custom...")
        kospi = fetch_kr_top_market_cap("KOSPI", limit=args.limit)
        kosdaq = fetch_kr_top_market_cap("KOSDAQ", limit=args.limit)
        us_stocks = build_us_universe(nasdaq_limit=args.limit)
        base_universe = kospi + kosdaq + us_stocks
        custom_extra = build_custom_entries({s["code"] for s in base_universe})
        universe = base_universe + custom_extra
        print(
            f"      Universe: {len(kospi)} KOSPI + {len(kosdaq)} KOSDAQ + "
            f"{len(us_stocks)} US + {len(custom_extra)} custom = {len(universe)} stocks."
        )

        if not universe:
            print("[ERROR] Failed to build stock universe.", file=sys.stderr)
            return 1

        print(f"[2/3] Downloading {args.period} price history & computing PER/PBR bands (workers={args.workers})...")
        completed = 0

        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            futures = {pool.submit(process_stock, s, args.period): s for s in universe}
            for fut in as_completed(futures):
                completed += 1
                res = fut.result()
                if res is not None:
                    _record_cycles(res)
                    meta = res["meta"]
                    summaries.append(meta)
                    out_path = STOCKS_DIR / f"{meta['code']}.json"
                    out_path.write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
                if completed % 20 == 0 or completed == len(universe):
                    print(f"      Progress: {completed}/{len(universe)} (saved: {len(summaries)})")

        # Re-rank US stocks by actual market cap within NASDAQ, NYSE and DOW
        for mkt in ("NASDAQ", "NYSE", "DOW"):
            mkt_list = [s for s in summaries if mkt in s["markets"]]
            mkt_list.sort(key=lambda x: x["marketCap"] or 0, reverse=True)
            for i, s in enumerate(mkt_list, start=1):
                if s["market"] == mkt:
                    s["rank"] = i
        updated_at = datetime.now(timezone.utc).isoformat()

    market_order = {"KOSPI": 0, "KOSDAQ": 1, "NASDAQ": 2, "NYSE": 3, "DOW": 4}
    summaries.sort(key=lambda x: (market_order.get(x["market"], 9), x["rank"]))
    sector_cycle_stats = aggregate_sector_cycle_stats(per_by_sector, pbr_by_sector)

    index_payload = {
        "updatedAt": updated_at,
        "period": args.period,
        "counts": {
            "total": len(summaries),
            "KOSPI": sum(1 for s in summaries if "KOSPI" in s["markets"]),
            "KOSDAQ": sum(1 for s in summaries if "KOSDAQ" in s["markets"]),
            "NASDAQ": sum(1 for s in summaries if "NASDAQ" in s["markets"]),
            "NYSE": sum(1 for s in summaries if "NYSE" in s["markets"]),
            "DOW": sum(1 for s in summaries if "DOW" in s["markets"]),
            "withForwardPer": sum(1 for s in summaries if s["fwdDisparityPct"] is not None),
            "withPbrBand": sum(1 for s in summaries if s["pbrDisparityPct"] is not None),
        },
        "sectorCycleStats": sector_cycle_stats,
        "stocks": summaries,
    }
    (DATA_DIR / "index.json").write_text(
        json.dumps(index_payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    build_sentiment_dataset(period=args.period)

    elapsed = time.time() - t0
    print(
        f"[Done] {elapsed:.1f}s. Saved {len(summaries)} stocks "
        f"(Fwd PER: {index_payload['counts']['withForwardPer']}, "
        f"PBR Band: {index_payload['counts']['withPbrBand']}, "
        f"Sectors: {len(sector_cycle_stats) - 1})."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
