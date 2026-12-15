const path = require("path");
const { spawn } = require("child_process");

const SERVER_DIR = path.resolve(__dirname, "..");
const TEST_PORT = 8099;
const BASE = `http://127.0.0.1:${TEST_PORT}`;

async function post(url, body, headers = {}) {
  const res = await fetch(`${BASE}${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function get(url, headers = {}) {
  const res = await fetch(`${BASE}${url}`, { headers });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForServer(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await get("/");
      if (r.status === 200) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Server did not start in time");
}

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
  console.log("  ✅", msg);
}

async function main() {
  process.chdir(SERVER_DIR);
  // Query DB first to find a real phone with orders (if any)
  const { pool } = require(path.join(SERVER_DIR, "db.js"));
  const ordSample = await pool.query(
    "SELECT receiver_phone, order_code, status, is_paid, eta_at FROM orders ORDER BY placed_at DESC LIMIT 3",
  );
  const resSample = await pool.query(
    "SELECT customer_phone, booking_code, status FROM reservations ORDER BY start_at DESC LIMIT 3",
  );
  console.log("DB sample orders:", ordSample.rows);
  console.log("DB sample reservations:", resSample.rows);
  await pool.end();

  const realOrderPhone = ordSample.rows[0]?.receiver_phone || "0901234567";

  const child = spawn(process.execPath, ["index.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(TEST_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  child.stdout.on("data", (d) => (logs += d.toString()));
  child.stderr.on("data", (d) => (logs += d.toString()));

  try {
    await waitForServer();
    console.log("Server booted on port", TEST_PORT);

    // 1. Test COOLDOWN (gửi OTP 2 lần liên tiếp trong 60s)
    console.log("\n[Test 1] COOLDOWN 60s");
    const phone1 = "0911000001";
    const s1 = await post("/api/tra-cuu/otp", { phone: phone1 });
    assert(s1.status === 200 && s1.data.ok === true && /^\d{6}$/.test(s1.data.devCode), "Send #1 returns ok + devCode");
    const s2 = await post("/api/tra-cuu/otp", { phone: phone1 });
    assert(s2.status === 200 && s2.data.ok === false && s2.data.code === "COOLDOWN" && s2.data.waitSec > 0, `Send #2 blocked with COOLDOWN (waitSec=${s2.data.waitSec})`);

    // 2. Test 5 wrong attempts -> LOCKED 15 minutes
    console.log("\n[Test 2] 5 wrong OTP attempts -> LOCKED");
    const wrongCode = s1.data.devCode === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      const w = await post("/api/tra-cuu/otp/xac-minh", { phone: phone1, code: wrongCode });
      assert(w.data.ok === false && w.data.code === "WRONG" && w.data.left === 5 - i, `Wrong #${i} returns WRONG (left=${w.data.left})`);
    }
    const w5 = await post("/api/tra-cuu/otp/xac-minh", { phone: phone1, code: wrongCode });
    assert(w5.data.ok === false && w5.data.code === "LOCKED" && w5.data.retryAt > Date.now() + 14 * 60e3, "Wrong #5 returns LOCKED (~15 min)");
    const afterLock = await post("/api/tra-cuu/otp", { phone: phone1 });
    assert(afterLock.data.ok === false && afterLock.data.code === "LOCKED", "Send OTP while locked returns LOCKED");

    // 3. Test valid OTP -> verify -> GET /api/tra-cuu/lich-su with real order phone
    console.log("\n[Test 3] Valid OTP & Lookup History for", realOrderPhone);
    const s3 = await post("/api/tra-cuu/otp", { phone: realOrderPhone });
    assert(s3.data.ok === true && s3.data.devCode, "Send OTP for real phone OK");
    const v3 = await post("/api/tra-cuu/otp/xac-minh", { phone: realOrderPhone, code: s3.data.devCode });
    assert(v3.data.ok === true && typeof v3.data.token === "string" && v3.data.expiresAt > Date.now(), "Verify OTP returns token + expiresAt");

    const hist = await get("/api/tra-cuu/lich-su", {
      Authorization: `Bearer ${v3.data.token}`,
    });
    assert(hist.status === 200 && Array.isArray(hist.data.bookings) && Array.isArray(hist.data.orders), `History returns bookings(${hist.data.bookings?.length}) & orders(${hist.data.orders?.length})`);
    if (hist.data.orders.length > 0) {
      const o = hist.data.orders[0];
      console.log("  Sample mapped order:", JSON.stringify(o, null, 2));
      assert("receiver" in o && "paid" in o && "eta" in o && Array.isArray(o.items), "Order contains receiver, paid, eta, items");
      if (o.items.length > 0) {
        assert("img" in o.items[0] && "name" in o.items[0] && "qty" in o.items[0] && "price" in o.items[0], "Order item contains img, name, qty, price");
      }
    }

    // 4. Test ALLOW_MEMBER_BYPASS=true ("Dùng số của tôi")
    console.log("\n[Test 4] Member bypass (ALLOW_MEMBER_BYPASS=true)");
    const memHist = await get("/api/tra-cuu/lich-su", {
      Authorization: "Bearer member",
      "X-Lookup-Phone": realOrderPhone,
    });
    assert(memHist.status === 200 && Array.isArray(memHist.data.orders), "Member bypass works when ALLOW_MEMBER_BYPASS=true");

    // 5. Test IP Rate Limit (HTTP 429 RATE_LIMITED) using X-Forwarded-For (verifies trust proxy!)
    console.log("\n[Test 5] IP Rate Limit (HTTP 429 RATE_LIMITED) via trust proxy");
    let got429 = false;
    for (let i = 1; i <= 16; i++) {
      const p = `09880000${String(i).padStart(2, "0")}`;
      const r = await post("/api/tra-cuu/otp", { phone: p }, { "X-Forwarded-For": "203.0.113.55" });
      if (r.status === 429 && r.data.code === "RATE_LIMITED") {
        got429 = true;
        console.log(`  ✅ Hit HTTP 429 RATE_LIMITED at request #${i}:`, r.data.message);
        break;
      }
    }
    assert(got429, "IP rate limit triggered HTTP 429 RATE_LIMITED with trust proxy");

    console.log("\n🎉 ALL TESTS PASSED!");
  } catch (err) {
    console.error("\n❌ TEST FAILED:", err.message);
    console.error("--- Server logs ---\n" + logs);
    process.exitCode = 1;
  } finally {
    child.kill();
  }
}

main();
