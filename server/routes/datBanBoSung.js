const express = require("express");
const { query, cleanupExpiredBookings } = require("../config/db");
const { normalizePhone, isValidVNPhone } = require("../utils/phone");

const router = express.Router();

/**
 * GET /api/dat-ban/:bookingId
 * Lấy chi tiết đơn giữ chỗ phục vụ trang Thanh toán đặt cọc (thanh_toan_dat_coc.html).
 */
router.get("/:bookingId", async (req, res, next) => {
  try {
    await cleanupExpiredBookings();

    const bookingCode = String(req.params.bookingId || "").trim();
    const result = await query(
      `
      SELECT
        r.booking_code, r.res_date, r.slot_id, r.start_at, r.duration_min,
        r.guests, r.table_id, t.floor_id, z.zone_name,
        r.package_id, p.name AS package_name,
        r.customer_name, r.customer_phone, r.customer_note,
        r.table_fee, r.package_fee, r.discount_amount, r.total_amount, r.deposit_amount,
        r.status, r.hold_expires_at, r.paid_via, r.paid_at,
        s.start_time, s.end_time
      FROM reservations r
      LEFT JOIN restaurant_tables t ON r.table_id = t.table_id
      LEFT JOIN table_zones z ON t.zone_code = z.zone_code
      LEFT JOIN setup_packages p ON r.package_id = p.package_id
      LEFT JOIN booking_slots s ON r.slot_id = s.slot_id
      WHERE r.booking_code = $1
      `,
      [bookingCode],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({
        ok: false,
        code: "BOOKING_NOT_FOUND",
        message: "Không tìm thấy đơn đặt bàn.",
      });
    }

    const row = result.rows[0];
    const slotLabel =
      row.start_time && row.end_time
        ? `${String(row.start_time).slice(0, 5)} – ${String(row.end_time).slice(0, 5)}`
        : row.slot_id;

    return res.json({
      ok: true,
      bookingId: row.booking_code,
      status: row.status === "confirmed" ? "paid" : row.status,
      rawStatus: row.status,
      holdExpiresAt: row.hold_expires_at
        ? new Date(row.hold_expires_at).toISOString()
        : null,
      date: new Date(row.res_date).toISOString().slice(0, 10),
      slotId: row.slot_id,
      slot: slotLabel,
      guests: row.guests,
      tableId: row.table_id,
      floor: row.floor_id || 1,
      zone: row.zone_name || "",
      packageId: row.package_id,
      packageName: row.package_name || "Mặc định",
      customer: {
        name: row.customer_name,
        phone: row.customer_phone,
        note: row.customer_note || "",
      },
      preview: {
        tableFee: Number(row.table_fee),
        pkgFee: Number(row.package_fee),
        discount: Number(row.discount_amount || 0),
        total: Number(row.total_amount),
        deposit: Number(row.deposit_amount),
      },
      total: Number(row.total_amount),
      deposit: Number(row.deposit_amount),
      paidVia: row.paid_via,
      paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/dat-ban/:bookingId
 * Sửa thông tin người đặt khi đơn đang ở trạng thái holding/pending.
 */
router.patch("/:bookingId", async (req, res, next) => {
  try {
    await cleanupExpiredBookings();

    const bookingCode = String(req.params.bookingId || "").trim();
    const customer = req.body?.customer || req.body || {};
    const name = String(customer.name || "").trim();
    const phone = normalizePhone(customer.phone);
    const note = String(customer.note || "").trim().slice(0, 500);

    if (!name) {
      return res.status(400).json({ ok: false, message: "Vui lòng nhập họ tên." });
    }
    if (!isValidVNPhone(phone)) {
      return res.status(400).json({
        ok: false,
        message: "Số điện thoại không hợp lệ (10 chữ số, bắt đầu bằng 0).",
      });
    }

    const updated = await query(
      `
      UPDATE reservations
      SET customer_name = $1,
          customer_phone = $2,
          customer_note = $3,
          updated_at = NOW()
      WHERE booking_code = $4
        AND status IN ('holding', 'pending')
      RETURNING booking_code, customer_name, customer_phone, customer_note
      `,
      [name, phone, note, bookingCode],
    );

    if (updated.rowCount === 0) {
      return res.status(400).json({
        ok: false,
        code: "CANNOT_UPDATE",
        message: "Đơn đặt bàn không tồn tại hoặc đã hết hạn giữ chỗ.",
      });
    }

    return res.json({
      ok: true,
      customer: {
        name: updated.rows[0].customer_name,
        phone: updated.rows[0].customer_phone,
        note: updated.rows[0].customer_note || "",
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/dat-ban/:bookingId/huy-giu
 * Giải phóng sớm bàn đang giữ chỗ (holding -> expired).
 */
router.post("/:bookingId/huy-giu", async (req, res, next) => {
  try {
    const bookingCode = String(req.params.bookingId || "").trim();
    await query(
      `
      UPDATE reservations
      SET status = 'expired', updated_at = NOW()
      WHERE booking_code = $1 AND status = 'holding'
      `,
      [bookingCode],
    );
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
