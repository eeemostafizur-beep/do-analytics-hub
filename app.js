/* ==========================================================================
   DO Analytics Hub — Enterprise Full-Stack Client
   Sidebar + CMS + Visitor Insights + User Mgmt + File History + Variance Compare
   ========================================================================== */

(() => {
  "use strict";

  const UNIT_COLORS = [
    "#2563eb", "#059669", "#7c3aed", "#ea580c",
    "#0891b2", "#db2777", "#ca8a04", "#4f46e5"
  ];

  const VIEW_META = {
    overview: { title: "Dashboard", subtitle: "Multi-Unit Delivery Order, Sales Return & DO Cancel Analysis", isAnalytics: true },
    compare: { title: "Unit Comparison", subtitle: "Side-by-side scorecard & cross-unit reconciliation matrix", isAnalytics: true },
    "history-compare": { title: "Historical Comparison", subtitle: "Compare any report snapshot against previous uploads", isAnalytics: false },
    groups: { title: "Group > Item Class", subtitle: "Sort & drill down by Group (NCGP) > Item Class DO values", isAnalytics: true },
    explorer: { title: "Item Analysis", subtitle: "Searchable, sortable SKU-level DO data with Excel/CSV export", isAnalytics: true },
    files: { title: "Data Upload & History", subtitle: "Permanently retained DO Excel files with full version history & restore", isAnalytics: false },
    insights: { title: "Visitor Analytics", subtitle: "Real-time usage analytics, daily traffic trends & activity logs", isAnalytics: false },
    admin: { title: "User Management", subtitle: "Create accounts, assign roles, and control access", isAnalytics: false },
    cms: { title: "Admin CMS", subtitle: "Monitor Neon database storage & capacity, portal branding, announcements & sign-up rules", isAnalytics: false }
  };

  const ROLE_LABELS = {
    super_admin: "Super Admin",
    admin: "Admin",
    analyst: "Analyst",
    viewer: "Viewer",
    guest: "Guest"
  };

  const state = {
    user: null,
    cms: {},
    units: [],
    history: [],
    users: [],
    insights: null,
    displayMode: localStorage.getItem("do_hub_display_mode") || "real_crore", // real_crore | real_abs | raw_1000
    activeReportDate: "", // ISO date string of active dashboard date (defaults to newest date)
    selectedUnitIds: new Set(),
    activeView: "overview",
    filters: { ncgp: "ALL", company: "ALL", itemClass: "ALL", status: "ALL", search: "" },
    ncgpChartMetric: "NET_DO",
    compareGroupBy: "NCGP_NAME",
    compareMetric: "NET_DO",
    pivotGroup: "HIERARCHY",
    pivotSort: { col: "key", dir: "asc" },
    pivotSearch: "",
    expandedGroups: new Set(),
    pivotExportRows: [],
    explorerSort: { col: "NET_DO", dir: "desc" },
    explorerPage: 1,
    explorerPageSize: 50,
    filesViewMode: "grouped",
    filesSort: "report_date_desc",
    historySort: "report_date_desc",
    // Report-vs-Previous & Date-Wise Comparison State
    histCompare: {
      cmpMode: "datewise",
      selectedUnit: "",
      timelineSort: "desc",
      timelineRows: [],
      prevSnap: null,
      currSnap: null,
      prevRows: [],
      currRows: [],
      mode: "NCGP_NAME",
      statusFilter: "ALL",
      search: "",
      lastVarianceRows: []
    },
    charts: {
      units: null,
      waterfall: null,
      ncgp: null,
      company: null,
      dateTrend: null,
      cmpTotals: null,
      cmpBrands: null,
      insDaily: null,
      insViews: null
    }
  };

  const $ = (id) => document.getElementById(id);

  /* -------------------- Formatters & Value Scale -------------------- */
  const fmtNum = (val, decimals = 2) =>
    (Number(val) || 0).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const fmtSigned = (val, decimals = 2) => {
    const n = Number(val) || 0;
    return `${n > 0 ? "+" : ""}${fmtNum(n, decimals)}`;
  };
  const fmtInt = (val) => (Number(val) || 0).toLocaleString("en-US");

  const getScaleFactor = () => (state.displayMode === "raw_1000" ? 1 : 1000);
  const scaleVal = (raw) => (Number(raw) || 0) * getScaleFactor();
  const getScaleBadgeLabel = () =>
    state.displayMode === "real_crore" ? "Real Value (Crore)" : state.displayMode === "real_abs" ? "Real Value (Absolute)" : "÷ 1,000 (Excel Raw)";

  // Formats large monetary figures according to selected displayMode (Crore, Real Absolute, or Raw ÷1,000)
  const fmtMoneySummary = (raw, signed = false) => {
    const scaled = scaleVal(raw);
    const prefix = signed && scaled > 0 ? "+" : "";
    if (state.displayMode === "real_crore") {
      const cr = scaled / 1e7;
      const dec = cr !== 0 && Math.abs(cr) < 0.01 ? 4 : 2;
      return `${prefix}${fmtNum(cr, dec)} Cr`;
    }
    if (state.displayMode === "real_abs") {
      return `${prefix}${fmtNum(scaled, 0)}`;
    }
    return `${prefix}${fmtNum(scaled, 2)}`;
  };

  // Formats item-level / exact table monetary amounts (Real Absolute when in Real modes, Raw ÷1,000 when in Raw mode)
  const fmtMoneyItem = (raw, signed = false) => {
    const scaled = scaleVal(raw);
    const prefix = signed && scaled > 0 ? "+" : "";
    if (state.displayMode === "raw_1000") {
      return `${prefix}${fmtNum(scaled, 2)}`;
    }
    return `${prefix}${fmtNum(scaled, 0)}`;
  };

  // Formats quantities (Real pieces ×1,000 when in Real modes, Raw ÷1,000 when in Raw mode)
  const fmtQty = (raw, signed = false) => {
    const scaled = scaleVal(raw);
    const prefix = signed && scaled > 0 ? "+" : "";
    if (state.displayMode === "raw_1000") {
      return `${prefix}${fmtNum(scaled, 2)}`;
    }
    return `${prefix}${fmtNum(scaled, 0)}`;
  };

  // Formats Chart.js axis ticks cleanly in active mode
  const fmtChartAxis = (scaledVal) => {
    const n = Number(scaledVal) || 0;
    if (state.displayMode === "real_crore") {
      const cr = n / 1e7;
      return `${Number.isInteger(cr) ? fmtNum(cr, 0) : fmtNum(cr, 1)} Cr`;
    }
    if (state.displayMode === "real_abs") {
      return fmtNum(n, 0);
    }
    return fmtNum(n, 0);
  };

  // Formats Chart.js tooltips showing both Crore and exact Absolute in Crore mode
  const fmtChartTooltip = (scaledVal, signed = false) => {
    const n = Number(scaledVal) || 0;
    const prefix = signed && n > 0 ? "+" : "";
    if (state.displayMode === "real_crore") {
      const cr = n / 1e7;
      const dec = cr !== 0 && Math.abs(cr) < 0.01 ? 4 : 2;
      return `${prefix}${fmtNum(cr, dec)} Cr (${prefix}${fmtNum(n, 0)})`;
    }
    if (state.displayMode === "real_abs") {
      return `${prefix}${fmtNum(n, 0)}`;
    }
    return `${prefix}${fmtNum(n, 2)} (÷1,000)`;
  };

  const fmtPct = (num, denom) => (denom ? `${((num / denom) * 100).toFixed(1)}%` : "0.0%");
  const fmtDeltaPct = (curr, prev) => {
    if (!prev) return curr ? "New" : "0.0%";
    const pct = ((curr - prev) / Math.abs(prev)) * 100;
    return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
  };
  const fmtBytes = (bytes) => {
    const b = Number(bytes) || 0;
    if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${b} B`;
  };
  const fmtDateTime = (iso) => {
    if (!iso) return "Never";
    try {
      return new Date(iso).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch { return iso; }
  };

  // Parses report dates like "20-12-26", "20/12/2026", "2026-12-20" into a sortable chronological object
  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function parseReportDateInfo(reportDateStr, fallbackIso = "") {
    const raw = String(reportDateStr || "").trim();
    let y = 0, m = 0, d = 0, hasExplicit = false;

    const isoM = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (isoM) {
      y = Number(isoM[1]); m = Number(isoM[2]); d = Number(isoM[3]);
      hasExplicit = true;
    } else {
      const dmyM = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
      if (dmyM) {
        d = Number(dmyM[1]); m = Number(dmyM[2]); y = Number(dmyM[3]);
        if (y < 100) y += 2000;
        hasExplicit = true;
      }
    }

    if (hasExplicit && m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100) {
      const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const ts = Date.UTC(y, m - 1, d);
      return {
        iso,
        display: `${String(d).padStart(2, "0")} ${MONTH_SHORT[m - 1]} ${y}`,
        short: `${String(d).padStart(2, "0")} ${MONTH_SHORT[m - 1]}`,
        ts,
        hasExplicitDate: true
      };
    }

    if (fallbackIso) {
      const dt = new Date(fallbackIso);
      if (!Number.isNaN(dt.getTime())) {
        const fy = dt.getFullYear(), fm = dt.getMonth() + 1, fd = dt.getDate();
        const iso = `${String(fy).padStart(4, "0")}-${String(fm).padStart(2, "0")}-${String(fd).padStart(2, "0")}`;
        return {
          iso,
          display: `${String(fd).padStart(2, "0")} ${MONTH_SHORT[fm - 1]} ${fy}`,
          short: `${String(fd).padStart(2, "0")} ${MONTH_SHORT[fm - 1]}`,
          ts: Date.UTC(fy, fm - 1, fd),
          hasExplicitDate: false
        };
      }
    }
    return { iso: "", display: raw || "Undated", short: raw || "Undated", ts: 0, hasExplicitDate: false };
  }

  function formatIsoToDmyShort(isoStr) {
    const m = String(isoStr || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return String(isoStr || "").trim();
    return `${m[3]}-${m[2]}-${m[1].slice(2)}`;
  }

  // Group (NCGP) merge rules: Pride 2 -> Passion
  function normalizeGroupName(name) {
    const s = String(name || "").trim();
    if (!s) return "Unassigned";
    if (/^pride[\s\-_]*2$/i.test(s)) return "Passion";
    return s;
  }

  // Friendly Head / Channel names matching business terminology (All, Best Buy, Market, Gift & Super Shop)
  function getHeadDisplayName(unitName) {
    const raw = String(unitName || "").trim();
    if (/^all(\.net)?$/i.test(raw)) return "All";
    if (/^best\s*buy(\.net)?$/i.test(raw)) return "Best Buy";
    if (/^(mkt|market)(\.net)?$/i.test(raw)) return "Market";
    if (/^gift\s*(&|and)\s*super\s*shop(\.net)?$/i.test(raw)) return "Gift & Super Shop";
    return raw.replace(/\.net$/i, "").trim() || raw;
  }

  function getHeadSortOrder(unit) {
    const raw = String(unit?.name || "").trim();
    if (unit?.isAggregate || /^all(\.net)?$/i.test(raw)) return 0;
    if (/best\s*buy/i.test(raw)) return 1;
    if (/^(mkt|market)/i.test(raw)) return 2;
    if (/gift|super\s*shop/i.test(raw)) return 3;
    return 10;
  }

  function getUnitsForActiveDate() {
    if (!state.units.length) return [];
    const targetIso = state.activeReportDate;
    const list = targetIso && targetIso !== "ALL"
      ? state.units.filter((u) => parseReportDateInfo(u.reportDate, u.uploadedAt).iso === targetIso)
      : state.units.slice();
    return list.sort((a, b) => {
      const oa = getHeadSortOrder(a), ob = getHeadSortOrder(b);
      if (oa !== ob) return oa - ob;
      const da = parseReportDateInfo(a.reportDate, a.uploadedAt).ts;
      const db = parseReportDateInfo(b.reportDate, b.uploadedAt).ts;
      if (db !== da) return db - da;
      return a.name.localeCompare(b.name);
    });
  }

  function populateTopDateSelector() {
    const sel = $("topDateSelect");
    if (!sel) return;
    const dateMap = new Map();
    for (const u of state.units) {
      const d = parseReportDateInfo(u.reportDate, u.uploadedAt);
      const key = d.iso || "undated";
      const cur = dateMap.get(key) || { iso: key, display: d.display, ts: d.ts, count: 0 };
      cur.count++;
      dateMap.set(key, cur);
    }
    const sorted = Array.from(dateMap.values()).sort((a, b) => b.ts - a.ts);
    if (!sorted.length) {
      sel.classList.add("hidden");
      state.activeReportDate = "";
      return;
    }
    sel.classList.toggle("hidden", sorted.length <= 1);
    sel.innerHTML = sorted.map((d) =>
      `<option value="${escapeHtml(d.iso)}">${escapeHtml(d.display)} (${d.count})</option>`
    ).join("");
    if (!state.activeReportDate || !dateMap.has(state.activeReportDate)) {
      state.activeReportDate = sorted[0].iso;
    }
    sel.value = state.activeReportDate;
  }
  const escapeHtml = (str) =>
    String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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

  const canUpload = () => state.user && ["super_admin", "admin", "analyst"].includes(state.user.role);
  const isAdmin = () => state.user && ["super_admin", "admin"].includes(state.user.role);

  /* -------------------- API & Telemetry -------------------- */
  async function apiFetch(url, options = {}) {
    const res = await fetch(url, { credentials: "same-origin", ...options });
    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const data = isJson ? await res.json().catch(() => ({})) : {};
    if (res.status === 401 && url !== "/api/auth/login" && url !== "/api/auth/me") {
      showAuthScreen();
      throw new Error(data.error || "Session expired. Please sign in again.");
    }
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function trackEvent(eventType, viewName = "", meta = {}) {
    fetch("/api/track", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventType, viewName, meta })
    }).catch(() => {});
  }

  /* -------------------- CMS Application -------------------- */
  function applyCms(cms) {
    state.cms = cms || {};
    const title = cms.site_title || "DPL Operations";
    const sub = cms.site_subtitle || "DO & Sales BI";
    document.title = `${title} | ${sub}`;
    document.body.dataset.theme = cms.accent_theme || "indigo";

    $("authSiteTitle").textContent = title;
    $("authSiteHeadline").textContent = cms.login_headline || "";
    $("authSiteNotice").textContent = cms.login_notice || "";
    $("sidebarSiteTitle").textContent = title;
    $("sidebarSiteSubtitle").textContent = sub;
    $("cmsUploadGuidelines").textContent = cms.upload_guidelines || "";

    // Registration toggle
    const allowReg = cms.allow_registration !== "false";
    $("authTabRegister").classList.toggle("hidden", !allowReg);
    if (!allowReg) setAuthMode("login");

    // Global Announcement Banner
    const annBar = $("cmsAnnouncementBar");
    const annEnabled = cms.announcement_enabled === "true" && (cms.announcement_text || "").trim().length > 0;
    annBar.classList.toggle("hidden", !annEnabled);
    if (annEnabled) {
      annBar.className = `cms-announcement ${cms.announcement_type || "info"}`;
      $("cmsAnnouncementText").textContent = cms.announcement_text;
    }
  }

  async function loadPublicCms() {
    try {
      const data = await apiFetch("/api/cms/public");
      applyCms(data.cms || {});
    } catch (_) {}
  }

  async function loadAdminCms() {
    if (!isAdmin()) return;
    try {
      const data = await apiFetch("/api/admin/cms");
      const c = data.cms || {};
      applyCms(c);
      $("cmsSiteTitle").value = c.site_title || "";
      $("cmsSiteSubtitle").value = c.site_subtitle || "";
      $("cmsLoginHeadline").value = c.login_headline || "";
      $("cmsLoginNotice").value = c.login_notice || "";
      $("cmsUploadGuidelinesInput").value = c.upload_guidelines || "";
      $("cmsAnnouncementEnabled").checked = c.announcement_enabled === "true";
      $("cmsAnnouncementType").value = c.announcement_type || "info";
      $("cmsAnnouncementTextInput").value = c.announcement_text || "";
      $("cmsAccentTheme").value = c.accent_theme || "blue";
      $("cmsAllowRegistration").checked = c.allow_registration !== "false";
      $("cmsDefaultSignupRole").value = c.default_signup_role || "analyst";
      $("cmsUpdatedMeta").textContent = data.lastUpdatedBy
        ? `Updated by ${data.lastUpdatedBy}`
        : "Default settings";
    } catch (err) {
      toast(err.message, true);
    }
    loadNeonUsage(false);
  }

  function applyQuotaBar(barId, pctId, pctVal, defaultColorClass = "") {
    const bar = $(barId);
    const pill = $(pctId);
    if (!bar || !pill) return;
    if (pctVal === null || pctVal === undefined || Number.isNaN(Number(pctVal))) {
      bar.style.width = "0%";
      bar.className = `quota-fill ${defaultColorClass}`.trim();
      pill.textContent = "Quota Only";
      pill.className = "quota-pct muted";
      return;
    }
    const p = Math.max(0, Number(pctVal));
    const widthPct = p > 0 ? Math.max(2, Math.min(100, p)) : 0;
    let sev = defaultColorClass;
    let pillSev = "";
    if (p >= 90) { sev = "crit"; pillSev = "crit"; }
    else if (p >= 70) { sev = "warn"; pillSev = "warn"; }
    bar.style.width = `${widthPct}%`;
    bar.className = `quota-fill ${sev}`.trim();
    pill.textContent = `${p < 1 && p > 0 ? p.toFixed(2) : p.toFixed(1)}%`;
    pill.className = `quota-pct ${pillSev}`.trim();
  }

  function fmtDurationShort(sec) {
    const s = Math.max(0, Number(sec) || 0);
    if (s >= 3600) return `${(s / 3600).toFixed(1)} hrs`;
    if (s >= 60) return `${Math.round(s / 60)} min`;
    return `${Math.round(s)} sec`;
  }

  async function loadNeonUsage(showToast = false) {
    if (!isAdmin() || !$("neonStorageVal")) return;
    const btn = $("btnRefreshNeonUsage");
    if (btn) { btn.disabled = true; btn.textContent = "Refreshing..."; }
    try {
      const data = await apiFetch("/api/admin/neon-usage");
      renderNeonUsage(data);
      if (showToast) toast("Neon storage & capacity metrics refreshed.");
    } catch (err) {
      if (showToast) toast(err.message, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Refresh Usage"; }
    }
  }

  function renderNeonUsage(d) {
    if (!d) return;
    const st = d.status || {};
    const pl = d.plan || {};
    const lim = pl.limits || {};
    const u = d.usage || {};
    const arc = d.excelArchive || {};
    const tables = d.tables || [];

    $("neonPlanBadge").textContent = `${pl.name || "Neon Free Plan"}${pl.pgVersion ? ` · PG ${pl.pgVersion}` : ""}`;
    const srcBadge = $("neonSourceBadge");
    if (st.neonApiConnected) {
      srcBadge.textContent = "Live Neon API + SQL";
      srcBadge.className = "pill-pos";
    } else if (st.neonApiError) {
      srcBadge.textContent = `Live SQL (${st.neonApiError})`;
      srcBadge.className = "pill-warn";
    } else {
      srcBadge.textContent = "Live SQL + Plan Quotas";
      srcBadge.className = "pill-info";
    }
    $("neonMonitorSubtitle").textContent = `Checked ${fmtDateTime(st.checkedAt)} · Region: ${pl.region || "Cloud"}`;

    // 1. Storage Capacity
    $("neonStorageVal").textContent = `${fmtBytes(u.effectiveStorageBytes)} / ${fmtBytes(lim.storageBytes)}`;
    applyQuotaBar("neonStorageBar", "neonStoragePct", u.storagePct);
    const storageExtra = u.logicalSizeBytes !== null && u.logicalSizeBytes !== undefined
      ? `PG DB: ${fmtBytes(u.dbSizeBytes)} · Free: ${fmtBytes(u.storageRemainingBytes)}`
      : `Remaining: ${fmtBytes(u.storageRemainingBytes)} · Est. ~${fmtInt(arc.estimatedRemainingUploads)} Excel uploads left`;
    $("neonStorageSub").textContent = storageExtra;

    // 2. Monthly Compute (CU-hours)
    if (u.computeCuHours !== null && u.computeCuHours !== undefined) {
      $("neonComputeVal").textContent = `${fmtNum(u.computeCuHours, 3)} / ${fmtNum(lim.computeCuHours, 0)} CU-hrs`;
      applyQuotaBar("neonComputeBar", "neonComputePct", u.computePct, "indigo");
      $("neonComputeSub").textContent = `Active time: ${fmtDurationShort(u.activeTimeSeconds)} · Autoscale ${pl.autoscalingMinCu}–${pl.autoscalingMaxCu} CU`;
    } else {
      $("neonComputeVal").textContent = `${fmtNum(lim.computeCuHours, 0)} CU-hrs / mo`;
      applyQuotaBar("neonComputeBar", "neonComputePct", null, "indigo");
      $("neonComputeSub").textContent = `Autoscale ${pl.autoscalingMinCu}–${pl.autoscalingMaxCu} CU · Scale-to-zero after ${pl.scaleToZeroMinutes} min`;
    }

    // 3. Public Network Transfer (Egress)
    const resetDateStr = pl.quotaResetAt
      ? new Date(pl.quotaResetAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
      : "1st of month";
    if (u.networkTransferBytes !== null && u.networkTransferBytes !== undefined) {
      $("neonEgressVal").textContent = `${fmtBytes(u.networkTransferBytes)} / ${fmtBytes(lim.networkTransferBytes)}`;
      applyQuotaBar("neonEgressBar", "neonEgressPct", u.networkTransferPct, "indigo");
      $("neonEgressSub").textContent = `Written: ${fmtBytes(u.writtenDataBytes || 0)} · Quotas reset ${resetDateStr}`;
    } else {
      $("neonEgressVal").textContent = `${fmtBytes(lim.networkTransferBytes)} / mo`;
      applyQuotaBar("neonEgressBar", "neonEgressPct", null, "indigo");
      $("neonEgressSub").textContent = `Monthly public transfer limit · Resets ${resetDateStr}`;
    }

    // 4. Branches & Restore Window
    if (u.branchesCount !== null && u.branchesCount !== undefined) {
      $("neonBranchesVal").textContent = `${fmtInt(u.branchesCount)} / ${fmtInt(lim.branches)} Branches`;
      applyQuotaBar("neonBranchesBar", "neonBranchesPct", u.branchesPct, "indigo");
      const primaryBr = (u.branches || []).find((b) => b.primary);
      $("neonBranchesSub").textContent = `${primaryBr ? `Primary: ${primaryBr.name} · ` : ""}Restore history: ${pl.historyRetentionHours} hrs`;
    } else {
      $("neonBranchesVal").textContent = `Max ${fmtInt(lim.branches)} Branches`;
      applyQuotaBar("neonBranchesBar", "neonBranchesPct", null, "indigo");
      $("neonBranchesSub").textContent = `Instant restore history: ${pl.historyRetentionHours} hrs · Up to ${fmtInt(lim.projectsPerAccount)} projects`;
    }

    // 5. Connections & Buffer Cache
    $("neonConnVal").textContent = `${fmtInt(u.activeConnections)} / ${fmtInt(lim.maxConnections)} Active`;
    applyQuotaBar("neonConnBar", "neonConnPct", u.connectionsPct);
    $("neonConnSub").textContent = `Cache Hit Ratio: ${fmtNum(u.cacheHitRatio, 1)}% · Commits: ${fmtInt(u.xactCommit)}`;

    // 6. Retained Excel Archive Footprint
    const arcPct = lim.storageBytes ? (arc.totalArchiveBytes / lim.storageBytes) * 100 : 0;
    $("neonArchiveVal").textContent = fmtBytes(arc.totalArchiveBytes);
    applyQuotaBar("neonArchiveBar", "neonArchivePct", arcPct, "indigo");
    $("neonArchiveSub").textContent = `Active: ${fmtInt(arc.activeReportsCount)} files (${fmtBytes(arc.activeExcelBytes + arc.activeRowsGzipBytes)}) · History: ${fmtInt(arc.historySnapshotsCount)} snaps (${fmtBytes(arc.historyExcelBytes + arc.historyRowsGzipBytes)})`;

    // Table Breakdown
    const tbody = $("tableNeonTables")?.querySelector("tbody");
    if (tbody) {
      tbody.innerHTML = tables.length
        ? tables.map((t) => `
            <tr>
              <td>
                <div class="item-title">${escapeHtml(t.label)}</div>
                <div class="item-code">${escapeHtml(t.name)}</div>
              </td>
              <td class="num">${fmtInt(t.rowCount)}</td>
              <td class="num">${fmtBytes(t.tableBytes)}</td>
              <td class="num">${fmtBytes(t.indexBytes)}</td>
              <td class="num"><strong>${fmtBytes(t.totalBytes)}</strong></td>
              <td class="num"><span class="pill-muted">${fmtNum(t.pctOfDb, 1)}%</span></td>
            </tr>`).join("")
        : `<tr><td colspan="6" class="hint-text">No table statistics available.</td></tr>`;
    }

    // Plan Specs List
    const specs = [
      ["Plan Tier", `${pl.name || "Neon Free Plan"} ($0/mo)`],
      ["Project / Database", `${pl.projectName || "Neon"} · PG ${pl.pgVersion || "18"}`],
      ["Cloud Region", pl.region || "—"],
      ["Storage Capacity", `${fmtBytes(lim.storageBytes)} per project`],
      ["Compute Allowance", `${fmtNum(lim.computeCuHours, 0)} CU-hrs / month`],
      ["Autoscaling Range", `${pl.autoscalingMinCu} – ${pl.autoscalingMaxCu} CU (~1–8 GB RAM)`],
      ["Scale-to-Zero Idle", `${pl.scaleToZeroMinutes} minutes`],
      ["Network Transfer", `${fmtBytes(lim.networkTransferBytes)} / month`],
      ["Branch Capacity", `${fmtInt(lim.branches)} branches / project`],
      ["Instant Restore", `${pl.historyRetentionHours} hours PITR history`],
      ["Max Connections", `${fmtInt(lim.maxConnections)} concurrent`],
      ["Est. Remaining Uploads", `~${fmtInt(arc.estimatedRemainingUploads)} Excel files`],
      ["Quota Reset Date", resetDateStr]
    ];
    const specsEl = $("neonSpecsList");
    if (specsEl) {
      specsEl.innerHTML = specs.map(([k, v]) => `
        <div class="neon-spec-row">
          <span class="neon-spec-key">${escapeHtml(k)}</span>
          <span class="neon-spec-val">${escapeHtml(v)}</span>
        </div>`).join("");
    }

    const apiHint = $("neonApiHint");
    if (apiHint) {
      if (!st.neonApiConnected && st.databaseKind === "neon") {
        apiHint.classList.remove("hidden");
        apiHint.innerHTML = `<strong>Optional Live Billing Sync:</strong> Database storage, table sizes, Excel archive footprint, and connections are 100% live from Neon Postgres. To also stream live <strong>Compute CU-hours</strong>, <strong>Network Egress</strong>, and <strong>Branch Logical Size</strong>, add <code>NEON_API_KEY</code> and <code>NEON_PROJECT_ID</code> in Vercel Environment Variables.`;
      } else {
        apiHint.classList.add("hidden");
      }
    }
  }

  /* -------------------- Auth Flow -------------------- */
  function showAuthScreen(mode = "login") {
    state.user = null;
    if ($("sessionLoader")) $("sessionLoader").classList.add("hidden");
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
    $("authError").textContent = msg;
    $("authError").classList.remove("hidden");
  }

  function enterApp(user) {
    state.user = user;
    if ($("sessionLoader")) $("sessionLoader").classList.add("hidden");
    $("authScreen").classList.add("hidden");
    $("appShell").classList.remove("hidden");
    renderUserChrome();
    trackEvent("page_view", state.activeView);
    loadRetainedReports();
    loadReportHistory();
    if (isAdmin()) {
      loadAdminUsers();
      loadAdminCms();
    }
  }

  function renderUserChrome() {
    const u = state.user;
    if (!u) return;
    const initials = (u.fullName || u.email).split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join("") || "U";
    $("userAvatar").textContent = initials;
    $("userName").textContent = u.fullName;
    if ($("ddUserName")) $("ddUserName").textContent = u.fullName;
    if ($("userRoleText")) $("userRoleText").textContent = ROLE_LABELS[u.role] || u.role;
    $("userEmail").textContent = u.email;
    const badge = $("userRoleBadge");
    badge.textContent = ROLE_LABELS[u.role] || u.role;
    badge.className = `role-badge role-${u.role}`;

    $("navAdminSection").classList.toggle("hidden", !isAdmin());
    $("btnUploadTop").classList.toggle("hidden", !canUpload());
    $("emptyUploadActions").classList.toggle("hidden", !canUpload());
    $("filesUploadBox").classList.toggle("hidden", !canUpload());

    const superOpt = $("adminNewRole").querySelector('option[value="super_admin"]');
    if (superOpt) superOpt.hidden = u.role !== "super_admin";
  }

  /* -------------------- Excel Parser -------------------- */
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

  function normalizeKey(k) { return String(k || "").trim().toUpperCase().replace(/[\s\-]+/g, "_"); }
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
      TOTAL_DO += r.TOTAL_DO; TOTAL_DO_QTY += r.TOTAL_DO_QTY;
      TOTAL_SR += r.TOTAL_SR; TOTAL_SR_QTY += r.TOTAL_SR_QTY;
      TOTAL_DC += r.TOTAL_DC; TOTAL_DC_QTY += r.TOTAL_DC_QTY;
      DO += r.DO; NET_QTY += r.NET_QTY; NET_DISC += r.NET_DISC; NET_DO += r.NET_DO;
      if (r.NET_DO < 0) negCount++;
    }
    return { skus: rows.length, negCount, TOTAL_DO, TOTAL_DO_QTY, TOTAL_SR, TOTAL_SR_QTY, TOTAL_DC, TOTAL_DC_QTY, DO, NET_QTY, NET_DISC, NET_DO };
  }

  function parseWorkbookBuffer(arrayBuffer, fileName) {
    if (typeof XLSX === "undefined") throw new Error("Excel parser library (SheetJS) failed to load.");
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
      if ((!itemId && !itemName) || /^(grand\s*)?total$/i.test(itemId) || /^(grand\s*)?total$/i.test(itemName)) continue;

      const totalDo = toNum(norm.TOTAL_DO ?? norm.GROSS_DO);
      const totalDoQty = toNum(norm.TOTAL_DO_QTY ?? norm.GROSS_DO_QTY ?? norm.DO_QTY);
      const totalSr = toNum(norm.TOTAL_SR ?? norm.SALES_RETURN ?? norm.SR);
      const totalSrQty = toNum(norm.TOTAL_SR_QTY ?? norm.SR_QTY);
      const totalDc = toNum(norm.TOTAL_DC ?? norm.DC ?? norm.DO_CANCEL ?? norm.DELIVERY_CHALLAN);
      const totalDcQty = toNum(norm.TOTAL_DC_QTY ?? norm.DC_QTY);
      const doVal = norm.DO !== undefined && norm.DO !== "" ? toNum(norm.DO) : (totalDo - totalSr - totalDc);
      const netQty = norm.NET_QTY !== undefined && norm.NET_QTY !== "" ? toNum(norm.NET_QTY) : (totalDoQty - totalSrQty - totalDcQty);
      const netDisc = toNum(norm.NET_DISC ?? norm.DISCOUNT);
      const netDo = norm.NET_DO !== undefined && norm.NET_DO !== "" ? toNum(norm.NET_DO) : (doVal - netDisc);

      parsedRows.push({
        unit: unitName,
        ITEM_ID: itemId || `ROW-${i + 1}`,
        ITEM_NAME: itemName || itemId || "Unnamed Item",
        ITEM_CLASS_NAME: String(pickField(norm, ["ITEM_CLASS_NAME", "CLASS_NAME", "CATEGORY", "ITEM_CLASS"]) || "Uncategorized").trim(),
        ITEM_CLASS_ID: String(pickField(norm, ["ITEM_CLASS_ID", "CLASS_ID"]) || "").trim(),
        NCGP_NAME: normalizeGroupName(pickField(norm, ["NCGP_NAME", "BRAND", "GROUP_NAME", "NCGP", "PRODUCT_GROUP"]) || "Unassigned"),
        ITEM_COMPANY: String(pickField(norm, ["ITEM_COMPANY", "COMPANY", "COMPANY_CODE", "CO"]) || "N/A").trim(),
        TOTAL_DO: totalDo, TOTAL_DO_QTY: totalDoQty,
        TOTAL_SR: totalSr, TOTAL_SR_QTY: totalSrQty,
        TOTAL_DC: totalDc, TOTAL_DC_QTY: totalDcQty,
        DO: doVal, NET_QTY: netQty, NET_DISC: netDisc, NET_DO: netDo
      });
    }
    if (!parsedRows.length) throw new Error(`Could not find valid item rows in ${fileName}`);
    return { name: unitName, sheetName, reportDate, isAggregate, rows: parsedRows };
  }

  /* -------------------- Server Data Sync -------------------- */
  function assignUnitColors() {
    state.units.forEach((u, idx) => { u.color = UNIT_COLORS[idx % UNIT_COLORS.length]; });
  }

  function applySmartDefaultSelection() {
    if (!state.units.length) {
      state.selectedUnitIds.clear();
      state.activeReportDate = "";
      populateTopDateSelector();
      return;
    }
    // Sort units newest report date first, then business head order (All, Best Buy, Market, Gift & Super Shop)
    state.units.sort((a, b) => {
      const da = parseReportDateInfo(a.reportDate, a.uploadedAt).ts;
      const db = parseReportDateInfo(b.reportDate, b.uploadedAt).ts;
      if (db !== da) return db - da;
      const oa = getHeadSortOrder(a), ob = getHeadSortOrder(b);
      if (oa !== ob) return oa - ob;
      return a.name.localeCompare(b.name);
    });

    populateTopDateSelector();
    const activeDateUnits = getUnitsForActiveDate();
    const validIds = new Set(activeDateUnits.map((u) => u.id));
    for (const id of Array.from(state.selectedUnitIds)) {
      if (!validIds.has(id)) state.selectedUnitIds.delete(id);
    }
    if (state.selectedUnitIds.size > 0) return;
    const agg = activeDateUnits.find((u) => u.isAggregate);
    const hasSub = activeDateUnits.some((u) => !u.isAggregate);
    if (agg && hasSub) state.selectedUnitIds.add(agg.id);
    else activeDateUnits.forEach((u) => state.selectedUnitIds.add(u.id));
  }

  async function loadRetainedReports(showToast = false) {
    try {
      const data = await apiFetch("/api/reports/all-data");
      state.units = data.reports || [];
      assignUnitColors();
      applySmartDefaultSelection();
      populateFilesFilters();
      populateFilterOptions();
      renderAll();
      if (showToast) toast(`Synced ${state.units.length} retained file${state.units.length === 1 ? "" : "s"}.`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function loadReportHistory() {
    try {
      const data = await apiFetch("/api/reports/history");
      state.history = data.history || [];
      populateHistoryFilters();
      renderFileHistory();
      populateCompareSelectors();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function sha256Hex(arrayBuffer) {
    if (!window.crypto || !window.crypto.subtle) return "";
    const digest = await window.crypto.subtle.digest("SHA-256", arrayBuffer);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function renderUploadStatusSummary({ uploadedNames = [], skipped = [], failed = [] }) {
    const box = $("uploadStatusSummary");
    if (!box) return;
    if (!uploadedNames.length && !skipped.length && !failed.length) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    const skipItemsHtml = skipped.map((s) =>
      `<li><strong>${escapeHtml(s.fileName)}</strong> — ${escapeHtml(s.reason)}</li>`
    ).join("");
    const failItemsHtml = failed.map((f) =>
      `<li class="text-rose"><strong>${escapeHtml(f.fileName)}</strong> — ${escapeHtml(f.reason)}</li>`
    ).join("");
    box.innerHTML = `
      <div class="upload-status-head">
        <div class="upload-status-badges">
          ${uploadedNames.length ? `<span class="pill-pos">Uploaded: ${uploadedNames.length} new</span>` : ""}
          ${skipped.length ? `<span class="pill-warn">Skipped duplicates: ${skipped.length}</span>` : ""}
          ${failed.length ? `<span class="pill-neg">Failed: ${failed.length}</span>` : ""}
        </div>
        <button type="button" class="btn btn-secondary btn-xs" id="btnDismissUploadSummary">Dismiss</button>
      </div>
      ${(skipped.length || failed.length) ? `<ul class="upload-skip-list">${skipItemsHtml}${failItemsHtml}</ul>` : ""}`;
    const dismissBtn = $("btnDismissUploadSummary");
    if (dismissBtn) dismissBtn.addEventListener("click", () => box.classList.add("hidden"));
  }

  async function ingestAndUploadFiles(fileList) {
    if (!canUpload()) {
      toast("Your account has Viewer (read-only) access and cannot upload files.", true);
      return;
    }
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const notes = ($("uploadNotesInput")?.value || "").trim();
    const overrideIso = ($("uploadReportDate")?.value || "").trim();
    const overrideDateStr = overrideIso ? formatIsoToDmyShort(overrideIso) : "";

    // Build lookup maps of already-uploaded filenames & SHA-256 content hashes
    const existingByName = new Map();
    const existingByHash = new Map();
    for (const u of state.units) {
      if (u.fileName) existingByName.set(u.fileName.trim().toLowerCase(), u);
      if (u.fileHash) existingByHash.set(u.fileHash.toLowerCase(), u);
    }

    const seenBatchNames = new Set();
    const seenBatchHashes = new Set();
    const toUpload = [];
    const skipped = [];

    for (const file of files) {
      const normName = (file.name || "").trim().toLowerCase();
      if (existingByName.has(normName)) {
        skipped.push({ fileName: file.name, reason: "Already uploaded (matching filename)" });
        continue;
      }
      if (seenBatchNames.has(normName)) {
        skipped.push({ fileName: file.name, reason: "Duplicate file in current selection" });
        continue;
      }
      try {
        const buffer = await file.arrayBuffer();
        const fileHash = await sha256Hex(buffer);
        if (fileHash && existingByHash.has(fileHash)) {
          const match = existingByHash.get(fileHash);
          skipped.push({ fileName: file.name, reason: `Identical content already uploaded as "${match.fileName}"` });
          continue;
        }
        if (fileHash && seenBatchHashes.has(fileHash)) {
          skipped.push({ fileName: file.name, reason: "Identical file already included in this batch" });
          continue;
        }
        seenBatchNames.add(normName);
        if (fileHash) seenBatchHashes.add(fileHash);
        toUpload.push({ file, buffer });
      } catch (err) {
        skipped.push({ fileName: file.name, reason: `Could not read file: ${err.message}` });
      }
    }

    if (!toUpload.length) {
      renderUploadStatusSummary({ uploadedNames: [], skipped, failed: [] });
      toast(`Skipped ${skipped.length} duplicate file${skipped.length === 1 ? "" : "s"} — all selected files are already uploaded.`);
      return;
    }

    toast(
      skipped.length
        ? `Skipping ${skipped.length} duplicate${skipped.length === 1 ? "" : "s"} · Uploading ${toUpload.length} new file${toUpload.length === 1 ? "" : "s"}...`
        : `Parsing & uploading ${toUpload.length} new file${toUpload.length === 1 ? "" : "s"}...`
    );

    const uploadedNames = [];
    const failed = [];

    for (const { file, buffer } of toUpload) {
      try {
        const parsed = parseWorkbookBuffer(buffer, file.name);
        const formData = new FormData();
        formData.append("file", file, file.name);
        formData.append("meta", JSON.stringify({
          name: parsed.name, sheetName: parsed.sheetName,
          reportDate: overrideDateStr || parsed.reportDate, isAggregate: parsed.isAggregate
        }));
        const rowsJsonBlob = new Blob([JSON.stringify(parsed.rows)], { type: "application/json" });
        let rowsUploadBlob = rowsJsonBlob;
        let rowsUploadName = "rows.json";
        if (typeof CompressionStream !== "undefined") {
          try {
            const compressedStream = rowsJsonBlob.stream().pipeThrough(new CompressionStream("gzip"));
            rowsUploadBlob = await new Response(compressedStream).blob();
            rowsUploadName = "rows.json.gz";
          } catch (_) {}
        }
        formData.append("rowsFile", rowsUploadBlob, rowsUploadName);
        if (notes) formData.append("notes", notes);

        await apiFetch("/api/reports", { method: "POST", body: formData });
        uploadedNames.push(file.name);
      } catch (err) {
        if (err.status === 409 && err.data && err.data.duplicate) {
          const reason = err.data.reason === "content"
            ? `Identical content already uploaded as "${err.data.existingFileName}"`
            : "Already uploaded on server";
          skipped.push({ fileName: file.name, reason });
        } else {
          console.error(err);
          failed.push({ fileName: file.name, reason: err.message });
          toast(`Failed to upload ${file.name}: ${err.message}`, true);
        }
      }
    }

    renderUploadStatusSummary({ uploadedNames, skipped, failed });

    if (uploadedNames.length > 0) {
      if ($("uploadNotesInput")) $("uploadNotesInput").value = "";
      if ($("uploadReportDate")) $("uploadReportDate").value = "";
      state.selectedUnitIds.clear();
      await Promise.all([loadRetainedReports(false), loadReportHistory()]);
      toast(
        skipped.length
          ? `Uploaded ${uploadedNames.length} new file${uploadedNames.length === 1 ? "" : "s"} · Skipped ${skipped.length} duplicate${skipped.length === 1 ? "" : "s"}.`
          : `Saved & versioned ${uploadedNames.length} new Excel file${uploadedNames.length === 1 ? "" : "s"} in database.`
      );
    } else if (skipped.length > 0) {
      toast(`Skipped ${skipped.length} duplicate file${skipped.length === 1 ? "" : "s"} — nothing new to upload.`);
    }
  }

  async function editReportDate(reportId, currentRawDate, fileName) {
    const info = parseReportDateInfo(currentRawDate);
    const suggestion = info.hasExplicitDate ? info.iso : new Date().toISOString().slice(0, 10);
    const input = prompt(`Enter Report Date for "${fileName}" (YYYY-MM-DD or DD-MM-YY):`, suggestion);
    if (input === null) return;
    const trimmed = input.trim();
    const formatted = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? formatIsoToDmyShort(trimmed) : trimmed;
    try {
      await apiFetch(`/api/reports/${reportId}/date`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportDate: formatted })
      });
      await Promise.all([loadRetainedReports(false), loadReportHistory()]);
      toast(`Updated report date for ${fileName}.`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function deleteRetainedReport(reportId, fileName) {
    if (!confirm(`Remove "${fileName}" from active dashboard? (Historical snapshots stay preserved in Upload History.)`)) return;
    try {
      await apiFetch(`/api/reports/${reportId}`, { method: "DELETE" });
      state.selectedUnitIds.delete(reportId);
      await Promise.all([loadRetainedReports(false), loadReportHistory()]);
      toast(`Removed ${fileName} from active reports.`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function restoreHistorySnapshot(historyId, label) {
    if (!confirm(`Restore "${label}" back to the active dashboard?`)) return;
    try {
      await apiFetch(`/api/reports/history/${historyId}/restore`, { method: "POST" });
      await Promise.all([loadRetainedReports(false), loadReportHistory()]);
      toast(`Restored ${label} successfully.`);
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
      if (!row.ITEM_ID.toLowerCase().includes(q) && !row.ITEM_NAME.toLowerCase().includes(q) &&
          !row.ITEM_CLASS_NAME.toLowerCase().includes(q) && !row.NCGP_NAME.toLowerCase().includes(q)) return false;
    }
    return true;
  }

  function getActiveFilteredRows() {
    const out = [];
    for (const unit of getUnitsForActiveDate()) {
      if (!state.selectedUnitIds.has(unit.id)) continue;
      for (let i = 0; i < unit.rows.length; i++) {
        if (matchesCommonFilters(unit.rows[i])) out.push(unit.rows[i]);
      }
    }
    return out;
  }

  function populateFilterOptions() {
    const ncgps = new Set(), companies = new Set();
    const dateUnits = getUnitsForActiveDate();
    for (const u of dateUnits) {
      if (state.selectedUnitIds.size && !state.selectedUnitIds.has(u.id)) continue;
      for (let i = 0; i < u.rows.length; i++) {
        ncgps.add(u.rows[i].NCGP_NAME);
        companies.add(u.rows[i].ITEM_COMPANY);
      }
    }
    const fill = (sel, vals, label, cur) => {
      const sorted = Array.from(vals).sort((a, b) => a.localeCompare(b));
      sel.innerHTML = `<option value="ALL">${label} (${sorted.length})</option>` +
        sorted.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
      sel.value = vals.has(cur) ? cur : "ALL";
    };
    fill($("filterNcgp"), ncgps, "All Groups", state.filters.ncgp);
    fill($("filterCompany"), companies, "All Companies", state.filters.company);
    state.filters.ncgp = $("filterNcgp").value;
    state.filters.company = $("filterCompany").value;
    populateCascadingClassOptions();
  }

  function populateCascadingClassOptions() {
    const classes = new Map(); // className -> skuCount
    const dateUnits = getUnitsForActiveDate();
    for (const u of dateUnits) {
      if (state.selectedUnitIds.size && !state.selectedUnitIds.has(u.id)) continue;
      for (let i = 0; i < u.rows.length; i++) {
        const r = u.rows[i];
        if (state.filters.ncgp !== "ALL" && r.NCGP_NAME !== state.filters.ncgp) continue;
        if (state.filters.company !== "ALL" && r.ITEM_COMPANY !== state.filters.company) continue;
        classes.set(r.ITEM_CLASS_NAME, (classes.get(r.ITEM_CLASS_NAME) || 0) + 1);
      }
    }
    const sel = $("filterClass");
    const sorted = Array.from(classes.keys()).sort((a, b) => a.localeCompare(b));
    const allLabel = state.filters.ncgp !== "ALL"
      ? `All Classes in ${state.filters.ncgp} (${sorted.length})`
      : `All Classes (${sorted.length})`;
    sel.innerHTML = `<option value="ALL">${escapeHtml(allLabel)}</option>` +
      sorted.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)} (${classes.get(v)})</option>`).join("");
    sel.value = classes.has(state.filters.itemClass) ? state.filters.itemClass : "ALL";
    state.filters.itemClass = sel.value;
  }

  /* -------------------- View Switching -------------------- */
  function switchView(viewName) {
    if (["admin", "insights", "cms"].includes(viewName) && !isAdmin()) viewName = "overview";
    state.activeView = viewName;
    const meta = VIEW_META[viewName] || VIEW_META.overview;
    $("viewTitle").textContent = meta.title;
    $("viewSubtitle").textContent = meta.subtitle;

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });

    $("sidebar").classList.remove("mobile-open");
    $("sidebarBackdrop").classList.add("hidden");

    updateLayoutVisibility();
    trackEvent("view_change", viewName);

    if (viewName === "admin") loadAdminUsers();
    if (viewName === "insights") loadVisitorInsights();
    if (viewName === "cms") loadAdminCms();
    if (viewName === "files") { renderFilesLibrary(); loadReportHistory(); }
    if (viewName === "history-compare") loadReportHistory();
  }

  function updateLayoutVisibility() {
    const meta = VIEW_META[state.activeView] || VIEW_META.overview;
    const hasData = state.units.length > 0;
    $("analyticsChrome").classList.toggle("hidden", !(meta.isAnalytics && hasData));
    $("emptyState").classList.toggle("hidden", !(meta.isAnalytics && !hasData));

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
    const dateUnits = getUnitsForActiveDate();
    const activeDateInfo = dateUnits.length ? parseReportDateInfo(dateUnits[0].reportDate, dateUnits[0].uploadedAt) : null;
    const totalRows = dateUnits.reduce((acc, u) => acc + u.rows.length, 0);
    $("navFileCount").textContent = String(state.units.length);
    $("datasetBadge").classList.toggle("hidden", !hasData);
    $("datasetBadge").textContent = activeDateInfo
      ? `${activeDateInfo.display} · ${dateUnits.length} head${dateUnits.length === 1 ? "" : "s"} · ${fmtInt(totalRows)} rows`
      : `${state.units.length} unit${state.units.length === 1 ? "" : "s"}`;
    $("btnExportXlsx").disabled = !hasData;

    updateLayoutVisibility();
    renderFilesLibrary();
    renderUnitChips();
    if (!hasData) return;

    const rows = getActiveFilteredRows();
    renderKpis(rows);
    renderHeadWiseKpis();
    renderOverviewCharts(rows);
    renderTopTables(rows);
    renderComparisonTab();
    renderPivotTab(rows);
    renderExplorerTab(rows);
  }

  function destroyChart(key) {
    if (state.charts[key]) { state.charts[key].destroy(); state.charts[key] = null; }
  }

  /* -------------------- Analytics Renderers -------------------- */
  function renderUnitChips() {
    const pillsWrap = $("topUnitPills");
    const dateUnits = getUnitsForActiveDate();
    if (!dateUnits.length) {
      if (pillsWrap) pillsWrap.innerHTML = `<span class="hint-text" style="padding:4px 8px;">No Reports Uploaded</span>`;
      $("doubleCountBanner").classList.add("hidden");
      return;
    }

    const selectedAgg = dateUnits.some((u) => u.isAggregate && state.selectedUnitIds.has(u.id));
    const selectedSub = dateUnits.some((u) => !u.isAggregate && state.selectedUnitIds.has(u.id));
    const hasBoth = dateUnits.some((u) => u.isAggregate) && dateUnits.some((u) => !u.isAggregate);

    if (selectedAgg && selectedSub) {
      $("doubleCountBanner").classList.remove("hidden");
      $("doubleCountBanner").querySelector("span").textContent = "Consolidated head (All) is combined with individual heads — totals may double-count.";
    } else if (hasBoth && selectedAgg) {
      $("doubleCountBanner").classList.remove("hidden");
      $("doubleCountBanner").querySelector("span").textContent = "Showing All (consolidated) totals in top KPIs. See Head-Wise Breakdown below or click Best Buy, Market, or Gift & Super Shop to focus.";
    } else {
      $("doubleCountBanner").classList.add("hidden");
    }

    if (pillsWrap) {
      pillsWrap.innerHTML = dateUnits.map((u) => {
        const active = state.selectedUnitIds.has(u.id);
        const dInfo = parseReportDateInfo(u.reportDate, u.uploadedAt);
        const headLabel = getHeadDisplayName(u.name);
        return `
          <button type="button" class="unit-pill-btn ${active ? "active" : ""}" data-unit-id="${u.id}" title="${escapeHtml(u.name)} (${escapeHtml(dInfo.display)}) · Net DO: ${fmtMoneySummary(u.summary.NET_DO)}">
            <span>${escapeHtml(headLabel)}</span>
            <span class="unit-pill-cnt">${fmtInt(u.summary.skus)}</span>
          </button>`;
      }).join("");
    }
  }

  function renderHeadWiseKpis() {
    const card = $("headWiseCard");
    if (!card) return;
    const dateUnits = getUnitsForActiveDate();
    if (dateUnits.length < 2) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");

    const dInfo = parseReportDateInfo(dateUnits[0].reportDate, dateUnits[0].uploadedAt);
    const filterParts = [dInfo.display];
    if (state.filters.ncgp !== "ALL") filterParts.push(state.filters.ncgp);
    if (state.filters.itemClass !== "ALL") filterParts.push(state.filters.itemClass);
    if (state.filters.company !== "ALL") filterParts.push(`Co. ${state.filters.company}`);
    if (state.filters.search) filterParts.push(`"${state.filters.search}"`);
    filterParts.push(getScaleBadgeLabel());
    if ($("headWiseScopeBadge")) $("headWiseScopeBadge").textContent = filterParts.join(" · ");

    const items = dateUnits.map((u) => ({
      unit: u,
      headName: getHeadDisplayName(u.name),
      sum: computeSummary(u.rows.filter(matchesCommonFilters)),
      active: state.selectedUnitIds.has(u.id)
    }));

    const showAbsHint = state.displayMode === "real_crore";
    let html = items.map(({ unit, headName, sum, active }) => {
      const realz = sum.TOTAL_DO ? (sum.NET_DO / sum.TOTAL_DO) * 100 : 0;
      const grossSub = showAbsHint ? `Abs: ${fmtMoneyItem(sum.TOTAL_DO)} · Qty ${fmtQty(sum.TOTAL_DO_QTY)}` : `Qty ${fmtQty(sum.TOTAL_DO_QTY)}`;
      const netSub = showAbsHint ? `Abs: ${fmtMoneyItem(sum.NET_DO)} · Net Qty ${fmtQty(sum.NET_QTY)}` : `Net Qty ${fmtQty(sum.NET_QTY)}`;
      return `
        <tr class="head-row ${active ? "active-head" : ""}" data-select-head="${unit.id}" title="Click to focus dashboard on ${escapeHtml(headName)} (${escapeHtml(unit.name)})">
          <td>
            <span class="unit-mini-badge"><span class="unit-dot" style="background:${unit.color}"></span><strong>${escapeHtml(headName)}</strong></span>
            ${unit.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}
            ${active ? '<span class="pill-info" style="margin-left:4px;font-size:0.64rem;padding:1px 6px;">Selected</span>' : ""}
          </td>
          <td class="num">
            <span class="hw-main">${fmtMoneySummary(sum.TOTAL_DO)}</span>
            <span class="hw-sub">${grossSub}</span>
          </td>
          <td class="num">
            <span class="hw-main text-amber">${fmtMoneySummary(sum.TOTAL_SR)}</span>
            <span class="hw-sub">${fmtPct(sum.TOTAL_SR, sum.TOTAL_DO)} · Qty ${fmtQty(sum.TOTAL_SR_QTY)}</span>
          </td>
          <td class="num">
            <span class="hw-main text-indigo">${fmtMoneySummary(sum.TOTAL_DC)}</span>
            <span class="hw-sub">${fmtPct(sum.TOTAL_DC, sum.TOTAL_DO)} · Qty ${fmtQty(sum.TOTAL_DC_QTY)}</span>
          </td>
          <td class="num">
            <span class="${sum.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(sum.NET_DO)}</span>
            <span class="hw-sub">${netSub}</span>
          </td>
          <td class="num">
            <span class="hw-main ${realz >= 0 ? "text-emerald" : "text-rose"}">${realz.toFixed(1)}%</span>
            <span class="hw-sub">Net ÷ Gross</span>
          </td>
          <td class="num">
            <span class="hw-main">${fmtInt(sum.skus)}</span>
            <span class="hw-sub">${fmtInt(sum.negCount)} neg</span>
          </td>
        </tr>`;
    }).join("");

    // Show Other Channels / Unlisted Heads reconciliation row when All + sub-heads exist
    const aggItem = items.find((x) => x.unit.isAggregate);
    const subItems = items.filter((x) => !x.unit.isAggregate);
    if (aggItem && subItems.length > 0) {
      const subGross = subItems.reduce((a, b) => a + b.sum.TOTAL_DO, 0);
      const subSr = subItems.reduce((a, b) => a + b.sum.TOTAL_SR, 0);
      const subDc = subItems.reduce((a, b) => a + b.sum.TOTAL_DC, 0);
      const subNet = subItems.reduce((a, b) => a + b.sum.NET_DO, 0);
      const gapGross = aggItem.sum.TOTAL_DO - subGross;
      const gapSr = aggItem.sum.TOTAL_SR - subSr;
      const gapDc = aggItem.sum.TOTAL_DC - subDc;
      const gapNet = aggItem.sum.NET_DO - subNet;
      if (Math.abs(gapGross) > 0.01 || Math.abs(gapNet) > 0.01) {
        const gapRealz = gapGross ? (gapNet / gapGross) * 100 : 0;
        html += `
          <tr class="head-summary-row">
            <td><strong>Other Heads (Balance)</strong> <span class="hint-text">All − (${subItems.map((s) => escapeHtml(s.headName)).join(" + ")})</span></td>
            <td class="num"><strong>${fmtMoneySummary(gapGross)}</strong></td>
            <td class="num text-amber">${fmtMoneySummary(gapSr)}</td>
            <td class="num text-indigo">${fmtMoneySummary(gapDc)}</td>
            <td class="num"><strong class="${gapNet >= 0 ? "text-emerald" : "text-rose"}">${fmtMoneySummary(gapNet)}</strong></td>
            <td class="num">${gapRealz.toFixed(1)}%</td>
            <td class="num hint-text">—</td>
          </tr>`;
      }
    }

    $("tableHeadWiseKpis").querySelector("tbody").innerHTML = html;
  }

  function renderKpis(rows) {
    const s = computeSummary(rows);
    const showAbsHint = state.displayMode === "real_crore";
    $("kpiGrossDo").textContent = fmtMoneySummary(s.TOTAL_DO);
    $("kpiGrossDo").title = `${fmtMoneyItem(s.TOTAL_DO)} (${getScaleBadgeLabel()})`;
    $("kpiGrossQty").textContent = showAbsHint
      ? `Abs: ${fmtMoneyItem(s.TOTAL_DO)} · Qty: ${fmtQty(s.TOTAL_DO_QTY)}`
      : `Qty: ${fmtQty(s.TOTAL_DO_QTY)}`;

    $("kpiSr").textContent = fmtMoneySummary(s.TOTAL_SR);
    $("kpiSr").title = `${fmtMoneyItem(s.TOTAL_SR)} (${getScaleBadgeLabel()})`;
    $("kpiSrSub").textContent = `${fmtPct(s.TOTAL_SR, s.TOTAL_DO)} of Gross · Qty ${fmtQty(s.TOTAL_SR_QTY)}`;

    $("kpiDc").textContent = fmtMoneySummary(s.TOTAL_DC);
    $("kpiDc").title = `${fmtMoneyItem(s.TOTAL_DC)} (${getScaleBadgeLabel()})`;
    $("kpiDcSub").textContent = `${fmtPct(s.TOTAL_DC, s.TOTAL_DO)} of Gross · Qty ${fmtQty(s.TOTAL_DC_QTY)}`;

    $("kpiNetDo").textContent = fmtMoneySummary(s.NET_DO);
    $("kpiNetDo").title = `${fmtMoneyItem(s.NET_DO)} (${getScaleBadgeLabel()})`;
    $("kpiNetDo").className = `kpi-value ${s.NET_DO >= 0 ? "text-emerald" : "text-rose"}`;
    $("kpiNetSub").textContent = showAbsHint
      ? `Abs: ${fmtMoneyItem(s.NET_DO)} · Net Qty: ${fmtQty(s.NET_QTY)}`
      : `Net Qty: ${fmtQty(s.NET_QTY)}`;

    const realization = s.TOTAL_DO ? (s.NET_DO / s.TOTAL_DO) * 100 : 0;
    $("kpiRealization").textContent = `${realization.toFixed(1)}%`;
    $("kpiRealization").className = `kpi-value ${realization >= 0 ? "text-emerald" : "text-rose"}`;
    $("kpiRealizationSub").textContent = `Avg Net DO/SKU: ${fmtMoneyItem(s.skus ? s.NET_DO / s.skus : 0)}`;

    $("kpiRows").textContent = fmtInt(s.skus);
    $("kpiNegCount").textContent = `${fmtInt(s.negCount)} negative Net DO (${fmtPct(s.negCount, s.skus)})`;
    const activeNames = getUnitsForActiveDate().filter((u) => state.selectedUnitIds.has(u.id)).map((u) => getHeadDisplayName(u.name));
    $("badgeWaterfallScope").textContent = activeNames.length ? `${activeNames.join(" + ")} · ${getScaleBadgeLabel()}` : "No Unit Selected";
  }

  function renderOverviewCharts(activeRows) {
    if (typeof Chart === "undefined") return;
    Chart.defaults.font.family = '"Inter", -apple-system, BlinkMacSystemFont, sans-serif';
    Chart.defaults.color = "#475569";

    const dateUnits = getUnitsForActiveDate();
    const unitStats = dateUnits.map((u) => ({ unit: u, label: getHeadDisplayName(u.name), sum: computeSummary(u.rows.filter(matchesCommonFilters)) }));
    destroyChart("units");
    state.charts.units = new Chart($("chartUnits"), {
      type: "bar",
      data: {
        labels: unitStats.map((x) => x.label),
        datasets: [
          { label: "Gross DO", data: unitStats.map((x) => scaleVal(x.sum.TOTAL_DO)), backgroundColor: "#2563eb", borderRadius: 5 },
          { label: "DO Cancel (DC)", data: unitStats.map((x) => scaleVal(x.sum.TOTAL_DC)), backgroundColor: "#6366f1", borderRadius: 5 },
          { label: "Sales Return", data: unitStats.map((x) => scaleVal(x.sum.TOTAL_SR)), backgroundColor: "#f59e0b", borderRadius: 5 },
          { label: "Net DO", data: unitStats.map((x) => scaleVal(x.sum.NET_DO)), backgroundColor: unitStats.map((x) => (x.sum.NET_DO >= 0 ? "#10b981" : "#ef4444")), borderRadius: 5 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 11, padding: 14 } }, tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtChartTooltip(ctx.parsed.y)}` } } },
        scales: { y: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } }, x: { grid: { display: false } } }
      }
    });

    const activeSum = computeSummary(activeRows);
    destroyChart("waterfall");
    state.charts.waterfall = new Chart($("chartWaterfall"), {
      type: "bar",
      data: {
        labels: ["Gross DO", "Sales Return (-)", "DO Cancel (-)", "Net Discount (-)", "Net DO"],
        datasets: [{
          label: "Value",
          data: [scaleVal(activeSum.TOTAL_DO), -scaleVal(activeSum.TOTAL_SR), -scaleVal(activeSum.TOTAL_DC), -scaleVal(activeSum.NET_DISC), scaleVal(activeSum.NET_DO)],
          backgroundColor: ["#2563eb", "#f59e0b", "#6366f1", "#94a3b8", activeSum.NET_DO >= 0 ? "#10b981" : "#ef4444"],
          borderRadius: 6
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => fmtChartTooltip(ctx.parsed.y) } } },
        scales: { y: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } }, x: { grid: { display: false } } }
      }
    });

    const metric = state.ncgpChartMetric;
    const ncgpMap = new Map();
    for (const r of activeRows) ncgpMap.set(r.NCGP_NAME, (ncgpMap.get(r.NCGP_NAME) || 0) + r[metric]);
    const topNcgp = Array.from(ncgpMap.entries()).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 12).sort((a, b) => b[1] - a[1]);

    destroyChart("ncgp");
    state.charts.ncgp = new Chart($("chartNcgp"), {
      type: "bar",
      data: {
        labels: topNcgp.map((x) => x[0]),
        datasets: [{ label: metric.replace("_", " "), data: topNcgp.map((x) => scaleVal(x[1])), backgroundColor: topNcgp.map((x) => (x[1] >= 0 ? "#2563eb" : "#ef4444")), borderRadius: 5 }]
      },
      options: {
        indexAxis: "y", responsive: true, maintainAspectRatio: false,
        onClick: (_, elements) => {
          if (!elements.length) return;
          const label = topNcgp[elements[0].index][0];
          state.filters.ncgp = state.filters.ncgp === label ? "ALL" : label;
          $("filterNcgp").value = state.filters.ncgp;
          populateCascadingClassOptions();
          state.explorerPage = 1;
          renderAll();
        },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${fmtChartTooltip(ctx.parsed.x)} (click to filter)` } } },
        scales: { x: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } }, y: { grid: { display: false } } }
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
          { label: "Gross DO", data: compArr.map((x) => scaleVal(x[1].gross)), backgroundColor: "#2563eb", borderRadius: 5 },
          { label: "DO Cancel (DC)", data: compArr.map((x) => scaleVal(x[1].dc)), backgroundColor: "#6366f1", borderRadius: 5 },
          { label: "Net DO", data: compArr.map((x) => scaleVal(x[1].net)), backgroundColor: compArr.map((x) => (x[1].net >= 0 ? "#10b981" : "#ef4444")), borderRadius: 5 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 11, padding: 14 } }, tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtChartTooltip(ctx.parsed.y)}` } } },
        scales: { y: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } }, x: { grid: { display: false } } }
      }
    });
  }

  function renderTopTables(rows) {
    const byItem = new Map();
    for (const r of rows) {
      let item = byItem.get(r.ITEM_ID);
      if (!item) { item = { ITEM_ID: r.ITEM_ID, ITEM_NAME: r.ITEM_NAME, NCGP_NAME: r.NCGP_NAME, TOTAL_DO: 0, TOTAL_SR: 0, TOTAL_DC: 0, NET_DO: 0, NET_QTY: 0 }; byItem.set(r.ITEM_ID, item); }
      item.TOTAL_DO += r.TOTAL_DO; item.TOTAL_SR += r.TOTAL_SR; item.TOTAL_DC += r.TOTAL_DC; item.NET_DO += r.NET_DO; item.NET_QTY += r.NET_QTY;
    }
    const items = Array.from(byItem.values());
    const topPos = items.filter((x) => x.NET_DO > 0).sort((a, b) => b.NET_DO - a.NET_DO).slice(0, 10);
    const topNeg = items.filter((x) => x.NET_DO < 0).sort((a, b) => a.NET_DO - b.NET_DO).slice(0, 10);

    $("tableTopPos").querySelector("tbody").innerHTML = topPos.length
      ? topPos.map((r) => `<tr class="clickable" data-drill-item="${escapeHtml(r.ITEM_ID)}"><td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span><span class="item-code">${escapeHtml(r.ITEM_ID)}</span></td><td>${escapeHtml(r.NCGP_NAME)}</td><td class="num">${fmtMoneyItem(r.TOTAL_DO)}</td><td class="num"><span class="pill-pos">${fmtMoneyItem(r.NET_DO)}</span></td><td class="num">${fmtQty(r.NET_QTY)}</td></tr>`).join("")
      : `<tr><td colspan="5" class="hint-text">No positive Net DO items.</td></tr>`;

    $("tableTopNeg").querySelector("tbody").innerHTML = topNeg.length
      ? topNeg.map((r) => `<tr class="clickable" data-drill-item="${escapeHtml(r.ITEM_ID)}"><td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span><span class="item-code">${escapeHtml(r.ITEM_ID)}</span></td><td>${escapeHtml(r.NCGP_NAME)}</td><td class="num">${fmtMoneyItem(r.TOTAL_DO)}</td><td class="num">${fmtMoneyItem(r.TOTAL_DC + r.TOTAL_SR)}</td><td class="num"><span class="pill-neg">${fmtMoneyItem(r.NET_DO)}</span></td></tr>`).join("")
      : `<tr><td colspan="5" class="hint-text">No negative Net DO items.</td></tr>`;
  }

  function renderComparisonTab() {
    const dateUnits = getUnitsForActiveDate();
    const unitSummaries = dateUnits.map((u) => ({ unit: u, headName: getHeadDisplayName(u.name), sum: computeSummary(u.rows.filter(matchesCommonFilters)) }));
    const agg = unitSummaries.find((x) => x.unit.isAggregate);
    const subs = unitSummaries.filter((x) => !x.unit.isAggregate);

    let html = unitSummaries.map(({ unit, headName, sum }) => `
      <tr>
        <td><span class="unit-mini-badge"><span class="unit-dot" style="background:${unit.color}"></span>${escapeHtml(headName)}</span>${unit.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}</td>
        <td class="hint-text">${escapeHtml(parseReportDateInfo(unit.reportDate, unit.uploadedAt).display)}</td>
        <td class="num">${fmtInt(sum.skus)}</td><td class="num">${fmtMoneySummary(sum.TOTAL_DO)}</td>
        <td class="num">${fmtMoneySummary(sum.TOTAL_SR)}</td><td class="num">${fmtPct(sum.TOTAL_SR, sum.TOTAL_DO)}</td>
        <td class="num">${fmtMoneySummary(sum.TOTAL_DC)}</td><td class="num">${fmtPct(sum.TOTAL_DC, sum.TOTAL_DO)}</td>
        <td class="num"><span class="${sum.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(sum.NET_DO)}</span></td>
        <td class="num">${fmtQty(sum.NET_QTY)}</td>
      </tr>`).join("");

    if (agg && subs.length > 0) {
      const subTot = {
        skus: subs.reduce((a, b) => a + b.sum.skus, 0), TOTAL_DO: subs.reduce((a, b) => a + b.sum.TOTAL_DO, 0),
        TOTAL_SR: subs.reduce((a, b) => a + b.sum.TOTAL_SR, 0), TOTAL_DC: subs.reduce((a, b) => a + b.sum.TOTAL_DC, 0),
        NET_DO: subs.reduce((a, b) => a + b.sum.NET_DO, 0), NET_QTY: subs.reduce((a, b) => a + b.sum.NET_QTY, 0)
      };
      const gap = {
        TOTAL_DO: agg.sum.TOTAL_DO - subTot.TOTAL_DO, TOTAL_SR: agg.sum.TOTAL_SR - subTot.TOTAL_SR,
        TOTAL_DC: agg.sum.TOTAL_DC - subTot.TOTAL_DC, NET_DO: agg.sum.NET_DO - subTot.NET_DO, NET_QTY: agg.sum.NET_QTY - subTot.NET_QTY
      };
      html += `
        <tr class="row-total"><td>Uploaded Sub-Heads Combined (${subs.length})</td><td>—</td><td class="num">${fmtInt(subTot.skus)}</td><td class="num">${fmtMoneySummary(subTot.TOTAL_DO)}</td><td class="num">${fmtMoneySummary(subTot.TOTAL_SR)}</td><td class="num">${fmtPct(subTot.TOTAL_SR, subTot.TOTAL_DO)}</td><td class="num">${fmtMoneySummary(subTot.TOTAL_DC)}</td><td class="num">${fmtPct(subTot.TOTAL_DC, subTot.TOTAL_DO)}</td><td class="num">${fmtMoneySummary(subTot.NET_DO)}</td><td class="num">${fmtQty(subTot.NET_QTY)}</td></tr>
        <tr><td><strong>Other Heads Gap</strong> <span class="hint-text">(${escapeHtml(agg.headName)} − Sub-Heads)</span></td><td>—</td><td class="num">—</td><td class="num">${fmtMoneySummary(gap.TOTAL_DO)}</td><td class="num">${fmtMoneySummary(gap.TOTAL_SR)}</td><td class="num">${fmtPct(gap.TOTAL_SR, gap.TOTAL_DO)}</td><td class="num">${fmtMoneySummary(gap.TOTAL_DC)}</td><td class="num">${fmtPct(gap.TOTAL_DC, gap.TOTAL_DO)}</td><td class="num"><strong>${fmtMoneySummary(gap.NET_DO)}</strong></td><td class="num">${fmtQty(gap.NET_QTY)}</td></tr>`;
      $("allGapNote").classList.remove("hidden");
      $("allGapNote").innerHTML = `<strong>Reconciliation insight:</strong> Uploaded heads (${subs.map((s) => escapeHtml(s.headName)).join(" + ")}) account for <strong>${fmtPct(subTot.TOTAL_DO, agg.sum.TOTAL_DO)}</strong> of ${escapeHtml(agg.headName)}'s Gross DO. Remaining <strong>${fmtMoneySummary(gap.TOTAL_DO)}</strong> Gross DO (<strong>${fmtMoneySummary(gap.NET_DO)}</strong> Net DO) comes from other heads.`;
    } else {
      $("allGapNote").classList.add("hidden");
    }
    $("tableUnitSummary").querySelector("tbody").innerHTML = html;

    const groupBy = state.compareGroupBy, metric = state.compareMetric;
    const isQtyMetric = metric === "NET_QTY";
    const fmtCell = (v) => isQtyMetric ? fmtQty(v) : (groupBy === "ITEM_ID" ? fmtMoneyItem(v) : fmtMoneySummary(v));
    const matrix = new Map();
    for (const u of dateUnits) {
      for (const r of u.rows.filter(matchesCommonFilters)) {
        const key = r[groupBy];
        let entry = matrix.get(key);
        if (!entry) { entry = { key, label: groupBy === "ITEM_ID" ? r.ITEM_NAME : key, subLabel: groupBy === "ITEM_ID" ? `${r.ITEM_ID} · ${r.NCGP_NAME}` : "", vals: {} }; matrix.set(key, entry); }
        entry.vals[u.id] = (entry.vals[u.id] || 0) + r[metric];
      }
    }
    const showGapCol = Boolean(agg && subs.length > 0);
    const sortUnitId = agg ? agg.unit.id : dateUnits[0]?.id;
    const rowsArr = Array.from(matrix.values()).sort((a, b) => Math.abs(b.vals[sortUnitId] || 0) - Math.abs(a.vals[sortUnitId] || 0)).slice(0, 100);

    $("tableCrossUnit").querySelector("thead").innerHTML = `<tr><th>${groupBy === "NCGP_NAME" ? "Group (NCGP)" : groupBy === "ITEM_COMPANY" ? "Company" : groupBy === "ITEM_CLASS_NAME" ? "Item Class" : "Item"}</th>${dateUnits.map((u) => `<th class="num">${escapeHtml(getHeadDisplayName(u.name))}</th>`).join("")}${showGapCol ? `<th class="num">Other Heads Gap</th>` : ""}</tr>`;
    $("tableCrossUnit").querySelector("tbody").innerHTML = rowsArr.length
      ? rowsArr.map((row) => {
          let gapHtml = "";
          if (showGapCol) {
            const gVal = (row.vals[agg.unit.id] || 0) - subs.reduce((acc, s) => acc + (row.vals[s.unit.id] || 0), 0);
            gapHtml = `<td class="num ${gVal < 0 ? "text-rose" : ""}">${fmtCell(gVal)}</td>`;
          }
          return `<tr><td class="item-cell"><span class="item-title" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>${row.subLabel ? `<span class="item-code">${escapeHtml(row.subLabel)}</span>` : ""}</td>${dateUnits.map((u) => { const v = row.vals[u.id] || 0; return `<td class="num ${v < 0 ? "text-rose" : v === 0 ? "hint-text" : ""}">${v === 0 ? "—" : fmtCell(v)}</td>`; }).join("")}${gapHtml}</tr>`;
        }).join("")
      : `<tr><td colspan="${dateUnits.length + 2}" class="hint-text">No matching records.</td></tr>`;
  }

  function renderPivotTab(rows) {
    const { col, dir } = state.pivotSort;
    const isHierarchy = state.pivotGroup === "HIERARCHY";
    const q = (state.pivotSearch || "").toLowerCase();

    if ($("pivotTreeControls")) {
      $("pivotTreeControls").classList.toggle("hidden", !isHierarchy);
    }

    $("tablePivot").querySelectorAll("thead th[data-sort]").forEach((th) => {
      th.classList.remove("sorted-asc", "sorted-desc");
      if (th.dataset.sort === col) th.classList.add(dir === "asc" ? "sorted-asc" : "sorted-desc");
    });

    const sortFn = (a, b) =>
      (typeof a[col] === "string" ? a[col].localeCompare(b[col]) : a[col] - b[col]) * (dir === "asc" ? 1 : -1);

    if (isHierarchy) {
      const groupMap = new Map();
      for (const r of rows) {
        const gKey = r.NCGP_NAME;
        let g = groupMap.get(gKey);
        if (!g) {
          g = { key: gKey, skus: 0, TOTAL_DO: 0, TOTAL_DO_QTY: 0, TOTAL_SR: 0, TOTAL_DC: 0, NET_DO: 0, NET_QTY: 0, classes: new Map() };
          groupMap.set(gKey, g);
        }
        g.skus++; g.TOTAL_DO += r.TOTAL_DO; g.TOTAL_DO_QTY += r.TOTAL_DO_QTY;
        g.TOTAL_SR += r.TOTAL_SR; g.TOTAL_DC += r.TOTAL_DC; g.NET_DO += r.NET_DO; g.NET_QTY += r.NET_QTY;

        const cKey = r.ITEM_CLASS_NAME;
        let c = g.classes.get(cKey);
        if (!c) {
          c = { key: cKey, group: gKey, skus: 0, TOTAL_DO: 0, TOTAL_DO_QTY: 0, TOTAL_SR: 0, TOTAL_DC: 0, NET_DO: 0, NET_QTY: 0 };
          g.classes.set(cKey, c);
        }
        c.skus++; c.TOTAL_DO += r.TOTAL_DO; c.TOTAL_DO_QTY += r.TOTAL_DO_QTY;
        c.TOTAL_SR += r.TOTAL_SR; c.TOTAL_DC += r.TOTAL_DC; c.NET_DO += r.NET_DO; c.NET_QTY += r.NET_QTY;
      }

      let groups = Array.from(groupMap.values()).map((g) => {
        let classList = Array.from(g.classes.values()).map((c) => ({
          ...c,
          srPct: c.TOTAL_DO ? (c.TOTAL_SR / c.TOTAL_DO) * 100 : 0,
          dcPct: c.TOTAL_DO ? (c.TOTAL_DC / c.TOTAL_DO) * 100 : 0
        }));
        if (q) {
          const groupMatch = g.key.toLowerCase().includes(q);
          if (!groupMatch) {
            classList = classList.filter((c) => c.key.toLowerCase().includes(q));
          }
        }
        classList.sort(sortFn);
        return {
          ...g,
          srPct: g.TOTAL_DO ? (g.TOTAL_SR / g.TOTAL_DO) * 100 : 0,
          dcPct: g.TOTAL_DO ? (g.TOTAL_DC / g.TOTAL_DO) * 100 : 0,
          classList
        };
      });

      if (q) groups = groups.filter((g) => g.key.toLowerCase().includes(q) || g.classList.length > 0);
      groups.sort(sortFn);

      // Auto-expand first group on initial load or when filtering to a specific group/search
      if (state.expandedGroups.size === 0 && groups.length > 0) {
        if (groups.length <= 3 || q || state.filters.ncgp !== "ALL") {
          groups.forEach((g) => state.expandedGroups.add(g.key));
        } else {
          state.expandedGroups.add(groups[0].key);
        }
      }

      const exportRows = [];
      let html = "";
      for (const g of groups) {
        const isOpen = Boolean(q) || state.filters.ncgp !== "ALL" || state.expandedGroups.has(g.key);
        html += `
          <tr class="pivot-group-row" data-toggle-group="${escapeHtml(g.key)}">
            <td>
              <span class="tree-chevron">${isOpen ? "▼" : "▶"}</span>
              ${escapeHtml(g.key)}
              <span class="group-class-count">${g.classList.length} class${g.classList.length === 1 ? "" : "es"}</span>
            </td>
            <td class="num">${fmtInt(g.skus)}</td>
            <td class="num">${fmtMoneySummary(g.TOTAL_DO)}</td>
            <td class="num">${fmtQty(g.TOTAL_DO_QTY)}</td>
            <td class="num">${fmtMoneySummary(g.TOTAL_SR)}</td>
            <td class="num">${g.srPct.toFixed(1)}%</td>
            <td class="num">${fmtMoneySummary(g.TOTAL_DC)}</td>
            <td class="num">${g.dcPct.toFixed(1)}%</td>
            <td class="num"><span class="${g.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(g.NET_DO)}</span></td>
            <td class="num">${fmtQty(g.NET_QTY)}</td>
          </tr>`;

        for (const c of g.classList) {
          exportRows.push({
            GROUP_NCGP: g.key,
            ITEM_CLASS: c.key,
            SKUS: c.skus,
            TOTAL_DO: c.TOTAL_DO,
            TOTAL_DO_QTY: c.TOTAL_DO_QTY,
            TOTAL_SR: c.TOTAL_SR,
            SR_PCT: Number(c.srPct.toFixed(2)),
            TOTAL_DC: c.TOTAL_DC,
            DC_PCT: Number(c.dcPct.toFixed(2)),
            NET_DO: c.NET_DO,
            NET_QTY: c.NET_QTY
          });
          if (isOpen) {
            html += `
              <tr class="pivot-class-row clickable" data-pivot-group="${escapeHtml(g.key)}" data-pivot-class="${escapeHtml(c.key)}">
                <td>
                  ${escapeHtml(c.key)}
                  <span class="class-drill-hint">View SKUs →</span>
                </td>
                <td class="num">${fmtInt(c.skus)}</td>
                <td class="num">${fmtMoneySummary(c.TOTAL_DO)}</td>
                <td class="num">${fmtQty(c.TOTAL_DO_QTY)}</td>
                <td class="num">${fmtMoneySummary(c.TOTAL_SR)}</td>
                <td class="num">${c.srPct.toFixed(1)}%</td>
                <td class="num">${fmtMoneySummary(c.TOTAL_DC)}</td>
                <td class="num">${c.dcPct.toFixed(1)}%</td>
                <td class="num"><span class="${c.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(c.NET_DO)}</span></td>
                <td class="num">${fmtQty(c.NET_QTY)}</td>
              </tr>`;
          }
        }
      }

      state.pivotExportRows = exportRows;
      $("tablePivot").querySelector("tbody").innerHTML = html || `<tr><td colspan="10" class="hint-text">No groups or item classes match filters.</td></tr>`;
      return;
    }

    // Flat Pivot Modes (Group / Item Class / Company)
    const map = new Map();
    for (const r of rows) {
      const key = r[state.pivotGroup];
      let g = map.get(key);
      if (!g) { g = { key, skus: 0, TOTAL_DO: 0, TOTAL_DO_QTY: 0, TOTAL_SR: 0, TOTAL_DC: 0, NET_DO: 0, NET_QTY: 0 }; map.set(key, g); }
      g.skus++; g.TOTAL_DO += r.TOTAL_DO; g.TOTAL_DO_QTY += r.TOTAL_DO_QTY; g.TOTAL_SR += r.TOTAL_SR; g.TOTAL_DC += r.TOTAL_DC; g.NET_DO += r.NET_DO; g.NET_QTY += r.NET_QTY;
    }
    let list = Array.from(map.values()).map((g) => ({
      ...g,
      srPct: g.TOTAL_DO ? (g.TOTAL_SR / g.TOTAL_DO) * 100 : 0,
      dcPct: g.TOTAL_DO ? (g.TOTAL_DC / g.TOTAL_DO) * 100 : 0
    }));
    if (q) list = list.filter((g) => g.key.toLowerCase().includes(q));
    list.sort(sortFn);

    state.pivotExportRows = list.map((g) => ({
      GROUP_KEY: g.key, SKUS: g.skus, TOTAL_DO: g.TOTAL_DO, TOTAL_DO_QTY: g.TOTAL_DO_QTY,
      TOTAL_SR: g.TOTAL_SR, SR_PCT: Number(g.srPct.toFixed(2)),
      TOTAL_DC: g.TOTAL_DC, DC_PCT: Number(g.dcPct.toFixed(2)),
      NET_DO: g.NET_DO, NET_QTY: g.NET_QTY
    }));

    $("tablePivot").querySelector("tbody").innerHTML = list.length
      ? list.map((g) => `<tr class="clickable" data-pivot-key="${escapeHtml(g.key)}"><td><strong>${escapeHtml(g.key)}</strong></td><td class="num">${fmtInt(g.skus)}</td><td class="num">${fmtMoneySummary(g.TOTAL_DO)}</td><td class="num">${fmtQty(g.TOTAL_DO_QTY)}</td><td class="num">${fmtMoneySummary(g.TOTAL_SR)}</td><td class="num">${g.srPct.toFixed(1)}%</td><td class="num">${fmtMoneySummary(g.TOTAL_DC)}</td><td class="num">${g.dcPct.toFixed(1)}%</td><td class="num"><span class="${g.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(g.NET_DO)}</span></td><td class="num">${fmtQty(g.NET_QTY)}</td></tr>`).join("")
      : `<tr><td colspan="10" class="hint-text">No groups match filters.</td></tr>`;
  }

  function exportPivotExcel() {
    const raw = state.pivotExportRows || [];
    if (!raw.length || typeof XLSX === "undefined") { toast("No pivot data to export.", true); return; }
    const f = getScaleFactor();
    const tag = f === 1000 ? "Real" : "Div1000";
    const data = raw.map((r) => ({
      ...r,
      TOTAL_DO: r.TOTAL_DO * f,
      TOTAL_DO_QTY: r.TOTAL_DO_QTY * f,
      TOTAL_SR: r.TOTAL_SR * f,
      TOTAL_DC: r.TOTAL_DC * f,
      NET_DO: r.NET_DO * f,
      NET_QTY: r.NET_QTY * f
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Group_Class_DO");
    XLSX.writeFile(wb, `DO_Group_Class_${tag}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    trackEvent("export", "groups", { format: "xlsx", rows: data.length, scale: tag });
    toast(`Exported ${fmtInt(data.length)} Group > Class rows (${getScaleBadgeLabel()}) to Excel.`);
  }

  function renderExplorerTab(rows) {
    const { col, dir } = state.explorerSort;
    const mult = dir === "asc" ? 1 : -1;
    const sorted = rows.slice().sort((a, b) => {
      const primary = (typeof a[col] === "string" ? a[col].localeCompare(b[col]) : a[col] - b[col]) * mult;
      if (primary !== 0) return primary;
      if (col === "NCGP_NAME") {
        const clsCmp = a.ITEM_CLASS_NAME.localeCompare(b.ITEM_CLASS_NAME);
        if (clsCmp !== 0) return clsCmp;
      }
      return b.NET_DO - a.NET_DO;
    });
    const pageSize = state.explorerPageSize;
    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    if (state.explorerPage > totalPages) state.explorerPage = totalPages;
    if (state.explorerPage < 1) state.explorerPage = 1;
    const start = (state.explorerPage - 1) * pageSize;
    const pageRows = sorted.slice(start, start + pageSize);

    $("explorerMeta").textContent = sorted.length ? `Showing ${fmtInt(start + 1)}–${fmtInt(Math.min(start + pageSize, sorted.length))} of ${fmtInt(sorted.length)} filtered items (${getScaleBadgeLabel()})` : "Showing 0 items";
    $("pageInfo").textContent = `Page ${state.explorerPage} of ${totalPages}`;
    $("btnPrevPage").disabled = state.explorerPage <= 1;
    $("btnNextPage").disabled = state.explorerPage >= totalPages;

    $("tableExplorer").querySelectorAll("thead th[data-sort]").forEach((th) => { th.classList.remove("sorted-asc", "sorted-desc"); if (th.dataset.sort === col) th.classList.add(dir === "asc" ? "sorted-asc" : "sorted-desc"); });
    const colorByUnit = new Map(state.units.map((u) => [u.name, u.color]));
    $("tableExplorer").querySelector("tbody").innerHTML = pageRows.length
      ? pageRows.map((r) => `<tr><td><span class="unit-mini-badge"><span class="unit-dot" style="background:${colorByUnit.get(r.unit) || "#64748b"}"></span>${escapeHtml(r.unit)}</span></td><td><span class="item-code">${escapeHtml(r.ITEM_ID)}</span></td><td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_NAME)}">${escapeHtml(r.ITEM_NAME)}</span></td><td>${escapeHtml(r.NCGP_NAME)}</td><td class="item-cell"><span class="item-title" title="${escapeHtml(r.ITEM_CLASS_NAME)}">${escapeHtml(r.ITEM_CLASS_NAME)}</span></td><td>${escapeHtml(r.ITEM_COMPANY)}</td><td class="num">${fmtMoneyItem(r.TOTAL_DO)}</td><td class="num">${fmtMoneyItem(r.TOTAL_SR)}</td><td class="num">${fmtMoneyItem(r.TOTAL_DC)}</td><td class="num"><span class="${r.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneyItem(r.NET_DO)}</span></td><td class="num">${fmtQty(r.NET_QTY)}</td></tr>`).join("")
      : `<tr><td colspan="11" class="hint-text">No items match filters.</td></tr>`;
  }

  /* -------------------- View 6: Retained Files & Version History -------------------- */
  function populateFilesFilters() {
    const dateSel = $("filesFilterDate");
    const unitSel = $("filesFilterUnit");
    if (!dateSel || !unitSel) return;

    const dateMap = new Map();
    const units = new Set();
    for (const u of state.units) {
      const d = parseReportDateInfo(u.reportDate, u.uploadedAt);
      if (d.iso) dateMap.set(d.iso, d);
      units.add(u.name);
    }

    const sortedDates = Array.from(dateMap.values()).sort((a, b) => b.ts - a.ts);
    const curDate = dateSel.value || "ALL";
    dateSel.innerHTML = `<option value="ALL">All Report Dates (${sortedDates.length})</option>` +
      sortedDates.map((d) => `<option value="${escapeHtml(d.iso)}">${escapeHtml(d.display)}</option>`).join("");
    dateSel.value = dateMap.has(curDate) ? curDate : "ALL";

    const sortedUnits = Array.from(units).sort();
    const curUnit = unitSel.value || "ALL";
    unitSel.innerHTML = `<option value="ALL">All Units (${sortedUnits.length})</option>` +
      sortedUnits.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    unitSel.value = units.has(curUnit) ? curUnit : "ALL";
  }

  function renderFilesLibrary() {
    const fDate = $("filesFilterDate")?.value || "ALL";
    const fUnit = $("filesFilterUnit")?.value || "ALL";
    const sortBy = state.filesSort || "report_date_desc";

    const filtered = state.units.filter((u) => {
      const d = parseReportDateInfo(u.reportDate, u.uploadedAt);
      if (fDate !== "ALL" && d.iso !== fDate) return false;
      if (fUnit !== "ALL" && u.name !== fUnit) return false;
      return true;
    }).map((u) => ({
      ...u,
      _dateInfo: parseReportDateInfo(u.reportDate, u.uploadedAt),
      _uploadTs: new Date(u.uploadedAt || 0).getTime() || 0
    }));

    filtered.sort((a, b) => {
      switch (sortBy) {
        case "report_date_asc": return (a._dateInfo.ts - b._dateInfo.ts) || (b.isAggregate ? 1 : -1) || a.name.localeCompare(b.name);
        case "uploaded_desc": return (b._uploadTs - a._uploadTs) || a.name.localeCompare(b.name);
        case "uploaded_asc": return (a._uploadTs - b._uploadTs) || a.name.localeCompare(b.name);
        case "net_do_desc": return (b.summary.NET_DO - a.summary.NET_DO);
        case "net_do_asc": return (a.summary.NET_DO - b.summary.NET_DO);
        case "skus_desc": return (b.summary.skus - a.summary.skus);
        case "skus_asc": return (a.summary.skus - b.summary.skus);
        case "size_desc": return ((b.fileSize || 0) - (a.fileSize || 0));
        case "size_asc": return ((a.fileSize || 0) - (b.fileSize || 0));
        case "unit_asc": return a.name.localeCompare(b.name) || (b._dateInfo.ts - a._dateInfo.ts);
        case "unit_desc": return b.name.localeCompare(a.name) || (b._dateInfo.ts - a._dateInfo.ts);
        case "report_date_desc":
        default:
          return (b._dateInfo.ts - a._dateInfo.ts) || (Boolean(b.isAggregate) - Boolean(a.isAggregate)) || a.name.localeCompare(b.name);
      }
    });

    const totalSize = filtered.reduce((a, u) => a + (u.fileSize || 0), 0);
    const uniqueDates = new Set(filtered.map((u) => u._dateInfo.iso).filter(Boolean)).size;
    $("filesLibraryMeta").textContent = `${filtered.length} of ${state.units.length} active file${state.units.length === 1 ? "" : "s"} · ${uniqueDates} report date${uniqueDates === 1 ? "" : "s"} (${fmtBytes(totalSize)} total)`;

    const renderFileRow = (u) => {
      const canEdit = canUpload() && (isAdmin() || (state.user && u.uploadedBy === state.user.id));
      const d = u._dateInfo;
      return `
        <tr>
          <td>
            <span class="date-pill ${d.hasExplicitDate ? "" : "fallback"}" title="${d.hasExplicitDate ? "Report Date" : "Using Upload Date (no explicit date found)"}">${escapeHtml(d.display)}</span>
            ${u.sheetName ? `<div class="item-code">Sheet: ${escapeHtml(u.sheetName)}</div>` : ""}
          </td>
          <td><span class="unit-mini-badge"><span class="unit-dot" style="background:${u.color}"></span>${escapeHtml(u.name)}</span>${u.isAggregate ? '<span class="unit-tag">Consolidated</span>' : ""}</td>
          <td><strong>${escapeHtml(u.fileName)}</strong></td>
          <td class="num">${fmtInt(u.summary.skus)}</td>
          <td class="num"><span class="${u.summary.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(u.summary.NET_DO)}</span></td>
          <td class="num">${fmtBytes(u.fileSize)}</td>
          <td class="hint-text">${escapeHtml(u.uploadedByEmail || "—")}</td>
          <td class="hint-text">${escapeHtml(fmtDateTime(u.uploadedAt))}</td>
          <td class="num">
            <div class="inline-controls" style="justify-content:flex-end;">
              ${canEdit ? `<button type="button" class="btn btn-secondary btn-xs" data-edit-date="${u.id}" data-cur-date="${escapeHtml(u.reportDate || "")}" data-file-name="${escapeHtml(u.fileName)}" title="Edit Report Date">Date</button>` : ""}
              <a class="btn btn-secondary btn-xs" href="/api/reports/${u.id}/download">Download</a>
              ${canEdit ? `<button type="button" class="btn btn-danger-outline btn-xs" data-delete-report="${u.id}" data-file-name="${escapeHtml(u.fileName)}">Remove</button>` : ""}
            </div>
          </td>
        </tr>`;
    };

    const tbody = $("tableRetainedFiles").querySelector("tbody");
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="9" class="hint-text">No active Excel files match the selected date/unit filters.</td></tr>`;
      return;
    }

    if (state.filesViewMode === "grouped") {
      // Group chronologically by parsed report date
      const groups = new Map();
      for (const u of filtered) {
        const key = u._dateInfo.iso || "undated";
        let g = groups.get(key);
        if (!g) { g = { key, info: u._dateInfo, items: [] }; groups.set(key, g); }
        g.items.push(u);
      }
      const asc = sortBy === "report_date_asc" || sortBy === "uploaded_asc";
      const orderedGroups = Array.from(groups.values()).sort((a, b) => (a.info.ts - b.info.ts) * (asc ? 1 : -1));

      let html = "";
      for (const g of orderedGroups) {
        const aggRep = g.items.find((x) => x.isAggregate) || g.items[0];
        const summaryHint = aggRep
          ? `${aggRep.name} Net DO: ${fmtMoneySummary(aggRep.summary.NET_DO)}`
          : "";
        html += `
          <tr class="date-group-row">
            <td colspan="9">
              <div class="date-group-bar">
                <div class="date-group-left">
                  <span class="date-pill">${escapeHtml(g.info.display)}</span>
                  <span>${g.items.length} file${g.items.length === 1 ? "" : "s"}</span>
                  <span class="hint-text">${escapeHtml(summaryHint)}</span>
                </div>
                <button type="button" class="btn btn-secondary btn-xs" data-compare-date="${escapeHtml(g.info.iso)}" data-compare-unit="${escapeHtml(aggRep ? aggRep.name : "")}">Compare Date →</button>
              </div>
            </td>
          </tr>`;
        html += g.items.map(renderFileRow).join("");
      }
      tbody.innerHTML = html;
    } else {
      tbody.innerHTML = filtered.map(renderFileRow).join("");
    }
  }

  function populateHistoryFilters() {
    const units = Array.from(new Set(state.history.map((h) => h.name))).sort();
    const sel = $("historyFilterUnit");
    const cur = sel.value || "ALL";
    sel.innerHTML = `<option value="ALL">All Units (${units.length})</option>` +
      units.map((u) => `<option value="${escapeHtml(u)}">${escapeHtml(u)}</option>`).join("");
    sel.value = units.includes(cur) ? cur : "ALL";

    const dateSel = $("historyFilterDate");
    if (dateSel) {
      const dateMap = new Map();
      for (const h of state.history) {
        const d = parseReportDateInfo(h.reportDate, h.uploadedAt);
        if (d.iso) dateMap.set(d.iso, d);
      }
      const sortedDates = Array.from(dateMap.values()).sort((a, b) => b.ts - a.ts);
      const curDate = dateSel.value || "ALL";
      dateSel.innerHTML = `<option value="ALL">All Report Dates (${sortedDates.length})</option>` +
        sortedDates.map((d) => `<option value="${escapeHtml(d.iso)}">${escapeHtml(d.display)}</option>`).join("");
      dateSel.value = dateMap.has(curDate) ? curDate : "ALL";
    }
  }

  function renderFileHistory() {
    const fDate = $("historyFilterDate")?.value || "ALL";
    const fUnit = $("historyFilterUnit").value || "ALL";
    const fAction = $("historyFilterAction").value || "ALL";
    const fromIso = ($("historyDateFrom")?.value || "").trim();
    const toIso = ($("historyDateTo")?.value || "").trim();
    const sortBy = state.historySort || "report_date_desc";

    const rows = state.history.map((h) => ({
      ...h,
      _dateInfo: parseReportDateInfo(h.reportDate, h.uploadedAt),
      _uploadTs: new Date(h.uploadedAt || 0).getTime() || 0
    })).filter((h) => {
      if (fDate !== "ALL" && h._dateInfo.iso !== fDate) return false;
      if (fUnit !== "ALL" && h.name !== fUnit) return false;
      if (fAction !== "ALL" && h.action !== fAction) return false;
      if (fromIso && h._dateInfo.iso && h._dateInfo.iso < fromIso) return false;
      if (toIso && h._dateInfo.iso && h._dateInfo.iso > toIso) return false;
      return true;
    });

    rows.sort((a, b) => {
      switch (sortBy) {
        case "report_date_asc": return (a._dateInfo.ts - b._dateInfo.ts) || (a._uploadTs - b._uploadTs);
        case "uploaded_desc": return (b._uploadTs - a._uploadTs) || (b.id - a.id);
        case "uploaded_asc": return (a._uploadTs - b._uploadTs) || (a.id - b.id);
        case "net_do_desc": return (b.summary.NET_DO - a.summary.NET_DO);
        case "report_date_desc":
        default:
          return (b._dateInfo.ts - a._dateInfo.ts) || (b._uploadTs - a._uploadTs);
      }
    });

    $("historyMeta").textContent = `${fmtInt(rows.length)} historical audit event${rows.length === 1 ? "" : "s"}`;

    const actionPill = (act) => {
      if (act === "uploaded") return `<span class="pill-pos">Uploaded</span>`;
      if (act === "replaced") return `<span class="pill-info">Replaced</span>`;
      if (act === "restored") return `<span class="pill-warn">Restored</span>`;
      return `<span class="pill-neg">Deleted</span>`;
    };

    $("tableFileHistory").querySelector("tbody").innerHTML = rows.length
      ? rows.map((h) => `
          <tr>
            <td>
              <span class="date-pill ${h._dateInfo.hasExplicitDate ? "" : "fallback"}">${escapeHtml(h._dateInfo.display)}</span>
              ${h.sheetName ? `<div class="item-code">Sheet: ${escapeHtml(h.sheetName)}</div>` : ""}
            </td>
            <td><strong>v${h.versionNum}</strong></td>
            <td>${actionPill(h.action)}</td>
            <td><strong>${escapeHtml(h.name)}</strong></td>
            <td class="item-cell"><span class="item-title" title="${escapeHtml(h.fileName)}">${escapeHtml(h.fileName)}</span></td>
            <td class="num">${fmtInt(h.summary.skus)}</td>
            <td class="num"><span class="${h.summary.NET_DO >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(h.summary.NET_DO)}</span></td>
            <td class="hint-text">${escapeHtml(h.uploadedByEmail || "—")}</td>
            <td>
              <div class="hint-text">${escapeHtml(fmtDateTime(h.uploadedAt))}</div>
              ${h.notes ? `<div class="item-code">${escapeHtml(h.notes)}</div>` : ""}
            </td>
            <td class="num">
              <div class="inline-controls" style="justify-content:flex-end;">
                ${h.hasSnapshot ? `<a class="btn btn-secondary btn-xs" href="/api/reports/history/${h.id}/download">Download</a>` : ""}
                ${h.hasSnapshot ? `<button type="button" class="btn btn-secondary btn-xs" data-quick-compare="${h.id}">Compare</button>` : ""}
                ${h.hasSnapshot && canUpload() ? `<button type="button" class="btn btn-secondary btn-xs" data-restore-history="${h.id}" data-restore-label="${escapeHtml(h.name + ' v' + h.versionNum)}">Restore</button>` : ""}
              </div>
            </td>
          </tr>`).join("")
      : `<tr><td colspan="10" class="hint-text">No upload history matches the selected date/unit filters.</td></tr>`;
  }

  /* -------------------- View 3: Date-Wise & Historical Comparison -------------------- */
  function getChronologicalSnapshots(unitName = null) {
    return state.history
      .filter((h) => h.hasSnapshot && (!unitName || h.name === unitName))
      .map((h) => ({
        ...h,
        _dateInfo: parseReportDateInfo(h.reportDate, h.uploadedAt),
        _uploadTs: new Date(h.uploadedAt || 0).getTime() || 0
      }))
      .sort((a, b) => (b._dateInfo.ts - a._dateInfo.ts) || (b._uploadTs - a._uploadTs) || (b.versionNum - a.versionNum));
  }

  function syncCompareModeUI() {
    const isDateWise = state.histCompare.cmpMode !== "snapshot";
    $("compareDateWisePickers")?.classList.toggle("hidden", !isDateWise);
    $("compareSnapshotPickers")?.classList.toggle("hidden", isDateWise);
    $("cmpModeToggle")?.querySelectorAll("[data-cmp-mode]").forEach((b) => {
      b.classList.toggle("active", b.dataset.cmpMode === state.histCompare.cmpMode);
    });
  }

  function populateCompareSelectors() {
    const allSnaps = getChronologicalSnapshots();
    const unitSel = $("compareUnitSelect");
    const dateASel = $("compareDateASelect");
    const dateBSel = $("compareDateBSelect");
    const prevSel = $("comparePrevSelect");
    const currSel = $("compareCurrSelect");

    syncCompareModeUI();

    if (!allSnaps.length) {
      if (unitSel) unitSel.innerHTML = `<option value="">No units uploaded</option>`;
      if (dateASel) dateASel.innerHTML = `<option value="">No dates available</option>`;
      if (dateBSel) dateBSel.innerHTML = `<option value="">No dates available</option>`;
      if (prevSel) prevSel.innerHTML = `<option value="">No snapshots available</option>`;
      if (currSel) currSel.innerHTML = `<option value="">No snapshots available</option>`;
      $("dateTimelineSection")?.classList.add("hidden");
      $("compareEmptyHint").classList.remove("hidden");
      $("compareResultsWrap").classList.add("hidden");
      return;
    }

    // 1. Populate Any-Snapshot selectors (sorted newest report date first)
    const snapOptsHtml = allSnaps.map((s) =>
      `<option value="${s.id}">${escapeHtml(s._dateInfo.display)} · ${escapeHtml(s.name)} (v${s.versionNum}) · Net DO: ${fmtMoneySummary(s.summary.NET_DO)}</option>`
    ).join("");
    const oldPrev = prevSel.value;
    const oldCurr = currSel.value;
    prevSel.innerHTML = snapOptsHtml;
    currSel.innerHTML = snapOptsHtml;
    if (oldCurr && allSnaps.some((s) => String(s.id) === oldCurr)) {
      currSel.value = oldCurr;
      prevSel.value = oldPrev && allSnaps.some((s) => String(s.id) === oldPrev) ? oldPrev : String((allSnaps[1] || allSnaps[0]).id);
    } else if (allSnaps.length >= 2) {
      const newest = allSnaps[0];
      const sameUnitPrev = allSnaps.slice(1).find((s) => s.name === newest.name) || allSnaps[1];
      currSel.value = String(newest.id);
      prevSel.value = String(sameUnitPrev.id);
    }

    // 2. Populate Unit selector for Date-Wise comparison (count distinct snapshots per unit)
    const unitStats = new Map();
    for (const s of allSnaps) {
      const cur = unitStats.get(s.name) || { name: s.name, count: 0, isAgg: s.isAggregate };
      cur.count++;
      if (s.isAggregate) cur.isAgg = true;
      unitStats.set(s.name, cur);
    }
    const unitList = Array.from(unitStats.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (Boolean(b.isAgg) !== Boolean(a.isAgg)) return b.isAgg ? 1 : -1;
      return a.name.localeCompare(b.name);
    });

    if (unitSel) {
      const prevUnit = state.histCompare.selectedUnit || unitSel.value;
      unitSel.innerHTML = unitList.map((u) =>
        `<option value="${escapeHtml(u.name)}">${escapeHtml(u.name)} (${u.count} date${u.count === 1 ? "" : "s"})</option>`
      ).join("");
      const chosen = unitList.some((u) => u.name === prevUnit)
        ? prevUnit
        : (unitList.find((u) => u.isAgg && u.count >= 2)?.name || unitList.find((u) => u.count >= 2)?.name || unitList.find((u) => u.isAgg)?.name || unitList[0].name);
      unitSel.value = chosen;
      state.histCompare.selectedUnit = chosen;
    }

    populateDateWiseUnitDates();
  }

  function populateDateWiseUnitDates() {
    const unitName = state.histCompare.selectedUnit || $("compareUnitSelect")?.value || "";
    const unitSnaps = getChronologicalSnapshots(unitName);
    const dateASel = $("compareDateASelect");
    const dateBSel = $("compareDateBSelect");

    if (dateASel && dateBSel) {
      if (!unitSnaps.length) {
        dateASel.innerHTML = `<option value="">No dates available</option>`;
        dateBSel.innerHTML = `<option value="">No dates available</option>`;
      } else {
        const opts = unitSnaps.map((s) =>
          `<option value="${s.id}">${escapeHtml(s._dateInfo.display)} · v${s.versionNum} · Net DO: ${fmtMoneySummary(s.summary.NET_DO)} (${escapeHtml(s.fileName)})</option>`
        ).join("");
        const oldA = dateASel.value;
        const oldB = dateBSel.value;
        dateASel.innerHTML = opts;
        dateBSel.innerHTML = opts;
        if (unitSnaps.length >= 2) {
          dateBSel.value = unitSnaps.some((s) => String(s.id) === oldB) ? oldB : String(unitSnaps[0].id);
          dateASel.value = unitSnaps.some((s) => String(s.id) === oldA) && oldA !== dateBSel.value
            ? oldA
            : String((unitSnaps.find((s) => String(s.id) !== dateBSel.value) || unitSnaps[1]).id);
        } else {
          dateASel.value = String(unitSnaps[0].id);
          dateBSel.value = String(unitSnaps[0].id);
        }
      }
    }

    renderDateWiseTimeline(unitName, unitSnaps);

    const hasComparablePair = state.histCompare.cmpMode === "datewise"
      ? unitSnaps.length >= 2
      : getChronologicalSnapshots().length >= 2;
    if (!state.histCompare.currSnap) {
      $("compareEmptyHint").classList.toggle("hidden", hasComparablePair);
    }
  }

  function renderDateWiseTimeline(unitNameArg = null, unitSnapsArg = null) {
    const unitName = unitNameArg || state.histCompare.selectedUnit || $("compareUnitSelect")?.value || "";
    const snapsDesc = unitSnapsArg || getChronologicalSnapshots(unitName);
    const sec = $("dateTimelineSection");
    if (!sec) return;
    if (!snapsDesc.length) {
      sec.classList.add("hidden");
      return;
    }
    sec.classList.remove("hidden");

    // Chronological ascending order for day-over-day delta calculations & trend chart
    const asc = snapsDesc.slice().reverse();
    const enrichedAsc = asc.map((s, idx) => {
      const prev = idx > 0 ? asc[idx - 1] : null;
      const deltaNet = prev ? s.summary.NET_DO - prev.summary.NET_DO : null;
      const deltaPct = prev ? fmtDeltaPct(s.summary.NET_DO, prev.summary.NET_DO) : "Baseline";
      return { ...s, prevId: prev ? prev.id : null, deltaNet, deltaPct };
    });
    state.histCompare.timelineRows = enrichedAsc;

    if ($("dateTrendUnitBadge")) $("dateTrendUnitBadge").textContent = `${unitName} · ${enrichedAsc.length} date${enrichedAsc.length === 1 ? "" : "s"}`;
    if ($("dateTrendSubtitle")) $("dateTrendSubtitle").textContent = `Chronological Gross DO, DC & Net DO (${getScaleBadgeLabel()})`;
    if ($("dateTimelineMeta")) $("dateTimelineMeta").textContent = `${enrichedAsc.length} report snapshot${enrichedAsc.length === 1 ? "" : "s"} for ${unitName} · Day-over-day Net DO movement`;

    // Chart: Date-Wise Trend (Line if 2+ dates, Bar if 1 date so it displays clearly)
    destroyChart("dateTrend");
    const isSingle = enrichedAsc.length === 1;
    state.charts.dateTrend = new Chart($("chartDateTrend"), {
      type: isSingle ? "bar" : "line",
      data: {
        labels: enrichedAsc.map((s) => `${s._dateInfo.short} (v${s.versionNum})`),
        datasets: [
          {
            label: "Gross DO",
            data: enrichedAsc.map((s) => scaleVal(s.summary.TOTAL_DO)),
            borderColor: "#2563eb", backgroundColor: isSingle ? "#2563eb" : "rgba(37,99,235,0.10)",
            fill: false, tension: 0.25, borderWidth: 2.2, pointRadius: 4, borderRadius: 5
          },
          {
            label: "DO Cancel (DC)",
            data: enrichedAsc.map((s) => scaleVal(s.summary.TOTAL_DC)),
            borderColor: "#6366f1", backgroundColor: isSingle ? "#6366f1" : "rgba(99,102,241,0.10)",
            fill: false, tension: 0.25, borderWidth: 2, pointRadius: 3.5, borderRadius: 5
          },
          {
            label: "Net DO",
            data: enrichedAsc.map((s) => scaleVal(s.summary.NET_DO)),
            borderColor: "#059669", backgroundColor: isSingle ? "#059669" : "rgba(5,150,105,0.14)",
            fill: !isSingle, tension: 0.25, borderWidth: 2.6, pointRadius: 4.5, borderRadius: 5
          }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 11 } },
          tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtChartTooltip(ctx.parsed.y)}` } }
        },
        scales: {
          y: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } },
          x: { grid: { display: false } }
        }
      }
    });

    // Scorecard Table (respecting Newest/Oldest sort)
    const displayRows = state.histCompare.timelineSort === "asc" ? enrichedAsc : enrichedAsc.slice().reverse();
    $("tableDateTimeline").querySelector("tbody").innerHTML = displayRows.map((s) => {
      const deltaCell = s.deltaNet === null
        ? `<span class="pill-muted">Baseline</span>`
        : `<span class="${s.deltaNet >= 0 ? "pill-pos" : "pill-neg"}">${fmtMoneySummary(s.deltaNet, true)} (${escapeHtml(s.deltaPct)})</span>`;
      const actionCell = s.prevId
        ? `<button type="button" class="btn btn-secondary btn-xs" data-timeline-compare-prev="${s.prevId}" data-timeline-compare-curr="${s.id}">Compare</button>`
        : `<span class="hint-text">—</span>`;
      return `
        <tr>
          <td><span class="date-pill ${s._dateInfo.hasExplicitDate ? "" : "fallback"}">${escapeHtml(s._dateInfo.display)}</span></td>
          <td><strong>v${s.versionNum}</strong></td>
          <td class="num">${fmtInt(s.summary.skus)}</td>
          <td class="num">${fmtMoneySummary(s.summary.TOTAL_DO)}</td>
          <td class="num">${fmtMoneySummary(s.summary.TOTAL_DC)}</td>
          <td class="num"><strong>${fmtMoneySummary(s.summary.NET_DO)}</strong></td>
          <td class="num">${deltaCell}</td>
          <td class="num">${actionCell}</td>
        </tr>`;
    }).join("");
  }

  function exportDateTimelineExcel() {
    const rows = state.histCompare.timelineRows || [];
    if (!rows.length || typeof XLSX === "undefined") { toast("No date-wise timeline data to export.", true); return; }
    const f = getScaleFactor();
    const tag = f === 1000 ? "Real" : "Div1000";
    const data = rows.map((s) => ({
      REPORT_DATE: s._dateInfo.display,
      UNIT: s.name,
      VERSION: `v${s.versionNum}`,
      FILE_NAME: s.fileName,
      SKUS: s.summary.skus,
      GROSS_DO: s.summary.TOTAL_DO * f,
      SALES_RETURN: s.summary.TOTAL_SR * f,
      DO_CANCEL_DC: s.summary.TOTAL_DC * f,
      NET_DO: s.summary.NET_DO * f,
      NET_QTY: s.summary.NET_QTY * f,
      DELTA_NET_DO_VS_PREV: s.deltaNet === null ? "" : s.deltaNet * f,
      DELTA_PCT: s.deltaPct,
      SCALE: getScaleBadgeLabel()
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "DateWise_DO_Summary");
    XLSX.writeFile(wb, `DO_DateWise_${state.histCompare.selectedUnit || "Unit"}_${tag}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    trackEvent("export", "history-compare", { format: "xlsx", type: "datewise_timeline", rows: data.length });
    toast(`Exported ${fmtInt(data.length)} date-wise rows to Excel.`);
  }

  async function runHistoricalComparison(explicitPrevId = null, explicitCurrId = null) {
    const isDateWise = state.histCompare.cmpMode !== "snapshot";
    const prevId = explicitPrevId || (isDateWise ? $("compareDateASelect")?.value : $("comparePrevSelect")?.value);
    const currId = explicitCurrId || (isDateWise ? $("compareDateBSelect")?.value : $("compareCurrSelect")?.value);
    if (!prevId || !currId) { toast("Select two reports to compare.", true); return; }
    if (String(prevId) === String(currId)) {
      toast("Select two different report dates/versions to compare.", true);
      return;
    }

    const btn = isDateWise ? $("btnRunCompareDateWise") : $("btnRunCompare");
    const origLabel = btn ? btn.textContent : "Compare";
    if (btn) { btn.disabled = true; btn.textContent = "Comparing..."; }
    try {
      const [prevData, currData] = await Promise.all([
        apiFetch(`/api/reports/history/${prevId}/rows`),
        apiFetch(`/api/reports/history/${currId}/rows`)
      ]);
      state.histCompare.prevSnap = prevData.snapshot;
      state.histCompare.currSnap = currData.snapshot;
      state.histCompare.prevRows = prevData.rows || [];
      state.histCompare.currRows = currData.rows || [];

      $("compareEmptyHint").classList.add("hidden");
      $("compareResultsWrap").classList.remove("hidden");
      $("btnExportVariance").disabled = false;

      trackEvent("compare", "history-compare", {
        mode: state.histCompare.cmpMode,
        prev: `${prevData.snapshot.name} ${prevData.snapshot.reportDate || "v" + prevData.snapshot.versionNum}`,
        curr: `${currData.snapshot.name} ${currData.snapshot.reportDate || "v" + currData.snapshot.versionNum}`
      });
      renderHistoricalComparison();
    } catch (err) {
      toast(err.message, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = origLabel; }
    }
  }

  function renderHistoricalComparison() {
    const { prevSnap, currSnap, prevRows, currRows } = state.histCompare;
    if (!prevSnap || !currSnap) return;

    const pSum = computeSummary(prevRows);
    const cSum = computeSummary(currRows);

    const setDeltaKpi = (valId, subId, curr, prev, invertGood = false, isQty = false) => {
      const diff = curr - prev;
      const el = $(valId);
      el.textContent = isQty ? fmtQty(diff, true) : fmtMoneySummary(diff, true);
      el.title = `Current ${isQty ? fmtQty(curr) : fmtMoneyItem(curr)} vs Previous ${isQty ? fmtQty(prev) : fmtMoneyItem(prev)}`;
      const isGood = invertGood ? diff <= 0 : diff >= 0;
      el.className = `kpi-value ${diff === 0 ? "" : isGood ? "text-emerald" : "text-rose"}`;
      $(subId).textContent = `${fmtDeltaPct(curr, prev)} (${isQty ? fmtQty(prev) : fmtMoneySummary(prev)} → ${isQty ? fmtQty(curr) : fmtMoneySummary(curr)})`;
    };

    setDeltaKpi("cmpGrossDelta", "cmpGrossSub", cSum.TOTAL_DO, pSum.TOTAL_DO);
    setDeltaKpi("cmpSrDelta", "cmpSrSub", cSum.TOTAL_SR, pSum.TOTAL_SR, true);
    setDeltaKpi("cmpDcDelta", "cmpDcSub", cSum.TOTAL_DC, pSum.TOTAL_DC, true);
    setDeltaKpi("cmpNetDelta", "cmpNetSub", cSum.NET_DO, pSum.NET_DO);
    setDeltaKpi("cmpQtyDelta", "cmpQtySub", cSum.NET_QTY, pSum.NET_QTY, false, true);

    const prevSkus = new Set(prevRows.map((r) => r.ITEM_ID));
    const currSkus = new Set(currRows.map((r) => r.ITEM_ID));
    let added = 0, dropped = 0, common = 0;
    for (const id of currSkus) { if (prevSkus.has(id)) common++; else added++; }
    for (const id of prevSkus) { if (!currSkus.has(id)) dropped++; }
    $("cmpSkuMove").textContent = `+${fmtInt(added)} / -${fmtInt(dropped)}`;
    $("cmpSkuSub").textContent = `${fmtInt(common)} common · ${fmtInt(currSkus.size)} curr SKUs`;

    const prevLabel = `${prevSnap.name} v${prevSnap.versionNum}${prevSnap.reportDate ? ` (${prevSnap.reportDate})` : ""}`;
    const currLabel = `${currSnap.name} v${currSnap.versionNum}${currSnap.reportDate ? ` (${currSnap.reportDate})` : ""}`;
    $("cmpChartLabels").textContent = `A: ${prevLabel}  vs  B: ${currLabel} · ${getScaleBadgeLabel()}`;

    // Chart 1: Previous vs Current Totals
    destroyChart("cmpTotals");
    state.charts.cmpTotals = new Chart($("chartCompareTotals"), {
      type: "bar",
      data: {
        labels: ["Gross DO", "Sales Return", "DO Cancel (DC)", "Net DO"],
        datasets: [
          { label: `Previous (A): ${prevLabel}`, data: [scaleVal(pSum.TOTAL_DO), scaleVal(pSum.TOTAL_SR), scaleVal(pSum.TOTAL_DC), scaleVal(pSum.NET_DO)], backgroundColor: "#94a3b8", borderRadius: 5 },
          { label: `Current (B): ${currLabel}`, data: [scaleVal(cSum.TOTAL_DO), scaleVal(cSum.TOTAL_SR), scaleVal(cSum.TOTAL_DC), scaleVal(cSum.NET_DO)], backgroundColor: "#2563eb", borderRadius: 5 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 11 } }, tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${fmtChartTooltip(ctx.parsed.y)}` } } },
        scales: { y: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } }, x: { grid: { display: false } } }
      }
    });

    // Chart 2: Top 12 Brand Variances
    const bVar = computeVarianceList(prevRows, currRows, "NCGP_NAME")
      .sort((a, b) => Math.abs(b.netDelta) - Math.abs(a.netDelta))
      .slice(0, 12)
      .sort((a, b) => b.netDelta - a.netDelta);

    destroyChart("cmpBrands");
    state.charts.cmpBrands = new Chart($("chartCompareBrands"), {
      type: "bar",
      data: {
        labels: bVar.map((x) => x.label),
        datasets: [{
          label: "Δ Net DO",
          data: bVar.map((x) => scaleVal(x.netDelta)),
          backgroundColor: bVar.map((x) => (x.netDelta >= 0 ? "#10b981" : "#ef4444")),
          borderRadius: 5
        }]
      },
      options: {
        indexAxis: "y", responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `Δ Net DO: ${fmtChartTooltip(ctx.parsed.x, true)}` } } },
        scales: { x: { ticks: { callback: (v) => fmtChartAxis(v) }, grid: { color: "#f1f5f9" } }, y: { grid: { display: false } } }
      }
    });

    renderVarianceTable();
  }

  function computeVarianceList(prevRows, currRows, field) {
    const map = new Map();
    const ensure = (r) => {
      const k = r[field];
      let e = map.get(k);
      if (!e) {
        e = {
          key: k,
          label: field === "ITEM_ID" ? r.ITEM_NAME : k,
          subLabel: field === "ITEM_ID" ? `${r.ITEM_ID} · ${r.NCGP_NAME}` : "",
          inPrev: false, inCurr: false,
          pGross: 0, cGross: 0, pNet: 0, cNet: 0, pQty: 0, cQty: 0
        };
        map.set(k, e);
      }
      return e;
    };
    for (const r of prevRows) { const e = ensure(r); e.inPrev = true; e.pGross += r.TOTAL_DO; e.pNet += r.NET_DO; e.pQty += r.NET_QTY; }
    for (const r of currRows) { const e = ensure(r); e.inCurr = true; e.cGross += r.TOTAL_DO; e.cNet += r.NET_DO; e.cQty += r.NET_QTY; }

    return Array.from(map.values()).map((e) => {
      const netDelta = e.cNet - e.pNet;
      const qtyDelta = e.cQty - e.pQty;
      let status = "SAME";
      if (!e.inPrev && e.inCurr) status = "NEW";
      else if (e.inPrev && !e.inCurr) status = "DROPPED";
      else if (netDelta > 0.005) status = "UP";
      else if (netDelta < -0.005) status = "DOWN";
      return { ...e, netDelta, qtyDelta, status };
    });
  }

  function renderVarianceTable() {
    const { prevRows, currRows, mode, statusFilter, search } = state.histCompare;
    let list = computeVarianceList(prevRows, currRows, mode);
    if (statusFilter !== "ALL") list = list.filter((x) => x.status === statusFilter);
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((x) => x.label.toLowerCase().includes(q) || x.subLabel.toLowerCase().includes(q) || x.key.toLowerCase().includes(q));
    }
    list.sort((a, b) => Math.abs(b.netDelta) - Math.abs(a.netDelta));
    state.histCompare.lastVarianceRows = list;

    const shown = list.slice(0, 150);
    $("cmpTableMeta").textContent = `Showing top ${fmtInt(shown.length)} of ${fmtInt(list.length)} matched entries (sorted by largest variance)`;

    const statusBadge = (s) => {
      if (s === "UP") return `<span class="pill-pos">Improved</span>`;
      if (s === "DOWN") return `<span class="pill-neg">Declined</span>`;
      if (s === "NEW") return `<span class="pill-info">New SKU</span>`;
      if (s === "DROPPED") return `<span class="pill-warn">Dropped</span>`;
      return `<span class="pill-muted">Unchanged</span>`;
    };

    const fmtVarVal = (v, signed = false) => (mode === "ITEM_ID" ? fmtMoneyItem(v, signed) : fmtMoneySummary(v, signed));
    $("tableVariance").querySelector("tbody").innerHTML = shown.length
      ? shown.map((x) => `
          <tr>
            <td class="item-cell"><span class="item-title" title="${escapeHtml(x.label)}">${escapeHtml(x.label)}</span>${x.subLabel ? `<span class="item-code">${escapeHtml(x.subLabel)}</span>` : ""}</td>
            <td>${statusBadge(x.status)}</td>
            <td class="num">${fmtVarVal(x.pGross)}</td>
            <td class="num">${fmtVarVal(x.cGross)}</td>
            <td class="num">${fmtVarVal(x.pNet)}</td>
            <td class="num">${fmtVarVal(x.cNet)}</td>
            <td class="num"><span class="${x.netDelta >= 0 ? "pill-pos" : "pill-neg"}">${fmtVarVal(x.netDelta, true)}</span></td>
            <td class="num">${fmtDeltaPct(x.cNet, x.pNet)}</td>
            <td class="num ${x.qtyDelta < 0 ? "text-rose" : x.qtyDelta > 0 ? "text-emerald" : ""}">${fmtQty(x.qtyDelta, true)}</td>
          </tr>`).join("")
      : `<tr><td colspan="9" class="hint-text">No matching variance rows.</td></tr>`;
  }

  function exportVarianceExcel() {
    const rows = state.histCompare.lastVarianceRows;
    if (!rows.length || typeof XLSX === "undefined") { toast("No variance data to export.", true); return; }
    const f = getScaleFactor();
    const tag = f === 1000 ? "Real" : "Div1000";
    const data = rows.map((x) => ({
      KEY: x.key, NAME: x.label, STATUS: x.status, SCALE: getScaleBadgeLabel(),
      PREV_GROSS_DO: x.pGross * f, CURR_GROSS_DO: x.cGross * f, DELTA_GROSS_DO: (x.cGross - x.pGross) * f,
      PREV_NET_DO: x.pNet * f, CURR_NET_DO: x.cNet * f, DELTA_NET_DO: x.netDelta * f,
      PREV_NET_QTY: x.pQty * f, CURR_NET_QTY: x.cQty * f, DELTA_NET_QTY: x.qtyDelta * f
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Variance_Report");
    XLSX.writeFile(wb, `DO_Variance_${tag}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    trackEvent("export", "history-compare", { format: "xlsx", rows: data.length, scale: tag });
    toast(`Exported ${fmtInt(data.length)} variance rows (${getScaleBadgeLabel()}) to Excel.`);
  }

  /* -------------------- View 7: Visitor Insights -------------------- */
  async function loadVisitorInsights() {
    if (!isAdmin()) return;
    const days = $("insightsDays").value || "30";
    try {
      const data = await apiFetch(`/api/admin/insights?days=${encodeURIComponent(days)}`);
      state.insights = data;
      renderVisitorInsights();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderVisitorInsights() {
    const d = state.insights;
    if (!d) return;
    const s = d.summary;
    $("insPageViews").textContent = fmtInt(s.pageViews);
    $("insUnique").textContent = fmtInt(s.uniqueVisitors);
    $("insActiveUsers").textContent = fmtInt(s.activeUsers);
    $("insUploads").textContent = fmtInt(s.uploads);
    $("insDownloads").textContent = fmtInt(s.downloads);
    $("insExports").textContent = fmtInt((s.exports || 0) + (s.compares || 0));

    // Daily trend chart
    destroyChart("insDaily");
    state.charts.insDaily = new Chart($("chartInsightsDaily"), {
      type: "line",
      data: {
        labels: d.daily.map((x) => x.date.slice(5)),
        datasets: [
          { label: "Visits & Logins", data: d.daily.map((x) => x.visits), borderColor: "#2563eb", backgroundColor: "rgba(37,99,235,0.12)", fill: true, tension: 0.3 },
          { label: "Uploads / Downloads / Exports", data: d.daily.map((x) => x.actions), borderColor: "#059669", backgroundColor: "rgba(5,150,105,0.08)", fill: false, tension: 0.3 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 11 } } },
        scales: { y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: "#f1f5f9" } }, x: { grid: { display: false } } }
      }
    });

    // Top sections chart
    destroyChart("insViews");
    state.charts.insViews = new Chart($("chartInsightsViews"), {
      type: "bar",
      data: {
        labels: d.topViews.map((x) => (VIEW_META[x.name]?.title || x.name)),
        datasets: [{ label: "Hits", data: d.topViews.map((x) => x.count), backgroundColor: "#4f46e5", borderRadius: 5 }]
      },
      options: {
        indexAxis: "y", responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { x: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: "#f1f5f9" } }, y: { grid: { display: false } } }
      }
    });

    // Top active users table
    $("tableInsightsUsers").querySelector("tbody").innerHTML = d.topUsers.length
      ? d.topUsers.map((u) => `
          <tr>
            <td><strong>${escapeHtml(u.email)}</strong></td>
            <td><span class="role-badge role-${u.role}">${ROLE_LABELS[u.role] || u.role}</span></td>
            <td class="num">${fmtInt(u.events)}</td>
            <td class="num">${fmtInt(u.uploads)}</td>
            <td class="num">${fmtInt(u.downloads)}</td>
            <td class="hint-text">${escapeHtml(fmtDateTime(u.lastSeen))}</td>
          </tr>`).join("")
      : `<tr><td colspan="6" class="hint-text">No user activity yet in this period.</td></tr>`;

    // Browsers & Devices mini bars
    const renderMiniBars = (elId, list) => {
      const total = list.reduce((a, b) => a + b.count, 0) || 1;
      $(elId).innerHTML = list.length
        ? list.map((item) => `
            <div class="mini-bar-item">
              <div class="mini-bar-head"><span>${escapeHtml(item.name)}</span><span>${fmtInt(item.count)} (${((item.count / total) * 100).toFixed(0)}%)</span></div>
              <div class="mini-bar-track"><div class="mini-bar-fill" style="width:${(item.count / total) * 100}%"></div></div>
            </div>`).join("")
        : `<span class="hint-text">No data yet</span>`;
    };
    renderMiniBars("insightsBrowsers", d.browsers);
    renderMiniBars("insightsDevices", d.devices);

    renderInsightsLogs();
  }

  function renderInsightsLogs() {
    const d = state.insights;
    if (!d) return;
    const f = $("insightsLogFilter").value || "ALL";
    const logs = f === "ALL" ? d.recentLogs : d.recentLogs.filter((l) => l.eventType === f);
    $("tableInsightsLog").querySelector("tbody").innerHTML = logs.length
      ? logs.map((l) => `
          <tr>
            <td class="hint-text">${escapeHtml(fmtDateTime(l.createdAt))}</td>
            <td><strong>${escapeHtml(l.email)}</strong></td>
            <td><span class="pill-info">${escapeHtml(l.eventType)}</span></td>
            <td class="hint-text">${escapeHtml(VIEW_META[l.viewName]?.title || l.viewName || "—")}</td>
            <td><span class="item-code">${escapeHtml(l.ip)}</span></td>
            <td class="hint-text">${escapeHtml([l.browser, l.os, l.device].filter(Boolean).join(" · "))}</td>
          </tr>`).join("")
      : `<tr><td colspan="6" class="hint-text">No matching activity logs.</td></tr>`;
  }

  /* -------------------- View 8: User Management -------------------- */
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
    const all = state.users;
    $("adminTotalUsers").textContent = fmtInt(all.length);
    $("adminActiveUsers").textContent = fmtInt(all.filter((u) => u.isActive).length);
    $("adminPowerUsers").textContent = fmtInt(all.filter((u) => ["super_admin", "admin"].includes(u.role)).length);

    const q = ($("adminUserSearch")?.value || "").trim().toLowerCase();
    const rf = $("adminUserRoleFilter")?.value || "ALL";
    const users = all.filter((u) => {
      if (rf !== "ALL" && u.role !== rf) return false;
      if (q && !u.fullName.toLowerCase().includes(q) && !u.email.toLowerCase().includes(q)) return false;
      return true;
    });

    const isSuper = state.user && state.user.role === "super_admin";
    $("tableUsers").querySelector("tbody").innerHTML = users.length
      ? users.map((u) => {
          const isSelf = state.user && u.id === state.user.id;
          const isPrimarySuper = u.email.toLowerCase() === "rfl1125@rflgroupbd.com";
          const locked = isPrimarySuper || (u.role === "super_admin" && !isSuper);
          return `
            <tr>
              <td><div class="item-title">${escapeHtml(u.fullName)} ${isSelf ? '<span class="unit-tag">You</span>' : ""}</div><div class="item-code">${escapeHtml(u.email)}</div></td>
              <td>
                ${locked ? `<span class="role-badge role-${u.role}">${ROLE_LABELS[u.role]}</span>` : `
                  <select class="mini-select" data-user-role="${u.id}">
                    ${isSuper ? `<option value="super_admin" ${u.role === "super_admin" ? "selected" : ""}>Super Admin</option>` : ""}
                    <option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option>
                    <option value="analyst" ${u.role === "analyst" ? "selected" : ""}>Analyst</option>
                    <option value="viewer" ${u.role === "viewer" ? "selected" : ""}>Viewer</option>
                  </select>`}
              </td>
              <td><span class="${u.isActive ? "pill-pos" : "pill-neg"}">${u.isActive ? "Active" : "Disabled"}</span></td>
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
        }).join("")
      : `<tr><td colspan="6" class="hint-text">No users match search.</td></tr>`;
  }

  /* -------------------- Export Filtered -------------------- */
  function exportFiltered(format = "xlsx") {
    const rows = getActiveFilteredRows();
    if (!rows.length) { toast("Nothing to export for current filters.", true); return; }
    const f = getScaleFactor();
    const tag = f === 1000 ? "Real" : "Div1000";
    const exportData = rows.map((r) => ({
      UNIT: r.unit, ITEM_ID: r.ITEM_ID, ITEM_NAME: r.ITEM_NAME,
      ITEM_CLASS_NAME: r.ITEM_CLASS_NAME, ITEM_CLASS_ID: r.ITEM_CLASS_ID,
      NCGP_NAME: r.NCGP_NAME, ITEM_COMPANY: r.ITEM_COMPANY,
      TOTAL_DO: r.TOTAL_DO * f, TOTAL_DO_QTY: r.TOTAL_DO_QTY * f,
      TOTAL_SR: r.TOTAL_SR * f, TOTAL_SR_QTY: r.TOTAL_SR_QTY * f,
      TOTAL_DC: r.TOTAL_DC * f, TOTAL_DC_QTY: r.TOTAL_DC_QTY * f,
      DO: r.DO * f, NET_QTY: r.NET_QTY * f, NET_DISC: r.NET_DISC * f, NET_DO: r.NET_DO * f
    }));
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === "xlsx" && typeof XLSX !== "undefined") {
      const ws = XLSX.utils.json_to_sheet(exportData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Filtered_DO");
      XLSX.writeFile(wb, `DO_Analysis_${tag}_${stamp}.xlsx`);
    } else {
      const headers = Object.keys(exportData[0]);
      const csv = [headers.join(","), ...exportData.map((row) => headers.map((h) => { const v = String(row[h] ?? ""); return /[,"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n");
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = `DO_Analysis_${tag}_${stamp}.csv`; a.click();
      URL.revokeObjectURL(url);
    }
    trackEvent("export", state.activeView, { format, rows: rows.length, scale: tag });
    toast(`Exported ${fmtInt(rows.length)} rows (${getScaleBadgeLabel()}) to ${format.toUpperCase()}.`);
  }

  /* -------------------- Modals & Event Wiring -------------------- */
  const openModal = (id) => $(id).classList.remove("hidden");
  const closeModal = (id) => $(id).classList.add("hidden");

  function bindEvents() {
    $("authTabLogin").addEventListener("click", () => setAuthMode("login"));
    $("authTabRegister").addEventListener("click", () => setAuthMode("register"));

    $("loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("authError").classList.add("hidden");
      const btn = $("btnLoginSubmit"); btn.disabled = true; btn.textContent = "Signing in...";
      try {
        const data = await apiFetch("/api/auth/login", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: $("loginEmail").value.trim(), password: $("loginPassword").value })
        });
        $("loginPassword").value = "";
        enterApp(data.user);
      } catch (err) { showAuthError(err.message); }
      finally { btn.disabled = false; btn.textContent = "Sign In"; }
    });

    $("registerForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("authError").classList.add("hidden");
      const pw = $("regPassword").value;
      if (pw !== $("regPasswordConfirm").value) { showAuthError("Passwords do not match."); return; }
      const btn = $("btnRegSubmit"); btn.disabled = true; btn.textContent = "Creating account...";
      try {
        const data = await apiFetch("/api/auth/register", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fullName: $("regName").value.trim(), email: $("regEmail").value.trim(), password: pw })
        });
        $("regPassword").value = ""; $("regPasswordConfirm").value = "";
        enterApp(data.user);
        toast("Account created and signed in!");
      } catch (err) { showAuthError(err.message); }
      finally { btn.disabled = false; btn.textContent = "Create Account"; }
    });

    // Sidebar navigation & mobile drawer
    document.querySelectorAll(".nav-item").forEach((btn) => btn.addEventListener("click", () => switchView(btn.dataset.view)));
    $("btnMobileMenu").addEventListener("click", () => { $("sidebar").classList.add("mobile-open"); $("sidebarBackdrop").classList.remove("hidden"); });
    const closeMobileSidebar = () => { $("sidebar").classList.remove("mobile-open"); $("sidebarBackdrop").classList.add("hidden"); };
    $("sidebarBackdrop").addEventListener("click", closeMobileSidebar);
    if ($("btnCloseMobileSidebar")) $("btnCloseMobileSidebar").addEventListener("click", closeMobileSidebar);

    // Top-right User Profile Dropdown
    const closeProfileDd = () => {
      if ($("profileDropdown")) $("profileDropdown").classList.add("hidden");
      if ($("btnProfileMenu")) $("btnProfileMenu").setAttribute("aria-expanded", "false");
    };
    if ($("btnProfileMenu")) {
      $("btnProfileMenu").addEventListener("click", (e) => {
        e.stopPropagation();
        const dd = $("profileDropdown");
        const willOpen = dd.classList.contains("hidden");
        dd.classList.toggle("hidden", !willOpen);
        $("btnProfileMenu").setAttribute("aria-expanded", String(willOpen));
      });
      document.addEventListener("click", (e) => {
        if (!e.target.closest(".profile-menu-wrap")) closeProfileDd();
      });
    }

    const doLogout = async () => {
      closeProfileDd();
      closeMobileSidebar();
      await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
      state.units = []; state.selectedUnitIds.clear();
      showAuthScreen("login");
      toast("Signed out.");
    };
    $("btnLogout").addEventListener("click", doLogout);
    if ($("btnLogoutMobile")) $("btnLogoutMobile").addEventListener("click", doLogout);

    $("btnOpenPasswordModal").addEventListener("click", () => { closeProfileDd(); $("formChangePassword").reset(); openModal("modalPassword"); });
    $("formChangePassword").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch("/api/auth/change-password", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ currentPassword: $("curPw").value, newPassword: $("newPw").value })
        });
        closeModal("modalPassword");
        toast("Password updated successfully.");
      } catch (err) { toast(err.message, true); }
    });
    document.querySelectorAll("[data-close-modal]").forEach((btn) => btn.addEventListener("click", () => closeModal(btn.dataset.closeModal)));

    // File uploads
    $("fileInput").addEventListener("change", (e) => { ingestAndUploadFiles(e.target.files); e.target.value = ""; });
    $("dropZone").addEventListener("dragover", (e) => { e.preventDefault(); $("dropZone").classList.add("dragover"); });
    $("dropZone").addEventListener("dragleave", () => $("dropZone").classList.remove("dragover"));
    $("dropZone").addEventListener("drop", (e) => { e.preventDefault(); $("dropZone").classList.remove("dragover"); ingestAndUploadFiles(e.dataTransfer.files); });

    let dragDepth = 0;
    window.addEventListener("dragenter", (e) => { if (!state.user || !canUpload()) return; e.preventDefault(); dragDepth++; $("dragOverlay").classList.remove("hidden"); });
    window.addEventListener("dragover", (e) => { if (!state.user || !canUpload()) return; e.preventDefault(); });
    window.addEventListener("dragleave", () => { if (!state.user || !canUpload()) return; dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) $("dragOverlay").classList.add("hidden"); });
    window.addEventListener("drop", (e) => { if (!state.user || !canUpload()) return; e.preventDefault(); dragDepth = 0; $("dragOverlay").classList.add("hidden"); if (e.dataTransfer?.files?.length) ingestAndUploadFiles(e.dataTransfer.files); });

    // Topbar
    const syncScaleButtons = () => {
      $("scaleModeToggle").querySelectorAll("[data-scale]").forEach((b) => {
        b.classList.toggle("active", b.dataset.scale === state.displayMode);
      });
    };
    syncScaleButtons();
    $("scaleModeToggle").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-scale]");
      if (!btn) return;
      state.displayMode = btn.dataset.scale;
      try { localStorage.setItem("do_hub_display_mode", state.displayMode); } catch (_) {}
      syncScaleButtons();
      renderAll();
      renderFileHistory();
      renderDateWiseTimeline();
      if (state.histCompare.currSnap) renderHistoricalComparison();
    });
    $("btnExportXlsx").addEventListener("click", () => exportFiltered("xlsx"));
    $("btnExportCsv").addEventListener("click", () => exportFiltered("csv"));
    $("btnRefreshData").addEventListener("click", () => { closeProfileDd(); loadRetainedReports(true); loadReportHistory(); });

    // Topbar Active Report Date Selector & Head Pills + Head-Wise Breakdown Clicks
    if ($("topDateSelect")) {
      $("topDateSelect").addEventListener("change", (e) => {
        state.activeReportDate = e.target.value;
        state.selectedUnitIds.clear();
        const dateUnits = getUnitsForActiveDate();
        const agg = dateUnits.find((u) => u.isAggregate);
        if (agg) state.selectedUnitIds.add(agg.id);
        else dateUnits.forEach((u) => state.selectedUnitIds.add(u.id));
        state.explorerPage = 1;
        populateFilterOptions();
        renderAll();
      });
    }
    if ($("tableHeadWiseKpis")) {
      $("tableHeadWiseKpis").addEventListener("click", (e) => {
        const row = e.target.closest("tr[data-select-head]");
        if (!row) return;
        const id = Number(row.dataset.selectHead);
        state.selectedUnitIds.clear();
        state.selectedUnitIds.add(id);
        state.explorerPage = 1;
        populateFilterOptions();
        renderAll();
      });
    }
    $("topUnitPills").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-unit-id]");
      if (!chip) return;
      const id = Number(chip.dataset.unitId);
      const dateUnits = getUnitsForActiveDate();
      if (state.selectedUnitIds.has(id)) {
        if (state.selectedUnitIds.size > 1) state.selectedUnitIds.delete(id);
        else { toast("At least one head must stay selected."); return; }
      } else {
        const clicked = dateUnits.find((u) => u.id === id);
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey && clicked) {
          const onlyAgg = state.selectedUnitIds.size === 1 && dateUnits.some((u) => u.isAggregate && state.selectedUnitIds.has(u.id));
          if (clicked.isAggregate || onlyAgg) { state.selectedUnitIds.clear(); state.selectedUnitIds.add(id); }
          else state.selectedUnitIds.add(id);
        } else state.selectedUnitIds.add(id);
      }
      state.explorerPage = 1;
      populateFilterOptions();
      renderAll();
    });

    // Analytics filters (cascading Group -> Item Class)
    const onFilterChange = (cascadeClass = false) => {
      state.filters.ncgp = $("filterNcgp").value;
      state.filters.company = $("filterCompany").value;
      if (cascadeClass) {
        populateCascadingClassOptions();
      } else {
        state.filters.itemClass = $("filterClass").value;
      }
      state.filters.status = $("filterStatus").value;
      state.filters.search = $("filterSearch").value.trim();
      state.explorerPage = 1;
      renderAll();
    };
    $("filterNcgp").addEventListener("change", () => onFilterChange(true));
    $("filterCompany").addEventListener("change", () => onFilterChange(true));
    $("filterClass").addEventListener("change", () => onFilterChange(false));
    $("filterStatus").addEventListener("change", () => onFilterChange(false));
    let searchTimer = null;
    $("filterSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => onFilterChange(false), 160); });
    $("btnResetFilters").addEventListener("click", () => {
      state.filters = { ncgp: "ALL", company: "ALL", itemClass: "ALL", status: "ALL", search: "" };
      $("filterNcgp").value = "ALL"; $("filterCompany").value = "ALL";
      populateCascadingClassOptions();
      $("filterClass").value = "ALL"; $("filterStatus").value = "ALL"; $("filterSearch").value = "";
      state.explorerPage = 1; renderAll();
    });

    // Charts, Matrix, Pivot, Explorer
    $("ncgpChartMetric").addEventListener("change", (e) => { state.ncgpChartMetric = e.target.value; renderOverviewCharts(getActiveFilteredRows()); });
    $("compareGroupBy").addEventListener("change", (e) => { state.compareGroupBy = e.target.value; renderComparisonTab(); });
    $("compareMetric").addEventListener("change", (e) => { state.compareMetric = e.target.value; renderComparisonTab(); });
    $("pivotGroupToggle").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-group]"); if (!btn) return;
      state.pivotGroup = btn.dataset.group;
      $("pivotGroupToggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderPivotTab(getActiveFilteredRows());
    });
    $("pivotSearch").addEventListener("input", (e) => {
      state.pivotSearch = e.target.value.trim();
      renderPivotTab(getActiveFilteredRows());
    });
    $("btnExpandAllGroups").addEventListener("click", () => {
      for (const r of getActiveFilteredRows()) state.expandedGroups.add(r.NCGP_NAME);
      renderPivotTab(getActiveFilteredRows());
    });
    $("btnCollapseAllGroups").addEventListener("click", () => {
      state.expandedGroups.clear();
      // Keep a sentinel so auto-expand doesn't immediately reopen the first row
      state.expandedGroups.add("__COLLAPSED__");
      renderPivotTab(getActiveFilteredRows());
    });
    $("btnExportPivot").addEventListener("click", exportPivotExcel);
    $("tablePivot").querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]"); if (!th) return;
      const col = th.dataset.sort;
      state.pivotSort = state.pivotSort.col === col ? { col, dir: state.pivotSort.dir === "asc" ? "desc" : "asc" } : { col, dir: col === "key" ? "asc" : "desc" };
      renderPivotTab(getActiveFilteredRows());
    });
    $("tablePivot").querySelector("tbody").addEventListener("click", (e) => {
      const grpRow = e.target.closest("tr[data-toggle-group]");
      if (grpRow) {
        const gKey = grpRow.dataset.toggleGroup;
        state.expandedGroups.delete("__COLLAPSED__");
        if (state.expandedGroups.has(gKey)) {
          state.expandedGroups.delete(gKey);
          if (state.expandedGroups.size === 0) state.expandedGroups.add("__COLLAPSED__");
        } else {
          state.expandedGroups.add(gKey);
        }
        renderPivotTab(getActiveFilteredRows());
        return;
      }
      const clsRow = e.target.closest("tr[data-pivot-class]");
      if (clsRow) {
        state.filters.ncgp = clsRow.dataset.pivotGroup;
        $("filterNcgp").value = state.filters.ncgp;
        populateCascadingClassOptions();
        state.filters.itemClass = clsRow.dataset.pivotClass;
        $("filterClass").value = state.filters.itemClass;
        state.explorerPage = 1;
        switchView("explorer");
        renderAll();
        return;
      }
      const tr = e.target.closest("tr[data-pivot-key]"); if (!tr) return;
      const key = tr.dataset.pivotKey;
      if (state.pivotGroup === "NCGP_NAME") { state.filters.ncgp = key; $("filterNcgp").value = key; populateCascadingClassOptions(); }
      else if (state.pivotGroup === "ITEM_CLASS_NAME") { state.filters.itemClass = key; $("filterClass").value = key; }
      else if (state.pivotGroup === "ITEM_COMPANY") { state.filters.company = key; $("filterCompany").value = key; populateCascadingClassOptions(); }
      state.explorerPage = 1; switchView("explorer"); renderAll();
    });
    const drillItem = (e) => {
      const tr = e.target.closest("tr[data-drill-item]"); if (!tr) return;
      state.filters.search = tr.dataset.drillItem; $("filterSearch").value = tr.dataset.drillItem;
      state.explorerPage = 1; switchView("explorer"); renderAll();
    };
    $("tableTopPos").addEventListener("click", drillItem);
    $("tableTopNeg").addEventListener("click", drillItem);
    $("tableExplorer").querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-sort]"); if (!th) return;
      const col = th.dataset.sort;
      state.explorerSort = state.explorerSort.col === col ? { col, dir: state.explorerSort.dir === "asc" ? "desc" : "asc" } : { col, dir: ["unit", "ITEM_ID", "ITEM_NAME", "NCGP_NAME", "ITEM_CLASS_NAME", "ITEM_COMPANY"].includes(col) ? "asc" : "desc" };
      state.explorerPage = 1; renderExplorerTab(getActiveFilteredRows());
    });
    $("pageSizeSelect").addEventListener("change", (e) => { state.explorerPageSize = Number(e.target.value) || 50; state.explorerPage = 1; renderExplorerTab(getActiveFilteredRows()); });
    $("btnPrevPage").addEventListener("click", () => { state.explorerPage--; renderExplorerTab(getActiveFilteredRows()); });
    $("btnNextPage").addEventListener("click", () => { state.explorerPage++; renderExplorerTab(getActiveFilteredRows()); });

    // Retained Files Date-Wise Sorting, Filtering & Actions
    if ($("filesFilterDate")) $("filesFilterDate").addEventListener("change", renderFilesLibrary);
    if ($("filesFilterUnit")) $("filesFilterUnit").addEventListener("change", renderFilesLibrary);
    if ($("filesSortBy")) {
      $("filesSortBy").addEventListener("change", (e) => {
        state.filesSort = e.target.value;
        renderFilesLibrary();
      });
    }
    if ($("filesViewModeToggle")) {
      $("filesViewModeToggle").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-files-view]");
        if (!btn) return;
        state.filesViewMode = btn.dataset.filesView;
        $("filesViewModeToggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderFilesLibrary();
      });
    }
    $("tableRetainedFiles").querySelector("thead").addEventListener("click", (e) => {
      const th = e.target.closest("th[data-fsort]");
      if (!th) return;
      const col = th.dataset.fsort;
      const cur = state.filesSort;
      const ascKey = `${col}_asc`;
      const descKey = `${col}_desc`;
      state.filesSort = cur === descKey ? ascKey : descKey;
      if ($("filesSortBy") && Array.from($("filesSortBy").options).some((o) => o.value === state.filesSort)) {
        $("filesSortBy").value = state.filesSort;
      }
      renderFilesLibrary();
    });
    $("tableRetainedFiles").addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-date]");
      if (editBtn) {
        editReportDate(Number(editBtn.dataset.editDate), editBtn.dataset.curDate, editBtn.dataset.fileName);
        return;
      }
      const cmpDateBtn = e.target.closest("[data-compare-date]");
      if (cmpDateBtn) {
        const targetUnit = cmpDateBtn.dataset.compareUnit;
        const targetIso = cmpDateBtn.dataset.compareDate;
        state.histCompare.cmpMode = "datewise";
        if (targetUnit) state.histCompare.selectedUnit = targetUnit;
        switchView("history-compare");
        populateCompareSelectors();
        const unitSnaps = getChronologicalSnapshots(state.histCompare.selectedUnit);
        const targetSnap = unitSnaps.find((s) => s._dateInfo.iso === targetIso) || unitSnaps[0];
        const prevSnap = unitSnaps.find((s) => targetSnap && s.id !== targetSnap.id);
        if (targetSnap && prevSnap) {
          $("compareDateBSelect").value = String(targetSnap.id);
          $("compareDateASelect").value = String(prevSnap.id);
          runHistoricalComparison(prevSnap.id, targetSnap.id);
        } else {
          toast("Upload a second date for this unit to compare date-wise, or switch to Any Snapshot mode.");
        }
        return;
      }
      const btn = e.target.closest("[data-delete-report]");
      if (btn) deleteRetainedReport(Number(btn.dataset.deleteReport), btn.dataset.fileName);
    });

    // History Audit Log Date-Wise Sorting & Filtering
    if ($("historyFilterDate")) $("historyFilterDate").addEventListener("change", renderFileHistory);
    $("historyFilterUnit").addEventListener("change", renderFileHistory);
    $("historyFilterAction").addEventListener("change", renderFileHistory);
    if ($("historyDateFrom")) $("historyDateFrom").addEventListener("change", renderFileHistory);
    if ($("historyDateTo")) $("historyDateTo").addEventListener("change", renderFileHistory);
    if ($("historySortBy")) {
      $("historySortBy").addEventListener("change", (e) => {
        state.historySort = e.target.value;
        renderFileHistory();
      });
    }
    $("tableFileHistory").addEventListener("click", (e) => {
      const resBtn = e.target.closest("[data-restore-history]");
      if (resBtn) { restoreHistorySnapshot(Number(resBtn.dataset.restoreHistory), resBtn.dataset.restoreLabel); return; }
      const cmpBtn = e.target.closest("[data-quick-compare]");
      if (cmpBtn) {
        const clickedId = cmpBtn.dataset.quickCompare;
        const snapshots = getChronologicalSnapshots();
        const clickedSnap = snapshots.find((s) => String(s.id) === clickedId);
        const sameUnitOther = snapshots.find((s) => String(s.id) !== clickedId && s.name === clickedSnap?.name);
        const other = sameUnitOther || snapshots.find((s) => String(s.id) !== clickedId);
        if (!other) { toast("Upload at least 2 report snapshots to compare.", true); return; }
        state.histCompare.cmpMode = sameUnitOther ? "datewise" : "snapshot";
        if (clickedSnap) state.histCompare.selectedUnit = clickedSnap.name;
        switchView("history-compare");
        populateCompareSelectors();
        if (sameUnitOther) {
          $("compareDateBSelect").value = clickedId;
          $("compareDateASelect").value = String(sameUnitOther.id);
        } else {
          $("compareCurrSelect").value = clickedId;
          $("comparePrevSelect").value = String(other.id);
        }
        runHistoricalComparison(other.id, clickedId);
      }
    });

    // Date-Wise & Historical Comparison Events
    if ($("cmpModeToggle")) {
      $("cmpModeToggle").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-cmp-mode]");
        if (!btn) return;
        state.histCompare.cmpMode = btn.dataset.cmpMode;
        populateCompareSelectors();
      });
    }
    if ($("compareUnitSelect")) {
      $("compareUnitSelect").addEventListener("change", (e) => {
        state.histCompare.selectedUnit = e.target.value;
        populateDateWiseUnitDates();
      });
    }
    if ($("btnRunCompareDateWise")) $("btnRunCompareDateWise").addEventListener("click", () => runHistoricalComparison());
    $("btnRunCompare").addEventListener("click", () => runHistoricalComparison());
    if ($("btnCompareLatestPrev")) {
      $("btnCompareLatestPrev").addEventListener("click", () => {
        const unitSnaps = getChronologicalSnapshots(state.histCompare.selectedUnit);
        const pool = state.histCompare.cmpMode === "datewise" ? unitSnaps : getChronologicalSnapshots();
        if (pool.length < 2) {
          toast("Upload at least 2 dates for this unit to run Latest vs Previous comparison.", true);
          return;
        }
        if (state.histCompare.cmpMode === "datewise") {
          $("compareDateBSelect").value = String(pool[0].id);
          $("compareDateASelect").value = String(pool[1].id);
        } else {
          $("compareCurrSelect").value = String(pool[0].id);
          $("comparePrevSelect").value = String(pool[1].id);
        }
        runHistoricalComparison(pool[1].id, pool[0].id);
      });
    }
    $("btnSwapCompare").addEventListener("click", () => {
      if (state.histCompare.cmpMode === "datewise") {
        const a = $("compareDateASelect").value;
        $("compareDateASelect").value = $("compareDateBSelect").value;
        $("compareDateBSelect").value = a;
      } else {
        const a = $("comparePrevSelect").value;
        $("comparePrevSelect").value = $("compareCurrSelect").value;
        $("compareCurrSelect").value = a;
      }
      if (state.histCompare.currSnap) runHistoricalComparison();
    });
    if ($("dateTimelineSort")) {
      $("dateTimelineSort").addEventListener("change", (e) => {
        state.histCompare.timelineSort = e.target.value;
        renderDateWiseTimeline();
      });
    }
    if ($("btnExportDateTimeline")) $("btnExportDateTimeline").addEventListener("click", exportDateTimelineExcel);
    if ($("tableDateTimeline")) {
      $("tableDateTimeline").addEventListener("click", (e) => {
        const btn = e.target.closest("[data-timeline-compare-prev]");
        if (!btn) return;
        const prevId = btn.dataset.timelineComparePrev;
        const currId = btn.dataset.timelineCompareCurr;
        state.histCompare.cmpMode = "datewise";
        syncCompareModeUI();
        if ($("compareDateASelect")) $("compareDateASelect").value = prevId;
        if ($("compareDateBSelect")) $("compareDateBSelect").value = currId;
        runHistoricalComparison(prevId, currId);
      });
    }
    $("btnExportVariance").addEventListener("click", exportVarianceExcel);
    $("cmpBreakdownToggle").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mode]"); if (!btn) return;
      state.histCompare.mode = btn.dataset.mode;
      $("cmpBreakdownToggle").querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderVarianceTable();
    });
    $("cmpStatusFilter").addEventListener("change", (e) => { state.histCompare.statusFilter = e.target.value; renderVarianceTable(); });
    $("cmpSearch").addEventListener("input", (e) => { state.histCompare.search = e.target.value.trim(); renderVarianceTable(); });

    // Visitor Insights Events
    $("insightsDays").addEventListener("change", loadVisitorInsights);
    $("btnRefreshInsights").addEventListener("click", loadVisitorInsights);
    $("insightsLogFilter").addEventListener("change", renderInsightsLogs);

    // Admin Users Events
    $("adminUserSearch").addEventListener("input", renderAdminUsers);
    $("adminUserRoleFilter").addEventListener("change", renderAdminUsers);
    $("btnOpenCreateUserModal").addEventListener("click", () => { $("formCreateUser").reset(); openModal("modalCreateUser"); });
    $("formCreateUser").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch("/api/admin/users", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: $("adminNewName").value.trim(), email: $("adminNewEmail").value.trim(),
            password: $("adminNewPassword").value, role: $("adminNewRole").value
          })
        });
        closeModal("modalCreateUser"); toast("User account created."); loadAdminUsers();
      } catch (err) { toast(err.message, true); }
    });
    $("tableUsers").addEventListener("change", async (e) => {
      const sel = e.target.closest("[data-user-role]"); if (!sel) return;
      try {
        await apiFetch(`/api/admin/users/${sel.dataset.userRole}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role: sel.value })
        });
        toast("User role updated."); loadAdminUsers();
      } catch (err) { toast(err.message, true); loadAdminUsers(); }
    });
    $("tableUsers").addEventListener("click", async (e) => {
      const toggleBtn = e.target.closest("[data-toggle-active]");
      if (toggleBtn) {
        const nextActive = toggleBtn.dataset.nextActive === "true";
        try {
          await apiFetch(`/api/admin/users/${toggleBtn.dataset.toggleActive}`, {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ isActive: nextActive })
          });
          toast(nextActive ? "User activated." : "User disabled."); loadAdminUsers();
        } catch (err) { toast(err.message, true); }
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
        if (!confirm(`Delete account ${delBtn.dataset.userEmail}?`)) return;
        try {
          await apiFetch(`/api/admin/users/${delBtn.dataset.deleteUser}`, { method: "DELETE" });
          toast("User deleted."); loadAdminUsers();
        } catch (err) { toast(err.message, true); }
      }
    });
    $("formResetPw").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await apiFetch(`/api/admin/users/${$("resetPwUserId").value}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: $("resetPwValue").value })
        });
        closeModal("modalResetPw"); toast("Password reset successfully.");
      } catch (err) { toast(err.message, true); }
    });

    // Admin CMS Refresh Neon Usage & Form Submit
    if ($("btnRefreshNeonUsage")) {
      $("btnRefreshNeonUsage").addEventListener("click", () => loadNeonUsage(true));
    }
    $("formCms").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("btnSaveCms"); btn.disabled = true; btn.textContent = "Saving...";
      try {
        const data = await apiFetch("/api/admin/cms", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            site_title: $("cmsSiteTitle").value.trim(),
            site_subtitle: $("cmsSiteSubtitle").value.trim(),
            login_headline: $("cmsLoginHeadline").value.trim(),
            login_notice: $("cmsLoginNotice").value.trim(),
            upload_guidelines: $("cmsUploadGuidelinesInput").value.trim(),
            announcement_enabled: $("cmsAnnouncementEnabled").checked ? "true" : "false",
            announcement_type: $("cmsAnnouncementType").value,
            announcement_text: $("cmsAnnouncementTextInput").value.trim(),
            accent_theme: $("cmsAccentTheme").value,
            allow_registration: $("cmsAllowRegistration").checked ? "true" : "false",
            default_signup_role: $("cmsDefaultSignupRole").value
          })
        });
        applyCms(data.cms || {});
        toast("CMS settings saved and applied live!");
        loadAdminCms();
      } catch (err) {
        toast(err.message, true);
      } finally {
        btn.disabled = false; btn.textContent = "Save CMS Settings";
      }
    });
  }

  /* -------------------- Bootstrap & Mobile PWA Install -------------------- */
  let deferredInstallPrompt = null;

  function isStandalonePwa() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function isIosDevice() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent || "") ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function isMobileViewport() {
    return window.innerWidth <= 960 || /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || "");
  }

  function updateInstallUi() {
    const installed = isStandalonePwa();
    const canOffer = !installed && (Boolean(deferredInstallPrompt) || isIosDevice() || isMobileViewport());
    ["btnInstallAuth", "btnInstallSidebar", "btnInstallMenu"].forEach((id) => {
      const el = $(id);
      if (el) el.classList.toggle("hidden", !canOffer);
    });

    const banner = $("pwaInstallBanner");
    if (!banner) return;
    const dismissedAt = Number(localStorage.getItem("dpl_pwa_dismissed") || 0);
    const recentlyDismissed = dismissedAt && (Date.now() - dismissedAt) < 3 * 24 * 3600 * 1000;
    const showBanner = !installed && !recentlyDismissed && (Boolean(deferredInstallPrompt) || (isIosDevice() && isMobileViewport()));
    banner.classList.toggle("hidden", !showBanner);
    if (showBanner && $("pwaBannerSub")) {
      $("pwaBannerSub").textContent = deferredInstallPrompt
        ? "One-tap install to your home screen"
        : "Tap Install for quick iPhone Home Screen steps";
    }
  }

  function showInstallGuideModal() {
    const body = $("installGuideBody");
    if (!body) return;
    if (isIosDevice()) {
      body.innerHTML = `
        <div class="install-step"><span class="install-step-num">1</span><div>Open <strong>dpl-do.vercel.app</strong> in <strong>Safari</strong> on your iPhone or iPad.</div></div>
        <div class="install-step"><span class="install-step-num">2</span><div>Tap the <strong>Share</strong> button (square with upward arrow) at the bottom of Safari.</div></div>
        <div class="install-step"><span class="install-step-num">3</span><div>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</div></div>`;
    } else {
      body.innerHTML = `
        <div class="install-step"><span class="install-step-num">1</span><div>Open <strong>dpl-do.vercel.app</strong> in <strong>Chrome</strong> or <strong>Edge</strong> on your phone.</div></div>
        <div class="install-step"><span class="install-step-num">2</span><div>Tap the browser menu (<strong>⋮</strong> in the top-right corner).</div></div>
        <div class="install-step"><span class="install-step-num">3</span><div>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>) to launch DPL DO full-screen like a native app.</div></div>`;
    }
    openModal("modalInstallGuide");
  }

  async function triggerPwaInstall() {
    if (deferredInstallPrompt) {
      try {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice && choice.outcome === "accepted") {
          toast("Installing DPL DO app on your device...");
          $("pwaInstallBanner")?.classList.add("hidden");
        }
      } catch (_) {
        showInstallGuideModal();
      }
      deferredInstallPrompt = null;
      updateInstallUi();
    } else {
      showInstallGuideModal();
    }
  }

  function initPwa() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallUi();
    });

    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      updateInstallUi();
      toast("DPL DO app installed!");
    });

    ["btnInstallAuth", "btnInstallSidebar", "btnInstallMenu", "btnPwaBannerInstall"].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener("click", () => {
        if ($("profileDropdown")) $("profileDropdown").classList.add("hidden");
        triggerPwaInstall();
      });
    });

    if ($("btnPwaBannerDismiss")) {
      $("btnPwaBannerDismiss").addEventListener("click", () => {
        try { localStorage.setItem("dpl_pwa_dismissed", String(Date.now())); } catch (_) {}
        $("pwaInstallBanner")?.classList.add("hidden");
      });
    }

    updateInstallUi();
  }

  async function init() {
    bindEvents();
    initPwa();
    // Honor Android/iOS launcher shortcut query param (?view=groups|files|history-compare)
    try {
      const qView = new URLSearchParams(window.location.search).get("view");
      if (qView && VIEW_META[qView]) state.activeView = qView;
    } catch (_) {}
    // Verify backend API + database connectivity
    try {
      const h = await fetch("/healthz", { credentials: "same-origin" });
      if (!h.ok) throw new Error("Backend API unavailable");
      const hData = await h.json().catch(() => ({}));
      if ($("authDbStatus")) {
        const dbLabel = hData.database === "neon" ? "Neon PostgreSQL Cloud" : hData.database === "postgres" ? "PostgreSQL Cloud" : "Local SQLite";
        $("authDbStatus").innerHTML = `<span class="live-dot"></span><span>Connected to ${dbLabel}</span>`;
      }
    } catch (_) {
      if ($("authDbStatus")) {
        $("authDbStatus").classList.add("error");
        $("authDbStatus").innerHTML = `<span>Backend API not reachable — check your deployment URL</span>`;
      }
    }
    await loadPublicCms();
    try {
      const data = await apiFetch("/api/auth/me");
      if (data.authenticated && data.user) {
        enterApp(data.user);
      } else {
        trackEvent("page_view", "auth");
        showAuthScreen("login");
      }
    } catch {
      showAuthScreen("login");
    }
  }

  init();
})();
