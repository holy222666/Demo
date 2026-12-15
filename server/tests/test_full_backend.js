const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const SERVER_DIR = path.resolve(__dirname, "..");
process.chdir(SERVER_DIR);

const { pool } = require(path.join(SERVER_DIR, "db.js"));
const TEST_PORT = 8098;
const BASE = `http://127.0.0.1:${TEST_PORT}`;

const RUN_ID = Date.now().toString().slice(-6);
const TEST_PHONE = `0977${RUN_ID}`;
const TEST_PHONE_LOCK = `0978${RUN_ID}`;
const TEST_EMAIL = `e2e.${RUN_ID}@fiabesco.test`;
const TEST_DATE = "2026-12-28"; // > 24h in future (local date is 2026-12-14)
const TEST_DATE_2 = "2026-12-29";

const results = [];
const cleanup = {
  userIds: [],
  phones: [TEST_PHONE, TEST_PHONE_LOCK],
  emails: [TEST_EMAIL],
  bookingCodes: [],
  orderCodes: [],
  contactIds: [],
  applicationIds: [],
  cvFiles: [],
};

async function req(method, url, { body, headers = {}, isForm = false } = {}) {
  const finalHeaders = { ...headers };
  if (!isForm && body !== undefined) {
    finalHeaders["Content-Type"] = "application/json";
  }
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function test(moduleName, name, fn) {
  const cvDir = path.join(SERVER_DIR, "storage", "cv");
  const cvFilesBefore = new Set(fs.existsSync(cvDir) ? fs.readdirSync(cvDir) : []);

  try {
    const detail = await fn();
    results.push({ module: moduleName, name, ok: true, detail: detail || "" });
    console.log(`  ✅ [${moduleName}] ${name}${detail ? " — " + detail : ""}`);
  } catch (err) {
    results.push({ module: moduleName, name, ok: false, detail: err.message });
    console.error(`  ❌ [${moduleName}] ${name} — ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function waitForServer(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const cvDir = path.join(SERVER_DIR, "storage", "cv");
  const cvFilesBefore = new Set(fs.existsSync(cvDir) ? fs.readdirSync(cvDir) : []);

  try {
      const r = await req("GET", "/");
      if (r.status === 200) return;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("Server did not start in time");
}

async function main() {
  const child = spawn(process.execPath, ["index.js"], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(TEST_PORT), NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverLogs = "";
  child.stdout.on("data", (d) => (serverLogs += d.toString()));
  child.stderr.on("data", (d) => (serverLogs += d.toString()));

  // Shared state across tests
  let userToken = null;
  let adminToken = null;
  let testUserId = null;
  let validWardId = null;
  let validCouponCode = null;
  let validJobId = null;
  let firstBlogId = null;
  let firstBookingCode = null;
  let secondBookingCode = null;
  let completedBookingCode = null;
  let orderCode1 = null;
  let orderCode2 = null;

  const cvDir = path.join(SERVER_DIR, "storage", "cv");
  const cvFilesBefore = new Set(fs.existsSync(cvDir) ? fs.readdirSync(cvDir) : []);

  try {
    await waitForServer();
    console.log(`🚀 Test server running at ${BASE}\n`);

    /* ================================================================
       1. THỰC ĐƠN (thucDon.js)
       ================================================================ */
    await test("Thực đơn", "GET /api/thuc-don/danh-muc khớp DB categories & dishes", async () => {
      const r = await req("GET", "/api/thuc-don/danh-muc");
      assert(r.status === 200 && r.data.ok, `HTTP ${r.status}`);
      const dbCat = await pool.query("SELECT COUNT(*)::int AS c FROM categories");
      const dbDish = await pool.query("SELECT COUNT(*)::int AS c FROM dishes");
      assert(r.data.categories.length === dbCat.rows[0].c, `Category count mismatch: API=${r.data.categories.length} DB=${dbCat.rows[0].c}`);
      assert(r.data.totalCount === dbDish.rows[0].c, `Dish count mismatch: API=${r.data.totalCount} DB=${dbDish.rows[0].c}`);
      return `${r.data.categories.length} danh mục, ${r.data.totalCount} món`;
    });

    await test("Thực đơn", "GET /api/thuc-don/mon-an lọc danh mục, tìm không dấu & phân trang", async () => {
      const r1 = await req("GET", "/api/thuc-don/mon-an?cat=mi-y&sort=asc&page=1&limit=6");
      assert(r1.status === 200 && r1.data.ok && r1.data.items.length > 0, "Empty mi-y list");
      for (let i = 1; i < r1.data.items.length; i++) {
        assert(r1.data.items[i].price >= r1.data.items[i - 1].price, "Not sorted ascending");
      }
      const r2 = await req("GET", "/api/thuc-don/mon-an?q=mi y&veg=true");
      assert(r2.status === 200 && r2.data.ok, "Search unaccent failed");
      assert(r2.data.items.every((x) => x.veg === true), "veg filter broken");
      return `mi-y=${r1.data.total}, tìm "mi y"+veg=${r2.data.total}`;
    });

    await test("Thực đơn", "GET /api/thuc-don/mon-an/:id & /combo (kiểm tra bảng combos trong DB)", async () => {
      const r = await req("GET", "/api/thuc-don/mon-an/burrata");
      assert(r.status === 200 && r.data.ok && r.data.dish.id === "burrata", "Burrata detail failed");
      const r404 = await req("GET", "/api/thuc-don/mon-an/mon-khong-ton-tai-xyz");
      assert(r404.status === 404 && r404.data.code === "DISH_NOT_FOUND", "Expected 404 for unknown dish");
      const rc = await req("GET", "/api/thuc-don/combo");
      assert(rc.status === 200 && rc.data.ok && Array.isArray(rc.data.combos), `Combos HTTP error: ${rc.status}`);
      const dbComboCnt = (await pool.query("SELECT COUNT(*)::int AS c FROM combos WHERE is_active = TRUE")).rows[0].c;
      assert(rc.data.combos.length === dbComboCnt, "API combos count != DB combos count");
      assert(dbComboCnt > 0, "CẢNH BÁO DB: bảng combos trong Supabase đang TRỐNG (0 dòng) — đặt combo từ FE sẽ lỗi COMBO_UNAVAILABLE");
      return `burrata sizes=${r.data.dish.sizes.length}, toppings=${r.data.dish.toppings.length}, combos=${rc.data.combos.length}`;
    });

    /* ================================================================
       2. ĐỊA CHỈ & KHUYẾN MÃI (diaChi.js, khuyenMai.js)
       ================================================================ */
    await test("Địa chỉ", "GET /api/dia-chi/tinh, /khu-vuc, /phuong-xa", async () => {
      const p = await req("GET", "/api/dia-chi/tinh");
      const a = await req("GET", "/api/dia-chi/khu-vuc?provinceId=HCM");
      const w = await req("GET", "/api/dia-chi/phuong-xa?provinceId=HCM");
      assert(p.status === 200 && p.data.provinces.length > 0, "No provinces");
      assert(a.status === 200 && a.data.areas.length > 0, "No areas");
      assert(w.status === 200 && w.data.wards.length > 0, "No wards");
      const inZoneWard = w.data.wards.find((x) => x.inDeliveryZone !== false);
      assert(inZoneWard, "No in-delivery-zone ward found");
      validWardId = inZoneWard.id;
      return `tỉnh=${p.data.provinces.length}, khuVuc=${a.data.areas.length}, phuong=${w.data.wards.length}`;
    });

    await test("Khuyến mãi", "GET /api/khuyen-mai & POST /api/khuyen-mai/kiem-tra", async () => {
      const r = await req("GET", "/api/khuyen-mai");
      assert(r.status === 200 && r.data.ok, "Failed list coupons");
      const shipCoupon = r.data.coupons.find((c) => String(c.channel || "").includes("ship"));
      if (shipCoupon) {
        validCouponCode = shipCoupon.code;
        const chk = await req("POST", "/api/khuyen-mai/kiem-tra", {
          body: {
            code: validCouponCode,
            subtotal: Math.max(500000, shipCoupon.minOrder || 0),
            mode: "ship",
          },
        });
        assert(chk.status === 200 && chk.data.ok, `Valid coupon check failed: ${JSON.stringify(chk.data)}`);
      }
      const bad = await req("POST", "/api/khuyen-mai/kiem-tra", { body: { code: "MAKHONGTONTAI", subtotal: 500000, mode: "ship" } });
      assert(bad.status === 200 && bad.data.ok === false && bad.data.code === "COUPON_NOT_FOUND", "Invalid coupon check failed");
      return `activeCoupons=${r.data.coupons.length}, tested=${validCouponCode || "none"}`;
    });

    /* ================================================================
       3. XÁC THỰC & TÀI KHOẢN (auth.js)
       ================================================================ */
    let registerOtp = null;
    await test("Auth", "POST /api/auth/dang-ky tạo OTP trong bảng otp_verifications", async () => {
      const r = await req("POST", "/api/auth/dang-ky", {
        body: {
          name: "Nguyễn Kiểm Thử",
          email: TEST_EMAIL,
          phone: TEST_PHONE,
          password: "Password123",
          acceptTerms: true,
        },
      });
      assert(r.status === 200 && r.data.ok && /^\d{6}$/.test(r.data.devCode), `Register failed: ${JSON.stringify(r.data)}`);
      registerOtp = r.data.devCode;
      const dbOtp = await pool.query(
        "SELECT otp_code, purpose, is_used FROM otp_verifications WHERE target = $1 AND purpose = 'REGISTER' ORDER BY created_at DESC LIMIT 1",
        [TEST_PHONE]
      );
      assert(dbOtp.rowCount === 1 && dbOtp.rows[0].otp_code === registerOtp && dbOtp.rows[0].is_used === false, "OTP not saved properly in DB");
      return `target=${TEST_PHONE}, OTP stored in DB`;
    });

    await test("Auth", "POST /api/auth/otp/xac-minh (REGISTER) tạo users + point_logs (+100 điểm)", async () => {
      const r = await req("POST", "/api/auth/otp/xac-minh", {
        body: {
          target: TEST_PHONE,
          purpose: "REGISTER",
          code: registerOtp,
        },
      });
      assert(r.status === 201 && r.data.ok && r.data.token && r.data.user?.userId, `Verify register failed: ${JSON.stringify(r.data)}`);
      userToken = r.data.token;
      testUserId = r.data.user.userId;
      cleanup.userIds.push(testUserId);

      const dbU = await pool.query("SELECT user_id, full_name, phone, email, points, tier_id, is_verified FROM users WHERE user_id = $1", [testUserId]);
      assert(dbU.rowCount === 1 && dbU.rows[0].points === 100 && dbU.rows[0].is_verified === true, "User row mismatch in DB");

      const dbLog = await pool.query("SELECT points_delta, ref_type FROM point_logs WHERE user_id = $1 AND ref_type = 'WELCOME'", [testUserId]);
      assert(dbLog.rowCount === 1 && dbLog.rows[0].points_delta === 100, "Welcome point_logs row missing");

      const dbOtp = await pool.query("SELECT is_used FROM otp_verifications WHERE target = $1 AND purpose = 'REGISTER' ORDER BY created_at DESC LIMIT 1", [TEST_PHONE]);
      assert(dbOtp.rows[0].is_used === true, "OTP not marked is_used=TRUE");
      return `user_id=${testUserId}, points=100, WELCOME log OK`;
    });

    await test("Auth", "POST /api/auth/dang-nhap sai mật khẩu tăng failed_login_attempts & đúng mật khẩu reset về 0", async () => {
      const bad = await req("POST", "/api/auth/dang-nhap", { body: { identifier: TEST_EMAIL, password: "WrongPassword1" } });
      assert(bad.status === 401 && bad.data.code === "WRONG_PASSWORD", `Expected WRONG_PASSWORD, got ${JSON.stringify(bad.data)}`);
      const dbFail = await pool.query("SELECT failed_login_attempts FROM users WHERE user_id = $1", [testUserId]);
      assert(dbFail.rows[0].failed_login_attempts === 1, "failed_login_attempts not incremented");

      const ok = await req("POST", "/api/auth/dang-nhap", { body: { identifier: TEST_PHONE, password: "Password123" } });
      assert(ok.status === 200 && ok.data.ok && ok.data.token, "Valid login failed");
      userToken = ok.data.token;
      const dbReset = await pool.query("SELECT failed_login_attempts FROM users WHERE user_id = $1", [testUserId]);
      assert(dbReset.rows[0].failed_login_attempts === 0, "failed_login_attempts not reset to 0");
      return "failed_login_attempts 0→1→0 verified in DB";
    });

    await test("Auth", "Quên mật khẩu: OTP (RESET_PASSWORD) → đặt lại mật khẩu → đăng nhập mật khẩu mới", async () => {
      const s = await req("POST", "/api/auth/otp/gui", { body: { target: TEST_EMAIL, purpose: "RESET_PASSWORD" } });
      assert(s.status === 200 && s.data.ok && s.data.devCode, `Send reset OTP failed: ${JSON.stringify(s.data)}`);
      const v = await req("POST", "/api/auth/otp/xac-minh", { body: { target: s.data.target, purpose: "RESET_PASSWORD", code: s.data.devCode } });
      assert(v.status === 200 && v.data.ok && v.data.resetToken, `Verify reset OTP failed: ${JSON.stringify(v.data)}`);
      const rst = await req("POST", "/api/auth/quen-mat-khau", { body: { resetToken: v.data.resetToken, newPassword: "NewPassword123" } });
      assert(rst.status === 200 && rst.data.ok, `Reset pw failed: ${JSON.stringify(rst.data)}`);
      const loginNew = await req("POST", "/api/auth/dang-nhap", { body: { identifier: TEST_EMAIL, password: "NewPassword123" } });
      assert(loginNew.status === 200 && loginNew.data.ok, "Login with new password failed");
      userToken = loginNew.data.token;
      return "RESET_PASSWORD + login OK";
    });

    /* ================================================================
       4. THÀNH VIÊN (thanhVien.js)
       ================================================================ */
    const authHdr = () => ({ Authorization: `Bearer ${userToken}` });

    await test("Thành viên", "GET/PUT /api/thanh-vien/ho-so & PUT /mat-khau cập nhật bảng users", async () => {
      const p = await req("GET", "/api/thanh-vien/ho-so", { headers: authHdr() });
      assert(p.status === 200 && p.data.ok && p.data.user.userId === testUserId, "Get profile failed");

      const u = await req("PUT", "/api/thanh-vien/ho-so", {
        headers: authHdr(),
        body: { name: "Nguyễn Kiểm Thử Updated", dob: "2000-05-15" },
      });
      assert(u.status === 200 && u.data.ok && u.data.requireOtp === false, `Update profile failed: ${JSON.stringify(u.data)}`);
      const dbU = await pool.query("SELECT full_name, dob::text AS dob FROM users WHERE user_id = $1", [testUserId]);
      assert(dbU.rows[0].full_name === "Nguyễn Kiểm Thử Updated" && dbU.rows[0].dob === "2000-05-15", "Profile DB update mismatch");

      const pw = await req("PUT", "/api/thanh-vien/mat-khau", {
        headers: authHdr(),
        body: { currentPassword: "NewPassword123", newPassword: "FinalPassword1" },
      });
      assert(pw.status === 200 && pw.data.ok, `Change pw failed: ${JSON.stringify(pw.data)}`);
      return "full_name, dob, password_hash updated in DB";
    });

    await test("Thành viên", "GET /the & POST /doi-diem trừ điểm users + tạo user_vouchers & point_logs", async () => {
      const card = await req("GET", "/api/thanh-vien/the", { headers: authHdr() });
      assert(card.status === 200 && card.data.ok && card.data.rewards.length > 0, "Get card failed");
      const cheapest = card.data.rewards[0];
      // Grant enough points for test
      await pool.query("UPDATE users SET points = $1 WHERE user_id = $2", [cheapest.points_cost + 50, testUserId]);

      const red = await req("POST", "/api/thanh-vien/doi-diem", {
        headers: authHdr(),
        body: { rewardId: cheapest.reward_id },
      });
      assert(red.status === 201 && red.data.ok && red.data.points === 50, `Redeem failed: ${JSON.stringify(red.data)}`);
      const vCode = red.data.voucher.voucher_code;
      const dbV = await pool.query("SELECT voucher_code, is_used FROM user_vouchers WHERE user_id = $1 AND voucher_code = $2", [testUserId, vCode]);
      assert(dbV.rowCount === 1 && dbV.rows[0].is_used === false, "user_vouchers row not created");
      const dbLog = await pool.query("SELECT points_delta FROM point_logs WHERE user_id = $1 AND ref_type = 'REDEEM' AND ref_code = $2", [testUserId, vCode]);
      assert(dbLog.rowCount === 1 && dbLog.rows[0].points_delta === -cheapest.points_cost, "REDEEM point_logs mismatch");
      const dbPts = await pool.query("SELECT points FROM users WHERE user_id = $1", [testUserId]);
      assert(dbPts.rows[0].points === 50, "users.points not deducted");
      return `voucher=${vCode}, points deducted=${cheapest.points_cost}`;
    });

    await test("Thành viên", "Yêu thích món, lưu việc làm, lưu mã khuyến mãi ghi & xóa đúng DB", async () => {
      // Favorite dish
      const f1 = await req("POST", "/api/thanh-vien/yeu-thich/burrata", { headers: authHdr() });
      assert(f1.status === 200 && f1.data.ok, "Add fav failed");
      let dbF = await pool.query("SELECT 1 FROM favorite_dishes WHERE user_id = $1 AND dish_id = 'burrata'", [testUserId]);
      assert(dbF.rowCount === 1, "favorite_dishes insert missing");
      const f2 = await req("DELETE", "/api/thanh-vien/yeu-thich/burrata", { headers: authHdr() });
      assert(f2.status === 200 && f2.data.ok, "Del fav failed");
      dbF = await pool.query("SELECT 1 FROM favorite_dishes WHERE user_id = $1 AND dish_id = 'burrata'", [testUserId]);
      assert(dbF.rowCount === 0, "favorite_dishes delete missing");

      // Saved coupon
      if (validCouponCode) {
        const c1 = await req("POST", `/api/khuyen-mai/luu/${validCouponCode}`, { headers: authHdr() });
        assert(c1.status === 200 && c1.data.saved === true, "Save coupon failed");
        let dbC = await pool.query("SELECT 1 FROM user_saved_coupons WHERE user_id = $1 AND coupon_code = $2", [testUserId, validCouponCode]);
        assert(dbC.rowCount === 1, "user_saved_coupons insert missing");
        const c2 = await req("POST", `/api/khuyen-mai/luu/${validCouponCode}`, { headers: authHdr() });
        assert(c2.status === 200 && c2.data.saved === false, "Unsave coupon failed");
        dbC = await pool.query("SELECT 1 FROM user_saved_coupons WHERE user_id = $1 AND coupon_code = $2", [testUserId, validCouponCode]);
        assert(dbC.rowCount === 0, "user_saved_coupons delete missing");
      }

      // Saved job
      const jobsRes = await req("GET", "/api/tuyen-dung");
      assert(jobsRes.status === 200 && jobsRes.data.jobs.length > 0, "No open jobs");
      validJobId = jobsRes.data.jobs[0].id;
      const j1 = await req("POST", `/api/thanh-vien/viec-lam/${validJobId}`, { headers: authHdr() });
      assert(j1.status === 200 && j1.data.ok, "Save job failed");
      let dbJ = await pool.query("SELECT 1 FROM saved_jobs WHERE user_id = $1 AND job_id = $2", [testUserId, validJobId]);
      assert(dbJ.rowCount === 1, "saved_jobs insert missing");
      await req("DELETE", `/api/thanh-vien/viec-lam/${validJobId}`, { headers: authHdr() });
      dbJ = await pool.query("SELECT 1 FROM saved_jobs WHERE user_id = $1 AND job_id = $2", [testUserId, validJobId]);
      assert(dbJ.rowCount === 0, "saved_jobs delete missing");
      return "favorite_dishes, user_saved_coupons, saved_jobs CRUD OK";
    });

    /* ================================================================
       5. GIỎ HÀNG (gioHang.js)
       ================================================================ */
    await test("Giỏ hàng", "CRUD & đồng bộ /api/gio-hang ghi chuẩn bảng cart_items", async () => {
      const a1 = await req("POST", "/api/gio-hang", { headers: authHdr(), body: { dishId: "burrata", quantity: 1 } });
      assert(a1.status === 201 && a1.data.ok, `Cart add failed: ${JSON.stringify(a1.data)}`);
      // Add same dish again -> should merge quantity = 2
      const a2 = await req("POST", "/api/gio-hang", { headers: authHdr(), body: { dishId: "burrata", quantity: 1 } });
      assert(a2.status === 201 && a2.data.item.quantity === 2, `Cart merge failed: qty=${a2.data.item?.quantity}`);
      const itemId = a2.data.item.cart_item_id;

      // Update qty = 3
      const u = await req("PUT", `/api/gio-hang/${itemId}`, { headers: authHdr(), body: { quantity: 3 } });
      assert(u.status === 200 && u.data.item.quantity === 3, "Cart update failed");

      // Sync local item
      const sy = await req("POST", "/api/gio-hang/dong-bo", {
        headers: authHdr(),
        body: { items: [{ id: "lasagna", qty: 1, opt: "Phần tiêu chuẩn" }] },
      });
      assert(sy.status === 200 && sy.data.items.length === 2, `Cart sync count mismatch: ${sy.data.items?.length}`);

      const dbCart = await pool.query("SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY cart_item_id", [testUserId]);
      assert(dbCart.rowCount === 2 && dbCart.rows[0].quantity === 3, "cart_items DB mismatch");

      await req("DELETE", `/api/gio-hang/${itemId}`, { headers: authHdr() });
      await req("DELETE", "/api/gio-hang", { headers: authHdr() });
      const dbEmpty = await pool.query("SELECT COUNT(*)::int AS c FROM cart_items WHERE user_id = $1", [testUserId]);
      assert(dbEmpty.rows[0].c === 0, "cart_items not cleared");
      return "add, merge, update, sync, delete verified in cart_items";
    });

    /* ================================================================
       6. ĐẶT BÀN & ĐẶT CỌC (datBan.js, datBanBoSung.js, datCoc.js)
       ================================================================ */
    await test("Đặt bàn", "GET /bang-gia, /suat, /ban-trong khớp dữ liệu DB", async () => {
      const pr = await req("GET", "/api/dat-ban/bang-gia");
      assert(pr.status === 200 && pr.data.table && pr.data.pkg, "bang-gia failed");
      const sl = await req("GET", `/api/dat-ban/suat?ngay=${TEST_DATE}&so_khach=4`);
      assert(sl.status === 200 && Array.isArray(sl.data) && sl.data.length === 6, "suat should return 6 slots");
      const tb = await req("GET", `/api/dat-ban/ban-trong?ngay=${TEST_DATE}&suat=1830&so_khach=4`);
      assert(tb.status === 200 && Object.keys(tb.data).length === 62, `ban-trong expected 62 tables, got ${Object.keys(tb.data).length}`);
      return `6 suất, 62 bàn`;
    });

    await test("Đặt bàn", "POST /api/dat-ban giữ bàn 5p + chống đặt trùng 2 người cùng lúc (TABLE_TAKEN)", async () => {
      const payload = {
        date: TEST_DATE,
        slotId: "1830",
        guests: 4,
        tableId: "T-03",
        packageId: "sinh_nhat",
        customer: { name: "Nguyễn Kiểm Thử", phone: TEST_PHONE, note: "Test E2E" },
      };
      // Fire 2 simultaneous requests for the exact same table + date + slot!
      const [r1, r2] = await Promise.all([
        req("POST", "/api/dat-ban", { headers: authHdr(), body: payload }),
        req("POST", "/api/dat-ban", { headers: authHdr(), body: payload }),
      ]);
      const wins = [r1, r2].filter((x) => x.status === 201 && x.data.ok);
      const taken = [r1, r2].filter((x) => x.data.ok === false && x.data.code === "TABLE_TAKEN");
      assert(wins.length === 1 && taken.length === 1, `Concurrency test failed: r1=${JSON.stringify(r1.data)}, r2=${JSON.stringify(r2.data)}`);

      firstBookingCode = wins[0].data.bookingId;
      cleanup.bookingCodes.push(firstBookingCode);

      const dbRes = await pool.query(
        "SELECT booking_code, user_id, status, table_fee::int, package_fee::int, total_amount::int, deposit_amount::int, hold_expires_at FROM reservations WHERE booking_code = $1",
        [firstBookingCode]
      );
      assert(dbRes.rowCount === 1, "Reservation not in DB");
      const row = dbRes.rows[0];
      assert(row.user_id === testUserId, `Expected user_id=${testUserId}, got ${row.user_id}`);
      assert(row.status === "holding", `Expected holding, got ${row.status}`);
      assert(row.total_amount === row.table_fee + row.package_fee, "Server total_amount formula mismatch");
      assert(row.deposit_amount === Math.round(row.total_amount * 0.5), "Server deposit 50% mismatch");
      assert(row.hold_expires_at && new Date(row.hold_expires_at) > new Date(), "hold_expires_at invalid");

      // Check table shows as booked
      const mapCheck = await req("GET", `/api/dat-ban/ban-trong?ngay=${TEST_DATE}&suat=1830&so_khach=4`);
      assert(mapCheck.data["T-03"] === "booked", "T-03 should show as booked");
      return `1 thắng (${firstBookingCode}, user_id=${row.user_id}, cọc=${row.deposit_amount}), 1 nhận TABLE_TAKEN`;
    });

    await test("Đặt bàn", "GET/PATCH /:bookingId & POST /:bookingId/huy-giu nhả bàn lại", async () => {
      const det = await req("GET", `/api/dat-ban/${firstBookingCode}`);
      assert(det.status === 200 && det.data.ok && det.data.tableId === "T-03", "Get booking detail failed");

      const pat = await req("PATCH", `/api/dat-ban/${firstBookingCode}`, {
        body: { customer: { name: "Nguyễn Kiểm Thử Sửa", phone: TEST_PHONE, note: "Đổi ghi chú" } },
      });
      assert(pat.status === 200 && pat.data.ok, "Patch booking customer failed");
      const dbPat = await pool.query("SELECT customer_name, customer_note FROM reservations WHERE booking_code = $1", [firstBookingCode]);
      assert(dbPat.rows[0].customer_name === "Nguyễn Kiểm Thử Sửa" && dbPat.rows[0].customer_note === "Đổi ghi chú", "Patch not saved in DB");

      // Create a 2nd holding booking on T-04 and release hold
      const b2 = await req("POST", "/api/dat-ban", {
        headers: authHdr(),
        body: { date: TEST_DATE, slotId: "1830", guests: 2, tableId: "T-04", packageId: "mac_dinh", customer: { name: "Test Hold", phone: TEST_PHONE } },
      });
      assert(b2.status === 201 && b2.data.ok, "Create 2nd booking failed");
      secondBookingCode = b2.data.bookingId;
      cleanup.bookingCodes.push(secondBookingCode);

      const rel = await req("POST", `/api/dat-ban/${secondBookingCode}/huy-giu`);
      assert(rel.status === 200 && rel.data.ok, "huy-giu failed");
      const dbRel = await pool.query("SELECT status FROM reservations WHERE booking_code = $1", [secondBookingCode]);
      assert(dbRel.rows[0].status === "expired", "huy-giu did not set status='expired'");
      const mapCheck = await req("GET", `/api/dat-ban/ban-trong?ngay=${TEST_DATE}&suat=1830&so_khach=2`);
      assert(mapCheck.data["T-04"] === "available", "T-04 should be available after huy-giu");
      return `PATCH OK, huy-giu (${secondBookingCode}) → expired & T-04 available`;
    });

    await test("Đặt cọc", "GET /tai-khoan, POST /bao-da-chuyen (pending), POST /xac-nhan-sandbox (confirmed)", async () => {
      const bank = await req("GET", "/api/dat-coc/tai-khoan");
      assert(bank.status === 200 && bank.data.ok && bank.data.accountNo, "Bank account missing");

      const rep = await req("POST", `/api/dat-coc/${firstBookingCode}/bao-da-chuyen`, { body: { method: "bank", wallet: "vietqr" } });
      assert(rep.status === 200 && rep.data.ok && rep.data.status === "pending", `bao-da-chuyen failed: ${JSON.stringify(rep.data)}`);
      let dbR = await pool.query("SELECT status, hold_expires_at, transfer_reported_at FROM reservations WHERE booking_code = $1", [firstBookingCode]);
      assert(dbR.rows[0].status === "pending" && dbR.rows[0].hold_expires_at === null && dbR.rows[0].transfer_reported_at !== null, "DB pending state mismatch");

      const cf = await req("POST", `/api/dat-coc/${firstBookingCode}/xac-nhan-sandbox`);
      assert(cf.status === 200 && cf.data.ok && cf.data.status === "paid", `xac-nhan-sandbox failed: ${JSON.stringify(cf.data)}`);
      dbR = await pool.query("SELECT status, paid_at FROM reservations WHERE booking_code = $1", [firstBookingCode]);
      assert(dbR.rows[0].status === "confirmed" && dbR.rows[0].paid_at !== null, "DB confirmed state mismatch");
      return `holding → pending (tắt hold) → confirmed (paid_at set)`;
    });

    await test("Đặt bàn", "POST /:code/doi-lich (tối đa 1 lần, lưu lịch cũ) & POST /:code/huy (hoàn 100% cọc)", async () => {
      const re1 = await req("POST", `/api/dat-ban/${firstBookingCode}/doi-lich`, {
        headers: authHdr(),
        body: { date: TEST_DATE_2, slotId: "2000", tableId: "T-05", guests: 4 },
      });
      assert(re1.status === 200 && re1.data.ok && re1.data.booking.tableId === "T-05", `Reschedule #1 failed: ${JSON.stringify(re1.data)}`);
      const dbRe = await pool.query("SELECT table_id, prev_table_id, prev_start_at, rescheduled_count FROM reservations WHERE booking_code = $1", [firstBookingCode]);
      assert(dbRe.rows[0].table_id === "T-05" && dbRe.rows[0].prev_table_id === "T-03" && dbRe.rows[0].rescheduled_count === 1 && dbRe.rows[0].prev_start_at !== null, "DB reschedule fields mismatch");

      // 2nd reschedule must fail with LIMIT
      const re2 = await req("POST", `/api/dat-ban/${firstBookingCode}/doi-lich`, {
        headers: authHdr(),
        body: { date: TEST_DATE_2, slotId: "1700", tableId: "T-06", guests: 4 },
      });
      assert(re2.data.ok === false && re2.data.code === "LIMIT", `Expected LIMIT on 2nd reschedule, got ${JSON.stringify(re2.data)}`);

      // Cancel booking (>24h) -> refund 100% deposit
      const can = await req("POST", `/api/dat-ban/${firstBookingCode}/huy`, { headers: authHdr() });
      assert(can.status === 200 && can.data.ok && can.data.refund > 0, `Cancel booking failed: ${JSON.stringify(can.data)}`);
      const dbCan = await pool.query("SELECT status, refund_amount::int, deposit_amount::int, cancelled_at FROM reservations WHERE booking_code = $1", [firstBookingCode]);
      assert(dbCan.rows[0].status === "cancelled" && dbCan.rows[0].refund_amount === dbCan.rows[0].deposit_amount && dbCan.rows[0].cancelled_at !== null, "DB cancel/refund mismatch");
      return `đổi T-03→T-05, chặn lần 2 (LIMIT), hủy hoàn ${dbCan.rows[0].refund_amount}đ`;
    });

    // Promote test user temporarily to ADMIN to test admin endpoints (hoan-tat booking & order status transitions)
    await pool.query("UPDATE users SET role = 'ADMIN' WHERE user_id = $1", [testUserId]);
    const adminLogin = await req("POST", "/api/auth/dang-nhap", { body: { identifier: TEST_EMAIL, password: "FinalPassword1" } });
    adminToken = adminLogin.data.token;
    const adminHdr = () => ({ Authorization: `Bearer ${adminToken}` });

    await test("Đặt cọc (Admin)", "POST /api/dat-coc/:bookingId/hoan-tat chuyển done + cộng 5% điểm point_logs", async () => {
      const b3 = await req("POST", "/api/dat-ban", {
        headers: authHdr(),
        body: { date: TEST_DATE, slotId: "1700", guests: 4, tableId: "T-06", packageId: "mac_dinh", customer: { name: "Test Done", phone: TEST_PHONE } },
      });
      assert(b3.status === 201 && b3.data.ok, "Create booking for done test failed");
      completedBookingCode = b3.data.bookingId;
      cleanup.bookingCodes.push(completedBookingCode);

      await req("POST", `/api/dat-coc/${completedBookingCode}/xac-nhan-sandbox`);
      const ptsBefore = (await pool.query("SELECT points FROM users WHERE user_id = $1", [testUserId])).rows[0].points;

      const done = await req("POST", `/api/dat-coc/${completedBookingCode}/hoan-tat`, { headers: adminHdr() });
      assert(done.status === 200 && done.data.ok && done.data.status === "done", `hoan-tat failed: ${JSON.stringify(done.data)}`);
      const ptsAfter = (await pool.query("SELECT points FROM users WHERE user_id = $1", [testUserId])).rows[0].points;
      const log = await pool.query("SELECT points_delta FROM point_logs WHERE user_id = $1 AND ref_type = 'RESERVATION' AND ref_code = $2", [testUserId, completedBookingCode]);
      assert(log.rowCount === 1 && ptsAfter === ptsBefore + log.rows[0].points_delta, "Loyalty points not credited for completed booking");
      return `status=done, +${log.rows[0].points_delta} điểm`;
    });

    /* ================================================================
       7. ĐƠN HÀNG GIAO TẬN NƠI (donHang.js)
       ================================================================ */
    await test("Đơn hàng (BE-1)", "POST /api/don-hang (vietqr) tạo orders(pending_payment) + order_items + order_payments + idempotency", async () => {
      const usedBefore = validCouponCode
        ? (await pool.query("SELECT used_count FROM coupons WHERE code = $1", [validCouponCode])).rows[0].used_count
        : 0;
      const idemKey = `e2e-idem-${RUN_ID}`;
      const orderBody = {
        isPickup: false,
        receiver: { name: "Nguyễn Kiểm Thử", phone: TEST_PHONE, email: TEST_EMAIL },
        address: { provinceId: "HCM", wardId: validWardId, street: "68 Lê Lợi" },
        payMethod: "vietqr",
        couponCode: validCouponCode || undefined,
        idempotencyKey: idemKey,
        items: [
          { id: "burrata", qty: 2 },
          { id: "lasagna", qty: 1 },
        ],
      };

      const o1 = await req("POST", "/api/don-hang", { headers: authHdr(), body: orderBody });
      assert(o1.status === 201 && o1.data.ok && o1.data.order?.code, `Create order failed: ${JSON.stringify(o1.data)}`);
      orderCode1 = o1.data.order.code;
      cleanup.orderCodes.push(orderCode1);

      // Replay with same idempotencyKey -> must NOT duplicate!
      const oDup = await req("POST", "/api/don-hang", { headers: authHdr(), body: orderBody });
      assert(oDup.status === 200 && oDup.data.order.code === orderCode1, "Idempotency check failed");

      const dbOrd = await pool.query("SELECT order_id, user_id, status, is_paid, payment_expires_at, total_amount::int FROM orders WHERE order_code = $1", [orderCode1]);
      assert(dbOrd.rowCount === 1 && dbOrd.rows[0].user_id === testUserId && dbOrd.rows[0].status === "pending_payment" && dbOrd.rows[0].payment_expires_at !== null, `orders DB row mismatch: ${JSON.stringify(dbOrd.rows[0])}`);
      const dbItems = await pool.query("SELECT COUNT(*)::int AS c FROM order_items WHERE order_id = $1", [dbOrd.rows[0].order_id]);
      assert(dbItems.rows[0].c === 2, `Expected 2 order_items, got ${dbItems.rows[0].c}`);
      const dbPay = await pool.query("SELECT transfer_code, pay_method, status FROM order_payments WHERE order_id = $1", [dbOrd.rows[0].order_id]);
      assert(dbPay.rowCount === 1 && dbPay.rows[0].status === "pending" && dbPay.rows[0].pay_method === "vietqr", `order_payments mismatch: ${JSON.stringify(dbPay.rows)}`);

      if (validCouponCode) {
        const usedAfter = (await pool.query("SELECT used_count FROM coupons WHERE code = $1", [validCouponCode])).rows[0].used_count;
        assert(usedAfter === usedBefore + 1, "coupons.used_count did not increment");
      }
      return `order=${orderCode1}, status=pending_payment, order_payments=1(pending), idempotency OK`;
    });

    await test("Đơn hàng (BE-1)", "Đổi phương thức thanh toán → Báo đã chuyển → Admin xác nhận → Hủy đơn hoàn tiền & coupon", async () => {
      const usedBeforeCancel = validCouponCode
        ? (await pool.query("SELECT used_count FROM coupons WHERE code = $1", [validCouponCode])).rows[0].used_count
        : 0;

      // 1. Đổi phương thức vietqr -> momo (không tạo trùng đơn, hủy payment cũ + tạo payment mới)
      const sw = await req("PATCH", `/api/don-hang/${orderCode1}/phuong-thuc`, { headers: authHdr(), body: { payMethod: "momo" } });
      assert(sw.status === 200 && sw.data.ok && sw.data.order.payMethod === "momo", `Switch pay method failed: ${JSON.stringify(sw.data)}`);

      // 2. Khách báo đã chuyển khoản -> awaiting_verification, payment_expires_at = NULL
      const rep = await req("POST", `/api/don-hang/${orderCode1}/bao-da-chuyen`, { headers: authHdr() });
      assert(rep.status === 200 && rep.data.ok && rep.data.order.status === "awaiting_verification", `bao-da-chuyen failed: ${JSON.stringify(rep.data)}`);

      // 3. Không có quyền admin gọi xac-nhan-thanh-toan -> phải bị chặn 401
      const payUnauth = await req("POST", `/api/don-hang/${orderCode1}/xac-nhan-thanh-toan`);
      assert(payUnauth.status === 401, `Expected 401 without admin token, got ${payUnauth.status}`);

      // 4. Admin xác nhận thanh toán -> is_paid=TRUE, status='placed', order_payments='success'
      const pay = await req("POST", `/api/don-hang/${orderCode1}/xac-nhan-thanh-toan`, { headers: adminHdr() });
      assert(pay.status === 200 && pay.data.ok && pay.data.order?.paid === true && pay.data.order?.status === "placed", `Admin xac-nhan-thanh-toan failed: ${JSON.stringify(pay.data)}`);
      let dbO = await pool.query("SELECT order_id, is_paid, status, total_amount::int FROM orders WHERE order_code = $1", [orderCode1]);
      assert(dbO.rows[0].is_paid === true && dbO.rows[0].status === "placed", "DB order not marked paid+placed");
      const dbPays = await pool.query("SELECT pay_method, status FROM order_payments WHERE order_id = $1 ORDER BY payment_id", [dbO.rows[0].order_id]);
      assert(dbPays.rows.some((p) => p.status === "cancelled") && dbPays.rows.some((p) => p.status === "success" && p.pay_method === "momo"), `order_payments transitions mismatch: ${JSON.stringify(dbPays.rows)}`);

      // 5. Hủy đơn đã thanh toán -> refund_amount = total_amount + hoàn lượt coupon
      const can = await req("POST", `/api/don-hang/${orderCode1}/huy`, { headers: authHdr() });
      assert(can.status === 200 && can.data.ok && can.data.refundAmount === dbO.rows[0].total_amount, `Cancel order failed: ${JSON.stringify(can.data)}`);
      dbO = await pool.query("SELECT status, refund_amount::int, cancelled_at FROM orders WHERE order_code = $1", [orderCode1]);
      assert(dbO.rows[0].status === "cancelled" && dbO.rows[0].refund_amount > 0 && dbO.rows[0].cancelled_at !== null, "DB cancel order mismatch");

      if (validCouponCode) {
        const usedAfterCancel = (await pool.query("SELECT used_count FROM coupons WHERE code = $1", [validCouponCode])).rows[0].used_count;
        assert(usedAfterCancel === usedBeforeCancel - 1, "coupons.used_count not restored on cancel");
      }
      return `vietqr→momo, awaiting_verification, Admin confirm (is_paid=true), cancel refund=${dbO.rows[0].refund_amount}đ`;
    });

    await test("Đơn hàng (Admin + Review)", "Chuyển trạng thái placed→cooking→shipping→delivered (+điểm) & đánh giá đơn", async () => {
      const o2 = await req("POST", "/api/don-hang", {
        headers: authHdr(),
        body: {
          isPickup: true,
          receiver: { name: "Nguyễn Kiểm Thử", phone: TEST_PHONE },
          payMethod: "cod",
          items: [{ id: "lasagna", qty: 2 }],
        },
      });
      assert(o2.status === 201 && o2.data.ok, `Create pickup order failed: ${JSON.stringify(o2.data)}`);
      orderCode2 = o2.data.order.code;
      cleanup.orderCodes.push(orderCode2);

      for (const st of ["cooking", "shipping", "delivered"]) {
        const tr = await req("PATCH", `/api/don-hang/${orderCode2}/trang-thai`, { headers: adminHdr(), body: { status: st } });
        assert(tr.status === 200 && tr.data.ok && tr.data.status === st, `Transition to ${st} failed: ${JSON.stringify(tr.data)}`);
      }
      const dbO2 = await pool.query("SELECT status, is_paid, delivered_at, points_earned FROM orders WHERE order_code = $1", [orderCode2]);
      assert(dbO2.rows[0].status === "delivered" && dbO2.rows[0].is_paid === true && dbO2.rows[0].delivered_at !== null && dbO2.rows[0].points_earned > 0, "Delivered order DB mismatch");

      const rev1 = await req("POST", `/api/don-hang/${orderCode2}/danh-gia`, {
        headers: authHdr(),
        body: { rating: 5, tags: ["Ngon", "Giao nhanh"], comment: "Test review E2E" },
      });
      assert(rev1.status === 201 && rev1.data.ok, `Review failed: ${JSON.stringify(rev1.data)}`);
      const revDup = await req("POST", `/api/don-hang/${orderCode2}/danh-gia`, {
        headers: authHdr(),
        body: { rating: 4, comment: "Duplicate" },
      });
      assert(revDup.status === 409 && revDup.data.code === "ALREADY_REVIEWED", "Expected 409 ALREADY_REVIEWED");
      return `delivered (+${dbO2.rows[0].points_earned}đ điểm), review saved & dup blocked (409)`;
    });

    /* ================================================================
       8. TRA CỨU & BẢO MẬT OTP / IDOR (traCuu.js, traCuu.service.js)
       ================================================================ */
    await test("Tra cứu", "OTP Cooldown 60s, sai 5 lần khóa 15p & IP Rate Limit HTTP 429", async () => {
      const s1 = await req("POST", "/api/tra-cuu/otp", { body: { phone: TEST_PHONE_LOCK } });
      assert(s1.data.ok && s1.data.devCode, "Send OTP #1 failed");
      const s2 = await req("POST", "/api/tra-cuu/otp", { body: { phone: TEST_PHONE_LOCK } });
      assert(s2.data.ok === false && s2.data.code === "COOLDOWN", `Expected COOLDOWN, got ${JSON.stringify(s2.data)}`);

      const wrong = s1.data.devCode === "000000" ? "111111" : "000000";
      for (let i = 1; i <= 4; i++) {
        const w = await req("POST", "/api/tra-cuu/otp/xac-minh", { body: { phone: TEST_PHONE_LOCK, code: wrong } });
        assert(w.data.code === "WRONG" && w.data.left === 5 - i, `Wrong #${i} mismatch`);
      }
      const w5 = await req("POST", "/api/tra-cuu/otp/xac-minh", { body: { phone: TEST_PHONE_LOCK, code: wrong } });
      assert(w5.data.code === "LOCKED", "Expected LOCKED on 5th wrong attempt");

      // IP Rate Limit check via trust proxy X-Forwarded-For
      let hit429 = false;
      for (let i = 1; i <= 16; i++) {
        const r = await req("POST", "/api/tra-cuu/otp", {
          headers: { "X-Forwarded-For": "198.51.100.77" },
          body: { phone: `09660000${String(i).padStart(2, "0")}` },
        });
        if (r.status === 429 && r.data.code === "RATE_LIMITED") { hit429 = true; break; }
      }
      assert(hit429, "IP Rate Limit 429 did not trigger");
      return "COOLDOWN + 5×WRONG→LOCKED + HTTP 429 RATE_LIMITED OK";
    });

    await test("Tra cứu", "Xác minh OTP → GET /lich-su khớp DB (bookings + orders) & chặn IDOR", async () => {
      const s = await req("POST", "/api/tra-cuu/otp", { body: { phone: TEST_PHONE } });
      assert(s.data.ok && s.data.devCode, "Send OTP for TEST_PHONE failed");
      const v = await req("POST", "/api/tra-cuu/otp/xac-minh", { body: { phone: TEST_PHONE, code: s.data.devCode } });
      assert(v.data.ok && v.data.token, "Verify OTP failed");
      const lookupToken = v.data.token;

      const hist = await req("GET", "/api/tra-cuu/lich-su", { headers: { Authorization: `Bearer ${lookupToken}` } });
      assert(hist.status === 200 && Array.isArray(hist.data.bookings) && Array.isArray(hist.data.orders), "History response invalid");
      assert(hist.data.bookings.some((b) => b.code === firstBookingCode), "Test booking missing in lookup history");
      const foundOrder = hist.data.orders.find((o) => o.code === orderCode2);
      assert(foundOrder && foundOrder.receiver && foundOrder.paid === true && "eta" in foundOrder && foundOrder.items[0] && "img" in foundOrder.items[0], "Mapped order fields mismatch");

      // Member history endpoint also matches
      const memHist = await req("GET", "/api/thanh-vien/lich-su", { headers: authHdr() });
      assert(memHist.status === 200 && memHist.data.bookings.length >= 3 && memHist.data.orders.length >= 2, "Member history incomplete");

      // IDOR check: try cancelling an order belonging to a DIFFERENT phone
      const otherOrd = await pool.query("SELECT order_code FROM orders WHERE receiver_phone <> $1 LIMIT 1", [TEST_PHONE]);
      if (otherOrd.rowCount > 0) {
        const idor = await req("POST", `/api/don-hang/${otherOrd.rows[0].order_code}/huy`, {
          headers: { Authorization: `Bearer ${lookupToken}` },
        });
        assert(idor.status === 403 && idor.data.code === "FORBIDDEN", `IDOR not blocked! status=${idor.status} data=${JSON.stringify(idor.data)}`);
      }
      return `bookings=${hist.data.bookings.length}, orders=${hist.data.orders.length}, IDOR=403 FORBIDDEN`;
    });

    /* ================================================================
       9. NỘI DUNG, LIÊN HỆ & TUYỂN DỤNG (noiDung.js)
       ================================================================ */
    await test("Nội dung", "GET /blog, /blog/:id, /bo-suu-tap, /chi-nhanh, /danh-gia/noi-bat", async () => {
      const b = await req("GET", "/api/blog");
      assert(b.status === 200 && b.data.ok && b.data.posts.length > 0, "Blog list failed");
      firstBlogId = b.data.posts[0].id;
      const bd = await req("GET", `/api/blog/${firstBlogId}`);
      assert(bd.status === 200 && bd.data.ok, "Blog detail failed");
      const g = await req("GET", "/api/bo-suu-tap?limit=6");
      assert(g.status === 200 && g.data.ok && g.data.photos.length > 0, "Gallery failed");
      const br = await req("GET", "/api/chi-nhanh");
      assert(br.status === 200 && br.data.ok && br.data.branches.length === 3, "Expected 3 branches");
      const rv = await req("GET", "/api/danh-gia/noi-bat");
      assert(rv.status === 200 && rv.data.ok, "Featured reviews failed");
      return `blogs=${b.data.posts.length}, gallery=${g.data.total}, branches=${br.data.branches.length}`;
    });

    await test("Liên hệ", "POST /api/lien-he ghi vào bảng contact_messages", async () => {
      const r = await req("POST", "/api/lien-he", {
        body: {
          sourcePage: "lien_he",
          branchId: "le-loi",
          topic: "Đặt tiệc riêng",
          name: "Nguyễn Kiểm Thử",
          phone: TEST_PHONE,
          email: TEST_EMAIL,
          msg: "Kiểm thử tự động gửi lời nhắn liên hệ.",
        },
      });
      assert(r.status === 201 && r.data.ok && r.data.messageId, `Contact failed: ${JSON.stringify(r.data)}`);
      cleanup.contactIds.push(r.data.messageId);
      const dbM = await pool.query("SELECT sender_name, status FROM contact_messages WHERE message_id = $1", [r.data.messageId]);
      assert(dbM.rowCount === 1 && dbM.rows[0].status === "NEW", "contact_messages row missing in DB");
      return `message_id=${r.data.messageId}, status=NEW`;
    });

    await test("Tuyển dụng", "POST /api/tuyen-dung/ung-tuyen upload PDF + ghi job_applications + chặn trùng 409", async () => {
      const makeForm = () => {
        const fd = new FormData();
        fd.append("jobId", validJobId);
        fd.append("name", "Nguyễn Kiểm Thử");
        fd.append("phone", TEST_PHONE);
        fd.append("email", TEST_EMAIL);
        fd.append("note", "Hồ sơ test E2E");
        const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "utf8");
        fd.append("cv", new Blob([pdfBytes], { type: "application/pdf" }), "test_cv.pdf");
        return fd;
      };

      const r1 = await req("POST", "/api/tuyen-dung/ung-tuyen", { body: makeForm(), isForm: true });
      assert(r1.status === 201 && r1.data.ok && r1.data.applicationId, `Apply job failed: ${JSON.stringify(r1.data)}`);
      cleanup.applicationIds.push(r1.data.applicationId);

      const dbApp = await pool.query("SELECT cv_file_url, status FROM job_applications WHERE application_id = $1", [r1.data.applicationId]);
      assert(dbApp.rowCount === 1 && dbApp.rows[0].status === "SUBMITTED", "job_applications row missing in DB");
      const cvFullPath = path.join(SERVER_DIR, dbApp.rows[0].cv_file_url);
      assert(fs.existsSync(cvFullPath), `Uploaded CV file missing at ${cvFullPath}`);
      cleanup.cvFiles.push(cvFullPath);

      const rDup = await req("POST", "/api/tuyen-dung/ung-tuyen", { body: makeForm(), isForm: true });
      assert(rDup.status === 409 && rDup.data.code === "ALREADY_APPLIED", `Expected 409 ALREADY_APPLIED, got ${rDup.status} ${JSON.stringify(rDup.data)}`);
      return `application_id=${r1.data.applicationId}, PDF saved, dup blocked (409)`;
    });

  } finally {
    child.kill();

    // CLEANUP ALL TEST DATA FROM SUPABASE & DISK
    console.log("\n🧹 Đang dọn sạch dữ liệu kiểm thử trong Supabase...");
    const cvDir = path.join(SERVER_DIR, "storage", "cv");
  const cvFilesBefore = new Set(fs.existsSync(cvDir) ? fs.readdirSync(cvDir) : []);

  try {
      if (cleanup.orderCodes.length) {
        const ordRows = await pool.query("SELECT order_id FROM orders WHERE order_code = ANY($1)", [cleanup.orderCodes]);
        const ordIds = ordRows.rows.map((r) => r.order_id);
        if (ordIds.length) {
          await pool.query("DELETE FROM order_reviews WHERE order_id = ANY($1)", [ordIds]);
          await pool.query("DELETE FROM order_payments WHERE order_id = ANY($1)", [ordIds]);
          await pool.query("DELETE FROM order_items WHERE order_id = ANY($1)", [ordIds]);
          await pool.query("DELETE FROM orders WHERE order_id = ANY($1)", [ordIds]);
        }
      }
      if (cleanup.bookingCodes.length) {
        await pool.query("DELETE FROM reservations WHERE booking_code = ANY($1)", [cleanup.bookingCodes]);
      }
      if (cleanup.contactIds.length) {
        await pool.query("DELETE FROM contact_messages WHERE message_id = ANY($1)", [cleanup.contactIds]);
      }
      if (cleanup.applicationIds.length) {
        await pool.query("DELETE FROM job_applications WHERE application_id = ANY($1)", [cleanup.applicationIds]);
      }
      if (cleanup.userIds.length) {
        await pool.query("DELETE FROM cart_items WHERE user_id = ANY($1)", [cleanup.userIds]);
        await pool.query("DELETE FROM favorite_dishes WHERE user_id = ANY($1)", [cleanup.userIds]);
        await pool.query("DELETE FROM saved_jobs WHERE user_id = ANY($1)", [cleanup.userIds]);
        await pool.query("DELETE FROM user_saved_coupons WHERE user_id = ANY($1)", [cleanup.userIds]);
        await pool.query("DELETE FROM user_vouchers WHERE user_id = ANY($1)", [cleanup.userIds]);
        await pool.query("DELETE FROM point_logs WHERE user_id = ANY($1)", [cleanup.userIds]);
        await pool.query("DELETE FROM users WHERE user_id = ANY($1)", [cleanup.userIds]);
      }
      await pool.query("DELETE FROM otp_verifications WHERE target = ANY($1)", [[...cleanup.phones, ...cleanup.emails]]);
      for (const fp of cleanup.cvFiles) {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
      if (fs.existsSync(cvDir)) {
        for (const f of fs.readdirSync(cvDir)) {
          if (!cvFilesBefore.has(f)) {
            fs.unlinkSync(path.join(cvDir, f));
          }
        }
      }
      console.log("✅ Đã dọn sạch 100% dữ liệu test (DB & file CV tạm).");
    } catch (cleanErr) {
      console.error("⚠️ Lỗi khi dọn dữ liệu test:", cleanErr.message);
    }

    await pool.end();

    const passed = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n================ TỔNG KẾT: ${passed}/${results.length} PASS, ${failed} FAIL ================`);
    if (failed > 0) {
      console.error("\nServer logs:\n" + serverLogs);
      process.exitCode = 1;
    }
  }
}

main();
