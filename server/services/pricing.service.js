const MIN_DELIVERY_ORDER = 150000;
const STANDARD_SHIP_FEE = 25000;

async function calculateOrderPricing(
  client,
  { items, isPickup, couponCode = null, voucherCode = null, payMethod = "cod", user = null },
) {
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error("Giỏ hàng trống, không thể tạo đơn.");
    err.status = 400;
    err.code = "EMPTY_ITEMS";
    throw err;
  }

  const resolvedItems = [];
  let subtotal = 0;

  for (const raw of items) {
    const qty = Number(raw.quantity ?? raw.qty ?? 1);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      const err = new Error("Số lượng mỗi món phải từ 1 đến 20.");
      err.status = 400;
      err.code = "INVALID_QUANTITY";
      throw err;
    }

    const isCombo = Boolean(raw.comboId || raw.combo);
    if (isCombo) {
      const comboId = String(raw.comboId || raw.id || "").trim();
      const comboRes = await client.query(
        "SELECT combo_id, name, price FROM combos WHERE combo_id = $1 AND is_active = TRUE",
        [comboId],
      );
      if (comboRes.rowCount === 0) {
        const err = new Error(`Combo ${comboId} không tồn tại hoặc đã ngừng bán.`);
        err.status = 400;
        err.code = "COMBO_UNAVAILABLE";
        throw err;
      }
      const combo = comboRes.rows[0];
      const unitPrice = Number(combo.price);
      subtotal += unitPrice * qty;
      resolvedItems.push({
        dishId: null,
        comboId: combo.combo_id,
        itemName: combo.name,
        optionLabel: raw.optionLabel || raw.opt || "Combo",
        quantity: qty,
        unitPrice,
      });
      continue;
    }

    const dishId = String(raw.dishId || raw.id || "").trim();
    const dishRes = await client.query(
      "SELECT dish_id, name, price, stock_status FROM dishes WHERE dish_id = $1",
      [dishId],
    );
    if (dishRes.rowCount === 0) {
      const err = new Error(`Món ăn ${dishId} không tồn tại.`);
      err.status = 400;
      err.code = "DISH_NOT_FOUND";
      throw err;
    }

    const dish = dishRes.rows[0];
    if (dish.stock_status !== "AVAILABLE") {
      const err = new Error(`Món "${dish.name}" hiện tạm hết hàng hoặc ngừng bán.`);
      err.status = 400;
      err.code = "DISH_OUT_OF_STOCK";
      throw err;
    }

    let extraPrice = 0;
    const labelParts = [];

    if (raw.sizeId) {
      const sizeRes = await client.query(
        "SELECT label, extra_price FROM dish_sizes WHERE size_id = $1 AND dish_id = $2",
        [raw.sizeId, dish.dish_id],
      );
      if (sizeRes.rowCount > 0) {
        extraPrice += Number(sizeRes.rows[0].extra_price || 0);
        labelParts.push(sizeRes.rows[0].label);
      }
    } else {
      labelParts.push("Phần tiêu chuẩn");
    }

    const toppingIds = Array.isArray(raw.toppingIds)
      ? raw.toppingIds.map(Number).filter(Number.isInteger)
      : [];
    if (toppingIds.length > 0) {
      const topRes = await client.query(
        "SELECT name, price FROM dish_toppings WHERE dish_id = $1 AND topping_id = ANY($2::int[])",
        [dish.dish_id, toppingIds],
      );
      for (const top of topRes.rows) {
        extraPrice += Number(top.price || 0);
        labelParts.push(`+ ${top.name}`);
      }
    }

    const unitPrice = Number(dish.price) + extraPrice;
    subtotal += unitPrice * qty;

    resolvedItems.push({
      dishId: dish.dish_id,
      comboId: null,
      itemName: dish.name,
      optionLabel: raw.optionLabel || raw.opt || labelParts.join(" · "),
      quantity: qty,
      unitPrice,
    });
  }

  if (!isPickup && subtotal < MIN_DELIVERY_ORDER) {
    const err = new Error(
      `Đơn giao hàng cần giá trị tối thiểu ${MIN_DELIVERY_ORDER.toLocaleString("vi-VN")}đ.`,
    );
    err.status = 400;
    err.code = "MIN_ORDER_NOT_MET";
    throw err;
  }

  const shipFee = isPickup ? 0 : STANDARD_SHIP_FEE;
  let discountAmount = 0;
  let appliedCoupon = null;
  let appliedVoucher = null;

  if (couponCode) {
    const cleanCode = String(couponCode).trim().toUpperCase();
    const couponRes = await client.query("SELECT * FROM coupons WHERE code = $1", [
      cleanCode,
    ]);
    if (couponRes.rowCount === 0) {
      const err = new Error(`Mã khuyến mãi ${cleanCode} không tồn tại.`);
      err.status = 400;
      err.code = "COUPON_NOT_FOUND";
      throw err;
    }
    const c = couponRes.rows[0];
    if (!c.is_active || (c.expires_at && new Date(c.expires_at) < new Date())) {
      const err = new Error(`Mã khuyến mãi ${cleanCode} đã hết hạn.`);
      err.status = 400;
      err.code = "COUPON_EXPIRED";
      throw err;
    }
    if (c.usage_limit != null && c.used_count >= c.usage_limit) {
      const err = new Error(`Mã khuyến mãi ${cleanCode} đã hết lượt sử dụng.`);
      err.status = 400;
      err.code = "COUPON_LIMIT_REACHED";
      throw err;
    }
    const targetChannel = isPickup ? "dine" : "ship";
    if (!String(c.channel || "").includes(targetChannel)) {
      const err = new Error(`Mã ${cleanCode} không áp dụng cho hình thức đơn này.`);
      err.status = 400;
      err.code = "COUPON_CHANNEL_MISMATCH";
      throw err;
    }
    if (subtotal < Number(c.min_order_amount || 0)) {
      const err = new Error(
        `Đơn tối thiểu ${Number(c.min_order_amount).toLocaleString("vi-VN")}đ để dùng mã ${cleanCode}.`,
      );
      err.status = 400;
      err.code = "COUPON_MIN_ORDER";
      throw err;
    }

    if (c.discount_type === "ship") discountAmount += shipFee;
    else if (c.discount_type === "percent") {
      discountAmount += Math.round((subtotal * Number(c.discount_value)) / 100);
    } else if (c.discount_type === "fixed") {
      discountAmount += Math.min(Number(c.discount_value), subtotal);
    }
    appliedCoupon = c.code;
  }

  if (voucherCode && user) {
    const cleanVoucher = String(voucherCode).trim().toUpperCase();
    const vRes = await client.query(
      `
      SELECT uv.*, pr.discount_type, pr.discount_value, pr.max_discount
      FROM user_vouchers uv
      JOIN point_rewards pr ON uv.reward_id = pr.reward_id
      WHERE uv.voucher_code = $1 AND uv.user_id = $2
      FOR UPDATE
      `,
      [cleanVoucher, user.user_id],
    );
    if (vRes.rowCount === 0) {
      const err = new Error("Mã ưu đãi cá nhân không hợp lệ.");
      err.status = 400;
      err.code = "VOUCHER_NOT_FOUND";
      throw err;
    }
    const v = vRes.rows[0];
    if (v.is_used) {
      const err = new Error("Mã ưu đãi cá nhân này đã được sử dụng.");
      err.status = 400;
      err.code = "VOUCHER_USED";
      throw err;
    }
    if (new Date(v.expires_at) < new Date()) {
      const err = new Error("Mã ưu đãi cá nhân đã hết hạn.");
      err.status = 400;
      err.code = "VOUCHER_EXPIRED";
      throw err;
    }
    if (v.discount_type === "PERCENT") {
      let d = Math.round((subtotal * Number(v.discount_value)) / 100);
      if (v.max_discount) d = Math.min(d, Number(v.max_discount));
      discountAmount += d;
    }
    appliedVoucher = v.voucher_code;
  }

  if (user && user.tier_id === "PLATINUM") {
    discountAmount += Math.round(subtotal * 0.1);
  }

  // Ưu đãi ví ZaloPay (giảm 10.000đ khớp UI thanh_toan.html)
  if (String(payMethod || "").toLowerCase() === "zalopay") {
    discountAmount += 10000;
  }

  discountAmount = Math.min(discountAmount, subtotal + shipFee);
  const totalAmount = Math.max(0, subtotal + shipFee - discountAmount);

  return {
    resolvedItems,
    subtotal,
    shipFee,
    discountAmount,
    totalAmount,
    appliedCoupon,
    appliedVoucher,
  };
}

module.exports = {
  MIN_DELIVERY_ORDER,
  STANDARD_SHIP_FEE,
  calculateOrderPricing,
};
