const multer = require("multer");

/**
 * Middleware xử lý lỗi tập trung cho Express.
 */
function errorHandler(err, _req, res, _next) {
  if (!err) return res.status(500).json({ ok: false, message: "Lỗi máy chủ." });

  if (err instanceof multer.MulterError) {
    const msg =
      err.code === "LIMIT_FILE_SIZE"
        ? "Tệp tải lên vượt quá giới hạn 5MB."
        : "Lỗi tải tệp lên máy chủ.";
    return res.status(400).json({ ok: false, code: err.code, message: msg });
  }

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      ok: false,
      code: "INVALID_JSON",
      message: "Dữ liệu JSON gửi lên không hợp lệ.",
    });
  }

  if (err.status && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({
      ok: false,
      code: err.code || "BAD_REQUEST",
      message: err.message,
    });
  }

  if (err.code === "23505") {
    return res.status(409).json({
      ok: false,
      code: "DUPLICATE_ENTRY",
      message: "Dữ liệu bị trùng lặp với bản ghi đã tồn tại.",
    });
  }

  if (err.code === "23503" || err.code === "22P02") {
    return res.status(400).json({
      ok: false,
      code: "INVALID_REFERENCE",
      message: "Tham số hoặc khóa tham chiếu không hợp lệ.",
    });
  }

  console.error("❌ [Unhandled Error]:", err.message);
  return res.status(500).json({
    ok: false,
    code: "INTERNAL_ERROR",
    message: "Có lỗi phía máy chủ. Vui lòng thử lại sau.",
  });
}

module.exports = {
  errorHandler,
};
