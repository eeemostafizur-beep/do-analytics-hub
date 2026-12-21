/* ==========================================================================
   DO Analytics Hub — Full-Stack Client
   Auth + Roles, Sidebar Navigation, Server-Retained Excel Files, Analytics
   ========================================================================== */

(() => {
  "use strict";

  const UNIT_COLORS = [
    "#2563eb", "#059669", "#7c3aed", "#ea580c",
    "#0891b2", "#db2777", "#ca8a04", "#4f46e5"
  ];

  const VIEW_META = {
    overview: {
      title: "Overview & Charts",
      subtitle: "Multi-Unit Delivery Order, Sales Return & Dispatch Analysis",
      isAnalytics: true
    },
    compare: {
      title: "Unit Comparison",
      subtitle: "Side-by-side scorecard & cross-unit reconciliation matrix",
      isAnalytics: true
    },
    groups: {
      title: "Brand & Class Pivot",
      subtitle: "Grouped performance across NCGP brands, item classes & company codes",
      isAnalytics: true
    },
    explorer: {
      title: "Item Explorer",
      subtitle: "Searchable, sortable SKU-level DO data with Excel/CSV export",
      isAnalytics: true
    },
    files: {
      title: "Retained Excel Files",
      subtitle: "Permanently stored DO workbooks in the server database",
      isAnalytics: false
    },
    admin: {
      title: "User Management",
      subtitle: "Create accounts, assign roles, and control access",
      isAnalytics: false
    }
  };

  const ROLE_LABELS = {
    super_admin: "Super Admin",
    admin: "Admin",
    analyst: "Analyst",
    viewer: "Viewer"
  };

  const state = {
    user: null,
    units: [], // Server-retained reports with parsed rows
    users: [], // Admin user list
    selectedUnitIds: new Set(),
    activeView: "overview",
    filters: {
      ncgp: "ALL",
      company: "ALL",
      itemClass: "ALL",
      status: "ALL",
      search: ""
    },
    ncgpChartMetric: "NET_DO",
    compareGroupBy: "NCGP_NAME",
    compareMetric: "NET_DO",
    pivotGroup: "NCGP_NAME",
    pivotSort: { col: "NET_DO", dir: "desc" },
    explorerSort: { col: "NET_DO", dir: "desc" },
    explorerPage: 1,
    explorerPageSize: 50,
    charts: { units: null, waterfall: null, ncgp: null, company: null }
  };

  const $ = (id) => document.getElementById(id);

  /* -------------------- Formatters -------------------- */
  const fmtNum = (val, decimals = 2) =>
    (Number(val) || 0).toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });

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

  const fmtPct = (num, denom) => (denom ? `${((num / denom) * 100).toFixed(1)}%` : "0.0%");

  const fmtBytes = (bytes) => {
    const b = Number(bytes) || 0;
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${b} B`;
  };

  const fmtDateTime = (iso) => {
    if (!iso) return "Never";
    try {
      const d = new Date(iso);
      return d.toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    } catch {
      return iso;
    }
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
    $("toastContainer").appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }

  function canUpload() {
    return state.user && ["super_admin", "admin", "analyst"].includes(state.user.role);
  }

  function isAdmin() {
    return state.user && ["super_admin", "admin"].includes(state.user.role);
  }

  /* -------------------- API Helper -------------------- */
  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      ...options
    });
    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const data = isJson ? await res.json().catch(() => ({})) : {};
    if (res.status === 401 && url !== "/api/auth/login" && url !== "/api/auth/me") {
      showAuthScreen();
      throw new Error(data.error || "Session expired. Please sign in again.");
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  /* -------------------- Auth UI & Flow -------------------- */
  function showAuthScreen(mode = "login") {
    state.user = null;
    $("appShell").classList.add("hidden");
    $("authScreen").classList.remove("hidden");
    setAuthMode(mode);
  }

  function setAuthMode(mode) {
    const isLogin = mode === "login";
    $("authTabLogin").classList.toggle("active", isLogin);
    $("authTabRegister").classList.toggle("active", !isLogin);
    $("loginForm").classList.toggle("hidden", !isLogin);
    $("registerForm").classList.toggle("hidden", isLogin);
    $("authError").classList.add("hidden");
  }

  function showAuthError(msg) {
    const box = $("authError");
    box.textContent = msg;
    box.classList.remove("hidden");
  }

  function enterApp(user) {
    state.user = user;
    $("authScreen").classList.add("hidden");
    $("appShell").classList.remove("hidden");
    renderUserChrome();
    loadRetainedReports();
    if (isAdmin()) loadAdminUsers();
  }

  function renderUserChrome() {
    const u = state.user;
    if (!u) return;
    const initials = (u.fullName || u.email)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0].toUpperCase())
      .join("") || "U";
    $("userAvatar").textContent = initials;
    $("userName").textContent = u.fullName;
    $("userEmail").textContent = u.email;
    const badge = $("userRoleBadge");
    badge.textContent = ROLE_LABELS[u.role] || u.role;
    badge.className = `role-badge role-${u.role}`;

    $("navAdminSection").classList.toggle("hidden", !isAdmin());
    $("btnUploadTop").classList.toggle("hidden", !canUpload());
    $("emptyUploadActions").classList.toggle("hidden", !canUpload());
    $("filesUploadBox").classList.toggle("hidden", !canUpload());

    // Only super_admin can assign super_admin role in create user modal
    const superOpt = $("adminNewRole").querySelector('option[value="super_admin"]');
    if (superOpt) superOpt.hidden = u.role !== "super_admin";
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
    const n = Number(String(v).replace(/,/g, "").trim());
    return Number.isFinite(n) ? n : 0;
  }

  function normalizeKey(k) {
    return String(k || "").trim().toUpperCase().replace(/[\s\-]+/g, "_");
  }

  function pickField(normObj, candidates) {
    for (const c of candidates) {
      if (normObj[c] !== undefined && normObj[c] !== null && normObj[c] !== "") return normObj[c];
    }
    return "";
  }

  function computeSummary(rows) {
    let TOTAL_DO = 0, TOTAL_DO_QTY = 0, TOTAL_SR = 0, TOTAL_SR_QTY = 0;
    let TOTAL_DC = 0, TOTAL_DC_QTY = 0, DO = 0, NET_QTY = 0, NET_DISC = 0, NET_DO = 0, negCount = 0;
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
      skus: rows.length, negCount,
      TOTAL_DO, TOTAL_DO_QTY, TOTAL_SR, TOTAL_SR_QTY,
      TOTAL_DC, TOTAL_DC_QTY, DO, NET_QTY, NET_DISC, NET_DO
    };
  }

  function parseWorkbookBuffer(arrayBuffer, fileName) {
    if (typeof XLSX === "undefined") {
      throw new Error("Excel parser library (SheetJS) failed to load.");
    }
    const wb = XLSX.read(arrayBuffer, { type: "array" });
    const sheetName = wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json(ws, { defval: "" });
    if (!rawRows.length) throw new Error(`No rows found in ${fileName}`);

    const { unitName, reportDate, isAggregate } = extractMetaFromFilename(fileName);
    const parsedRows = [];

    for (let i = 0; i < rawRows.length; i++) {
      const raw = rawRows[i];
      const norm = {};
      for (const k of Object.keys(raw)) norm[normalizeKey(k)] = raw[k];

      const itemId = String(pickField(norm, ["ITEM_ID", "SKU", "ITEM_CODE", "CODE", "ID"])).trim();
      const itemName = String(pickField(norm, ["ITEM_NAME", "ITEM_DESCRIPTION", "DESCRIPTION", "PRODUCT_NAME", "NAME"])).trim();

      if ((!itemId && !itemName) || /^(grand\s*)?total$/i.test(itemId) || /^(grand\s*)?total$/i.test(itemName)) {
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

      const doVal = norm.DO !== undefined && norm.DO !== "" ? toNum(norm.DO) : (totalDo - totalSr - totalDc);
      const netQty = norm.NET_QTY !== undefined && norm.NET_QTY !== "" ? toNum(norm.NET_QTY) : (totalDoQty - totalSrQty - totalDcQty);
      const netDisc = toNum(norm.NET_DISC ?? norm.DISCOUNT);
      const netDo = norm.NET_DO !== undefined && norm.NET_DO !== "" ? toNum(norm.NET_DO) : (doVal - netDisc);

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

    if (!parsedRows.length) throw new Error(`Could not find valid item rows in ${fileName}`);
    return { name: unitName, sheetName, reportDate, isAggregate, rows: parsedRows };
  }

  /* -------------------- Server Data Sync -------------------- */
  function assignUnitColors() {
    state.units.forEach((u, idx) => {
      u.color = UNIT_COLORS[idx % UNIT_COLORS.length];
    });
  }

  function applySmartDefaultSelection() {
    if (!state.units.length) {
      state.selectedUnitIds.clear();
      return;
    }
    const validIds = new Set(state.units.map((u) => u.id));
    for (const id of Array.from(state.selectedUnitIds)) {
      if (!validIds.has(id)) state.selectedUnitIds.delete(id);
    }
    if (state.selectedUnitIds.size > 0) return;

    const agg = state.units.find((u) => u.isAggregate);
    const hasSub = state.units.some((u) => !u.isAggregate);
    if (agg && hasSub) {
      state.selectedUnitIds.add(agg.id);
    } else {
      state.units.forEach((u) => state.selectedUnitIds.add(u.id));
    }
  }

  async function loadRetainedReports(showToast = false) {
    try {
      const data = await apiFetch("/api/reports/all-data");
      state.units = data.reports || [];
      assignUnitColors();
      applySmartDefaultSelection();
      populateFilterOptions();
      renderAll();
      if (showToast) toast(`Synced ${state.units.length} retained file${state.units.length === 1 ? "" : "s"} from server.`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function ingestAndUploadFiles(fileList) {
    if (!canUpload()) {
      toast("Your account has Viewer (read-only) access and cannot upload files.", true);
      return;
    }
    const files = Array.from(fileList || []);
    if (!files.length) return;

    toast(`Parsing & uploading ${files.length} file${files.length > 1 ? "s" : ""}...`);
    let uploaded = 0;

    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const parsed = parseWorkbookBuffer(buffer, file.name);
        const formData = new FormData();
        formData.append("file", file, file.name);
        formData.append("meta", JSON.stringify({
          name: parsed.name,
          sheetName: parsed.sheetName,
          reportDate: parsed.reportDate,
          isAggregate: parsed.isAggregate
        }));
        formData.append("rows", JSON.stringify(parsed.rows));

        await apiFetch("/api/reports", { method: "POST", body: formData });
        uploaded++;
      } catch (err) {
        console.error(err);
        toast(`Failed to upload ${file.name}: ${err.message}`, true);
      }
    }

    if (uploaded > 0) {
      state.selectedUnitIds.clear();
      await loadRetainedReports(false);
      toast(`Saved & retained ${uploaded} Excel file${uploaded > 1 ? "s" : ""} in database.`);
    }
  }

  async function deleteRetainedReport(reportId, fileName) {
    if (!confirm(`Permanently delete retained file "${fileName}" from the server database?`)) return;
    try {
      await apiFetch(`/api/reports/${reportId}`, { method: "DELETE" });
      state.selectedUnitIds.delete(reportId);
      await loadRetainedReports(false);
      toast(`Deleted ${fileName}.`);
    } catch (err) {
      toast(err.message, true);
    }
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
      ) return false;
    }
    return true;
  }

  function getActiveFilteredRows() {
    const out = [];
    for (const unit of state.units) {
      if (!state.selectedUnitIds.has(unit.id)) continue;
      for (let i = 0; i < unit.rows.length; i++) {
        if (matchesCommonFilters(unit.rows[i])) out.push(unit.rows[i]);
      }
    }
    return out;
  }

  function populateFilterOptions() {
    const ncgps = new Set(), companies = new Set(), classes = new Set();
    for (const u of state.units) {
      for (let i = 0; i < u.rows.length; i++) {
        ncgps.add(u.rows[i].NCGP_NAME);
        companies.add(u.rows[i].ITEM_COMPANY);
        classes.add(u.rows[i].ITEM_CLASS_NAME);
      }
    }
    const fill = (sel, vals, label, cur) => {
      const sorted = Array.from(vals).sort((a, b) => a.localeCompare(b));
      sel.innerHTML = `<option value="ALL">${label} (${sorted.length})</option>` +
        sorted.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
      sel.value = vals.has(cur) ? cur : "ALL";
    };
    fill($("filterNcgp"), ncgps, "All Brands", state.filters.ncgp);
    fill($("filterCompany"), companies, "All Companies", state.filters.company);
    fill($("filterClass"), classes, "All Classes", state.filters.itemClass);
    state.filters.ncgp = $("filterNcgp").value;
    state.filters.company = $("filterCompany").value;
    state.filters.itemClass = $("filterClass").value;
  }

  /* -------------------- View Switching & Rendering -------------------- */
  function switchView(viewName) {
    if (viewName === "admin" && !isAdmin()) viewName = "overview";
    state.activeView = viewName;
    const meta = VIEW_META[viewName] || VIEW_META.overview;
    $("viewTitle").textContent = meta.title;
    $("viewSubtitle").textContent = meta.subtitle;

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    document.querySelectorAll(".view-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `view-${viewName}`);
    });

    // Close mobile sidebar
    $("sidebar").classList.remove("mobile-open");
    $("sidebarBackdrop").classList.add("hidden");

    updateLayoutVisibility();
    if (viewName === "admin") loadAdminUsers();
    if (viewName === "files") renderFilesLibrary();
  }

  function updateLayoutVisibility() {
    const meta = VIEW_META[state.activeView] || VIEW_META.overview;
    const hasData = state.units.length > 0;
    $("analyticsChrome").classList.toggle("hidden", !(meta.isAnalytics && hasData));
    $("emptyState").classList.toggle("hidden", !(meta.isAnalytics && !hasData));

    // Hide analytics view panels if empty so dropzone is clean
    if (meta.isAnalytics && !hasData) {
      document.querySelectorAll(".view-panel").forEach((p) => p.classList.remove("active"));
    } else {
      document.querySelectorAll(".view-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `view-${state.activeView}`);
      });
    }
  }

  function renderAll() {
    const hasData = state.units.length > 0;
    const totalRows = state.units.reduce((acc, u) => acc + u.rows.length, 0);
    $("navFileCount").textContent = String(state.units.length);
    $("datasetBadge").classList.toggle("hidden", !hasData);
    $("datasetBadge").textContent = `${state.units.length} unit${state.units.length === 1 ? "" : "s"} · ${fmtInt(totalRows)} rows`;
    $("btnExportXlsx").disabled = !hasData;

    updateLayoutVisibility();
    renderFilesLibrary();

    if (!hasData) return;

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
    const hasBoth = state.units.some((u) => u.isAggregate) && state.units.some((u) => !u.isAggregate);

    if (selectedAgg && selectedSub) {
      $("doubleCountBanner").classList.remove("hidden");
      $("doubleCountBanner").querySelector("span").textContent =
        "Consolidated unit (ALL.Net) is combined with sub-units — totals may double-count.";
    } else if (hasBoth && selectedAgg) {
      $("doubleCountBanner").classList.remove("hidden");
      $("doubleCountBanner").querySelector("span").textContent =
        "Showing ALL.Net consolidated view. Click sub-units to inspect individual channels.";
    } else {
      $("doubleCountBanner").classList.add("hidden");
    }

    $("unitChips").innerHTML = state.units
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
          </div>
        `;
      })
      .join("");
  }

  function renderKpis(rows) {
    const s = computeSummary(rows);
    $("kpiGrossDo").textContent = fmtCompact(s.TOTAL_DO);
    $("kpiGrossDo").title = fmtNum(s.TOTAL_DO);
    $("kpiGrossQty").textContent = `Qty: ${fmtNum(s.TOTAL_DO_QTY, 2)}`;

    $("kpiSr").textContent = fmtCompact(s.TOTAL_SR);
    $("kpiSr").title = fmtNum(s.TOTAL_SR);
    $("kpiSrSub").textContent = `${fmtPct(s.TOTAL_SR, s.TOTAL_DO)} of Gross · Qty ${fmtNum(s.TOTAL_SR_QTY, 2)}`;

    $("kpiDc").textContent = fmtCompact(s.TOTAL_DC);
    $("kpiDc").title = fmtNum(s.TOTAL_DC);
    $("kpiDcSub").textContent = `${fmtPct(s.TOTAL_DC, s.TOTAL_DO)} of Gross · Qty ${fmtNum(s.TOTAL_DC_QTY, 2)}`;

    $("kpiNetDo").textContent = fmtCompact(s.NET_DO);
    $("kpiNetDo").title = fmtNum(s.NET_DO);
    $("kpiNetDo").className = `kpi-value ${s.NET_DO >= 0 ? "text-emerald" : "text-rose"}`;
    $("kpiNetSub").textContent = `Net Qty: ${fmtNum(s.NET_QTY, 2)}`;

    const realization = s.TOTAL_DO ? (s.NET_DO / s.TOTAL_DO) * 100 : 0;
    $("kpiRealization").textContent = `${realization.toFixed(1)}%`;
    $("kpiRealization").className = `kpi-value ${realization >= 0 ? "text-emerald" : "text-rose"}`;
    $("kpiRealizationSub").textContent = `Avg Net DO/SKU: ${fmtNum(s.skus ? s.NET_DO / s.skus : 0, 2)}`;

    $("kpiRows").textContent = fmtInt(s.skus);
    $("kpiNegCount").textContent = `${fmtInt(s.negCount)} negative Net DO (${fmtPct(s.negCount, s.skus)})`;

    const activeNames = state.units.filter((u) => state.selectedUnitIds.has(u.id)).map((u) => u.name);
    $("badgeWaterfallScope").textContent = activeNames.length ? activeNames.join(" + ") : "No Unit Selected";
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

    const unitStats = state.units.map((u) => ({
      unit: u,
      sum: computeSummary(u.rows.filter(matchesCommonFilters))
    }));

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
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtNum(ctx.parsed.y)}` } }
        },
        scales: {
          y: { ticks: { callback: (v) => fmtCompact(v) }, grid: { color: "#f1f5f9" } },
          x: { grid: { display: false } }
        }
      }
    });

    const activeSum = computeSummary(activeRows);
    destroyChart("waterfall");
    state.charts.waterfall = new Chart($("chartWaterfall"), {
      type: "bar",
      data: {
        labels: ["Gross DO", "Sales Return (-)", "Delivery / DC (-)", "Net Discount (-)", "Net DO"],
        datasets: [{
          label: "Value",
          data: [activeSum.TOTAL_DO, -activeSum.TOTAL_SR, -activeSum.TOTAL_DC, -activeSum.NET_DISC, activeSum.NET_DO],
          backgroundColor: ["#2563eb", "#f59e0b", "#6366f1", "#94a3b8", activeSum.NET_DO >= 0 ? "#10b981" : "#ef4444"],
          borderRadius: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => fmtNum(ctx.parsed.y) } }
        },
        scales: {
          y: { ticks: { callback: (v) => fmtCompact(v) }, grid: { color: "#f1f5f9" } },
          x: { grid: { display: false } }
        }
      }
    });

    const metric = state.ncgpChartMetric;
    const ncgpMap = new Map();
    for (const r of activeRows) ncgpMap.set(r.NCGP_NAME, (ncgpMap.get(r.NCGP_NAME) || 0) + r[metric]);
    const topNcgp = Array.from(ncgpMap.entries())
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 12)
      .sort((a, b) => b[1] - a[1]);

    destroyChart("ncgp");
    state.charts.ncgp = new Chart($("chartNcgp"), {
      type: "bar",
      data: {
        labels: topNcgp.map((x) => x[0]),
        datasets: [{
          label: metric.replace("_", " "),
          data: topNcgp.map((x) => x[1]),
          backgroundColor: topNcgp.map((x) => (x[1] >= 0 ? "#2563eb" : "#ef4444")),
          borderRadius: 5
        }]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        onClick: (_, elements) => {
          if (!elements.length) return;
          const label = topNcgp[elements[0].index][0];
          state.filters.ncgp = state.filters.ncgp === label ? "ALL" : label;
          $("filterNcgp").value = state.filters.ncgp;
          state.explorerPage = 1;
          renderAll();
        },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => `${fmtNum(ctx.parsed.x)} (click to filter)` } }
        },
        scales: {
          x: { ticks: { callback: (v) => fmtCompact(v) }, grid: { color: "#f1f5f9" } },
          y: { grid: { display: false } }
        }
      }
    });

    const compMap = new Map();
    for (const r of activeRows) {
      let e = compMap.get(r.ITEM_COMPANY);
      if (!e) { e = { gross: 0, net: 0, dc: 0 }; compMap.set(r.ITEM_COMPANY, e); }
      e.gross += r.TOTAL_DO; e.net += r.NET_DO; e.dc += r.TOTAL_DC;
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
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtNum(ctx.parsed.y)}` } }
        },
        scales: {
          y: { ticks: { callback: (v) => fmtCompact(v) }, grid: { color: "#f1f5f9" } },
          x: { grid: { display: false } }
        }
      }
    });
  }

  function renderTopTables(rows) {
    const byItem = new Map();
    for (const r of rows) {
      let item = byItem.get(r.ITEM_ID);
      if (!item) {
        item = { ITEM_ID: r.ITEM_ID, ITEM_NAME: r.ITEM_NAME, NCGP_NAME: r.NCGP_NAME, TOTAL_DO: 0, TOTAL_SR: 0, TOTAL_DC: 0, NET_DO: 0, NET_QTY: 0 };
        byItem.set(r.ITEM_ID, item);
      }
      item.TOTAL_DO += r.TOTAL_DO; item.TOTAL_SR += r.TOTAL_SR; item.TOTAL_DC += r.TOTAL_DC;
      item.NET_DO += r.NET_DO; item.NET_QTY += r.NET_QTY;
    }
    const items = Array.from(byItem.values());
    const topPos = items.filter((x) => x.NET_DO > 0).sort((a, b) => b.NET_DO - a.NET_DO).slice(0, 10);
    const topNeg = items.filter((x) => x.NET_DO < 0).sort((a, b) => a.NET_DO - b.NET_DO).slice(0, 10);

    $("tableTopPos").querySelector("tbody").innerHTML = topPos.length
      ? topPos.map((r) => `
          <tr class="clickable" data-drill-item="${escapeHtml(r.ITEM_ID)}">
            <td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span><span class="item-code">${escapeHtml(r.ITEM_ID)}</span></td>
            <td>${escapeHtml(r.NCGP_NAME)}</td>
            <td class="num">${fmtNum(r.TOTAL_DO)}</td>
            <td class="num"><span class="pill-pos">${fmtNum(r.NET_DO)}</span></td>
            <td class="num">${fmtNum(r.NET_QTY, 2)}</td>
          </tr>`).join("")
      : `<tr><td colspan="5" class="hint-text">No positive Net DO items in current filter.</td></tr>`;

    $("tableTopNeg").querySelector("tbody").innerHTML = topNeg.length
      ? topNeg.map((r) => `
          <tr class="clickable" data-drill-item="${escapeHtml(r.ITEM_ID)}">
            <td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span><span class="item-code">${escapeHtml(r.ITEM_ID)}</span></td>
            <td>${escapeHtml(r.NCGP_NAME)}</td>
            <td class="num">${fmtNum(r.TOTAL_DO)}</td>
            <td class="num">${fmtNum(r.TOTAL_DC + r.TOTAL_SR)}</td>
            <td class="num"><span class="pill-neg">${fmtNum(r.NET_DO)}</span></td>
          </tr>`).join("")
      : `<tr><td colspan="5" class="hint-text">No negative Net DO items in current filter.</td></tr>`;
  }

  /* -------------------- View 2: Unit Comparison -------------------- */
  function renderComparisonTab() {
    const unitSummaries = state.units.map((u) => ({
      unit: u,
      sum: computeSummary(u.rows.filter(matchesCommonFilters))
    }));
    const agg = unitSummaries.find((x) => x.unit.isAggregate);
    const subs = unitSummaries.filter((x) => !x.unit.isAggregate);

    let html = unitSummaries.map(({ unit, sum }) => `
      <tr>
        <td>
          <span class="unit-mini-badge"><span class="unit-dot" style="background:${unit.color}"></span>${escapeHtml(unit.name)}</span>
          ${unit.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}
        </td>
        <td class="hint-text">${escapeHtml([unit.sheetName, unit.reportDate].filter(Boolean).join(" · ") || "—")}</td>
        <td class="num">${fmtInt(sum.skus)}</td>
        <td class="num">${fmtNum(sum.TOTAL_DO)}</td>
        <td class="num">${fmtNum(sum.TOTAL_SR)}</td>
        <td class="num">${fmtPct(sum.TOTAL_SR, sum.TOTAL_DO)}</td>
        <td class="num">${fmtNum(sum.TOTAL_DC)}</td>
        <td class="num">${fmtPct(sum.TOTAL_DC, sum.TOTAL_DO)}</td>
        <td class="num"><span class="${sum.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtNum(sum.NET_DO)}</span></td>
        <td class="num">${fmtNum(sum.NET_QTY, 2)}</td>
      </tr>`).join("");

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
      html += `
        <tr class="row-total">
          <td>Uploaded Sub-Units Combined (${subs.length})</td><td>—</td>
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
          <td><strong>Other Units Gap</strong> <span class="hint-text">(${escapeHtml(agg.unit.name)} − Sub-Units)</span></td><td>—</td>
          <td class="num">—</td>
          <td class="num">${fmtNum(gap.TOTAL_DO)}</td>
          <td class="num">${fmtNum(gap.TOTAL_SR)}</td>
          <td class="num">${fmtPct(gap.TOTAL_SR, gap.TOTAL_DO)}</td>
          <td class="num">${fmtNum(gap.TOTAL_DC)}</td>
          <td class="num">${fmtPct(gap.TOTAL_DC, gap.TOTAL_DO)}</td>
          <td class="num"><strong>${fmtNum(gap.NET_DO)}</strong></td>
          <td class="num">${fmtNum(gap.NET_QTY, 2)}</td>
        </tr>`;
      $("allGapNote").classList.remove("hidden");
      $("allGapNote").innerHTML = `<strong>Reconciliation insight:</strong> Uploaded sub-units (${subs.map((s) => escapeHtml(s.unit.name)).join(" + ")}) account for <strong>${fmtPct(subTot.TOTAL_DO, agg.sum.TOTAL_DO)}</strong> of ${escapeHtml(agg.unit.name)}'s Gross DO. The remaining <strong>${fmtNum(gap.TOTAL_DO)}</strong> Gross DO (<strong>${fmtNum(gap.NET_DO)}</strong> Net DO) comes from other units not yet uploaded.`;
    } else {
      $("allGapNote").classList.add("hidden");
    }
    $("tableUnitSummary").querySelector("tbody").innerHTML = html;

    const groupBy = state.compareGroupBy;
    const metric = state.compareMetric;
    const matrix = new Map();
    for (const u of state.units) {
      for (const r of u.rows.filter(matchesCommonFilters)) {
        const key = r[groupBy];
        let entry = matrix.get(key);
        if (!entry) {
          entry = { key, label: groupBy === "ITEM_ID" ? r.ITEM_NAME : key, subLabel: groupBy === "ITEM_ID" ? `${r.ITEM_ID} · ${r.NCGP_NAME}` : "", vals: {} };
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

    $("tableCrossUnit").querySelector("thead").innerHTML = `
      <tr>
        <th>${groupBy === "NCGP_NAME" ? "NCGP / Brand" : groupBy === "ITEM_COMPANY" ? "Company" : groupBy === "ITEM_CLASS_NAME" ? "Item Class" : "Item"}</th>
        ${state.units.map((u) => `<th class="num">${escapeHtml(u.name)}</th>`).join("")}
        ${showGapCol ? `<th class="num">Other Units Gap</th>` : ""}
      </tr>`;

    $("tableCrossUnit").querySelector("tbody").innerHTML = rowsArr.length
      ? rowsArr.map((row) => {
          let gapHtml = "";
          if (showGapCol) {
            const gVal = (row.vals[agg.unit.id] || 0) - subs.reduce((acc, s) => acc + (row.vals[s.unit.id] || 0), 0);
            gapHtml = `<td class="num ${gVal < 0 ? "text-rose" : ""}">${fmtNum(gVal)}</td>`;
          }
          return `
            <tr>
              <td class="item-cell"><span class="item-title" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>${row.subLabel ? `<span class="item-code">${escapeHtml(row.subLabel)}</span>` : ""}</td>
              ${state.units.map((u) => {
                const v = row.vals[u.id] || 0;
                return `<td class="num ${v < 0 ? "text-rose" : v === 0 ? "hint-text" : ""}">${v === 0 ? "—" : fmtNum(v)}</td>`;
              }).join("")}
              ${gapHtml}
            </tr>`;
        }).join("")
      : `<tr><td colspan="${state.units.length + 2}" class="hint-text">No matching records.</td></tr>`;
  }

  /* -------------------- View 3: Brand & Class Pivot -------------------- */
  function renderPivotTab(rows) {
    const map = new Map();
    for (const r of rows) {
      const key = r[state.pivotGroup];
      let g = map.get(key);
      if (!g) {
        g = { key, skus: 0, TOTAL_DO: 0, TOTAL_DO_QTY: 0, TOTAL_SR: 0, TOTAL_DC: 0, NET_DO: 0, NET_QTY: 0 };
        map.set(key, g);
      }
      g.skus++; g.TOTAL_DO += r.TOTAL_DO; g.TOTAL_DO_QTY += r.TOTAL_DO_QTY;
      g.TOTAL_SR += r.TOTAL_SR; g.TOTAL_DC += r.TOTAL_DC; g.NET_DO += r.NET_DO; g.NET_QTY += r.NET_QTY;
    }
    const list = Array.from(map.values()).map((g) => ({
      ...g,
      srPct: g.TOTAL_DO ? (g.TOTAL_SR / g.TOTAL_DO) * 100 : 0,
      dcPct: g.TOTAL_DO ? (g.TOTAL_DC / g.TOTAL_DO) * 100 : 0
    }));
    const { col, dir } = state.pivotSort;
    list.sort((a, b) => {
      const cmp = typeof a[col] === "string" ? a[col].localeCompare(b[col]) : a[col] - b[col];
      return dir === "asc" ? cmp : -cmp;
    });
    $("tablePivot").querySelectorAll("thead th[data-sort]").forEach((th) => {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.sort === col) th.classList.add(dir === "asc" ? "sorted-asc" : "sorted-desc");
    });
    $("tablePivot").querySelector("tbody").innerHTML = list.length
      ? list.map((g) => `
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
          </tr>`).join("")
      : `<tr><td colspan="10" class="hint-text">No groups match the current filters.</td></tr>`;
  }

  /* -------------------- View 4: Item Explorer -------------------- */
  function renderExplorerTab(rows) {
    const { col, dir } = state.explorerSort;
    const sorted = rows.slice().sort((a, b) => {
      const cmp = typeof a[col] === "string" ? a[col].localeCompare(b[col]) : a[col] - b[col];
      return dir === "asc" ? cmp : -cmp;
    });
    const pageSize = state.explorerPageSize;
    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    if (state.explorerPage > totalPages) state.explorerPage = totalPages;
    if (state.explorerPage < 1) state.explorerPage = 1;
    const start = (state.explorerPage - 1) * pageSize;
    const pageRows = sorted.slice(start, start + pageSize);

    $("explorerMeta").textContent = sorted.length
      ? `Showing ${fmtInt(start + 1)}–${fmtInt(Math.min(start + pageSize, sorted.length))} of ${fmtInt(sorted.length)} filtered items`
      : "Showing 0 items";
    $("pageInfo").textContent = `Page ${state.explorerPage} of ${totalPages}`;
    $("btnPrevPage").disabled = state.explorerPage <= 1;
    $("btnNextPage").disabled = state.explorerPage >= totalPages;

    $("tableExplorer").querySelectorAll("thead th[data-sort]").forEach((th) => {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.sort === col) th.classList.add(dir === "asc" ? "sorted-asc" : "sorted-desc");
    });

    const colorByUnit = new Map(state.units.map((u) => [u.name, u.color]));
    $("tableExplorer").querySelector("tbody").innerHTML = pageRows.length
      ? pageRows.map((r) => `
          <tr>
            <td><span class="unit-mini-badge"><span class="unit-dot" style="background:${colorByUnit.get(r.unit) || "#64748b"}"></span>${escapeHtml(r.unit)}</span></td>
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
          </tr>`).join("")
      : `<tr><td colspan="11" class="hint-text">No items match the current filters.</td></tr>`;
  }

  /* -------------------- View 5: Retained Excel Files Library -------------------- */
  function renderFilesLibrary() {
    const count = state.units.length;
    const totalSize = state.units.reduce((a, u) => a + (u.fileSize || 0), 0);
    $("filesLibraryMeta").textContent = `${count} Excel file${count === 1 ? "" : "s"} retained (${fmtBytes(totalSize)} total stored in database)`;

    $("tableRetainedFiles").querySelector("tbody").innerHTML = count
      ? state.units.map((u) => {
          const canDel = isAdmin() || (state.user && u.uploadedBy === state.user.id);
          return `
            <tr>
              <td>
                <span class="unit-mini-badge"><span class="unit-dot" style="background:${u.color}"></span>${escapeHtml(u.name)}</span>
                ${u.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}
              </td>
              <td><strong>${escapeHtml(u.fileName)}</strong></td>
              <td class="hint-text">${escapeHtml([u.sheetName, u.reportDate].filter(Boolean).join(" · ") || "—")}</td>
              <td class="num">${fmtInt(u.summary.skus)}</td>
              <td class="num"><span class="${u.summary.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtCompact(u.summary.NET_DO)}</span></td>
              <td class="num">${fmtBytes(u.fileSize)}</td>
              <td class="hint-text">${escapeHtml(u.uploadedByEmail || "—")}</td>
              <td class="hint-text">${escapeHtml(fmtDateTime(u.uploadedAt))}</td>
              <td class="num">
                <div class="inline-controls" style="justify-content:flex-end;">
                  <a class="btn btn-secondary btn-sm" href="/api/reports/${u.id}/download">Download</a>
                  ${canDel ? `<button class="btn btn-danger-outline btn-sm" data-delete-report="${u.id}" data-file-name="${escapeHtml(u.fileName)}">Delete</button>` : ""}
                </div>
              </td>
            </tr>`;
        }).join("")
      : `<tr><td colspan="9" class="hint-text">No Excel files uploaded yet. Upload your unit DO reports above to retain them permanently.</td></tr>`;
  }

  /* -------------------- View 6: Super Admin User Management -------------------- */
  async function loadAdminUsers() {
    if (!isAdmin()) return;
    try {
      const data = await apiFetch("/api/admin/users");
      state.users = data.users || [];
      renderAdminUsers();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderAdminUsers() {
    const users = state.users;
    $("adminTotalUsers").textContent = fmtInt(users.length);
    $("adminActiveUsers").textContent = fmtInt(users.filter((u) => u.isActive).length);
    $("adminPowerUsers").textContent = fmtInt(users.filter((u) => ["super_admin", "admin"].includes(u.role)).length);

    const isSuper = state.user && state.user.role === "super_admin";

    $("tableUsers").querySelector("tbody").innerHTML = users.map((u) => {
      const isSelf = state.user && u.id === state.user.id;
      const isPrimarySuper = u.email.toLowerCase() === "rfl1125@rflgroupbd.com";
      const locked = isPrimarySuper || (u.role === "super_admin" && !isSuper);

      return `
        <tr>
          <td>
            <div class="item-title">${escapeHtml(u.fullName)} ${isSelf ? '<span class="unit-tag">You</span>' : ""}</div>
            <div class="item-code">${escapeHtml(u.email)}</div>
          </td>
          <td>
            ${locked ? `<span class="role-badge role-${u.role}">${ROLE_LABELS[u.role]}</span>` : `
              <select class="mini-select" data-user-role="${u.id}">
                ${isSuper ? `<option value="super_admin" ${u.role === "super_admin" ? "selected" : ""}>Super Admin</option>` : ""}
                <option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option>
                <option value="analyst" ${u.role === "analyst" ? "selected" : ""}>Analyst</option>
                <option value="viewer" ${u.role === "viewer" ? "selected" : ""}>Viewer</option>
              </select>`}
          </td>
          <td>
            <span class="${u.isActive ? "pill-pos" : "pill-neg"}">${u.isActive ? "Active" : "Disabled"}</span>
          </td>
          <td class="num">${fmtInt(u.uploadCount)}</td>
          <td class="hint-text">${escapeHtml(fmtDateTime(u.lastLoginAt))}</td>
          <td class="num">
            <div class="inline-controls" style="justify-content:flex-end;">
              ${!locked && !isSelf ? `<button class="btn btn-secondary btn-sm" data-toggle-active="${u.id}" data-next-active="${!u.isActive}">${u.isActive ? "Disable" : "Activate"}</button>` : ""}
              ${!locked || isSelf ? `<button class="btn btn-secondary btn-sm" data-reset-pw="${u.id}" data-user-email="${escapeHtml(u.email)}">Reset PW</button>` : ""}
              ${isSuper && !isPrimarySuper && !isSelf ? `<button class="btn btn-danger-outline btn-sm" data-delete-user="${u.id}" data-user-email="${escapeHtml(u.email)}">Delete</button>` : ""}
            </div>
          </td>
        </tr>`;
    }).join("");
  }

  /* -------------------- Export -------------------- */
  function exportFiltered(format = "xlsx") {
    const rows = getActiveFilteredRows();
    if (!rows.length) { toast("Nothing to export for current filters.", true); return; }

    const exportData = rows.map((r) => ({
      UNIT: r.unit, ITEM_ID: r.ITEM_ID, ITEM_NAME: r.ITEM_NAME,
      ITEM_CLASS_NAME: r.ITEM_CLASS_NAME, ITEM_CLASS_ID: r.ITEM_CLASS_ID,
      NCGP_NAME: r.NCGP_NAME, ITEM_COMPANY: r.ITEM_COMPANY,
      TOTAL_DO: r.TOTAL_DO, TOTAL_DO_QTY: r.TOTAL_DO_QTY,
      TOTAL_SR: r.TOTAL_SR, TOTAL_SR_QTY: r.TOTAL_SR_QTY,
      TOTAL_DC: r.TOTAL_DC, TOTAL_DC_QTY: r.TOTAL_DC_QTY,
      DO: r.DO, NET_QTY: r.NET_QTY, NET_DISC: r.NET_DISC, NET_DO: r.NET_DO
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
      const csv = [
        headers.join(","),
        ...exportData.map((row) => headers.map((h) => {
          const v = String(row[h] ?? "");
          return /[,"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
        }).join(","))
      ].join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `DO_Analysis_Export_${stamp}.csv`; a.click();
      URL.revokeObjectURL(url);
      toast(`Exported ${fmtInt(rows.length)} rows to CSV.`);
    }
  }

  /* -------------------- Modal Helpers -------------------- */
  function openModal(id) { $(id).classList.remove("hidden"); }
  function closeModal(id) { $(id).classList.add("hidden"); }

  /* -------------------- Event Wiring -------------------- */
  function bindEvents() {
    // Auth Tabs & Forms
    $("authTabLogin").addEventListener("click", () => setAuthMode("login"));
    $("authTabRegister").addEventListener("click", () => setAuthMode("register"));

    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("authError").classList.add("hidden");
      const btn = $("btnLoginSubmit");
      btn.disabled = true; btn.textContent = "Signing in...";
      try {
        const data = await apiFetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: $("loginEmail").value.trim(),
            password: $("loginPassword").value
          })
        });
        $("loginPassword").value = "";
        enterApp(data.user);
      } catch (err) {
        showAuthError(err.message);
      } finally {
        btn.disabled = false; btn.textContent = "Sign In";
      }
    });

    $("registerForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("authError").classList.add("hidden");
      const pw = $("regPassword").value;
      if (pw !== $("regPasswordConfirm").value) {
        showAuthError("Passwords do not match.");
        return;
      }
      const btn = $("btnRegSubmit");
      btn.disabled = true; btn.textContent = "Creating account...";
      try {
        const data = await apiFetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: $("regName").value.trim(),
            email: $("regEmail").value.trim(),
            password: pw
          })
        });
        $("regPassword").value = ""; $("regPasswordConfirm").value = "";
        enterApp(data.user);
        toast("Account created and signed in!");
      } catch (err) {
        showAuthError(err.message);
      } finally {
        btn.disabled = false; btn.textContent = "Create Account";
      }
    });

    // Sidebar Navigation & Collapse
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });
    $("btnCollapseSidebar").addEventListener("click", () => {
      $("sidebar").classList.toggle("collapsed");
    });
    $("btnMobileMenu").addEventListener("click", () => {
      $("sidebar").classList.add("mobile-open");
      $("sidebarBackdrop").classList.remove("hidden");
    });
    $("sidebarBackdrop").addEventListener("click", () => {
      $("sidebar").classList.remove("mobile-open");
      $("sidebarBackdrop").classList.add("hidden");
    });

    // Logout & Change Password
    $("btnLogout").addEventListener("click", async () => {
      await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
      state.units = [];
      state.selectedUnitIds.clear();
      showAuthScreen("login");
      toast("Signed out.");
    });

    $("btnOpenPasswordModal").addEventListener("click", () => {
      $("formChangePassword").reset();
      openModal("modalPassword");
    });

    $("formChangePassword").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch("/api/auth/change-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            currentPassword: $("curPw").value,
            newPassword: $("newPw").value
          })
        });
        closeModal("modalPassword");
        toast("Password updated successfully.");
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Close modal buttons
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });

    // File uploads
    $("fileInput").addEventListener("change", (e) => {
      ingestAndUploadFiles(e.target.files);
      e.target.value = "";
    });

    $("dropZone").addEventListener("dragover", (e) => { e.preventDefault(); $("dropZone").classList.add("dragover"); });
    $("dropZone").addEventListener("dragleave", () => $("dropZone").classList.remove("dragover"));
    $("dropZone").addEventListener("drop", (e) => {
      e.preventDefault();
      $("dropZone").classList.remove("dragover");
      ingestAndUploadFiles(e.dataTransfer.files);
    });

    let dragDepth = 0;
    window.addEventListener("dragenter", (e) => {
      if (!state.user || !canUpload()) return;
      e.preventDefault();
      dragDepth++;
      $("dragOverlay").classList.remove("hidden");
    });
    window.addEventListener("dragover", (e) => {
      if (!state.user || !canUpload()) return;
      e.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      if (!state.user || !canUpload()) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $("dragOverlay").classList.add("hidden");
    });
    window.addEventListener("drop", (e) => {
      if (!state.user || !canUpload()) return;
      e.preventDefault();
      dragDepth = 0;
      $("dragOverlay").classList.add("hidden");
      if (e.dataTransfer?.files?.length) ingestAndUploadFiles(e.dataTransfer.files);
    });

    // Topbar actions
    $("btnExportXlsx").addEventListener("click", () => exportFiltered("xlsx"));
    $("btnExportCsv").addEventListener("click", () => exportFiltered("csv"));
    $("btnRefreshData").addEventListener("click", () => loadRetainedReports(true));

    // Unit chip selection
    $("unitChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-unit-id]");
      if (!chip) return;
      const id = Number(chip.dataset.unitId);
      if (state.selectedUnitIds.has(id)) {
        if (state.selectedUnitIds.size > 1) state.selectedUnitIds.delete(id);
        else { toast("At least one unit must stay selected."); return; }
      } else {
        const clicked = state.units.find((u) => u.id === id);
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey && clicked) {
          const onlyAgg = state.selectedUnitIds.size === 1 && state.units.some((u) => u.isAggregate && state.selectedUnitIds.has(u.id));
          if (clicked.isAggregate || onlyAgg) {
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
      state.filters.ncgp = $("filterNcgp").value;
      state.filters.company = $("filterCompany").value;
      state.filters.itemClass = $("filterClass").value;
      state.filters.status = $("filterStatus").value;
      state.filters.search = $("filterSearch").value.trim();
      state.explorerPage = 1;
      renderAll();
    };
    $("filterNcgp").addEventListener("change", onFilterChange);
    $("filterCompany").addEventListener("change", onFilterChange);
    $("filterClass").addEventListener("change", onFilterChange);
    $("filterStatus").addEventListener("change", onFilterChange);
    let searchTimer = null;
    $("filterSearch").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(onFilterChange, 160);
    });
    $("btnResetFilters").addEventListener("click", () => {
      state.filters = { ncgp: "ALL", company: "ALL", itemClass: "ALL", status: "ALL", search: "" };
      $("filterNcgp").value = "ALL";
      $("filterCompany").value = "ALL";
      $("filterClass").value = "ALL";
      $("filterStatus").value = "ALL";
      $("filterSearch").value = "";
      state.explorerPage = 1;
      renderAll();
    });

    // Chart & Matrix controls
    $("ncgpChartMetric").addEventListener("change", (e) => {
      state.ncgpChartMetric = e.target.value;
      renderOverviewCharts(getActiveFilteredRows());
    });
    $("compareGroupBy").addEventListener("change", (e) => { state.compareGroupBy = e.target.value; renderComparisonTab(); });
    $("compareMetric").addEventListener("change", (e) => { state.compareMetric = e.target.value; renderComparisonTab(); });

    // Pivot controls
    $("pivotGroupToggle").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-group]");
      if (!btn) return;
      state.pivotGroup = btn.dataset.group;
      $("pivotGroupToggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderPivotTab(getActiveFilteredRows());
    });

    $("tablePivot").querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]");
      if (!th) return;
      const col = th.dataset.sort;
      state.pivotSort = state.pivotSort.col === col
        ? { col, dir: state.pivotSort.dir === "asc" ? "desc" : "asc" }
        : { col, dir: col === "key" ? "asc" : "desc" };
      renderPivotTab(getActiveFilteredRows());
    });

    $("tablePivot").querySelector("tbody").addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-pivot-key]");
      if (!tr) return;
      const key = tr.dataset.pivotKey;
      if (state.pivotGroup === "NCGP_NAME") { state.filters.ncgp = key; $("filterNcgp").value = key; }
      else if (state.pivotGroup === "ITEM_CLASS_NAME") { state.filters.itemClass = key; $("filterClass").value = key; }
      else if (state.pivotGroup === "ITEM_COMPANY") { state.filters.company = key; $("filterCompany").value = key; }
      state.explorerPage = 1;
      switchView("explorer");
      renderAll();
    });

    // Leaderboard drilldown
    const drillItem = (e) => {
      const tr = e.target.closest("tr[data-drill-item]");
      if (!tr) return;
      state.filters.search = tr.dataset.drillItem;
      $("filterSearch").value = tr.dataset.drillItem;
      state.explorerPage = 1;
      switchView("explorer");
      renderAll();
    };
    $("tableTopPos").addEventListener("click", drillItem);
    $("tableTopNeg").addEventListener("click", drillItem);

    // Explorer sorting & pagination
    $("tableExplorer").querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]");
      if (!th) return;
      const col = th.dataset.sort;
      state.explorerSort = state.explorerSort.col === col
        ? { col, dir: state.explorerSort.dir === "asc" ? "desc" : "asc" }
        : { col, dir: ["unit", "ITEM_ID", "ITEM_NAME", "NCGP_NAME", "ITEM_CLASS_NAME", "ITEM_COMPANY"].includes(col) ? "asc" : "desc" };
      state.explorerPage = 1;
      renderExplorerTab(getActiveFilteredRows());
    });
    $("pageSizeSelect").addEventListener("change", (e) => {
      state.explorerPageSize = Number(e.target.value) || 50;
      state.explorerPage = 1;
      renderExplorerTab(getActiveFilteredRows());
    });
    $("btnPrevPage").addEventListener("click", () => { state.explorerPage--; renderExplorerTab(getActiveFilteredRows()); });
    $("btnNextPage").addEventListener("click", () => { state.explorerPage++; renderExplorerTab(getActiveFilteredRows()); });

    // Retained Files delete
    $("tableRetainedFiles").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-delete-report]");
      if (!btn) return;
      deleteRetainedReport(Number(btn.dataset.deleteReport), btn.dataset.fileName);
    });

    // Admin User Management events
    $("btnOpenCreateUserModal").addEventListener("click", () => {
      $("formCreateUser").reset();
      openModal("modalCreateUser");
    });

    $("formCreateUser").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch("/api/admin/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: $("adminNewName").value.trim(),
            email: $("adminNewEmail").value.trim(),
            password: $("adminNewPassword").value,
            role: $("adminNewRole").value
          })
        });
        closeModal("modalCreateUser");
        toast("User account created.");
        loadAdminUsers();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $("tableUsers").addEventListener("change", async (e) => {
      const sel = e.target.closest("[data-user-role]");
      if (!sel) return;
      try {
        await apiFetch(`/api/admin/users/${sel.dataset.userRole}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: sel.value })
        });
        toast("User role updated.");
        loadAdminUsers();
      } catch (err) {
        toast(err.message, true);
        loadAdminUsers();
      }
    });

    $("tableUsers").addEventListener("click", async (e) => {
      const toggleBtn = e.target.closest("[data-toggle-active]");
      if (toggleBtn) {
        const nextActive = toggleBtn.dataset.nextActive === "true";
        try {
          await apiFetch(`/api/admin/users/${toggleBtn.dataset.toggleActive}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ isActive: nextActive })
          });
          toast(nextActive ? "User activated." : "User disabled.");
          loadAdminUsers();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const resetBtn = e.target.closest("[data-reset-pw]");
      if (resetBtn) {
        $("resetPwUserId").value = resetBtn.dataset.resetPw;
        $("resetPwTarget").textContent = `Set a new password for ${resetBtn.dataset.userEmail}`;
        $("resetPwValue").value = "";
        openModal("modalResetPw");
        return;
      }

      const delBtn = e.target.closest("[data-delete-user]");
      if (delBtn) {
        if (!confirm(`Delete account ${delBtn.dataset.userEmail}? Their uploaded Excel files will still be retained.`)) return;
        try {
          await apiFetch(`/api/admin/users/${delBtn.dataset.deleteUser}`, { method: "DELETE" });
          toast("User deleted.");
          loadAdminUsers();
        } catch (err) {
          toast(err.message, true);
        }
      }
    });

    $("formResetPw").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch(`/api/admin/users/${$("resetPwUserId").value}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: $("resetPwValue").value })
        });
        closeModal("modalResetPw");
        toast("Password reset successfully.");
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  /* -------------------- Bootstrap -------------------- */
  async function init() {
    bindEvents();
    try {
      const data = await apiFetch("/api/auth/me");
      if (data.authenticated && data.user) {
        enterApp(data.user);
      } else {
        showAuthScreen("login");
      }
    } catch {
      showAuthScreen("login");
    }
  }

  init();
})();
