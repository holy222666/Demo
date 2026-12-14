const { pool, cleanupExpiredBookings } = require("../db");

/**
 * Đổi 1 dòng SQL từ bảng reservations sang đúng định dạng Booking mà Frontend cần.
 */
function mapReservationRow(row) {
  const booking = {
    code: row.booking_code,
    status: row.status === "holding" ? "pending" : row.status,
    at: new Date(row.start_at).toISOString(),
    durationMin: Number(row.duration_min || 90),
    guests: Number(row.guests || 0),
    tableId: row.table_id,
    floor: row.floor_id || 1,
    zone: row.zone_name || "",
    pkg: row.package_id || "mac_dinh",
    pkgName: row.package_name || "Mặc định",
    deposit: Number(row.deposit_amount || 0),
    paidVia: row.paid_via || (row.paid_at ? "VietQR" : null),
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    rescheduled: Number(row.rescheduled_count || 0),
    prevAt: row.prev_start_at ? new Date(row.prev_start_at).toISOString() : null,
    name: row.customer_name || "",
    phone: row.customer_phone || "",
  };

  if (Number(row.refund_amount || 0) > 0) {
    booking.refund = Number(row.refund_amount);
  }
  return booking;
}

/**
 * Đổi 1 dòng SQL từ bảng orders (+ json_agg order_items) sang đúng định dạng Order mà Frontend cần.
 * Khớp chuẩn 4 field với FE (don_dat.js): receiver, paid, eta, img.
 */
function normalizeOrderStatus(status, isPaid) {
  const s = String(status || "").trim().toLowerCase();
  if (isPaid && (s === "pending_payment" || s === "awaiting_verification")) {
    return "placed";
  }
  return s || "placed";
}

function mapOrderRow(row) {
  const items = Array.isArray(row.items)
    ? row.items.map((it) => ({
        id: it.id || it.dishId || it.comboId || "",
        dishId: it.dishId || null,
        comboId: it.comboId || null,
        name: it.name || "",
        img: it.img || "",
        opt: it.opt || "",
        qty: Number(it.qty || 0),
        price: Number(it.price || 0),
      }))
    : [];

  const isPaid = Boolean(row.is_paid);
  const order = {
    code: row.order_code,
    status: normalizeOrderStatus(row.status, isPaid),
    at: new Date(row.placed_at).toISOString(),
    eta: row.eta_at ? new Date(row.eta_at).toISOString() : null,
    isPickup: Boolean(row.is_pickup),
    address: row.full_address || "",
    apt: row.apt_note || "",
    receiver: row.receiver_name || "",
    phone: row.receiver_phone || "",
    payMethod: row.pay_method || "cod",
    paid: isPaid,
    subtotal: Number(row.subtotal || 0),
    shipFee: Number(row.ship_fee || 0),
    discount: Number(row.discount_amount || 0),
    total: Number(row.total_amount || 0),
    items,
  };

  if (Number(row.refund_amount || 0) > 0) {
    order.refund = Number(row.refund_amount);
  }
  return order;
}

/**
 * Lấy chi tiết 1 đơn đặt bàn kèm thông tin tầng, khu vực, tên gói.
 */
async function getBookingDetailByCode(dbClient, bookingCode) {
  const result = await dbClient.query(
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
    WHERE r.booking_code = $1
    `,
    [bookingCode],
  );

  return result.rowCount > 0 ? mapReservationRow(result.rows[0]) : null;
}

/**
 * Lấy danh sách đặt bàn theo SĐT.
 */
async function getBookingsByPhone(phone, dbClient = pool) {
  const result = await dbClient.query(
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
    WHERE r.customer_phone = $1
    ORDER BY r.start_at DESC
    `,
    [phone],
  );

  return result.rows.map(mapReservationRow);
}

/**
 * Lấy danh sách đơn giao hàng (+ món ăn & ảnh) theo SĐT.
 */
async function getOrdersByPhone(phone, dbClient = pool) {
  const result = await dbClient.query(
    `
    SELECT
      o.order_id, o.order_code, o.status, o.placed_at, o.eta_at,
      o.is_pickup, o.full_address, o.apt_note,
      o.receiver_name, o.receiver_phone,
      o.pay_method, o.is_paid,
      o.subtotal, o.ship_fee, o.discount_amount, o.total_amount, o.refund_amount,
      COALESCE(
        json_agg(
          json_build_object(
            'id', COALESCE(oi.dish_id, oi.combo_id),
            'dishId', oi.dish_id,
            'comboId', oi.combo_id,
            'name', oi.item_name,
            'img', COALESCE(d.main_img_url, c.img_url, ''),
            'opt', COALESCE(oi.option_label, ''),
            'qty', oi.quantity,
            'price', oi.unit_price::int
          ) ORDER BY oi.order_item_id
        ) FILTER (WHERE oi.order_item_id IS NOT NULL),
        '[]'::json
      ) AS items
    FROM orders o
    LEFT JOIN order_items oi ON o.order_id = oi.order_id
    LEFT JOIN dishes d ON oi.dish_id = d.dish_id
    LEFT JOIN combos c ON oi.combo_id = c.combo_id
    WHERE o.receiver_phone = $1
    GROUP BY o.order_id
    ORDER BY o.placed_at DESC
    `,
    [phone],
  );

  return result.rows.map(mapOrderRow);
}

/**
 * Lấy toàn bộ lịch sử tra cứu (đặt bàn + đơn giao) theo SĐT đã xác minh.
 */
async function getLookupHistoryByPhone(phone) {
  await cleanupExpiredBookings();

  const [bookings, orders] = await Promise.all([
    getBookingsByPhone(phone),
    getOrdersByPhone(phone),
  ]);

  const customerName =
    (bookings.length > 0 && bookings[0].name) ||
    (orders.length > 0 && orders[0].receiver) ||
    "";

  return {
    name: customerName,
    bookings,
    orders,
  };
}

module.exports = {
  mapReservationRow,
  mapOrderRow,
  getBookingDetailByCode,
  getBookingsByPhone,
  getOrdersByPhone,
  getLookupHistoryByPhone,
};
