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

  function formatSectorLabel(sector) {
    if (!sector || sector === "ALL") return "전체 섹터";
    return SECTOR_KO[sector] ? `${sector} (${SECTOR_KO[sector]})` : sector;
  }

  const state = {
    index: null,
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

  const $ = (id) => document.getElementById(id);

  function fmtPrice(v, currency = "KRW") {
    if (v == null || Number.isNaN(v)) return "-";
    if (currency === "USD") {
      return `$${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
    document.querySelectorAll(".range-btn").forEach((btn) => {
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
    const toStr = candles[candles.length - 1].time;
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
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.code.toLowerCase().includes(q) &&
        !s.ticker.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    const numOrInf = (v, asc = true) => (v == null ? (asc ? 1e9 : -1e9) : v);
    const mktOrder = { KOSPI: 0, KOSDAQ: 1, NASDAQ: 2, DOW: 3 };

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
              <div class="item-name">${s.name}</div>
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

    applyVisibility();
    applyTimeRange(state.range);

    const lastBand = activeBands[activeBands.length - 1];
    $("subLegend").textContent =
      lastBand && lastBand.disparity != null
        ? `최근(${lastBand.time}) ${isPbr ? "PBR" : "TTM PER"} 이격도: ${fmtSignedPct(lastBand.disparity)}`
        : `${isPbr ? "PBR" : "PER"} 이격도 시계열 데이터 없음`;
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
      const resp = await fetch(`../data/stocks/${code}.json`);
      if (!resp.ok) return;
      detail = await resp.json();
      detail._bandMap = new Map((detail.bands || []).map((b) => [b.time, b]));
      detail._pbrBandMap = new Map((detail.pbrBands || []).map((b) => [b.time, b]));
      state.cache.set(code, detail);
    }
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

    document.querySelectorAll(".range-btn").forEach((btn) => {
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
  }

  async function bootstrap() {
    initCharts();
    bindEvents();

    try {
      const resp = await fetch("../data/index.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const index = await resp.json();
      state.index = index;
      state.stocks = index.stocks || [];

      const c = index.counts;
      $("summaryStats").textContent =
        `KOSPI ${c.KOSPI} · KOSDAQ ${c.KOSDAQ} · NASDAQ ${c.NASDAQ || 0} · DOW ${c.DOW || 0} (총 ${c.total}종목)`;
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
