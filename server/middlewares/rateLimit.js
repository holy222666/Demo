const rateLimit = require("express-rate-limit");

function createLimiter({ windowMs, max, code, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        ok: false,
        code,
        message,
      });
    },
  });
}

const loginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  code: "RATE_LIMITED",
  message: "Quá nhiều lần thử đăng nhập. Vui lòng thử lại sau 15 phút.",
});

const otpSendLimiter = createLimiter({
  windowMs: 10 * 60 * 1000,
  max: 8,
  code: "TOO_MANY",
  message: "Bạn đã yêu cầu gửi mã OTP quá nhiều lần. Vui lòng chờ ít phút.",
});

const otpVerifyLimiter = createLimiter({
  windowMs: 10 * 60 * 1000,
  max: 15,
  code: "RATE_LIMITED",
  message: "Quá nhiều lần xác minh OTP. Vui lòng thử lại sau.",
});

const cvUploadLimiter = createLimiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  code: "TOO_MANY_UPLOADS",
  message: "Bạn đã nộp hồ sơ quá nhiều lần. Vui lòng thử lại sau 1 giờ.",
});

module.exports = {
  loginLimiter,
  otpSendLimiter,
  otpVerifyLimiter,
  cvUploadLimiter,
};
