const express = require("express");
const { query, withTransaction } = require("../config/db");
const { requireAuth } = require("../middlewares/auth");

const router = express.Router();
router.use(requireAuth);

async function computeCartItem(client, payload) {
  const qty = Number(payload.quantity ?? payload.qty ?? 1);
  if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
    const err = new Error("Số lượng món phải từ 1 đến 20.");
    err.status = 400;
    err.code = "INVALID_QUANTITY";
    throw err;
  }

  if (payload.comboId) {
    const comboRes = await client.query(
      "SELECT combo_id, name, price FROM combos WHERE combo_id = $1 AND is_active = TRUE",
      [payload.comboId],
    );
    if (comboRes.rowCount === 0) {
      const err = new Error("Combo không tồn tại.");
      err.status = 404;
      throw err;
    }
    const c = comboRes.rows[0];
    return {
      dishId: null,
      comboId: c.combo_id,
      sizeId: null,
      toppingIds: [],
      optionLabel: payload.optionLabel || "Combo",
      unitPrice: Number(c.price),
      quantity: qty,
    };
  }

  const dishId = String(payload.dishId || payload.id || "").trim();
  const dishRes = await client.query(
    "SELECT dish_id, price, stock_status FROM dishes WHERE dish_id = $1",
    [dishId],
  );
  if (dishRes.rowCount === 0) {
    const err = new Error("Món ăn không tồn tại.");
    err.status = 404;
    throw err;
  }
  const dish = dishRes.rows[0];
  if (dish.stock_status !== "AVAILABLE") {
    const err = new Error("Món này hiện tạm hết hàng.");
    err.status = 400;
    err.code = "DISH_OUT_OF_STOCK";
    throw err;
  }

  let extra = 0;
  const parts = [];
  let sizeId = payload.sizeId ? Number(payload.sizeId) : null;

  if (sizeId) {
    const sRes = await client.query(
      "SELECT size_id, label, extra_price FROM dish_sizes WHERE size_id = $1 AND dish_id = $2",
      [sizeId, dishId],
    );
    if (sRes.rowCount > 0) {
      extra += Number(sRes.rows[0].extra_price || 0);
      parts.push(sRes.rows[0].label);
    } else {
      sizeId = null;
      parts.push("Phần tiêu chuẩn");
    }
  } else {
    parts.push("Phần tiêu chuẩn");
  }

  const toppingIds = Array.isArray(payload.toppingIds)
    ? [...new Set(payload.toppingIds.map(Number).filter(Number.isInteger))].sort((a, b) => a - b)
    : [];

  if (toppingIds.length > 0) {
    const tRes = await client.query(
      "SELECT name, price FROM dish_toppings WHERE dish_id = $1 AND topping_id = ANY($2::int[])",
      [dishId, toppingIds],
    );
    for (const t of tRes.rows) {
      extra += Number(t.price || 0);
      parts.push(`+ ${t.name}`);
    }
  }

  const note = String(payload.note || "").trim().slice(0, 200);
  if (note) parts.push(`Ghi chú: ${note}`);

  return {
    dishId,
    comboId: null,
    sizeId,
    toppingIds,
    optionLabel: payload.optionLabel || parts.join(" · "),
    unitPrice: Number(dish.price) + extra,
    quantity: qty,
  };
}

router.get("/", async (req, res, next) => {
  try {
    const result = await query(
      `
      SELECT ci.cart_item_id AS "cartItemId",
             ci.dish_id AS "dishId",
             ci.combo_id AS "comboId",
             ci.size_id AS "sizeId",
             ci.topping_ids AS "toppingIds",
             ci.option_label AS opt,
             ci.unit_price::int AS unit,
             ci.quantity AS qty,
             ci.is_selected AS selected,
             COALESCE(d.name, c.name) AS name,
             COALESCE(d.main_img_url, c.img_url) AS img,
             COALESCE(d.stock_status, 'AVAILABLE') AS "stockStatus"
      FROM cart_items ci
      LEFT JOIN dishes d ON ci.dish_id = d.dish_id
      LEFT JOIN combos c ON ci.combo_id = c.combo_id
      WHERE ci.user_id = $1
      ORDER BY ci.cart_item_id ASC
      `,
      [req.user.user_id],
    );

    return res.json({ ok: true, items: result.rows });
  } catch (err) {
    return next(err);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const item = await withTransaction(async (client) => {
      const computed = await computeCartItem(client, req.body || {});
      const existing = await client.query(
        `
        SELECT cart_item_id, quantity
        FROM cart_items
        WHERE user_id = $1
          AND dish_id IS NOT DISTINCT FROM $2
          AND combo_id IS NOT DISTINCT FROM $3
          AND size_id IS NOT DISTINCT FROM $4
          AND topping_ids = $5::int[]
          AND COALESCE(option_label, '') = COALESCE($6, '')
        LIMIT 1
        `,
        [
          req.user.user_id,
          computed.dishId,
          computed.comboId,
          computed.sizeId,
          computed.toppingIds,
          computed.optionLabel,
        ],
      );

      if (existing.rowCount > 0) {
        const nextQty = Math.min(20, existing.rows[0].quantity + computed.quantity);
        const upd = await client.query(
          `
          UPDATE cart_items
          SET quantity = $1, unit_price = $2, option_label = $3, updated_at = NOW()
          WHERE cart_item_id = $4
          RETURNING *
          `,
          [nextQty, computed.unitPrice, computed.optionLabel, existing.rows[0].cart_item_id],
        );
        return upd.rows[0];
      }

      const ins = await client.query(
        `
        INSERT INTO cart_items (
          user_id, dish_id, combo_id, size_id, topping_ids, option_label, unit_price, quantity
        ) VALUES ($1, $2, $3, $4, $5::int[], $6, $7, $8)
        RETURNING *
        `,
        [
          req.user.user_id,
          computed.dishId,
          computed.comboId,
          computed.sizeId,
          computed.toppingIds,
          computed.optionLabel,
          computed.unitPrice,
          computed.quantity,
        ],
      );
      return ins.rows[0];
    });

    return res.status(201).json({ ok: true, item });
  } catch (err) {
    return next(err);
  }
});

router.put("/:cartItemId", async (req, res, next) => {
  try {
    const cartItemId = Number(req.params.cartItemId);
    const updated = await withTransaction(async (client) => {
      const curRes = await client.query(
        "SELECT * FROM cart_items WHERE cart_item_id = $1 AND user_id = $2 FOR UPDATE",
        [cartItemId, req.user.user_id],
      );
      if (curRes.rowCount === 0) {
        const err = new Error("Không tìm thấy món trong giỏ hàng.");
        err.status = 404;
        throw err;
      }
      const cur = curRes.rows[0];
      const computed = await computeCartItem(client, {
        dishId: cur.dish_id,
        comboId: cur.combo_id,
        sizeId: req.body?.sizeId !== undefined ? req.body.sizeId : cur.size_id,
        toppingIds: req.body?.toppingIds !== undefined ? req.body.toppingIds : cur.topping_ids,
        optionLabel: req.body?.optionLabel,
        quantity: req.body?.quantity ?? req.body?.qty ?? cur.quantity,
      });

      const isSelected =
        req.body?.isSelected !== undefined
          ? Boolean(req.body.isSelected)
          : cur.is_selected;

      const upd = await client.query(
        `
        UPDATE cart_items
        SET size_id = $1, topping_ids = $2::int[],
            option_label = $3, unit_price = $4, quantity = $5,
            is_selected = $6, updated_at = NOW()
        WHERE cart_item_id = $7
        RETURNING *
        `,
        [
          computed.sizeId,
          computed.toppingIds,
          computed.optionLabel,
          computed.unitPrice,
          computed.quantity,
          isSelected,
          cartItemId,
        ],
      );
      return upd.rows[0];
    });

    return res.json({ ok: true, item: updated });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:cartItemId", async (req, res, next) => {
  try {
    await query(
      "DELETE FROM cart_items WHERE cart_item_id = $1 AND user_id = $2",
      [Number(req.params.cartItemId), req.user.user_id],
    );
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

router.delete("/", async (req, res, next) => {
  try {
    const selectedOnly = req.query.selectedOnly === "true";
    await query(
      selectedOnly
        ? "DELETE FROM cart_items WHERE user_id = $1 AND is_selected = TRUE"
        : "DELETE FROM cart_items WHERE user_id = $1",
      [req.user.user_id],
    );
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

router.post("/dong-bo", async (req, res, next) => {
  try {
    const localItems = Array.isArray(req.body?.items) ? req.body.items : [];
    await withTransaction(async (client) => {
      for (const raw of localItems) {
        try {
          const computed = await computeCartItem(client, {
            dishId: raw.combo ? null : raw.id,
            comboId: raw.combo ? raw.id : null,
            sizeId: raw.sizeId || null,
            toppingIds: raw.toppingIds || [],
            optionLabel: raw.opt,
            quantity: raw.qty || 1,
          });

          const ex = await client.query(
            `
            SELECT cart_item_id, quantity
            FROM cart_items
            WHERE user_id = $1
              AND dish_id IS NOT DISTINCT FROM $2
              AND combo_id IS NOT DISTINCT FROM $3
              AND option_label = $4
            LIMIT 1
            `,
            [req.user.user_id, computed.dishId, computed.comboId, computed.optionLabel],
          );

          if (ex.rowCount > 0) {
            await client.query(
              "UPDATE cart_items SET quantity = $1, updated_at = NOW() WHERE cart_item_id = $2",
              [Math.min(20, ex.rows[0].quantity + computed.quantity), ex.rows[0].cart_item_id],
            );
          } else {
            await client.query(
              `
              INSERT INTO cart_items (
                user_id, dish_id, combo_id, size_id, topping_ids, option_label, unit_price, quantity
              ) VALUES ($1, $2, $3, $4, $5::int[], $6, $7, $8)
              `,
              [
                req.user.user_id,
                computed.dishId,
                computed.comboId,
                computed.sizeId,
                computed.toppingIds,
                computed.optionLabel,
                computed.unitPrice,
                computed.quantity,
              ],
            );
          }
        } catch (_) {
          // Bỏ qua item lỗi/ngừng bán
        }
      }
    });

    const refreshed = await query(
      "SELECT * FROM cart_items WHERE user_id = $1 ORDER BY cart_item_id ASC",
      [req.user.user_id],
    );
    return res.json({ ok: true, items: refreshed.rows });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
