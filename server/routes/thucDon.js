const express = require("express");
const { query } = require("../config/db");
const { normalizeSearch } = require("../utils/vietnamese");

const router = express.Router();

/**
 * GET /api/thuc-don/danh-muc
 */
router.get("/danh-muc", async (_req, res, next) => {
  try {
    const result = await query(
      `
      SELECT c.category_id AS id,
             c.name,
             c.img_url AS img,
             c.display_order,
             COUNT(d.dish_id)::int AS count
      FROM categories c
      LEFT JOIN dishes d ON c.category_id = d.category_id
      GROUP BY c.category_id, c.name, c.img_url, c.display_order
      ORDER BY c.display_order ASC
      `,
    );

    const totalCount = result.rows.reduce((sum, r) => sum + Number(r.count || 0), 0);
    return res.json({
      ok: true,
      totalCount,
      categories: result.rows,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/thuc-don/mon-an
 * Lọc danh mục (cat), tìm không dấu (q), khoảng giá (minPrice, maxPrice),
 * cờ lọc (veg, mild, gf), sắp xếp (sort=pop|asc|desc), phân trang 12 món/trang.
 */
router.get("/mon-an", async (req, res, next) => {
  try {
    const cat = String(req.query.cat || "all").trim();
    const rawQ = String(req.query.q || "").trim();
    const minPrice = req.query.minPrice != null ? Number(req.query.minPrice) : null;
    const maxPrice = req.query.maxPrice != null ? Number(req.query.maxPrice) : null;
    const isVeg = req.query.veg === "true" || req.query.veg === "1";
    const isMild = req.query.mild === "true" || req.query.mild === "1";
    const isGf = req.query.gf === "true" || req.query.gf === "1";
    const sort = String(req.query.sort || "pop").trim();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(48, Math.max(1, parseInt(req.query.limit, 10) || 12));
    const offset = (page - 1) * limit;

    const conditions = ["1 = 1"];
    const params = [];

    if (cat && cat !== "all") {
      params.push(cat);
      conditions.push(`d.category_id = $${params.length}`);
    }
    if (Number.isFinite(minPrice) && minPrice >= 0) {
      params.push(minPrice);
      conditions.push(`d.price >= $${params.length}`);
    }
    if (Number.isFinite(maxPrice) && maxPrice >= 0) {
      params.push(maxPrice);
      conditions.push(`d.price <= $${params.length}`);
    }
    if (isVeg) conditions.push("d.is_veg = TRUE");
    if (isMild) conditions.push("d.is_mild = TRUE");
    if (isGf) conditions.push("d.is_gf = TRUE");

    // Lấy dữ liệu trước và hỗ trợ tìm không dấu ngay cả khi PostgreSQL chưa cài extension unaccent
    const orderSql =
      sort === "asc"
        ? "d.price ASC, d.display_order ASC"
        : sort === "desc"
          ? "d.price DESC, d.display_order ASC"
          : "d.display_order ASC, d.sold_count DESC";

    const sql = `
      SELECT d.dish_id AS id,
             d.category_id AS cat,
             d.name,
             d.short_desc AS desc,
             d.price::int AS price,
             d.old_price::int AS "oldPrice",
             d.tag,
             d.home_tag AS "homeTag",
             d.main_img_url AS img,
             d.is_veg AS veg,
             d.is_mild AS mild,
             d.is_gf AS gf,
             d.stock_status AS "stockStatus",
             d.rating::float AS rating,
             d.reviews_count AS reviews
      FROM dishes d
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${orderSql}
    `;

    const result = await query(sql, params);
    let rows = result.rows;

    if (rawQ) {
      const qNorm = normalizeSearch(rawQ);
      rows = rows.filter((d) =>
        normalizeSearch(`${d.name} ${d.desc}`).includes(qNorm),
      );
    }

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const items = rows.slice(offset, offset + limit);

    return res.json({
      ok: true,
      items,
      total,
      page,
      limit,
      totalPages,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/thuc-don/combo
 */
router.get("/combo", async (_req, res, next) => {
  try {
    const combosRes = await query(
      `
      SELECT c.combo_id AS id,
             c.name,
             c.price::int AS price,
             c.description AS desc,
             c.img_url AS img,
             COALESCE(
               json_agg(
                 json_build_object(
                   'dishId', ci.dish_id,
                   'name', d.name,
                   'quantity', ci.quantity,
                   'img', d.main_img_url
                 ) ORDER BY ci.dish_id
               ) FILTER (WHERE ci.dish_id IS NOT NULL),
               '[]'
             ) AS items
      FROM combos c
      LEFT JOIN combo_items ci ON c.combo_id = ci.combo_id
      LEFT JOIN dishes d ON ci.dish_id = d.dish_id
      WHERE c.is_active = TRUE
      GROUP BY c.combo_id, c.name, c.price, c.description, c.img_url
      ORDER BY c.combo_id ASC
      `,
    );

    return res.json({ ok: true, combos: combosRes.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/thuc-don/mon-an/:id
 */
router.get("/mon-an/:id", async (req, res, next) => {
  try {
    const dishId = String(req.params.id || "").trim();
    const dishRes = await query(
      `
      SELECT d.*, c.name AS category_name
      FROM dishes d
      JOIN categories c ON d.category_id = c.category_id
      WHERE d.dish_id = $1
      `,
      [dishId],
    );

    if (dishRes.rowCount === 0) {
      return res.status(404).json({
        ok: false,
        code: "DISH_NOT_FOUND",
        message: "Không tìm thấy món ăn.",
      });
    }

    const dish = dishRes.rows[0];
    const [imagesRes, sizesRes, toppingsRes, reviewsRes] = await Promise.all([
      query(
        "SELECT image_id, img_url FROM dish_images WHERE dish_id = $1 ORDER BY display_order ASC",
        [dishId],
      ),
      query(
        "SELECT size_id AS id, label, note, extra_price::int AS add, is_default FROM dish_sizes WHERE dish_id = $1 ORDER BY display_order ASC",
        [dishId],
      ),
      query(
        "SELECT topping_id AS id, name, price::int AS price, is_default_checked AS \"defaultChecked\" FROM dish_toppings WHERE dish_id = $1 ORDER BY display_order ASC",
        [dishId],
      ),
      query(
        "SELECT dish_review_id AS id, author_name AS author, rating, content AS text, created_at FROM dish_reviews WHERE dish_id = $1 ORDER BY created_at DESC",
        [dishId],
      ),
    ]);

    let suggest = [];
    if (Array.isArray(dish.suggest_dish_ids) && dish.suggest_dish_ids.length > 0) {
      const sugRes = await query(
        `
        SELECT dish_id AS id, name, short_desc AS desc, price::int AS price,
               tag, main_img_url AS img, category_id AS cat, is_veg AS veg
        FROM dishes
        WHERE dish_id = ANY($1::text[])
        `,
        [dish.suggest_dish_ids],
      );
      suggest = sugRes.rows;
    }

    return res.json({
      ok: true,
      dish: {
        id: dish.dish_id,
        cat: dish.category_id,
        catName: dish.category_name,
        name: dish.name,
        desc: dish.short_desc,
        long: dish.long_desc,
        price: Number(dish.price),
        oldPrice: dish.old_price ? Number(dish.old_price) : null,
        tag: dish.tag,
        rank: dish.rank_label,
        img: dish.main_img_url,
        veg: dish.is_veg,
        mild: dish.is_mild,
        gf: dish.is_gf,
        stockStatus: dish.stock_status,
        rating: Number(dish.rating),
        reviewsCount: dish.reviews_count,
        sold: dish.sold_count,
        title: dish.detail_title,
        story: dish.story || [],
        ingredients: dish.ingredients,
        allergy: dish.allergy_note,
        nutrition: dish.nutrition,
        perks: dish.perks || [],
        gallery: imagesRes.rows.map((r) => r.img_url),
        sizes: sizesRes.rows,
        toppings: toppingsRes.rows,
        reviews: reviewsRes.rows,
        suggest,
      },
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
