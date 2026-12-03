const express = require("express");
const crypto = require("crypto");
const { pool, cleanupExpiredBookings } = require("../db");

const router = express.Router();

// Các hằng số nghiệp vụ khớp với js/data/tra_cuu.js
const OTP_TTL_MS = 5 * 60 * 1000; // Mã OTP sống 5 phút
const OTP_RESEND_SEC = 60; // Chờ 60s mới gửi lại
const OTP_MAX_WRONG = 5; // Nhập sai tối đa 5 lần
const OTP_LOCK_MS = 15 * 60 * 1000; // Khóa 15 phút nếu sai quá 5 lần
const OTP_MAX_SEND_10MIN = 5; // Tối đa 5 lần gửi / 10 phút / SĐT
const SESSION_TTL_MS = 15 * 60 * 1000; // Phiên xác minh sống 15 phút

// Lưu tạm trên RAM (khi chạy production có thể chuyển sang bảng DB hoặc Redis)
const otpStore = new Map(); // phone -> { code, exp, wrong, lockUntil }
const sendHistory = new Map(); // phone -> [timestamp, ...]
const sessionStore = new Map(); // token -> { phone, exp }

/* =====================================================================
   HÀM TIỆN ÍCH & CHUYỂN ĐỔI DỮ LIỆU ĐẶT BÀN
   ===================================================================== */

function normalizePhone(phoneStr) {
  return String(phoneStr || "")
    .replace(/\D/g, "")
    .replace(/^84/, "0");
}

function isValidVNPhone(phoneStr) {
  return /^0\d{9}$/.test(normalizePhone(phoneStr));
}

// Đổi 1 dòng SQL từ bảng reservations sang đúng định dạng Booking mà Frontend cần
function mapReservationRow(row) {
  const booking = {
    code: row.booking_code,
    status: row.status === "holding" ? "pending" : row.status,
    at: new Date(row.start_at).toISOString(),
    durationMin: row.duration_min || 90,
    guests: row.guests,
    tableId: row.table_id,
    floor: row.floor_id || 1,
    zone: row.zone_name || "",
    pkg: row.package_id || "mac_dinh",
    pkgName: row.package_name || "Mặc định",
    deposit: Number(row.deposit_amount || 0),
    paidVia: row.paid_via || "VietQR",
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    rescheduled: row.rescheduled_count || 0,
    name: row.customer_name,
    phone: row.customer_phone,
  };

  if (Number(row.refund_amount || 0) > 0) {
    booking.refund = Number(row.refund_amount);
  }
  return booking;
}

// Lấy chi tiết 1 đơn đặt bàn kèm thông tin tầng, khu vực, tên gói
async function getBookingDetailByCode(dbClient, bookingCode) {
  const result = await dbClient.query(
    `
    SELECT
      r.booking_code, r.status, r.start_at, r.duration_min, r.guests,
      r.table_id, t.floor_id, z.zone_name,
      r.package_id, p.name AS package_name,
      r.deposit_amount, r.paid_via, r.paid_at,
      r.rescheduled_count, r.refund_amount,
      r.customer_name, r.customer_phone
    FROM reservations r
    LEFT JOIN restaurant_tables t ON r.table_id = t.table_id
    LEFT JOIN table_zones z ON t.zone_code = z.zone_code
    LEFT JOIN setup_packages p ON r.package_id = p.package_id
    WHERE r.booking_code = $1
    `,
    [bookingCode],
  );

  return result.rowCount > 0 ? mapReservationRow(result.rows[0]) : null;
}

/* =====================================================================
   MIDDLEWARE KIỂM TRA PHIÊN TRA CỨU (TOKEN 15 PHÚT)
   ===================================================================== */
function requireLookupSession(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";

  if (!token) {
    return res
      .status(401)
      .json({
        ok: false,
        code: "UNAUTHORIZED",
        message: "Thiếu phiên xác minh.",
      });
  }

  // Hỗ trợ tạm trường hợp thành viên bấm "Dùng số của tôi" ở FE
  // TODO(BE): Sau này thay bằng xác thực JWT thật của nhánh Thành viên
  if (token === "member") {
    const memberPhone = normalizePhone(req.headers["x-lookup-phone"]);
    if (!isValidVNPhone(memberPhone)) {
      return res
        .status(401)
        .json({
          ok: false,
          code: "UNAUTHORIZED",
          message: "Thiếu số điện thoại thành viên.",
        });
    }
    req.lookupPhone = memberPhone;
    return next();
  }

  const session = sessionStore.get(token);
  if (!session || session.exp < Date.now()) {
    sessionStore.delete(token);
    return res
      .status(401)
      .json({
        ok: false,
        code: "SESSION_EXPIRED",
        message: "Phiên xác minh đã hết hạn.",
      });
  }

  req.lookupPhone = session.phone;
  return next();
}

/* =====================================================================
   API 1: POST /api/tra-cuu/otp — Gửi mã OTP 6 số
   ===================================================================== */
router.post("/otp", (req, res) => {
  const rawPhone = req.body?.phone;
  if (!isValidVNPhone(rawPhone)) {
    return res.json({ ok: false, code: "INVALID_PHONE" });
  }

  const phone = normalizePhone(rawPhone);
  const now = Date.now();

  // Kiểm tra SĐT có đang bị khóa do nhập sai quá 5 lần không
  const existing = otpStore.get(phone);
  if (existing && existing.lockUntil > now) {
    return res.json({ ok: false, code: "LOCKED", retryAt: existing.lockUntil });
  }

  // Kiểm tra giới hạn gửi tối đa 5 lần / 10 phút
  const recentSends = (sendHistory.get(phone) || []).filter(
    (ts) => now - ts < 10 * 60 * 1000,
  );
  if (recentSends.length >= OTP_MAX_SEND_10MIN) {
    return res.json({
      ok: false,
      code: "TOO_MANY",
      retryAt: recentSends[0] + 10 * 60 * 1000,
    });
  }

  recentSends.push(now);
  sendHistory.set(phone, recentSends);

  // Sinh mã 6 chữ số ngẫu nhiên
  const code = String(crypto.randomInt(100000, 1000000));
  otpStore.set(phone, {
    code,
    exp: now + OTP_TTL_MS,
    wrong: 0,
    lockUntil: 0,
  });

  console.log(`📲 [OTP DEMO] SĐT ${phone} -> Mã xác minh: ${code}`);

  // Trả kèm devCode để bạn test trực tiếp trên giao diện đồ án (khi lên bản thật gắn SMS thì xóa devCode)
  return res.json({
    ok: true,
    resendIn: OTP_RESEND_SEC,
    devCode: code,
  });
});

/* =====================================================================
   API 2: POST /api/tra-cuu/otp/xac-minh — Kiểm tra OTP & cấp phiên 15 phút
   ===================================================================== */
router.post("/otp/xac-minh", (req, res) => {
  const phone = normalizePhone(req.body?.phone);
  const inputCode = String(req.body?.code || "").trim();
  const now = Date.now();

  const record = otpStore.get(phone);
  if (!record) {
    return res.json({ ok: false, code: "EXPIRED" });
  }
  if (record.lockUntil > now) {
    return res.json({ ok: false, code: "LOCKED", retryAt: record.lockUntil });
  }
  if (record.exp < now) {
    otpStore.delete(phone);
    return res.json({ ok: false, code: "EXPIRED" });
  }

  if (inputCode !== record.code) {
    record.wrong += 1;
    if (record.wrong >= OTP_MAX_WRONG) {
      record.lockUntil = now + OTP_LOCK_MS;
      otpStore.set(phone, record);
      return res.json({ ok: false, code: "LOCKED", retryAt: record.lockUntil });
    }
    otpStore.set(phone, record);
    return res.json({
      ok: false,
      code: "WRONG",
      left: OTP_MAX_WRONG - record.wrong,
    });
  }

  // Đúng mã -> xóa OTP và tạo phiên 15 phút
  otpStore.delete(phone);
  const token = crypto.randomBytes(24).toString("hex");
  const expiresAt = now + SESSION_TTL_MS;
  sessionStore.set(token, { phone, exp: expiresAt });

  return res.json({
    ok: true,
    token,
    expiresAt,
  });
});

/* =====================================================================
   API 3: GET /api/tra-cuu/lich-su — Lấy danh sách đặt bàn theo SĐT đã xác minh
   ===================================================================== */
router.get("/lich-su", requireLookupSession, async (req, res) => {
  const phone = req.lookupPhone;

  try {
    await cleanupExpiredBookings();

    const result = await pool.query(
      `
      SELECT
        r.booking_code, r.status, r.start_at, r.duration_min, r.guests,
        r.table_id, t.floor_id, z.zone_name,
        r.package_id, p.name AS package_name,
        r.deposit_amount, r.paid_via, r.paid_at,
        r.rescheduled_count, r.refund_amount,
        r.customer_name, r.customer_phone
      FROM reservations r
      LEFT JOIN restaurant_tables t ON r.table_id = t.table_id
      LEFT JOIN table_zones z ON t.zone_code = z.zone_code
      LEFT JOIN setup_packages p ON r.package_id = p.package_id
      WHERE r.customer_phone = $1
      ORDER BY r.start_at DESC
      `,
      [phone],
    );

    const bookings = result.rows.map(mapReservationRow);
    const customerName = bookings.length > 0 ? bookings[0].name : "";

    return res.json({
      name: customerName,
      bookings,
      orders: [], // Nhánh đơn giao hàng sẽ nối bổ sung sau
    });
  } catch (err) {
    console.error("❌ [GET /api/tra-cuu/lich-su] Lỗi:", err.message);
    return res.status(500).json({
      ok: false,
      message: "Không thể tải lịch sử đặt bàn.",
      detail: err.message,
    });
  }
});

module.exports = {
  router,
  requireLookupSession,
  getBookingDetailByCode,
};
