PulseWatch — Website Performance & Uptime Monitor

PulseWatch is a zero-backend, single-file synthetic latency and uptime observability dashboard built with vanilla JavaScript, Tailwind CSS, Chart.js, and an embedded SQLite database running directly in the browser via WebAssembly (sql.js).

Key Features

Real-Time Endpoint Probing: Supports both Live Browser Fetch (with automatic no-cors fallback for cross-origin endpoints) and Synthetic Edge Runner simulation modes.

Embedded SQLite Persistence (sql.js): All monitored endpoints and historical check telemetry are stored in an in-browser SQLite relational database (endpoints and check_logs tables), automatically persisted to localStorage.

Interactive Telemetry & KPIs:

Live Overall Uptime (%), Average & P95 Response Latency, Active Monitors, and Incident Alert counters.

Multi-series Chart.js real-time line chart plotting round-trip response times against a configurable Slow Threshold (ms) budget.

Incident & Alert Feed: Automatically logs threshold breaches (SLOW) and failed health checks (DOWN), complete with a one-click Test Latency Spike simulator.

Portable Data Exports:

Export .sqlite: Download the raw SQLite database file to inspect locally with DB Browser for SQLite or any SQLite CLI.

Export CSV: Export joined query results (check_logs + endpoints) directly to a timestamped CSV report.

Full Endpoint CRUD: Add, edit, or delete target endpoints with custom probe strategies directly from the UI.

Tech Stack

Layer

Technology

UI & Styling

HTML5, Tailwind CSS (CDN), Inter & JetBrains Mono fonts

Data Visualization

Chart.js v4.4.1

Embedded Database

sql.js v1.10.3 (SQLite compiled to WebAssembly)

Storage & Runtime

Vanilla ES6+ JavaScript, Fetch API, localStorage

Quick Start

Because PulseWatch is self-contained in a single HTML file with no build step or server dependencies, you can run it in seconds:

Option 1: Open Directly

Clone or download this repository:

git clone https://github.com/your-username/pulsewatch.git
cd pulsewatch


Open index.html (or index (3).html) directly in any modern browser.

Option 2: Serve Locally (Recommended)

Using any static file server avoids browser restrictions on local file origins:

# Using Python 3
python3 -m http.server 8080

# Or using Node.js (npx)
npx serve .


Then visit http://localhost:8080 in your browser.

Database Schema

PulseWatch initializes and queries two SQLite tables inside the browser:

CREATE TABLE IF NOT EXISTS endpoints (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  mode TEXT NOT NULL,
  color TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS check_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint_id TEXT NOT NULL,
  status_code INTEGER,
  latency_ms REAL NOT NULL,
  is_up INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_message TEXT,
  checked_at TEXT NOT NULL
);


Usage Guide

Auto-Refresh & Manual Checks: Toggle the Auto switch in the top header to probe targets every 10s, 30s, or 60s, or click Run Check Now for an immediate sweep.

Adjust Latency Budget: Update the Slow Threshold (ms) input (default 1500ms) to dynamically re-evaluate slow warnings and update the chart's threshold line.

Add Custom Targets: Click + Add Endpoint, enter a display name and target URL, and choose between:

Live Browser Fetch: Measures real browser fetch() round-trip latency.

Synthetic Edge Runner: Simulates realistic edge response times and occasional service degradation.

Simulate Incidents: Click Test Latency Spike above the monitors table to inject an artificial latency spike and verify alerting behavior.

Export or Reset: Use Export .sqlite or Export CSV in the header to back up your telemetry, or click Reset SQL DB to wipe localStorage and restore default endpoints.

Browser Limitations Note

When using Live Browser Fetch against third-party URLs that do not send permissive CORS headers (Access-Control-Allow-Origin), PulseWatch automatically falls back to mode: 'no-cors' to measure network round-trip timing. Note that opaque no-cors responses do not expose HTTP status codes to browser JavaScript.

License
This project is open source and available under the MIT License.
