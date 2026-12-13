const { requireLookupSession, getBookingDetailByCode } = require("./traCuu");
const { optionalAuth } = require("../middlewares/auth");

const CUTOFF_HOURS = 24; // Phải đổi/hủy trước giờ ăn ít nhất 24 tiếng
const MAX_RESCHEDULE = 1; // Chỉ được đổi lịch miễn phí tối đa 1 lần

const express = require("express");
const crypto = require("crypto");
const { pool, cleanupExpiredBookings } = require("../db");

const router = express.Router();

const MIN_GUESTS = 1;
const MAX_GUESTS = 15;
const DEPOSIT_RATE = 0.5; // Cọc 50%

/* =====================================================================
   CÁC HÀM TIỆN ÍCH (HELPER)
   ===================================================================== */

function isValidISODate(dateStr) {
  return typeof dateStr === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

function normalizePhone(phoneStr) {
  return String(phoneStr || "").replace(/\D/g, "");
}

function isValidVNPhone(phoneStr) {
  const cleaned = normalizePhone(phoneStr);
  return /^0\d{9}$/.test(cleaned);
}

// Sinh mã đặt bàn kết hợp thời gian thực (giờ VN) + 2 số ngẫu nhiên
// Ví dụ: DB26112916081207 (16 ký tự)
function generateBookingCode() {
  const nowVN = new Date(Date.now() + 7 * 60 * 60 * 1000);

  const yy = String(nowVN.getUTCFullYear()).slice(-2);
  const mm = String(nowVN.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(nowVN.getUTCDate()).padStart(2, "0");
  const hh = String(nowVN.getUTCHours()).padStart(2, "0");
  const min = String(nowVN.getUTCMinutes()).padStart(2, "0");
  const ss = String(nowVN.getUTCSeconds()).padStart(2, "0");
  const randomSuffix = String(crypto.randomInt(0, 100)).padStart(2, "0");

  return `DB${yy}${mm}${dd}${hh}${min}${ss}${randomSuffix}`;
}

/* =====================================================================
   API 1: GET /api/dat-ban/bang-gia
   ===================================================================== */
router.get("/bang-gia", async (req, res) => {
  try {
    // Lấy bảng giá phí giữ bàn từ table_fee_types
    const feeResult = await pool.query(`
      SELECT fee_type, fee_amount
      FROM table_fee_types
    `);

    // Lấy bảng giá gói trang trí từ setup_packages
    const packageResult = await pool.query(`
      SELECT package_id, price
      FROM setup_packages
      WHERE is_active = TRUE
    `);

    const tablePrices = {};
    for (const row of feeResult.rows) {
      tablePrices[row.fee_type] = Number(row.fee_amount);
    }

    const packagePrices = {};
    for (const row of packageResult.rows) {
      packagePrices[row.package_id] = Number(row.price);
    }

    return res.json({
      table: tablePrices,
      pkg: packagePrices,
    });
  } catch (err) {
    console.error("❌ [GET /bang-gia] Lỗi:", err.message);
    return res.status(500).json({
      ok: false,
      message: "Không thể tải bảng giá từ cơ sở dữ liệu.",
      detail: err.message,
    });
  }
});

/* =====================================================================
   API 2: GET /api/dat-ban/suat?ngay=2026-12-05&so_khach=4
   ===================================================================== */
router.get("/suat", async (req, res) => {
  const ngay = req.query.ngay;
  const soKhach = parseInt(req.query.so_khach, 10) || 2;

  if (!isValidISODate(ngay)) {
    return res.status(400).json({
      ok: false,
      message: "Thiếu hoặc sai định dạng ngày (cần YYYY-MM-DD).",
    });
  }

  try {
    await cleanupExpiredBookings();

    // Lấy danh sách suất giờ đang hoạt động từ booking_slots
    const slotsResult = await pool.query(`
      SELECT slot_id
      FROM booking_slots
      WHERE is_active = TRUE
      ORDER BY display_order ASC, start_time ASC
    `);

    const slotStatuses = [];

    for (const slot of slotsResult.rows) {
      const checkFreeResult = await pool.query(
        `
        SELECT 1
        FROM restaurant_tables t
        WHERE t.is_active = TRUE
          AND t.seats >= $1
          AND NOT EXISTS (
            SELECT 1
            FROM reservations r
            WHERE r.table_id = t.table_id
              AND r.res_date = $2::date
              AND r.slot_id = $3
              AND r.status IN ('holding', 'pending', 'confirmed')
          )
        LIMIT 1
        `,
        [soKhach, ngay, slot.slot_id],
      );

      slotStatuses.push({
        id: slot.slot_id,
        status: checkFreeResult.rowCount > 0 ? "available" : "full",
      });
    }

    return res.json(slotStatuses);
  } catch (err) {
    console.error("❌ [GET /suat] Lỗi:", err.message);
    return res.status(500).json({
      ok: false,
      message: "Không thể kiểm tra danh sách suất giờ.",
      detail: err.message,
    });
  }
});

/* =====================================================================
   API 3: GET /api/dat-ban/ban-trong?ngay=2026-12-05&suat=1830&so_khach=4
   ===================================================================== */
router.get("/ban-trong", async (req, res) => {
  const ngay = req.query.ngay;
  const suat = req.query.suat;

  if (!isValidISODate(ngay) || !suat) {
    return res.status(400).json({
      ok: false,
      message: "Cần truyền đủ tham số ngay (YYYY-MM-DD) và suat.",
    });
  }

  try {
    await cleanupExpiredBookings();

    // 1. Lấy toàn bộ mã bàn đang hoạt động từ restaurant_tables
    const allTablesResult = await pool.query(`
      SELECT table_id
      FROM restaurant_tables
      WHERE is_active = TRUE
    `);

    // 2. Lấy danh sách bàn đang có đơn hiệu lực trong bảng reservations
    const bookedTablesResult = await pool.query(
      `
      SELECT table_id
      FROM reservations
      WHERE res_date = $1::date
        AND slot_id = $2
        AND status IN ('holding', 'pending', 'confirmed')
      `,
      [ngay, suat],
    );

    const bookedSet = new Set(
      bookedTablesResult.rows.map((row) => row.table_id),
    );

    const tableStatusMap = {};
    for (const row of allTablesResult.rows) {
      tableStatusMap[row.table_id] = bookedSet.has(row.table_id)
        ? "booked"
        : "available";
    }

    return res.json(tableStatusMap);
  } catch (err) {
    console.error("❌ [GET /ban-trong] Lỗi:", err.message);
    return res.status(500).json({
      ok: false,
      message: "Không thể tải trạng thái sơ đồ bàn.",
      detail: err.message,
    });
  }
});

/* =====================================================================
   API 4: POST /api/dat-ban
   ===================================================================== */
router.post("/", optionalAuth, async (req, res) => {
  const {
    date,
    slotId,
    guests,
    tableId,
    packageId = "mac_dinh",
    customer,
  } = req.body || {};

  // --- BƯỚC 1: KIỂM TRA DỮ LIỆU ĐẦU VÀO ---
  if (!isValidISODate(date)) {
    return res
      .status(400)
      .json({ ok: false, message: "Ngày đặt bàn không hợp lệ." });
  }
  if (!slotId || !tableId) {
    return res
      .status(400)
      .json({ ok: false, message: "Vui lòng chọn đầy đủ suất giờ và bàn." });
  }

  const guestCount = Number(guests);
  if (
    !Number.isInteger(guestCount) ||
    guestCount < MIN_GUESTS ||
    guestCount > MAX_GUESTS
  ) {
    return res.status(400).json({
      ok: false,
      message: `Số khách phải từ ${MIN_GUESTS} đến ${MAX_GUESTS} người.`,
    });
  }

  const customerName = String(customer?.name || "").trim();
  const customerPhone = normalizePhone(customer?.phone);
  const customerNote = String(customer?.note || "")
    .trim()
    .slice(0, 500);

  if (!customerName) {
    return res
      .status(400)
      .json({ ok: false, message: "Vui lòng nhập họ tên người đặt." });
  }
  if (!isValidVNPhone(customerPhone)) {
    return res.status(400).json({
      ok: false,
      message: "Số điện thoại không hợp lệ (cần 10 chữ số, bắt đầu bằng 0).",
    });
  }

  const client = await pool.connect();

  try {
    // --- BƯỚC 2: DỌN ĐƠN QUÁ HẠN 5 PHÚT ---
    await cleanupExpiredBookings(client);

    // --- BƯỚC 3: TRA CỨU BÀN (+ PHÍ BÀN), SUẤT GIỜ & GÓI TRANG TRÍ ---
    const tableResult = await client.query(
      `
      SELECT t.table_id, t.seats, f.fee_amount
      FROM restaurant_tables t
      JOIN table_fee_types f ON t.fee_type = f.fee_type
      WHERE t.table_id = $1 AND t.is_active = TRUE
      `,
      [tableId],
    );
    if (tableResult.rowCount === 0) {
      return res
        .status(404)
        .json({ ok: false, message: `Không tìm thấy bàn ${tableId}.` });
    }

    const table = tableResult.rows[0];
    if (guestCount > table.seats) {
      return res.status(400).json({
        ok: false,
        message: `Bàn ${table.table_id} chỉ có tối đa ${table.seats} chỗ, không đủ cho ${guestCount} khách.`,
      });
    }

    const slotResult = await client.query(
      `
      SELECT slot_id,
             start_time,
             (EXTRACT(EPOCH FROM (end_time - start_time)) / 60)::int AS duration_min
      FROM booking_slots
      WHERE slot_id = $1 AND is_active = TRUE
      `,
      [slotId],
    );
    if (slotResult.rowCount === 0) {
      return res
        .status(404)
        .json({ ok: false, message: "Suất giờ không tồn tại." });
    }
    const slot = slotResult.rows[0];

    const pkgResult = await client.query(
      `
      SELECT package_id, price
      FROM setup_packages
      WHERE package_id = $1 AND is_active = TRUE
      `,
      [packageId],
    );
    if (pkgResult.rowCount === 0) {
      return res
        .status(404)
        .json({ ok: false, message: "Gói trang trí không hợp lệ." });
    }
    const pkg = pkgResult.rows[0];

    // --- BƯỚC 4: SERVER TỰ TÍNH TIỀN ---
    const tableFee = Number(table.fee_amount);
    const pkgFee = Number(pkg.price);
    const discountAmount = 0;
    const totalAmount = Math.max(0, tableFee + pkgFee - discountAmount);
    const depositAmount = Math.round(totalAmount * DEPOSIT_RATE);
    const startAt = `${date} ${slot.start_time}+07:00`;

    // --- BƯỚC 5: LƯU ĐƠN VÀO BẢNG RESERVATIONS (KHÓA BÀN 5 PHÚT) ---
    let userId = req.user ? req.user.user_id : null;
    if (!userId) {
      const uMatch = await client.query(
        "SELECT user_id FROM users WHERE phone = $1 LIMIT 1",
        [customerPhone],
      );
      if (uMatch.rowCount > 0) {
        userId = uMatch.rows[0].user_id;
      }
    }

    let bookingCode = "";
    let holdExpiresAt = null;
    const MAX_RETRY = 3;

    for (let attempt = 1; attempt <= MAX_RETRY; attempt++) {
      bookingCode = generateBookingCode();

      try {
        const insertResult = await client.query(
          `
          INSERT INTO reservations (
            booking_code, user_id, res_date, slot_id, start_at, duration_min, guests,
            table_id, package_id,
            customer_name, customer_phone, customer_note,
            table_fee, package_fee, discount_amount, total_amount, deposit_amount,
            status, hold_expires_at
          ) VALUES (
            $1, $2, $3::date, $4, $5::timestamptz, $6, $7,
            $8, $9,
            $10, $11, $12,
            $13, $14, $15, $16, $17,
            'holding', NOW() + INTERVAL '5 minutes'
          )
          RETURNING hold_expires_at
          `,
          [
            bookingCode,
            userId,
            date,
            slot.slot_id,
            startAt,
            slot.duration_min || 90,
            guestCount,
            table.table_id,
            pkg.package_id,
            customerName,
            customerPhone,
            customerNote,
            tableFee,
            pkgFee,
            discountAmount,
            totalAmount,
            depositAmount,
          ],
        );

        holdExpiresAt = insertResult.rows[0].hold_expires_at.toISOString();
        break;
      } catch (err) {
        const isDuplicateCode =
          err.code === "23505" &&
          err.constraint &&
          (err.constraint.includes("booking_code") ||
            err.constraint.includes("pkey"));

        if (isDuplicateCode && attempt < MAX_RETRY) {
          continue;
        }
        throw err;
      }
    }

    // Trả về đúng tên trường mà Frontend (dat_ban.js) đang đọc
    return res.status(201).json({
      ok: true,
      bookingId: bookingCode,
      holdExpiresAt,
      total: totalAmount,
      deposit: depositAmount,
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.json({
        ok: false,
        code: "TABLE_TAKEN",
        tableId,
      });
    }

    console.error("❌ [POST /api/dat-ban] Lỗi:", err.message);
    return res.status(500).json({
      ok: false,
      message: "Có lỗi phía máy chủ khi giữ bàn. Vui lòng thử lại.",
      detail: err.message,
    });
  } finally {
    client.release();
  }
});

/* =====================================================================
   API 5: POST /api/dat-ban/:code/doi-lich
   Mục đích: Đổi ngày, suất giờ, bàn, số khách (trước 24h, tối đa 1 lần)
   ===================================================================== */
router.post("/:code/doi-lich", requireLookupSession, async (req, res) => {
  const bookingCode = req.params.code;
  const phone = req.lookupPhone;
  const { date, slotId, tableId, guests } = req.body || {};

  if (!isValidISODate(date) || !slotId || !tableId) {
    return res
      .status(400)
      .json({
        ok: false,
        message: "Thiếu thông tin ngày, suất giờ hoặc bàn mới.",
      });
  }

  const guestCount = Number(guests);
  if (
    !Number.isInteger(guestCount) ||
    guestCount < MIN_GUESTS ||
    guestCount > MAX_GUESTS
  ) {
    return res.status(400).json({
      ok: false,
      message: `Số khách phải từ ${MIN_GUESTS} đến ${MAX_GUESTS} người.`,
    });
  }

  const client = await pool.connect();

  try {
    await cleanupExpiredBookings(client);

    // 1. Tìm đơn đặt bàn đúng mã và đúng SĐT đã xác minh
    const currentRes = await client.query(
      `
      SELECT reservation_id, booking_code, status, start_at, table_id, rescheduled_count
      FROM reservations
      WHERE booking_code = $1 AND customer_phone = $2
      `,
      [bookingCode, phone],
    );

    if (currentRes.rowCount === 0) {
      return res
        .status(404)
        .json({
          ok: false,
          code: "NOT_FOUND",
          message: "Không tìm thấy đơn đặt bàn.",
        });
    }

    const current = currentRes.rows[0];

    // 2. Kiểm tra các quy tắc nghiệp vụ (trạng thái, số lần đổi, mốc 24 giờ)
    if (current.status !== "confirmed") {
      return res.json({
        ok: false,
        code: "NOT_ALLOWED",
        message: "Chỉ đơn đã xác nhận mới được đổi lịch.",
      });
    }

    if ((current.rescheduled_count || 0) >= MAX_RESCHEDULE) {
      return res.json({
        ok: false,
        code: "LIMIT",
        message: "Đơn này đã sử dụng hết lượt đổi lịch miễn phí.",
      });
    }

    const hoursUntilMeal =
      (new Date(current.start_at).getTime() - Date.now()) / (1000 * 60 * 60);
    if (hoursUntilMeal < CUTOFF_HOURS) {
      return res.json({
        ok: false,
        code: "TOO_LATE",
        message: "Chỉ hỗ trợ đổi lịch trực tuyến trước 24 giờ.",
      });
    }

    // 3. Kiểm tra bàn mới & suất giờ mới có hợp lệ không
    const tableResult = await client.query(
      "SELECT table_id, seats FROM restaurant_tables WHERE table_id = $1 AND is_active = TRUE",
      [tableId],
    );
    if (tableResult.rowCount === 0) {
      return res
        .status(404)
        .json({ ok: false, message: `Không tìm thấy bàn ${tableId}.` });
    }
    if (guestCount > tableResult.rows[0].seats) {
      return res.status(400).json({
        ok: false,
        message: `Bàn ${tableId} chỉ có ${tableResult.rows[0].seats} chỗ, không đủ cho ${guestCount} khách.`,
      });
    }

    const slotResult = await client.query(
      `
      SELECT slot_id, start_time,
             (EXTRACT(EPOCH FROM (end_time - start_time)) / 60)::int AS duration_min
      FROM booking_slots
      WHERE slot_id = $1 AND is_active = TRUE
      `,
      [slotId],
    );
    if (slotResult.rowCount === 0) {
      return res
        .status(404)
        .json({ ok: false, message: "Suất giờ không tồn tại." });
    }
    const slot = slotResult.rows[0];

    // 4. Kiểm tra bàn mới ở ngày & suất mới có bị đơn KHÁC đặt chưa
    const conflictRes = await client.query(
      `
      SELECT 1
      FROM reservations
      WHERE table_id = $1
        AND res_date = $2::date
        AND slot_id = $3
        AND status IN ('holding', 'pending', 'confirmed')
        AND reservation_id <> $4
      LIMIT 1
      `,
      [tableId, date, slotId, current.reservation_id],
    );

    if (conflictRes.rowCount > 0) {
      return res.json({ ok: false, code: "TABLE_TAKEN", tableId });
    }

    // 5. Cập nhật lịch mới và lưu vết lịch cũ vào prev_start_at, prev_table_id
    const newStartAt = `${date} ${slot.start_time}+07:00`;
    await client.query(
      `
      UPDATE reservations
      SET prev_start_at = start_at,
          prev_table_id = table_id,
          res_date = $1::date,
          slot_id = $2,
          start_at = $3::timestamptz,
          duration_min = $4,
          table_id = $5,
          guests = $6,
          rescheduled_count = COALESCE(rescheduled_count, 0) + 1,
          updated_at = NOW()
      WHERE reservation_id = $7
      `,
      [
        date,
        slot.slot_id,
        newStartAt,
        slot.duration_min || 90,
        tableId,
        guestCount,
        current.reservation_id,
      ],
    );

    const updatedBooking = await getBookingDetailByCode(client, bookingCode);
    return res.json({ ok: true, booking: updatedBooking });
  } catch (err) {
    if (err.code === "23505") {
      return res.json({ ok: false, code: "TABLE_TAKEN", tableId });
    }
    console.error("❌ [POST /doi-lich] Lỗi:", err.message);
    return res
      .status(500)
      .json({
        ok: false,
        message: "Lỗi máy chủ khi đổi lịch.",
        detail: err.message,
      });
  } finally {
    client.release();
  }
});

/* =====================================================================
   API 6: POST /api/dat-ban/:code/huy
   Mục đích: Hủy đơn đặt bàn trước 24h và ghi nhận hoàn 100% cọc
   ===================================================================== */
router.post("/:code/huy", requireLookupSession, async (req, res) => {
  const bookingCode = req.params.code;
  const phone = req.lookupPhone;
  const client = await pool.connect();

  try {
    const currentRes = await client.query(
      `
      SELECT reservation_id, status, start_at, deposit_amount
      FROM reservations
      WHERE booking_code = $1 AND customer_phone = $2
      `,
      [bookingCode, phone],
    );

    if (currentRes.rowCount === 0) {
      return res.status(404).json({ ok: false, code: "NOT_FOUND" });
    }

    const current = currentRes.rows[0];
    const hoursUntilMeal =
      (new Date(current.start_at).getTime() - Date.now()) / (1000 * 60 * 60);

    if (current.status !== "confirmed") {
      return res.json({ ok: false, code: "NOT_ALLOWED" });
    }
    if (hoursUntilMeal < CUTOFF_HOURS) {
      return res.json({ ok: false, code: "TOO_LATE" });
    }

    const refundAmount = Number(current.deposit_amount || 0);

    await client.query(
      `
      UPDATE reservations
      SET status = 'cancelled',
          refund_amount = $1,
          cancelled_at = NOW(),
          updated_at = NOW()
      WHERE reservation_id = $2
      `,
      [refundAmount, current.reservation_id],
    );

    const updatedBooking = await getBookingDetailByCode(client, bookingCode);
    return res.json({
      ok: true,
      booking: updatedBooking,
      refund: refundAmount,
    });
  } catch (err) {
    console.error("❌ [POST /huy] Lỗi:", err.message);
    return res
      .status(500)
      .json({
        ok: false,
        message: "Lỗi máy chủ khi hủy bàn.",
        detail: err.message,
      });
  } finally {
    client.release();
  }
});

module.exports = router;
