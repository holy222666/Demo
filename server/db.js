require("dotenv").config();
const { Pool } = require("pg");

if (!process.env.DATABASE_URL) {
  console.error("❌ LỖI: Thiếu DATABASE_URL trong file server/.env");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

pool.on("error", (err) => {
  console.error("⚠️ Lỗi kết nối ngầm PostgreSQL:", err.message);
});

/**
 * Tự động nhả bàn cho các đơn đang giữ chỗ ('holding') quá 5 phút
 */
async function cleanupExpiredBookings(dbClient = pool) {
  const sql = `
    UPDATE reservations
    SET status = 'expired',
        updated_at = NOW()
    WHERE status = 'holding'
      AND hold_expires_at < NOW()
  `;
  await dbClient.query(sql);
}

module.exports = {
  pool,
  cleanupExpiredBookings,
};
