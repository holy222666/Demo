/**
 * Chuẩn hóa số điện thoại Việt Nam (0xxxxxxxxx).
 * @param {string} phoneStr
 * @returns {string}
 */
function normalizePhone(phoneStr) {
  return String(phoneStr || "")
    .replace(/\D/g, "")
    .replace(/^84/, "0");
}

/**
 * Kiểm tra SĐT Việt Nam hợp lệ (10 chữ số, bắt đầu bằng 0).
 * @param {string} phoneStr
 * @returns {boolean}
 */
function isValidVNPhone(phoneStr) {
  return /^0\d{9}$/.test(normalizePhone(phoneStr));
}

/**
 * Ẩn giữa SĐT để hiển thị an toàn khi gửi OTP (vd: 0901 *** 678).
 * @param {string} phoneStr
 * @returns {string}
 */
function maskPhone(phoneStr) {
  const digits = normalizePhone(phoneStr);
  if (digits.length !== 10) return String(phoneStr || "");
  return `${digits.slice(0, 4)} *** ${digits.slice(-3)}`;
}

/**
 * Kiểm tra định dạng email cơ bản.
 * @param {string} emailStr
 * @returns {boolean}
 */
function isValidEmail(emailStr) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(emailStr || "").trim());
}

module.exports = {
  normalizePhone,
  isValidVNPhone,
  maskPhone,
  isValidEmail,
};
