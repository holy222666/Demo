const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");

const MAX_CV_BYTES = 5 * 1024 * 1024; // 5MB
const PRIVATE_CV_DIR = path.resolve(__dirname, "..", "storage", "cv");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_CV_BYTES },
  fileFilter: (_req, file, cb) => {
    const isPdfExt = /\.pdf$/i.test(file.originalname || "");
    const isPdfMime = file.mimetype === "application/pdf";
    if (!isPdfExt || !isPdfMime) {
      const err = new Error("Chỉ chấp nhận tệp CV định dạng PDF.");
      err.code = "INVALID_FILE_TYPE";
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

/**
 * Kiểm tra magic bytes chuẩn PDF ('%PDF-') để ngăn giả mạo đuôi file.
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function hasPdfMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

/**
 * Lưu tệp CV PDF vào thư mục private ngoài public/ với tên UUID an toàn.
 * @param {Express.Multer.File} file
 * @returns {Promise<{ relativePath: string, originalName: string, sizeBytes: number }>}
 */
async function savePrivatePdf(file) {
  if (!file || !file.buffer) {
    const err = new Error("Vui lòng đính kèm tệp CV PDF.");
    err.code = "MISSING_CV";
    err.status = 400;
    throw err;
  }

  if (file.size > MAX_CV_BYTES) {
    const err = new Error("Dung lượng tệp CV vượt quá 5MB.");
    err.code = "FILE_TOO_LARGE";
    err.status = 400;
    throw err;
  }

  if (!hasPdfMagicBytes(file.buffer)) {
    const err = new Error("Nội dung tệp không đúng chuẩn PDF hợp lệ.");
    err.code = "INVALID_PDF_SIGNATURE";
    err.status = 400;
    throw err;
  }

  await fs.promises.mkdir(PRIVATE_CV_DIR, { recursive: true });
  const storedName = `${crypto.randomUUID()}.pdf`;
  const fullPath = path.join(PRIVATE_CV_DIR, storedName);
  await fs.promises.writeFile(fullPath, file.buffer);

  return {
    relativePath: `storage/cv/${storedName}`,
    originalName: String(file.originalname || "cv.pdf").slice(0, 255),
    sizeBytes: file.size,
  };
}

module.exports = {
  uploadCvMiddleware: upload.single("cv"),
  savePrivatePdf,
  MAX_CV_BYTES,
};
