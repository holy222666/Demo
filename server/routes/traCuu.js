const express = require("express");
const crypto = require("crypto");
const rateLimit = require("express-rate-limit");
const { query } = require("../config/db");
const { signLookupToken, verifyToken } = require("../middlewares/auth");
const { normalizePhone, isValidVNPhone } = require("../utils/phone");
const {
  getBookingDetailByCode,
  getLookupHistoryByPhone,
} = require("../services/traCuu.service");

const router = express.Router();

// Các hằng số nghiệp vụ khớp với js/data/tra_cuu.js
const OTP_TTL_MS = 5 * 60 * 1000; // Mã OTP sống 5 phút
const OTP_RESEND_SEC = 60; // Chờ 60s mới được gửi lại
const OTP_MAX_WRONG = 5; // Nhập sai tối đa 5 lần
const OTP_LOCK_MS = 15 * 60 * 1000; // Khóa 15 phút nếu sai quá 5 lần
const OTP_SEND_WINDOW_MS = 10 * 60 * 1000; // Cửa sổ 10 phút
const OTP_MAX_SEND_10MIN = 5; // Tối đa 5 lần gửi / 10 phút / SĐT
const SESSION_TTL_MS = 15 * 60 * 1000; // Phiên xác minh sống 15 phút
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // Dọn RAM định kỳ mỗi 5 phút

// Lưu tạm trên RAM (khi lên production nhiều instance có thể chuyển sang DB / Redis)
const otpStore = new Map(); // phone -> { code, exp, sentAt, wrong, lockUntil }
const sendHistory = new Map(); // phone -> [timestamp, ...]
const sessionStore = new Map(); // token -> { phone, exp }

/* =====================================================================
   DỌN RAM ĐỊNH KỲ (TRÁNH RÒ RỈ BỘ NHỚ)
   ===================================================================== */
function cleanupMemoryStores() {
  const now = Date.now();

  for (const [phone, rec] of otpStore.entries()) {
    if (rec.exp <= now && rec.lockUntil <= now) {
      otpStore.delete(phone);
    }
  }

  for (const [phone, timestamps] of sendHistory.entries()) {
    const recent = timestamps.filter((ts) => now - ts < OTP_SEND_WINDOW_MS);
    if (recent.length === 0) {
      sendHistory.delete(phone);
    } else {
      sendHistory.set(phone, recent);
    }
  }

  for (const [token, session] of sessionStore.entries()) {
    if (session.exp <= now) {
      sessionStore.delete(token);
    }
  }
}

const cleanupTimer = setInterval(cleanupMemoryStores, CLEANUP_INTERVAL_MS);
if (typeof cleanupTimer.unref === "function") {
  cleanupTimer.unref();
}

/* =====================================================================
   RATE LIMIT THEO IP (HTTP 429 — RATE_LIMITED)
   ===================================================================== */
function createIpLimiter({ windowMs, max, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      const retryAt = req.rateLimit?.resetTime
        ? new Date(req.rateLimit.resetTime).getTime()
        : Date.now() + windowMs;
      res.status(429).json({
        ok: false,
        code: "RATE_LIMITED",
        retryAt,
        message,
      });
    },
  });
}

const otpSendIpLimiter = createIpLimiter({
  windowMs: OTP_SEND_WINDOW_MS,
  max: 15,
  message: "Quá nhiều yêu cầu gửi mã từ thiết bị này. Vui lòng thử lại sau ít phút.",
});

const otpVerifyIpLimiter = createIpLimiter({
  windowMs: OTP_SEND_WINDOW_MS,
  max: 25,
  message: "Quá nhiều lần xác minh từ thiết bị này. Vui lòng thử lại sau ít phút.",
});

/* =====================================================================
   SO SÁNH OTP AN TOÀN THỜI GIAN (TIMING-SAFE)
   ===================================================================== */
function safeEqualCode(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/* =====================================================================
   MIDDLEWARE KIỂM TRA PHIÊN TRA CỨU (TOKEN 15 PHÚT / MEMBER JWT)
   ===================================================================== */
async function requireLookupSession(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : "";

  if (!token) {
    return res.status(401).json({
      ok: false,
      code: "UNAUTHORIZED",
      message: "Thiếu phiên xác minh.",
    });
  }

  // Hỗ trợ tạm nút "Dùng số của tôi" ở FE khi bật ALLOW_MEMBER_BYPASS=true
  if (token === "member") {
    if (process.env.ALLOW_MEMBER_BYPASS !== "true") {
      return res.status(401).json({
        ok: false,
        code: "UNAUTHORIZED",
        message: "Phiên thành viên không hợp lệ. Vui lòng xác minh OTP hoặc đăng nhập lại.",
      });
    }
    const memberPhone = normalizePhone(req.headers["x-lookup-phone"]);
    if (!isValidVNPhone(memberPhone)) {
      return res.status(401).json({
        ok: false,
        code: "UNAUTHORIZED",
        message: "Thiếu số điện thoại thành viên.",
      });
    }
    req.lookupPhone = memberPhone;
    return next();
  }

  // 1. Kiểm tra phiên tra cứu đang lưu trên RAM
  const session = sessionStore.get(token);
  if (session) {
    if (session.exp < Date.now()) {
      sessionStore.delete(token);
      return res.status(401).json({
        ok: false,
        code: "SESSION_EXPIRED",
        message: "Phiên xác minh đã hết hạn.",
      });
    }
    req.lookupPhone = session.phone;
    return next();
  }

  // 2. Fallback: chấp nhận JWT LOOKUP hoặc JWT thành viên USER hợp lệ
  try {
    const decoded = verifyToken(token);
    if (decoded.type === "LOOKUP" && decoded.phone) {
      req.lookupPhone = normalizePhone(decoded.phone);
      return next();
    }
    if (decoded.type === "USER" && decoded.sub) {
      const uRes = await query("SELECT phone FROM users WHERE user_id = $1", [
        decoded.sub,
      ]);
      if (uRes.rowCount > 0 && isValidVNPhone(uRes.rows[0].phone)) {
        req.lookupPhone = normalizePhone(uRes.rows[0].phone);
        return next();
      }
    }
  } catch (_) {
    // Rơi xuống trả 401 SESSION_EXPIRED bên dưới
  }

  return res.status(401).json({
    ok: false,
    code: "SESSION_EXPIRED",
    message: "Phiên xác minh đã hết hạn.",
  });
}

/* =====================================================================
   API 1: POST /api/tra-cuu/otp — Gửi mã OTP 6 số
   ===================================================================== */
router.post("/otp", otpSendIpLimiter, (req, res) => {
  const rawPhone = req.body?.phone;
  if (!isValidVNPhone(rawPhone)) {
    return res.status(400).json({
      ok: false,
      code: "INVALID_PHONE",
      message: "Số điện thoại không hợp lệ (10 chữ số, bắt đầu bằng 0).",
    });
  }

  const phone = normalizePhone(rawPhone);
  const now = Date.now();
  const existing = otpStore.get(phone);

  // 1. Kiểm tra SĐT đang bị khóa do nhập sai quá 5 lần
  if (existing && existing.lockUntil > now) {
    return res.json({
      ok: false,
      code: "LOCKED",
      retryAt: existing.lockUntil,
      message: "Bạn đã nhập sai quá số lần cho phép. Vui lòng thử lại sau 15 phút.",
    });
  }

  // 2. Sửa lỗi OTP #1: chặn gửi liên tiếp trong vòng 60 giây (COOLDOWN)
  if (existing && existing.sentAt && now - existing.sentAt < OTP_RESEND_SEC * 1000) {
    const retryAt = existing.sentAt + OTP_RESEND_SEC * 1000;
    const waitSec = Math.max(1, Math.ceil((retryAt - now) / 1000));
    return res.json({
      ok: false,
      code: "COOLDOWN",
      waitSec,
      retryAt,
      message: `Vui lòng chờ ${waitSec} giây trước khi gửi lại mã.`,
    });
  }

  // 3. Kiểm tra giới hạn gửi tối đa 5 lần / 10 phút / SĐT
  const recentSends = (sendHistory.get(phone) || []).filter(
    (ts) => now - ts < OTP_SEND_WINDOW_MS,
  );
  if (recentSends.length >= OTP_MAX_SEND_10MIN) {
    return res.json({
      ok: false,
      code: "TOO_MANY",
      retryAt: recentSends[0] + OTP_SEND_WINDOW_MS,
      message: "Bạn đã yêu cầu gửi mã quá nhiều lần. Vui lòng thử lại sau ít phút.",
    });
  }

  recentSends.push(now);
  sendHistory.set(phone, recentSends);

  // Sửa lỗi OTP #2: không reset bộ đếm nhập sai khi gửi lại mã trong cùng kỳ hiệu lực
  const prevWrong =
    existing &&
    existing.exp > now &&
    !(existing.lockUntil > 0 && existing.lockUntil <= now)
      ? existing.wrong
      : 0;

  // Sinh mã 6 chữ số ngẫu nhiên
  const code = String(crypto.randomInt(100000, 1000000));
  otpStore.set(phone, {
    code,
    exp: now + OTP_TTL_MS,
    sentAt: now,
    wrong: prevWrong,
    lockUntil: 0,
  });

  if (process.env.NODE_ENV !== "production") {
    console.log(`📲 [OTP DEMO] SĐT ${phone} -> Mã xác minh: ${code}`);
  }

  // Sửa lỗi OTP #3: chỉ trả devCode ở môi trường phát triển, không lộ trên production
  const payload = {
    ok: true,
    resendIn: OTP_RESEND_SEC,
  };
  if (process.env.NODE_ENV !== "production") {
    payload.devCode = code;
  }

  return res.json(payload);
});

/* =====================================================================
   API 2: POST /api/tra-cuu/otp/xac-minh — Kiểm tra OTP & cấp phiên 15 phút
   ===================================================================== */
router.post("/otp/xac-minh", otpVerifyIpLimiter, (req, res) => {
  const rawPhone = req.body?.phone;
  if (!isValidVNPhone(rawPhone)) {
    return res.status(400).json({
      ok: false,
      code: "INVALID_PHONE",
      message: "Số điện thoại không hợp lệ.",
    });
  }

  const phone = normalizePhone(rawPhone);
  const inputCode = String(req.body?.code || "").trim();
  if (!/^\d{6}$/.test(inputCode)) {
    return res.status(400).json({
      ok: false,
      code: "INVALID_OTP_FORMAT",
      message: "Mã OTP phải gồm đúng 6 chữ số.",
    });
  }

  const now = Date.now();
  const record = otpStore.get(phone);
  if (!record) {
    return res.json({
      ok: false,
      code: "EXPIRED",
      message: "Mã OTP đã hết hạn hoặc không tồn tại.",
    });
  }

  if (record.lockUntil > now) {
    return res.json({
      ok: false,
      code: "LOCKED",
      retryAt: record.lockUntil,
      message: "Bạn đã nhập sai quá số lần cho phép. Vui lòng thử lại sau 15 phút.",
    });
  }

  if (record.exp < now) {
    otpStore.delete(phone);
    return res.json({
      ok: false,
      code: "EXPIRED",
      message: "Mã OTP đã hết hạn (5 phút). Vui lòng gửi lại mã mới.",
    });
  }

  if (!safeEqualCode(inputCode, record.code)) {
    record.wrong += 1;
    if (record.wrong >= OTP_MAX_WRONG) {
      record.lockUntil = now + OTP_LOCK_MS;
      otpStore.set(phone, record);
      return res.json({
        ok: false,
        code: "LOCKED",
        retryAt: record.lockUntil,
        message: "Bạn đã nhập sai 5 lần. Tra cứu tạm khóa 15 phút.",
      });
    }
    otpStore.set(phone, record);
    return res.json({
      ok: false,
      code: "WRONG",
      left: OTP_MAX_WRONG - record.wrong,
      message: `Mã chưa đúng. Bạn còn ${OTP_MAX_WRONG - record.wrong} lần thử.`,
    });
  }

  // Đúng mã -> xóa OTP và cấp token phiên 15 phút (JWT LOOKUP đồng bộ với /api/don-hang/:code/huy)
  otpStore.delete(phone);
  const token = signLookupToken(phone);
  const expiresAt = now + SESSION_TTL_MS;
  sessionStore.set(token, { phone, exp: expiresAt });

  return res.json({
    ok: true,
    token,
    expiresAt,
  });
});

/* =====================================================================
   API 3: GET /api/tra-cuu/lich-su — Lấy lịch sử đặt bàn & đơn giao theo SĐT
   ===================================================================== */
router.get("/lich-su", requireLookupSession, async (req, res) => {
  try {
    const history = await getLookupHistoryByPhone(req.lookupPhone);
    return res.json(history);
  } catch (err) {
    console.error("❌ [GET /api/tra-cuu/lich-su] Lỗi:", err.message);
    return res.status(500).json({
      ok: false,
      message: "Không thể tải lịch sử tra cứu.",
      detail: err.message,
    });
  }
});

module.exports = {
  router,
  requireLookupSession,
  getBookingDetailByCode,
};
