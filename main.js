"use strict";

let obsidian = null;
try {
  obsidian = require("obsidian");
} catch {
  obsidian = null;
}

const BasePlugin = (obsidian && obsidian.Plugin) || class BasePlugin {};
const BaseItemView = (obsidian && obsidian.ItemView) || class BaseItemView {};
const BaseSettingTab = (obsidian && obsidian.PluginSettingTab) || class BaseSettingTab {};
const Setting = obsidian && obsidian.Setting;
const Notice = (obsidian && obsidian.Notice) || class FallbackNotice { constructor() {} };
const MarkdownView = obsidian && obsidian.MarkdownView;
const obsidianRequestUrl = obsidian && obsidian.requestUrl;

const VIEW_TYPE_RADAR = "moni-market-radar-view";

const DEFAULT_SETTINGS = Object.freeze({
  defaultLimit: 5,
  sharpApiKey: "",
  arbApiKey: "",
  fundingApiKey: "",
  yieldApiKey: ""
});

const FEEDS = Object.freeze({
  whales: {
    mode: "whales",
    label: "Polymarket Whale Radar",
    shortLabel: "Whales",
    commandName: "Insert live Polymarket Whale Radar table",
    baseUrl: "https://sharp.monis.dpdns.org",
    path: "/api/signals",
    proPath: "/api/pro/signals",
    fallbackPath: null,
    webUrl: "https://sharp.monis.dpdns.org",
    apiKeyField: "sharpApiKey",
    metricLabel: "Sharp Score"
  },
  disputes: {
    mode: "disputes",
    label: "UMA OracleWatch Disputes",
    shortLabel: "Disputes",
    commandName: "Insert live UMA OracleWatch Disputes table",
    baseUrl: "https://sharp.monis.dpdns.org",
    path: "/api/disputes",
    proPath: "/api/disputes",
    fallbackPath: null,
    webUrl: "https://sharp.monis.dpdns.org/#oraclewatch",
    apiKeyField: "sharpApiKey",
    metricLabel: "Challenge Spread %"
  },
  arb: {
    mode: "arb",
    label: "CrossArb (Polymarket vs Kalshi)",
    shortLabel: "CrossArb",
    commandName: "Insert live CrossArb (Polymarket vs Kalshi) table",
    baseUrl: "https://arb.monis.dpdns.org",
    path: "/api/spreads",
    proPath: "/api/spreads",
    fallbackPath: "/api/opportunities",
    webUrl: "https://arb.monis.dpdns.org",
    apiKeyField: "arbApiKey",
    metricLabel: "Net Edge %"
  },
  funding: {
    mode: "funding",
    label: "7-Venue Funding Arb",
    shortLabel: "Funding",
    commandName: "Insert live 7-Venue Funding Arb table",
    baseUrl: "https://funding.monis.dpdns.org",
    path: "/api/opportunities",
    proPath: "/api/opportunities",
    fallbackPath: null,
    webUrl: "https://funding.monis.dpdns.org",
    apiKeyField: "fundingApiKey",
    metricLabel: "Net Spread APR %"
  },
  yield: {
    mode: "yield",
    label: "Pendle x Morpho Yield",
    shortLabel: "Yield",
    commandName: "Insert live Pendle x Morpho Yield table",
    baseUrl: "https://yield.monis.dpdns.org",
    path: "/api/yields",
    proPath: "/api/yields",
    fallbackPath: "/api/opportunities",
    webUrl: "https://yield.monis.dpdns.org",
    apiKeyField: "yieldApiKey",
    metricLabel: "1x Spread %"
  }
});

const MODE_ALIASES = Object.freeze({
  whales: "whales",
  whale: "whales",
  signals: "whales",
  sharp: "whales",
  disputes: "disputes",
  dispute: "disputes",
  oracle: "disputes",
  oraclewatch: "disputes",
  uma: "disputes",
  arb: "arb",
  crossarb: "arb",
  spreads: "arb",
  kalshi: "arb",
  funding: "funding",
  perp: "funding",
  perps: "funding",
  fundingradar: "funding",
  yield: "yield",
  yields: "yield",
  pendle: "yield",
  morpho: "yield",
  loopguard: "yield"
});

/* ========================================================================== *
 * 1. Config Parsing, Formatting & Markdown Table Generation                  *
 * ========================================================================== */

function clampLimit(value, fallback = DEFAULT_SETTINGS.defaultLimit) {
  const n = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(50, n);
}

function parseRadarConfig(source, defaultLimit = DEFAULT_SETTINGS.defaultLimit) {
  const cfg = {
    mode: "whales",
    limit: clampLimit(defaultLimit, 5),
    minSpread: null,
    title: ""
  };
  const lines = String(source || "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sepIdx = line.indexOf(":");
    if (sepIdx <= 0) continue;
    const key = line.slice(0, sepIdx).trim().toLowerCase();
    const val = line.slice(sepIdx + 1).trim();
    if (!val) continue;

    if (key === "mode" || key === "feed") {
      const normalized = MODE_ALIASES[val.toLowerCase()];
      if (normalized) cfg.mode = normalized;
    } else if (key === "limit" || key === "rows") {
      cfg.limit = clampLimit(val, cfg.limit);
    } else if (key === "minspread" || key === "min_spread" || key === "minedge") {
      const num = Number(val);
      if (Number.isFinite(num)) cfg.minSpread = num;
    } else if (key === "title") {
      cfg.title = val.slice(0, 120);
    }
  }
  return cfg;
}

function fmtUsd(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "-";
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `$${(n / 1_000).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}

function fmtPct(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "-";
  return `${n.toFixed(digits)}%`;
}

function fmtPriceCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "-";
  return `${(n * 100).toFixed(1)}c`;
}

function truncateText(text, maxLen = 58) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "-";
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}...` : clean;
}

function escapeMarkdownCell(text) {
  return String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function extractSpreadMetric(mode, item) {
  if (!item || typeof item !== "object") return 0;
  if (mode === "arb") {
    const v = item.netEdgePct ?? item.grossEdgePct ?? item.midSpreadPct;
    return Number.isFinite(Number(v)) ? Number(v) : 0;
  }
  if (mode === "funding") {
    const v = item.netSpreadApr ?? item.grossSpreadApr;
    return Number.isFinite(Number(v)) ? Number(v) : 0;
  }
  if (mode === "yield") {
    const v = item.loopSpread1x ?? item.loop3xNetApr ?? item.impliedApy;
    return Number.isFinite(Number(v)) ? Number(v) : 0;
  }
  if (mode === "disputes") {
    const v = item.challengeSpreadPct ?? item.disputeScore;
    return Number.isFinite(Number(v)) ? Number(v) : 0;
  }
  const v = item.sharpScore ?? 0;
  return Number.isFinite(Number(v)) ? Number(v) : 0;
}

function normalizeFeedItems(mode, payload, options = {}) {
  let rawItems = [];
  if (payload && typeof payload === "object") {
    if (mode === "whales" && Array.isArray(payload.signals)) rawItems = payload.signals;
    else if (mode === "yield" && Array.isArray(payload.yields)) rawItems = payload.yields;
    else if (Array.isArray(payload.opportunities)) rawItems = payload.opportunities;
    else if (Array.isArray(payload.signals)) rawItems = payload.signals;
    else if (Array.isArray(payload.yields)) rawItems = payload.yields;
  }

  let filtered = rawItems;
  if (options.minSpread !== null && options.minSpread !== undefined && Number.isFinite(Number(options.minSpread))) {
    const threshold = Number(options.minSpread);
    filtered = rawItems.filter((item) => extractSpreadMetric(mode, item) >= threshold);
  }

  const limit = clampLimit(options.limit, DEFAULT_SETTINGS.defaultLimit);
  const sliced = filtered.slice(0, limit);

  if (mode === "whales") {
    return {
      columns: ["Market", "Side / Outcome", "Price", "Notional", "Score"],
      rows: sliced.map((s) => ({
        cells: [
          truncateText(s.question || (s.market && s.market.question) || s.slug),
          `${s.side || "BUY"} ${truncateText(s.outcome || "-", 20)}`,
          fmtPriceCents(s.price),
          fmtUsd(s.notionalUsd),
          String(s.sharpScore ?? "-")
        ],
        numericCols: [2, 3, 4],
        highlightCol: 4
      }))
    };
  }

  if (mode === "disputes") {
    return {
      columns: ["Market", "Status", "Rounds", "YES / NO", "Spread", "Volume"],
      rows: sliced.map((d) => ({
        cells: [
          truncateText(d.question || d.slug),
          String(d.status || d.umaResolutionStatus || "-"),
          String(d.disputeRounds ?? d.proposalCount ?? "-"),
          `${fmtPriceCents(d.yesPrice)} / ${fmtPriceCents(d.noPrice)}`,
          fmtPct(d.challengeSpreadPct, 2),
          fmtUsd(d.volumeUsd)
        ],
        numericCols: [2, 3, 4, 5],
        highlightCol: 4
      }))
    };
  }

  if (mode === "arb") {
    return {
      columns: ["Market", "Direction", "Gross", "Net Edge", "Net APR", "Volume"],
      rows: sliced.map((a) => ({
        cells: [
          truncateText(a.title || (a.polymarket && a.polymarket.question)),
          truncateText(a.directionLabel || a.direction || "-", 26),
          fmtPct(a.grossEdgePct, 2),
          fmtPct(a.netEdgePct, 2),
          fmtPct(a.netAnnualizedApr, 1),
          fmtUsd(a.combinedVolumeUsd)
        ],
        numericCols: [2, 3, 4, 5],
        highlightCol: 3
      }))
    };
  }

  if (mode === "funding") {
    return {
      columns: ["Token", "Short Venue", "Long Venue", "Gross APR", "Net APR", "Breakeven"],
      rows: sliced.map((f) => ({
        cells: [
          String(f.symbol || "-"),
          `${f.shortVenueLabel || f.shortVenue || "-"} (${fmtPct(f.shortApr, 1)})`,
          `${f.longVenueLabel || f.longVenue || "-"} (${fmtPct(f.longApr, 1)})`,
          fmtPct(f.grossSpreadApr, 1),
          fmtPct(f.netSpreadApr, 1),
          Number.isFinite(Number(f.breakevenDays)) ? `${Number(f.breakevenDays).toFixed(2)}d` : "-"
        ],
        numericCols: [3, 4, 5],
        highlightCol: 4
      }))
    };
  }

  // yield (Pendle x Morpho)
  return {
    columns: ["PT Market", "Chain", "PT Fixed", "Borrow", "3x Net APR", "Risk"],
    rows: sliced.map((y) => ({
      cells: [
        truncateText(`${y.name || "-"} (${y.expiryDate || "-"})`, 34),
        String(y.chainLabel || y.chain || "-"),
        fmtPct(y.impliedApy, 2),
        fmtPct(y.borrowApy, 2),
        fmtPct(y.loop3xNetApr, 2),
        String(y.riskLevel || "-")
      ],
      numericCols: [2, 3, 4],
      highlightCol: 4
    }))
  };
}

function formatMarkdownTable(mode, tableData, meta = {}) {
  const feed = FEEDS[mode] || FEEDS.whales;
  const title = meta.title || feed.label;
  const fetchedAt = meta.fetchedAt || new Date().toISOString();
  const header = `### ${title}\n_Snapshot: ${fetchedAt} | Source: [${feed.label}](${feed.webUrl})_\n`;

  if (!tableData || !Array.isArray(tableData.rows) || tableData.rows.length === 0) {
    return `${header}\n_No matching live entries at this time._\n`;
  }

  const cols = tableData.columns.map(escapeMarkdownCell);
  const sep = cols.map(() => "---");
  const lines = [
    header,
    `| ${cols.join(" | ")} |`,
    `| ${sep.join(" | ")} |`
  ];
  for (const row of tableData.rows) {
    lines.push(`| ${row.cells.map(escapeMarkdownCell).join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

/* ========================================================================== *
 * 2. Network Transport (Obsidian requestUrl with Test-Safe Fallback)         *
 * ========================================================================== */

async function httpGetJson(url, headers = {}, options = {}) {
  if (typeof options.requestFn === "function") {
    return options.requestFn(url, headers);
  }

  if (typeof obsidianRequestUrl === "function") {
    const res = await obsidianRequestUrl({
      url,
      method: "GET",
      headers,
      throw: false
    });
    let data = null;
    try {
      data = res.json !== undefined ? res.json : JSON.parse(res.text || "null");
    } catch {
      data = null;
    }
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      data
    };
  }

  throw new Error("Obsidian requestUrl is unavailable; supply options.requestFn in Node tests.");
}

async function fetchFeed(mode, config = {}, settings = DEFAULT_SETTINGS, options = {}) {
  const feed = FEEDS[mode] || FEEDS.whales;
  const apiKey = String((settings && settings[feed.apiKeyField]) || "").trim();
  const hasMinSpread = config.minSpread !== null && config.minSpread !== undefined;
  const limit = clampLimit(config.limit, settings && settings.defaultLimit);
  const queryLimit = hasMinSpread ? Math.min(50, limit * 4) : limit;

  const headers = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const primaryPath = apiKey && feed.proPath ? feed.proPath : feed.path;
  const buildUrl = (p) => `${feed.baseUrl}${p}?limit=${encodeURIComponent(String(queryLimit))}`;

  let res = await httpGetJson(buildUrl(primaryPath), headers, options);
  if (res.status === 404 && feed.fallbackPath) {
    res = await httpGetJson(buildUrl(feed.fallbackPath), headers, options);
  }

  if (!res.ok || !res.data || res.data.ok !== true) {
    const errMsg =
      (res.data && res.data.error && (res.data.error.message || res.data.error.code || String(res.data.error))) ||
      (res.data && res.data.message) ||
      `HTTP ${res.status || 0}`;
    return {
      ok: false,
      mode: feed.mode,
      status: res.status || 0,
      error: errMsg,
      table: { columns: [], rows: [] },
      fetchedAt: new Date().toISOString()
    };
  }

  const table = normalizeFeedItems(feed.mode, res.data, {
    limit,
    minSpread: config.minSpread
  });

  return {
    ok: true,
    mode: feed.mode,
    status: res.status,
    tier: res.data.tier || (apiKey ? "pro" : "free"),
    fetchedAt: res.data.fetchedAt || res.data.updatedAt || res.data.generatedAt || new Date().toISOString(),
    table
  };
}

/* ========================================================================== *
 * 3. Safe DOM Renderer (createEl / createDiv / textContent ONLY)             *
 * ========================================================================== */

function renderRadarCard(containerEl, state, handlers = {}) {
  containerEl.empty();
  const feed = FEEDS[state.mode] || FEEDS.whales;
  const card = containerEl.createDiv({ cls: "moni-radar-card" });

  const header = card.createDiv({ cls: "moni-radar-header" });
  const titleWrap = header.createDiv({ cls: "moni-radar-title-wrap" });
  titleWrap.createSpan({ cls: "moni-radar-title", text: state.title || feed.label });
  titleWrap.createSpan({
    cls: "moni-radar-badge",
    text: state.loading ? "Loading..." : `${state.table ? state.table.rows.length : 0} rows`
  });

  const actions = header.createDiv({ cls: "moni-radar-actions" });
  const refreshBtn = actions.createEl("button", { cls: "moni-radar-btn", text: "Refresh" });
  refreshBtn.addEventListener("click", () => {
    if (typeof handlers.onRefresh === "function") handlers.onRefresh();
  });

  const snapshotBtn = actions.createEl("button", {
    cls: "moni-radar-btn",
    text: "Insert Snapshot as Markdown Table"
  });
  snapshotBtn.addEventListener("click", () => {
    if (typeof handlers.onInsertSnapshot === "function") handlers.onInsertSnapshot();
  });

  if (state.loading) {
    card.createDiv({ cls: "moni-radar-empty", text: `Fetching live ${feed.label} data...` });
  } else if (state.error) {
    card.createDiv({ cls: "moni-radar-error", text: `Feed unavailable: ${state.error}` });
  } else if (!state.table || state.table.rows.length === 0) {
    card.createDiv({
      cls: "moni-radar-empty",
      text: state.minSpread !== null && state.minSpread !== undefined
        ? `No rows matched minSpread >= ${state.minSpread}.`
        : "No live rows returned."
    });
  } else {
    const wrap = card.createDiv({ cls: "moni-radar-table-wrap" });
    const table = wrap.createEl("table", { cls: "moni-radar-table" });
    const thead = table.createEl("thead");
    const headRow = thead.createEl("tr");
    for (const col of state.table.columns) {
      headRow.createEl("th", { text: col });
    }
    const tbody = table.createEl("tbody");
    for (const row of state.table.rows) {
      const tr = tbody.createEl("tr");
      row.cells.forEach((cell, idx) => {
        const clsParts = [];
        if (row.numericCols && row.numericCols.includes(idx)) clsParts.push("moni-radar-num");
        if (row.highlightCol === idx) clsParts.push("moni-radar-pos");
        tr.createEl("td", { cls: clsParts.join(" "), text: cell });
      });
    }
  }

  const footer = card.createDiv({ cls: "moni-radar-footer" });
  footer.createSpan({ text: state.fetchedAt ? `Updated ${state.fetchedAt}` : "Live public market data" });
  footer.createEl("a", {
    text: feed.baseUrl.replace(/^https?:\/\//, ""),
    href: feed.webUrl,
    attr: { target: "_blank", rel: "noopener noreferrer" }
  });
}

/* ========================================================================== *
 * 4. Sidebar ItemView, SettingsTab & Main Obsidian Plugin                    *
 * ========================================================================== */

class MoniRadarSidebarView extends BaseItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.activeMode = "whales";
    this.lastResult = null;
    this.contentHost = null;
    this.tabButtons = new Map();
  }

  getViewType() {
    return VIEW_TYPE_RADAR;
  }

  getDisplayText() {
    return "Moni Market Radar";
  }

  getIcon() {
    return "activity";
  }

  async onOpen() {
    const root = this.containerEl.children[1] || this.containerEl;
    root.empty();
    const wrap = root.createDiv({ cls: "moni-radar-sidebar-root" });
    const tabs = wrap.createDiv({ cls: "moni-radar-tabs" });

    this.tabButtons.clear();
    for (const feed of Object.values(FEEDS)) {
      const btn = tabs.createEl("button", {
        cls: `moni-radar-tab${feed.mode === this.activeMode ? " is-active" : ""}`,
        text: feed.shortLabel
      });
      btn.addEventListener("click", () => {
        this.activeMode = feed.mode;
        this.updateTabStyles();
        this.refresh();
      });
      this.tabButtons.set(feed.mode, btn);
    }

    this.contentHost = wrap.createDiv();
    await this.refresh();
  }

  updateTabStyles() {
    for (const [mode, btn] of this.tabButtons.entries()) {
      if (btn.classList) btn.classList.toggle("is-active", mode === this.activeMode);
    }
  }

  async refresh() {
    if (!this.contentHost) return;
    const mode = this.activeMode;
    renderRadarCard(this.contentHost, { mode, loading: true }, {
      onRefresh: () => this.refresh(),
      onInsertSnapshot: () => this.insertCurrentSnapshot()
    });

    const result = await fetchFeed(mode, { limit: this.plugin.settings.defaultLimit }, this.plugin.settings);
    this.lastResult = result;
    renderRadarCard(
      this.contentHost,
      {
        mode,
        loading: false,
        error: result.ok ? "" : result.error,
        table: result.table,
        fetchedAt: result.fetchedAt
      },
      {
        onRefresh: () => this.refresh(),
        onInsertSnapshot: () => this.insertCurrentSnapshot()
      }
    );
  }

  async insertCurrentSnapshot() {
    if (!this.lastResult || !this.lastResult.ok) {
      new Notice("No live snapshot loaded yet. Click Refresh first.");
      return;
    }
    const md = formatMarkdownTable(this.lastResult.mode, this.lastResult.table, {
      fetchedAt: this.lastResult.fetchedAt
    });
    await this.plugin.insertMarkdownIntoActiveNote(md, FEEDS[this.lastResult.mode].label);
  }
}

class MoniMarketRadarSettingTab extends BaseSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    if (Setting) {
      new Setting(containerEl).setName("Public market data disclosure").setHeading();
    }
    containerEl.createDiv({
      cls: "moni-radar-disclosure",
      text: "All five feeds fetch keyless, read-only public market data from *.monis.dpdns.org (sharp, arb, funding, yield). Optional Pro API keys are saved locally in your vault's plugin data and sent only as a Bearer token to their matching *.monis.dpdns.org endpoint."
    });

    if (!Setting) return;

    new Setting(containerEl).setName("General").setHeading();

    new Setting(containerEl)
      .setName("Default row limit")
      .setDesc("Default number of rows shown in code blocks, sidebar tables, and inserted snapshots (1-50)")
      .addText((text) =>
        text
          .setPlaceholder("5")
          .setValue(String(this.plugin.settings.defaultLimit))
          .onChange(async (value) => {
            this.plugin.settings.defaultLimit = clampLimit(value, DEFAULT_SETTINGS.defaultLimit);
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName("Optional Pro API keys").setHeading();

    const keyConfigs = [
      {
        field: "sharpApiKey",
        name: "Sharp & OracleWatch API key",
        desc: "Optional Bearer token for sharp.monis.dpdns.org (whales and disputes)"
      },
      {
        field: "arbApiKey",
        name: "CrossArb API key",
        desc: "Optional Bearer token for arb.monis.dpdns.org"
      },
      {
        field: "fundingApiKey",
        name: "FundingRadar API key",
        desc: "Optional Bearer token for funding.monis.dpdns.org"
      },
      {
        field: "yieldApiKey",
        name: "LoopGuard API key",
        desc: "Optional Bearer token for yield.monis.dpdns.org"
      }
    ];

    for (const item of keyConfigs) {
      new Setting(containerEl)
        .setName(item.name)
        .setDesc(item.desc)
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setPlaceholder("Leave empty for free keyless feed")
            .setValue(this.plugin.settings[item.field] || "")
            .onChange(async (value) => {
              this.plugin.settings[item.field] = value.trim();
              await this.plugin.saveSettings();
            });
        });
    }
  }
}

class MoniMarketRadarPlugin extends BasePlugin {
  async onload() {
    await this.loadSettings();

    this.registerView(VIEW_TYPE_RADAR, (leaf) => new MoniRadarSidebarView(leaf, this));

    this.addRibbonIcon("activity", "Open Moni Market Radar sidebar", () => {
      this.activateSidebarView();
    });

    this.registerMarkdownCodeBlockProcessor("moni-radar", async (source, el) => {
      const config = parseRadarConfig(source, this.settings.defaultLimit);
      let lastResult = null;

      const runLoad = async () => {
        renderRadarCard(el, { mode: config.mode, title: config.title, loading: true }, {
          onRefresh: runLoad,
          onInsertSnapshot: insertSnap
        });
        lastResult = await fetchFeed(config.mode, config, this.settings);
        renderRadarCard(
          el,
          {
            mode: config.mode,
            title: config.title,
            minSpread: config.minSpread,
            loading: false,
            error: lastResult.ok ? "" : lastResult.error,
            table: lastResult.table,
            fetchedAt: lastResult.fetchedAt
          },
          {
            onRefresh: runLoad,
            onInsertSnapshot: insertSnap
          }
        );
      };

      const insertSnap = async () => {
        if (!lastResult || !lastResult.ok) {
          new Notice("Refresh the radar block before inserting a snapshot.");
          return;
        }
        const md = formatMarkdownTable(config.mode, lastResult.table, {
          title: config.title || FEEDS[config.mode].label,
          fetchedAt: lastResult.fetchedAt
        });
        await this.insertMarkdownIntoActiveNote(md, FEEDS[config.mode].label);
      };

      await runLoad();
    });

    for (const feed of Object.values(FEEDS)) {
      this.addCommand({
        id: `insert-${feed.mode}-table`,
        name: feed.commandName,
        editorCallback: async (editor) => {
          new Notice(`Fetching ${feed.label}...`);
          const result = await fetchFeed(feed.mode, { limit: this.settings.defaultLimit }, this.settings);
          if (!result.ok) {
            new Notice(`${feed.label} unavailable: ${result.error}`);
            return;
          }
          const md = formatMarkdownTable(feed.mode, result.table, { fetchedAt: result.fetchedAt });
          editor.replaceSelection(md);
          new Notice(`Inserted ${result.table.rows.length} ${feed.shortLabel} rows.`);
        }
      });
    }

    this.addCommand({
      id: "open-sidebar",
      name: "Open Moni Market Radar sidebar",
      callback: () => {
        this.activateSidebarView();
      }
    });

    this.addSettingTab(new MoniMarketRadarSettingTab(this.app, this));
  }

  async loadSettings() {
    const saved = typeof this.loadData === "function" ? await this.loadData() : null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved || {});
  }

  async saveSettings() {
    if (typeof this.saveData === "function") {
      await this.saveData(this.settings);
    }
  }

  async insertMarkdownIntoActiveNote(markdown, label) {
    const activeView = MarkdownView && this.app && this.app.workspace
      ? this.app.workspace.getActiveViewOfType(MarkdownView)
      : null;
    if (activeView && activeView.editor) {
      activeView.editor.replaceSelection(markdown);
      new Notice(`Inserted ${label} snapshot into note.`);
      return true;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(markdown);
      new Notice(`Copied ${label} Markdown table to clipboard.`);
      return true;
    }
    new Notice("Open a Markdown note in Editing view to insert the snapshot.");
    return false;
  }

  async activateSidebarView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_RADAR)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (leaf) {
        await leaf.setViewState({ type: VIEW_TYPE_RADAR, active: true });
      }
    }
    if (leaf) workspace.revealLeaf(leaf);
  }
}

MoniMarketRadarPlugin.VIEW_TYPE_RADAR = VIEW_TYPE_RADAR;
MoniMarketRadarPlugin.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
MoniMarketRadarPlugin.FEEDS = FEEDS;
MoniMarketRadarPlugin.parseRadarConfig = parseRadarConfig;
MoniMarketRadarPlugin.normalizeFeedItems = normalizeFeedItems;
MoniMarketRadarPlugin.formatMarkdownTable = formatMarkdownTable;
MoniMarketRadarPlugin.fetchFeed = fetchFeed;
MoniMarketRadarPlugin.renderRadarCard = renderRadarCard;
MoniMarketRadarPlugin.default = MoniMarketRadarPlugin;

module.exports = MoniMarketRadarPlugin;
