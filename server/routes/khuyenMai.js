const express = require("express");
const { query } = require("../config/db");
const { requireAuth, optionalAuth } = require("../middlewares/auth");

const router = express.Router();

/**
 * GET /api/khuyen-mai
 */
router.get("/", optionalAuth, async (req, res, next) => {
  try {
    const channel = String(req.query.channel || "all").trim();
    const userId = req.user ? req.user.user_id : null;

    const params = [];
    let channelWhere = "";
    if (channel !== "all") {
      params.push(`%${channel}%`);
      channelWhere = `AND c.channel ILIKE $${params.length}`;
    }

    const result = await query(
      `
      SELECT c.code, c.title, c.label, c.description, c.img_url AS img,
             c.channel, c.tag AS "tagLabel", c.discount_type AS type,
             c.discount_value::int AS value, c.min_order_amount::int AS "minOrder",
             c.expires_at AS "expiresAt", c.is_active AS "isActive"
      FROM coupons c
      WHERE c.is_active = TRUE
        AND c.expires_at > NOW()
        ${channelWhere}
      ORDER BY c.code ASC
      `,
      params,
    );

    let savedSet = new Set();
    if (userId) {
      const savedRes = await query(
        "SELECT coupon_code FROM user_saved_coupons WHERE user_id = $1",
        [userId],
      );
      savedSet = new Set(savedRes.rows.map((r) => r.coupon_code));
    }

    const coupons = result.rows.map((c) => ({
      ...c,
      saved: savedSet.has(c.code),
    }));

    return res.json({ ok: true, coupons });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/khuyen-mai/luu/:code
 * Toggle lưu / bỏ lưu mã khuyến mãi cho thành viên.
 */
router.post("/luu/:code", requireAuth, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").trim().toUpperCase();
    const exists = await query(
      "SELECT code FROM coupons WHERE code = $1 AND is_active = TRUE",
      [code],
    );
    if (exists.rowCount === 0) {
      return res.status(404).json({ ok: false, code: "COUPON_NOT_FOUND" });
    }

    const del = await query(
      "DELETE FROM user_saved_coupons WHERE user_id = $1 AND coupon_code = $2",
      [req.user.user_id, code],
    );

    if (del.rowCount > 0) {
      return res.json({ ok: true, code, saved: false });
    }

    await query(
      "INSERT INTO user_saved_coupons (user_id, coupon_code) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [req.user.user_id, code],
    );
    return res.json({ ok: true, code, saved: true });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/khuyen-mai/kiem-tra
 * Kiểm tra hợp lệ mã ưu đãi chung (coupons) hoặc voucher cá nhân (user_vouchers).
 */
router.post("/kiem-tra", optionalAuth, async (req, res, next) => {
  try {
    const code = String(req.body?.code || "").trim().toUpperCase();
    const subtotal = Number(req.body?.subtotal || 0);
    const mode = req.body?.mode === "pickup" ? "dine" : "ship";
    const shipFee = mode === "ship" ? 25000 : 0;

    if (!code) {
      return res.status(400).json({ ok: false, code: "MISSING_CODE" });
    }

    // 1. Kiểm tra bảng coupons chung
    const cRes = await query("SELECT * FROM coupons WHERE code = $1", [code]);
    if (cRes.rowCount > 0) {
      const c = cRes.rows[0];
      if (!c.is_active || (c.expires_at && new Date(c.expires_at) < new Date())) {
        return res.json({
          ok: false,
          code: "COUPON_EXPIRED",
          expiredAt: c.expires_at,
          message: `Mã ${code} đã hết hạn.`,
        });
      }
      if (c.usage_limit != null && c.used_count >= c.usage_limit) {
        return res.json({ ok: false, code: "COUPON_LIMIT_REACHED", message: "Mã đã hết lượt sử dụng." });
      }
      if (!String(c.channel || "").includes(mode)) {
        return res.json({
          ok: false,
          code: "CHANNEL_NOT_MATCHED",
          message: `Mã ${code} không áp dụng cho hình thức đơn này.`,
        });
      }
      if (subtotal < Number(c.min_order_amount || 0)) {
        return res.json({
          ok: false,
          code: "MIN_ORDER_NOT_MET",
          minOrder: Number(c.min_order_amount),
          message: `Đơn tối thiểu ${Number(c.min_order_amount).toLocaleString("vi-VN")}đ để dùng mã ${code}.`,
        });
      }

      let discountAmount = 0;
      if (c.discount_type === "ship") discountAmount = shipFee;
      else if (c.discount_type === "percent") {
        discountAmount = Math.round((subtotal * Number(c.discount_value)) / 100);
        if (c.max_discount_amount) {
          discountAmount = Math.min(discountAmount, Number(c.max_discount_amount));
        }
      } else if (c.discount_type === "fixed") {
        discountAmount = Math.min(Number(c.discount_value), subtotal);
      }

      return res.json({
        ok: true,
        source: "COUPON",
        code: c.code,
        label: c.label,
        type: c.discount_type,
        value: Number(c.discount_value),
        discountAmount,
      });
    }

    // 2. Nếu user đã đăng nhập, kiểm tra tiếp voucher cá nhân
    if (req.user) {
      const vRes = await query(
        `
        SELECT uv.*, pr.discount_type, pr.discount_value, pr.max_discount
        FROM user_vouchers uv
        JOIN point_rewards pr ON uv.reward_id = pr.reward_id
        WHERE uv.voucher_code = $1 AND uv.user_id = $2
        `,
        [code, req.user.user_id],
      );
      if (vRes.rowCount > 0) {
        const v = vRes.rows[0];
        if (v.is_used) {
          return res.json({ ok: false, code: "VOUCHER_USED", message: "Mã ưu đãi đã được sử dụng." });
        }
        if (new Date(v.expires_at) < new Date()) {
          return res.json({ ok: false, code: "COUPON_EXPIRED", message: "Mã ưu đãi đã hết hạn." });
        }
        let discountAmount = 0;
        if (v.discount_type === "PERCENT") {
          discountAmount = Math.round((subtotal * Number(v.discount_value)) / 100);
          if (v.max_discount) {
            discountAmount = Math.min(discountAmount, Number(v.max_discount));
          }
        }
        return res.json({
          ok: true,
          source: "VOUCHER",
          code: v.voucher_code,
          label: v.name,
          discountAmount,
        });
      }
    }

    return res.json({
      ok: false,
      code: "COUPON_NOT_FOUND",
      message: `Mã ${code} không tồn tại hoặc không áp dụng cho đơn này.`,
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
