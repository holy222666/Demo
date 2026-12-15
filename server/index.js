require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { pool } = require("./db");
const { errorHandler } = require("./middlewares/errorHandler");

const datBanRouter = require("./routes/datBan");
const { router: traCuuRouter } = require("./routes/traCuu");
const authRouter = require("./routes/auth");
const thanhVienRouter = require("./routes/thanhVien");
const datBanBoSungRouter = require("./routes/datBanBoSung");
const datCocRouter = require("./routes/datCoc");
const thucDonRouter = require("./routes/thucDon");
const gioHangRouter = require("./routes/gioHang");
const khuyenMaiRouter = require("./routes/khuyenMai");
const diaChiRouter = require("./routes/diaChi");
const donHangRouter = require("./routes/donHang");
const noiDungRouter = require("./routes/noiDung");

const app = express();

// Cấu hình trust proxy để rate limit lấy đúng IP khách hàng
app.set("trust proxy", 1);

// Middleware dùng chung
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      "default-src": ["'self'"],
      "script-src": ["'self'", "https://cdnjs.cloudflare.com", "https://unpkg.com"],
      "style-src": ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://unpkg.com", "https://fonts.googleapis.com"],
      "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
      "frame-src": ["'self'", "https://maps.google.com", "https://www.google.com"],
      "img-src": ["'self'", "data:", "blob:", "https://*.google.com", "https://*.googleapis.com", "https://*.gstatic.com", "https://*.tile.openstreetmap.org", "https://cdnjs.cloudflare.com", "https://unpkg.com"],
    },
  },
}));
app.use(cors()); // Cho phép Frontend (từ cổng Live Server / Netlify) gọi sang
app.use(express.json()); // Tự động đọc dữ liệu JSON từ req.body của các request POST/PATCH


const path = require('path');

const clientPath = path.join(__dirname, '..', 'client');

app.use(express.static(clientPath, { index: false }));

app.get('/api/health', (req, res) => {
  res.json({ status: "OK", message: "Backend Fiahesco Palace dang hoạt động!" });
});


app.get('/', (req, res) => res.redirect('/pages/trang_chu.html'));

// Gắn toàn bộ nhánh Đặt bàn vào tiền tố /api/dat-ban
// -> /bang-gia, /suat, /ban-trong, và POST / sẽ tự nối sau /api/dat-ban
app.use("/api/dat-ban", datBanRouter);
app.use("/api/tra-cuu", traCuuRouter);

// Nhánh Thành viên & Đặt bàn / Đặt cọc (BE-2)
app.use("/api/auth", authRouter);
app.use("/api/thanh-vien", thanhVienRouter);
app.use("/api/dat-ban", datBanBoSungRouter);
app.use("/api/dat-coc", datCocRouter);

// Nhánh Thực đơn, Giỏ hàng, Đơn hàng & Nội dung (BE-1)
app.use("/api/thuc-don", thucDonRouter);
app.use("/api/gio-hang", gioHangRouter);
app.use("/api/khuyen-mai", khuyenMaiRouter);
app.use("/api/dia-chi", diaChiRouter);
app.use("/api/don-hang", donHangRouter);
app.use("/api", noiDungRouter);

// Middleware xử lý lỗi tập trung (luôn đặt cuối cùng)
app.use(errorHandler);


const PORT = process.env.PORT || 8000;

app.listen(PORT, async () => {
  console.log(`🚀 Server đang chạy tại http://localhost:${PORT}`);
  try {
    await pool.query("SELECT 1");
    console.log("✅ Kết nối Supabase PostgreSQL thành công!");
  } catch (err) {
    console.error("❌ Kết nối Supabase THẤT BẠI:", err.message);
  }
});
