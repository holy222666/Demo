const { pool, cleanupExpiredBookings } = require("../db");

/**
 * Thực thi 1 câu SQL tham số hóa trên pool.
 * @param {string} text
 * @param {Array} [params]
 */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Lấy 1 client riêng từ pool (caller tự gọi client.release()).
 */
function getClient() {
  return pool.connect();
}

/**
 * Chạy callback bên trong PostgreSQL Transaction (BEGIN -> COMMIT / ROLLBACK).
 * @template T
 * @param {(client: import('pg').PoolClient) => Promise<T>} callback
 * @returns {Promise<T>}
 */
async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch (_) {
      // Bỏ qua lỗi rollback nếu connection đã đóng
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  pool,
  query,
  getClient,
  withTransaction,
  cleanupExpiredBookings,
};
