const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const SERVER_DIR = path.resolve(__dirname, "..");
process.chdir(SERVER_DIR);
const { pool } = require(path.join(SERVER_DIR, "db.js"));

const TEST_PORT = 8097;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const RUN_ID = Date.now().toString().slice(-6);
const TEST_PHONE = `0975${RUN_ID}`;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
  console.log("  ✅", msg);
}

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/`);
      if (r.status === 200) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Server failed to start");
}

async function main() {
  const cvDir = path.join(SERVER_DIR, "storage", "cv");
  const cvBefore = new Set(fs.existsSync(cvDir) ? fs.readdirSync(cvDir) : []);

  const child = spawn(process.execPath, ["index.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(TEST_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let orderId = null;
  let appId = null;
  let validCvPath = null;

  try {
    await waitForServer();

    // 1. GET /api/thuc-don/combo
    const rc = await (await fetch(`${BASE}/api/thuc-don/combo`)).json();
    assert(rc.ok && rc.combos.length === 3 && rc.combos.every((c) => c.items.length === 3), `GET /api/thuc-don/combo returns 3 combos with 3 items each`);

    // 2. POST /api/don-hang with combo-an-y
    const ordRes = await fetch(`${BASE}/api/don-hang`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        isPickup: true,
        receiver: { name: "Test Combo", phone: TEST_PHONE },
        payMethod: "cod",
        items: [{ id: "combo-an-y", combo: true, qty: 1 }],
      }),
    });
    const ordData = await ordRes.json();
    assert(ordRes.status === 201 && ordData.ok && ordData.order.total === 299000, `POST /api/don-hang with combo-an-y succeeded (total=299000)`);
    orderId = ordData.order.orderId;
    const dbOi = await pool.query("SELECT combo_id, unit_price::int FROM order_items WHERE order_id = $1", [orderId]);
    assert(dbOi.rowCount === 1 && dbOi.rows[0].combo_id === "combo-an-y" && dbOi.rows[0].unit_price === 299000, `DB order_items recorded combo_id='combo-an-y', price=299000`);

    // 3. POST /api/tuyen-dung/ung-tuyen duplicate check leaves NO orphan PDF
    const jobs = await (await fetch(`${BASE}/api/tuyen-dung`)).json();
    const jobId = jobs.jobs[0].id;
    const makeForm = () => {
      const fd = new FormData();
      fd.append("jobId", jobId);
      fd.append("name", "Test Orphan");
      fd.append("phone", TEST_PHONE);
      fd.append("email", `test.${RUN_ID}@fiabesco.test`);
      fd.append("cv", new Blob([Buffer.from("%PDF-1.4\n%%EOF\n")], { type: "application/pdf" }), "cv.pdf");
      return fd;
    };
    const a1 = await fetch(`${BASE}/api/tuyen-dung/ung-tuyen`, { method: "POST", body: makeForm() });
    const d1 = await a1.json();
    assert(a1.status === 201 && d1.ok, `First CV upload succeeded (id=${d1.applicationId})`);
    appId = d1.applicationId;
    const dbApp = await pool.query("SELECT cv_file_url FROM job_applications WHERE application_id = $1", [appId]);
    validCvPath = path.join(SERVER_DIR, dbApp.rows[0].cv_file_url);
    const countAfter1 = fs.readdirSync(cvDir).length;

    const a2 = await fetch(`${BASE}/api/tuyen-dung/ung-tuyen`, { method: "POST", body: makeForm() });
    const d2 = await a2.json();
    assert(a2.status === 409 && d2.code === "ALREADY_APPLIED", `Duplicate CV rejected with 409 ALREADY_APPLIED`);
    // Wait briefly for async unlink
    await new Promise((r) => setTimeout(r, 200));
    const countAfter2 = fs.readdirSync(cvDir).length;
    assert(countAfter2 === countAfter1, `No orphan PDF left on disk (files before=${countAfter1}, after dup=${countAfter2})`);

    console.log("\n🎉 ALL FIX VERIFICATIONS PASSED!");
  } finally {
    child.kill();
    if (orderId) {
      await pool.query("DELETE FROM order_items WHERE order_id = $1", [orderId]);
      await pool.query("DELETE FROM orders WHERE order_id = $1", [orderId]);
    }
    if (appId) {
      await pool.query("DELETE FROM job_applications WHERE application_id = $1", [appId]);
    }
    if (validCvPath && fs.existsSync(validCvPath)) fs.unlinkSync(validCvPath);
    if (fs.existsSync(cvDir)) {
      for (const f of fs.readdirSync(cvDir)) {
        if (!cvBefore.has(f)) fs.unlinkSync(path.join(cvDir, f));
      }
    }
    await pool.end();
  }
}

main().catch((e) => {
  console.error("❌ FAIL:", e.message);
  process.exit(1);
});
