const express = require("express");
const { query, withTransaction, cleanupExpiredBookings } = require("../config/db");
const { optionalAuth, requireAuth, requireAdmin } = require("../middlewares/auth");
const { earnPoints } = require("../services/loyalty.service");

const router = express.Router();

/**
 * GET /api/dat-coc/tai-khoan
 * Lấy thông tin tài khoản ngân hàng nhận cọc VietQR từ bảng bank_accounts.
 */
router.get("/tai-khoan", async (_req, res, next) => {
  try {
    const result = await query(
      `
      SELECT bank_name, bin, account_no, account_name, transfer_prefix, is_demo
      FROM bank_accounts
      WHERE is_active = TRUE
      ORDER BY bank_id ASC
      LIMIT 1
      `,
    );

    if (result.rowCount === 0) {
      return res.status(404).json({
        ok: false,
        code: "BANK_NOT_CONFIGURED",
        message: "Chưa cấu hình tài khoản ngân hàng nhận cọc.",
      });
    }

    const b = result.rows[0];
    return res.json({
      ok: true,
      demo: Boolean(b.is_demo),
      bankName: b.bank_name,
      bin: b.bin,
      accountNo: b.account_no,
      accountName: b.account_name,
      transferPrefix: b.transfer_prefix,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/dat-coc/:bookingId/bao-da-chuyen
 * Khách bấm "Tôi đã chuyển khoản" -> chuyển holding -> pending và xóa hold_expires_at
 * để giữ bàn trong lúc chờ đối soát.
 */
router.post("/:bookingId/bao-da-chuyen", optionalAuth, async (req, res, next) => {
  try {
    const bookingCode = String(req.params.bookingId || "").trim();
    const method = String(req.body?.method || "bank").trim();
    const wallet = req.body?.wallet ? String(req.body.wallet).trim() : null;
    const paidVia = wallet ? `VietQR (${wallet.toUpperCase()})` : "VietQR";

    const outcome = await withTransaction(async (client) => {
      await cleanupExpiredBookings(client);

      const resRow = await client.query(
        `
        SELECT reservation_id, status
        FROM reservations
        WHERE booking_code = $1
        FOR UPDATE
        `,
        [bookingCode],
      );

      if (resRow.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "NOT_FOUND", message: "Không tìm thấy đơn đặt bàn." } };
      }

      const current = resRow.rows[0];
      if (current.status === "confirmed" || current.status === "done") {
        return { http: 200, body: { ok: true, status: "paid" } };
      }
      if (current.status === "expired" || current.status === "cancelled") {
        return {
          http: 400,
          body: {
            ok: false,
            code: "HOLD_EXPIRED",
            status: "expired",
            message: "Đơn giữ bàn đã hết hạn 5 phút. Vui lòng đặt lại bàn.",
          },
        };
      }
      if (current.status === "pending") {
        return { http: 200, body: { ok: true, status: "pending" } };
      }

      await client.query(
        `
        UPDATE reservations
        SET status = 'pending',
            hold_expires_at = NULL,
            paid_via = $1,
            transfer_reported_at = NOW(),
            updated_at = NOW()
        WHERE reservation_id = $2
        `,
        [paidVia || method, current.reservation_id],
      );

      return { http: 200, body: { ok: true, status: "pending" } };
    });

    return res.status(outcome.http).json(outcome.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/dat-coc/:bookingId/xac-nhan-sandbox
 * Giả lập đối soát ngân hàng (hoặc Admin xác nhận đã nhận cọc): pending/holding -> confirmed.
 */
router.post("/:bookingId/xac-nhan-sandbox", optionalAuth, async (req, res, next) => {
  try {
    const bookingCode = String(req.params.bookingId || "").trim();

    const updated = await withTransaction(async (client) => {
      const check = await client.query(
        `
        SELECT reservation_id, status
        FROM reservations
        WHERE booking_code = $1
        FOR UPDATE
        `,
        [bookingCode],
      );

      if (check.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "NOT_FOUND" } };
      }
      const row = check.rows[0];
      if (!["holding", "pending", "confirmed"].includes(row.status)) {
        return {
          http: 400,
          body: { ok: false, code: "INVALID_STATUS", message: "Trạng thái đơn không hợp lệ để xác nhận cọc." },
        };
      }

      await client.query(
        `
        UPDATE reservations
        SET status = 'confirmed',
            hold_expires_at = NULL,
            paid_at = COALESCE(paid_at, NOW()),
            paid_via = COALESCE(paid_via, 'VietQR'),
            updated_at = NOW()
        WHERE reservation_id = $1
        `,
        [row.reservation_id],
      );

      return { http: 200, body: { ok: true, status: "paid" } };
    });

    return res.status(updated.http).json(updated.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/dat-coc/:bookingId/hoan-tat (Admin đánh dấu khách đã dùng bữa -> cộng điểm 5%)
 */
router.post("/:bookingId/hoan-tat", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const bookingCode = String(req.params.bookingId || "").trim();
    const result = await withTransaction(async (client) => {
      const resRow = await client.query(
        `
        SELECT reservation_id, user_id, total_amount, status
        FROM reservations
        WHERE booking_code = $1
        FOR UPDATE
        `,
        [bookingCode],
      );
      if (resRow.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "NOT_FOUND" } };
      }
      const b = resRow.rows[0];
      if (b.status !== "confirmed") {
        return { http: 400, body: { ok: false, code: "INVALID_STATUS" } };
      }

      await client.query(
        "UPDATE reservations SET status = 'done', updated_at = NOW() WHERE reservation_id = $1",
        [b.reservation_id],
      );

      const loyalty = await earnPoints({
        client,
        userId: b.user_id,
        amount: b.total_amount,
        refType: "RESERVATION",
        refCode: bookingCode,
      });

      return { http: 200, body: { ok: true, status: "done", loyalty } };
    });

    return res.status(result.http).json(result.body);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
