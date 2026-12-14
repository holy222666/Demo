const express = require("express");
const { query, withTransaction } = require("../config/db");
const {
  optionalAuth,
  requireAuth,
  requireAdmin,
  requireLookupOrMember,
} = require("../middlewares/auth");
const { calculateOrderPricing } = require("../services/pricing.service");
const { earnPoints } = require("../services/loyalty.service");
const { normalizePhone, isValidVNPhone, isValidEmail } = require("../utils/phone");
const { generateOrderCode } = require("../utils/codeGen");

const router = express.Router();

const PICKUP_DEFAULT_BRANCH = "phu-my-hung";
const VALID_PAY_METHODS = ["cod", "momo", "zalopay", "vietqr", "card"];
const PAYMENT_TIMEOUT_MINUTES = 15;
const ORDER_TRANSITIONS = {
  pending_payment: ["awaiting_verification", "placed", "cancelled"],
  awaiting_verification: ["placed", "cancelled"],
  placed: ["cooking", "cancelled"],
  cooking: ["shipping", "cancelled"],
  shipping: ["delivered"],
  delivered: [],
  cancelled: [],
};

/**
 * Tự động hủy các đơn pending_payment quá 15 phút, đánh dấu order_payments = 'expired',
 * khôi phục user_vouchers / coupons nếu có dùng.
 */
async function cleanupExpiredOrders(dbClient) {
  const expiredRes = await dbClient.query(
    `
    SELECT order_id, coupon_code
    FROM orders
    WHERE status = 'pending_payment'
      AND payment_expires_at IS NOT NULL
      AND payment_expires_at < NOW()
    FOR UPDATE SKIP LOCKED
    `,
  );

  for (const row of expiredRes.rows) {
    await dbClient.query(
      `
      UPDATE orders
      SET status = 'cancelled',
          cancelled_at = NOW(),
          payment_expires_at = NULL
      WHERE order_id = $1
      `,
      [row.order_id],
    );

    await dbClient.query(
      `
      UPDATE order_payments
      SET status = 'expired', updated_at = NOW()
      WHERE order_id = $1 AND status = 'pending'
      `,
      [row.order_id],
    );

    if (row.coupon_code) {
      await dbClient.query(
        "UPDATE user_vouchers SET is_used = FALSE, used_at = NULL WHERE voucher_code = $1",
        [row.coupon_code],
      );
      await dbClient.query(
        "UPDATE coupons SET used_count = GREATEST(0, used_count - 1) WHERE code = $1",
        [row.coupon_code],
      );
    }
  }
}

async function fetchOrderDetail(dbClient, orderCode) {
  const res = await dbClient.query(
    `
    SELECT o.*,
      (
        SELECT json_build_object(
          'paymentId', op.payment_id,
          'transferCode', op.transfer_code,
          'status', op.status,
          'expiresAt', op.expires_at
        )
        FROM order_payments op
        WHERE op.order_id = o.order_id
        ORDER BY op.payment_id DESC
        LIMIT 1
      ) AS latest_payment,
      COALESCE(
        json_agg(
          json_build_object(
            'dishId', oi.dish_id,
            'comboId', oi.combo_id,
            'name', oi.item_name,
            'img', COALESCE(d.main_img_url, c.img_url),
            'opt', oi.option_label,
            'qty', oi.quantity,
            'price', oi.unit_price::int,
            'lineTotal', (oi.unit_price * oi.quantity)::int
          ) ORDER BY oi.order_item_id
        ) FILTER (WHERE oi.order_item_id IS NOT NULL),
        '[]'
      ) AS items
    FROM orders o
    LEFT JOIN order_items oi ON o.order_id = oi.order_id
    LEFT JOIN dishes d ON oi.dish_id = d.dish_id
    LEFT JOIN combos c ON oi.combo_id = c.combo_id
    WHERE o.order_code = $1
    GROUP BY o.order_id
    `,
    [orderCode],
  );
  if (res.rowCount === 0) return null;
  const o = res.rows[0];
  return {
    orderId: o.order_id,
    code: o.order_code,
    userId: o.user_id,
    isPickup: o.is_pickup,
    pickupBranchId: o.pickup_branch_id,
    receiver: o.receiver_name,
    phone: o.receiver_phone,
    email: o.receiver_email,
    address: o.full_address,
    apt: o.apt_note,
    note: o.order_note,
    payMethod: o.pay_method,
    paid: Boolean(o.is_paid),
    subtotal: Number(o.subtotal),
    shipFee: Number(o.ship_fee),
    discount: Number(o.discount_amount),
    total: Number(o.total_amount),
    refund: Number(o.refund_amount || 0),
    status: o.status,
    paymentExpiresAt: o.payment_expires_at
      ? new Date(o.payment_expires_at).toISOString()
      : null,
    transferCode: o.latest_payment?.transferCode || `FIAB ${o.order_code}`,
    payment: o.latest_payment || null,
    at: new Date(o.placed_at).toISOString(),
    eta: o.eta_at ? new Date(o.eta_at).toISOString() : null,
    deliveredAt: o.delivered_at ? new Date(o.delivered_at).toISOString() : null,
    cancelledAt: o.cancelled_at ? new Date(o.cancelled_at).toISOString() : null,
    items: o.items,
  };
}

/**
 * POST /api/don-hang
 * - Nếu payMethod === 'cod': status = 'placed', xóa cart_items ngay.
 * - Nếu thanh toán online: status = 'pending_payment', payment_expires_at = NOW() + 15m,
 *   sinh bản ghi order_payments (pending), chưa xóa cart_items.
 */
router.post("/", optionalAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const isPickup = Boolean(body.isPickup ?? body.pickup);
    const pickupBranchId = isPickup
      ? String(body.pickupBranchId || PICKUP_DEFAULT_BRANCH).trim()
      : null;

    const receiverName = String(body.receiver?.name || body.name || "").trim();
    const receiverPhone = normalizePhone(body.receiver?.phone || body.phone);
    const receiverEmail = String(body.receiver?.email || body.email || "")
      .trim()
      .toLowerCase();
    const payMethod = String(body.payMethod || body.pay || "cod").toLowerCase();
    const idempotencyKey = body.idempotencyKey
      ? String(body.idempotencyKey).trim().slice(0, 64)
      : null;

    if (!receiverName) {
      return res.status(400).json({ ok: false, message: "Vui lòng nhập họ tên người nhận." });
    }
    if (!isValidVNPhone(receiverPhone)) {
      return res.status(400).json({
        ok: false,
        message: "Số điện thoại người nhận không hợp lệ (10 chữ số, bắt đầu bằng 0).",
      });
    }
    if (receiverEmail && !isValidEmail(receiverEmail)) {
      return res.status(400).json({ ok: false, message: "Email không đúng định dạng." });
    }
    if (!VALID_PAY_METHODS.includes(payMethod)) {
      return res.status(400).json({ ok: false, message: "Phương thức thanh toán không hợp lệ." });
    }

    const orderResult = await withTransaction(async (client) => {
      await cleanupExpiredOrders(client);

      if (idempotencyKey) {
        const dupRes = await client.query(
          "SELECT order_code FROM orders WHERE idempotency_key = $1",
          [idempotencyKey],
        );
        if (dupRes.rowCount > 0) {
          return {
            duplicate: true,
            order: await fetchOrderDetail(client, dupRes.rows[0].order_code),
          };
        }
      }

      let userObj = req.user;
      if (!userObj) {
        const uMatch = await client.query(
          "SELECT user_id, tier_id FROM users WHERE phone = $1 LIMIT 1",
          [receiverPhone],
        );
        if (uMatch.rowCount > 0) {
          userObj = uMatch.rows[0];
        }
      }

      let provinceId = null;
      let wardId = null;
      let deliveryAreaId = null;
      let streetAddress = null;
      let aptNote = null;
      let fullAddress = "";

      if (isPickup) {
        const brRes = await client.query(
          "SELECT branch_id, name, address FROM branches WHERE branch_id = $1 AND is_active = TRUE",
          [pickupBranchId],
        );
        if (brRes.rowCount === 0) {
          const err = new Error("Chi nhánh tự đến lấy không hợp lệ.");
          err.status = 400;
          throw err;
        }
        fullAddress = `${brRes.rows[0].address} – tự đến lấy`;
      } else {
        const addr = body.address || {};
        provinceId = String(addr.provinceId || "HCM").trim();
        wardId = String(addr.wardId || "").trim();
        streetAddress = String(addr.street || addr.streetAddress || "")
          .trim()
          .replace(/\s+/g, " ");
        aptNote = String(addr.apt || body.apt || "").trim().slice(0, 120) || null;

        if (!streetAddress || streetAddress.length < 5 || !wardId) {
          const err = new Error("Vui lòng cung cấp đầy đủ số nhà, tên đường và phường/xã.");
          err.status = 400;
          err.code = "INVALID_ADDRESS";
          throw err;
        }

        const wardRes = await client.query(
          `
          SELECT w.ward_id, w.name AS ward_name, w.default_area_id,
                 p.name AS province_name,
                 da.is_in_delivery_zone
          FROM wards w
          JOIN provinces p ON w.province_id = p.province_id
          LEFT JOIN delivery_areas da ON w.default_area_id = da.area_id
          WHERE w.ward_id = $1 AND w.province_id = $2
          `,
          [wardId, provinceId],
        );
        if (wardRes.rowCount === 0) {
          const err = new Error("Phường/xã không hợp lệ.");
          err.status = 400;
          err.code = "INVALID_WARD";
          throw err;
        }

        const w = wardRes.rows[0];
        deliveryAreaId = addr.deliveryAreaId || w.default_area_id;

        if (deliveryAreaId) {
          const areaRes = await client.query(
            "SELECT is_in_delivery_zone FROM delivery_areas WHERE area_id = $1",
            [deliveryAreaId],
          );
          if (areaRes.rowCount > 0 && areaRes.rows[0].is_in_delivery_zone === false) {
            const err = new Error("Địa chỉ nằm ngoài bán kính giao hàng 10km.");
            err.status = 400;
            err.code = "OUT_OF_DELIVERY_ZONE";
            throw err;
          }
        } else if (w.is_in_delivery_zone === false) {
          const err = new Error("Địa chỉ nằm ngoài bán kính giao hàng 10km.");
          err.status = 400;
          err.code = "OUT_OF_DELIVERY_ZONE";
          throw err;
        }

        fullAddress = `${streetAddress}, ${w.ward_name}, ${w.province_name}`;
      }

      const pricing = await calculateOrderPricing(client, {
        items: body.items,
        isPickup,
        couponCode: body.couponCode || body.coupon || null,
        voucherCode: body.voucherCode || null,
        payMethod,
        user: userObj,
      });

      if (pricing.appliedCoupon) {
        const cUpd = await client.query(
          `
          UPDATE coupons
          SET used_count = used_count + 1
          WHERE code = $1
            AND (usage_limit IS NULL OR used_count < usage_limit)
          `,
          [pricing.appliedCoupon],
        );
        if (cUpd.rowCount === 0) {
          const err = new Error("Mã khuyến mãi vừa hết lượt sử dụng.");
          err.status = 400;
          err.code = "COUPON_LIMIT_REACHED";
          throw err;
        }
      }

      const orderCode = generateOrderCode();
      const isCod = payMethod === "cod";
      const initialStatus = isCod ? "placed" : "pending_payment";
      const deliveryWhen =
        body.deliveryWhen === "later" || body.deliveryScheduleType === "later"
          ? "later"
          : "now";
      const scheduledSlot =
        deliveryWhen === "later" && (body.scheduledTimeSlot || body.scheduledAt)
          ? String(body.scheduledTimeSlot || body.scheduledAt)
          : null;

      const insOrder = await client.query(
        `
        INSERT INTO orders (
          order_code, user_id, receiver_name, receiver_phone, receiver_email,
          is_pickup, pickup_branch_id,
          street_address, apt_note, province_id, ward_id, delivery_area_id, full_address,
          delivery_when, scheduled_time_slot, pay_method, is_paid,
          coupon_code, subtotal, ship_fee, discount_amount, total_amount,
          order_note, status, payment_expires_at, eta_at, idempotency_key
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7,
          $8, $9, $10, $11, $12, $13,
          $14, $15, $16, FALSE,
          $17, $18, $19, $20, $21,
          $22, $23,
          ${isCod ? "NULL" : `NOW() + INTERVAL '${PAYMENT_TIMEOUT_MINUTES} minutes'`},
          NOW() + INTERVAL '30 minutes',
          $24
        )
        RETURNING order_id, order_code, payment_expires_at
        `,
        [
          orderCode,
          userObj ? userObj.user_id : null,
          receiverName,
          receiverPhone,
          receiverEmail || null,
          isPickup,
          pickupBranchId,
          streetAddress,
          aptNote,
          provinceId,
          wardId,
          deliveryAreaId,
          fullAddress,
          deliveryWhen,
          scheduledSlot,
          payMethod,
          pricing.appliedCoupon || pricing.appliedVoucher || null,
          pricing.subtotal,
          pricing.shipFee,
          pricing.discountAmount,
          pricing.totalAmount,
          String(body.note || body.orderNote || "").trim().slice(0, 500) || null,
          initialStatus,
          idempotencyKey,
        ],
      );

      const newOrderId = insOrder.rows[0].order_id;
      const paymentExpiresAt = insOrder.rows[0].payment_expires_at;

      if (pricing.appliedVoucher) {
        await client.query(
          "UPDATE user_vouchers SET is_used = TRUE, used_at = NOW() WHERE voucher_code = $1",
          [pricing.appliedVoucher],
        );
      }

      for (const item of pricing.resolvedItems) {
        await client.query(
          `
          INSERT INTO order_items (
            order_id, dish_id, combo_id, item_name, quantity, unit_price, option_label
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [
            newOrderId,
            item.dishId,
            item.comboId,
            item.itemName,
            item.quantity,
            item.unitPrice,
            item.optionLabel,
          ],
        );
      }

      if (!isCod) {
        const transferCode = `FIAB ${orderCode}`;
        await client.query(
          `
          INSERT INTO order_payments (
            order_id, transfer_code, pay_method, amount, status, expires_at
          ) VALUES ($1, $2, $3, $4, 'pending', $5)
          `,
          [newOrderId, transferCode, payMethod, pricing.totalAmount, paymentExpiresAt],
        );
      } else if (req.user) {
        // Chỉ xóa cart_items ngay nếu chọn COD (đơn online xóa khi báo đã chuyển khoản)
        await client.query(
          "DELETE FROM cart_items WHERE user_id = $1 AND is_selected = TRUE",
          [req.user.user_id],
        );
      }

      return {
        duplicate: false,
        order: await fetchOrderDetail(client, orderCode),
      };
    });

    return res.status(orderResult.duplicate ? 200 : 201).json({
      ok: true,
      order: orderResult.order,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/don-hang/:code/bao-da-chuyen
 * Khách bấm "Tôi đã chuyển khoản" -> pending_payment -> awaiting_verification,
 * xóa payment_expires_at để tránh tự hủy trong lúc chờ nhà hàng đối soát, và xóa cart_items.
 */
router.post("/:code/bao-da-chuyen", optionalAuth, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();

    const outcome = await withTransaction(async (client) => {
      await cleanupExpiredOrders(client);

      const curRes = await client.query(
        "SELECT order_id, user_id, status FROM orders WHERE order_code = $1 FOR UPDATE",
        [orderCode],
      );
      if (curRes.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "ORDER_NOT_FOUND", message: "Không tìm thấy đơn hàng." } };
      }

      const o = curRes.rows[0];
      if (o.status === "cancelled") {
        return {
          http: 400,
          body: {
            ok: false,
            code: "ORDER_EXPIRED",
            message: "Đơn hàng đã hết hạn thanh toán 15 phút hoặc đã bị hủy. Vui lòng đặt lại.",
          },
        };
      }

      if (o.status === "pending_payment") {
        await client.query(
          `
          UPDATE orders
          SET status = 'awaiting_verification',
              payment_expires_at = NULL
          WHERE order_id = $1
          `,
          [o.order_id],
        );

        await client.query(
          `
          UPDATE order_payments
          SET reported_at = NOW(), updated_at = NOW()
          WHERE order_id = $1 AND status = 'pending'
          `,
          [o.order_id],
        );

        const ownerId = req.user?.user_id || o.user_id;
        if (ownerId) {
          await client.query(
            "DELETE FROM cart_items WHERE user_id = $1 AND is_selected = TRUE",
            [ownerId],
          );
        }
      }

      return {
        http: 200,
        body: { ok: true, order: await fetchOrderDetail(client, orderCode) },
      };
    });

    return res.status(outcome.http).json(outcome.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/don-hang/:code/phuong-thuc
 * Đổi phương thức thanh toán khi đơn chưa thanh toán (pending_payment | awaiting_verification).
 */
router.patch("/:code/phuong-thuc", optionalAuth, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();
    const newPayMethod = String(req.body?.payMethod || req.body?.pay || "").toLowerCase();

    if (!VALID_PAY_METHODS.includes(newPayMethod)) {
      return res.status(400).json({ ok: false, message: "Phương thức thanh toán không hợp lệ." });
    }

    const outcome = await withTransaction(async (client) => {
      await cleanupExpiredOrders(client);

      const curRes = await client.query(
        "SELECT * FROM orders WHERE order_code = $1 FOR UPDATE",
        [orderCode],
      );
      if (curRes.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "ORDER_NOT_FOUND", message: "Không tìm thấy đơn hàng." } };
      }

      const o = curRes.rows[0];
      if (!["pending_payment", "awaiting_verification"].includes(o.status) || o.is_paid) {
        return {
          http: 400,
          body: {
            ok: false,
            code: "CANNOT_CHANGE_PAY_METHOD",
            message: "Chỉ có thể đổi phương thức khi đơn đang chờ thanh toán.",
          },
        };
      }

      // Đánh dấu giao dịch cũ là cancelled
      await client.query(
        `
        UPDATE order_payments
        SET status = 'cancelled', updated_at = NOW()
        WHERE order_id = $1 AND status = 'pending'
        `,
        [o.order_id],
      );

      // Lấy các món của đơn để tính lại giá theo phương thức mới
      const itemsRes = await client.query(
        "SELECT dish_id, combo_id, quantity, option_label FROM order_items WHERE order_id = $1",
        [o.order_id],
      );

      let userObj = req.user;
      if (!userObj && o.user_id) {
        const uRes = await client.query(
          "SELECT user_id, tier_id FROM users WHERE user_id = $1",
          [o.user_id],
        );
        if (uRes.rowCount > 0) userObj = uRes.rows[0];
      }

      const pricing = await calculateOrderPricing(client, {
        items: itemsRes.rows.map((it) => ({
          dishId: it.dish_id,
          comboId: it.combo_id,
          combo: Boolean(it.combo_id),
          quantity: it.quantity,
          optionLabel: it.option_label,
        })),
        isPickup: Boolean(o.is_pickup),
        couponCode: o.coupon_code || null,
        payMethod: newPayMethod,
        user: userObj,
      });

      const isCod = newPayMethod === "cod";
      const nextStatus = isCod ? "placed" : "pending_payment";

      const updRes = await client.query(
        `
        UPDATE orders
        SET pay_method = $1,
            status = $2,
            subtotal = $3,
            ship_fee = $4,
            discount_amount = $5,
            total_amount = $6,
            payment_expires_at = ${isCod ? "NULL" : `NOW() + INTERVAL '${PAYMENT_TIMEOUT_MINUTES} minutes'`}
        WHERE order_id = $7
        RETURNING payment_expires_at
        `,
        [
          newPayMethod,
          nextStatus,
          pricing.subtotal,
          pricing.shipFee,
          pricing.discountAmount,
          pricing.totalAmount,
          o.order_id,
        ],
      );

      if (!isCod) {
        await client.query(
          `
          INSERT INTO order_payments (
            order_id, transfer_code, pay_method, amount, status, expires_at
          ) VALUES ($1, $2, $3, $4, 'pending', $5)
          `,
          [
            o.order_id,
            `FIAB ${orderCode}`,
            newPayMethod,
            pricing.totalAmount,
            updRes.rows[0].payment_expires_at,
          ],
        );
      } else {
        const ownerId = req.user?.user_id || o.user_id;
        if (ownerId) {
          await client.query(
            "DELETE FROM cart_items WHERE user_id = $1 AND is_selected = TRUE",
            [ownerId],
          );
        }
      }

      return {
        http: 200,
        body: { ok: true, order: await fetchOrderDetail(client, orderCode) },
      };
    });

    return res.status(outcome.http).json(outcome.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/don-hang/danh-gia/noi-bat
 */
router.get("/danh-gia/noi-bat", async (_req, res, next) => {
  try {
    const result = await query(
      `
      SELECT review_id, stars AS rating, tags, comment,
             reviewer_name AS author_name, reviewer_role AS author_role, created_at
      FROM order_reviews
      WHERE is_featured = TRUE AND is_visible = TRUE
      ORDER BY created_at DESC
      LIMIT 9
      `,
    );
    return res.json({ ok: true, reviews: result.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/don-hang/:code
 */
router.get("/:code", optionalAuth, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();
    const order = await withTransaction(async (client) => {
      await cleanupExpiredOrders(client);
      return fetchOrderDetail(client, orderCode);
    });
    if (!order) {
      return res.status(404).json({ ok: false, code: "ORDER_NOT_FOUND" });
    }
    return res.json({ ok: true, order });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/don-hang/:code/huy
 */
router.post("/:code/huy", requireLookupOrMember, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();
    const phone = req.lookupPhone;

    const result = await withTransaction(async (client) => {
      await cleanupExpiredOrders(client);

      const curRes = await client.query(
        `
        SELECT order_id, order_code, user_id, receiver_phone, status,
               is_paid, total_amount, coupon_code
        FROM orders
        WHERE order_code = $1
        FOR UPDATE
        `,
        [orderCode],
      );

      if (curRes.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "NOT_FOUND" } };
      }

      const o = curRes.rows[0];
      const ownerMatch =
        (req.user && o.user_id === req.user.user_id) ||
        (phone && o.receiver_phone === phone);

      if (!ownerMatch) {
        return { http: 403, body: { ok: false, code: "FORBIDDEN" } };
      }

      if (!["pending_payment", "awaiting_verification", "placed", "cooking"].includes(o.status)) {
        return {
          http: 400,
          body: {
            ok: false,
            code: "CANNOT_CANCEL_ORDER",
            message: "Đơn đang giao hoặc đã hoàn tất nên không thể hủy.",
          },
        };
      }

      const refundAmount = o.is_paid ? Number(o.total_amount) : 0;

      await client.query(
        `
        UPDATE orders
        SET status = 'cancelled',
            refund_amount = $1,
            payment_expires_at = NULL,
            cancelled_at = NOW()
        WHERE order_id = $2
        `,
        [refundAmount, o.order_id],
      );

      await client.query(
        `
        UPDATE order_payments
        SET status = 'cancelled', updated_at = NOW()
        WHERE order_id = $1 AND status = 'pending'
        `,
        [o.order_id],
      );

      if (o.coupon_code) {
        await client.query(
          "UPDATE user_vouchers SET is_used = FALSE, used_at = NULL WHERE voucher_code = $1",
          [o.coupon_code],
        );
        await client.query(
          "UPDATE coupons SET used_count = GREATEST(0, used_count - 1) WHERE code = $1",
          [o.coupon_code],
        );
      }

      const updatedOrder = await fetchOrderDetail(client, orderCode);
      return {
        http: 200,
        body: { ok: true, order: updatedOrder, refundAmount },
      };
    });

    return res.status(result.http).json(result.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/don-hang/:code/trang-thai (Admin)
 */
router.patch("/:code/trang-thai", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();
    const nextStatus = String(req.body?.status || "").trim();

    const result = await withTransaction(async (client) => {
      const curRes = await client.query(
        "SELECT * FROM orders WHERE order_code = $1 FOR UPDATE",
        [orderCode],
      );
      if (curRes.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "NOT_FOUND" } };
      }

      const o = curRes.rows[0];
      const allowed = ORDER_TRANSITIONS[o.status] || [];
      if (!allowed.includes(nextStatus)) {
        return {
          http: 400,
          body: {
            ok: false,
            code: "INVALID_STATUS_TRANSITION",
            message: `Không thể chuyển từ ${o.status} sang ${nextStatus}.`,
          },
        };
      }

      const extraSet =
        nextStatus === "delivered"
          ? ", delivered_at = NOW(), is_paid = TRUE"
          : nextStatus === "placed" && o.pay_method !== "cod"
            ? ", is_paid = TRUE, payment_expires_at = NULL"
            : "";

      await client.query(
        `UPDATE orders SET status = $1 ${extraSet} WHERE order_id = $2`,
        [nextStatus, o.order_id],
      );

      if (nextStatus === "placed" && o.pay_method !== "cod") {
        await client.query(
          `
          UPDATE order_payments
          SET status = 'success', verified_at = NOW(), updated_at = NOW()
          WHERE order_id = $1 AND status = 'pending'
          `,
          [o.order_id],
        );
      }

      let loyalty = null;
      if (nextStatus === "delivered" && o.user_id) {
        loyalty = await earnPoints({
          client,
          userId: o.user_id,
          amount: o.total_amount,
          refType: "ORDER",
          refCode: orderCode,
        });
        if (loyalty && loyalty.earned > 0) {
          await client.query(
            "UPDATE orders SET points_earned = $1 WHERE order_id = $2",
            [loyalty.earned, o.order_id],
          );
        }
      }

      return {
        http: 200,
        body: { ok: true, status: nextStatus, loyalty },
      };
    });

    return res.status(result.http).json(result.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/don-hang/:code/xac-nhan-thanh-toan (Admin đối soát thủ công)
 */
router.post("/:code/xac-nhan-thanh-toan", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();
    const outcome = await withTransaction(async (client) => {
      const curRes = await client.query(
        "SELECT order_id, status FROM orders WHERE order_code = $1 FOR UPDATE",
        [orderCode],
      );
      if (curRes.rowCount === 0) {
        return { http: 404, body: { ok: false, code: "ORDER_NOT_FOUND" } };
      }
      const o = curRes.rows[0];
      if (o.status === "cancelled") {
        return { http: 400, body: { ok: false, code: "ORDER_CANCELLED" } };
      }

      await client.query(
        `
        UPDATE orders
        SET is_paid = TRUE,
            payment_expires_at = NULL,
            status = CASE WHEN status IN ('pending_payment', 'awaiting_verification') THEN 'placed' ELSE status END
        WHERE order_id = $1
        `,
        [o.order_id],
      );

      await client.query(
        `
        UPDATE order_payments
        SET status = 'success', verified_at = NOW(), updated_at = NOW()
        WHERE order_id = $1 AND status = 'pending'
        `,
        [o.order_id],
      );

      return { http: 200, body: { ok: true, order: await fetchOrderDetail(client, orderCode) } };
    });

    return res.status(outcome.http).json(outcome.body);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/don-hang/:code/danh-gia
 */
router.post("/:code/danh-gia", optionalAuth, async (req, res, next) => {
  try {
    const orderCode = String(req.params.code || "").trim();
    const stars = Number(req.body?.rating || req.body?.stars || 0);
    const tags = Array.isArray(req.body?.tags)
      ? req.body.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 10)
      : [];
    const comment = String(req.body?.comment || req.body?.text || "")
      .trim()
      .slice(0, 1000);

    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_RATING",
        message: "Vui lòng chọn số sao đánh giá từ 1 đến 5.",
      });
    }

    const ordRes = await query(
      "SELECT order_id, user_id, receiver_name, status FROM orders WHERE order_code = $1",
      [orderCode],
    );
    if (ordRes.rowCount === 0) {
      return res.status(404).json({ ok: false, code: "ORDER_NOT_FOUND", message: "Không tìm thấy đơn hàng." });
    }
    const order = ordRes.rows[0];
    if (["cancelled", "pending_payment"].includes(order.status)) {
      return res.status(400).json({
        ok: false,
        code: "ORDER_NOT_ELIGIBLE",
        message: "Đơn hàng chưa hoàn tất thanh toán hoặc đã bị hủy, không thể đánh giá.",
      });
    }

    const ins = await query(
      `
      INSERT INTO order_reviews (
        order_id, user_id, reviewer_name, reviewer_role, stars, tags, comment
      ) VALUES ($1, $2, $3, 'Khách đặt giao hàng', $4, $5::text[], $6)
      RETURNING *
      `,
      [
        order.order_id,
        req.user ? req.user.user_id : order.user_id,
        req.user ? req.user.full_name : order.receiver_name,
        stars,
        tags,
        comment || null,
      ],
    );

    return res.status(201).json({
      ok: true,
      review: ins.rows[0],
      giftCode: "FIABESCO10",
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({
        ok: false,
        code: "ALREADY_REVIEWED",
        message: "Đơn hàng này đã được đánh giá trước đó.",
      });
    }
    return next(err);
  }
});

module.exports = router;
