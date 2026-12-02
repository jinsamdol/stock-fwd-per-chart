(() => {
  "use strict";

  const SECTOR_KO = {
    Technology: "기술",
    Healthcare: "헬스케어",
    "Financial Services": "금융",
    Industrials: "산업재",
    "Consumer Cyclical": "경기소비재",
    "Consumer Defensive": "필수소비재",
    "Communication Services": "통신·미디어",
    "Basic Materials": "소재",
    Energy: "에너지",
    Utilities: "유틸리티",
    "Real Estate": "부동산",
  };

  const US_NAME_KO = {
    AAPL: "애플",
    MSFT: "마이크로소프트",
    NVDA: "엔비디아",
    AMZN: "아마존",
    GOOGL: "알파벳 구글",
    META: "메타플랫폼",
    AVGO: "브로드컴",
    TSLA: "테슬라",
    NFLX: "넷플릭스",
    MCD: "맥도날드",
    MU: "마이크론테크놀로지",
    PLTR: "팔란티어테크",
    SPCX: "스페이스X",
    ANT: "앤트로픽",
    MRNA: "모더나",
    PFE: "화이자",
    AVAV: "에어로바이런먼트",
    SNDK: "샌디스크",
    WDC: "웨스턴디지털",
    TEM: "템퍼스AI",
    RXRX: "리커전파머슈티컬스",
    MO: "알트리아그룹",
    GLW: "코닝",
    STZ: "컨스털레이션브랜즈",
    GEV: "GE버노바",
    LLY: "일라이릴리",
    ASML: "ASML",
  };

  function displayStockName(s) {
    const ko = US_NAME_KO[s.code];
    if (ko && s.currency === "USD" && ko.toLowerCase() !== s.name.toLowerCase()) {
      return `${s.name} (${ko.split(" ")[0]})`;
    }
    return s.name;
  }

  function formatSectorLabel(sector) {
    if (!sector || sector === "ALL") return "전체 섹터";
    return SECTOR_KO[sector] ? `${sector} (${SECTOR_KO[sector]})` : sector;
  }

  const state = {
    index: null,
    sentiment: null,
    activeView: "stocks", // "stocks" | "sentiment"
    sentRange: "3Y",
    stocks: [],
    market: "ALL",
    sector: "ALL",
    query: "",
    sort: "disparity_asc",
    fwdOnly: false,
    bandMode: "PER", // "PER" | "PBR"
    selectedCode: null,
    currentDetail: null,
    range: "3Y",
    cache: new Map(),
  };

  let mainChart = null;
  let subChart = null;
  let candleSeries = null;
  let fairSeries = null;
  let upperSeries = null;
  let lowerSeries = null;
  let disparitySeries = null;
  let fwdPriceLine = null;
  let isSyncing = false;

  // Sentiment charts
  let sentMainChart = null;
  let sentVixChart = null;
  let sentCompSeries = null;
  let sentMomSeries = null;
  let sentVixScoreSeries = null;
  let sentRiskSeries = null;
  let sentBreadthSeries = null;
  let sentRawVixSeries = null;
  let isSentSyncing = false;
  let sentChartsReady = false;

  const $ = (id) => document.getElementById(id);

  async function fetchJson(path, versionToken = null) {
    const url = versionToken ? `${path}?v=${encodeURIComponent(versionToken)}` : path;
    const resp = await fetch(url, { cache: "no-cache" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${path}`);
    return resp.json();
  }

  function fmtPrice(v, currency = "KRW") {
    if (v == null || Number.isNaN(v)) return "-";
    if (currency === "USD") {
      const sign = v < 0 ? "-" : "";
      return `${sign}$${Math.abs(Number(v)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return `${Math.round(v).toLocaleString("ko-KR")}원`;
  }

  function fmtNum(v, suffix = "", digits = 1) {
    if (v == null || Number.isNaN(v)) return "-";
    return `${Number(v).toFixed(digits)}${suffix}`;
  }

  function fmtMarketCap(v, currency = "KRW") {
    if (!v) return "-";
    if (currency === "USD") {
      if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
      if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
      return `$${(v / 1e6).toFixed(0)}M`;
    }
    const jo = v / 1e12;
    if (jo >= 1) return `${jo.toFixed(1)}조원`;
    return `${Math.round(v / 1e8).toLocaleString("ko-KR")}억원`;
  }

  function fmtSignedPct(v) {
    if (v == null || Number.isNaN(v)) return "-";
    const sign = v > 0 ? "+" : "";
    return `${sign}${v.toFixed(1)}%`;
  }

  function fmtSignedPp(v) {
    if (v == null || Number.isNaN(v)) return "-";
    const sign = v > 0 ? "+" : "";
    return `${sign}${v.toFixed(1)}%p`;
  }

  const DECISION_MATRIX = {
    "undervalued:up": {
      action: "분할 매수 유리 구간",
      tone: "buy",
      detail: "역사적 저평가 구간에 수익성·가이던스 개선이 동반되고 있습니다. 분할 진입을 우선 검토할 구간입니다.",
    },
    "undervalued:flat": {
      action: "저평가 관망 · 분할 접근",
      tone: "buy-soft",
      detail: "밸류에이션 할인 폭은 크지만 실적 모멘텀은 보합세입니다. 반등 촉매를 살피며 천천히 분할 접근할 구간입니다.",
    },
    "undervalued:down": {
      action: "밸류 트랩 주의 · 바닥 확인",
      tone: "caution",
      detail: "주가는 싸 보이나 수익성·가이던스가 꺾이고 있습니다. 실적 하향이 멈추는 시점을 확인한 뒤 접근하는 편이 안전합니다.",
    },
    "undervalued:unknown": {
      action: "저평가 구간 · 펀더멘털 추가 확인",
      tone: "buy-soft",
      detail: "역사적 밴드 대비 저평가이나 컨센서스·수익성 추이 데이터가 부족합니다. 최근 공시 실적을 함께 확인하세요.",
    },
    "fair:up": {
      action: "보유 · 눌림목 매수 검토",
      tone: "buy-soft",
      detail: "적정 가치 부근에서 실적 기대심리가 상승하고 있습니다. 보유 유지 또는 단기 조정 시 분할 매수 참고 구간입니다.",
    },
    "fair:flat": {
      action: "중립 · 보유 관망",
      tone: "neutral",
      detail: "밸류에이션과 기대심리 모두 중립 구간입니다. 밴드 이탈이나 실적 추세 변화 전까지 관망이 유리합니다.",
    },
    "fair:down": {
      action: "보수적 관망 · 비중 점검",
      tone: "caution",
      detail: "적정가 부근이나 기대심리가 꺾이고 있습니다. 신규 매수보다 실적 추이를 살피며 보유 비중을 점검할 구간입니다.",
    },
    "fair:unknown": {
      action: "적정 가치 · 중립 관망",
      tone: "neutral",
      detail: "역사적 평균 부근이나 수익성·가이던스 추이 데이터가 부족합니다.",
    },
    "overvalued:up": {
      action: "보유 · 추세 추종 (과열 체크)",
      tone: "warn",
      detail: "고평가 구간이지만 실적 기대감이 뒷받침되고 있습니다. 추세를 따르되 하단 과열 지표(RSI·200일선)를 함께 점검하세요.",
    },
    "overvalued:flat": {
      action: "신규 추격 자제 · 일부 익절 검토",
      tone: "warn",
      detail: "밸류에이션 부담이 높고 추가 상향 모멘텀은 둔화되었습니다. 신규 추격 매수보다 분할 익절을 검토할 구간입니다.",
    },
    "overvalued:down": {
      action: "분할 익절 · 매도 경계 구간",
      tone: "sell",
      detail: "고평가 상태에서 수익성·가이던스가 꺾이고 있습니다. 밸류에이션 정상화 위험이 커 분할 익절과 리스크 관리가 필요한 구간입니다.",
    },
    "overvalued:unknown": {
      action: "고평가 경계 · 실적 확인 필요",
      tone: "warn",
      detail: "역사적 밴드 대비 고평가 구간이나 실적·가이던스 데이터가 부족합니다. 추격 매수에 유의하세요.",
    },
    "n/a": {
      action: "밸류에이션 산출 불가 · 개별 확인",
      tone: "neutral",
      detail: "적자 또는 상장 초기 등으로 역사적 밴드 산출이 어렵습니다. PBR 모드 전환이나 개별 재무 공시를 참고하세요.",
    },
  };

  function assessExpectationMomentum(meta, profitability, guidance) {
    let score = 0;
    let signals = 0;
    const reasons = [];

    const gDir = (guidance && guidance.direction) || meta.guidanceDir || null;
    if (gDir) {
      signals += 1;
      const g90 = guidance && guidance.chg90dPct != null ? guidance.chg90dPct : meta.guidanceChg90d;
      const up30 = guidance && guidance.up30d != null ? guidance.up30d : null;
      const dn30 = guidance && guidance.down30d != null ? guidance.down30d : null;
      const gSub =
        g90 != null
          ? `90일 ${fmtSignedPct(g90)}`
          : up30 != null || dn30 != null
          ? `▲${up30 || 0}/▼${dn30 || 0}`
          : "";
      if (gDir === "up") {
        score += 2;
        reasons.push({ text: `EPS 가이던스 상향 ${gSub}`.trim(), cls: "pos" });
      } else if (gDir === "down") {
        score -= 2;
        reasons.push({ text: `EPS 가이던스 하향 ${gSub}`.trim(), cls: "neg" });
      } else {
        reasons.push({ text: `EPS 가이던스 유지 ${gSub}`.trim(), cls: "" });
      }
    }

    const omChg =
      profitability && profitability.opMarginChange != null
        ? profitability.opMarginChange
        : meta.opMarginChange;
    if (omChg != null && !Number.isNaN(omChg)) {
      signals += 1;
      if (omChg >= 1.0) {
        score += 1;
        reasons.push({ text: `영업이익률 ${fmtSignedPp(omChg)}`, cls: "pos" });
      } else if (omChg <= -1.0) {
        score -= 1;
        reasons.push({ text: `영업이익률 ${fmtSignedPp(omChg)}`, cls: "neg" });
      } else {
        reasons.push({ text: `영업이익률 ${fmtSignedPp(omChg)}`, cls: "" });
      }
    }

    const roeChg =
      profitability && profitability.roeChange != null ? profitability.roeChange : meta.roeChange;
    if (roeChg != null && !Number.isNaN(roeChg)) {
      signals += 1;
      if (roeChg >= 1.5) {
        score += 1;
        reasons.push({ text: `ROE ${fmtSignedPp(roeChg)}`, cls: "pos" });
      } else if (roeChg <= -1.5) {
        score -= 1;
        reasons.push({ text: `ROE ${fmtSignedPp(roeChg)}`, cls: "neg" });
      } else {
        reasons.push({ text: `ROE ${fmtSignedPp(roeChg)}`, cls: "" });
      }
    }

    if (signals === 0) {
      return {
        dir: "unknown",
        label: "기대심리 근거 부족",
        arrow: "·",
        cls: "disp-na",
        reasons: [{ text: "가이던스·연간 수익성 변화 데이터 없음", cls: "" }],
      };
    }
    if (score >= 1) {
      return { dir: "up", label: "기대심리 상승 ▲", arrow: "▲", cls: "disp-under", reasons };
    }
    if (score <= -1) {
      return { dir: "down", label: "기대심리 꺾임 ▼", arrow: "▼", cls: "disp-over", reasons };
    }
    return { dir: "flat", label: "기대심리 유지 ━", arrow: "━", cls: "disp-fair", reasons };
  }

  function statusInfo(status) {
    if (status === "undervalued") return { text: "저평가 구간", cls: "disp-under" };
    if (status === "overvalued") return { text: "고평가 구간", cls: "disp-over" };
    if (status === "fair") return { text: "적정 가치 구간", cls: "disp-fair" };
    return { text: "산출 불가", cls: "disp-na" };
  }

  function getActiveDisparity(stock) {
    if (state.bandMode === "PBR") return stock.pbrDisparityPct;
    return stock.primaryDisparityPct;
  }

  function getActiveStatus(stock) {
    if (state.bandMode === "PBR") return stock.pbrStatus || "n/a";
    return stock.status || "n/a";
  }

  function initCharts() {
    const commonLayout = {
      background: { type: "solid", color: "#121826" },
      textColor: "#8b9bb4",
    };
    const commonGrid = {
      vertLines: { color: "rgba(37, 48, 71, 0.55)" },
      horzLines: { color: "rgba(37, 48, 71, 0.55)" },
    };

    mainChart = LightweightCharts.createChart($("mainChart"), {
      layout: commonLayout,
      grid: commonGrid,
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#253047" },
      timeScale: { borderColor: "#253047", timeVisible: false },
    });

    candleSeries = mainChart.addCandlestickSeries({
      upColor: "#ef4444",
      downColor: "#3b82f6",
      borderVisible: false,
      wickUpColor: "#ef4444",
      wickDownColor: "#3b82f6",
    });

    upperSeries = mainChart.addLineSeries({
      color: "rgba(244, 63, 94, 0.8)",
      lineWidth: 1.5,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    fairSeries = mainChart.addLineSeries({
      color: "#f59e0b",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
      title: "적정가(중앙)",
    });

    lowerSeries = mainChart.addLineSeries({
      color: "rgba(16, 185, 129, 0.85)",
      lineWidth: 1.5,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    subChart = LightweightCharts.createChart($("subChart"), {
      layout: commonLayout,
      grid: commonGrid,
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#253047" },
      timeScale: { borderColor: "#253047", timeVisible: false },
      localization: {
        priceFormatter: (p) => `${p > 0 ? "+" : ""}${p.toFixed(1)}%`,
      },
    });

    disparitySeries = subChart.addBaselineSeries({
      baseValue: { type: "price", price: 0 },
      topLineColor: "#f43f5e",
      topFillColor1: "rgba(244, 63, 94, 0.28)",
      topFillColor2: "rgba(244, 63, 94, 0.03)",
      bottomLineColor: "#10b981",
      bottomFillColor1: "rgba(16, 185, 129, 0.03)",
      bottomFillColor2: "rgba(16, 185, 129, 0.30)",
      lineWidth: 2,
      priceLineVisible: false,
    });

    mainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (isSyncing || !range) return;
      isSyncing = true;
      subChart.timeScale().setVisibleLogicalRange(range);
      isSyncing = false;
    });

    subChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (isSyncing || !range) return;
      isSyncing = true;
      mainChart.timeScale().setVisibleLogicalRange(range);
      isSyncing = false;
    });

    mainChart.subscribeCrosshairMove((param) => {
      if (!param || !param.time || !state.currentDetail) return;
      const t = param.time;
      const cur = state.currentDetail.meta.currency || "KRW";
      const c = param.seriesData.get(candleSeries);
      const isPbr = state.bandMode === "PBR";
      const bandMap = isPbr ? state.currentDetail._pbrBandMap : state.currentDetail._bandMap;
      const b = bandMap ? bandMap.get(t) : null;

      const parts = [`<span>${t}</span>`];
      if (c) parts.push(`종가 <b>${fmtPrice(c.close, cur)}</b>`);
      if (b && b.fair) parts.push(`${isPbr ? "PBR" : "PER"} 적정가 <b style="color:#f59e0b">${fmtPrice(b.fair, cur)}</b>`);
      if (b && isPbr && b.pbr) parts.push(`PBR <b>${b.pbr.toFixed(2)}x</b>`);
      if (b && !isPbr && b.per) parts.push(`PER <b>${b.per.toFixed(1)}x</b>`);
      if (b && b.disparity != null) {
        const col = b.disparity <= 0 ? "#10b981" : "#f43f5e";
        parts.push(`이격도 <b style="color:${col}">${fmtSignedPct(b.disparity)}</b>`);
      }
      $("mainLegend").innerHTML = parts.join(" &nbsp;·&nbsp; ");
      if (b && b.disparity != null) {
        $("subLegend").textContent = `${t}  |  역사적 평균 ${isPbr ? "PBR" : "PER"} 대비 이격도: ${fmtSignedPct(b.disparity)}`;
      }
    });

    const resizeCharts = () => {
      const isNarrow = window.innerWidth <= 640;
      const mh = isNarrow ? 300 : 390;
      const sh = isNarrow ? 155 : 185;
      const mw = $("mainChart").clientWidth;
      const sw = $("subChart").clientWidth;
      if (mw > 0) mainChart.applyOptions({ width: mw, height: mh });
      if (sw > 0) subChart.applyOptions({ width: sw, height: sh });
    };
    window.addEventListener("resize", resizeCharts);
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(resizeCharts);
      ro.observe($("mainChart"));
    }
    resizeCharts();
  }

  function applyVisibility() {
    candleSeries.applyOptions({ visible: $("toggleCandle").checked });
    fairSeries.applyOptions({ visible: $("toggleFair").checked });
    const showBands = $("toggleBands").checked;
    upperSeries.applyOptions({ visible: showBands });
    lowerSeries.applyOptions({ visible: showBands });

    if (fwdPriceLine) {
      fairSeries.removePriceLine(fwdPriceLine);
      fwdPriceLine = null;
    }

    const isPbr = state.bandMode === "PBR";
    $("fwdToggleWrap").style.opacity = isPbr ? "0.45" : "1";
    $("toggleFwdLine").disabled = isPbr;

    const proj = state.currentDetail && state.currentDetail.forwardProjection;
    const cur = (state.currentDetail && state.currentDetail.meta.currency) || "KRW";
    if (!isPbr && $("toggleFwdLine").checked && proj && proj.fair) {
      fwdPriceLine = fairSeries.createPriceLine({
        price: proj.fair,
        color: "#38bdf8",
        lineWidth: 2,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `12M Fwd 적정가 (${fmtPrice(proj.fair, cur)})`,
      });
    }
  }

  function applyTimeRange(rangeKey) {
    state.range = rangeKey;
    document.querySelectorAll("#stocksView .range-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.range === rangeKey);
    });

    if (!state.currentDetail || !state.currentDetail.candles.length) return;
    if (rangeKey === "ALL") {
      mainChart.timeScale().fitContent();
      subChart.timeScale().fitContent();
      return;
    }

    const candles = state.currentDetail.candles;
    const lastDate = new Date(candles[candles.length - 1].time);
    const fromDate = new Date(lastDate);
    if (rangeKey === "6M") fromDate.setMonth(fromDate.getMonth() - 6);
    else if (rangeKey === "1Y") fromDate.setFullYear(fromDate.getFullYear() - 1);
    else if (rangeKey === "3Y") fromDate.setFullYear(fromDate.getFullYear() - 3);

    const fromStr = fromDate.toISOString().slice(0, 10);
    const firstStr = candles[0].time;
    const toStr = candles[candles.length - 1].time;
    if (candles.length < 20 || fromStr <= firstStr) {
      mainChart.timeScale().fitContent();
      subChart.timeScale().fitContent();
      return;
    }
    mainChart.timeScale().setVisibleRange({ from: fromStr, to: toStr });
    subChart.timeScale().setVisibleRange({ from: fromStr, to: toStr });
  }

  function populateSectorOptions() {
    const counts = new Map();
    for (const s of state.stocks) {
      const mkts = s.markets || [s.market];
      if (state.market !== "ALL" && !mkts.includes(state.market)) continue;
      const sec = s.sector || "기타";
      counts.set(sec, (counts.get(sec) || 0) + 1);
    }

    if (state.sector !== "ALL" && !counts.has(state.sector)) {
      state.sector = "ALL";
    }

    const total = Array.from(counts.values()).reduce((a, b) => a + b, 0);
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    const select = $("sectorSelect");
    const opts = [`<option value="ALL">전체 섹터 (${total})</option>`].concat(
      sorted.map(([sec, cnt]) => `<option value="${sec}">${formatSectorLabel(sec)} (${cnt})</option>`)
    );
    select.innerHTML = opts.join("");
    select.value = state.sector;
  }

  function updateMobileFilterSummary(filteredCount) {
    const el = $("mobileFilterSummary");
    if (!el) return;
    const mktText = state.market === "ALL" ? "전체" : state.market;
    const secText = state.sector === "ALL" ? "전체 섹터" : SECTOR_KO[state.sector] || state.sector;
    el.textContent = `${mktText} · ${secText} (${filteredCount}종목)`;
  }

  function getFilteredStocks() {
    const q = state.query.trim().toLowerCase();
    let list = state.stocks.filter((s) => {
      const mkts = s.markets || [s.market];
      if (state.market !== "ALL" && !mkts.includes(state.market)) return false;
      if (state.sector !== "ALL" && (s.sector || "기타") !== state.sector) return false;
      if (state.fwdOnly && s.fwdDisparityPct == null) return false;
      if (q) {
        const koAlias = (US_NAME_KO[s.code] || "").toLowerCase();
        const hit =
          s.name.toLowerCase().includes(q) ||
          s.code.toLowerCase().includes(q) ||
          s.ticker.toLowerCase().includes(q) ||
          koAlias.includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const numOrInf = (v, asc = true) => (v == null ? (asc ? 1e9 : -1e9) : v);
    const mktOrder = { KOSPI: 0, KOSDAQ: 1, NASDAQ: 2, NYSE: 3, DOW: 4 };

    list.sort((a, b) => {
      if (state.sort === "disparity_asc") {
        return numOrInf(getActiveDisparity(a), true) - numOrInf(getActiveDisparity(b), true);
      }
      if (state.sort === "disparity_desc") {
        return numOrInf(getActiveDisparity(b), false) - numOrInf(getActiveDisparity(a), false);
      }
      if (state.sort === "fwd_per_asc") {
        return numOrInf(a.forwardPer, true) - numOrInf(b.forwardPer, true);
      }
      if (state.sort === "pbr_asc") {
        return numOrInf(a.pbr, true) - numOrInf(b.pbr, true);
      }
      if (a.market !== b.market) return (mktOrder[a.market] ?? 9) - (mktOrder[b.market] ?? 9);
      return a.rank - b.rank;
    });

    return list;
  }

  function renderStockList() {
    const list = getFilteredStocks();
    updateMobileFilterSummary(list.length);
    const container = $("stockList");
    if (!list.length) {
      container.innerHTML = `<div class="empty-state">조건에 맞는 종목이 없습니다.</div>`;
      return;
    }

    const html = list
      .map((s) => {
        const disp = getActiveDisparity(s);
        const st = statusInfo(getActiveStatus(s));
        const active = s.code === state.selectedCode ? "active" : "";
        const basisShort = state.bandMode === "PBR" ? "PBR" : s.fwdDisparityPct != null ? "Fwd" : "TTM";
        const dispText = disp != null ? `${fmtSignedPct(disp)} (${basisShort})` : "N/A";
        const mktLabel = (s.markets || [s.market]).join("/");
        return `
          <div class="stock-item ${active}" data-code="${s.code}" role="option" aria-selected="${Boolean(active)}">
            <div class="item-left">
              <div class="item-name">${displayStockName(s)}</div>
              <div class="item-meta">
                <span>${s.code}</span>
                <span>${mktLabel} #${s.rank}</span>
              </div>
            </div>
            <div class="item-right">
              <div class="item-price">${fmtPrice(s.price, s.currency)}</div>
              <span class="disp-badge ${st.cls}">${dispText}</span>
            </div>
          </div>
        `;
      })
      .join("");

    container.innerHTML = html;
    container.querySelectorAll(".stock-item").forEach((el) => {
      el.addEventListener("click", () => selectStock(el.dataset.code));
    });
  }

  function renderHeaderAndKpis(meta) {
    const cur = meta.currency || "KRW";
    const isPbr = state.bandMode === "PBR";
    const activeDisp = isPbr ? meta.pbrDisparityPct : meta.primaryDisparityPct;
    const activeSt = isPbr ? meta.pbrStatus : meta.status;
    const st = statusInfo(activeSt);

    $("stockName").textContent = meta.name;
    $("stockCode").textContent = meta.ticker;
    $("stockMarket").textContent = `${(meta.markets || [meta.market]).join(" · ")} #${meta.rank}`;
    $("stockStatus").textContent = st.text;
    $("stockStatus").className = `status-pill ${st.cls}`;
    $("stockSubMeta").textContent = `섹터: ${meta.sector}  ·  시가총액: ${fmtMarketCap(meta.marketCap, cur)}  ·  기준일: ${meta.lastDate}`;

    $("stockPrice").textContent = fmtPrice(meta.price, cur);
    const chEl = $("stockChange");
    chEl.textContent = `전일대비 ${fmtSignedPct(meta.changePct)}`;
    chEl.className = `price-change ${meta.changePct >= 0 ? "up" : "down"}`;

    $("kpiBasis").textContent = isPbr ? "PBR 밴드" : meta.metricBasis;
    const dispEl = $("kpiDisparity");
    dispEl.textContent = fmtSignedPct(activeDisp);
    dispEl.style.color =
      activeSt === "undervalued"
        ? "var(--under)"
        : activeSt === "overvalued"
        ? "var(--over)"
        : "var(--text)";
    $("kpiDisparitySub").textContent =
      activeDisp != null
        ? activeDisp < 0
          ? `적정주가 대비 ${Math.abs(activeDisp).toFixed(1)}% 할인`
          : `적정주가 대비 ${activeDisp.toFixed(1)}% 할증`
        : "재무 데이터 부족";

    $("kpiFwdPer").textContent = meta.forwardPer ? `${fmtNum(meta.forwardPer, "x")}` : "미제공";
    $("kpiFwdFair").textContent = meta.fwdFairPrice
      ? `예상 기준가 ${fmtPrice(meta.fwdFairPrice, cur)} (${fmtSignedPct(meta.fwdDisparityPct)})`
      : "12M Forward 추정치 없음";

    $("kpiTtmPer").textContent = meta.trailingPer ? `${fmtNum(meta.trailingPer, "x")}` : "-";
    $("kpiTtmFair").textContent = meta.fairPrice
      ? `과거실적 기준가 ${fmtPrice(meta.fairPrice, cur)} (${fmtSignedPct(meta.disparityPct)})`
      : "-";

    if (isPbr) {
      $("kpiBandLabel").textContent = "3년 PBR 밴드 (하단·중앙·상단)";
      $("kpiBand").textContent = meta.avgPbr
        ? `${fmtNum(meta.lowPbr, "x", 2)} · ${fmtNum(meta.avgPbr, "x", 2)} · ${fmtNum(meta.highPbr, "x", 2)}`
        : "-";
      $("kpiPercentile").textContent =
        meta.pbrPercentile != null ? `역사적 PBR 하위 ${meta.pbrPercentile.toFixed(0)}% 위치` : "백분위 산출 불가";
      $("tagTtm").className = "kpi-tag tag-muted";
      $("tagTtm").textContent = "PER 모드 시 차트 반영";
      $("tagPbr").className = "kpi-tag tag-fair";
      $("tagPbr").innerHTML = `<i class="swatch swatch-fair"></i>차트 주황 실선`;
    } else {
      $("kpiBandLabel").textContent = "3년 PER 밴드 (하단·중앙·상단)";
      $("kpiBand").textContent = meta.avgPer
        ? `${fmtNum(meta.lowPer, "x")} · ${fmtNum(meta.avgPer, "x")} · ${fmtNum(meta.highPer, "x")}`
        : "-";
      $("kpiPercentile").textContent =
        meta.perPercentile != null ? `역사적 PER 하위 ${meta.perPercentile.toFixed(0)}% 위치` : "백분위 산출 불가";
      $("tagTtm").className = "kpi-tag tag-fair";
      $("tagTtm").innerHTML = `<i class="swatch swatch-fair"></i>차트 주황 실선`;
      $("tagPbr").className = "kpi-tag tag-muted";
      $("tagPbr").textContent = "PBR 모드 시 차트 반영";
    }

    $("kpiPbrRoe").textContent = `${fmtNum(meta.pbr, "x", 2)} / ROE ${fmtNum(meta.roe, "%", 1)}`;
    $("kpiPbrFair").textContent = meta.pbrFairPrice
      ? `순자산 기준가 ${fmtPrice(meta.pbrFairPrice, cur)} (${fmtSignedPct(meta.pbrDisparityPct)})`
      : `BPS ${fmtPrice(meta.bps, cur)}`;
  }

  function renderChartSeries() {
    if (!state.currentDetail) return;
    const detail = state.currentDetail;
    const meta = detail.meta;
    const cur = meta.currency || "KRW";
    const isPbr = state.bandMode === "PBR";
    const activeBands = isPbr ? detail.pbrBands || [] : detail.bands || [];

    mainChart.applyOptions({
      localization: {
        priceFormatter: (p) => fmtPrice(p, cur),
      },
    });

    $("mainChartTitle").textContent = isPbr
      ? "주가 캔들 & PBR 밸류에이션 밴드"
      : "주가 캔들 & PER 밸류에이션 밴드";
    $("mainChartFormula").textContent = isPbr
      ? meta.avgPbr
        ? `주황 실선 = 일별 BPS × 3년 중앙 PBR (${fmtNum(meta.avgPbr, "x", 2)})`
        : ""
      : meta.avgPer
      ? `주황 실선 = 일별 TTM EPS × 3년 중앙 PER (${fmtNum(meta.avgPer, "x", 1)})`
      : "";
    $("toggleFairText").textContent = isPbr ? "순자산 기준선(주황)" : "과거실적 기준선(주황)";
    $("subChartTitle").textContent = isPbr
      ? "PBR 가치 이격도 시계열 (%) — 0% 미만: 역사적 평균 PBR 대비 저평가 구간"
      : "PER 가치 이격도 시계열 (%) — 0% 미만: 역사적 평균 PER 대비 저평가 구간";

    candleSeries.setData(detail.candles);
    fairSeries.setData(activeBands.filter((b) => b.fair != null).map((b) => ({ time: b.time, value: b.fair })));
    upperSeries.setData(activeBands.filter((b) => b.upper != null).map((b) => ({ time: b.time, value: b.upper })));
    lowerSeries.setData(activeBands.filter((b) => b.lower != null).map((b) => ({ time: b.time, value: b.lower })));
    disparitySeries.setData(
      activeBands.filter((b) => b.disparity != null).map((b) => ({ time: b.time, value: b.disparity }))
    );

    mainChart.priceScale("right").applyOptions({ autoScale: true });
    subChart.priceScale("right").applyOptions({ autoScale: true });

    applyVisibility();
    applyTimeRange(state.range);

    const lastBand = activeBands[activeBands.length - 1];
    $("subLegend").textContent =
      lastBand && lastBand.disparity != null
        ? `최근(${lastBand.time}) ${isPbr ? "PBR" : "TTM PER"} 이격도: ${fmtSignedPct(lastBand.disparity)}`
        : `${isPbr ? "PBR" : "PER"} 이격도 시계열 데이터 없음`;

    renderDecisionSynthesis(detail);
    renderProfitability(detail);
    renderGuidance(detail);
    renderCycleStats(detail);
    renderExitSignals(detail, activeBands);
  }

  function renderDecisionSynthesis(detail) {
    const meta = detail.meta;
    const isPbr = state.bandMode === "PBR";
    const activeStatus = (isPbr ? meta.pbrStatus : meta.status) || "n/a";
    const activeDisp = isPbr ? meta.pbrDisparityPct : meta.primaryDisparityPct;
    const stInfo = statusInfo(activeStatus);
    const exp = assessExpectationMomentum(meta, detail.profitability, detail.guidance);

    const matrixEntry =
      activeStatus === "n/a"
        ? DECISION_MATRIX["n/a"]
        : DECISION_MATRIX[`${activeStatus}:${exp.dir}`] || DECISION_MATRIX["n/a"];

    const banner = $("decisionBanner");
    banner.className = `decision-banner tone-${matrixEntry.tone}`;

    const valBadge = $("decValBadge");
    const dispLabel = activeDisp != null ? ` (${fmtSignedPct(activeDisp)})` : "";
    valBadge.className = `dec-pill ${stInfo.cls}`;
    valBadge.textContent = `${isPbr ? "PBR" : "PER"} ${stInfo.text}${dispLabel}`;

    const expBadge = $("decExpBadge");
    expBadge.className = `dec-pill ${exp.cls}`;
    expBadge.textContent = exp.label;

    $("decAction").textContent = matrixEntry.action;
    $("decDetail").textContent = matrixEntry.detail;

    $("decReasons").innerHTML = exp.reasons
      .map((r) => `<span class="reason-chip ${r.cls}">${r.text}</span>`)
      .join("");
  }

  function renderProfitability(detail) {
    const prof = detail.profitability || {};
    const meta = detail.meta;
    const latestOm = prof.latestOpMargin != null ? prof.latestOpMargin : meta.opMargin;
    const omChg = prof.opMarginChange != null ? prof.opMarginChange : meta.opMarginChange;
    const latestRoe = prof.latestRoe != null ? prof.latestRoe : meta.roe;
    const roeChg = prof.roeChange != null ? prof.roeChange : meta.roeChange;

    $("profOpVal").textContent = latestOm != null ? `${latestOm.toFixed(1)}%` : "미제공";
    $("profOpVal").style.color =
      latestOm != null ? (latestOm < 0 ? "var(--over)" : "var(--text)") : "var(--muted)";
    $("profOpSub").textContent =
      omChg != null ? `전년 대비 ${fmtSignedPp(omChg)}` : "전년 비교 데이터 없음";
    $("profOpSub").className = `sig-sub ${omChg != null ? (omChg >= 1 ? "val-pos" : omChg <= -1 ? "val-neg" : "") : ""}`;

    $("profRoeVal").textContent = latestRoe != null ? `${latestRoe.toFixed(1)}%` : "미제공";
    $("profRoeVal").style.color =
      latestRoe != null ? (latestRoe < 0 ? "var(--over)" : "var(--text)") : "var(--muted)";
    $("profRoeSub").textContent =
      roeChg != null ? `전년 대비 ${fmtSignedPp(roeChg)}` : "전년 비교 데이터 없음";
    $("profRoeSub").className = `sig-sub ${roeChg != null ? (roeChg >= 1.5 ? "val-pos" : roeChg <= -1.5 ? "val-neg" : "") : ""}`;

    const badge = $("profTrendBadge");
    const deltaSum = (omChg != null ? (omChg >= 1 ? 1 : omChg <= -1 ? -1 : 0) : 0) +
      (roeChg != null ? (roeChg >= 1.5 ? 1 : roeChg <= -1.5 ? -1 : 0) : 0);
    if (omChg == null && roeChg == null) {
      badge.className = "heat-badge disp-na";
      badge.textContent = "추이 데이터 부족";
    } else if (deltaSum >= 1) {
      badge.className = "heat-badge heat-calm";
      badge.textContent = "수익성 개선 ▲";
    } else if (deltaSum <= -1) {
      badge.className = "heat-badge heat-hot";
      badge.textContent = "수익성 둔화 ▼";
    } else {
      badge.className = "heat-badge heat-warn";
      badge.textContent = "수익성 유지 ━";
    }

    const annual = Array.isArray(prof.annual) ? prof.annual : [];
    const tbody = $("profAnnualBody");
    if (!annual.length) {
      tbody.innerHTML = `<tr><td colspan="3" class="cycle-sub">연간 손익·자본 데이터가 제공되지 않는 종목입니다.</td></tr>`;
    } else {
      tbody.innerHTML = annual
        .map((row) => {
          const omStr = row.opMargin != null ? `${row.opMargin.toFixed(1)}%` : "-";
          const roeStr = row.roe != null ? `${row.roe.toFixed(1)}%` : "-";
          const omCls = row.opMargin != null && row.opMargin < 0 ? "val-neg" : "";
          const roeCls = row.roe != null && row.roe < 0 ? "val-neg" : "";
          return `<tr><td><b>${row.period}</b></td><td class="${omCls}">${omStr}</td><td class="${roeCls}">${roeStr}</td></tr>`;
        })
        .join("");
    }

    const quarterly = Array.isArray(prof.quarterly) ? prof.quarterly : [];
    const qStrip = $("profQuarterStrip");
    if (!quarterly.length) {
      qStrip.innerHTML = `<span class="cycle-sub">최근 분기 수익성 데이터 없음</span>`;
    } else {
      qStrip.innerHTML =
        `<span class="cycle-sub">최근 분기 (영업이익률 · 연환산 ROE):</span>` +
        quarterly
          .map((q) => {
            const omTxt = q.opMargin != null ? `${q.opMargin.toFixed(1)}%` : "-";
            const roeTxt = q.roe != null ? `${q.roe.toFixed(1)}%` : "-";
            const omCls = q.opMargin != null && q.opMargin < 0 ? "val-neg" : "";
            const roeCls = q.roe != null && q.roe < 0 ? "val-neg" : "";
            return `<span class="q-chip"><small>${q.period}</small>영익 <span class="${omCls}">${omTxt}</span> · ROE <span class="${roeCls}">${roeTxt}</span></span>`;
          })
          .join("");
    }
  }

  function renderIrLinks(detail) {
    const meta = detail.meta;
    const ir = detail.ir || {};
    const dateEl = $("irEarningsDate");
    dateEl.textContent = ir.nextEarningsDate
      ? `다음 실적발표 예정: ${ir.nextEarningsDate}`
      : "실적발표 일정 미정";

    const links = [];
    const irUrl = ir.irWebsite || ir.website;
    if (irUrl) {
      links.push({ label: ir.irWebsite ? "공식 IR 페이지 ↗" : "기업 홈페이지 ↗", href: irUrl });
    }
    if (meta.currency === "KRW") {
      links.push({
        label: "네이버 공시·IR ↗",
        href: `https://finance.naver.com/item/news.naver?code=${encodeURIComponent(meta.code)}`,
      });
      links.push({
        label: "전자공시 DART ↗",
        href: "https://dart.fss.or.kr/dsab007/main.do",
      });
    } else {
      links.push({
        label: "SEC EDGAR (8-K·10-Q) ↗",
        href: `https://www.sec.gov/edgar/search/#/q=${encodeURIComponent(meta.code)}`,
      });
    }

    $("irLinksRow").innerHTML = links
      .map(
        (l) =>
          `<a class="ir-link-btn" href="${l.href}" target="_blank" rel="noopener noreferrer">${l.label}</a>`
      )
      .join("");
  }

  function renderGuidance(detail) {
    const guid = detail.guidance;
    const cur = detail.meta.currency || "KRW";
    const badge = $("guidDirBadge");
    const tbody = $("guidTableBody");
    const note = $("guidSummaryNote");

    renderIrLinks(detail);

    if (!guid || !guid.periods || !Object.keys(guid.periods).length) {
      badge.className = "heat-badge disp-na";
      badge.textContent = "커버리지 없음";
      tbody.innerHTML = `<tr><td colspan="5" class="cycle-sub">Yahoo Finance 애널리스트 EPS 추정·수정 데이터가 없는 종목입니다.</td></tr>`;
      note.textContent = "컨센서스 가이던스가 제공되지 않아 영업이익률·ROE 추이 중심으로 기대심리를 점검하세요.";
      return;
    }

    if (guid.direction === "up") {
      badge.className = "heat-badge heat-calm";
      badge.textContent = "가이던스 상향 ▲";
    } else if (guid.direction === "down") {
      badge.className = "heat-badge heat-hot";
      badge.textContent = "가이던스 하향 ▼";
    } else {
      badge.className = "heat-badge heat-warn";
      badge.textContent = "가이던스 유지 ━";
    }

    const labels = { "0y": "올해 추정 (0Y)", "+1y": "내년 추정 (+1Y)" };
    const rows = ["0y", "+1y"]
      .filter((k) => guid.periods[k])
      .map((k) => {
        const p = guid.periods[k];
        const epsTxt = p.current != null ? fmtPrice(p.current, cur) : "-";
        const c30Cls = p.chg30dPct != null ? (p.chg30dPct > 0.5 ? "val-pos" : p.chg30dPct < -0.5 ? "val-neg" : "val-flat") : "val-flat";
        const c90Cls = p.chg90dPct != null ? (p.chg90dPct > 1.0 ? "val-pos" : p.chg90dPct < -1.0 ? "val-neg" : "val-flat") : "val-flat";
        const up = p.up30d != null ? p.up30d : 0;
        const dn = p.down30d != null ? p.down30d : 0;
        return `
          <tr>
            <td><b>${labels[k]}</b></td>
            <td>${epsTxt}</td>
            <td class="${c30Cls}">${fmtSignedPct(p.chg30dPct)}</td>
            <td class="${c90Cls}">${fmtSignedPct(p.chg90dPct)}</td>
            <td><span class="rev-counts"><span class="rev-up">▲${up}</span> / <span class="rev-dn">▼${dn}</span></span></td>
          </tr>
        `;
      });

    tbody.innerHTML = rows.join("");

    const pLabel = guid.primaryPeriod === "+1y" ? "내년(+1Y)" : "올해(0Y)";
    const c90Str = guid.chg90dPct != null ? `90일 EPS 추정 변화 ${fmtSignedPct(guid.chg90dPct)}` : "90일 변화 데이터 없음";
    note.textContent = `${pLabel} 컨센서스 기준 · ${c90Str} · 최근 30일 상향 ${guid.up30d || 0}건 / 하향 ${guid.down30d || 0}건`;
  }

  function fmtCycleCell(stat, showRange = false) {
    if (!stat || !stat.count || stat.avgDays == null) {
      return `<span class="cycle-sub">전환 사례 없음</span>`;
    }
    const months = (stat.avgDays / 30).toFixed(1);
    const extra =
      showRange && stat.minDays != null && stat.maxDays != null && stat.count > 1
        ? `${stat.count}회 · ${stat.minDays}~${stat.maxDays}일`
        : `${stat.count}건 평균`;
    return `<span class="cycle-main">${stat.avgDays}일 <small>(${months}개월)</small></span><span class="cycle-sub">${extra}</span>`;
  }

  function renderCycleStats(detail) {
    const meta = detail.meta;
    const mode = state.bandMode; // "PER" | "PBR"
    const sec = meta.sector || "기타";
    const secLabel = formatSectorLabel(sec);

    $("cyclePanelTitle").textContent = `밸류에이션 전환 소요 기간 (최근 3년 · ${mode} 기준)`;
    $("cycleStockCol").textContent = meta.name;
    $("cycleSectorCol").textContent = `${SECTOR_KO[sec] || sec} 섹터`;

    const stockCy = meta.cycleStats && meta.cycleStats[mode];
    const allSectorStats = (state.index && state.index.sectorCycleStats) || {};
    const sectorCy = allSectorStats[sec] && allSectorStats[sec][mode];
    const allCy = allSectorStats.ALL && allSectorStats.ALL[mode];

    $("cyStockO2U").innerHTML = fmtCycleCell(stockCy && stockCy.overToUnder, true);
    $("cySectorO2U").innerHTML = fmtCycleCell(sectorCy && sectorCy.overToUnder, false);
    $("cyAllO2U").innerHTML = fmtCycleCell(allCy && allCy.overToUnder, false);

    $("cyStockU2O").innerHTML = fmtCycleCell(stockCy && stockCy.underToOver, true);
    $("cySectorU2O").innerHTML = fmtCycleCell(sectorCy && sectorCy.underToOver, false);
    $("cyAllU2O").innerHTML = fmtCycleCell(allCy && allCy.underToOver, false);

    const sO2U = sectorCy && sectorCy.overToUnder && sectorCy.overToUnder.avgDays;
    const sU2O = sectorCy && sectorCy.underToOver && sectorCy.underToOver.avgDays;
    if (sO2U || sU2O) {
      $("cycleExtraNote").textContent =
        `${secLabel} 섹터는 최근 3년간 고평가→저평가 하락 전환에 평균 ${sO2U ? `${sO2U}일` : "-"}, ` +
        `저평가→고평가 상승 전환에 평균 ${sU2O ? `${sU2O}일` : "-"} 소요되었습니다.`;
    } else {
      $("cycleExtraNote").textContent = "최근 3년 내 고평가(+15%) ↔ 저평가(-15%) 구간 전환 사례가 충분하지 않습니다.";
    }
  }

  function computeRsi14(closes) {
    if (closes.length < 15) return null;
    let avgGain = 0;
    let avgLoss = 0;
    for (let i = 1; i <= 14; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff > 0) avgGain += diff;
      else avgLoss -= diff;
    }
    avgGain /= 14;
    avgLoss /= 14;
    for (let i = 15; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * 13 + gain) / 14;
      avgLoss = (avgLoss * 13 + loss) / 14;
    }
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  function renderExitSignals(detail, activeBands) {
    const meta = detail.meta;
    const candles = detail.candles || [];
    const closes = candles.map((c) => c.close);
    const lastClose = closes.length ? closes[closes.length - 1] : null;
    const cur = meta.currency || "KRW";

    // 1. RSI (14)
    const rsi = computeRsi14(closes);
    $("sigRsi").textContent = rsi != null ? rsi.toFixed(1) : "-";
    $("sigRsi").style.color =
      rsi != null ? (rsi >= 70 ? "var(--over)" : rsi <= 30 ? "var(--under)" : "var(--text)") : "var(--text)";
    $("sigRsiSub").textContent =
      rsi == null ? "데이터 부족" : rsi >= 70 ? "단기 과매수 구간 (70↑)" : rsi <= 30 ? "단기 과매도 구간 (30↓)" : "중립 구간 (30~70)";

    // 2. 200-day SMA Disparity
    let ma200Disp = null;
    if (closes.length >= 200 && lastClose != null) {
      const slice = closes.slice(-200);
      const sma200 = slice.reduce((a, b) => a + b, 0) / 200;
      if (sma200 > 0) ma200Disp = ((lastClose - sma200) / sma200) * 100;
    }
    $("sigMa200").textContent = ma200Disp != null ? fmtSignedPct(ma200Disp) : "-";
    $("sigMa200").style.color =
      ma200Disp != null ? (ma200Disp >= 20 ? "var(--over)" : ma200Disp <= -15 ? "var(--under)" : "var(--text)") : "var(--text)";
    $("sigMa200Sub").textContent =
      ma200Disp == null
        ? "상장 200거래일 미만"
        : ma200Disp >= 20
        ? "장기 추세 대비 과열 (+20%↑)"
        : ma200Disp >= 0
        ? "200일선 상회 (상승 추세)"
        : "200일선 하회 (약세/조정)";

    // 3. 52-week High position
    const recent252 = candles.slice(-252);
    const high52 = recent252.length ? Math.max(...recent252.map((c) => c.high)) : null;
    const highRatio = high52 && lastClose ? (lastClose / high52) * 100 : null;
    $("sigHigh52").textContent = highRatio != null ? `${highRatio.toFixed(1)}%` : "-";
    $("sigHigh52Sub").textContent = high52 ? `52주 최고가 ${fmtPrice(high52, cur)}` : "-";

    // 4. Overvalued streak & post-overvaluation 6-month avg max drawdown
    let curStreak = 0;
    let maxStreak = 0;
    let run = 0;
    const closeByTime = new Map(candles.map((c, idx) => [c.time, idx]));
    const postOverMdd = [];
    let inOver = false;

    for (const b of activeBands) {
      const isOver = b.disparity != null && b.disparity >= 15.0;
      if (isOver) {
        run += 1;
        if (run > maxStreak) maxStreak = run;
        if (!inOver) {
          inOver = true;
          const startIdx = closeByTime.get(b.time);
          if (startIdx != null && startIdx + 20 < candles.length) {
            const entryPrice = candles[startIdx].close;
            const endIdx = Math.min(candles.length - 1, startIdx + 126);
            let minClose = entryPrice;
            for (let k = startIdx + 1; k <= endIdx; k++) {
              if (candles[k].close < minClose) minClose = candles[k].close;
            }
            const dd = ((minClose - entryPrice) / entryPrice) * 100;
            postOverMdd.push(dd);
          }
        }
      } else {
        run = 0;
        inOver = false;
      }
    }
    curStreak = run;

    const avgMdd = postOverMdd.length ? postOverMdd.reduce((a, b) => a + b, 0) / postOverMdd.length : null;
    $("sigStreak").textContent = curStreak > 0 ? `현재 ${curStreak}거래일 연속` : `고평가 아님 (최장 ${maxStreak}일)`;
    $("sigMddSub").textContent =
      avgMdd != null
        ? `과거 고평가 진입 후 6M 평균 낙폭 ${avgMdd.toFixed(1)}% (${postOverMdd.length}회)`
        : "과거 고평가(+15%) 진입 이력 없음";

    // 5. 4-item Overheating / Take-Profit Checklist
    const isPbr = state.bandMode === "PBR";
    const activeDisp = isPbr ? meta.pbrDisparityPct : meta.primaryDisparityPct;
    const activePct = isPbr ? meta.pbrPercentile : meta.perPercentile;

    const checks = [
      { label: "밸류에이션 고평가 (+15%↑)", hit: activeDisp != null && activeDisp >= 15.0 },
      { label: `역사적 상위 20% ${isPbr ? "PBR" : "PER"}`, hit: activePct != null && activePct >= 80.0 },
      { label: "단기 과매수 (RSI 70↑)", hit: rsi != null && rsi >= 70.0 },
      { label: "200일선 과열 (+20%↑)", hit: ma200Disp != null && ma200Disp >= 20.0 },
    ];
    const hitCount = checks.filter((c) => c.hit).length;

    const badge = $("heatBadge");
    if (hitCount >= 3) {
      badge.className = "heat-badge heat-hot";
      badge.textContent = `경계 신호 ${hitCount}/4 · 과열 경계`;
    } else if (hitCount === 2) {
      badge.className = "heat-badge heat-warn";
      badge.textContent = `경계 신호 ${hitCount}/4 · 분할 익절 검토`;
    } else {
      badge.className = "heat-badge heat-calm";
      badge.textContent = `경계 신호 ${hitCount}/4 · 안정`;
    }

    $("exitChecklist").innerHTML = checks
      .map(
        (c) =>
          `<span class="chk-pill ${c.hit ? "triggered" : ""}">${c.hit ? "●" : "○"} ${c.label}</span>`
      )
      .join("");
  }

  function setBandMode(mode) {
    state.bandMode = mode;
    $("modePerBtn").classList.toggle("active", mode === "PER");
    $("modePbrBtn").classList.toggle("active", mode === "PBR");
    renderStockList();
    if (state.currentDetail) {
      renderHeaderAndKpis(state.currentDetail.meta);
      renderChartSeries();
    }
  }

  function openDrawer() {
    $("sidebarDrawer").classList.add("open");
    $("drawerBackdrop").hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeDrawer() {
    $("sidebarDrawer").classList.remove("open");
    $("drawerBackdrop").hidden = true;
    document.body.style.overflow = "";
  }

  async function selectStock(code) {
    state.selectedCode = code;
    renderStockList();
    if (window.innerWidth <= 900) closeDrawer();

    let detail = state.cache.get(code);
    if (!detail) {
      try {
        const version = state.index && state.index.updatedAt;
        detail = await fetchJson(`../data/stocks/${code}.json`, version);
      } catch (err) {
        console.warn(`Failed to load stock ${code}:`, err);
        return;
      }
      detail._bandMap = new Map((detail.bands || []).map((b) => [b.time, b]));
      detail._pbrBandMap = new Map((detail.pbrBands || []).map((b) => [b.time, b]));
      state.cache.set(code, detail);
    }
    if (state.selectedCode !== code) return;
    state.currentDetail = detail;

    renderHeaderAndKpis(detail.meta);
    renderChartSeries();
  }

  function bindEvents() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.market = btn.dataset.market;
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        populateSectorOptions();
        renderStockList();
      });
    });

    $("sectorSelect").addEventListener("change", (e) => {
      state.sector = e.target.value;
      renderStockList();
    });

    $("openDrawerBtn").addEventListener("click", openDrawer);
    $("closeDrawerBtn").addEventListener("click", closeDrawer);
    $("drawerBackdrop").addEventListener("click", closeDrawer);

    $("searchInput").addEventListener("input", (e) => {
      state.query = e.target.value;
      renderStockList();
    });

    $("sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      renderStockList();
    });

    $("fwdOnlyCheck").addEventListener("change", (e) => {
      state.fwdOnly = e.target.checked;
      renderStockList();
    });

    $("modePerBtn").addEventListener("click", () => setBandMode("PER"));
    $("modePbrBtn").addEventListener("click", () => setBandMode("PBR"));

    document.querySelectorAll("#stocksView .range-btn").forEach((btn) => {
      btn.addEventListener("click", () => applyTimeRange(btn.dataset.range));
    });

    ["toggleCandle", "toggleFair", "toggleBands", "toggleFwdLine"].forEach((id) => {
      $(id).addEventListener("change", applyVisibility);
    });

    // Help modal open/close
    const modal = $("helpModal");
    const openModal = () => {
      modal.hidden = false;
    };
    const closeModal = () => {
      modal.hidden = true;
    };
    $("openHelpBtn").addEventListener("click", openModal);
    $("closeHelpBtn").addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!modal.hidden) closeModal();
        if ($("sidebarDrawer").classList.contains("open")) closeDrawer();
      }
    });

    // View switcher (Stocks vs Market Sentiment)
    $("navStocksBtn").addEventListener("click", () => switchView("stocks"));
    $("navSentimentBtn").addEventListener("click", () => switchView("sentiment"));

    // Sentiment chart range & overlay toggles
    document.querySelectorAll(".sent-range-btn").forEach((btn) => {
      btn.addEventListener("click", () => applySentTimeRange(btn.dataset.range));
    });
    ["togSentComp", "togSentMom", "togSentVix", "togSentRisk", "togSentBreadth"].forEach((id) => {
      $(id).addEventListener("change", applySentVisibility);
    });
  }

  function sentimentStatusClass(score) {
    if (score < 45) return "disp-under";
    if (score > 55) return "disp-over";
    return "disp-fair";
  }

  function initSentimentCharts() {
    if (sentChartsReady) return;
    sentChartsReady = true;

    const commonLayout = {
      background: { type: "solid", color: "#121826" },
      textColor: "#8b9bb4",
    };
    const commonGrid = {
      vertLines: { color: "rgba(37, 48, 71, 0.55)" },
      horzLines: { color: "rgba(37, 48, 71, 0.55)" },
    };

    sentMainChart = LightweightCharts.createChart($("sentimentMainChart"), {
      layout: commonLayout,
      grid: commonGrid,
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#253047" },
      timeScale: { borderColor: "#253047", timeVisible: false },
      localization: { priceFormatter: (p) => `${Number(p).toFixed(1)}` },
    });

    sentMomSeries = sentMainChart.addLineSeries({
      color: "rgba(56, 189, 248, 0.28)",
      lineWidth: 1.2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    sentVixScoreSeries = sentMainChart.addLineSeries({
      color: "rgba(168, 85, 247, 0.28)",
      lineWidth: 1.2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    sentRiskSeries = sentMainChart.addLineSeries({
      color: "rgba(16, 185, 129, 0.28)",
      lineWidth: 1.2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    sentBreadthSeries = sentMainChart.addLineSeries({
      color: "rgba(244, 63, 94, 0.28)",
      lineWidth: 1.2,
      priceLineVisible: false,
      lastValueVisible: false,
    });
    sentCompSeries = sentMainChart.addLineSeries({
      color: "#f59e0b",
      lineWidth: 3,
      priceLineVisible: false,
      lastValueVisible: true,
      title: "종합 심리",
    });

    // Reference horizontal lines at 25 (공포), 50 (중립), 75 (탐욕)
    sentCompSeries.createPriceLine({
      price: 75,
      color: "rgba(244, 63, 94, 0.45)",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "탐욕 (75)",
    });
    sentCompSeries.createPriceLine({
      price: 50,
      color: "rgba(148, 163, 184, 0.4)",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dotted,
      axisLabelVisible: false,
    });
    sentCompSeries.createPriceLine({
      price: 25,
      color: "rgba(16, 185, 129, 0.45)",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "공포 (25)",
    });

    sentVixChart = LightweightCharts.createChart($("sentimentVixChart"), {
      layout: commonLayout,
      grid: commonGrid,
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#253047" },
      timeScale: { borderColor: "#253047", timeVisible: false },
      localization: { priceFormatter: (p) => `${Number(p).toFixed(2)}` },
    });

    sentRawVixSeries = sentVixChart.addAreaSeries({
      lineColor: "#a855f7",
      topColor: "rgba(168, 85, 247, 0.30)",
      bottomColor: "rgba(168, 85, 247, 0.02)",
      lineWidth: 2,
      priceLineVisible: false,
    });
    sentRawVixSeries.createPriceLine({
      price: 20,
      color: "rgba(245, 158, 11, 0.5)",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "경계 (20)",
    });
    sentRawVixSeries.createPriceLine({
      price: 30,
      color: "rgba(244, 63, 94, 0.6)",
      lineWidth: 1,
      lineStyle: LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "공포 (30)",
    });

    sentMainChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (isSentSyncing || !range) return;
      isSentSyncing = true;
      sentVixChart.timeScale().setVisibleLogicalRange(range);
      isSentSyncing = false;
    });
    sentVixChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (isSentSyncing || !range) return;
      isSentSyncing = true;
      sentMainChart.timeScale().setVisibleLogicalRange(range);
      isSentSyncing = false;
    });

    sentMainChart.subscribeCrosshairMove((param) => {
      if (!param || !param.time || !state.sentiment) return;
      const row = state.sentiment._byTime.get(param.time);
      if (!row) return;
      $("sentMainLegend").innerHTML = [
        `<span>${row.time}</span>`,
        `종합 <b style="color:#f59e0b">${row.composite}</b>`,
        `모멘텀 <b style="color:#38bdf8">${row.momentum}</b>`,
        `VIX점수 <b style="color:#c084fc">${row.vixScore}</b>`,
        `위험선호 <b style="color:#34d399">${row.riskAppetite}</b>`,
        `밸류폭 <b style="color:#fb7185">${row.breadth}</b>`,
      ].join(" &nbsp;·&nbsp; ");
      $("sentVixLegend").textContent = `${row.time}  |  실제 VIX: ${row.vix.toFixed(2)}  ·  S&P500 125일 이격: ${fmtSignedPct(row.sp500Disp)}`;
    });

    const resizeSent = () => {
      if (state.activeView !== "sentiment") return;
      const isNarrow = window.innerWidth <= 640;
      const mw = $("sentimentMainChart").clientWidth;
      const sw = $("sentimentVixChart").clientWidth;
      if (mw > 0) sentMainChart.applyOptions({ width: mw, height: isNarrow ? 300 : 390 });
      if (sw > 0) sentVixChart.applyOptions({ width: sw, height: isNarrow ? 155 : 185 });
    };
    window.addEventListener("resize", resizeSent);
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(resizeSent).observe($("sentimentMainChart"));
    }
    resizeSent();
  }

  function applySentVisibility() {
    if (!sentChartsReady) return;
    sentCompSeries.applyOptions({ visible: $("togSentComp").checked });
    sentMomSeries.applyOptions({ visible: $("togSentMom").checked });
    sentVixScoreSeries.applyOptions({ visible: $("togSentVix").checked });
    sentRiskSeries.applyOptions({ visible: $("togSentRisk").checked });
    sentBreadthSeries.applyOptions({ visible: $("togSentBreadth").checked });
  }

  function applySentTimeRange(rangeKey) {
    state.sentRange = rangeKey;
    document.querySelectorAll(".sent-range-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.range === rangeKey);
    });
    if (!sentChartsReady || !state.sentiment || !state.sentiment.series.length) return;
    if (rangeKey === "ALL") {
      sentMainChart.timeScale().fitContent();
      sentVixChart.timeScale().fitContent();
      return;
    }
    const series = state.sentiment.series;
    const lastDate = new Date(series[series.length - 1].time);
    const fromDate = new Date(lastDate);
    if (rangeKey === "6M") fromDate.setMonth(fromDate.getMonth() - 6);
    else if (rangeKey === "1Y") fromDate.setFullYear(fromDate.getFullYear() - 1);
    else if (rangeKey === "3Y") fromDate.setFullYear(fromDate.getFullYear() - 3);
    const range = { from: fromDate.toISOString().slice(0, 10), to: series[series.length - 1].time };
    sentMainChart.timeScale().setVisibleRange(range);
    sentVixChart.timeScale().setVisibleRange(range);
  }

  function renderSentimentData() {
    if (!state.sentiment || !state.sentiment.latest) return;
    const latest = state.sentiment.latest;
    const series = state.sentiment.series || [];

    const cls = sentimentStatusClass(latest.composite);
    $("sentStatusPill").textContent = `${latest.label} (${latest.composite})`;
    $("sentStatusPill").className = `status-pill ${cls}`;

    const chSign = latest.compositeChange > 0 ? "+" : "";
    $("sentCompVal").textContent = `${latest.composite.toFixed(1)} / 100`;
    $("sentCompSub").textContent = `전일 대비 ${chSign}${latest.compositeChange.toFixed(1)}p · ${latest.label} (${latest.time})`;

    const vixSign = latest.vixChange > 0 ? "+" : "";
    $("sentVixVal").textContent = `${latest.vix.toFixed(2)}`;
    $("sentVixSub").textContent = `전일 대비 ${vixSign}${latest.vixChange.toFixed(2)} · 안정 점수 ${latest.vixScore}점`;

    $("sentMomVal").textContent = `${latest.momentum}점`;
    $("sentMomSub").textContent = `S&P 500 125일선 이격 ${fmtSignedPct(latest.sp500Disp)}`;

    $("sentRiskVal").textContent = `${latest.riskAppetite}점`;
    $("sentRiskSub").textContent = `HYG/TLT 125일 대비 ${fmtSignedPct(latest.riskDisp)}`;

    $("sentBreadthVal").textContent = `${latest.breadth}점`;
    $("sentBreadthSub").textContent = `고평가 ${latest.overPct}% vs 저평가 ${latest.underPct}%`;

    if (sentChartsReady) {
      sentCompSeries.setData(series.map((r) => ({ time: r.time, value: r.composite })));
      sentMomSeries.setData(series.map((r) => ({ time: r.time, value: r.momentum })));
      sentVixScoreSeries.setData(series.map((r) => ({ time: r.time, value: r.vixScore })));
      sentRiskSeries.setData(series.map((r) => ({ time: r.time, value: r.riskAppetite })));
      sentBreadthSeries.setData(series.map((r) => ({ time: r.time, value: r.breadth })));
      sentRawVixSeries.setData(series.map((r) => ({ time: r.time, value: r.vix })));
      $("sentVixLegend").textContent = `최근(${latest.time}) VIX: ${latest.vix.toFixed(2)}`;
      applySentVisibility();
      applySentTimeRange(state.sentRange);
    }
  }

  function switchView(view) {
    state.activeView = view;
    const isSent = view === "sentiment";
    $("stocksView").hidden = isSent;
    $("sentimentView").hidden = !isSent;
    $("navStocksBtn").classList.toggle("active", !isSent);
    $("navSentimentBtn").classList.toggle("active", isSent);

    if (isSent) {
      closeDrawer();
      initSentimentCharts();
      renderSentimentData();
      window.dispatchEvent(new Event("resize"));
    } else {
      window.dispatchEvent(new Event("resize"));
    }
  }

  async function loadSentiment() {
    try {
      const data = await fetchJson("../data/sentiment.json");
      data._byTime = new Map((data.series || []).map((r) => [r.time, r]));
      state.sentiment = data;
      if (data.latest) {
        $("navSentimentPill").textContent = `${Math.round(data.latest.composite)} · VIX ${data.latest.vix.toFixed(1)}`;
      }
      if (state.activeView === "sentiment") {
        initSentimentCharts();
        renderSentimentData();
      }
    } catch (err) {
      console.warn("Sentiment data unavailable:", err);
    }
  }

  async function bootstrap() {
    initCharts();
    bindEvents();
    loadSentiment();

    try {
      const index = await fetchJson("../data/index.json");
      state.index = index;
      state.stocks = index.stocks || [];

      const c = index.counts;
      $("summaryStats").textContent =
        `KOSPI ${c.KOSPI} · KOSDAQ ${c.KOSDAQ} · NASDAQ ${c.NASDAQ || 0} · NYSE ${c.NYSE || 0} · DOW ${c.DOW || 0} (총 ${c.total}종목)`;
      document.querySelectorAll(".sent-stock-count").forEach((el) => {
        el.textContent = `${c.total}종목`;
      });
      $("updatedAt").textContent = `업데이트: ${new Date(index.updatedAt).toLocaleString("ko-KR")}`;

      populateSectorOptions();
      renderStockList();
      const first = getFilteredStocks()[0];
      if (first) await selectStock(first.code);
    } catch (err) {
      $("stockList").innerHTML =
        `<div class="empty-state">data/index.json을 불러오지 못했습니다.<br/>먼저 <code>python scripts/fetch_data.py</code>를 실행하고 로컬 웹서버로 열어주세요.</div>`;
      console.error(err);
    }
  }

  bootstrap();
})();
