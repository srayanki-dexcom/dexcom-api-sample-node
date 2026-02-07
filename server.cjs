/**
 * Dexcom API Sample App (Node + Express, CommonJS)
 * --------------------------------------------------------------
 * Features:
 *  - OAuth flow (/login, /callback), session storage, /me, /logout
 *  - Home page (/) with links to all routes
 *  - Health check (/health)
 *
 * EGVs (Estimated Glucose Values):
 *  - JSON (/egvs) with token auto-refresh and UTC date formatting
 *  - HTML table (/egvs.html) with toolbar (24h/48h/7d, Chart, JSON, CSV, Home)
 *  - Chart.js view (/egvs.chart) with glucose range bands + toolbar
 *  - CSV export (/egvs.csv) for downstream analysis
 *
 * Events (User-Entered):
 *  - JSON (/events) - carbs, insulin, exercise, health, bloodGlucose, notes
 *  - HTML table (/events.html)
 *
 * Alerts:
 *  - JSON (/alerts) - high, low, urgent low, etc.
 *  - HTML table (/alerts.html)
 *
 * Calibrations:
 *  - JSON (/calibrations)
 *  - HTML table (/calibrations.html)
 *
 * Devices:
 *  - JSON (/devices) - transmitter info, display devices
 *  - HTML table (/devices.html)
 *
 * Combined Chart (/combined.chart):
 *  - Fuses EGVs + Events + Alerts into single Chart.js visualization
 *  - Events distinguished by type (carbs, insulin, exercise, health, bloodGlucose, notes)
 *  - Glucose range bands (very high, high, target, low, very low)
 *  - Dynamic legend via Chart.js (shows only present data types)
 *
 * Notes:
 *  - Session MemoryStore is OK for local dev only; use a persistent store in production.
 *  - Keep CLIENT_SECRET and tokens server-side only.
 *  - Dexcom v3 requires startDate/endDate in "YYYY-MM-DDThh:mm:ss" (UTC), max 30-day window.
 */

/////////////////////////////
// Imports & dotenv
/////////////////////////////
const express = require("express");
const session = require("express-session");
const axios = require("axios");
const crypto = require("crypto");
const querystring = require("querystring");
require("dotenv").config();

/////////////////////////////
// Initialize Express & session
/////////////////////////////
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// MemoryStore is fine for local dev; do NOT use in production
app.use(
  session({
    secret: process.env.SESSION_SECRET || "change_me",
    resave: false,
    saveUninitialized: true,
    // cookie: { secure: true, sameSite: "lax" } // enable when behind HTTPS/proxy
  })
);

/////////////////////////////
// Dexcom environment helpers (v3)
/////////////////////////////
const env = (process.env.DEXCOM_ENV || "SANDBOX").toUpperCase();
const DEXCOM_BASE =
  env === "SANDBOX"
    ? "https://sandbox-api.dexcom.com"
    : env === "EU"
    ? "https://api.dexcom.eu"
    : env === "JP"
    ? "https://api.dexcom.jp"
    : "https://api.dexcom.com"; // US default

const CLIENT_ID = process.env.DEXCOM_CLIENT_ID;
const CLIENT_SECRET = process.env.DEXCOM_CLIENT_SECRET;
const REDIRECT_URI = process.env.DEXCOM_REDIRECT_URI;

if (!CLIENT_ID || !CLIENT_SECRET || !REDIRECT_URI) {
  console.warn(
    "[WARN] Missing OAuth env vars. Ensure DEXCOM_CLIENT_ID, DEXCOM_CLIENT_SECRET, DEXCOM_REDIRECT_URI are set in .env"
  );
}

/////////////////////////////
// Basic routes
/////////////////////////////
app.get("/health", (_req, res) => {
  const data = { status: "ok", time: new Date().toISOString() };
  res.type("html").send(`
    <style>
      .toolbar { margin-bottom: 12px; }
      .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
    </style>
    <div class="toolbar">
      <a href="/">Home</a>
    </div>
    <pre>${JSON.stringify(data, null, 2)}</pre>
  `);
});

app.get("/", (_req, res) => {
  res.type("html").send(`
    <h2>Dexcom API Sample App (Node, CommonJS)</h2>
    <ul>
      <li><a href="/login">Login</a> — start Dexcom OAuth</li>
      <li>&nbsp;</li>
      <li><a href="/egvs.chart">EGVs Chart</a> — Chart.js view (supports <code>?hours=...</code> & thresholds)</li>
      <li><a href="/combined.chart">Combined Chart</a> — EGVs + Events + Alerts fused</li>
      <li>&nbsp;</li>
      <li><a href="/egvs">EGVs</a> — last 24 hours (or add <code>?hours=...</code>)</li>
      <li><a href="/egvs.html">EGVs Table</a> — HTML view (supports <code>?hours=...</code>)</li>
      <li><a href="/egvs.csv">EGVs CSV</a> — CSV export (supports <code>?hours=...</code>)</li>
      <li>&nbsp;</li>
      <li><a href="/events">Events</a> — user-entered events (supports <code>?hours=...</code>)</li>
      <li><a href="/events.html">Events Table</a> — HTML view (supports <code>?hours=...</code>)</li>
      <li>&nbsp;</li>
      <li><a href="/alerts">Alerts</a> — alert events (supports <code>?hours=...</code>)</li>
      <li><a href="/alerts.html">Alerts Table</a> — HTML view (supports <code>?hours=...</code>)</li>
      <li>&nbsp;</li>
      <li><a href="/calibrations">Calibrations</a> — calibration entries (supports <code>?hours=...</code>)</li>
      <li><a href="/calibrations.html">Calibrations Table</a> — HTML view (supports <code>?hours=...</code>)</li>
      <li>&nbsp;</li>
      <li><a href="/devices">Devices</a> — device information</li>
      <li><a href="/devices.html">Devices Table</a> — HTML view</li>
      <li>&nbsp;</li>
      <li><a href="/me">Me</a> — inspect what's in session</li>
      <li><a href="/health">Health</a> — healthcheck</li>
      <li><a href="/logout">Logout</a> — clear session</li>
    </ul>
    <p>Server is up.</p>
    <pre>${JSON.stringify({ env, base: DEXCOM_BASE }, null, 2)}</pre>
  `);
});

/////////////////////////////
// OAuth: /login and /callback
/////////////////////////////
app.get("/login", (req, res) => {
  const state = crypto.randomBytes(16).toString("hex");
  req.session.oauth_state = state;

  const qs = querystring.stringify({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI, // MUST match exactly in Dexcom portal
    response_type: "code",
    scope: "offline_access",    // enables refresh token
    state
  });

  const authUrl = `${DEXCOM_BASE}/v3/oauth2/login?${qs}`;
  return res.redirect(authUrl);
});

app.get("/callback", async (req, res) => {
  const { code, state, error } = req.query;

  if (error) return res.status(400).send(`Authorization error: ${error}`);
  if (!code) return res.status(400).send("Missing ?code from Dexcom.");
  if (!req.session.oauth_state || state !== req.session.oauth_state) {
    return res.status(400).send("Invalid or missing OAuth state.");
  }

  try {
    const tokenUrl = `${DEXCOM_BASE}/v3/oauth2/token`;
    const body = new URLSearchParams({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: "authorization_code",
      code: code.toString(),
      redirect_uri: REDIRECT_URI
    });

    const tokenResp = await axios.post(tokenUrl, body.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: 10000
    });

    req.session.access_token = tokenResp.data.access_token;
    req.session.refresh_token = tokenResp.data.refresh_token;
    req.session.expires_in = tokenResp.data.expires_in; // seconds
    req.session.token_received_at = Date.now();
    req.session.oauth_state = undefined;

    return res.redirect("/me");
  } catch (e) {
    const detail = e?.response?.data || e.message;
    console.error("Token exchange failed:", detail);
    return res
      .status(500)
      .send("Token exchange failed. Verify redirect URI and code freshness. See server logs.");
  }
});

/////////////////////////////
// Dev helpers
/////////////////////////////
app.get("/me", (req, res) => {
  const { access_token, refresh_token, expires_in, token_received_at } = req.session || {};
  const data = {
    has_access_token: Boolean(access_token),
    has_refresh_token: Boolean(refresh_token),
    expires_in,
    token_age_seconds: token_received_at ? Math.round((Date.now() - token_received_at) / 1000) : null
  };
  res.type("html").send(`
    <style>
      .toolbar { margin-bottom: 12px; }
      .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
    </style>
    <div class="toolbar">
      <a href="/">Home</a>
    </div>
    <pre>${JSON.stringify(data, null, 2)}</pre>
  `);
});

app.get("/logout", (req, res) => {
  req.session.destroy(() => {
    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Logged Out</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            .toast {
              background: #198754;
              color: white;
              padding: 16px 24px;
              border-radius: 6px;
              display: inline-block;
              margin-bottom: 16px;
            }
            .toolbar a { text-decoration: none; color: #0a58ca; }
          </style>
        </head>
        <body>
          <div class="toast">✓ You have been logged out successfully.</div>
          <div class="toolbar">
            <a href="/">Return to Home</a>
          </div>
          <script>
            // Auto-redirect to home after 2 seconds
            setTimeout(() => window.location.href = "/", 2000);
          </script>
        </body>
      </html>
    `);
  });
});

/////////////////////////////
// Utilities: UTC formatter + token refresh + GET helper
/////////////////////////////
function formatUtcYyyyMMddThhmmss(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mm = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
}

// HTML escape to prevent XSS in rendered tables
function escHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isAccessTokenExpired(req, bufferSeconds = 60) {
  const { token_received_at, expires_in } = req.session || {};
  if (!token_received_at || !expires_in) return true;
  const ageSec = (Date.now() - token_received_at) / 1000;
  return ageSec >= (expires_in - bufferSeconds);
}

async function refreshAccessToken(req) {
  const refreshToken = req.session?.refresh_token;
  if (!refreshToken) throw new Error("No refresh token available; user must /login again.");

  const tokenUrl = `${DEXCOM_BASE}/v3/oauth2/token`;
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    grant_type: "refresh_token",
    refresh_token: refreshToken
  });

  const resp = await axios.post(tokenUrl, body.toString(), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 10000
  });

  req.session.access_token = resp.data.access_token;
  req.session.refresh_token = resp.data.refresh_token;
  req.session.expires_in = resp.data.expires_in;
  req.session.token_received_at = Date.now();
}

async function dexcomGet(req, path, queryParams = {}) {
  if (!req.session?.access_token) throw new Error("Not authorized. Please /login first.");

  if (isAccessTokenExpired(req)) {
    await refreshAccessToken(req);
  }

  const url = new URL(`${DEXCOM_BASE}${path}`);
  Object.entries(queryParams).forEach(([k, v]) => {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  });

  try {
    const resp = await axios.get(url.toString(), {
      headers: { Authorization: `Bearer ${req.session.access_token}` },
      timeout: 15000
    });
    return resp.data;
  } catch (e) {
    const status = e?.response?.status;
    if (status === 401) {
      await refreshAccessToken(req);
      const retry = await axios.get(url.toString(), {
        headers: { Authorization: `Bearer ${req.session.access_token}` },
        timeout: 15000
      });
      return retry.data;
    }
    throw e;
  }
}

/////////////////////////////
// /egvs (JSON; last 24h by default)
/////////////////////////////
app.get("/egvs", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30; // 30-day cap
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date(); // now (UTC)
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/egvs", { startDate, endDate });
    return res.json(data);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data;
    console.error("=== /egvs FAILED ===", status, payload || e.message);
    const msg = status === 401 ? "Unauthorized: please /login again." : "Failed to fetch EGVs. See server logs.";
    return res.status(status).send(msg);
  }
});

/////////////////////////////
// /egvs.html (HTML table; last 24h by default) + toolbar
/////////////////////////////
app.get("/egvs.html", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30;
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/egvs", { startDate, endDate });
    const records = Array.isArray(data?.records) ? data.records : [];

    const rows = records
      .map((r) => {
        const systemTime = escHtml(r.systemTime ?? "");
        const displayTime = escHtml(r.displayTime ?? "");
        const value = escHtml(r.realtimeValue ?? r.value ?? ""); // v3 commonly has realtimeValue; fallback to value
        const trend = escHtml(r.trend ?? "");
        const status = escHtml(r.status ?? "");
        return `
          <tr>
            <td style="white-space:nowrap;">${systemTime}</td>
            <td style="white-space:nowrap;">${displayTime}</td>
            <td style="text-align:right;">${value}</td>
            <td>${trend}</td>
            <td>${status}</td>
          </tr>
        `;
      })
      .join("");

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>EGVs (last ${hours}h)</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #ddd; padding: 8px; font-size: 14px; }
            th { background: #f7f7f7; text-align: left; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
            code { background: #f3f3f3; padding: 2px 4px; border-radius: 4px; }
          </style>
        </head>
        <body>
          <h2>EGVs (last ${hours} hours)</h2>
          <div class="toolbar">
            <a href="/egvs.html?hours=24">Last 24h</a>
            <a href="/egvs.html?hours=48">Last 48h</a>
            <a href="/egvs.html?hours=168">Last 7d</a>
            <a href="/egvs.chart?hours=${hours}">Chart</a>
            <a href="/egvs?hours=${hours}">JSON</a>
            <a href="/egvs.csv?hours=${hours}">CSV</a>
            <a href="/">Home</a>
          </div>
          <p>Window (UTC): <code>${startDate}</code> → <code>${endDate}</code></p>
          <table>
            <thead>
              <tr>
                <th>systemTime (UTC)</th>
                <th>displayTime (Local)</th>
                <th>EGV (mg/dL)</th>
                <th>Trend</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="5">No EGVs in this window</td></tr>`}
            </tbody>
          </table>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    console.error("=== /egvs.html FAILED ===", status, e?.response?.data || e.message);
    res.status(status).send("Failed to render EGVs. See server logs.");
  }
});

/////////////////////////////
// /egvs.csv (CSV export; last 24h by default)
/////////////////////////////
app.get("/egvs.csv", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30; // 30-day cap
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date(); // now UTC
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    // Fetch records from Dexcom
    const data = await dexcomGet(req, "/v3/users/self/egvs", { startDate, endDate });
    const records = Array.isArray(data?.records) ? data.records : [];

    const headers = [
      "recordId",
      "systemTime",
      "displayTime",
      "realtimeValue",
      "value",
      "smoothedValue",
      "trend",
      "trendRate",
      "unit",
      "rateUnit",
      "displayDevice",
      "displayApp",
      "transmitterGeneration",
      "transmitterId",
      "transmitterTicks"
    ];

    const esc = (v) => {
      if (v === null || v === undefined) return "";
      const s = String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    const lines = [];
    lines.push(headers.join(","));
    for (const r of records) {
      const row = [
        r.recordId,
        r.systemTime,
        r.displayTime,
        r.realtimeValue,
        r.value,
        r.smoothedValue,
        r.trend,
        r.trendRate,
        r.unit,
        r.rateUnit,
        r.displayDevice,
        r.displayApp,
        r.transmitterGeneration,
        r.transmitterId,
        r.transmitterTicks
      ].map(esc);
      lines.push(row.join(","));
    }

    const csv = lines.join("\n");

    // Provide a friendly filename (YYYYMMDDHH prefix)
    const fname = `egvs_${startDate.replace(/[:T-]/g, "").slice(0, 12)}_${endDate.replace(/[:T-]/g, "").slice(0, 12)}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
    return res.status(200).send(csv);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data || e.message;
    console.error("=== /egvs.csv FAILED ===", status, payload);
    res.status(status).send("Failed to export EGVs as CSV. See server logs.");
  }
});

/////////////////////////////
// /events (JSON; last 24h by default) - User-Entered Events
/////////////////////////////
app.get("/events", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30; // 30-day cap
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/events", { startDate, endDate });
    return res.json(data);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data;
    console.error("=== /events FAILED ===", status, payload || e.message);
    const msg = status === 401 ? "Unauthorized: please /login again." : "Failed to fetch events. See server logs.";
    return res.status(status).send(msg);
  }
});

/////////////////////////////
// /events.html (HTML table; last 24h by default) + toolbar
/////////////////////////////
app.get("/events.html", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30;
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/events", { startDate, endDate });
    const records = Array.isArray(data?.records) ? data.records : [];

    const rows = records
      .map((r) => {
        return `
          <tr>
            <td style="white-space:nowrap;">${escHtml(r.systemTime ?? "")}</td>
            <td style="white-space:nowrap;">${escHtml(r.displayTime ?? "")}</td>
            <td>${escHtml(r.eventType ?? "")}</td>
            <td>${escHtml(r.eventSubType ?? "")}</td>
            <td style="text-align:right;">${escHtml(r.value ?? "")}</td>
            <td>${escHtml(r.unit ?? "")}</td>
            <td>${escHtml(r.eventStatus ?? "")}</td>
          </tr>
        `;
      })
      .join("");

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Events (last ${hours}h)</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #ddd; padding: 8px; font-size: 14px; }
            th { background: #f7f7f7; text-align: left; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
            code { background: #f3f3f3; padding: 2px 4px; border-radius: 4px; }
          </style>
        </head>
        <body>
          <h2>Events (last ${hours} hours)</h2>
          <div class="toolbar">
            <a href="/events.html?hours=24">Last 24h</a>
            <a href="/events.html?hours=48">Last 48h</a>
            <a href="/events.html?hours=168">Last 7d</a>
            <a href="/events?hours=${hours}">JSON</a>
            <a href="/">Home</a>
          </div>
          <p>Window (UTC): <code>${startDate}</code> → <code>${endDate}</code></p>
          <table>
            <thead>
              <tr>
                <th>systemTime (UTC)</th>
                <th>displayTime (Local)</th>
                <th>Event Type</th>
                <th>Sub Type</th>
                <th>Value</th>
                <th>Unit</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="7">No events in this window</td></tr>`}
            </tbody>
          </table>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    console.error("=== /events.html FAILED ===", status, e?.response?.data || e.message);
    res.status(status).send("Failed to render events. See server logs.");
  }
});

/////////////////////////////
// /alerts (JSON; last 24h by default) - Alerts
/////////////////////////////
app.get("/alerts", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30; // 30-day cap
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/alerts", { startDate, endDate });
    return res.json(data);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data;
    console.error("=== /alerts FAILED ===", status, payload || e.message);
    const msg = status === 401 ? "Unauthorized: please /login again." : "Failed to fetch alerts. See server logs.";
    return res.status(status).send(msg);
  }
});

/////////////////////////////
// /alerts.html (HTML table; last 24h by default) + toolbar
/////////////////////////////
app.get("/alerts.html", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30;
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/alerts", { startDate, endDate });
    const records = Array.isArray(data?.records) ? data.records : [];

    const rows = records
      .map((r) => {
        return `
          <tr>
            <td style="white-space:nowrap;">${escHtml(r.systemTime ?? "")}</td>
            <td style="white-space:nowrap;">${escHtml(r.displayTime ?? "")}</td>
            <td>${escHtml(r.alertName ?? "")}</td>
            <td>${escHtml(r.alertState ?? "")}</td>
            <td>${escHtml(r.alertStatus ?? "")}</td>
          </tr>
        `;
      })
      .join("");

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Alerts (last ${hours}h)</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #ddd; padding: 8px; font-size: 14px; }
            th { background: #f7f7f7; text-align: left; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
            code { background: #f3f3f3; padding: 2px 4px; border-radius: 4px; }
          </style>
        </head>
        <body>
          <h2>Alerts (last ${hours} hours)</h2>
          <div class="toolbar">
            <a href="/alerts.html?hours=24">Last 24h</a>
            <a href="/alerts.html?hours=48">Last 48h</a>
            <a href="/alerts.html?hours=168">Last 7d</a>
            <a href="/alerts?hours=${hours}">JSON</a>
            <a href="/">Home</a>
          </div>
          <p>Window (UTC): <code>${startDate}</code> → <code>${endDate}</code></p>
          <table>
            <thead>
              <tr>
                <th>systemTime (UTC)</th>
                <th>displayTime (Local)</th>
                <th>Alert Name</th>
                <th>Alert State</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="5">No alerts in this window</td></tr>`}
            </tbody>
          </table>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    console.error("=== /alerts.html FAILED ===", status, e?.response?.data || e.message);
    res.status(status).send("Failed to render alerts. See server logs.");
  }
});

/////////////////////////////
// /calibrations (JSON; last 24h by default) - Calibration Entries
/////////////////////////////
app.get("/calibrations", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30; // 30-day cap
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/calibrations", { startDate, endDate });
    return res.json(data);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data;
    console.error("=== /calibrations FAILED ===", status, payload || e.message);
    const msg = status === 401 ? "Unauthorized: please /login again." : "Failed to fetch calibrations. See server logs.";
    return res.status(status).send(msg);
  }
});

/////////////////////////////
// /calibrations.html (HTML table; last 24h by default) + toolbar
/////////////////////////////
app.get("/calibrations.html", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30;
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);

    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/calibrations", { startDate, endDate });
    const records = Array.isArray(data?.records) ? data.records : [];

    const rows = records
      .map((r) => {
        return `
          <tr>
            <td style="white-space:nowrap;">${escHtml(r.systemTime ?? "")}</td>
            <td style="white-space:nowrap;">${escHtml(r.displayTime ?? "")}</td>
            <td style="text-align:right;">${escHtml(r.value ?? "")}</td>
            <td>${escHtml(r.unit ?? "")}</td>
          </tr>
        `;
      })
      .join("");

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Calibrations (last ${hours}h)</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #ddd; padding: 8px; font-size: 14px; }
            th { background: #f7f7f7; text-align: left; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
            code { background: #f3f3f3; padding: 2px 4px; border-radius: 4px; }
          </style>
        </head>
        <body>
          <h2>Calibrations (last ${hours} hours)</h2>
          <div class="toolbar">
            <a href="/calibrations.html?hours=24">Last 24h</a>
            <a href="/calibrations.html?hours=48">Last 48h</a>
            <a href="/calibrations.html?hours=168">Last 7d</a>
            <a href="/calibrations?hours=${hours}">JSON</a>
            <a href="/">Home</a>
          </div>
          <p>Window (UTC): <code>${startDate}</code> → <code>${endDate}</code></p>
          <table>
            <thead>
              <tr>
                <th>systemTime (UTC)</th>
                <th>displayTime (Local)</th>
                <th>Value</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="4">No calibrations in this window</td></tr>`}
            </tbody>
          </table>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    console.error("=== /calibrations.html FAILED ===", status, e?.response?.data || e.message);
    res.status(status).send("Failed to render calibrations. See server logs.");
  }
});

/////////////////////////////
// /devices (JSON) - Device Information
/////////////////////////////
app.get("/devices", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const data = await dexcomGet(req, "/v3/users/self/devices");
    return res.json(data);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data;
    console.error("=== /devices FAILED ===", status, payload || e.message);
    const msg = status === 401 ? "Unauthorized: please /login again." : "Failed to fetch devices. See server logs.";
    return res.status(status).send(msg);
  }
});

/////////////////////////////
// /devices.html (HTML table) + toolbar
/////////////////////////////
app.get("/devices.html", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const data = await dexcomGet(req, "/v3/users/self/devices");
    const records = Array.isArray(data?.records) ? data.records : [];

    const rows = records
      .map((r) => {
        return `
          <tr>
            <td>${escHtml(r.transmitterGeneration ?? "")}</td>
            <td>${escHtml(r.transmitterId ?? "")}</td>
            <td>${escHtml(r.displayDevice ?? "")}</td>
            <td>${escHtml(r.displayApp ?? "")}</td>
            <td style="white-space:nowrap;">${escHtml(r.lastUploadDate ?? "")}</td>
            <td>${escHtml(r.alertScheduleList ? JSON.stringify(r.alertScheduleList) : "")}</td>
          </tr>
        `;
      })
      .join("");

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Devices</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #ddd; padding: 8px; font-size: 14px; }
            th { background: #f7f7f7; text-align: left; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
          </style>
        </head>
        <body>
          <h2>Devices</h2>
          <div class="toolbar">
            <a href="/devices">JSON</a>
            <a href="/">Home</a>
          </div>
          <table>
            <thead>
              <tr>
                <th>Transmitter Generation</th>
                <th>Transmitter ID</th>
                <th>Display Device</th>
                <th>Display App</th>
                <th>Last Upload Date</th>
                <th>Alert Schedules</th>
              </tr>
            </thead>
            <tbody>
              ${rows || `<tr><td colspan="6">No devices found</td></tr>`}
            </tbody>
          </table>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    console.error("=== /devices.html FAILED ===", status, e?.response?.data || e.message);
    res.status(status).send("Failed to render devices. See server logs.");
  }
});

/////////////////////////////
// /egvs.chart (Chart.js + background bands; last 24h default) + toolbar
/////////////////////////////
app.get("/egvs.chart", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30;
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    // Thresholds with sensible defaults; allow override via query params
    const qNum = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const veryLow  = qNum(req.query.veryLow, 54);
    const low      = qNum(req.query.low, 70);
    const high     = qNum(req.query.high, 180);
    const veryHigh = qNum(req.query.veryHigh, 250);
    const yMin     = qNum(req.query.yMin, 40);
    const yMax     = qNum(req.query.yMax, 300);

    // Validate ascending order
    const sorted = [yMin, veryLow, low, high, veryHigh, yMax].slice().sort((a,b)=>a-b);
    const validOrder =
      sorted[0] === yMin && sorted[1] === veryLow && sorted[2] === low &&
      sorted[3] === high && sorted[4] === veryHigh && sorted[5] === yMax;
    if (!validOrder) {
      return res.status(400).send("Invalid thresholds: expected yMin ≤ veryLow ≤ low ≤ high ≤ veryHigh ≤ yMax");
    }

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);
    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    const data = await dexcomGet(req, "/v3/users/self/egvs", { startDate, endDate });
    const records = Array.isArray(data?.records) ? data.records : [];

    // Build raw points on the server; client will sanitize/sort again
    const points = records
      .map((r) => {
        const x = r.systemTime || r.displayTime; // prefer systemTime (UTC)
        const y = r.realtimeValue ?? r.value ?? r.smoothedValue ?? null;
        return x && (y != null) ? { x, y } : null;
      })
      .filter(Boolean);

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>EGVs Chart (last ${hours}h)</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
            #wrap { max-width: 1100px; }
            #chart-wrap { background: #fff; border: 1px solid #e6e6e6; padding: 16px; border-radius: 6px; height: 420px; }
            code { background: #f3f3f3; padding: 2px 4px; border-radius: 4px; }
            .legend { margin-top: 8px; font-size: 13px; color: #333; }
            .chip { display:inline-block; width:10px; height:10px; border-radius:2px; margin-right:6px; vertical-align:middle; }
          </style>
        </head>
        <body>
          <div id="wrap">
            <h2>EGVs Chart (last ${hours} hours)</h2>
            <div class="toolbar">
              <a href="/egvs.chart?hours=24">Last 24h</a>
              <a href="/egvs.chart?hours=48">Last 48h</a>
              <a href="/egvs.chart?hours=168">Last 7d</a>
              <a href="/egvs.html?hours=${hours}">Table</a>
              <a href="/egvs?hours=${hours}">JSON</a>
              <a href="/egvs.csv?hours=${hours}">CSV</a>
              <a href="/">Home</a>
            </div>
            <p>Window (UTC): <code>${startDate}</code> → <code>${endDate}</code></p>
            <div id="chart-wrap">
              <canvas id="egvChart"></canvas>
              <p id="emptyMsg" style="display:none;">No EGVs in this window.</p>
            </div>
            <div class="legend">
              <span class="chip" style="background:rgba(220,53,69,0.10)"></span>Very High ≥ ${veryHigh} mg/dL &nbsp;|&nbsp;
              <span class="chip" style="background:rgba(255,193,7,0.12)"></span>High ${high}-${veryHigh} mg/dL &nbsp;|&nbsp;
              <span class="chip" style="background:rgba(25,135,84,0.10)"></span>Target ${low}-${high} mg/dL &nbsp;|&nbsp;
              <span class="chip" style="background:rgba(255,193,7,0.12)"></span>Low ${veryLow}-${low} mg/dL &nbsp;|&nbsp;
              <span class="chip" style="background:rgba(220,53,69,0.10)"></span>Very Low ≤ ${veryLow} mg/dL
            </div>
          </div>

          <!-- Chart.js and date adapter via CDN -->
          <script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
          <script src="https://cdn.jsdelivr.net/npm/date-fns@2"></script>
          <script src="https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3"></script>

          <script>
            (function(){
              // Points injected from server
              const raw = ${JSON.stringify(points)};

              // Prepare points and sort by time (ascending)
              const dataPoints = (raw || [])
                .map(pt => {
                  const x = pt?.x || pt?.systemTime || pt?.displayTime;
                  const y = pt?.y ?? pt?.realtimeValue ?? pt?.value ?? pt?.smoothedValue ?? null;
                  return (x && y != null) ? { x, y } : null;
                })
                .filter(Boolean)
                .sort((a, b) => new Date(a.x) - new Date(b.x));

              if (!dataPoints.length) {
                const empty = document.getElementById('emptyMsg');
                if (empty) empty.style.display = 'block';
                const wrap = document.getElementById('chart-wrap');
                if (wrap) wrap.style.display = 'none';
                return;
              }

              // Background bands plugin
              const rangeBandsPlugin = {
                id: 'rangeBands',
                beforeDatasetsDraw(chart) {
                  const { ctx, chartArea, scales } = chart;
                  if (!chartArea) return;
                  const y = scales.y;
                  const x0 = chartArea.left;
                  const width = chartArea.right - chartArea.left;

                  const thresholds = {
                    veryLow:  ${veryLow},
                    low:      ${low},
                    high:     ${high},
                    veryHigh: ${veryHigh},
                    yMin:     ${yMin},
                    yMax:     ${yMax}
                  };

                  const toPx = (val) => y.getPixelForValue(val);
                  const bands = [
                    { from: thresholds.yMax,    to: thresholds.veryHigh, color: 'rgba(220,53,69,0.10)' }, // Very High
                    { from: thresholds.veryHigh, to: thresholds.high,    color: 'rgba(255,193,7,0.12)' }, // High
                    { from: thresholds.high,     to: thresholds.low,     color: 'rgba(25,135,84,0.10)' }, // Target
                    { from: thresholds.low,      to: thresholds.veryLow, color: 'rgba(255,193,7,0.12)' }, // Low
                    { from: thresholds.veryLow,  to: thresholds.yMin,    color: 'rgba(220,53,69,0.10)' }  // Very Low
                  ];

                  ctx.save();
                  bands.forEach(({from, to, color}) => {
                    const y1 = toPx(from);
                    const y2 = toPx(to);
                    const top = Math.min(y1, y2);
                    const height = Math.abs(y2 - y1);
                    ctx.fillStyle = color;
                    ctx.fillRect(x0, top, width, height);
                  });
                  ctx.restore();
                }
              };

              const ctx = document.getElementById('egvChart').getContext('2d');
              new Chart(ctx, {
                type: 'line',
                data: {
                  datasets: [{
                    label: 'EGV (mg/dL)',
                    data: dataPoints,                                   // [{ x, y }]
                    parsing: { xAxisKey: 'x', yAxisKey: 'y' },          // explicit key mapping
                    borderColor: '#0d6efd',
                    backgroundColor: 'rgba(13,110,253,0.12)',
                    pointRadius: 0,
                    borderWidth: 2,
                    spanGaps: true,
                    fill: false,                                        // bands provide background
                    tension: 0.25
                  }]
                },
                options: {
                  responsive: true,
                  maintainAspectRatio: false,
                  interaction: { mode: 'nearest', intersect: false },
                  scales: {
                    x: {
                      type: 'time',
                      time: { tooltipFormat: 'PPpp' },
                      ticks: { autoSkip: true, maxRotation: 0 }
                    },
                    y: {
                      title: { display: true, text: 'mg/dL' },
                      min: ${yMin},
                      max: ${yMax},
                      ticks: { stepSize: 20 },
                      grid: { color: 'rgba(0,0,0,0.05)' }
                    }
                  },
                  plugins: {
                    legend: {
                      display: true,
                      position: 'bottom',
                      labels: {
                        usePointStyle: true,
                        pointStyle: 'circle'
                      }
                    },
                    tooltip: {
                      callbacks: {
                        label: (ctx) => ' EGV: ' + (ctx.parsed.y ?? '—') + ' mg/dL'
                      }
                    }
                  }
                },
                plugins: [rangeBandsPlugin]
              });
            })();
          </script>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data || e.message;
    console.error("=== /egvs.chart FAILED ===", status, payload);
    res.status(status).send("Failed to render EGV chart. See server logs.");
  }
});

/////////////////////////////
// /combined.chart (Fused chart: EGVs + Events + Calibrations + Alerts)
/////////////////////////////
app.get("/combined.chart", async (req, res) => {
  try {
    if (!req.session?.access_token) return res.redirect("/login");

    const maxHours = 24 * 30;
    const hoursRaw = Number(req.query.hours);
    const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? Math.min(hoursRaw, maxHours) : 24;

    // Thresholds with sensible defaults
    const qNum = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const veryLow  = qNum(req.query.veryLow, 54);
    const low      = qNum(req.query.low, 70);
    const high     = qNum(req.query.high, 180);
    const veryHigh = qNum(req.query.veryHigh, 250);
    const yMin     = qNum(req.query.yMin, 40);
    const yMax     = qNum(req.query.yMax, 300);

    // Validate ascending order
    const sorted = [yMin, veryLow, low, high, veryHigh, yMax].slice().sort((a,b)=>a-b);
    const validOrder =
      sorted[0] === yMin && sorted[1] === veryLow && sorted[2] === low &&
      sorted[3] === high && sorted[4] === veryHigh && sorted[5] === yMax;
    if (!validOrder) {
      return res.status(400).send("Invalid thresholds: expected yMin ≤ veryLow ≤ low ≤ high ≤ veryHigh ≤ yMax");
    }

    const endDateObj = new Date();
    const startDateObj = new Date(endDateObj.getTime() - hours * 60 * 60 * 1000);
    const startDate = formatUtcYyyyMMddThhmmss(startDateObj);
    const endDate = formatUtcYyyyMMddThhmmss(endDateObj);

    // Fetch all data sources in parallel
    const [egvsData, eventsData, alertsData] = await Promise.all([
      dexcomGet(req, "/v3/users/self/egvs", { startDate, endDate }),
      dexcomGet(req, "/v3/users/self/events", { startDate, endDate }),
      dexcomGet(req, "/v3/users/self/alerts", { startDate, endDate })
    ]);

    // Process EGVs for main line chart
    const egvRecords = Array.isArray(egvsData?.records) ? egvsData.records : [];
    const egvPoints = egvRecords
      .map((r) => {
        const x = r.systemTime || r.displayTime;
        const y = r.realtimeValue ?? r.value ?? r.smoothedValue ?? null;
        return x && (y != null) ? { x, y } : null;
      })
      .filter(Boolean);

    // Process Events (meals, exercise, etc.) - plot at y position based on event type
    const eventRecords = Array.isArray(eventsData?.records) ? eventsData.records : [];
    const eventPoints = eventRecords
      .map((r) => {
        const x = r.systemTime || r.displayTime;
        const eventType = r.eventType || r.eventSubType || "event";
        const value = r.value || "";
        const unit = r.unit || "";
        return x ? { x, eventType, value, unit, label: `${eventType}${value ? ': ' + value + ' ' + unit : ''}` } : null;
      })
      .filter(Boolean);

    // Process Alerts
    const alertRecords = Array.isArray(alertsData?.records) ? alertsData.records : [];
    const alertPoints = alertRecords
      .map((r) => {
        const x = r.systemTime || r.displayTime;
        const alertName = r.alertName || r.alertState || "alert";
        return x ? { x, alertName, label: alertName } : null;
      })
      .filter(Boolean);

    res.type("html").send(`
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Combined Chart (last ${hours}h)</title>
          <style>
            body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 24px; }
            .toolbar { margin-bottom: 12px; }
            .toolbar a { margin-right: 12px; text-decoration: none; color: #0a58ca; }
            #wrap { max-width: 1200px; }
            #chart-wrap { background: #fff; border: 1px solid #e6e6e6; padding: 16px; border-radius: 6px; height: 500px; }
            code { background: #f3f3f3; padding: 2px 4px; border-radius: 4px; }
            .legend { margin-top: 12px; font-size: 13px; color: #333; }
            .legend-row { margin-bottom: 6px; }
            .chip { display:inline-block; width:12px; height:12px; border-radius:2px; margin-right:6px; vertical-align:middle; }
            .stats { margin-top: 12px; font-size: 13px; color: #666; }
          </style>
        </head>
        <body>
          <div id="wrap">
            <h2>Combined Chart (last ${hours} hours)</h2>
            <div class="toolbar">
              <a href="/combined.chart?hours=24">Last 24h</a>
              <a href="/combined.chart?hours=48">Last 48h</a>
              <a href="/combined.chart?hours=168">Last 7d</a>
              <a href="/egvs.chart?hours=${hours}">EGVs Only</a>
              <a href="/egvs.html?hours=${hours}">Table</a>
              <a href="/">Home</a>
            </div>
            <p>Window (UTC): <code>${startDate}</code> → <code>${endDate}</code></p>
            <div class="stats">
              Data points: EGVs: ${egvPoints.length} | Events: ${eventPoints.length} | Alerts: ${alertPoints.length}
            </div>
            <div id="chart-wrap">
              <canvas id="combinedChart"></canvas>
              <p id="emptyMsg" style="display:none;">No data in this window.</p>
            </div>
            <div class="legend">
              <div class="legend-row">
                <strong>Glucose Ranges:</strong>
                <span class="chip" style="background:rgba(220,53,69,0.25)"></span>Very High ≥ ${veryHigh}
                <span class="chip" style="background:rgba(255,193,7,0.25)"></span>High ${high}-${veryHigh}
                <span class="chip" style="background:rgba(25,135,84,0.25)"></span>Target ${low}-${high}
                <span class="chip" style="background:rgba(255,193,7,0.25)"></span>Low ${veryLow}-${low}
                <span class="chip" style="background:rgba(220,53,69,0.25)"></span>Very Low ≤ ${veryLow}
              </div>
            </div>
          </div>

          <script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
          <script src="https://cdn.jsdelivr.net/npm/date-fns@2"></script>
          <script src="https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3"></script>

          <script>
            (function(){
              const egvPoints = ${JSON.stringify(egvPoints)};
              const eventPoints = ${JSON.stringify(eventPoints)};
              const alertPoints = ${JSON.stringify(alertPoints)};

              // Sort EGV points
              const sortedEgvs = egvPoints
                .filter(p => p && p.x && p.y != null)
                .sort((a, b) => new Date(a.x) - new Date(b.x));

              if (!sortedEgvs.length && !eventPoints.length && !alertPoints.length) {
                document.getElementById('emptyMsg').style.display = 'block';
                document.getElementById('chart-wrap').querySelector('canvas').style.display = 'none';
                return;
              }

              // Helper to find closest EGV value for a given time (for y positioning)
              function findClosestEgvY(timeStr, defaultY) {
                if (!sortedEgvs.length) return defaultY;
                const targetTime = new Date(timeStr).getTime();
                let closest = sortedEgvs[0];
                let minDiff = Math.abs(new Date(closest.x).getTime() - targetTime);
                for (const pt of sortedEgvs) {
                  const diff = Math.abs(new Date(pt.x).getTime() - targetTime);
                  if (diff < minDiff) {
                    minDiff = diff;
                    closest = pt;
                  }
                }
                return closest.y;
              }

              // Process event points by type - position at closest EGV y value
              const eventTypeConfig = {
                carbs: { color: '#ff6b00', shape: 'circle', label: 'Carbs' },
                insulin: { color: '#0dcaf0', shape: 'rectRot', label: 'Insulin' },
                exercise: { color: '#198754', shape: 'rect', label: 'Exercise' },
                health: { color: '#6f42c1', shape: 'star', label: 'Health' },
                bloodglucose: { color: '#e83e8c', shape: 'triangle', label: 'Blood Glucose' },
                notes: { color: '#fd7e14', shape: 'crossRot', label: 'Notes' },
                other: { color: '#6c757d', shape: 'circle', label: 'Other Events' }
              };

              // Group events by type
              const eventsByType = {};
              eventPoints.forEach(p => {
                const type = (p.eventType || '').toLowerCase();
                let category = 'other';
                if (type.includes('carb')) category = 'carbs';
                else if (type.includes('insulin')) category = 'insulin';
                else if (type.includes('exercise')) category = 'exercise';
                else if (type.includes('health')) category = 'health';
                else if (type.includes('bloodglucose') || type === 'bloodglucose') category = 'bloodglucose';
                else if (type.includes('note')) category = 'notes';
                
                if (!eventsByType[category]) eventsByType[category] = [];
                eventsByType[category].push({
                  x: p.x,
                  y: findClosestEgvY(p.x, ${(yMin + yMax) / 2}),
                  label: p.label
                });
              });

              // Create datasets for each event type
              const eventDatasets = Object.entries(eventsByType).map(([type, points]) => {
                const config = eventTypeConfig[type] || eventTypeConfig.other;
                return {
                  label: config.label,
                  data: points,
                  parsing: { xAxisKey: 'x', yAxisKey: 'y' },
                  type: 'scatter',
                  backgroundColor: config.color,
                  borderColor: config.color,
                  pointRadius: 8,
                  pointStyle: config.shape,
                  order: 1
                };
              });

              // Process alert points - position at closest EGV y value (like events)
              const alertDataset = alertPoints.map(p => ({
                x: p.x,
                y: findClosestEgvY(p.x, ${(yMin + yMax) / 2}),
                label: p.label
              }));

              // Background bands plugin
              const rangeBandsPlugin = {
                id: 'rangeBands',
                beforeDatasetsDraw(chart) {
                  const { ctx, chartArea, scales } = chart;
                  if (!chartArea) return;
                  const y = scales.y;
                  const x0 = chartArea.left;
                  const width = chartArea.right - chartArea.left;

                  const thresholds = {
                    veryLow: ${veryLow}, low: ${low}, high: ${high}, veryHigh: ${veryHigh}, yMin: ${yMin}, yMax: ${yMax}
                  };

                  const toPx = (val) => y.getPixelForValue(val);
                  const bands = [
                    { from: thresholds.yMax, to: thresholds.veryHigh, color: 'rgba(220,53,69,0.10)' },
                    { from: thresholds.veryHigh, to: thresholds.high, color: 'rgba(255,193,7,0.12)' },
                    { from: thresholds.high, to: thresholds.low, color: 'rgba(25,135,84,0.10)' },
                    { from: thresholds.low, to: thresholds.veryLow, color: 'rgba(255,193,7,0.12)' },
                    { from: thresholds.veryLow, to: thresholds.yMin, color: 'rgba(220,53,69,0.10)' }
                  ];

                  ctx.save();
                  bands.forEach(({from, to, color}) => {
                    const y1 = toPx(from);
                    const y2 = toPx(to);
                    ctx.fillStyle = color;
                    ctx.fillRect(x0, Math.min(y1, y2), width, Math.abs(y2 - y1));
                  });
                  ctx.restore();
                }
              };

              const ctx = document.getElementById('combinedChart').getContext('2d');
              new Chart(ctx, {
                type: 'line',
                data: {
                  datasets: [
                    {
                      label: 'EGV (mg/dL)',
                      data: sortedEgvs,
                      parsing: { xAxisKey: 'x', yAxisKey: 'y' },
                      borderColor: '#0d6efd',
                      backgroundColor: 'rgba(13,110,253,0.1)',
                      pointRadius: 0,
                      borderWidth: 2,
                      tension: 0.25,
                      fill: false,
                      order: 2
                    },
                    ...eventDatasets,
                    {
                      label: 'Alerts',
                      data: alertDataset,
                      parsing: { xAxisKey: 'x', yAxisKey: 'y' },
                      type: 'scatter',
                      backgroundColor: '#dc3545',
                      borderColor: '#dc3545',
                      pointRadius: 8,
                      pointStyle: 'triangle',
                      order: 0
                    }
                  ]
                },
                options: {
                  responsive: true,
                  maintainAspectRatio: false,
                  interaction: { mode: 'nearest', intersect: false },
                  scales: {
                    x: {
                      type: 'time',
                      time: { tooltipFormat: 'PPpp' },
                      ticks: { autoSkip: true, maxRotation: 0 }
                    },
                    y: {
                      title: { display: true, text: 'mg/dL' },
                      min: ${yMin},
                      max: ${yMax},
                      ticks: { stepSize: 20 },
                      grid: { color: 'rgba(0,0,0,0.05)' }
                    }
                  },
                  plugins: {
                    legend: {
                      display: true,
                      position: 'bottom',
                      labels: {
                        usePointStyle: true,
                        pointStyle: 'circle'
                      }
                    },
                    tooltip: {
                      callbacks: {
                        label: function(ctx) {
                          const datasetLabel = ctx.dataset.label || '';
                          const raw = ctx.raw;
                          if (raw?.label) {
                            return datasetLabel + ': ' + raw.label;
                          }
                          if (datasetLabel === 'EGV (mg/dL)') {
                            return ' EGV: ' + (ctx.parsed.y ?? '—') + ' mg/dL';
                          }
                          return datasetLabel + ': ' + (ctx.parsed.y ?? '—');
                        }
                      }
                    }
                  }
                },
                plugins: [rangeBandsPlugin]
              });
            })();
          </script>
        </body>
      </html>
    `);
  } catch (e) {
    const status = e?.response?.status || 500;
    const payload = e?.response?.data || e.message;
    console.error("=== /combined.chart FAILED ===", status, payload);
    res.status(status).send("Failed to render combined chart. See server logs.");
  }
});

/////////////////////////////
// Start server
/////////////////////////////
app.listen(PORT, () => {
  console.log(`Server running: http://localhost:${PORT}`);
  console.log(`Dexcom env: ${env}  Base: ${DEXCOM_BASE}`);
});
