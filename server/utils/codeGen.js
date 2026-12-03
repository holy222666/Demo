const crypto = require("crypto");

function getVietnamDateParts() {
  const nowVN = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const yy = String(nowVN.getUTCFullYear()).slice(-2);
  const mm = String(nowVN.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(nowVN.getUTCDate()).padStart(2, "0");
  const hh = String(nowVN.getUTCHours()).padStart(2, "0");
  const min = String(nowVN.getUTCMinutes()).padStart(2, "0");
  const ss = String(nowVN.getUTCSeconds()).padStart(2, "0");
  return { yy, mm, dd, hh, min, ss };
}

function randomAlnum(len) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

/**
 * Sinh mã thành viên dạng FP-XXXXX.
 */
function generateMemberCode() {
  return `FP-${crypto.randomInt(10000, 100000)}`;
}

/**
 * Sinh số thẻ thành viên dạng "FP XXXX XXXX".
 */
function generateCardNumber() {
  const p1 = String(crypto.randomInt(1000, 10000));
  const p2 = String(crypto.randomInt(1000, 10000));
  return `FP ${p1} ${p2}`;
}

/**
 * Sinh mã đơn hàng giao/tự lấy dạng FBYYMM-XXXX.
 */
function generateOrderCode() {
  const { yy, mm } = getVietnamDateParts();
  return `FB${yy}${mm}-${String(crypto.randomInt(1000, 10000))}`;
}

/**
 * Sinh mã voucher cá nhân dạng FB-<PREFIX>-XXXX.
 * @param {string} prefix
 */
function generateVoucherCode(prefix = "GIFT") {
  const clean = String(prefix || "GIFT").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return `FB-${clean}-${randomAlnum(4)}`;
}

module.exports = {
  generateMemberCode,
  generateCardNumber,
  generateOrderCode,
  generateVoucherCode,
};
