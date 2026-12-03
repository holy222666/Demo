const express = require("express");
const bcrypt = require("bcryptjs");
const { query, withTransaction } = require("../config/db");
const {
  signAccessToken,
  signResetToken,
  verifyToken,
} = require("../middlewares/auth");
const {
  loginLimiter,
  otpSendLimiter,
  otpVerifyLimiter,
} = require("../middlewares/rateLimit");
const { sendOtp, verifyOtp } = require("../services/otp.service");
const { linkGuestHistoryToUser } = require("../services/loyalty.service");
const {
  normalizePhone,
  isValidVNPhone,
  isValidEmail,
  maskPhone,
} = require("../utils/phone");
const { generateMemberCode, generateCardNumber } = require("../utils/codeGen");

const router = express.Router();

const MAX_LOGIN_FAILS = 5;
const LOCK_MINUTES = 15;
const BCRYPT_ROUNDS = 10;

function isStrongPassword(pw) {
  return (
    typeof pw === "string" &&
    pw.length >= 8 &&
    /[a-z]/.test(pw) &&
    /[A-Z]/.test(pw) &&
    /\d/.test(pw)
  );
}

function isValidName(name) {
  const clean = String(name || "").trim();
  return (
    clean.length >= 2 &&
    !/[\d!@#$%^&*()_+=<>?/\\|{}[\]~`"]/.test(clean)
  );
}

function formatUserResponse(row) {
  return {
    userId: row.user_id,
    code: row.member_code,
    card: row.card_number,
    name: row.full_name,
    phone: row.phone,
    email: row.email,
    dob: row.dob ? new Date(row.dob).toISOString().slice(0, 10) : "",
    avatar: row.avatar_url || "",
    tierId: row.tier_id,
    tier: row.tier_name || (row.tier_id === "PLATINUM" ? "Bạch Kim" : row.tier_id === "GOLD" ? "Vàng" : "Bạc"),
    points: Number(row.points || 0),
    role: row.role,
  };
}

/**
 * POST /api/auth/dang-ky
 * Kiểm tra thông tin đăng ký, lưu payload tạm + gửi OTP 6 số (purpose = REGISTER).
 */
router.post("/dang-ky", otpSendLimiter, async (req, res, next) => {
  try {
    const fullName = String(req.body?.name || req.body?.fullName || "")
      .trim()
      .replace(/\s+/g, " ");
    const email = String(req.body?.email || "").trim().toLowerCase();
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || req.body?.pw || "");
    const acceptTerms = Boolean(req.body?.acceptTerms ?? true);

    if (!isValidName(fullName)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_NAME",
        message: "Họ tên không hợp lệ (tối thiểu 2 ký tự, không chứa số/ký tự đặc biệt).",
      });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_EMAIL",
        message: "Email không đúng định dạng.",
      });
    }
    if (!isValidVNPhone(phone)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_PHONE",
        message: "Số điện thoại phải gồm 10 chữ số và bắt đầu bằng 0.",
      });
    }
    if (!isStrongPassword(password)) {
      return res.status(400).json({
        ok: false,
        code: "WEAK_PASSWORD",
        message: "Mật khẩu cần tối thiểu 8 ký tự, gồm chữ hoa, chữ thường và chữ số.",
      });
    }
    if (!acceptTerms) {
      return res.status(400).json({
        ok: false,
        code: "TERMS_REQUIRED",
        message: "Vui lòng đồng ý với Điều khoản sử dụng.",
      });
    }

    const existing = await query(
      "SELECT email, phone FROM users WHERE LOWER(email) = $1 OR phone = $2",
      [email, phone],
    );
    if (existing.rowCount > 0) {
      const emailTaken = existing.rows.some((r) => r.email?.toLowerCase() === email);
      const phoneTaken = existing.rows.some((r) => r.phone === phone);
      return res.status(409).json({
        ok: false,
        code: emailTaken && phoneTaken ? "EMAIL_AND_PHONE_EXISTS" : emailTaken ? "EMAIL_EXISTS" : "PHONE_EXISTS",
        message: "Email hoặc số điện thoại này đã được đăng ký.",
      });
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const otpResult = await sendOtp({
      target: phone,
      purpose: "REGISTER",
      payload: { fullName, email, phone, passwordHash },
    });

    if (!otpResult.ok) {
      return res.status(429).json(otpResult);
    }

    return res.json({
      ...otpResult,
      target: phone,
      targetMask: maskPhone(phone),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/otp/gui
 * Gửi lại / gửi mới OTP cho REGISTER, VERIFY_ACCOUNT, RESET_PASSWORD, UPDATE_CONTACT.
 */
router.post("/otp/gui", otpSendLimiter, async (req, res, next) => {
  try {
    const rawTarget = String(req.body?.target || req.body?.id || "").trim();
    const purpose = String(req.body?.purpose || "RESET_PASSWORD").toUpperCase();
    const allowedPurposes = [
      "REGISTER",
      "VERIFY_ACCOUNT",
      "RESET_PASSWORD",
      "UPDATE_CONTACT",
    ];
    if (!allowedPurposes.includes(purpose)) {
      return res.status(400).json({ ok: false, code: "INVALID_PURPOSE" });
    }

    const isEmailTarget = isValidEmail(rawTarget);
    const target = isEmailTarget
      ? rawTarget.toLowerCase()
      : normalizePhone(rawTarget);

    if (!isEmailTarget && !isValidVNPhone(target)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_TARGET",
        message: "Email hoặc số điện thoại không hợp lệ.",
      });
    }

    let userId = null;
    let otpTarget = target;
    let channel = isEmailTarget ? "EMAIL" : "PHONE";

    if (purpose === "RESET_PASSWORD" || purpose === "VERIFY_ACCOUNT") {
      const userRes = await query(
        "SELECT user_id, phone, email FROM users WHERE LOWER(email) = $1 OR phone = $2 LIMIT 1",
        [target, target],
      );
      if (userRes.rowCount === 0) {
        return res.status(404).json({
          ok: false,
          code: "ACCOUNT_NOT_FOUND",
          message: "Không tìm thấy tài khoản với thông tin này.",
        });
      }
      userId = userRes.rows[0].user_id;
      if (purpose === "RESET_PASSWORD" && userRes.rows[0].phone) {
        otpTarget = userRes.rows[0].phone;
        channel = "PHONE";
      }
    }

    const otpResult = await sendOtp({
      target: otpTarget,
      purpose,
      payload: userId ? { userId } : null,
    });

    if (!otpResult.ok) {
      return res.status(400).json(otpResult);
    }

    return res.json({
      ...otpResult,
      target: otpTarget,
      targetMask: channel === "PHONE" ? maskPhone(otpTarget) : otpTarget,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/otp/xac-minh
 * Xác minh OTP 6 số và hoàn tất hành động theo purpose.
 */
router.post("/otp/xac-minh", otpVerifyLimiter, async (req, res, next) => {
  try {
    const rawTarget = String(req.body?.target || "").trim();
    const purpose = String(req.body?.purpose || "").toUpperCase();
    const code = String(req.body?.code || "").trim();
    const target = isValidEmail(rawTarget)
      ? rawTarget.toLowerCase()
      : normalizePhone(rawTarget);

    const verified = await verifyOtp({ target, purpose, code });
    if (!verified.ok) {
      return res.status(400).json(verified);
    }

    if (purpose === "REGISTER") {
      const p = verified.payload;
      if (!p || !p.email || !p.phone || !p.passwordHash) {
        return res.status(400).json({
          ok: false,
          code: "INVALID_REGISTER_PAYLOAD",
          message: "Dữ liệu đăng ký không còn hiệu lực, vui lòng đăng ký lại.",
        });
      }

      const created = await withTransaction(async (client) => {
        const userInsert = await client.query(
          `
          INSERT INTO users (
            member_code, card_number, full_name, phone, email, password_hash,
            tier_id, points, role, is_verified
          ) VALUES ($1, $2, $3, $4, $5, $6, 'SILVER', 100, 'CUSTOMER', TRUE)
          RETURNING *
          `,
          [
            generateMemberCode(),
            generateCardNumber(),
            p.fullName,
            p.phone,
            p.email,
            p.passwordHash,
          ],
        );
        const newUser = userInsert.rows[0];

        await client.query(
          `
          INSERT INTO point_logs (user_id, title, points_delta, ref_type)
          VALUES ($1, 'Quà chào mừng thành viên', 100, 'WELCOME')
          `,
          [newUser.user_id],
        );

        await linkGuestHistoryToUser(client, newUser.user_id, newUser.phone);
        return newUser;
      });

      const token = signAccessToken(created);
      return res.status(201).json({
        ok: true,
        token,
        user: formatUserResponse(created),
      });
    }

    if (purpose === "VERIFY_ACCOUNT") {
      const targetUserId = verified.payload?.userId;
      const updated = await withTransaction(async (client) => {
        const uRes = await client.query(
          targetUserId
            ? "UPDATE users SET is_verified = TRUE, updated_at = NOW() WHERE user_id = $1 RETURNING *"
            : "UPDATE users SET is_verified = TRUE, updated_at = NOW() WHERE phone = $1 OR LOWER(email) = $1 RETURNING *",
          [targetUserId || target],
        );
        const u = uRes.rows[0];
        if (u && u.phone) {
          await linkGuestHistoryToUser(client, u.user_id, u.phone);
        }
        return u;
      });
      const token = signAccessToken(updated);
      return res.json({
        ok: true,
        token,
        user: formatUserResponse(updated),
      });
    }

    if (purpose === "RESET_PASSWORD") {
      let targetUserId = verified.payload?.userId;
      if (!targetUserId) {
        const uRes = await query(
          "SELECT user_id FROM users WHERE phone = $1 OR LOWER(email) = $1 LIMIT 1",
          [target],
        );
        targetUserId = uRes.rows[0]?.user_id;
      }
      const resetToken = signResetToken(targetUserId, target);
      return res.json({ ok: true, resetToken });
    }

    if (purpose === "UPDATE_CONTACT") {
      const p = verified.payload || {};
      const updatedRes = await query(
        `
        UPDATE users
        SET full_name = COALESCE($1, full_name),
            dob = COALESCE($2::date, dob),
            phone = COALESCE($3, phone),
            email = COALESCE($4, email),
            avatar_url = COALESCE($5, avatar_url),
            updated_at = NOW()
        WHERE user_id = $6
        RETURNING *
        `,
        [
          p.fullName || null,
          p.dob || null,
          p.phone || null,
          p.email || null,
          p.avatarUrl || null,
          p.userId,
        ],
      );
      return res.json({
        ok: true,
        user: formatUserResponse(updatedRes.rows[0]),
      });
    }

    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/dang-nhap
 */
router.post("/dang-nhap", loginLimiter, async (req, res, next) => {
  try {
    const rawId = String(req.body?.identifier || req.body?.id || "").trim();
    const password = String(req.body?.password || req.body?.pw || "");
    if (!rawId || !password) {
      return res.status(400).json({
        ok: false,
        code: "MISSING_CREDENTIALS",
        message: "Vui lòng nhập email/số điện thoại và mật khẩu.",
      });
    }

    const normalizedId = isValidEmail(rawId)
      ? rawId.toLowerCase()
      : normalizePhone(rawId);

    const userRes = await query(
      `
      SELECT u.*, t.tier_name
      FROM users u
      LEFT JOIN loyalty_tiers t ON u.tier_id = t.tier_id
      WHERE LOWER(u.email) = $1 OR u.phone = $2
      LIMIT 1
      `,
      [normalizedId, normalizedId],
    );

    if (userRes.rowCount === 0) {
      return res.status(404).json({
        ok: false,
        code: "ACCOUNT_NOT_FOUND",
        message: "Tài khoản chưa được đăng ký.",
      });
    }

    const user = userRes.rows[0];
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      return res.status(423).json({
        ok: false,
        code: "ACCOUNT_LOCKED",
        lockedUntil: new Date(user.locked_until).getTime(),
        message: `Tài khoản đang tạm khóa do nhập sai ${MAX_LOGIN_FAILS} lần.`,
      });
    }

    if (!user.password_hash) {
      return res.status(400).json({
        ok: false,
        code: "OAUTH_ONLY_ACCOUNT",
        message: "Tài khoản này đăng nhập bằng Google/Facebook.",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      const nextFails = (user.failed_login_attempts || 0) + 1;
      if (nextFails >= MAX_LOGIN_FAILS) {
        const lockRes = await query(
          `
          UPDATE users
          SET failed_login_attempts = 0,
              locked_until = NOW() + ($1 || ' minutes')::interval,
              updated_at = NOW()
          WHERE user_id = $2
          RETURNING locked_until
          `,
          [String(LOCK_MINUTES), user.user_id],
        );
        return res.status(423).json({
          ok: false,
          code: "ACCOUNT_LOCKED",
          lockedUntil: new Date(lockRes.rows[0].locked_until).getTime(),
          message: `Bạn đã nhập sai mật khẩu ${MAX_LOGIN_FAILS} lần. Tài khoản tạm khóa ${LOCK_MINUTES} phút.`,
        });
      }

      await query(
        "UPDATE users SET failed_login_attempts = $1, updated_at = NOW() WHERE user_id = $2",
        [nextFails, user.user_id],
      );
      return res.status(401).json({
        ok: false,
        code: "WRONG_PASSWORD",
        attemptsLeft: MAX_LOGIN_FAILS - nextFails,
        message: `Mật khẩu không đúng. Bạn còn ${MAX_LOGIN_FAILS - nextFails} lần thử.`,
      });
    }

    if (!user.is_verified) {
      return res.status(403).json({
        ok: false,
        code: "ACCOUNT_UNVERIFIED",
        phoneMask: maskPhone(user.phone),
        message: "Tài khoản chưa xác thực số điện thoại.",
      });
    }

    await query(
      "UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE user_id = $1",
      [user.user_id],
    );

    const token = signAccessToken(user);
    return res.json({
      ok: true,
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/oauth
 * Đăng nhập / tạo tài khoản qua Google hoặc Facebook.
 */
router.post("/oauth", async (req, res, next) => {
  try {
    const provider = String(req.body?.provider || "").toLowerCase();
    const oauthId = String(req.body?.oauthId || "").trim();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const fullName = String(req.body?.fullName || req.body?.name || "Thành viên Fiabesco").trim();
    const avatarUrl = req.body?.avatarUrl || null;

    if (!["google", "facebook"].includes(provider) || !email || !isValidEmail(email)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_OAUTH_PAYLOAD",
        message: "Thông tin xác thực OAuth không hợp lệ.",
      });
    }

    const user = await withTransaction(async (client) => {
      const existing = await client.query(
        `
        SELECT u.*, t.tier_name
        FROM users u
        LEFT JOIN loyalty_tiers t ON u.tier_id = t.tier_id
        WHERE (u.oauth_provider = $1 AND u.oauth_provider_id = $2) OR LOWER(u.email) = $3
        LIMIT 1
        `,
        [provider, oauthId || email, email],
      );

      if (existing.rowCount > 0) {
        return existing.rows[0];
      }

      const inserted = await client.query(
        `
        INSERT INTO users (
          member_code, card_number, full_name, email, password_hash,
          oauth_provider, oauth_provider_id, avatar_url, tier_id, points, role, is_verified
        ) VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, 'SILVER', 100, 'CUSTOMER', TRUE)
        RETURNING *
        `,
        [
          generateMemberCode(),
          generateCardNumber(),
          fullName,
          email,
          provider,
          oauthId || email,
          avatarUrl,
        ],
      );
      const created = inserted.rows[0];

      await client.query(
        `
        INSERT INTO point_logs (user_id, title, points_delta, ref_type)
        VALUES ($1, 'Quà chào mừng thành viên', 100, 'WELCOME')
        `,
        [created.user_id],
      );
      return created;
    });

    const token = signAccessToken(user);
    return res.json({
      ok: true,
      token,
      user: formatUserResponse(user),
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/auth/quen-mat-khau
 * Đặt lại mật khẩu mới sau khi đã xác minh OTP (sử dụng resetToken).
 */
router.post("/quen-mat-khau", async (req, res, next) => {
  try {
    const resetToken = String(req.body?.resetToken || "").trim();
    const newPassword = String(req.body?.newPassword || req.body?.pw || "");

    if (!resetToken) {
      return res.status(401).json({ ok: false, code: "MISSING_RESET_TOKEN" });
    }
    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({
        ok: false,
        code: "WEAK_PASSWORD",
        message: "Mật khẩu mới cần tối thiểu 8 ký tự, gồm chữ hoa, chữ thường và số.",
      });
    }

    let decoded;
    try {
      decoded = verifyToken(resetToken);
    } catch (_) {
      return res.status(401).json({
        ok: false,
        code: "RESET_TOKEN_EXPIRED",
        message: "Phiên đặt lại mật khẩu đã hết hạn.",
      });
    }

    if (decoded.type !== "RESET_PASSWORD" || !decoded.sub) {
      return res.status(401).json({ ok: false, code: "INVALID_RESET_TOKEN" });
    }

    const userRes = await query(
      "SELECT user_id, password_hash FROM users WHERE user_id = $1",
      [decoded.sub],
    );
    if (userRes.rowCount === 0) {
      return res.status(404).json({ ok: false, code: "USER_NOT_FOUND" });
    }

    if (
      userRes.rows[0].password_hash &&
      (await bcrypt.compare(newPassword, userRes.rows[0].password_hash))
    ) {
      return res.status(400).json({
        ok: false,
        code: "SAME_AS_OLD_PASSWORD",
        message: "Mật khẩu mới không được trùng mật khẩu cũ.",
      });
    }

    const nextHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await query(
      `
      UPDATE users
      SET password_hash = $1,
          failed_login_attempts = 0,
          locked_until = NULL,
          updated_at = NOW()
      WHERE user_id = $2
      `,
      [nextHash, decoded.sub],
    );

    return res.json({
      ok: true,
      message: "Đặt lại mật khẩu thành công.",
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
