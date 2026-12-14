const path = require("path");
const { spawn } = require("child_process");

const SERVER_DIR = path.resolve(__dirname, "..");
const PORT = 8096;
const BASE = `http://127.0.0.1:${PORT}`;

async function waitForServer(timeoutMs = 10000) {
  const s = Date.now();
  while (Date.now() - s < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/`);
      if (r.status === 200) return Date.now() - s;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Server did not start");
}

function startServer() {
  return spawn(process.execPath, ["index.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function benchEndpoint(label, urlPath, concurrency, totalRequests) {
  const times = [];
  let errors = 0;
  let nextIdx = 0;
  const tStart = Date.now();

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= totalRequests) break;
      const t0 = performance.now();
      try {
        const res = await fetch(`${BASE}${urlPath}`);
        await res.text();
        if (!res.ok) errors++;
      } catch (_) {
        errors++;
      }
      times.push(performance.now() - t0);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsedSec = (Date.now() - tStart) / 1000;
  times.sort((a, b) => a - b);
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  return {
    label,
    samples: totalRequests,
    concurrency,
    avgMs: Math.round(avg),
    minMs: Math.round(times[0]),
    maxMs: Math.round(times[times.length - 1]),
    p95Ms: Math.round(p95),
    errPct: ((errors / totalRequests) * 100).toFixed(1) + "%",
    rps: (totalRequests / elapsedSec).toFixed(1),
  };
}

async function main() {
  let child = startServer();
  try {
    const bootMs = await waitForServer();
    console.log("Initial boot time (ms):", bootMs);

    const endpoints = [
      ["GET / (Healthcheck)", "/"],
      ["GET /api/thuc-don/danh-muc", "/api/thuc-don/danh-muc"],
      ["GET /api/thuc-don/mon-an?page=1&limit=12", "/api/thuc-don/mon-an?page=1&limit=12"],
      ["GET /api/dat-ban/bang-gia", "/api/dat-ban/bang-gia"],
      ["GET /api/dat-ban/ban-trong?ngay=2026-12-28&suat=1830", "/api/dat-ban/ban-trong?ngay=2026-12-28&suat=1830"],
      ["GET /api/chi-nhanh", "/api/chi-nhanh"],
    ];

    const summary = [];
    for (const [label, urlPath] of endpoints) {
      const s = await benchEndpoint(label, urlPath, 10, 30);
      summary.push(s);
    }
    console.log("BENCHMARK:", JSON.stringify(summary, null, 2));

    // Recovery test: kill server -> verify connection fails -> restart -> measure recovery time & verify DB query works
    child.kill();
    await new Promise((r) => setTimeout(r, 400));
    let downConfirmed = false;
    try {
      await fetch(`${BASE}/api/dat-ban/bang-gia`);
    } catch (_) {
      downConfirmed = true;
    }

    const tRestart = Date.now();
    child = startServer();
    await waitForServer();
    const afterRes = await fetch(`${BASE}/api/dat-ban/bang-gia`);
    const afterData = await afterRes.json();
    const recoveryMs = Date.now() - tRestart;
    console.log("RECOVERY:", JSON.stringify({ downConfirmed, recoveryMs, restoredOk: afterRes.ok && Boolean(afterData.table) }));
  } finally {
    if (child && !child.killed) child.kill();
  }
}

main();
