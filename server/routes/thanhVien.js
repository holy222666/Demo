const express = require("express");
const bcrypt = require("bcryptjs");
const { query, withTransaction } = require("../config/db");
const { requireAuth } = require("../middlewares/auth");
const { sendOtp } = require("../services/otp.service");
const {
  normalizePhone,
  isValidVNPhone,
  isValidEmail,
  maskPhone,
} = require("../utils/phone");
const { generateVoucherCode } = require("../utils/codeGen");

const router = express.Router();
router.use(requireAuth);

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

/**
 * GET /api/thanh-vien/ho-so
 */
router.get("/ho-so", async (req, res, next) => {
  try {
    const userId = req.user.user_id;
    const phone = normalizePhone(req.user.phone);

    const [favRes, voucherRes, upcomingRes, activeOrderRes] = await Promise.all([
      query("SELECT COUNT(*)::int AS cnt FROM favorite_dishes WHERE user_id = $1", [userId]),
      query(
        "SELECT COUNT(*)::int AS cnt FROM user_vouchers WHERE user_id = $1 AND is_used = FALSE AND expires_at > NOW()",
        [userId],
      ),
      query(
        `
        SELECT COUNT(*)::int AS cnt
        FROM reservations
        WHERE (user_id = $1 OR customer_phone = $2)
          AND status IN ('pending', 'confirmed')
          AND start_at > NOW() - INTERVAL '90 minutes'
        `,
        [userId, phone],
      ),
      query(
        `
        SELECT COUNT(*)::int AS cnt
        FROM orders
        WHERE (user_id = $1 OR receiver_phone = $2)
          AND status IN ('placed', 'cooking', 'shipping')
        `,
        [userId, phone],
      ),
    ]);

    return res.json({
      ok: true,
      user: {
        userId: req.user.user_id,
        code: req.user.member_code,
        card: req.user.card_number,
        name: req.user.full_name,
        phone: req.user.phone,
        email: req.user.email,
        dob: req.user.dob ? new Date(req.user.dob).toISOString().slice(0, 10) : "",
        avatar: req.user.avatar_url || "",
        tierId: req.user.tier_id,
        tier: req.user.tier_name,
        points: Number(req.user.points || 0),
      },
      summary: {
        favoriteCount: favRes.rows[0].cnt,
        validVoucherCount: voucherRes.rows[0].cnt,
        upcomingBookingCount: upcomingRes.rows[0].cnt,
        activeOrderCount: activeOrderRes.rows[0].cnt,
      },
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /api/thanh-vien/ho-so
 * Cập nhật thông tin cá nhân; nếu đổi SĐT hoặc Email thì yêu cầu xác thực OTP.
 */
router.put("/ho-so", async (req, res, next) => {
  try {
    const userId = req.user.user_id;
    const fullName = String(req.body?.name || req.body?.fullName || "")
      .trim()
      .replace(/\s+/g, " ");
    const dob = req.body?.dob ? String(req.body.dob).trim() : null;
    const email = String(req.body?.email || req.user.email || "")
      .trim()
      .toLowerCase();
    const phone = normalizePhone(req.body?.phone || req.user.phone);
    const avatarUrl =
      req.body?.avatar !== undefined ? req.body.avatar : req.user.avatar_url;

    if (!fullName || fullName.length < 2 || /[\d!@#$%^&*()_+=<>?/\\|{}[\]~`"]/.test(fullName)) {
      return res.status(400).json({ ok: false, code: "INVALID_NAME", message: "Họ tên không hợp lệ." });
    }
    if (dob) {
      const dobDate = new Date(`${dob}T00:00:00Z`);
      const ageYears = (Date.now() - dobDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
      if (Number.isNaN(dobDate.getTime()) || dobDate > new Date() || ageYears < 13) {
        return res.status(400).json({
          ok: false,
          code: "INVALID_DOB",
          message: "Ngày sinh không hợp lệ (thành viên cần từ 13 tuổi trở lên).",
        });
      }
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ ok: false, code: "INVALID_EMAIL", message: "Email không đúng định dạng." });
    }
    if (!isValidVNPhone(phone)) {
      return res.status(400).json({ ok: false, code: "INVALID_PHONE", message: "Số điện thoại không hợp lệ." });
    }

    const phoneChanged = phone !== normalizePhone(req.user.phone);
    const emailChanged = email !== String(req.user.email || "").toLowerCase();

    if (phoneChanged || emailChanged) {
      const dupRes = await query(
        "SELECT user_id FROM users WHERE user_id <> $1 AND (phone = $2 OR LOWER(email) = $3)",
        [userId, phone, email],
      );
      if (dupRes.rowCount > 0) {
        return res.status(409).json({
          ok: false,
          code: "CONTACT_IN_USE",
          message: "Số điện thoại hoặc email này đã được tài khoản khác sử dụng.",
        });
      }

      const target = phoneChanged ? phone : email;
      const otpRes = await sendOtp({
        target,
        purpose: "UPDATE_CONTACT",
        payload: { userId, fullName, dob, phone, email, avatarUrl },
      });

      if (!otpRes.ok) {
        return res.status(400).json(otpRes);
      }

      return res.json({
        ...otpRes,
        requireOtp: true,
        target,
        targetMask: phoneChanged ? maskPhone(target) : target,
      });
    }

    const updatedRes = await query(
      `
      UPDATE users
      SET full_name = $1,
          dob = $2::date,
          avatar_url = $3,
          updated_at = NOW()
      WHERE user_id = $4
      RETURNING user_id, member_code, card_number, full_name, phone, email, dob, avatar_url, tier_id, points
      `,
      [fullName, dob, avatarUrl, userId],
    );

    return res.json({
      ok: true,
      requireOtp: false,
      user: updatedRes.rows[0],
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * PUT /api/thanh-vien/mat-khau
 */
router.put("/mat-khau", async (req, res, next) => {
  try {
    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({
        ok: false,
        code: "WEAK_PASSWORD",
        message: "Mật khẩu mới cần tối thiểu 8 ký tự, gồm chữ hoa, chữ thường và số.",
      });
    }

    const userRes = await query(
      "SELECT user_id, password_hash FROM users WHERE user_id = $1",
      [req.user.user_id],
    );
    const hash = userRes.rows[0]?.password_hash;
    if (!hash) {
      return res.status(400).json({
        ok: false,
        code: "OAUTH_ONLY_ACCOUNT",
        message: "Tài khoản đăng nhập qua Google/Facebook chưa có mật khẩu riêng.",
      });
    }

    if (!(await bcrypt.compare(currentPassword, hash))) {
      return res.status(400).json({
        ok: false,
        code: "WRONG_CURRENT_PASSWORD",
        message: "Mật khẩu hiện tại không chính xác.",
      });
    }

    if (await bcrypt.compare(newPassword, hash)) {
      return res.status(400).json({
        ok: false,
        code: "SAME_AS_OLD_PASSWORD",
        message: "Mật khẩu mới không được trùng mật khẩu cũ.",
      });
    }

    const nextHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await query(
      "UPDATE users SET password_hash = $1, updated_at = NOW() WHERE user_id = $2",
      [nextHash, req.user.user_id],
    );

    return res.json({ ok: true, message: "Đổi mật khẩu thành công." });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/thanh-vien/the
 * Thông tin thẻ thành viên, hạng thẻ, danh mục quà đổi điểm & sao kê điểm.
 */
router.get("/the", async (req, res, next) => {
  try {
    const [tiersRes, rewardsRes, logsRes] = await Promise.all([
      query("SELECT * FROM loyalty_tiers ORDER BY min_points ASC"),
      query("SELECT * FROM point_rewards WHERE is_active = TRUE ORDER BY points_cost ASC"),
      query(
        `
        SELECT log_id, title AS description, points_delta, ref_type, ref_code, created_at
        FROM point_logs
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 50
        `,
        [req.user.user_id],
      ),
    ]);

    return res.json({
      ok: true,
      card: {
        memberCode: req.user.member_code,
        cardNumber: req.user.card_number,
        fullName: req.user.full_name,
        tierId: req.user.tier_id,
        tierName: req.user.tier_name,
        points: Number(req.user.points || 0),
      },
      tiers: tiersRes.rows,
      rewards: rewardsRes.rows,
      logs: logsRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/thanh-vien/doi-diem
 * Đổi điểm KHTT lấy voucher cá nhân (khóa dòng FOR UPDATE tránh trừ trùng).
 */
router.post("/doi-diem", async (req, res, next) => {
  try {
    const rewardId = String(req.body?.rewardId || "").trim();
    if (!rewardId) {
      return res.status(400).json({ ok: false, code: "MISSING_REWARD_ID" });
    }

    const result = await withTransaction(async (client) => {
      const rewardRes = await client.query(
        "SELECT * FROM point_rewards WHERE reward_id = $1 AND is_active = TRUE",
        [rewardId],
      );
      if (rewardRes.rowCount === 0) {
        const err = new Error("Quà ưu đãi không tồn tại.");
        err.status = 404;
        err.code = "REWARD_NOT_FOUND";
        throw err;
      }
      const reward = rewardRes.rows[0];

      const userRes = await client.query(
        "SELECT user_id, points FROM users WHERE user_id = $1 FOR UPDATE",
        [req.user.user_id],
      );
      const currentPoints = Number(userRes.rows[0].points || 0);
      if (currentPoints < reward.points_cost) {
        const err = new Error("Điểm tích lũy chưa đủ để đổi ưu đãi này.");
        err.status = 400;
        err.code = "INSUFFICIENT_POINTS";
        throw err;
      }

      const nextPoints = currentPoints - reward.points_cost;
      const voucherCode = generateVoucherCode(reward.code_prefix);

      const voucherRes = await client.query(
        `
        INSERT INTO user_vouchers (
          user_id, reward_id, voucher_code, name, expires_at
        ) VALUES (
          $1, $2, $3, $4, NOW() + ($5 || ' days')::interval
        )
        RETURNING voucher_id, reward_id, voucher_code, name AS voucher_name, redeemed_at, expires_at
        `,
        [
          req.user.user_id,
          reward.reward_id,
          voucherCode,
          reward.name,
          String(reward.valid_days || 30),
        ],
      );

      await client.query(
        "UPDATE users SET points = $1, updated_at = NOW() WHERE user_id = $2",
        [nextPoints, req.user.user_id],
      );

      await client.query(
        `
        INSERT INTO point_logs (user_id, title, points_delta, ref_type, ref_code)
        VALUES ($1, $2, $3, 'REDEEM', $4)
        `,
        [
          req.user.user_id,
          `Đổi ${reward.name}`,
          -reward.points_cost,
          voucherCode,
        ],
      );

      return { points: nextPoints, voucher: voucherRes.rows[0] };
    });

    return res.status(201).json({
      ok: true,
      points: result.points,
      voucher: result.voucher,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/thanh-vien/uu-dai
 */
router.get("/uu-dai", async (req, res, next) => {
  try {
    const [vouchersRes, savedCouponsRes, tiersRes] = await Promise.all([
      query(
        `
        SELECT voucher_id, reward_id, voucher_code, name AS voucher_name,
               redeemed_at AS issued_at, expires_at, is_used, used_at
        FROM user_vouchers
        WHERE user_id = $1
        ORDER BY is_used ASC, (expires_at < NOW()) ASC, redeemed_at DESC
        `,
        [req.user.user_id],
      ),
      query(
        `
        SELECT c.*
        FROM user_saved_coupons sc
        JOIN coupons c ON sc.coupon_code = c.code
        WHERE sc.user_id = $1
        ORDER BY sc.saved_at DESC
        `,
        [req.user.user_id],
      ),
      query("SELECT * FROM loyalty_tiers ORDER BY min_points ASC"),
    ]);

    return res.json({
      ok: true,
      points: Number(req.user.points || 0),
      tierId: req.user.tier_id,
      vouchers: vouchersRes.rows,
      savedCoupons: savedCouponsRes.rows,
      tiers: tiersRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/thanh-vien/lich-su
 * Trả toàn bộ lịch sử đặt bàn & đơn giao hàng của thành viên.
 */
router.get("/lich-su", async (req, res, next) => {
  try {
    const userId = req.user.user_id;
    const phone = normalizePhone(req.user.phone);

    const [bookingsRes, ordersRes] = await Promise.all([
      query(
        `
        SELECT
          r.booking_code, r.status, r.start_at, r.duration_min, r.guests,
          r.table_id, t.floor_id, z.zone_name,
          r.package_id, p.name AS package_name,
          r.deposit_amount, r.paid_via, r.paid_at,
          r.rescheduled_count, r.prev_start_at, r.refund_amount,
          r.customer_name, r.customer_phone
        FROM reservations r
        LEFT JOIN restaurant_tables t ON r.table_id = t.table_id
        LEFT JOIN table_zones z ON t.zone_code = z.zone_code
        LEFT JOIN setup_packages p ON r.package_id = p.package_id
        WHERE r.user_id = $1 OR ($2 <> '' AND r.customer_phone = $2)
        ORDER BY r.start_at DESC
        `,
        [userId, phone],
      ),
      query(
        `
        SELECT o.*,
          COALESCE(
            json_agg(
              json_build_object(
                'id', COALESCE(oi.dish_id, oi.combo_id),
                'dishId', oi.dish_id,
                'comboId', oi.combo_id,
                'name', oi.item_name,
                'img', COALESCE(d.main_img_url, c.img_url, ''),
                'opt', oi.option_label,
                'qty', oi.quantity,
                'price', oi.unit_price
              ) ORDER BY oi.order_item_id
            ) FILTER (WHERE oi.order_item_id IS NOT NULL),
            '[]'
          ) AS items
        FROM orders o
        LEFT JOIN order_items oi ON o.order_id = oi.order_id
        LEFT JOIN dishes d ON oi.dish_id = d.dish_id
        LEFT JOIN combos c ON oi.combo_id = c.combo_id
        WHERE o.user_id = $1 OR ($2 <> '' AND o.receiver_phone = $2)
        GROUP BY o.order_id
        ORDER BY o.placed_at DESC
        `,
        [userId, phone],
      ),
    ]);

    const bookings = bookingsRes.rows.map((row) => ({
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
      prevAt: row.prev_start_at ? new Date(row.prev_start_at).toISOString() : null,
      refund: Number(row.refund_amount || 0) > 0 ? Number(row.refund_amount) : undefined,
      name: row.customer_name,
      phone: row.customer_phone,
    }));

    const orders = ordersRes.rows.map((o) => {
      const isPaid = Boolean(o.is_paid);
      const rawStatus = String(o.status || "").trim().toLowerCase();
      const status =
        isPaid && (rawStatus === "pending_payment" || rawStatus === "awaiting_verification")
          ? "placed"
          : rawStatus || "placed";
      return {
        code: o.order_code,
        status,
        at: new Date(o.placed_at).toISOString(),
        eta: o.eta_at ? new Date(o.eta_at).toISOString() : null,
        address: o.full_address,
        receiver: o.receiver_name,
        phone: o.receiver_phone,
        payMethod: o.pay_method,
        paid: isPaid,
        subtotal: Number(o.subtotal),
        shipFee: Number(o.ship_fee),
        discount: Number(o.discount_amount),
        total: Number(o.total_amount),
        refund: Number(o.refund_amount || 0),
        items: o.items,
      };
    });

    return res.json({ ok: true, bookings, orders });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET / POST / DELETE món ăn yêu thích
 */
router.get("/yeu-thich", async (req, res, next) => {
  try {
    const result = await query(
      `
      SELECT d.dish_id AS id, d.name, d.short_desc AS desc, d.price, d.main_img_url AS img,
             d.category_id AS cat, d.stock_status, f.created_at
      FROM favorite_dishes f
      JOIN dishes d ON f.dish_id = d.dish_id
      WHERE f.user_id = $1
      ORDER BY f.created_at DESC
      `,
      [req.user.user_id],
    );
    return res.json({ ok: true, items: result.rows });
  } catch (err) {
    return next(err);
  }
});

router.post("/yeu-thich/:dishId", async (req, res, next) => {
  try {
    await query(
      `
      INSERT INTO favorite_dishes (user_id, dish_id)
      VALUES ($1, $2)
      ON CONFLICT (user_id, dish_id) DO NOTHING
      `,
      [req.user.user_id, req.params.dishId],
    );
    return res.json({ ok: true, dishId: req.params.dishId, saved: true });
  } catch (err) {
    return next(err);
  }
});

router.delete("/yeu-thich/:dishId", async (req, res, next) => {
  try {
    await query(
      "DELETE FROM favorite_dishes WHERE user_id = $1 AND dish_id = $2",
      [req.user.user_id, req.params.dishId],
    );
    return res.json({ ok: true, dishId: req.params.dishId, saved: false });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST / DELETE việc làm đã lưu
 */
router.post("/viec-lam/:jobId", async (req, res, next) => {
  try {
    await query(
      `
      INSERT INTO saved_jobs (user_id, job_id)
      VALUES ($1, $2)
      ON CONFLICT (user_id, job_id) DO NOTHING
      `,
      [req.user.user_id, req.params.jobId],
    );
    return res.json({ ok: true, jobId: req.params.jobId, saved: true });
  } catch (err) {
    return next(err);
  }
});

router.delete("/viec-lam/:jobId", async (req, res, next) => {
  try {
    await query(
      "DELETE FROM saved_jobs WHERE user_id = $1 AND job_id = $2",
      [req.user.user_id, req.params.jobId],
    );
    return res.json({ ok: true, jobId: req.params.jobId, saved: false });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
