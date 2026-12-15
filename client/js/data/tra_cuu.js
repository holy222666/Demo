/* =====================================================================
   FIABESCO PALACE — js/data/tra_cuu.js
   Dữ liệu + lớp gọi máy chủ (Backend API) cho TRA CỨU ĐẶT BÀN / ĐƠN GIAO.
   ===================================================================== */
window.FB_TRA_CUU = (function () {
  const API_ORIGIN =
    (window.FB && FB.api && typeof FB.api.origin === "string" && FB.api.origin) ||
    (location.protocol === "file:" ||
    ((location.hostname === "localhost" || location.hostname === "127.0.0.1") &&
      location.port &&
      location.port !== "8000")
      ? "http://localhost:8000"
      : "");

  const HOTLINE = "0123 456 789";
  const HOTLINE_TEL = "tel:0123456789";
  const OTP = {
    LEN: 6,
    RESEND_SEC: 60,
    TTL_MIN: 5,
    MAX_WRONG: 5,
    LOCK_MIN: 15,
    MAX_SEND_10MIN: 5,
  };
  const SESSION_MIN = 15; // xác minh 1 lần dùng cho cả phiên
  const CUTOFF_H = 24; // hủy / đổi lịch trực tuyến phải trước 24 giờ
  const MAX_RESCHEDULE = 1; // đổi lịch miễn phí 1 lần

  const B_STATUS = {
    pending: ["Chờ xác nhận cọc", "gold"],
    confirmed: ["Đã xác nhận", "green"],
    done: ["Đã dùng bữa", "navy"],
    cancelled: ["Đã hủy", "wine"],
    expired: ["Hết hạn giữ chỗ", "gray"],
  };
  const O_STATUS = {
    pending_payment: ["Chờ thanh toán", "gold"],
    awaiting_verification: ["Chờ xác nhận thanh toán", "navy"],
    placed: ["Đã xác nhận", "gold"],
    cooking: ["Bếp đang chuẩn bị", "gold"],
    shipping: ["Đang giao hàng", "wine"],
    delivered: ["Đã nhận món", "green"],
    cancelled: ["Đã hủy", "gray"],
    expired: ["Hết hạn thanh toán", "gray"],
  };
  const O_STEPS = [
    ["placed", "Đã xác nhận", "receipt"],
    ["cooking", "Bếp đang chuẩn bị", "chef-hat"],
    ["shipping", "Đang giao hàng", "delivery-truck"],
    ["delivered", "Đã nhận món", "home"],
  ];
  const PAY = {
    cod: "Tiền mặt khi nhận",
    momo: "Ví MoMo",
    zalopay: "Ví ZaloPay",
    vietqr: "Chuyển khoản VietQR",
    card: "Thẻ ngân hàng",
  };

  /* ================= QUY TẮC (FE dùng để ẩn/hiện nút) ================= */
  const hoursUntil = (b) => (new Date(b.at).getTime() - Date.now()) / 36e5;
  const rules = {
    hoursUntil,
    isUpcoming: (b) =>
      ["pending", "confirmed"].includes(b.status) && hoursUntil(b) > -1.5,
    canCancelBooking: (b) =>
      b.status === "confirmed" && hoursUntil(b) >= CUTOFF_H,
    canReschedule: (b) =>
      b.status === "confirmed" &&
      hoursUntil(b) >= CUTOFF_H &&
      (b.rescheduled || 0) < MAX_RESCHEDULE,
    isLocked: (b) => b.status === "confirmed" && hoursUntil(b) < CUTOFF_H,
    canCancelOrder: (o) =>
      [
        "pending_payment",
        "awaiting_verification",
        "placed",
        "cooking",
      ].includes(o.status),
    isActiveOrder: (o) =>
      ["pending_payment", "awaiting_verification", "placed", "cooking", "shipping"].includes(o.status),
  };

  /* ================= TIỆN ÍCH ================= */
  const normPhone = (p) =>
    String(p || "")
      .replace(/\D/g, "")
      .replace(/^84/, "0");
  const isPhone = (p) => /^0\d{9}$/.test(normPhone(p));
  const maskPhone = (p) => {
    const d = normPhone(p);
    return d.length === 10 ? `${d.slice(0, 4)} *** ${d.slice(-3)}` : p;
  };
  const ss = {
    get(k, d) {
      try {
        const v = JSON.parse(sessionStorage.getItem(k));
        return v == null ? d : v;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        sessionStorage.setItem(k, JSON.stringify(v));
      } catch (e) {}
    },
    del(k) {
      try {
        sessionStorage.removeItem(k);
      } catch (e) {}
    },
  };

  /* ================= PHIÊN TRA CỨU ================= */
  const SESSION_KEY = "fb_tra_cuu_phien";
  const session = {
    get() {
      const s = ss.get(SESSION_KEY, null);
      return s && s.exp > Date.now() ? s : null;
    },
    clear() {
      ss.del(SESSION_KEY);
    },
  };

  function authHeaders(ctx) {
    const headers = { "Content-Type": "application/json" };
    const token =
      (ctx && ctx.token) ||
      (window.FB && FB.api && typeof FB.api.getToken === "function"
        ? FB.api.getToken()
        : "");
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
      if (ctx && ctx.phone) headers["X-Lookup-Phone"] = normPhone(ctx.phone);
    }
    return headers;
  }

  /* ================= LỚP GỌI BACKEND THẬT ================= */
  function createApi() {
    return {
      async getHistory(ctx) {
        const res = await fetch(`${API_ORIGIN}/api/tra-cuu/lich-su`, {
          headers: authHeaders(ctx),
        });
        if (res.status === 401) {
          session.clear();
          throw new Error("Phiên xác minh đã hết hạn");
        }
        if (!res.ok) throw new Error("Không tải được lịch sử");
        return res.json();
      },

      async cancelBooking(ctx, code) {
        const res = await fetch(
          `${API_ORIGIN}/api/dat-ban/${encodeURIComponent(code)}/huy`,
          {
            method: "POST",
            headers: authHeaders(ctx),
          },
        );
        const data = await res.json().catch(() => ({ ok: false }));
        return { status: res.status, ...data };
      },

      async rescheduleBooking(ctx, code, next) {
        const res = await fetch(
          `${API_ORIGIN}/api/dat-ban/${encodeURIComponent(code)}/doi-lich`,
          {
            method: "POST",
            headers: authHeaders(ctx),
            body: JSON.stringify(next),
          },
        );
        const data = await res.json().catch(() => ({ ok: false }));
        return { status: res.status, ...data };
      },

      async cancelOrder(ctx, code) {
        const res = await fetch(
          `${API_ORIGIN}/api/don-hang/${encodeURIComponent(code)}/huy`,
          {
            method: "POST",
            headers: authHeaders(ctx),
          },
        );
        const data = await res.json().catch(() => ({ ok: false }));
        if (
          data.ok &&
          data.refund === undefined &&
          data.refundAmount !== undefined
        ) {
          data.refund = data.refundAmount;
        }
        return { status: res.status, ...data };
      },
    };
  }

  const guestApi = {
    ...createApi(),

    async sendOtp(phone) {
      const res = await fetch(`${API_ORIGIN}/api/tra-cuu/otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      });
      const data = await res.json().catch(() => ({ ok: false }));
      return { status: res.status, ...data };
    },

    async verifyOtp(phone, code) {
      const res = await fetch(`${API_ORIGIN}/api/tra-cuu/otp/xac-minh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, code }),
      });
      const data = await res.json().catch(() => ({ ok: false }));
      if (data.ok) {
        const p = normPhone(phone);
        ss.set(SESSION_KEY, {
          phone: p,
          token: data.token,
          exp: data.expiresAt,
        });
      }
      return { status: res.status, ...data };
    },

    trustPhone(phone) {
      const s = {
        phone: normPhone(phone),
        token: "member",
        exp: Date.now() + SESSION_MIN * 60e3,
      };
      ss.set(SESSION_KEY, s);
      return s;
    },
  };

  // Giữ hàm rỗng để tránh lỗi nếu trang Thành viên có gọi tới
  const sample = () => ({ name: "", bookings: [], orders: [] });

  return {
    HOTLINE,
    HOTLINE_TEL,
    OTP,
    SESSION_MIN,
    CUTOFF_H,
    MAX_RESCHEDULE,
    B_STATUS,
    O_STATUS,
    O_STEPS,
    PAY,
    rules,
    createApi,
    guestApi,
    session,
    sample,
    normPhone,
    isPhone,
    maskPhone,
  };
})();
