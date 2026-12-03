const crypto = require("crypto");
const { withTransaction } = require("../config/db");

const OTP_TTL_MIN = 5;
const OTP_RESEND_WAIT_SEC = 60;
const OTP_MAX_WRONG = 5;
const OTP_MAX_RESEND = 3;

const OTP_PEPPER =
  process.env.OTP_PEPPER || "fiabesco-otp-pepper-change-in-env";

function hashOtp(code, target, purpose) {
  return crypto
    .createHash("sha256")
    .update(`${code}:${target}:${purpose}:${OTP_PEPPER}`)
    .digest("hex");
}

/**
 * Tạo hoặc gửi lại mã OTP 6 số, lưu hash SHA-256 vào otp_verifications (khớp schema Supabase).
 */
async function sendOtp({
  target,
  purpose,
  payload = null,
}) {
  return withTransaction(async (client) => {
    const latestRes = await client.query(
      `
      SELECT otp_id, resend_count, attempts, expires_at, created_at, payload
      FROM otp_verifications
      WHERE target = $1 AND purpose = $2 AND is_used = FALSE
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE
      `,
      [target, purpose],
    );

    let nextResendCount = 0;
    let effectivePayload = payload;

    if (latestRes.rowCount > 0) {
      const latest = latestRes.rows[0];
      const elapsedSec =
        (Date.now() - new Date(latest.created_at).getTime()) / 1000;

      if ((latest.attempts || 0) >= OTP_MAX_WRONG && elapsedSec < 15 * 60) {
        return {
          ok: false,
          code: "LOCKED",
          retryAt: new Date(latest.created_at).getTime() + 15 * 60 * 1000,
          message: "Tạm khóa gửi/xác minh OTP 15 phút do nhập sai quá số lần cho phép.",
        };
      }

      if (elapsedSec < OTP_RESEND_WAIT_SEC) {
        return {
          ok: false,
          code: "COOLDOWN",
          waitSec: Math.ceil(OTP_RESEND_WAIT_SEC - elapsedSec),
          message: `Vui lòng chờ ${Math.ceil(OTP_RESEND_WAIT_SEC - elapsedSec)} giây trước khi gửi lại mã.`,
        };
      }

      if ((latest.resend_count || 0) >= OTP_MAX_RESEND) {
        return {
          ok: false,
          code: "RESEND_LIMIT",
          message: "Bạn đã đạt giới hạn gửi lại mã OTP cho phiên này.",
        };
      }

      nextResendCount = (latest.resend_count || 0) + 1;
      if (!effectivePayload && latest.payload) {
        effectivePayload = latest.payload;
      }

      await client.query(
        `
        UPDATE otp_verifications
        SET is_used = TRUE
        WHERE target = $1 AND purpose = $2 AND is_used = FALSE
        `,
        [target, purpose],
      );
    }

    const code = String(crypto.randomInt(100000, 1000000));

    await client.query(
      `
      INSERT INTO otp_verifications (
        purpose, target, otp_code, payload, attempts, resend_count, expires_at, is_used
      ) VALUES (
        $1, $2, $3, $4::jsonb, 0, $5, NOW() + ($6 || ' minutes')::interval, FALSE
      )
      `,
      [
        purpose,
        target,
        code,
        effectivePayload ? JSON.stringify(effectivePayload) : null,
        nextResendCount,
        String(OTP_TTL_MIN),
      ],
    );

    const response = {
      ok: true,
      resendIn: OTP_RESEND_WAIT_SEC,
      resendsLeft: Math.max(0, OTP_MAX_RESEND - nextResendCount),
    };

    if (process.env.NODE_ENV !== "production") {
      response.devCode = code;
    }

    return response;
  });
}

/**
 * Xác minh mã OTP 6 số, xử lý giới hạn 5 lần sai.
 */
async function verifyOtp({ target, purpose, code }) {
  const cleanCode = String(code || "").trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    return {
      ok: false,
      code: "INVALID_OTP_FORMAT",
      message: "Mã OTP phải gồm đúng 6 chữ số.",
    };
  }

  return withTransaction(async (client) => {
    const res = await client.query(
      `
      SELECT otp_id, otp_code, payload, attempts, expires_at, created_at
      FROM otp_verifications
      WHERE target = $1 AND purpose = $2 AND is_used = FALSE
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE
      `,
      [target, purpose],
    );

    if (res.rowCount === 0) {
      return {
        ok: false,
        code: "EXPIRED",
        message: "Không tìm thấy mã OTP hiệu lực. Vui lòng gửi lại mã mới.",
      };
    }

    const row = res.rows[0];
    if ((row.attempts || 0) >= OTP_MAX_WRONG) {
      return {
        ok: false,
        code: "LOCKED",
        message: "Bạn đã nhập sai quá 5 lần. Vui lòng thử lại sau 15 phút.",
      };
    }

    if (new Date(row.expires_at) < new Date()) {
      await client.query(
        "UPDATE otp_verifications SET is_used = TRUE WHERE otp_id = $1",
        [row.otp_id],
      );
      return {
        ok: false,
        code: "EXPIRED",
        message: "Mã OTP đã hết hạn (5 phút). Vui lòng bấm Gửi lại mã.",
      };
    }

    if (cleanCode !== String(row.otp_code).trim()) {
      const nextAttempts = (row.attempts || 0) + 1;
      await client.query(
        "UPDATE otp_verifications SET attempts = $1 WHERE otp_id = $2",
        [nextAttempts, row.otp_id],
      );

      if (nextAttempts >= OTP_MAX_WRONG) {
        return {
          ok: false,
          code: "LOCKED",
          message: `Bạn đã nhập sai ${OTP_MAX_WRONG} lần. Vui lòng thử lại sau 15 phút.`,
        };
      }

      return {
        ok: false,
        code: "WRONG",
        left: OTP_MAX_WRONG - nextAttempts,
        message: `Mã xác nhận không đúng. Bạn còn ${OTP_MAX_WRONG - nextAttempts} lần thử.`,
      };
    }

    await client.query(
      "UPDATE otp_verifications SET is_used = TRUE WHERE otp_id = $1",
      [row.otp_id],
    );

    return {
      ok: true,
      payload: row.payload || null,
    };
  });
}

module.exports = {
  sendOtp,
  verifyOtp,
  OTP_TTL_MIN,
  OTP_RESEND_WAIT_SEC,
  OTP_MAX_WRONG,
  OTP_MAX_RESEND,
};
