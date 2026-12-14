const express = require("express");
const fs = require("fs");
const path = require("path");
const { query } = require("../config/db");
const { optionalAuth } = require("../middlewares/auth");
const { cvUploadLimiter } = require("../middlewares/rateLimit");
const { uploadCvMiddleware, savePrivatePdf } = require("../middlewares/uploadCv");
const { normalizePhone, isValidVNPhone, isValidEmail } = require("../utils/phone");

const router = express.Router();

/**
 * GET /api/blog?cat=cau-chuyen|tin-tuc|meo
 */
router.get("/blog", async (req, res, next) => {
  try {
    const cat = String(req.query.cat || "all").trim();
    const params = [];
    let where = "is_published = TRUE";
    if (cat && cat !== "all") {
      params.push(cat);
      where += ` AND category = $${params.length}`;
    }

    const result = await query(
      `
      SELECT blog_id AS id, category AS cat, tag, breadcrumb AS crumb, title, subtitle AS sub,
             cover_img_url AS img, read_minutes AS mins,
             TO_CHAR(published_date, 'DD/MM/YYYY') AS date,
             body, quote, is_featured AS featured
      FROM blogs
      WHERE ${where}
      ORDER BY is_featured DESC, published_date DESC
      `,
      params,
    );

    return res.json({ ok: true, posts: result.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/blog/:id
 */
router.get("/blog/:id", async (req, res, next) => {
  try {
    const blogId = String(req.params.id || "").trim();
    const postRes = await query(
      `
      SELECT blog_id AS id, category AS cat, tag, breadcrumb AS crumb, title, subtitle AS sub,
             cover_img_url AS img, read_minutes AS mins,
             TO_CHAR(published_date, 'DD/MM/YYYY') AS date,
             body, quote, is_featured AS featured
      FROM blogs
      WHERE blog_id = $1 AND is_published = TRUE
      `,
      [blogId],
    );

    if (postRes.rowCount === 0) {
      return res.status(404).json({ ok: false, code: "BLOG_NOT_FOUND" });
    }

    const post = postRes.rows[0];
    const relRes = await query(
      `
      SELECT blog_id AS id, title, cover_img_url AS img
      FROM blogs
      WHERE blog_id <> $1 AND is_published = TRUE
      ORDER BY (category = $2) DESC, published_date DESC
      LIMIT 2
      `,
      [blogId, post.cat],
    );

    return res.json({ ok: true, post, related: relRes.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/bo-suu-tap?cat=space|food|event|kitchen&offset=0&limit=18
 */
router.get("/bo-suu-tap", async (req, res, next) => {
  try {
    const cat = String(req.query.cat || "all").trim();
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 18));

    const params = [];
    let where = "is_active = TRUE";
    if (cat && cat !== "all") {
      params.push(cat);
      where += ` AND category = $${params.length}`;
    }

    const countRes = await query(
      `SELECT COUNT(*)::int AS total FROM gallery_photos WHERE ${where}`,
      params,
    );

    params.push(limit, offset);
    const photosRes = await query(
      `
      SELECT photo_id AS id, title, category, img_file AS img, masonry_height AS height
      FROM gallery_photos
      WHERE ${where}
      ORDER BY display_order ASC
      LIMIT $${params.length - 1} OFFSET $${params.length}
      `,
      params,
    );

    return res.json({
      ok: true,
      total: countRes.rows[0].total,
      photos: photosRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/chi-nhanh
 */
router.get("/chi-nhanh", async (_req, res, next) => {
  try {
    const result = await query(
      `
      SELECT branch_id AS id, name, tag, pin_label AS "shortLabel",
             address, phone AS hotline, open_hours AS "openHours",
             map_x AS "mapX", map_y AS "mapY"
      FROM branches
      WHERE is_active = TRUE
      ORDER BY branch_id ASC
      `,
    );
    return res.json({ ok: true, branches: result.rows });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/lien-he
 */
router.post("/lien-he", async (req, res, next) => {
  try {
    const sourcePage = req.body?.sourcePage === "thuong_hieu" ? "thuong_hieu" : "lien_he";
    const branchId = req.body?.branchId ? String(req.body.branchId).trim() : null;
    const topic = req.body?.topic ? String(req.body.topic).trim().slice(0, 80) : null;
    const senderName = String(req.body?.name || req.body?.fullName || "").trim();
    const rawPhone = req.body?.phone ? normalizePhone(req.body.phone) : null;
    const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
    const message = String(req.body?.msg || req.body?.message || "").trim();

    if (!senderName) {
      return res.status(400).json({ ok: false, message: "Vui lòng nhập họ và tên." });
    }
    if (sourcePage === "lien_he" && rawPhone && !isValidVNPhone(rawPhone)) {
      return res.status(400).json({ ok: false, message: "Số điện thoại không hợp lệ." });
    }
    if (email && !isValidEmail(email)) {
      return res.status(400).json({ ok: false, message: "Email không đúng định dạng." });
    }
    if (!message || (sourcePage === "thuong_hieu" && message.length < 10)) {
      return res.status(400).json({
        ok: false,
        message: "Vui lòng nhập nội dung lời nhắn hợp lệ.",
      });
    }

    const ins = await query(
      `
      INSERT INTO contact_messages (
        source_page, branch_id, topic, sender_name, sender_phone, sender_email, message, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'NEW')
      RETURNING message_id, status, created_at
      `,
      [sourcePage, branchId, topic, senderName, rawPhone, email, message],
    );

    return res.status(201).json({
      ok: true,
      messageId: ins.rows[0].message_id,
      status: ins.rows[0].status,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/tuyen-dung?team=phuc-vu|bep|giao-hang
 */
router.get("/tuyen-dung", optionalAuth, async (req, res, next) => {
  try {
    const team = String(req.query.team || "all").trim();
    const params = [];
    let where = "is_open = TRUE";
    if (team && team !== "all") {
      params.push(team);
      where += ` AND team = $${params.length}`;
    }

    const jobsRes = await query(
      `
      SELECT job_id AS id, team, icon_name AS icon, title, employment_type AS type,
             area, shift, salary_range AS salary,
             descriptions AS desc, requirements AS req, perks
      FROM job_postings
      WHERE ${where}
      ORDER BY created_at ASC
      `,
      params,
    );

    let savedSet = new Set();
    if (req.user) {
      const sRes = await query(
        "SELECT job_id FROM saved_jobs WHERE user_id = $1",
        [req.user.user_id],
      );
      savedSet = new Set(sRes.rows.map((r) => r.job_id));
    }

    const jobs = jobsRes.rows.map((j) => ({
      ...j,
      saved: savedSet.has(j.id),
    }));

    return res.json({ ok: true, jobs });
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/tuyen-dung/ung-tuyen
 */
router.post(
  "/tuyen-dung/ung-tuyen",
  cvUploadLimiter,
  optionalAuth,
  uploadCvMiddleware,
  async (req, res, next) => {
    try {
      const jobId = String(req.body?.jobId || req.body?.job || "").trim();
      const applicantName = String(req.body?.name || req.body?.applicantName || "").trim();
      const applicantPhone = normalizePhone(req.body?.phone || req.body?.applicantPhone);
      const applicantEmail = String(req.body?.email || "").trim().toLowerCase() || null;
      const coverNote = String(req.body?.note || "").trim().slice(0, 1000) || null;

      if (!jobId) {
        return res.status(400).json({ ok: false, message: "Vui lòng chọn vị trí ứng tuyển." });
      }
      if (!applicantName || /[\d!@#$%^&*()_+=<>?/\\|{}[\]~`"]/.test(applicantName)) {
        return res.status(400).json({ ok: false, message: "Họ và tên không hợp lệ." });
      }
      if (!isValidVNPhone(applicantPhone)) {
        return res.status(400).json({
          ok: false,
          message: "Số điện thoại phải gồm 10 chữ số, bắt đầu bằng 0.",
        });
      }
      if (applicantEmail && !isValidEmail(applicantEmail)) {
        return res.status(400).json({ ok: false, message: "Email không đúng định dạng." });
      }

      const jobCheck = await query(
        "SELECT job_id FROM job_postings WHERE job_id = $1 AND is_open = TRUE",
        [jobId],
      );
      if (jobCheck.rowCount === 0) {
        return res.status(404).json({
          ok: false,
          code: "JOB_NOT_FOUND",
          message: "Vị trí tuyển dụng không tồn tại hoặc đã đóng.",
        });
      }

      const savedFile = await savePrivatePdf(req.file);

      let ins;
      try {
        ins = await query(
          `
          INSERT INTO job_applications (
            job_id, applicant_name, applicant_phone, applicant_email,
            cv_file_url, cv_file_name, cv_file_size_bytes, cover_note, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'SUBMITTED')
          RETURNING application_id, status, applied_at
          `,
          [
            jobId,
            applicantName,
            applicantPhone,
            applicantEmail,
            savedFile.relativePath,
            savedFile.originalName,
            savedFile.sizeBytes,
            coverNote,
          ],
        );
      } catch (dbErr) {
        const orphanPath = path.resolve(__dirname, "..", savedFile.relativePath);
        fs.promises.unlink(orphanPath).catch(() => {});
        throw dbErr;
      }

      return res.status(201).json({
        ok: true,
        applicationId: ins.rows[0].application_id,
        status: ins.rows[0].status,
      });
    } catch (err) {
      if (err.code === "23505") {
        return res.status(409).json({
          ok: false,
          code: "ALREADY_APPLIED",
          message: "Số điện thoại này đã nộp hồ sơ cho vị trí này và đang được xử lý.",
        });
      }
      return next(err);
    }
  },
);

/**
 * GET /api/danh-gia/noi-bat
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

module.exports = router;
