const jwt = require("jsonwebtoken");
const { query } = require("../config/db");
const { normalizePhone, isValidVNPhone } = require("../utils/phone");

const JWT_SECRET =
  process.env.JWT_SECRET || "fiabesco-palace-dev-secret-change-in-env";

function extractBearerToken(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return "";
  return header.slice(7).trim();
}

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user.user_id),
      role: user.role || "CUSTOMER",
      type: "USER",
    },
    JWT_SECRET,
    { expiresIn: "7d" },
  );
}

function signLookupToken(phone) {
  return jwt.sign(
    {
      phone: normalizePhone(phone),
      type: "LOOKUP",
    },
    JWT_SECRET,
    { expiresIn: "15m" },
  );
}

function signResetToken(userId, emailOrPhone) {
  return jwt.sign(
    {
      sub: String(userId),
      target: emailOrPhone,
      type: "RESET_PASSWORD",
    },
    JWT_SECRET,
    { expiresIn: "10m" },
  );
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

async function loadUserById(userId) {
  const result = await query(
    `
    SELECT u.user_id, u.member_code, u.card_number, u.full_name, u.phone, u.email,
           u.dob, u.avatar_url, u.tier_id, u.points, u.role, u.is_verified,
           t.tier_name, t.discount_percent
    FROM users u
    LEFT JOIN loyalty_tiers t ON u.tier_id = t.tier_id
    WHERE u.user_id = $1
    `,
    [userId],
  );
  return result.rowCount > 0 ? result.rows[0] : null;
}

/**
 * Bắt buộc đăng nhập bằng JWT thành viên.
 */
async function requireAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({
      ok: false,
      code: "UNAUTHORIZED",
      message: "Vui lòng đăng nhập để tiếp tục.",
    });
  }

  try {
    const decoded = verifyToken(token);
    if (decoded.type !== "USER" || !decoded.sub) {
      return res.status(401).json({
        ok: false,
        code: "INVALID_TOKEN",
        message: "Token xác thực không hợp lệ.",
      });
    }

    const user = await loadUserById(decoded.sub);
    if (!user) {
      return res.status(401).json({
        ok: false,
        code: "USER_NOT_FOUND",
        message: "Tài khoản không còn tồn tại.",
      });
    }

    req.user = user;
    return next();
  } catch (err) {
    return res.status(401).json({
      ok: false,
      code: err.name === "TokenExpiredError" ? "SESSION_EXPIRED" : "INVALID_TOKEN",
      message: "Phiên đăng nhập đã hết hạn hoặc không hợp lệ.",
    });
  }
}

/**
 * Hỗ trợ song song Thành viên đã đăng nhập và Khách vãng lai.
 * Nếu có token hợp lệ -> gắn req.user; nếu không có token -> req.user = null.
 */
async function optionalAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    req.user = null;
    return next();
  }

  try {
    const decoded = verifyToken(token);
    if (decoded.type === "USER" && decoded.sub) {
      req.user = await loadUserById(decoded.sub);
    } else {
      req.user = null;
    }
  } catch (_) {
    req.user = null;
  }
  return next();
}

/**
 * Yêu cầu quyền Quản trị viên (users.role = 'ADMIN').
 */
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "ADMIN") {
    return res.status(403).json({
      ok: false,
      code: "FORBIDDEN",
      message: "Bạn không có quyền thực hiện thao tác quản trị này.",
    });
  }
  return next();
}

/**
 * Chấp nhận JWT thành viên HOẶC JWT phiên tra cứu OTP khách vãng lai (15 phút).
 */
async function requireLookupOrMember(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({
      ok: false,
      code: "UNAUTHORIZED",
      message: "Thiếu phiên xác minh.",
    });
  }

  if (token === "member" && process.env.ALLOW_MEMBER_BYPASS === "true") {
    const memberPhone = normalizePhone(req.headers["x-lookup-phone"]);
    if (!isValidVNPhone(memberPhone)) {
      return res.status(401).json({
        ok: false,
        code: "UNAUTHORIZED",
        message: "Thiếu số điện thoại thành viên.",
      });
    }
    req.lookupPhone = memberPhone;
    req.user = null;
    return next();
  }

  try {
    const decoded = verifyToken(token);
    if (decoded.type === "LOOKUP" && decoded.phone) {
      req.lookupPhone = normalizePhone(decoded.phone);
      req.user = null;
      return next();
    }

    if (decoded.type === "USER" && decoded.sub) {
      const user = await loadUserById(decoded.sub);
      if (!user) {
        return res.status(401).json({ ok: false, code: "UNAUTHORIZED" });
      }
      req.user = user;
      req.lookupPhone = normalizePhone(user.phone);
      return next();
    }

    return res.status(401).json({ ok: false, code: "INVALID_TOKEN" });
  } catch (err) {
    return res.status(401).json({
      ok: false,
      code: err.name === "TokenExpiredError" ? "SESSION_EXPIRED" : "INVALID_TOKEN",
      message: "Phiên xác minh đã hết hạn.",
    });
  }
}

module.exports = {
  signAccessToken,
  signLookupToken,
  signResetToken,
  verifyToken,
  requireAuth,
  optionalAuth,
  requireAdmin,
  requireLookupOrMember,
};
