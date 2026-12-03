const express = require("express");
const { query } = require("../config/db");
const { normalizeSearch } = require("../utils/vietnamese");

const router = express.Router();

/**
 * GET /api/dia-chi/tinh
 */
router.get("/tinh", async (_req, res, next) => {
  try {
    const result = await query(
      "SELECT province_id AS id, name AS ten FROM provinces ORDER BY name ASC",
    );
    return res.json({ ok: true, provinces: result.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/dia-chi/khu-vuc?provinceId=HCM
 */
router.get("/khu-vuc", async (req, res, next) => {
  try {
    const provinceId = String(req.query.provinceId || "HCM").trim();
    const result = await query(
      `
      SELECT area_id AS id, name AS ten, is_in_delivery_zone AS "inDeliveryZone"
      FROM delivery_areas
      WHERE province_id = $1
      ORDER BY area_id ASC
      `,
      [provinceId],
    );
    return res.json({ ok: true, areas: result.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/dia-chi/phuong-xa?provinceId=HCM&areaId=q1&q=ben nghe
 */
router.get("/phuong-xa", async (req, res, next) => {
  try {
    const provinceId = String(req.query.provinceId || "HCM").trim();
    const areaId = String(req.query.areaId || "").trim();
    const rawQ = String(req.query.q || "").trim();

    const params = [provinceId];
    let areaWhere = "";
    if (areaId) {
      params.push(areaId);
      areaWhere = `AND w.default_area_id = $${params.length}`;
    }

    const result = await query(
      `
      SELECT w.ward_id AS id,
             w.name AS ten,
             w.ward_type AS loai,
             w.default_area_id AS "khuVucCu",
             da.is_in_delivery_zone AS "inDeliveryZone"
      FROM wards w
      LEFT JOIN delivery_areas da ON w.default_area_id = da.area_id
      WHERE w.province_id = $1 ${areaWhere}
      ORDER BY w.ward_id ASC
      `,
      params,
    );

    let wards = result.rows;
    if (rawQ) {
      const qNorm = normalizeSearch(rawQ);
      wards = wards.filter((w) => normalizeSearch(w.ten).includes(qNorm));
    }

    return res.json({ ok: true, total: wards.length, wards });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
