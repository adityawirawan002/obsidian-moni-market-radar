"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const ROOT = path.resolve(__dirname, "..");
const PluginClass = require(path.join(ROOT, "main.js"));
const {
  FEEDS,
  parseRadarConfig,
  normalizeFeedItems,
  formatMarkdownTable,
  fetchFeed,
  renderRadarCard
} = PluginClass;

/* Lightweight mock implementing Obsidian's safe DOM helpers (createEl/createDiv/createSpan/empty) */
function createMockEl(tag = "div", opts = {}) {
  const el = {
    tag,
    cls: opts.cls || "",
    textContent: opts.text || "",
    href: opts.href || "",
    attr: opts.attr || {},
    children: [],
    listeners: {},
    empty() {
      this.children = [];
      this.textContent = "";
    },
    createEl(childTag, childOpts = {}) {
      const child = createMockEl(childTag, childOpts);
      this.children.push(child);
      return child;
    },
    createDiv(childOpts = {}) {
      return this.createEl("div", childOpts);
    },
    createSpan(childOpts = {}) {
      return this.createEl("span", childOpts);
    },
    addEventListener(evt, fn) {
      this.listeners[evt] = this.listeners[evt] || [];
      this.listeners[evt].push(fn);
    },
    click() {
      for (const fn of this.listeners.click || []) fn();
    }
  };
  return el;
}

function findAll(el, predicate, acc = []) {
  if (predicate(el)) acc.push(el);
  for (const child of el.children || []) findAll(child, predicate, acc);
  return acc;
}

function ipv4RequestJson(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: "GET",
        headers: { "User-Agent": "MoniMarketRadar-Test/1.0.0", ...headers },
        family: 4,
        autoSelectFamily: false,
        timeout: 10000
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end();
  });
}

test("parseRadarConfig handles all 5 modes, aliases, limit clamping, minSpread, and comments", () => {
  assert.deepEqual(parseRadarConfig(""), { mode: "whales", limit: 5, minSpread: null, title: "" });

  const parsed = parseRadarConfig(`
    # Live arb watch
    mode: crossarb
    limit: 8
    minSpread: 1.25
    title: Poly vs Kalshi Watchlist
  `);
  assert.deepEqual(parsed, {
    mode: "arb",
    limit: 8,
    minSpread: 1.25,
    title: "Poly vs Kalshi Watchlist"
  });

  assert.equal(parseRadarConfig("mode: oraclewatch\nlimit: 999").mode, "disputes");
  assert.equal(parseRadarConfig("mode: oraclewatch\nlimit: 999").limit, 50);
  assert.equal(parseRadarConfig("mode: perp\nlimit: -2", 7).mode, "funding");
  assert.equal(parseRadarConfig("mode: perp\nlimit: -2", 7).limit, 7);
  assert.equal(parseRadarConfig("mode: loopguard").mode, "yield");
});

test("normalizeFeedItems and formatMarkdownTable format all 5 feeds and escape pipes safely", () => {
  const samples = {
    whales: {
      signals: [{ question: "BTC > 100k | EOY?", side: "BUY", outcome: "Yes", price: 0.62, notionalUsd: 45200, sharpScore: 81 }]
    },
    disputes: {
      opportunities: [{ question: "Will ETF launch?", status: "disputed", disputeRounds: 3, yesPrice: 0.15, noPrice: 0.85, challengeSpreadPct: 4.5, volumeUsd: 2400000 }]
    },
    arb: {
      opportunities: [
        { title: "Fed cut 25bps", directionLabel: "Buy Poly YES + Kalshi NO", grossEdgePct: 2.4, netEdgePct: 1.5, netAnnualizedApr: 9.2, combinedVolumeUsd: 150000 },
        { title: "Tiny edge", directionLabel: "Buy Poly NO + Kalshi YES", grossEdgePct: 0.4, netEdgePct: 0.2, netAnnualizedApr: 1.1, combinedVolumeUsd: 5000 }
      ]
    },
    funding: {
      opportunities: [{ symbol: "ETH", shortVenueLabel: "Bybit", shortApr: 18.5, longVenueLabel: "Lighter", longApr: -42.1, grossSpreadApr: 60.6, netSpreadApr: 56.2, breakevenDays: 0.55 }]
    },
    yield: {
      yields: [{ name: "sUSDai", chainLabel: "Arbitrum", expiryDate: "2027-02-25", impliedApy: 11.85, borrowApy: 4.51, loopSpread1x: 7.34, loop3xNetApr: 26.53, riskLevel: "SAFE" }]
    }
  };

  // minSpread filtering on arb drops 0.2% edge
  const arbTable = normalizeFeedItems("arb", samples.arb, { limit: 5, minSpread: 1 });
  assert.equal(arbTable.rows.length, 1);
  assert.equal(arbTable.rows[0].cells[0], "Fed cut 25bps");

  for (const mode of Object.keys(FEEDS)) {
    const table = normalizeFeedItems(mode, samples[mode], { limit: 5 });
    assert.ok(table.columns.length >= 5);
    assert.ok(table.rows.length >= 1);
    const md = formatMarkdownTable(mode, table, { fetchedAt: "2026-12-15T00:00:00Z" });
    assert.match(md, /^### /);
    assert.match(md, /\| --- \|/);
    if (mode === "whales") {
      assert.ok(md.includes("BTC > 100k \\| EOY?"), "Pipe character inside cell must be escaped");
    }
  }
});

test("renderRadarCard builds safe DOM via createEl/createDiv/textContent and wires buttons", () => {
  const root = createMockEl("div");
  let refreshed = 0;
  let inserted = 0;

  const table = normalizeFeedItems("funding", {
    opportunities: [
      { symbol: "SOL", shortVenueLabel: "Binance", shortApr: 12.0, longVenueLabel: "Hyperliquid", longApr: -24.0, grossSpreadApr: 36.0, netSpreadApr: 31.5, breakevenDays: 0.9 }
    ]
  }, { limit: 5 });

  renderRadarCard(
    root,
    { mode: "funding", loading: false, error: "", table, fetchedAt: "2026-12-15T04:00:00Z" },
    { onRefresh: () => { refreshed++; }, onInsertSnapshot: () => { inserted++; } }
  );

  const tables = findAll(root, (el) => el.tag === "table");
  assert.equal(tables.length, 1);
  const dataRows = findAll(root, (el) => el.tag === "tbody")[0].children;
  assert.equal(dataRows.length, 1);
  assert.equal(dataRows[0].children[0].textContent, "SOL");

  const buttons = findAll(root, (el) => el.tag === "button");
  assert.equal(buttons.length, 2);
  buttons[0].click();
  buttons[1].click();
  assert.equal(refreshed, 1);
  assert.equal(inserted, 1);

  // Verify error state rendering
  renderRadarCard(root, { mode: "funding", loading: false, error: "Upstream 503", table: { columns: [], rows: [] } });
  const errNodes = findAll(root, (el) => el.cls === "moni-radar-error");
  assert.equal(errNodes.length, 1);
  assert.match(errNodes[0].textContent, /Upstream 503/);
});

test("Obsidian Community Plugin guidelines compliance (DOM safety, requestUrl, manifest.json, versions.json)", () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");

  // Zero forbidden DOM / eval APIs
  for (const banned of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "fetch(", "console.log", "detachLeavesOfType"]) {
    assert.equal(mainSrc.includes(banned), false, `main.js must never contain "${banned}"`);
  }
  // Mobile-safe: no static Node built-in imports in main.js
  assert.equal(/require\(\s*["']node:/.test(mainSrc), false, "main.js must not statically require node:* builtins (isDesktopOnly: false)");
  // Uses Obsidian's requestUrl
  assert.ok(mainSrc.includes("obsidian.requestUrl"), "main.js must use Obsidian requestUrl");

  // manifest.json compliance
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.equal(manifest.id, "moni-market-radar");
  assert.equal(manifest.name, "Moni Market Radar");
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.minAppVersion, "1.4.0");
  assert.equal(manifest.author, "adityawirawan002");
  assert.equal(manifest.authorUrl, "https://monis.dpdns.org");
  assert.equal(manifest.isDesktopOnly, false);
  assert.ok(manifest.description.length > 10 && manifest.description.length <= 250);
  assert.equal(manifest.description.endsWith("."), false, "manifest description must not end with a period");
  assert.equal(/obsidian/i.test(manifest.name), false, "manifest name must not include Obsidian");
  assert.equal(/obsidian/i.test(manifest.id), false, "manifest id must not include obsidian");

  // versions.json matches manifest.json
  const versions = JSON.parse(fs.readFileSync(path.join(ROOT, "versions.json"), "utf8"));
  assert.equal(versions[manifest.version], manifest.minAppVersion);

  // Zero runtime npm dependencies
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined, "Plugin must have zero runtime npm dependencies");
});

test("Live HTTP 200 smoke test across all 5 *.monis.dpdns.org endpoints", async () => {
  const modes = ["whales", "disputes", "arb", "funding", "yield"];
  for (const mode of modes) {
    const res = await fetchFeed(mode, { limit: 3 }, PluginClass.DEFAULT_SETTINGS, {
      requestFn: ipv4RequestJson
    });
    assert.equal(res.status, 200, `${mode} expected HTTP 200, got ${res.status} (${res.error || ""})`);
    assert.equal(res.ok, true, `${mode} expected ok=true, got error: ${res.error}`);
    assert.ok(res.table.columns.length >= 5, `${mode} should have >=5 table columns`);
    const md = formatMarkdownTable(mode, res.table, { fetchedAt: res.fetchedAt });
    assert.ok(md.includes("### "), `${mode} Markdown snapshot should include heading`);
  }
});
