(() => {
  "use strict";

  const state = {
    index: null,
    stocks: [],
    market: "ALL",
    query: "",
    sort: "disparity_asc",
    fwdOnly: false,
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

  function fmtKRW(v) {
    if (v == null || Number.isNaN(v)) return "-";
    return `${Math.round(v).toLocaleString("ko-KR")}원`;
  }

  function fmtNum(v, suffix = "", digits = 1) {
    if (v == null || Number.isNaN(v)) return "-";
    return `${Number(v).toFixed(digits)}${suffix}`;
  }

  function fmtMarketCap(v) {
    if (!v) return "-";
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
      localization: {
        priceFormatter: (p) => `${Math.round(p).toLocaleString("ko-KR")}원`,
      },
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
      title: "적정가(중앙PER)",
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

    // Synchronize visible time range between main & sub chart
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

    // Hover legend updates
    mainChart.subscribeCrosshairMove((param) => {
      if (!param || !param.time || !state.currentDetail) return;
      const t = param.time;
      const c = param.seriesData.get(candleSeries);
      const bandMap = state.currentDetail._bandMap;
      const b = bandMap ? bandMap.get(t) : null;
      const parts = [`<span>${t}</span>`];
      if (c) parts.push(`종가 <b>${fmtKRW(c.close)}</b>`);
      if (b && b.fair) parts.push(`적정가 <b style="color:#f59e0b">${fmtKRW(b.fair)}</b>`);
      if (b && b.per) parts.push(`PER <b>${b.per.toFixed(1)}x</b>`);
      if (b && b.disparity != null) {
        const col = b.disparity <= 0 ? "#10b981" : "#f43f5e";
        parts.push(`이격도 <b style="color:${col}">${fmtSignedPct(b.disparity)}</b>`);
      }
      $("mainLegend").innerHTML = parts.join(" &nbsp;·&nbsp; ");
      if (b && b.disparity != null) {
        $("subLegend").textContent = `${t}  |  역사적 평균 PER 대비 이격도: ${fmtSignedPct(b.disparity)}`;
      }
    });

    // Responsive resize
    const resizeCharts = () => {
      const mw = $("mainChart").clientWidth;
      const sw = $("subChart").clientWidth;
      if (mw > 0) mainChart.applyOptions({ width: mw, height: 390 });
      if (sw > 0) subChart.applyOptions({ width: sw, height: 185 });
    };
    window.addEventListener("resize", resizeCharts);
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
    const proj = state.currentDetail && state.currentDetail.forwardProjection;
    if ($("toggleFwdLine").checked && proj && proj.fair) {
      fwdPriceLine = fairSeries.createPriceLine({
        price: proj.fair,
        color: "#38bdf8",
        lineWidth: 2,
        lineStyle: LightweightCharts.LineStyle.Dotted,
        axisLabelVisible: true,
        title: `12M Fwd 적정가 (${fmtKRW(proj.fair)})`,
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

  function getFilteredStocks() {
    const q = state.query.trim().toLowerCase();
    let list = state.stocks.filter((s) => {
      if (state.market !== "ALL" && s.market !== state.market) return false;
      if (state.fwdOnly && s.fwdDisparityPct == null) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.code.includes(q)) return false;
      return true;
    });

    const numOrInf = (v, asc = true) => (v == null ? (asc ? 1e9 : -1e9) : v);

    list.sort((a, b) => {
      if (state.sort === "disparity_asc") {
        return numOrInf(a.primaryDisparityPct, true) - numOrInf(b.primaryDisparityPct, true);
      }
      if (state.sort === "disparity_desc") {
        return numOrInf(b.primaryDisparityPct, false) - numOrInf(a.primaryDisparityPct, false);
      }
      if (state.sort === "fwd_per_asc") {
        return numOrInf(a.forwardPer, true) - numOrInf(b.forwardPer, true);
      }
      if (a.market !== b.market) return a.market === "KOSPI" ? -1 : 1;
      return a.rank - b.rank;
    });

    return list;
  }

  function renderStockList() {
    const list = getFilteredStocks();
    const container = $("stockList");
    if (!list.length) {
      container.innerHTML = `<div class="empty-state">조건에 맞는 종목이 없습니다.</div>`;
      return;
    }

    const html = list
      .map((s) => {
        const st = statusInfo(s.status);
        const active = s.code === state.selectedCode ? "active" : "";
        const basisShort = s.fwdDisparityPct != null ? "Fwd" : "TTM";
        const dispText =
          s.primaryDisparityPct != null ? `${fmtSignedPct(s.primaryDisparityPct)} (${basisShort})` : "N/A";
        return `
          <div class="stock-item ${active}" data-code="${s.code}" role="option" aria-selected="${Boolean(active)}">
            <div class="item-left">
              <div class="item-name">${s.name}</div>
              <div class="item-meta">
                <span>${s.code}</span>
                <span>${s.market} #${s.rank}</span>
              </div>
            </div>
            <div class="item-right">
              <div class="item-price">${fmtKRW(s.price)}</div>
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
    const st = statusInfo(meta.status);
    $("stockName").textContent = meta.name;
    $("stockCode").textContent = meta.ticker;
    $("stockMarket").textContent = `${meta.market} 시총 #${meta.rank}`;
    $("stockStatus").textContent = st.text;
    $("stockStatus").className = `status-pill ${st.cls}`;
    $("stockSubMeta").textContent = `섹터: ${meta.sector}  ·  시가총액: ${fmtMarketCap(meta.marketCap)}  ·  기준일: ${meta.lastDate}`;

    $("stockPrice").textContent = fmtKRW(meta.price);
    const chEl = $("stockChange");
    chEl.textContent = `전일대비 ${fmtSignedPct(meta.changePct)}`;
    chEl.className = `price-change ${meta.changePct >= 0 ? "up" : "down"}`;

    $("kpiBasis").textContent = meta.metricBasis;
    const dispEl = $("kpiDisparity");
    dispEl.textContent = fmtSignedPct(meta.primaryDisparityPct);
    dispEl.style.color =
      meta.status === "undervalued"
        ? "var(--under)"
        : meta.status === "overvalued"
        ? "var(--over)"
        : "var(--text)";
    $("kpiDisparitySub").textContent =
      meta.primaryDisparityPct != null
        ? meta.primaryDisparityPct < 0
          ? `적정주가 대비 ${Math.abs(meta.primaryDisparityPct).toFixed(1)}% 할인`
          : `적정주가 대비 ${meta.primaryDisparityPct.toFixed(1)}% 할증`
        : "EPS 적자 또는 데이터 부족";

    $("kpiFwdPer").textContent = meta.forwardPer ? `${fmtNum(meta.forwardPer, "x")}` : "미제공";
    $("kpiFwdFair").textContent = meta.fwdFairPrice
      ? `적정가 ${fmtKRW(meta.fwdFairPrice)} (${fmtSignedPct(meta.fwdDisparityPct)})`
      : "12M Forward 추정치 없음";

    $("kpiTtmPer").textContent = meta.trailingPer ? `${fmtNum(meta.trailingPer, "x")}` : "-";
    $("kpiTtmFair").textContent = meta.fairPrice
      ? `적정가 ${fmtKRW(meta.fairPrice)} (${fmtSignedPct(meta.disparityPct)})`
      : "-";

    $("kpiBand").textContent = meta.avgPer
      ? `${fmtNum(meta.lowPer, "x")} · ${fmtNum(meta.avgPer, "x")} · ${fmtNum(meta.highPer, "x")}`
      : "-";
    $("kpiPercentile").textContent =
      meta.perPercentile != null ? `역사적 PER 하위 ${meta.perPercentile.toFixed(0)}% 위치` : "백분위 산출 불가";

    $("kpiPbrRoe").textContent = `${fmtNum(meta.pbr, "x", 2)} / ${fmtNum(meta.roe, "%", 1)}`;
    $("kpiEps").textContent = `TTM EPS ${fmtKRW(meta.trailingEps)} · Fwd EPS ${fmtKRW(meta.forwardEps)}`;
  }

  async function selectStock(code) {
    state.selectedCode = code;
    renderStockList();

    let detail = state.cache.get(code);
    if (!detail) {
      const resp = await fetch(`../data/stocks/${code}.json`);
      if (!resp.ok) return;
      detail = await resp.json();
      detail._bandMap = new Map(detail.bands.map((b) => [b.time, b]));
      state.cache.set(code, detail);
    }
    state.currentDetail = detail;

    renderHeaderAndKpis(detail.meta);

    candleSeries.setData(detail.candles);
    fairSeries.setData(detail.bands.filter((b) => b.fair != null).map((b) => ({ time: b.time, value: b.fair })));
    upperSeries.setData(detail.bands.filter((b) => b.upper != null).map((b) => ({ time: b.time, value: b.upper })));
    lowerSeries.setData(detail.bands.filter((b) => b.lower != null).map((b) => ({ time: b.time, value: b.lower })));
    disparitySeries.setData(
      detail.bands.filter((b) => b.disparity != null).map((b) => ({ time: b.time, value: b.disparity }))
    );

    applyVisibility();
    applyTimeRange(state.range);

    const lastBand = detail.bands[detail.bands.length - 1];
    $("subLegend").textContent =
      lastBand && lastBand.disparity != null
        ? `최근(${lastBand.time}) TTM 이격도: ${fmtSignedPct(lastBand.disparity)}`
        : "이격도 시계열 데이터 없음";
  }

  function bindEvents() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.market = btn.dataset.market;
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderStockList();
      });
    });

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

    document.querySelectorAll(".range-btn").forEach((btn) => {
      btn.addEventListener("click", () => applyTimeRange(btn.dataset.range));
    });

    ["toggleCandle", "toggleFair", "toggleBands", "toggleFwdLine"].forEach((id) => {
      $(id).addEventListener("change", applyVisibility);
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

      $("summaryStats").textContent =
        `KOSPI ${index.counts.KOSPI} · KOSDAQ ${index.counts.KOSDAQ} (12M Fwd PER 보유: ${index.counts.withForwardPer}종목)`;
      $("updatedAt").textContent = `업데이트: ${new Date(index.updatedAt).toLocaleString("ko-KR")}`;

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
