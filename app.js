/* ==========================================================================
   DO Analytics Hub — Multi-Unit Delivery Order Analysis
   Client-side Excel/CSV parser, IndexedDB persistence, Chart.js analytics
   ========================================================================== */

(() => {
  "use strict";

  const DB_NAME = "do_analytics_hub_v1";
  const STORE_NAME = "units";
  const UNIT_COLORS = [
    "#2563eb", // blue
    "#059669", // emerald
    "#7c3aed", // violet
    "#ea580c", // orange
    "#0891b2", // cyan
    "#db2777", // pink
    "#ca8a04", // yellow-amber
    "#4f46e5"  // indigo
  ];

  const LOCAL_SAMPLE_FILES = [
    "DO Report/DO Summary - Item (ALL.Net) As Of 20-12-26.xlsx",
    "DO Report/DO Summary - Item (Best Buy.Net) As Of 20-12-26.xlsx",
    "DO Report/DO Summary - Item (MKT.Net) As Of 20-12-26.xlsx"
  ];

  // Application State
  const state = {
    units: [], // { id, name, fileName, sheetName, reportDate, isAggregate, color, rows: [...], summary: {...} }
    selectedUnitIds: new Set(),
    filters: {
      ncgp: "ALL",
      company: "ALL",
      itemClass: "ALL",
      status: "ALL",
      search: ""
    },
    activeTab: "overview",
    ncgpChartMetric: "NET_DO",
    compareGroupBy: "NCGP_NAME",
    compareMetric: "NET_DO",
    pivotGroup: "NCGP_NAME",
    pivotSort: { col: "NET_DO", dir: "desc" },
    explorerSort: { col: "NET_DO", dir: "desc" },
    explorerPage: 1,
    explorerPageSize: 50,
    charts: {
      units: null,
      waterfall: null,
      ncgp: null,
      company: null
    }
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);
  const dom = {
    fileInput: $("fileInput"),
    emptyState: $("emptyState"),
    dropZone: $("dropZone"),
    dashboard: $("dashboard"),
    datasetBadge: $("datasetBadge"),
    btnLoadSamples: $("btnLoadSamples"),
    btnLoadSamplesEmpty: $("btnLoadSamplesEmpty"),
    btnExportXlsx: $("btnExportXlsx"),
    btnExportCsv: $("btnExportCsv"),
    btnClearAll: $("btnClearAll"),
    unitChips: $("unitChips"),
    doubleCountBanner: $("doubleCountBanner"),
    filterNcgp: $("filterNcgp"),
    filterCompany: $("filterCompany"),
    filterClass: $("filterClass"),
    filterStatus: $("filterStatus"),
    filterSearch: $("filterSearch"),
    btnResetFilters: $("btnResetFilters"),
    kpiGrossDo: $("kpiGrossDo"),
    kpiGrossQty: $("kpiGrossQty"),
    kpiSr: $("kpiSr"),
    kpiSrSub: $("kpiSrSub"),
    kpiDc: $("kpiDc"),
    kpiDcSub: $("kpiDcSub"),
    kpiNetDo: $("kpiNetDo"),
    kpiNetSub: $("kpiNetSub"),
    kpiRealization: $("kpiRealization"),
    kpiRealizationSub: $("kpiRealizationSub"),
    kpiRows: $("kpiRows"),
    kpiNegCount: $("kpiNegCount"),
    badgeWaterfallScope: $("badgeWaterfallScope"),
    ncgpChartMetric: $("ncgpChartMetric"),
    compareGroupBy: $("compareGroupBy"),
    compareMetric: $("compareMetric"),
    allGapNote: $("allGapNote"),
    tableTopPos: $("tableTopPos"),
    tableTopNeg: $("tableTopNeg"),
    tableUnitSummary: $("tableUnitSummary"),
    tableCrossUnit: $("tableCrossUnit"),
    tablePivot: $("tablePivot"),
    tableExplorer: $("tableExplorer"),
    explorerMeta: $("explorerMeta"),
    pageSizeSelect: $("pageSizeSelect"),
    pageInfo: $("pageInfo"),
    btnPrevPage: $("btnPrevPage"),
    btnNextPage: $("btnNextPage"),
    dragOverlay: $("dragOverlay"),
    toastContainer: $("toastContainer")
  };

  /* -------------------- Formatters -------------------- */
  const fmtNum = (val, decimals = 2) => {
    const n = Number(val) || 0;
    return n.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  };

  const fmtInt = (val) => (Number(val) || 0).toLocaleString("en-US");

  const fmtCompact = (val) => {
    const n = Number(val) || 0;
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
    return fmtNum(n, 2);
  };

  const fmtPct = (num, denom) => {
    if (!denom) return "0.0%";
    return `${((num / denom) * 100).toFixed(1)}%`;
  };

  const escapeHtml = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function toast(message, isError = false) {
    const el = document.createElement("div");
    el.className = `toast${isError ? " error" : ""}`;
    el.textContent = message;
    dom.toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  /* -------------------- IndexedDB Persistence -------------------- */
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveUnitsToDb() {
    try {
      const db = await openDb();
      if (!db) return;
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      for (const unit of state.units) {
        store.put(unit);
      }
    } catch (err) {
      console.warn("IndexedDB save skipped:", err);
    }
  }

  async function loadUnitsFromDb() {
    try {
      const db = await openDb();
      if (!db) return [];
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn("IndexedDB load skipped:", err);
      return [];
    }
  }

  /* -------------------- Excel / CSV Parsing -------------------- */
  function extractMetaFromFilename(fileName) {
    const base = fileName.replace(/\.(xlsx|xls|csv)$/i, "").trim();
    const parenMatch = base.match(/\(([^)]+)\)/);
    const dateMatch = base.match(/As\s+Of\s+([0-9.\-/]+)/i) || base.match(/(\d{2}-\d{2}-\d{2,4})/);
    const unitName = parenMatch ? parenMatch[1].trim() : base;
    const reportDate = dateMatch ? dateMatch[1].trim() : "";
    const isAggregate = /\ball(\.net)?\b|consolidated|total\s+all/i.test(unitName);
    return { unitName, reportDate, isAggregate };
  }

  function toNum(v) {
    if (v === null || v === undefined || v === "") return 0;
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    const cleaned = String(v).replace(/,/g, "").trim();
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }

  function normalizeKey(k) {
    return String(k || "").trim().toUpperCase().replace(/[\s\-]+/g, "_");
  }

  function pickField(normObj, candidates) {
    for (const c of candidates) {
      if (normObj[c] !== undefined && normObj[c] !== null && normObj[c] !== "") {
        return normObj[c];
      }
    }
    return "";
  }

  function computeSummary(rows) {
    let TOTAL_DO = 0, TOTAL_DO_QTY = 0, TOTAL_SR = 0, TOTAL_SR_QTY = 0;
    let TOTAL_DC = 0, TOTAL_DC_QTY = 0, DO = 0, NET_QTY = 0, NET_DISC = 0, NET_DO = 0;
    let negCount = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      TOTAL_DO += r.TOTAL_DO;
      TOTAL_DO_QTY += r.TOTAL_DO_QTY;
      TOTAL_SR += r.TOTAL_SR;
      TOTAL_SR_QTY += r.TOTAL_SR_QTY;
      TOTAL_DC += r.TOTAL_DC;
      TOTAL_DC_QTY += r.TOTAL_DC_QTY;
      DO += r.DO;
      NET_QTY += r.NET_QTY;
      NET_DISC += r.NET_DISC;
      NET_DO += r.NET_DO;
      if (r.NET_DO < 0) negCount++;
    }
    return {
      skus: rows.length,
      negCount,
      TOTAL_DO,
      TOTAL_DO_QTY,
      TOTAL_SR,
      TOTAL_SR_QTY,
      TOTAL_DC,
      TOTAL_DC_QTY,
      DO,
      NET_QTY,
      NET_DISC,
      NET_DO
    };
  }

  function parseWorkbookBuffer(arrayBuffer, fileName) {
    if (typeof XLSX === "undefined") {
      throw new Error("Excel parser library (SheetJS) failed to load. Check your internet connection.");
    }
    const wb = XLSX.read(arrayBuffer, { type: "array" });
    const sheetName = wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json(ws, { defval: "" });

    if (!rawRows.length) {
      throw new Error(`No rows found in ${fileName}`);
    }

    const { unitName, reportDate, isAggregate } = extractMetaFromFilename(fileName);
    const parsedRows = [];
    let skippedTotals = 0;

    for (let i = 0; i < rawRows.length; i++) {
      const raw = rawRows[i];
      const norm = {};
      for (const k of Object.keys(raw)) {
        norm[normalizeKey(k)] = raw[k];
      }

      const itemId = String(pickField(norm, ["ITEM_ID", "SKU", "ITEM_CODE", "CODE", "ID"])).trim();
      const itemName = String(pickField(norm, ["ITEM_NAME", "ITEM_DESCRIPTION", "DESCRIPTION", "PRODUCT_NAME", "NAME"])).trim();

      // Skip grand-total / empty footer rows
      if ((!itemId && !itemName) || /^(grand\s*)?total$/i.test(itemId) || /^(grand\s*)?total$/i.test(itemName)) {
        skippedTotals++;
        continue;
      }

      const itemClass = String(pickField(norm, ["ITEM_CLASS_NAME", "CLASS_NAME", "CATEGORY", "ITEM_CLASS"]) || "Uncategorized").trim();
      const itemClassId = String(pickField(norm, ["ITEM_CLASS_ID", "CLASS_ID"]) || "").trim();
      const ncgp = String(pickField(norm, ["NCGP_NAME", "BRAND", "GROUP_NAME", "NCGP", "PRODUCT_GROUP"]) || "Unassigned").trim();
      const company = String(pickField(norm, ["ITEM_COMPANY", "COMPANY", "COMPANY_CODE", "CO"]) || "N/A").trim();

      const totalDo = toNum(norm.TOTAL_DO ?? norm.GROSS_DO);
      const totalDoQty = toNum(norm.TOTAL_DO_QTY ?? norm.GROSS_DO_QTY ?? norm.DO_QTY);
      const totalSr = toNum(norm.TOTAL_SR ?? norm.SALES_RETURN ?? norm.SR);
      const totalSrQty = toNum(norm.TOTAL_SR_QTY ?? norm.SR_QTY);
      const totalDc = toNum(norm.TOTAL_DC ?? norm.DC ?? norm.DELIVERY_CHALLAN);
      const totalDcQty = toNum(norm.TOTAL_DC_QTY ?? norm.DC_QTY);

      const hasDo = norm.DO !== undefined && norm.DO !== "";
      const doVal = hasDo ? toNum(norm.DO) : (totalDo - totalSr - totalDc);
      const hasNetQty = norm.NET_QTY !== undefined && norm.NET_QTY !== "";
      const netQty = hasNetQty ? toNum(norm.NET_QTY) : (totalDoQty - totalSrQty - totalDcQty);
      const netDisc = toNum(norm.NET_DISC ?? norm.DISCOUNT);
      const hasNetDo = norm.NET_DO !== undefined && norm.NET_DO !== "";
      const netDo = hasNetDo ? toNum(norm.NET_DO) : (doVal - netDisc);

      parsedRows.push({
        unit: unitName,
        ITEM_ID: itemId || `ROW-${i + 1}`,
        ITEM_NAME: itemName || itemId || "Unnamed Item",
        ITEM_CLASS_NAME: itemClass,
        ITEM_CLASS_ID: itemClassId,
        NCGP_NAME: ncgp,
        ITEM_COMPANY: company,
        TOTAL_DO: totalDo,
        TOTAL_DO_QTY: totalDoQty,
        TOTAL_SR: totalSr,
        TOTAL_SR_QTY: totalSrQty,
        TOTAL_DC: totalDc,
        TOTAL_DC_QTY: totalDcQty,
        DO: doVal,
        NET_QTY: netQty,
        NET_DISC: netDisc,
        NET_DO: netDo
      });
    }

    if (!parsedRows.length) {
      throw new Error(`Could not find valid item rows in ${fileName}`);
    }

    return {
      id: `${unitName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: unitName,
      fileName,
      sheetName,
      reportDate,
      isAggregate,
      color: UNIT_COLORS[0],
      rows: parsedRows,
      skippedTotals,
      summary: computeSummary(parsedRows)
    };
  }

  function assignUnitColors() {
    state.units.forEach((u, idx) => {
      u.color = UNIT_COLORS[idx % UNIT_COLORS.length];
    });
  }

  function applySmartDefaultSelection(newlyAddedIds = []) {
    if (!state.units.length) {
      state.selectedUnitIds.clear();
      return;
    }
    const aggUnits = state.units.filter((u) => u.isAggregate);
    const subUnits = state.units.filter((u) => !u.isAggregate);

    // If nothing selected yet (initial load), select ALL.Net if present alongside sub-units so user sees true full totals without double-counting; otherwise select all sub-units.
    if (state.selectedUnitIds.size === 0) {
      if (aggUnits.length && subUnits.length) {
        state.selectedUnitIds.add(aggUnits[0].id);
      } else {
        state.units.forEach((u) => state.selectedUnitIds.add(u.id));
      }
      return;
    }

    // If user uploaded additional files later:
    const hasAggSelected = state.units.some((u) => u.isAggregate && state.selectedUnitIds.has(u.id));
    for (const id of newlyAddedIds) {
      const u = state.units.find((x) => x.id === id);
      if (!u) continue;
      if (u.isAggregate && state.selectedUnitIds.size > 0) {
        // Don't auto-merge ALL.Net on top of already-selected sub-units to avoid double counting
        continue;
      }
      if (!u.isAggregate && hasAggSelected) {
        // Keep ALL.Net selected cleanly; user can switch to sub-units with one click
        continue;
      }
      state.selectedUnitIds.add(id);
    }
  }

  async function ingestFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const newlyAddedIds = [];
    let successCount = 0;

    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const unit = parseWorkbookBuffer(buffer, file.name);
        // Replace existing unit with same name if re-uploaded
        const existingIdx = state.units.findIndex((u) => u.name.toLowerCase() === unit.name.toLowerCase());
        if (existingIdx >= 0) {
          const oldId = state.units[existingIdx].id;
          const wasSelected = state.selectedUnitIds.has(oldId);
          state.units[existingIdx] = unit;
          if (wasSelected) {
            state.selectedUnitIds.delete(oldId);
            state.selectedUnitIds.add(unit.id);
          }
        } else {
          state.units.push(unit);
          newlyAddedIds.push(unit.id);
        }
        successCount++;
      } catch (err) {
        console.error(err);
        toast(`Failed to import ${file.name}: ${err.message}`, true);
      }
    }

    if (successCount > 0) {
      // Sort units: aggregate first, then alphabetical
      state.units.sort((a, b) => {
        if (a.isAggregate !== b.isAggregate) return a.isAggregate ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      assignUnitColors();
      applySmartDefaultSelection(newlyAddedIds);
      await saveUnitsToDb();
      populateFilterOptions();
      renderAll();
      toast(`Loaded ${successCount} unit report${successCount > 1 ? "s" : ""} successfully.`);
    }
  }

  async function detectLocalSamples() {
    try {
      const res = await fetch(encodeURI(LOCAL_SAMPLE_FILES[0]), { method: "HEAD" });
      if (res.ok) {
        dom.btnLoadSamples.classList.remove("hidden");
        dom.btnLoadSamplesEmpty.classList.remove("hidden");
      }
    } catch (_) {
      // Running via file:// or deployed without local DO Report folder
    }
  }

  async function loadLocalSamples() {
    toast("Loading workspace DO Excel files...");
    const fakeFiles = [];
    for (const path of LOCAL_SAMPLE_FILES) {
      try {
        const res = await fetch(encodeURI(path));
        if (!res.ok) continue;
        const buf = await res.arrayBuffer();
        const fileName = path.split("/").pop();
        fakeFiles.push({
          name: fileName,
          arrayBuffer: async () => buf
        });
      } catch (err) {
        console.warn("Could not fetch sample:", path, err);
      }
    }
    if (!fakeFiles.length) {
      toast("Could not load local DO Report files. Please drag and drop them instead.", true);
      return;
    }
    state.selectedUnitIds.clear();
    await ingestFiles(fakeFiles);
  }

  /* -------------------- Filtering -------------------- */
  function matchesCommonFilters(row) {
    const f = state.filters;
    if (f.ncgp !== "ALL" && row.NCGP_NAME !== f.ncgp) return false;
    if (f.company !== "ALL" && row.ITEM_COMPANY !== f.company) return false;
    if (f.itemClass !== "ALL" && row.ITEM_CLASS_NAME !== f.itemClass) return false;
    if (f.status === "POS" && !(row.NET_DO > 0)) return false;
    if (f.status === "NEG" && !(row.NET_DO < 0)) return false;
    if (f.status === "SR" && !(row.TOTAL_SR > 0)) return false;
    if (f.status === "DC" && !(row.TOTAL_DC > 0)) return false;
    if (f.search) {
      const q = f.search.toLowerCase();
      if (
        !row.ITEM_ID.toLowerCase().includes(q) &&
        !row.ITEM_NAME.toLowerCase().includes(q) &&
        !row.ITEM_CLASS_NAME.toLowerCase().includes(q) &&
        !row.NCGP_NAME.toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    return true;
  }

  function getActiveFilteredRows() {
    const out = [];
    for (const unit of state.units) {
      if (!state.selectedUnitIds.has(unit.id)) continue;
      for (let i = 0; i < unit.rows.length; i++) {
        const r = unit.rows[i];
        if (matchesCommonFilters(r)) out.push(r);
      }
    }
    return out;
  }

  function populateFilterOptions() {
    const ncgps = new Set();
    const companies = new Set();
    const classes = new Set();
    for (const unit of state.units) {
      for (let i = 0; i < unit.rows.length; i++) {
        const r = unit.rows[i];
        ncgps.add(r.NCGP_NAME);
        companies.add(r.ITEM_COMPANY);
        classes.add(r.ITEM_CLASS_NAME);
      }
    }

    const fillSelect = (sel, values, allLabel, currentVal) => {
      const sorted = Array.from(values).sort((a, b) => a.localeCompare(b));
      sel.innerHTML = `<option value="ALL">${allLabel} (${sorted.length})</option>` +
        sorted.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
      sel.value = values.has(currentVal) ? currentVal : "ALL";
    };

    fillSelect(dom.filterNcgp, ncgps, "All Brands", state.filters.ncgp);
    fillSelect(dom.filterCompany, companies, "All Companies", state.filters.company);
    fillSelect(dom.filterClass, classes, "All Classes", state.filters.itemClass);
    state.filters.ncgp = dom.filterNcgp.value;
    state.filters.company = dom.filterCompany.value;
    state.filters.itemClass = dom.filterClass.value;
  }

  /* -------------------- Rendering -------------------- */
  function renderAll() {
    const hasData = state.units.length > 0;
    dom.emptyState.classList.toggle("hidden", hasData);
    dom.dashboard.classList.toggle("hidden", !hasData);
    dom.datasetBadge.classList.toggle("hidden", !hasData);
    dom.btnExportXlsx.disabled = !hasData;
    dom.btnClearAll.disabled = !hasData;

    if (!hasData) return;

    const totalSkus = state.units.reduce((acc, u) => acc + u.rows.length, 0);
    dom.datasetBadge.textContent = `${state.units.length} unit${state.units.length > 1 ? "s" : ""} · ${fmtInt(totalSkus)} rows`;

    renderUnitChips();
    const rows = getActiveFilteredRows();
    renderKpis(rows);
    renderOverviewCharts(rows);
    renderTopTables(rows);
    renderComparisonTab();
    renderPivotTab(rows);
    renderExplorerTab(rows);
  }

  function renderUnitChips() {
    const selectedAgg = state.units.some((u) => u.isAggregate && state.selectedUnitIds.has(u.id));
    const selectedSub = state.units.some((u) => !u.isAggregate && state.selectedUnitIds.has(u.id));
    const hasBothTypes = state.units.some((u) => u.isAggregate) && state.units.some((u) => !u.isAggregate);

    if (selectedAgg && selectedSub) {
      dom.doubleCountBanner.classList.remove("hidden");
      dom.doubleCountBanner.querySelector("span").textContent =
        "Consolidated unit (ALL.Net) is combined with sub-units — totals may double-count.";
    } else if (hasBothTypes && selectedAgg) {
      dom.doubleCountBanner.classList.remove("hidden");
      dom.doubleCountBanner.querySelector("span").textContent =
        "Showing ALL.Net consolidated view. Click sub-units to inspect individual channels.";
    } else {
      dom.doubleCountBanner.classList.add("hidden");
    }

    dom.unitChips.innerHTML = state.units
      .map((u) => {
        const active = state.selectedUnitIds.has(u.id);
        const netClass = u.summary.NET_DO >= 0 ? "text-emerald" : "text-rose";
        return `
          <div class="unit-chip ${active ? "active" : ""}" data-unit-id="${u.id}">
            <span class="unit-dot" style="background:${u.color}"></span>
            <div class="unit-chip-info">
              <span class="unit-chip-name">
                ${escapeHtml(u.name)}
                ${u.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}
              </span>
              <span class="unit-chip-meta">
                ${fmtInt(u.summary.skus)} SKUs · Net DO: <strong class="${netClass}">${fmtCompact(u.summary.NET_DO)}</strong>
                ${u.reportDate ? ` · ${escapeHtml(u.reportDate)}` : ""}
              </span>
            </div>
            <button class="unit-remove" data-remove-id="${u.id}" title="Remove ${escapeHtml(u.name)}">&times;</button>
          </div>
        `;
      })
      .join("");
  }

  function renderKpis(rows) {
    const s = computeSummary(rows);
    dom.kpiGrossDo.textContent = fmtCompact(s.TOTAL_DO);
    dom.kpiGrossDo.title = fmtNum(s.TOTAL_DO);
    dom.kpiGrossQty.textContent = `Qty: ${fmtNum(s.TOTAL_DO_QTY, 2)}`;

    dom.kpiSr.textContent = fmtCompact(s.TOTAL_SR);
    dom.kpiSr.title = fmtNum(s.TOTAL_SR);
    dom.kpiSrSub.textContent = `${fmtPct(s.TOTAL_SR, s.TOTAL_DO)} of Gross · Qty ${fmtNum(s.TOTAL_SR_QTY, 2)}`;

    dom.kpiDc.textContent = fmtCompact(s.TOTAL_DC);
    dom.kpiDc.title = fmtNum(s.TOTAL_DC);
    dom.kpiDcSub.textContent = `${fmtPct(s.TOTAL_DC, s.TOTAL_DO)} of Gross · Qty ${fmtNum(s.TOTAL_DC_QTY, 2)}`;

    dom.kpiNetDo.textContent = fmtCompact(s.NET_DO);
    dom.kpiNetDo.title = fmtNum(s.NET_DO);
    dom.kpiNetDo.className = `kpi-value ${s.NET_DO >= 0 ? "text-emerald" : "text-rose"}`;
    dom.kpiNetSub.textContent = `Net Qty: ${fmtNum(s.NET_QTY, 2)}`;

    const realization = s.TOTAL_DO ? (s.NET_DO / s.TOTAL_DO) * 100 : 0;
    dom.kpiRealization.textContent = `${realization.toFixed(1)}%`;
    dom.kpiRealization.className = `kpi-value ${realization >= 0 ? "text-emerald" : "text-rose"}`;
    dom.kpiRealizationSub.textContent = `Avg Net DO/SKU: ${fmtNum(s.skus ? s.NET_DO / s.skus : 0, 2)}`;

    dom.kpiRows.textContent = fmtInt(s.skus);
    dom.kpiNegCount.textContent = `${fmtInt(s.negCount)} negative Net DO (${fmtPct(s.negCount, s.skus)})`;

    const activeNames = state.units.filter((u) => state.selectedUnitIds.has(u.id)).map((u) => u.name);
    dom.badgeWaterfallScope.textContent = activeNames.length ? activeNames.join(" + ") : "No Unit Selected";
  }

  /* -------------------- Charts -------------------- */
  function destroyChart(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      state.charts[key] = null;
    }
  }

  function renderOverviewCharts(activeRows) {
    if (typeof Chart === "undefined") return;

    Chart.defaults.font.family = '"Inter", -apple-system, BlinkMacSystemFont, sans-serif';
    Chart.defaults.color = "#475569";

    // 1. Unit Comparison Grouped Bar (always shows ALL uploaded units with current non-unit filters)
    const unitStats = state.units.map((u) => {
      const filtered = u.rows.filter(matchesCommonFilters);
      return { unit: u, sum: computeSummary(filtered) };
    });

    destroyChart("units");
    state.charts.units = new Chart($("chartUnits"), {
      type: "bar",
      data: {
        labels: unitStats.map((x) => x.unit.name),
        datasets: [
          { label: "Gross DO", data: unitStats.map((x) => x.sum.TOTAL_DO), backgroundColor: "#2563eb", borderRadius: 5 },
          { label: "Delivery / DC", data: unitStats.map((x) => x.sum.TOTAL_DC), backgroundColor: "#6366f1", borderRadius: 5 },
          { label: "Sales Return", data: unitStats.map((x) => x.sum.TOTAL_SR), backgroundColor: "#f59e0b", borderRadius: 5 },
          {
            label: "Net DO",
            data: unitStats.map((x) => x.sum.NET_DO),
            backgroundColor: unitStats.map((x) => (x.sum.NET_DO >= 0 ? "#10b981" : "#ef4444")),
            borderRadius: 5
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 11, padding: 14 } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${fmtNum(ctx.parsed.y)}`
            }
          }
        },
        scales: {
          y: {
            ticks: { callback: (v) => fmtCompact(v) },
            grid: { color: "#f1f5f9" }
          },
          x: { grid: { display: false } }
        }
      }
    });

    // 2. DO Waterfall / Bridge for active selection
    const activeSum = computeSummary(activeRows);
    destroyChart("waterfall");
    state.charts.waterfall = new Chart($("chartWaterfall"), {
      type: "bar",
      data: {
        labels: ["Gross DO", "Sales Return (-)", "Delivery / DC (-)", "Net Discount (-)", "Net DO"],
        datasets: [
          {
            label: "Value",
            data: [
              activeSum.TOTAL_DO,
              -activeSum.TOTAL_SR,
              -activeSum.TOTAL_DC,
              -activeSum.NET_DISC,
              activeSum.NET_DO
            ],
            backgroundColor: [
              "#2563eb",
              "#f59e0b",
              "#6366f1",
              "#94a3b8",
              activeSum.NET_DO >= 0 ? "#10b981" : "#ef4444"
            ],
            borderRadius: 6
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => fmtNum(ctx.parsed.y)
            }
          }
        },
        scales: {
          y: {
            ticks: { callback: (v) => fmtCompact(v) },
            grid: { color: "#f1f5f9" }
          },
          x: { grid: { display: false } }
        }
      }
    });

    // 3. Top 12 NCGP Brand Groups
    const metric = state.ncgpChartMetric;
    const ncgpMap = new Map();
    for (const r of activeRows) {
      ncgpMap.set(r.NCGP_NAME, (ncgpMap.get(r.NCGP_NAME) || 0) + r[metric]);
    }
    const topNcgp = Array.from(ncgpMap.entries())
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 12)
      .sort((a, b) => b[1] - a[1]);

    destroyChart("ncgp");
    state.charts.ncgp = new Chart($("chartNcgp"), {
      type: "bar",
      data: {
        labels: topNcgp.map((x) => x[0]),
        datasets: [
          {
            label: metric.replace("_", " "),
            data: topNcgp.map((x) => x[1]),
            backgroundColor: topNcgp.map((x) => (x[1] >= 0 ? "#2563eb" : "#ef4444")),
            borderRadius: 5
          }
        ]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        onClick: (_, elements) => {
          if (!elements.length) return;
          const label = topNcgp[elements[0].index][0];
          state.filters.ncgp = state.filters.ncgp === label ? "ALL" : label;
          dom.filterNcgp.value = state.filters.ncgp;
          state.explorerPage = 1;
          renderAll();
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${fmtNum(ctx.parsed.x)} (click to filter)`
            }
          }
        },
        scales: {
          x: {
            ticks: { callback: (v) => fmtCompact(v) },
            grid: { color: "#f1f5f9" }
          },
          y: { grid: { display: false } }
        }
      }
    });

    // 4. Company Code Breakdown
    const compMap = new Map();
    for (const r of activeRows) {
      let entry = compMap.get(r.ITEM_COMPANY);
      if (!entry) {
        entry = { gross: 0, net: 0, dc: 0 };
        compMap.set(r.ITEM_COMPANY, entry);
      }
      entry.gross += r.TOTAL_DO;
      entry.net += r.NET_DO;
      entry.dc += r.TOTAL_DC;
    }
    const compArr = Array.from(compMap.entries()).sort((a, b) => b[1].gross - a[1].gross);

    destroyChart("company");
    state.charts.company = new Chart($("chartCompany"), {
      type: "bar",
      data: {
        labels: compArr.map((x) => `Co. ${x[0]}`),
        datasets: [
          { label: "Gross DO", data: compArr.map((x) => x[1].gross), backgroundColor: "#2563eb", borderRadius: 5 },
          { label: "Delivery / DC", data: compArr.map((x) => x[1].dc), backgroundColor: "#6366f1", borderRadius: 5 },
          {
            label: "Net DO",
            data: compArr.map((x) => x[1].net),
            backgroundColor: compArr.map((x) => (x[1].net >= 0 ? "#10b981" : "#ef4444")),
            borderRadius: 5
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 11, padding: 14 } },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${fmtNum(ctx.parsed.y)}`
            }
          }
        },
        scales: {
          y: {
            ticks: { callback: (v) => fmtCompact(v) },
            grid: { color: "#f1f5f9" }
          },
          x: { grid: { display: false } }
        }
      }
    });
  }

  /* -------------------- Top Leaderboards -------------------- */
  function renderTopTables(rows) {
    // Aggregate by ITEM_ID in case multiple sub-units are selected
    const byItem = new Map();
    for (const r of rows) {
      let item = byItem.get(r.ITEM_ID);
      if (!item) {
        item = {
          ITEM_ID: r.ITEM_ID,
          ITEM_NAME: r.ITEM_NAME,
          NCGP_NAME: r.NCGP_NAME,
          TOTAL_DO: 0,
          TOTAL_SR: 0,
          TOTAL_DC: 0,
          NET_DO: 0,
          NET_QTY: 0
        };
        byItem.set(r.ITEM_ID, item);
      }
      item.TOTAL_DO += r.TOTAL_DO;
      item.TOTAL_SR += r.TOTAL_SR;
      item.TOTAL_DC += r.TOTAL_DC;
      item.NET_DO += r.NET_DO;
      item.NET_QTY += r.NET_QTY;
    }

    const items = Array.from(byItem.values());
    const topPos = items.filter((x) => x.NET_DO > 0).sort((a, b) => b.NET_DO - a.NET_DO).slice(0, 10);
    const topNeg = items.filter((x) => x.NET_DO < 0).sort((a, b) => a.NET_DO - b.NET_DO).slice(0, 10);

    dom.tableTopPos.querySelector("tbody").innerHTML = topPos.length
      ? topPos
          .map(
            (r) => `
        <tr class="clickable" data-drill-item="${escapeHtml(r.ITEM_ID)}">
          <td class="item-cell">
            <span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span>
            <span class="item-code">${escapeHtml(r.ITEM_ID)}</span>
          </td>
          <td>${escapeHtml(r.NCGP_NAME)}</td>
          <td class="num">${fmtNum(r.TOTAL_DO)}</td>
          <td class="num"><span class="pill-pos">${fmtNum(r.NET_DO)}</span></td>
          <td class="num">${fmtNum(r.NET_QTY, 2)}</td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="5" class="hint-text">No positive Net DO items in current filter.</td></tr>`;

    dom.tableTopNeg.querySelector("tbody").innerHTML = topNeg.length
      ? topNeg
          .map(
            (r) => `
        <tr class="clickable" data-drill-item="${escapeHtml(r.ITEM_ID)}">
          <td class="item-cell">
            <span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span>
            <span class="item-code">${escapeHtml(r.ITEM_ID)}</span>
          </td>
          <td>${escapeHtml(r.NCGP_NAME)}</td>
          <td class="num">${fmtNum(r.TOTAL_DO)}</td>
          <td class="num">${fmtNum(r.TOTAL_DC + r.TOTAL_SR)}</td>
          <td class="num"><span class="pill-neg">${fmtNum(r.NET_DO)}</span></td>
        </tr>`
          )
          .join("")
      : `<tr><td colspan="5" class="hint-text">No negative Net DO items in current filter.</td></tr>`;
  }

  /* -------------------- Tab 2: Unit Comparison -------------------- */
  function renderComparisonTab() {
    const unitSummaries = state.units.map((u) => ({
      unit: u,
      sum: computeSummary(u.rows.filter(matchesCommonFilters))
    }));

    const agg = unitSummaries.find((x) => x.unit.isAggregate);
    const subs = unitSummaries.filter((x) => !x.unit.isAggregate);

    let summaryRowsHtml = unitSummaries
      .map(({ unit, sum }) => {
        const netCls = sum.NET_DO >= 0 ? "pill-pos" : "pill-neg";
        return `
          <tr>
            <td>
              <span class="unit-mini-badge">
                <span class="unit-dot" style="background:${unit.color}"></span>
                ${escapeHtml(unit.name)}
              </span>
              ${unit.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}
            </td>
            <td class="hint-text">${escapeHtml([unit.sheetName, unit.reportDate].filter(Boolean).join(" · ") || "—")}</td>
            <td class="num">${fmtInt(sum.skus)}</td>
            <td class="num">${fmtNum(sum.TOTAL_DO)}</td>
            <td class="num">${fmtNum(sum.TOTAL_SR)}</td>
            <td class="num">${fmtPct(sum.TOTAL_SR, sum.TOTAL_DO)}</td>
            <td class="num">${fmtNum(sum.TOTAL_DC)}</td>
            <td class="num">${fmtPct(sum.TOTAL_DC, sum.TOTAL_DO)}</td>
            <td class="num"><span class="${netCls}">${fmtNum(sum.NET_DO)}</span></td>
            <td class="num">${fmtNum(sum.NET_QTY, 2)}</td>
          </tr>
        `;
      })
      .join("");

    // If ALL.Net + sub-units exist, append "Sub-units Combined" and "Other / Unlisted Units Gap"
    if (agg && subs.length > 0) {
      const subTot = {
        skus: subs.reduce((a, b) => a + b.sum.skus, 0),
        TOTAL_DO: subs.reduce((a, b) => a + b.sum.TOTAL_DO, 0),
        TOTAL_SR: subs.reduce((a, b) => a + b.sum.TOTAL_SR, 0),
        TOTAL_DC: subs.reduce((a, b) => a + b.sum.TOTAL_DC, 0),
        NET_DO: subs.reduce((a, b) => a + b.sum.NET_DO, 0),
        NET_QTY: subs.reduce((a, b) => a + b.sum.NET_QTY, 0)
      };
      const gap = {
        TOTAL_DO: agg.sum.TOTAL_DO - subTot.TOTAL_DO,
        TOTAL_SR: agg.sum.TOTAL_SR - subTot.TOTAL_SR,
        TOTAL_DC: agg.sum.TOTAL_DC - subTot.TOTAL_DC,
        NET_DO: agg.sum.NET_DO - subTot.NET_DO,
        NET_QTY: agg.sum.NET_QTY - subTot.NET_QTY
      };
      summaryRowsHtml += `
        <tr class="row-total">
          <td>Uploaded Sub-Units Combined (${subs.length})</td>
          <td>—</td>
          <td class="num">${fmtInt(subTot.skus)}</td>
          <td class="num">${fmtNum(subTot.TOTAL_DO)}</td>
          <td class="num">${fmtNum(subTot.TOTAL_SR)}</td>
          <td class="num">${fmtPct(subTot.TOTAL_SR, subTot.TOTAL_DO)}</td>
          <td class="num">${fmtNum(subTot.TOTAL_DC)}</td>
          <td class="num">${fmtPct(subTot.TOTAL_DC, subTot.TOTAL_DO)}</td>
          <td class="num">${fmtNum(subTot.NET_DO)}</td>
          <td class="num">${fmtNum(subTot.NET_QTY, 2)}</td>
        </tr>
        <tr>
          <td><strong>Other Units Gap</strong> <span class="hint-text">(${escapeHtml(agg.unit.name)} − Sub-Units)</span></td>
          <td>—</td>
          <td class="num">—</td>
          <td class="num">${fmtNum(gap.TOTAL_DO)}</td>
          <td class="num">${fmtNum(gap.TOTAL_SR)}</td>
          <td class="num">${fmtPct(gap.TOTAL_SR, gap.TOTAL_DO)}</td>
          <td class="num">${fmtNum(gap.TOTAL_DC)}</td>
          <td class="num">${fmtPct(gap.TOTAL_DC, gap.TOTAL_DO)}</td>
          <td class="num"><strong>${fmtNum(gap.NET_DO)}</strong></td>
          <td class="num">${fmtNum(gap.NET_QTY, 2)}</td>
        </tr>
      `;
      dom.allGapNote.classList.remove("hidden");
      dom.allGapNote.innerHTML = `<strong>Reconciliation insight:</strong> Uploaded sub-units (${subs.map((s) => escapeHtml(s.unit.name)).join(" + ")}) account for <strong>${fmtPct(subTot.TOTAL_DO, agg.sum.TOTAL_DO)}</strong> of ${escapeHtml(agg.unit.name)}'s Gross DO. The remaining <strong>${fmtNum(gap.TOTAL_DO)}</strong> Gross DO (<strong>${fmtNum(gap.NET_DO)}</strong> Net DO) comes from other channels/units not yet uploaded (e.g., Export / Corporate Sales).`;
    } else {
      dom.allGapNote.classList.add("hidden");
    }

    dom.tableUnitSummary.querySelector("tbody").innerHTML = summaryRowsHtml;

    // Cross-unit pivot matrix
    const groupBy = state.compareGroupBy;
    const metric = state.compareMetric;
    const matrix = new Map(); // key -> { label, subLabel, vals: { [unitId]: number } }

    for (const u of state.units) {
      const filtered = u.rows.filter(matchesCommonFilters);
      for (const r of filtered) {
        const key = r[groupBy];
        let entry = matrix.get(key);
        if (!entry) {
          entry = {
            key,
            label: groupBy === "ITEM_ID" ? r.ITEM_NAME : key,
            subLabel: groupBy === "ITEM_ID" ? `${r.ITEM_ID} · ${r.NCGP_NAME}` : "",
            vals: {}
          };
          matrix.set(key, entry);
        }
        entry.vals[u.id] = (entry.vals[u.id] || 0) + r[metric];
      }
    }

    const showGapCol = Boolean(agg && subs.length > 0);
    const sortUnitId = agg ? agg.unit.id : state.units[0]?.id;
    const rowsArr = Array.from(matrix.values())
      .sort((a, b) => Math.abs(b.vals[sortUnitId] || 0) - Math.abs(a.vals[sortUnitId] || 0))
      .slice(0, 100);

    dom.tableCrossUnit.querySelector("thead").innerHTML = `
      <tr>
        <th>${groupBy === "NCGP_NAME" ? "NCGP / Brand" : groupBy === "ITEM_COMPANY" ? "Company" : groupBy === "ITEM_CLASS_NAME" ? "Item Class" : "Item"}</th>
        ${state.units.map((u) => `<th class="num">${escapeHtml(u.name)}</th>`).join("")}
        ${showGapCol ? `<th class="num">Other Units Gap</th>` : ""}
      </tr>
    `;

    dom.tableCrossUnit.querySelector("tbody").innerHTML = rowsArr.length
      ? rowsArr
          .map((row) => {
            let gapHtml = "";
            if (showGapCol) {
              const aggVal = row.vals[agg.unit.id] || 0;
              const subSum = subs.reduce((acc, s) => acc + (row.vals[s.unit.id] || 0), 0);
              const gVal = aggVal - subSum;
              gapHtml = `<td class="num ${gVal < 0 ? "text-rose" : ""}">${fmtNum(gVal)}</td>`;
            }
            return `
              <tr>
                <td class="item-cell">
                  <span class="item-title" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>
                  ${row.subLabel ? `<span class="item-code">${escapeHtml(row.subLabel)}</span>` : ""}
                </td>
                ${state.units
                  .map((u) => {
                    const v = row.vals[u.id] || 0;
                    const cls = v < 0 ? "text-rose" : v > 0 ? "" : "hint-text";
                    return `<td class="num ${cls}">${v === 0 ? "—" : fmtNum(v)}</td>`;
                  })
                  .join("")}
                ${gapHtml}
              </tr>
            `;
          })
          .join("")
      : `<tr><td colspan="${state.units.length + 2}" class="hint-text">No matching records.</td></tr>`;
  }

  /* -------------------- Tab 3: Brand & Class Pivot -------------------- */
  function renderPivotTab(rows) {
    const groupField = state.pivotGroup;
    const map = new Map();
    for (const r of rows) {
      const key = r[groupField];
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          skus: 0,
          TOTAL_DO: 0,
          TOTAL_DO_QTY: 0,
          TOTAL_SR: 0,
          TOTAL_DC: 0,
          NET_DO: 0,
          NET_QTY: 0
        };
        map.set(key, g);
      }
      g.skus++;
      g.TOTAL_DO += r.TOTAL_DO;
      g.TOTAL_DO_QTY += r.TOTAL_DO_QTY;
      g.TOTAL_SR += r.TOTAL_SR;
      g.TOTAL_DC += r.TOTAL_DC;
      g.NET_DO += r.NET_DO;
      g.NET_QTY += r.NET_QTY;
    }

    const list = Array.from(map.values()).map((g) => ({
      ...g,
      srPct: g.TOTAL_DO ? (g.TOTAL_SR / g.TOTAL_DO) * 100 : 0,
      dcPct: g.TOTAL_DO ? (g.TOTAL_DC / g.TOTAL_DO) * 100 : 0
    }));

    const { col, dir } = state.pivotSort;
    list.sort((a, b) => {
      const av = a[col];
      const bv = b[col];
      const cmp = typeof av === "string" ? av.localeCompare(bv) : av - bv;
      return dir === "asc" ? cmp : -cmp;
    });

    // Update header sort indicators
    dom.tablePivot.querySelectorAll("thead th[data-sort]").forEach((th) => {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.sort === col) {
        th.classList.add(dir === "asc" ? "sorted-asc" : "sorted-desc");
      }
    });

    dom.tablePivot.querySelector("tbody").innerHTML = list.length
      ? list
          .map(
            (g) => `
          <tr class="clickable" data-pivot-key="${escapeHtml(g.key)}">
            <td><strong>${escapeHtml(g.key)}</strong></td>
            <td class="num">${fmtInt(g.skus)}</td>
            <td class="num">${fmtNum(g.TOTAL_DO)}</td>
            <td class="num">${fmtNum(g.TOTAL_DO_QTY, 2)}</td>
            <td class="num">${fmtNum(g.TOTAL_SR)}</td>
            <td class="num">${g.srPct.toFixed(1)}%</td>
            <td class="num">${fmtNum(g.TOTAL_DC)}</td>
            <td class="num">${g.dcPct.toFixed(1)}%</td>
            <td class="num"><span class="${g.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtNum(g.NET_DO)}</span></td>
            <td class="num">${fmtNum(g.NET_QTY, 2)}</td>
          </tr>
        `
          )
          .join("")
      : `<tr><td colspan="10" class="hint-text">No groups match the current filters.</td></tr>`;
  }

  /* -------------------- Tab 4: Item Explorer -------------------- */
  function renderExplorerTab(rows) {
    const { col, dir } = state.explorerSort;
    const sorted = rows.slice().sort((a, b) => {
      const av = a[col];
      const bv = b[col];
      const cmp = typeof av === "string" ? av.localeCompare(bv) : av - bv;
      return dir === "asc" ? cmp : -cmp;
    });

    const pageSize = state.explorerPageSize;
    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    if (state.explorerPage > totalPages) state.explorerPage = totalPages;
    if (state.explorerPage < 1) state.explorerPage = 1;

    const start = (state.explorerPage - 1) * pageSize;
    const pageRows = sorted.slice(start, start + pageSize);

    dom.explorerMeta.textContent = sorted.length
      ? `Showing ${fmtInt(start + 1)}–${fmtInt(Math.min(start + pageSize, sorted.length))} of ${fmtInt(sorted.length)} filtered items`
      : "Showing 0 items";
    dom.pageInfo.textContent = `Page ${state.explorerPage} of ${totalPages}`;
    dom.btnPrevPage.disabled = state.explorerPage <= 1;
    dom.btnNextPage.disabled = state.explorerPage >= totalPages;

    dom.tableExplorer.querySelectorAll("thead th[data-sort]").forEach((th) => {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.sort === col) {
        th.classList.add(dir === "asc" ? "sorted-asc" : "sorted-desc");
      }
    });

    const colorByUnit = new Map(state.units.map((u) => [u.name, u.color]));

    dom.tableExplorer.querySelector("tbody").innerHTML = pageRows.length
      ? pageRows
          .map(
            (r) => `
          <tr>
            <td>
              <span class="unit-mini-badge">
                <span class="unit-dot" style="background:${colorByUnit.get(r.unit) || "#64748b"}"></span>
                ${escapeHtml(r.unit)}
              </span>
            </td>
            <td><span class="item-code">${escapeHtml(r.ITEM_ID)}</span></td>
            <td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span></td>
            <td>${escapeHtml(r.NCGP_NAME)}</td>
            <td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_CLASS_NAME)}">${escapeHtml(r.ITEM_CLASS_NAME)}</span></td>
            <td>${escapeHtml(r.ITEM_COMPANY)}</td>
            <td class="num">${fmtNum(r.TOTAL_DO)}</td>
            <td class="num">${fmtNum(r.TOTAL_SR)}</td>
            <td class="num">${fmtNum(r.TOTAL_DC)}</td>
            <td class="num"><span class="${r.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtNum(r.NET_DO)}</span></td>
            <td class="num">${fmtNum(r.NET_QTY, 2)}</td>
          </tr>
        `
          )
          .join("")
      : `<tr><td colspan="11" class="hint-text">No items match the current filters.</td></tr>`;
  }

  /* -------------------- Export -------------------- */
  function exportFiltered(format = "xlsx") {
    const rows = getActiveFilteredRows();
    if (!rows.length) {
      toast("Nothing to export for the current filters.", true);
      return;
    }

    const exportData = rows.map((r) => ({
      UNIT: r.unit,
      ITEM_ID: r.ITEM_ID,
      ITEM_NAME: r.ITEM_NAME,
      ITEM_CLASS_NAME: r.ITEM_CLASS_NAME,
      ITEM_CLASS_ID: r.ITEM_CLASS_ID,
      NCGP_NAME: r.NCGP_NAME,
      ITEM_COMPANY: r.ITEM_COMPANY,
      TOTAL_DO: r.TOTAL_DO,
      TOTAL_DO_QTY: r.TOTAL_DO_QTY,
      TOTAL_SR: r.TOTAL_SR,
      TOTAL_SR_QTY: r.TOTAL_SR_QTY,
      TOTAL_DC: r.TOTAL_DC,
      TOTAL_DC_QTY: r.TOTAL_DC_QTY,
      DO: r.DO,
      NET_QTY: r.NET_QTY,
      NET_DISC: r.NET_DISC,
      NET_DO: r.NET_DO
    }));

    const stamp = new Date().toISOString().slice(0, 10);
    if (format === "xlsx" && typeof XLSX !== "undefined") {
      const ws = XLSX.utils.json_to_sheet(exportData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Filtered_DO");
      XLSX.writeFile(wb, `DO_Analysis_Export_${stamp}.xlsx`);
      toast(`Exported ${fmtInt(rows.length)} rows to Excel.`);
    } else {
      const headers = Object.keys(exportData[0]);
      const csvLines = [
        headers.join(","),
        ...exportData.map((row) =>
          headers
            .map((h) => {
              const v = String(row[h] ?? "");
              return /[,"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
            })
            .join(",")
        )
      ];
      const blob = new Blob([csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `DO_Analysis_Export_${stamp}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast(`Exported ${fmtInt(rows.length)} rows to CSV.`);
    }
  }

  /* -------------------- Tab Switching -------------------- */
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabName}`);
    });
  }

  /* -------------------- Event Wiring -------------------- */
  function bindEvents() {
    // File upload
    dom.fileInput.addEventListener("change", (e) => {
      ingestFiles(e.target.files);
      e.target.value = "";
    });

    // Dropzone click/keyboard
    dom.dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dom.dropZone.classList.add("dragover");
    });
    dom.dropZone.addEventListener("dragleave", () => dom.dropZone.classList.remove("dragover"));
    dom.dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dom.dropZone.classList.remove("dragover");
      ingestFiles(e.dataTransfer.files);
    });

    // Global drag & drop when dashboard is visible
    let dragDepth = 0;
    window.addEventListener("dragenter", (e) => {
      if (!state.units.length) return;
      e.preventDefault();
      dragDepth++;
      dom.dragOverlay.classList.remove("hidden");
    });
    window.addEventListener("dragover", (e) => {
      if (!state.units.length) return;
      e.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      if (!state.units.length) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dom.dragOverlay.classList.add("hidden");
    });
    window.addEventListener("drop", (e) => {
      if (!state.units.length) return;
      e.preventDefault();
      dragDepth = 0;
      dom.dragOverlay.classList.add("hidden");
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        ingestFiles(e.dataTransfer.files);
      }
    });

    // Sample loaders
    dom.btnLoadSamples.addEventListener("click", loadLocalSamples);
    dom.btnLoadSamplesEmpty.addEventListener("click", loadLocalSamples);

    // Export & Clear
    dom.btnExportXlsx.addEventListener("click", () => exportFiltered("xlsx"));
    dom.btnExportCsv.addEventListener("click", () => exportFiltered("csv"));
    dom.btnClearAll.addEventListener("click", async () => {
      state.units = [];
      state.selectedUnitIds.clear();
      await saveUnitsToDb();
      renderAll();
      toast("Cleared all uploaded units.");
    });

    // Unit chip toggle / remove
    dom.unitChips.addEventListener("click", async (e) => {
      const rmBtn = e.target.closest("[data-remove-id]");
      if (rmBtn) {
        e.stopPropagation();
        const id = rmBtn.dataset.removeId;
        state.units = state.units.filter((u) => u.id !== id);
        state.selectedUnitIds.delete(id);
        if (state.selectedUnitIds.size === 0 && state.units.length) {
          applySmartDefaultSelection();
        }
        assignUnitColors();
        await saveUnitsToDb();
        populateFilterOptions();
        renderAll();
        return;
      }

      const chip = e.target.closest("[data-unit-id]");
      if (!chip) return;
      const id = chip.dataset.unitId;
      if (state.selectedUnitIds.has(id)) {
        if (state.selectedUnitIds.size > 1) {
          state.selectedUnitIds.delete(id);
        } else {
          toast("At least one unit must stay selected.");
          return;
        }
      } else {
        const clickedUnit = state.units.find((u) => u.id === id);
        // Smart UX: if switching to ALL.Net from sub-units, or switching to a sub-unit from ALL.Net, replace cleanly (hold Shift/Ctrl to force multi-select)
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey && clickedUnit) {
          const onlyAggSelected =
            state.selectedUnitIds.size === 1 &&
            state.units.some((u) => u.isAggregate && state.selectedUnitIds.has(u.id));
          if (clickedUnit.isAggregate) {
            state.selectedUnitIds.clear();
            state.selectedUnitIds.add(id);
          } else if (onlyAggSelected) {
            state.selectedUnitIds.clear();
            state.selectedUnitIds.add(id);
          } else {
            state.selectedUnitIds.add(id);
          }
        } else {
          state.selectedUnitIds.add(id);
        }
      }
      state.explorerPage = 1;
      renderAll();
    });

    // Filters
    const onFilterChange = () => {
      state.filters.ncgp = dom.filterNcgp.value;
      state.filters.company = dom.filterCompany.value;
      state.filters.itemClass = dom.filterClass.value;
      state.filters.status = dom.filterStatus.value;
      state.filters.search = dom.filterSearch.value.trim();
      state.explorerPage = 1;
      renderAll();
    };
    dom.filterNcgp.addEventListener("change", onFilterChange);
    dom.filterCompany.addEventListener("change", onFilterChange);
    dom.filterClass.addEventListener("change", onFilterChange);
    dom.filterStatus.addEventListener("change", onFilterChange);

    let searchTimer = null;
    dom.filterSearch.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(onFilterChange, 160);
    });

    dom.btnResetFilters.addEventListener("click", () => {
      state.filters = { ncgp: "ALL", company: "ALL", itemClass: "ALL", status: "ALL", search: "" };
      dom.filterNcgp.value = "ALL";
      dom.filterCompany.value = "ALL";
      dom.filterClass.value = "ALL";
      dom.filterStatus.value = "ALL";
      dom.filterSearch.value = "";
      state.explorerPage = 1;
      renderAll();
    });

    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Chart & Matrix controls
    dom.ncgpChartMetric.addEventListener("change", (e) => {
      state.ncgpChartMetric = e.target.value;
      renderOverviewCharts(getActiveFilteredRows());
    });
    dom.compareGroupBy.addEventListener("change", (e) => {
      state.compareGroupBy = e.target.value;
      renderComparisonTab();
    });
    dom.compareMetric.addEventListener("change", (e) => {
      state.compareMetric = e.target.value;
      renderComparisonTab();
    });

    // Pivot group toggle
    $("pivotGroupToggle").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-group]");
      if (!btn) return;
      state.pivotGroup = btn.dataset.group;
      $("pivotGroupToggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderPivotTab(getActiveFilteredRows());
    });

    // Pivot sorting
    dom.tablePivot.querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]");
      if (!th) return;
      const col = th.dataset.sort;
      if (state.pivotSort.col === col) {
        state.pivotSort.dir = state.pivotSort.dir === "asc" ? "desc" : "asc";
      } else {
        state.pivotSort = { col, dir: col === "key" ? "asc" : "desc" };
      }
      renderPivotTab(getActiveFilteredRows());
    });

    // Pivot row click -> drill down into Explorer
    dom.tablePivot.querySelector("tbody").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-pivot-key]");
      if (!tr) return;
      const key = tr.dataset.pivotKey;
      if (state.pivotGroup === "NCGP_NAME") {
        state.filters.ncgp = key;
        dom.filterNcgp.value = key;
      } else if (state.pivotGroup === "ITEM_CLASS_NAME") {
        state.filters.itemClass = key;
        dom.filterClass.value = key;
      } else if (state.pivotGroup === "ITEM_COMPANY") {
        state.filters.company = key;
        dom.filterCompany.value = key;
      }
      state.explorerPage = 1;
      switchTab("explorer");
      renderAll();
    });

    // Top leaderboards click -> drill down into Explorer
    const drillItemHandler = (e) => {
      const tr = e.target.closest("tr[data-drill-item]");
      if (!tr) return;
      const id = tr.dataset.drillItem;
      state.filters.search = id;
      dom.filterSearch.value = id;
      state.explorerPage = 1;
      switchTab("explorer");
      renderAll();
    };
    dom.tableTopPos.addEventListener("click", drillItemHandler);
    dom.tableTopNeg.addEventListener("click", drillItemHandler);

    // Explorer sorting & pagination
    dom.tableExplorer.querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]");
      if (!th) return;
      const col = th.dataset.sort;
      if (state.explorerSort.col === col) {
        state.explorerSort.dir = state.explorerSort.dir === "asc" ? "desc" : "asc";
      } else {
        state.explorerSort = { col, dir: ["unit", "ITEM_ID", "ITEM_NAME", "NCGP_NAME", "ITEM_CLASS_NAME", "ITEM_COMPANY"].includes(col) ? "asc" : "desc" };
      }
      state.explorerPage = 1;
      renderExplorerTab(getActiveFilteredRows());
    });

    dom.pageSizeSelect.addEventListener("change", (e) => {
      state.explorerPageSize = Number(e.target.value) || 50;
      state.explorerPage = 1;
      renderExplorerTab(getActiveFilteredRows());
    });
    dom.btnPrevPage.addEventListener("click", () => {
      state.explorerPage--;
      renderExplorerTab(getActiveFilteredRows());
    });
    dom.btnNextPage.addEventListener("click", () => {
      state.explorerPage++;
      renderExplorerTab(getActiveFilteredRows());
    });
  }

  /* -------------------- Init -------------------- */
  async function init() {
    bindEvents();
    detectLocalSamples();
    const saved = await loadUnitsFromDb();
    if (saved.length) {
      state.units = saved;
      assignUnitColors();
      applySmartDefaultSelection();
      populateFilterOptions();
      renderAll();
    }
  }

  init();
})();
