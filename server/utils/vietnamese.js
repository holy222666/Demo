/**
 * Loại bỏ dấu tiếng Việt để phục vụ tìm kiếm gần đúng không dấu.
 * @param {string} str
 * @returns {string}
 */
function stripAccents(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

/**
 * Chuẩn hóa chuỗi tìm kiếm: bỏ dấu, gộp khoảng trắng, lowercase.
 * @param {string} str
 * @returns {string}
 */
function normalizeSearch(str) {
  return stripAccents(str).toLowerCase().replace(/\s+/g, " ").trim();
}

module.exports = {
  stripAccents,
  normalizeSearch,
};
