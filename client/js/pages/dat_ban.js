/* =====================================================================
   FIABESCO PALACE — js/pages/dat_ban.js
   Trang Đặt bàn (Figma › Page PC › "PC – 07 Đặt bàn").
   - Chọn ngày (lịch), suất 90 phút (popup), số khách (1–15, >15 → popup hotline)
   - Sơ đồ 2D 2 tầng + danh sách "chọn nhanh" dọc bên phải
   - Gói trang trí (popup chi tiết), thông tin người đặt, tạm tính 50% cọc
   - Hướng dẫn: popup chào mừng (thu nhỏ thành nút "?") + 6 bước mũi tên
   Dữ liệu & máy chủ: js/data/dat_ban.js (window.FB_DAT_BAN.BookingAPI).
   ⚠ Chỗ cần backend có ghi "TODO(BE)". FE hiện đang giả lập.
   ===================================================================== */

document.addEventListener("fb:ready", () => {
  const { $, $$, icon, money } = FB;
  const BookingData = window.FB_DAT_BAN;

  if (!BookingData) {
    console.error("Thiếu file dữ liệu js/data/dat_ban.js");
    return;
  }

  const API = BookingData.BookingAPI;

  // Trang tiếp theo sau khi giữ bàn thành công
  const NEXT_PAGE = "thanh_toan_dat_coc.html";
  const DRAFT_KEY = "fb_dat_ban_draft_v1";
  const GUIDE_KEY = "fb_dat_ban_guide_seen_v1";

  const WEEKDAYS = [
    "Chủ nhật",
    "Thứ Hai",
    "Thứ Ba",
    "Thứ Tư",
    "Thứ Năm",
    "Thứ Sáu",
    "Thứ Bảy",
  ];

  /* =====================================================================
     CÁC HÀM TIỆN ÍCH (FORMAT NGÀY, GIỜ, CHUỖI)
     ===================================================================== */

  // Mã hóa ký tự đặc biệt để tránh lỗi XSS khi chèn chuỗi vào HTML
  function escapeHtml(str) {
    const htmlMap = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return String(str == null ? "" : str).replace(
      /[&<>"']/g,
      (char) => htmlMap[char],
    );
  }

  // Thêm số 0 phía trước các số nhỏ hơn 10 (VD: 5 -> '05')
  function padZero(num) {
    return String(num).padStart(2, "0");
  }

  // Chuyển chuỗi 'YYYY-MM-DD' thành đối tượng Date (giờ địa phương)
  function parseISODate(isoStr) {
    const [year, month, day] = isoStr.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  // Định dạng ngày hiển thị: "Thứ Hai, 30/11/2026"
  function formatDateVN(isoStr) {
    const date = parseISODate(isoStr);
    const weekdayName = WEEKDAYS[date.getDay()];
    return `${weekdayName}, ${padZero(date.getDate())}/${padZero(date.getMonth() + 1)}/${date.getFullYear()}`;
  }

  function getSlotById(slotId) {
    return BookingData.SLOTS.find((slot) => slot.id === slotId);
  }

  function formatSlotLabel(slot) {
    return `${slot.start} – ${slot.end}`;
  }

  function getTodayStart() {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    return now;
  }

  function getMaxBookingDate() {
    const maxDate = getTodayStart();
    maxDate.setDate(maxDate.getDate() + BookingData.BOOK_AHEAD_DAYS);
    return maxDate;
  }

  // Kiểm tra suất giờ đã trôi qua chưa (nếu khách chọn ngày hôm nay)
  function isSlotPassed(isoDateStr, slot) {
    if (isoDateStr !== BookingData.isoDate(new Date())) {
      return false;
    }
    const [startHour, startMinute] = slot.start.split(":").map(Number);
    const now = new Date();
    const currentTotalMinutes = now.getHours() * 60 + now.getMinutes();
    const slotStartTotalMinutes = startHour * 60 + startMinute;
    return currentTotalMinutes >= slotStartTotalMinutes;
  }

  /* =====================================================================
     TRẠNG THÁI TRANG (STATE) & THAM CHIẾU FORM
     ===================================================================== */

  const state = {
    date: null, // Ngày đặt ('YYYY-MM-DD')
    slot: null, // Mã suất giờ ('1100', '1830'...)
    guests: 2, // Số lượng khách (1 - 15)
    floor: 1, // Tầng đang xem trên sơ đồ (1 hoặc 2)
    table: null, // Mã bàn đang chọn ('T-12', 'VIP-01'...)
    pkg: "mac_dinh", // Mã gói trang trí
    status: null, // Bản đồ trạng thái bàn: { 'T-12': 'available' | 'booked' }
    prices: BookingData.PRICES, // Bảng giá phí bàn và gói trang trí
    slots: [], // Trạng thái 6 suất giờ của ngày đang chọn
    reqId: 0, // Bộ đếm chống ghi đè dữ liệu khi gọi API liên tục
  };

  const bookingForm = $("#db-form");
  const getFormField = (fieldName) => bookingForm.elements.namedItem(fieldName);

  /* =====================================================================
     NỘI DUNG HƯỚNG DẪN 6 BƯỚC
     ===================================================================== */

  const GUIDE_STEPS = [
    {
      title: "Chọn ngày, giờ & số khách",
      short:
        "Mở lịch, chọn 1 trong 6 suất 90 phút và số người lớn (tối đa 15).",
      text: "Nhấn vào “Ngày đặt bàn” và “Thời gian” để mở lịch và danh sách 6 suất 90 phút. Dùng nút − / + hoặc gõ trực tiếp số người lớn (tối đa 15).",
      target: "#db-quick",
      side: "below",
    },
    {
      title: "Chọn tầng & bàn trên sơ đồ",
      short: "Chuyển Tầng 1 / Tầng 2 và chạm vào bàn màu trắng.",
      text: "Chuyển TẦNG 1 / TẦNG 2, rồi chạm vào bàn màu trắng (còn trống). Bàn đang chọn chuyển đỏ Burgundy; bàn xám nâu đã có khách đặt.",
      target: "#db-tabs",
      side: "below",
    },
    {
      title: "Hoặc chọn nhanh",
      short: "Cuộn danh sách bàn trống bên phải sơ đồ.",
      text: "Cuộn danh sách bàn còn trống của tầng đang xem và nhấn “Chọn bàn”. Khi chạm bàn trên sơ đồ, danh sách sẽ tự cuộn tới thẻ tương ứng.",
      target: "#db-qlist",
      side: "left",
    },
    {
      title: "Chọn gói trang trí",
      short: "Mặc định, Sinh nhật, Cầu hôn hoặc Gia đình.",
      text: "Giữ gói Mặc định hoặc chọn Sinh nhật, Cầu hôn, Gia đình. Nhấn “chi tiết ›” để xem nội dung từng gói.",
      target: "#db-decor",
      side: "above",
    },
    {
      title: "Điền thông tin & ghi chú",
      short: "Họ tên, số điện thoại và yêu cầu riêng.",
      text: "Nhập họ tên, số điện thoại và ghi chú cho Quản lý bàn — ví dụ bánh, hoa hay vị trí ngồi mong muốn.",
      target: "#db-form",
      side: "above",
    },
    {
      title: "Thanh toán cọc 50%",
      short: "Kiểm tra tạm tính và giữ bàn.",
      text: "Kiểm tra lại bàn, ngày giờ, phí giữ bàn và gói trang trí. Đặt cọc 50% để giữ bàn; phần còn lại thanh toán tại nhà hàng.",
      target: "#db-pay",
      side: "above",
    },
  ];

  // Vẽ khối tóm tắt 6 bước hướng dẫn ở đầu trang
  $("#db-guide-steps").innerHTML = GUIDE_STEPS.map(
    (stepItem, index) => `
    <li>
      <span class="db-guide__num"><b>${index + 1}</b><i></i></span>
      <strong>${stepItem.title}</strong>
      <p>${stepItem.short}</p>
    </li>
  `,
  ).join("");

  /* =====================================================================
     MỤC 01 · CHỌN NGÀY (LỊCH THÁNG)
     ===================================================================== */

  const dateBtn = $("#db-date-btn");
  const calendarEl = $("#db-cal");
  let currentCalMonth = getTodayStart();

  function renderCalendar() {
    const year = currentCalMonth.getFullYear();
    const month = currentCalMonth.getMonth();

    const firstDayOfMonth = new Date(year, month, 1);
    const startWeekdayOffset = (firstDayOfMonth.getDay() + 6) % 7; // Quy đổi tuần bắt đầu từ Thứ Hai
    const totalDaysInMonth = new Date(year, month + 1, 0).getDate();

    const minDate = getTodayStart();
    const maxDate = getMaxBookingDate();
    const todayISO = BookingData.isoDate(minDate);

    const canGoPrev =
      new Date(year, month, 1) >
      new Date(minDate.getFullYear(), minDate.getMonth(), 1);
    const canGoNext = new Date(year, month + 1, 1) <= maxDate;

    // Tạo các ô trống đầu tháng
    let dayCellsHtml = "";
    for (let i = 0; i < startWeekdayOffset; i++) {
      dayCellsHtml += "<span></span>";
    }

    // Tạo các nút ngày trong tháng
    for (let day = 1; day <= totalDaysInMonth; day++) {
      const cellDate = new Date(year, month, day);
      const cellISO = BookingData.isoDate(cellDate);
      const isDisabled = cellDate < minDate || cellDate > maxDate;
      const isToday = cellISO === todayISO;
      const isSelected = cellISO === state.date;

      const classes = [
        "db-cal__day",
        isToday ? "is-today" : "",
        isSelected ? "is-active" : "",
      ]
        .filter(Boolean)
        .join(" ");

      dayCellsHtml += `
        <button type="button"
                class="${classes}"
                data-date="${cellISO}"
                ${isDisabled ? "disabled" : ""}
                aria-label="${formatDateVN(cellISO)}"
                ${isSelected ? 'aria-pressed="true"' : ""}>
          ${day}
        </button>
      `;
    }

    const weekdayHeaders = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"]
      .map((wd) => `<span class="db-cal__wd">${wd}</span>`)
      .join("");

    calendarEl.innerHTML = `
      <div class="db-cal__head">
        <button type="button" class="db-cal__nav" data-nav="-1" aria-label="Tháng trước" ${canGoPrev ? "" : "disabled"}>
          ${icon("chevron-left")}
        </button>
        <strong>Tháng ${month + 1}, ${year}</strong>
        <button type="button" class="db-cal__nav" data-nav="1" aria-label="Tháng sau" ${canGoNext ? "" : "disabled"}>
          ${icon("chevron-right")}
        </button>
      </div>
      <div class="db-cal__grid">
        ${weekdayHeaders}
        ${dayCellsHtml}
      </div>
    `;
  }

  function openCalendar() {
    currentCalMonth = state.date ? parseISODate(state.date) : getTodayStart();
    renderCalendar();
    calendarEl.hidden = false;
    dateBtn.setAttribute("aria-expanded", "true");

    const focusTarget =
      calendarEl.querySelector(".is-active") ||
      calendarEl.querySelector(".db-cal__day:not(:disabled)");
    if (focusTarget) {
      focusTarget.focus();
    }
  }

  function closeCalendar(shouldFocusBtn = false) {
    if (calendarEl.hidden) return;
    calendarEl.hidden = true;
    dateBtn.setAttribute("aria-expanded", "false");
    if (shouldFocusBtn) {
      dateBtn.focus();
    }
  }

  dateBtn.addEventListener("click", () => {
    if (calendarEl.hidden) {
      openCalendar();
    } else {
      closeCalendar();
    }
  });

  calendarEl.addEventListener("click", (event) => {
    const navBtn = event.target.closest("[data-nav]");
    if (navBtn) {
      event.stopPropagation();
      const monthDelta = Number(navBtn.dataset.nav);
      currentCalMonth = new Date(
        currentCalMonth.getFullYear(),
        currentCalMonth.getMonth() + monthDelta,
        1,
      );
      renderCalendar();
      return;
    }

    const dayBtn = event.target.closest("[data-date]");
    if (dayBtn && !dayBtn.disabled) {
      setDate(dayBtn.dataset.date);
      closeCalendar(true);
      if (!state.slot) {
        openSlotPopup();
      }
    }
  });

  document.addEventListener("click", (event) => {
    if (!calendarEl.hidden && !event.target.closest("#db-cal, #db-date-btn")) {
      closeCalendar();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeCalendar(true);
    }
  });

  function setDate(isoDateStr) {
    state.date = isoDateStr;

    const dateValueEl = $("#db-date-value");
    dateValueEl.textContent = formatDateVN(isoDateStr);
    dateValueEl.classList.remove("is-empty");
    dateBtn.closest(".db-quick__cell").classList.remove("is-error");

    // Nếu đổi ngày sang hôm nay mà suất đã chọn trước đó đã qua giờ thì tự bỏ chọn
    if (state.slot && isSlotPassed(isoDateStr, getSlotById(state.slot))) {
      setSlot(null);
    }

    refreshTableStatus();
    saveDraft();
  }

  /* =====================================================================
     MỤC 01 · CHỌN SUẤT GIỜ (POPUP)
     ===================================================================== */

  function setSlot(slotId) {
    state.slot = slotId;

    const slotValueEl = $("#db-slot-value");
    slotValueEl.textContent = slotId
      ? formatSlotLabel(getSlotById(slotId))
      : "Chọn suất";
    slotValueEl.classList.toggle("is-empty", !slotId);

    if (slotId) {
      $("#db-slot-btn").closest(".db-quick__cell").classList.remove("is-error");
    }

    refreshTableStatus();
    saveDraft();
  }

  async function openSlotPopup() {
    if (!state.date) {
      openCalendar();
      return;
    }

    let selectedTempSlot = state.slot;
    const popupHtml = `
      <div class="pp-pad">
        ${renderCloseButton()}
        <div class="stack" style="gap:4px">
          <h3 class="t-h3">Chọn giờ đặt bàn</h3>
          <p class="t-body-s c-gray">${formatDateVN(state.date)} · 6 suất • Mỗi suất 1 giờ 30 phút</p>
        </div>
        <div class="db-slots" id="db-slots">
          <p class="t-body-s c-gray">Đang kiểm tra suất còn bàn…</p>
        </div>
        <div class="db-pp-picked">
          <small>Suất đã chọn</small>
          <strong id="db-slot-picked">${selectedTempSlot ? formatSlotLabel(getSlotById(selectedTempSlot)) : "Chưa chọn suất"}</strong>
        </div>
        <button type="button" class="btn btn--navy btn--block" id="db-slot-ok" ${selectedTempSlot ? "" : "disabled"}>
          Xác nhận giờ đặt bàn
        </button>
      </div>
    `;

    const popupEl = openCustomPopup("db-pp-slot", popupHtml, "pp-box--480");

    try {
      state.slots = await API.getSlots(state.date, state.guests);
    } catch (err) {
      console.error("[dat_ban] Không tải được danh sách suất:", err);
      state.slots = BookingData.SLOTS.map((s) => ({ id: s.id, status: "available" }));
    }

    const slotsContainer = $("#db-slots", popupEl);
    if (!slotsContainer) return;

    slotsContainer.innerHTML = BookingData.SLOTS.map((slot) => {
      const slotInfo = state.slots.find((item) => item.id === slot.id) || {};
      const passed = isSlotPassed(state.date, slot);
      const isFull = slotInfo.status === "full";
      const isActive = slot.id === selectedTempSlot;

      let statusNote = "Còn bàn";
      if (passed) {
        statusNote = "Đã qua giờ";
      } else if (isFull) {
        statusNote = "Đã hết bàn";
      } else if (isActive) {
        statusNote = "●  Đang chọn";
      }

      return `
        <button type="button"
                class="db-slot${isActive ? " is-active" : ""}"
                data-slot="${slot.id}"
                ${passed || isFull ? "disabled" : ""}
                aria-pressed="${isActive}">
          <strong>${formatSlotLabel(slot)}</strong>
          <small>${statusNote}</small>
        </button>
      `;
    }).join("");

    slotsContainer.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-slot]");
      if (!btn || btn.disabled) return;

      selectedTempSlot = btn.dataset.slot;

      $$(".db-slot", slotsContainer).forEach((otherBtn) => {
        const isCurrent = otherBtn === btn;
        otherBtn.classList.toggle("is-active", isCurrent);
        otherBtn.setAttribute("aria-pressed", isCurrent);
        if (!otherBtn.disabled) {
          otherBtn.querySelector("small").textContent = isCurrent
            ? "●  Đang chọn"
            : "Còn bàn";
        }
      });

      $("#db-slot-picked", popupEl).textContent = formatSlotLabel(
        getSlotById(selectedTempSlot),
      );
      $("#db-slot-ok", popupEl).disabled = false;
    });

    $("#db-slot-ok", popupEl).addEventListener("click", () => {
      setSlot(selectedTempSlot);
      FB.closeModal(popupEl);
      $("#db-slot-btn").focus();
    });
  }

  $("#db-slot-btn").addEventListener("click", openSlotPopup);

  /* =====================================================================
     MỤC 01 · SỐ LƯỢNG KHÁCH (NÚT +/− VÀ NHẬP TRỰC TIẾP)
     ===================================================================== */

  function setGuests(count) {
    state.guests = Math.max(1, Math.min(BookingData.MAX_GUESTS, count));
    $("#db-guests").value = state.guests;

    // Nếu bàn đang chọn không đủ chỗ cho số khách mới -> tự động bỏ chọn và báo toast
    const currentTable = state.table && BookingData.byId(state.table);
    if (currentTable && currentTable.seats < state.guests) {
      selectTable(null);
      showToast(
        "Bàn đã bỏ chọn",
        `Bàn ${currentTable.id} chỉ có ${currentTable.seats} chỗ — vui lòng chọn bàn khác cho ${state.guests} khách.`,
      );
    }

    renderMap();
    renderQuickList();
    updateSummary();
    saveDraft();
  }

  $("#db-guests-minus").addEventListener("click", () => {
    setGuests(state.guests - 1);
  });

  $("#db-guests-plus").addEventListener("click", () => {
    if (state.guests >= BookingData.MAX_GUESTS) {
      openOverGuestsPopup();
    } else {
      setGuests(state.guests + 1);
    }
  });

  const guestsInput = $("#db-guests");

  guestsInput.addEventListener("input", () => {
    // Chỉ cho phép nhập chữ số, tối đa 3 ký tự
    guestsInput.value = guestsInput.value.replace(/\D/g, "").slice(0, 3);
    const parsed = parseInt(guestsInput.value, 10);

    // Người dùng đang xóa trống để gõ số mới -> tạm thời chưa cập nhật
    if (!parsed) return;

    if (parsed > BookingData.MAX_GUESTS) {
      setGuests(BookingData.MAX_GUESTS);
      openOverGuestsPopup();
      return;
    }

    if (parsed !== state.guests) {
      setGuests(parsed);
    }
  });

  guestsInput.addEventListener("blur", () => {
    if (!parseInt(guestsInput.value, 10)) {
      setGuests(1);
    } else {
      guestsInput.value = state.guests;
    }
  });

  guestsInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      guestsInput.blur();
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (state.guests >= BookingData.MAX_GUESTS) {
        openOverGuestsPopup();
      } else {
        setGuests(state.guests + 1);
      }
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setGuests(state.guests - 1);
    }
  });

  guestsInput.addEventListener("focus", () => guestsInput.select());

  function openOverGuestsPopup() {
    const popupHtml = `
      <div class="pp-pad pp-center">
        ${renderCloseButton()}
        <span class="pp-badge pp-badge--wine">15+</span>
        <span class="pp-eyebrow">Số lượng khách</span>
        <h3 class="t-h3">Đoàn trên 15 khách?</h3>
        <p class="t-title c-wine">Hãy để chúng tôi chuẩn bị riêng cho bạn</p>
        <p class="t-body c-gray">
          Đặt bàn trực tuyến hiện hỗ trợ tối đa 15 khách. Với đoàn đông hơn, vui lòng liên hệ trực tiếp qua hotline để Fiabesco sắp xếp không gian, thực đơn và nhân viên phục vụ riêng cho buổi tiệc của bạn.
        </p>
        <div class="db-hotline">
          <span class="pp-eyebrow pp-eyebrow--gray">Hotline</span>
          <strong>${BookingData.HOTLINE}</strong>
          <small class="t-caption c-gray">Phục vụ 9:00 – 22:00 mỗi ngày</small>
        </div>
        <p class="pp-note">
          Số lượng khách đã được giữ ở mức 15. Bạn vẫn có thể tiếp tục đặt bàn trực tuyến cho tối đa 15 khách.
        </p>
        <div class="pp-actions">
          <button type="button" class="btn btn--outline" data-close>Để sau</button>
          <a class="btn btn--wine" href="tel:${BookingData.HOTLINE.replace(/\s/g, "")}">Gọi hotline</a>
        </div>
      </div>
    `;
    openCustomPopup("db-pp-over", popupHtml, "pp-box--480");
  }

  /* =====================================================================
     MỤC 02 · SƠ ĐỒ BÀN 2D (SVG & ĐỒNG BỘ TRẠNG THÁI)
     ===================================================================== */

  const mapContainer = $("#db-map");
  const mapTablesLayer = $("#db-map-tables");

  const isDateAndSlotReady = () => Boolean(state.date && state.slot);
  const getTableStatus = (table) =>
    (state.status && state.status[table.id]) || "available";
  const getTableFee = (table) => state.prices.table[table.feeType] || 0;

  // Vẽ hình bàn và ghế bằng SVG dựa theo hình dạng (shape) và tỷ lệ từng tầng
  function renderSeatSVG(table) {
    const floorInfo = BookingData.FLOORS.find((f) => f.id === table.floor);
    const width = table.w * 8.8;
    const height = (table.h * 8.8 * floorInfo.h) / floorInfo.w;
    const centerX = width / 2;
    const centerY = height / 2;
    const minSide = Math.min(width, height);

    const strokeAttr = 'stroke="var(--t-stroke)" stroke-width="1"';
    const drawRectTable = (x, y, w, h, rx = 2) =>
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="var(--t-fill)" ${strokeAttr}/>`;
    const drawRectChair = (x, y, w, h) =>
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(w, h) / 2}" fill="var(--t-chair)" ${strokeAttr}/>`;

    // Vẽ bàn tròn với số ghế chia đều xung quanh bằng lượng giác
    const drawRoundTable = (
      chairCount,
      orbitRadius,
      tableRadius,
      chairRadius,
    ) => {
      let chairsHtml = "";
      for (let i = 0; i < chairCount; i++) {
        const angle = (i / chairCount) * Math.PI * 2 - Math.PI / 2;
        const cx = centerX + Math.cos(angle) * orbitRadius;
        const cy = centerY + Math.sin(angle) * orbitRadius;
        chairsHtml += `<circle cx="${cx}" cy="${cy}" r="${chairRadius}" fill="var(--t-chair)" ${strokeAttr}/>`;
      }
      return (
        chairsHtml +
        `<circle cx="${centerX}" cy="${centerY}" r="${tableRadius}" fill="var(--t-fill)" ${strokeAttr}/>`
      );
    };

    let svgShapes = "";
    switch (table.shape) {
      case "r4":
        svgShapes = drawRoundTable(
          4,
          minSide * 0.4,
          minSide * 0.3,
          minSide * 0.1,
        );
        break;
      case "r8":
        svgShapes = drawRoundTable(
          8,
          minSide * 0.4,
          minSide * 0.3,
          minSide * 0.085,
        );
        break;
      case "vip": {
        const vipChairs = table.seats >= 12 ? 12 : 10;
        svgShapes = drawRoundTable(
          vipChairs,
          minSide * 0.42,
          minSide * 0.32,
          minSide * 0.065,
        );
        break;
      }
      case "q4": {
        const cw = width * 0.12;
        const ch = height * 0.24;
        svgShapes =
          drawRectChair(0, height * 0.18, cw, ch) +
          drawRectChair(0, height * 0.58, cw, ch) +
          drawRectChair(width - cw, height * 0.18, cw, ch) +
          drawRectChair(width - cw, height * 0.58, cw, ch) +
          drawRectTable(
            width * 0.16,
            height * 0.06,
            width * 0.68,
            height * 0.88,
          );
        break;
      }
      case "h4": {
        const cw = width * 0.26;
        const ch = height * 0.18;
        svgShapes =
          drawRectChair(width * 0.14, 0, cw, ch) +
          drawRectChair(width * 0.6, 0, cw, ch) +
          drawRectChair(width * 0.14, height - ch, cw, ch) +
          drawRectChair(width * 0.6, height - ch, cw, ch) +
          drawRectTable(
            width * 0.06,
            height * 0.22,
            width * 0.88,
            height * 0.56,
          );
        break;
      }
      case "v6": {
        const cw = width * 0.2;
        const ch = height * 0.2;
        const chairs = [0.1, 0.4, 0.7]
          .map(
            (pos) =>
              drawRectChair(0, height * pos, cw, ch) +
              drawRectChair(width - cw, height * pos, cw, ch),
          )
          .join("");
        svgShapes =
          chairs +
          drawRectTable(
            width * 0.22,
            height * 0.04,
            width * 0.56,
            height * 0.92,
          );
        break;
      }
      case "h6": {
        const cw = width * 0.2;
        const ch = height * 0.2;
        const chairs = [0.1, 0.4, 0.7]
          .map(
            (pos) =>
              drawRectChair(width * pos, 0, cw, ch) +
              drawRectChair(width * pos, height - ch, cw, ch),
          )
          .join("");
        svgShapes =
          chairs +
          drawRectTable(
            width * 0.04,
            height * 0.22,
            width * 0.92,
            height * 0.56,
          );
        break;
      }
      case "b2": {
        const cw = width * 0.7;
        const ch = height * 0.14;
        svgShapes =
          drawRectChair(width * 0.15, 0, cw, ch) +
          drawRectChair(width * 0.15, height - ch, cw, ch) +
          drawRectTable(
            width * 0.05,
            height * 0.16,
            width * 0.9,
            height * 0.68,
          );
        break;
      }
      default:
        svgShapes = drawRectTable(0, 0, width, height);
    }

    return `<svg viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}" aria-hidden="true">${svgShapes}</svg>`;
  }

  // Co cỡ chữ mã bàn theo đường kính đối với bàn tròn để không tràn ra ngoài
  function getRoundTableLabelStyle(table) {
    if (!["r4", "r8", "vip"].includes(table.shape)) {
      return "";
    }
    const floorInfo = BookingData.FLOORS.find((f) => f.id === table.floor);
    const diameterPercent =
      Math.min(table.w, (table.h * floorInfo.h) / floorInfo.w) * 0.6;
    const maxFontCqw = table.shape === "r4" ? 0.9 : 1.3;
    const computedFontCqw = Math.min(maxFontCqw, diameterPercent / 2.6).toFixed(
      2,
    );
    return ` style="font-size:${computedFontCqw}cqw"`;
  }

  function renderMap() {
    const floorInfo = BookingData.FLOORS.find((f) => f.id === state.floor);
    mapContainer.setAttribute("aria-label", "Sơ đồ " + floorInfo.name);
    $("#db-map-empty").hidden = isDateAndSlotReady();

    const floorTables = BookingData.tables.filter(
      (t) => t.floor === state.floor,
    );

    mapTablesLayer.innerHTML = floorTables
      .map((table) => {
        const status = getTableStatus(table);
        const isTooSmall = table.seats < state.guests;
        const isSelected = state.table === table.id;
        const isBooked = isDateAndSlotReady() && status === "booked";
        const isDisabled = isBooked || isTooSmall || !isDateAndSlotReady();

        let stateDescription = "còn trống";
        if (isBooked) {
          stateDescription = "đã được đặt";
        } else if (isTooSmall) {
          stateDescription = `không đủ chỗ cho ${state.guests} khách`;
        } else if (isSelected) {
          stateDescription = "đang chọn";
        }

        const ariaLabel = `Bàn ${table.id}, ${table.seats} chỗ, ${table.zone}, ${stateDescription}`;
        const classes = [
          "db-seat",
          "db-seat--" + table.shape,
          isSelected ? "is-selected" : "",
          isBooked ? "is-booked" : "",
          !isBooked && isTooSmall ? "is-small" : "",
        ]
          .filter(Boolean)
          .join(" ");

        return `
        <button type="button"
                class="${classes}"
                data-id="${table.id}"
                style="left:${table.x}%;top:${table.y}%;width:${table.w}%;height:${table.h}%"
                aria-label="${ariaLabel}"
                title="${ariaLabel}"
                aria-pressed="${isSelected}"
                ${isDisabled ? "disabled" : ""}>
          ${renderSeatSVG(table)}
          <span class="db-seat__id"${getRoundTableLabelStyle(table)}>${table.id}</span>
        </button>
      `;
      })
      .join("");
  }

  mapTablesLayer.addEventListener("click", (event) => {
    const seatBtn = event.target.closest(".db-seat");
    if (seatBtn && !seatBtn.disabled) {
      selectTable(seatBtn.dataset.id, "map");
    }
  });

  $$("#db-tabs .db-tab").forEach((tab) => {
    tab.addEventListener("click", () => setFloor(Number(tab.dataset.floor)));
  });

  $("#db-tabs").addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const nextFloor = state.floor === 1 ? 2 : 1;
      setFloor(nextFloor);
      $(`#db-tabs [data-floor="${nextFloor}"]`).focus();
    }
  });

  function setFloor(floorNumber) {
    state.floor = floorNumber;

    $$("#db-tabs .db-tab").forEach((tab) => {
      const isActive = Number(tab.dataset.floor) === floorNumber;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", isActive);
      tab.tabIndex = isActive ? 0 : -1;
    });

    const floorInfo = BookingData.FLOORS.find((f) => f.id === floorNumber);
    $("#db-map-bg").src = floorInfo.img;
    mapContainer.style.aspectRatio = `${floorInfo.w} / ${floorInfo.h}`;

    renderMap();
    renderQuickList();
    saveDraft();
  }

  // Lấy trạng thái bàn trống/bận từ server mỗi khi đổi ngày hoặc suất giờ
  async function refreshTableStatus() {
    if (!isDateAndSlotReady()) {
      state.status = null;
      renderMap();
      renderQuickList();
      updateSummary();
      return;
    }

    const currentReqId = ++state.reqId;
    $("#db-map-loading").hidden = false;

    try {
      // TODO(BE): Gọi API GET /api/dat-ban/ban-trong
      const statusMap = await API.getTableStatus(
        state.date,
        state.slot,
        state.guests,
      );

      // Bỏ qua kết quả nếu người dùng đã kịp chọn ngày/suất mới
      if (currentReqId !== state.reqId) return;

      state.status = statusMap;

      if (state.table && statusMap[state.table] === "booked") {
        const previousTableId = state.table;
        selectTable(null);
        showToast(
          "Bàn không còn trống",
          `Bàn ${previousTableId} đã có khách vào suất này — vui lòng chọn bàn khác.`,
        );
      }
    } catch (err) {
      console.error(err);
      showToast(
        "Không tải được sơ đồ",
        "Vui lòng kiểm tra kết nối và thử lại.",
      );
    } finally {
      if (currentReqId === state.reqId) {
        $("#db-map-loading").hidden = true;
      }
    }

    renderMap();
    renderQuickList();
    updateSummary();
  }

  /* =====================================================================
     MỤC 02 · CỘT CHỌN NHANH BÀN TRỐNG (ĐỒNG BỘ 2 CHIỀU VỚI SƠ ĐỒ)
     ===================================================================== */

  function renderQuickList() {
    const listContainer = $("#db-qlist-items");
    const floorName = BookingData.FLOORS.find((f) => f.id === state.floor).name;

    if (!isDateAndSlotReady()) {
      $("#db-qlist-sub").textContent = "Danh sách theo tầng đang xem";
      listContainer.innerHTML = `<p class="db-qlist__empty">Chọn ngày và suất giờ để xem bàn còn trống ở ${floorName}.</p>`;
      return;
    }

    const availableTables = BookingData.tables.filter(
      (t) =>
        t.floor === state.floor &&
        getTableStatus(t) === "available" &&
        t.seats >= state.guests,
    );

    $("#db-qlist-sub").textContent =
      `${availableTables.length} bàn trống ở ${floorName} cho ${state.guests} khách`;

    if (availableTables.length === 0) {
      listContainer.innerHTML = `
        <p class="db-qlist__empty">
          ${floorName} không còn bàn phù hợp ${state.guests} khách ở suất này. Hãy thử tầng còn lại hoặc suất giờ khác.
        </p>
      `;
      return;
    }

    listContainer.innerHTML = availableTables
      .map((table) => {
        const isSelected = state.table === table.id;
        return `
        <article class="db-qcard${isSelected ? " is-selected" : ""}" data-id="${table.id}">
          <div class="db-qcard__top">
            <span class="db-qcard__id">${table.id}</span>
            <span class="db-qcard__fee">${money(getTableFee(table))}</span>
          </div>
          <span class="db-qcard__meta">${table.seats} khách</span>
          <span class="db-qcard__zone">${table.zone}</span>
          <button type="button"
                  class="btn ${isSelected ? "btn--wine" : "btn--navy"}"
                  data-pick="${table.id}"
                  aria-pressed="${isSelected}">
            ${isSelected ? "Đang chọn" : "Chọn bàn"}
          </button>
        </article>
      `;
      })
      .join("");
  }

  $("#db-qlist-items").addEventListener("click", (event) => {
    const pickBtn = event.target.closest("[data-pick]");
    if (pickBtn) {
      selectTable(pickBtn.dataset.pick, "list");
    }
  });

  function selectTable(tableId, source) {
    state.table = tableId;
    renderMap();
    renderQuickList();
    updateSummary();
    saveDraft();

    if (!tableId) return;

    const mapSection = $("#db-map-tables").closest(".db-sec");
    if (mapSection) {
      mapSection.classList.remove("is-error");
    }

    // Chạm bàn trên sơ đồ -> tự cuộn danh sách bên phải tới thẻ tương ứng và nháy sáng
    if (source === "map") {
      const card = $(`.db-qcard[data-id="${tableId}"]`);
      const listBox = $("#db-qlist-items");
      if (card) {
        if (listBox.scrollHeight > listBox.clientHeight) {
          listBox.scrollTop = card.offsetTop - listBox.offsetTop - 8;
        } else {
          listBox.scrollLeft = card.offsetLeft - listBox.offsetLeft - 8;
        }
        card.classList.add("is-flash");
        setTimeout(() => card.classList.remove("is-flash"), 1300);
      }
    } else if (source === "list") {
      // Chọn từ danh sách -> nháy sáng bàn tương ứng trên sơ đồ 2D
      const seatBtn = $(`.db-seat[data-id="${tableId}"]`);
      if (seatBtn) {
        seatBtn.classList.add("is-flash");
        setTimeout(() => seatBtn.classList.remove("is-flash"), 2100);
      }
    }
  }

  /* =====================================================================
     MỤC 03 · GÓI TRANG TRÍ
     ===================================================================== */

  function formatPackagePrice(pkg) {
    const price = state.prices.pkg[pkg.id] || 0;
    return price ? money(price) : "Miễn phí";
  }

  function renderDecorPackages() {
    $("#db-decor").innerHTML = BookingData.PACKAGES.map((pkg) => {
      const isSelected = state.pkg === pkg.id;
      return `
        <div class="db-pkg${isSelected ? " is-active" : ""}" data-pkg="${pkg.id}">
          <img src="${pkg.img}" alt="" loading="lazy">
          <button type="button"
                  class="db-pkg__pick"
                  role="radio"
                  aria-checked="${isSelected}"
                  aria-label="Gói ${pkg.title} – ${formatPackagePrice(pkg)}"
                  data-pick-pkg="${pkg.id}">
          </button>
          <span class="db-pkg__tick">${icon("check")}</span>
          <div class="db-pkg__body">
            <div class="db-pkg__name">${pkg.name}</div>
            <div class="db-pkg__cost">${formatPackagePrice(pkg)}</div>
            <div class="db-pkg__foot">
              <button type="button" class="db-pkg__more" data-more="${pkg.id}">
                chi tiết ${icon("chevron-right")}
              </button>
            </div>
          </div>
        </div>
      `;
    }).join("");
  }

  $("#db-decor").addEventListener("click", (event) => {
    const moreBtn = event.target.closest("[data-more]");
    if (moreBtn) {
      openPackageDetailPopup(moreBtn.dataset.more);
      return;
    }

    const pickBtn = event.target.closest("[data-pick-pkg]");
    if (pickBtn) {
      setPackage(pickBtn.dataset.pickPkg);
    }
  });

  function setPackage(pkgId) {
    state.pkg = pkgId;
    renderDecorPackages();
    updateSummary();
    saveDraft();
  }

  function openPackageDetailPopup(pkgId) {
    const pkg = BookingData.PACKAGES.find((item) => item.id === pkgId);
    const price = state.prices.pkg[pkgId] || 0;

    const popupHtml = `
      ${renderCloseButton(true)}
      <div class="db-pkgpp__media">
        <img src="${pkg.img}" alt="Gói ${pkg.title}">
      </div>
      <div class="pp-pad db-pkgpp" style="gap:14px">
        <div class="db-pkgpp__head">
          <span class="pp-eyebrow">Gói trang trí</span>
          <span class="db-pkgpp__cost">${price ? FB.vnd(price) + " <small>VND</small>" : "Miễn phí"}</span>
        </div>
        <h3 class="t-h3">${pkg.title}</h3>
        <p class="db-pkgpp__tag">${pkg.tagline}</p>
        <p class="t-body">${pkg.desc}</p>
        <strong class="t-title">Gói bao gồm</strong>
        <ul>
          ${pkg.items.map((item) => `<li>${icon("check")}<span>${item}</span></li>`).join("")}
        </ul>
        <p class="db-pkgpp__note">${pkg.note}</p>
        <div class="pp-actions">
          <button type="button" class="btn btn--outline" data-close>Để sau</button>
          <button type="button" class="btn btn--navy" id="db-pkg-ok">
            ${state.pkg === pkgId ? "Đang chọn gói này" : "Chọn gói này"}
          </button>
        </div>
      </div>
    `;

    const popupEl = openCustomPopup("db-pp-pkg", popupHtml, "pp-box--500");
    $("#db-pkg-ok", popupEl).addEventListener("click", () => {
      setPackage(pkgId);
      FB.closeModal(popupEl);
    });
  }

  /* =====================================================================
     MỤC 05 · TÍNH TIỀN & CẬP NHẬT THẺ TẠM TÍNH
     ===================================================================== */

  function calculateTotals() {
    const table = state.table && BookingData.byId(state.table);
    const tableFee = table ? getTableFee(table) : 0;
    const pkgFee = state.prices.pkg[state.pkg] || 0;
    const total = tableFee + pkgFee;
    const deposit = Math.round(total * BookingData.DEPOSIT_RATE);

    return { tableFee, pkgFee, total, deposit };
  }

  function updateSummary() {
    const table = state.table && BookingData.byId(state.table);
    const totals = calculateTotals();
    const pkg = BookingData.PACKAGES.find((item) => item.id === state.pkg);

    $("#sum-table").innerHTML = table
      ? `${table.id}<small>${table.zone} · Tầng ${table.floor} · ${table.seats} chỗ</small>`
      : "Chưa chọn";

    $("#sum-time").innerHTML = state.date
      ? `${formatDateVN(state.date)}<small>${state.slot ? formatSlotLabel(getSlotById(state.slot)) : "Chưa chọn suất"}</small>`
      : "Chưa chọn";

    $("#sum-guests").textContent = `${state.guests} người lớn`;
    $("#sum-fee").textContent = money(totals.tableFee);
    $("#sum-pkg").textContent =
      `${pkg.name} · ${totals.pkgFee ? money(totals.pkgFee) : "Miễn phí"}`;
    $("#sum-total").textContent = money(totals.total);
    $("#sum-deposit").textContent = money(totals.deposit);
  }

  /* =====================================================================
     KIỂM TRA DỮ LIỆU & GỬI YÊU CẦU GIỮ BÀN (THANH TOÁN CỌC)
     ===================================================================== */

  function validateBookingForm() {
    const missingFields = [];

    const setCellError = (selector, isInvalid) => {
      $(selector)
        .closest(".db-quick__cell")
        .classList.toggle("is-error", isInvalid);
    };

    setCellError("#db-date-btn", !state.date);
    if (!state.date) missingFields.push("Ngày đặt bàn");

    setCellError("#db-slot-btn", !state.slot);
    if (!state.slot) missingFields.push("Suất giờ");

    if (!state.table) missingFields.push("Bàn trên sơ đồ");

    const isNameValid = getFormField("name").value.trim() !== "";
    const isPhoneValid = FB.isPhone(getFormField("phone").value);

    bookingForm
      .querySelector('[data-req="name"]')
      .classList.toggle("is-error", !isNameValid);
    if (!isNameValid) missingFields.push("Họ và tên");

    bookingForm
      .querySelector('[data-req="phone"]')
      .classList.toggle("is-error", !isPhoneValid);
    if (!isPhoneValid) missingFields.push("Số điện thoại hợp lệ");

    const missingBox = $("#db-missing");
    missingBox.hidden = missingFields.length === 0;
    missingBox.innerHTML = missingFields.length
      ? `Vui lòng bổ sung:<ul>${missingFields.map((item) => `<li>${item}</li>`).join("")}</ul>`
      : "";

    return missingFields;
  }

  bookingForm.addEventListener("input", (event) => {
    const fieldWrap = event.target.closest(".field");
    if (fieldWrap) {
      fieldWrap.classList.remove("is-error");
    }
    saveDraft();
  });

  bookingForm.addEventListener("submit", (event) => event.preventDefault());

  // Đóng gói dữ liệu gửi lên API POST /api/dat-ban
  function buildBookingPayload() {
    const totals = calculateTotals();
    return {
      date: state.date,
      slotId: state.slot,
      slot: formatSlotLabel(getSlotById(state.slot)),
      guests: state.guests,
      tableId: state.table,
      floor: BookingData.byId(state.table).floor,
      packageId: state.pkg,
      customer: {
        name: getFormField("name").value.trim(),
        phone: FB.normPhone(getFormField("phone").value),
        note: getFormField("note").value.trim(),
      },
      preview: totals, // Chỉ để tham khảo — Backend tự tính lại tổng tiền & tiền cọc
    };
  }

  $("#db-pay").addEventListener("click", async () => {
    const missingFields = validateBookingForm();
    if (missingFields.length > 0) {
      const firstErrorSelector =
        !state.date || !state.slot
          ? "#db-quick"
          : !state.table
            ? "#db-map"
            : "#db-form";
      $(firstErrorSelector).scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
      return;
    }

    const submitBtn = $("#db-pay");
    submitBtn.classList.add("is-loading");
    submitBtn.textContent = "Đang giữ bàn…";

    let response;
    try {
      // TODO(BE): Gọi API POST /api/dat-ban để khóa bàn 5 phút
      response = await API.createBooking(buildBookingPayload());
    } catch (err) {
      console.error(err);
      response = { ok: false, code: "NETWORK" };
    }

    submitBtn.classList.remove("is-loading");
    submitBtn.textContent = "Thanh toán cọc";

    if (response.ok) {
      handleBookingSuccess(response);
      return;
    }

    if (response.code === "TABLE_TAKEN") {
      openTableTakenPopup(response.tableId || state.table);
      return;
    }

    FB.modal({
      id: "db-pp-err",
      icon: "alert-triangle",
      tone: "wine",
      title: "Chưa giữ được bàn",
      desc:
        response.message ||
        `Có lỗi khi kết nối máy chủ. Vui lòng thử lại sau ít phút hoặc gọi hotline ${BookingData.HOTLINE}.`,
      actions: [{ label: "Đóng", style: "navy" }],
    });
    FB.openModal("db-pp-err");
  });

  function handleBookingSuccess(response) {
    const payload = buildBookingPayload();
    try {
      sessionStorage.setItem(
        "fb_dat_ban_pending",
        JSON.stringify({ ...response, ...payload }),
      );
    } catch (e) {}

    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch (e) {}

    if (NEXT_PAGE) {
      location.href = `${NEXT_PAGE}?ma=${encodeURIComponent(response.bookingId)}`;
      return;
    }

    const table = BookingData.byId(payload.tableId);
    FB.modal({
      id: "db-pp-ok",
      icon: "check",
      tone: "green",
      title: `Đã giữ bàn ${table.id} trong ${BookingData.HOLD_MINUTES} phút`,
      desc: `${formatDateVN(payload.date)} · ${payload.slot} · ${payload.guests} khách. Mã giữ chỗ <b>${escapeHtml(response.bookingId)}</b>. Tiền cọc cần thanh toán: <b>${money(response.deposit)}</b>.`,
      extra:
        '<p class="pp-note" style="background:var(--cream-2);color:var(--gray)">Bản demo: bước “Thanh toán đặt cọc” (PC – 07b) sẽ được nối khi trang này hoàn thiện.</p>',
      actions: [{ label: "Đóng", style: "navy" }],
    });
    FB.openModal("db-pp-ok");
  }

  function openTableTakenPopup(tableId) {
    if (state.status) {
      state.status[tableId] = "booked";
    }
    selectTable(null);

    const popupHtml = `
      <div class="pp-pad pp-center">
        ${renderCloseButton()}
        <span class="pp-badge pp-badge--wine">!</span>
        <span class="pp-eyebrow">Thanh toán đặt cọc</span>
        <h3 class="t-h3">Bàn này vừa được đặt</h3>
        <p class="t-title c-wine">Rất tiếc, đã có khách nhanh hơn một chút</p>
        <div class="db-taken">
          <span class="t-body-s c-gray">Bàn</span>
          <b>${escapeHtml(tableId)}</b>
          <span class="t-body-s c-gray">· Đã có người đặt</span>
        </div>
        <p class="t-body c-gray">
          Trong lúc bạn đang chọn bàn hoặc thực hiện thanh toán, bàn này đã được một khách khác đặt trước. Giao dịch đặt cọc của bạn chưa được thực hiện và bạn chưa bị trừ tiền.
        </p>
        <p class="pp-note">
          Vui lòng chọn một bàn khác còn trống trên sơ đồ hoặc ở mục “Chọn nhanh bàn còn trống”. Thông tin bạn đã nhập vẫn được giữ nguyên.
        </p>
        <div class="pp-actions">
          <button type="button" class="btn btn--outline" data-close>Đóng</button>
          <button type="button" class="btn btn--navy" id="db-taken-pick">Chọn bàn khác</button>
        </div>
      </div>
    `;

    const popupEl = openCustomPopup("db-pp-taken", popupHtml, "pp-box--480");
    $("#db-taken-pick", popupEl).addEventListener("click", () => {
      FB.closeModal(popupEl);
      $("#db-map").scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  /* =====================================================================
     POPUP & THÔNG BÁO DÙNG CHUNG
     ===================================================================== */

  function openCustomPopup(id, innerHtml, boxClass = "") {
    let modalEl = document.getElementById(id);
    if (modalEl) {
      modalEl.remove();
    }

    modalEl = document.createElement("div");
    modalEl.className = "modal";
    modalEl.id = id;
    modalEl.setAttribute("role", "dialog");
    modalEl.setAttribute("aria-modal", "true");
    modalEl.innerHTML = `<div class="pp-box ${boxClass}">${innerHtml}</div>`;

    document.body.appendChild(modalEl);
    FB.hydrateIcons(modalEl);
    FB.openModal(id);

    const firstFocusable = modalEl.querySelector(
      "button:not(.pp-x), a.btn, input",
    );
    if (firstFocusable) {
      setTimeout(() => firstFocusable.focus({ preventScroll: true }), 60);
    }
    return modalEl;
  }

  function renderCloseButton(isWhite = false) {
    return `<button type="button" class="pp-x${isWhite ? " pp-x--white" : ""}" data-close aria-label="Đóng">${icon("close")}</button>`;
  }

  function showToast(title, text) {
    FB.toast(title, text, null, null, "navy");
  }

  /* =====================================================================
     HƯỚNG DẪN TƯƠNG TÁC (POPUP CHÀO MỪNG & MŨI TÊN CHỈ TỪNG BƯỚC)
     ===================================================================== */

  const helpFabBtn = $("#db-fab");

  function markGuideAsSeen() {
    try {
      localStorage.setItem(GUIDE_KEY, "1");
    } catch (e) {}
  }

  function openWelcomeGuidePopup() {
    endCoachTour(true);

    const stepsListHtml = GUIDE_STEPS.map(
      (stepItem, index) => `<li><b>${index + 1}</b>${stepItem.title}</li>`,
    ).join("");

    const popupHtml = `
      <div class="pp-pad db-welcome" style="gap:16px">
        <button type="button" class="pp-x" id="db-guide-min" aria-label="Thu nhỏ hướng dẫn" title="Thu nhỏ">
          ${icon("minus")}
        </button>
        <span class="pp-eyebrow">Hướng dẫn đặt bàn</span>
        <h3 class="t-h2" style="font-size:34px">Chào mừng đến Fiabesco Palace</h3>
        <p class="t-body c-gray">
          Chỉ 6 bước để giữ bàn cho bữa tối của bạn. Xem hướng dẫn nhanh — các mũi tên sẽ chỉ trực tiếp vào từng nút trên trang.
        </p>
        <ol class="db-welcome__steps">${stepsListHtml}</ol>
        <div class="pp-actions">
          <button type="button" class="btn btn--wine" id="db-guide-go">Bắt đầu hướng dẫn</button>
          <button type="button" class="btn btn--outline" id="db-guide-self">Tôi sẽ tự khám phá</button>
        </div>
        <p class="t-caption c-gray">
          Bạn có thể thu nhỏ hướng dẫn và mở lại bất cứ lúc nào bằng biểu tượng ? ở góc dưới bên phải màn hình.
        </p>
      </div>
    `;

    const popupEl = openCustomPopup("db-pp-guide", popupHtml, "pp-box--560");

    const minimizePopup = () => {
      markGuideAsSeen();
      FB.closeModal(popupEl);
      helpFabBtn.classList.add("is-pulse");
      setTimeout(() => helpFabBtn.classList.remove("is-pulse"), 5000);
      helpFabBtn.focus();
    };

    $("#db-guide-min", popupEl).addEventListener("click", minimizePopup);
    $("#db-guide-self", popupEl).addEventListener("click", minimizePopup);
    $("#db-guide-go", popupEl).addEventListener("click", () => {
      markGuideAsSeen();
      FB.closeModal(popupEl);
      startCoachTour(0);
    });
    popupEl.addEventListener("click", (event) => {
      if (event.target === popupEl) {
        markGuideAsSeen();
      }
    });
  }

  helpFabBtn.addEventListener("click", openWelcomeGuidePopup);
  $("#db-guide-start").addEventListener("click", () => {
    markGuideAsSeen();
    startCoachTour(0);
  });

  const coachOverlay = $("#db-coach");
  const coachRing = $("#db-coach-ring");
  const coachTooltip = $("#db-coach-tip");
  let activeCoachStep = -1;
  let coachPositionTimer;

  function startCoachTour(stepIndex) {
    closeCalendar();
    coachOverlay.hidden = false;
    showCoachStep(stepIndex);
    document.addEventListener("keydown", handleCoachKeys);
  }

  function endCoachTour(isSilent = false) {
    if (activeCoachStep < 0) return;

    activeCoachStep = -1;
    coachOverlay.hidden = true;
    document.removeEventListener("keydown", handleCoachKeys);

    if (!isSilent) {
      showToast(
        "Đã đóng hướng dẫn",
        "Mở lại bất cứ lúc nào bằng nút ? ở góc phải màn hình.",
      );
      helpFabBtn.classList.add("is-pulse");
      setTimeout(() => helpFabBtn.classList.remove("is-pulse"), 5000);
    }
  }

  function handleCoachKeys(event) {
    if (event.key === "Escape") {
      endCoachTour();
    } else if (
      event.key === "ArrowRight" &&
      activeCoachStep < GUIDE_STEPS.length - 1
    ) {
      showCoachStep(activeCoachStep + 1);
    } else if (event.key === "ArrowLeft" && activeCoachStep > 0) {
      showCoachStep(activeCoachStep - 1);
    }
  }

  function showCoachStep(stepIndex) {
    activeCoachStep = stepIndex;
    const stepData = GUIDE_STEPS[stepIndex];
    const isLastStep = stepIndex === GUIDE_STEPS.length - 1;

    const progressDotsHtml = GUIDE_STEPS.map(
      (_, idx) => `<i class="${idx === stepIndex ? "is-on" : ""}"></i>`,
    ).join("");

    coachTooltip.innerHTML = `
      <span class="db-coach__step">Bước ${stepIndex + 1} / ${GUIDE_STEPS.length}</span>
      <h3 class="db-coach__title" id="db-coach-title">${stepData.title}</h3>
      <p class="db-coach__text">${stepData.text}</p>
      <div class="db-coach__dots" aria-hidden="true">${progressDotsHtml}</div>
      <div class="db-coach__foot">
        <button type="button" class="db-coach__skip" data-c="skip">${isLastStep ? "Đóng" : "Bỏ qua hướng dẫn"}</button>
        ${stepIndex > 0 ? '<button type="button" class="db-coach__prev" data-c="prev">‹ Trước</button>' : ""}
        <button type="button" class="db-coach__next" data-c="next">${isLastStep ? "Hoàn tất ✓" : "Tiếp theo ›"}</button>
      </div>
      ${isLastStep ? '<p class="db-coach__hint">Mở lại hướng dẫn bất cứ lúc nào bằng biểu tượng ? ở góc dưới bên phải.</p>' : ""}
    `;

    const targetEl = $(stepData.target);
    const prefersReducedMotion = matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    targetEl.scrollIntoView({
      behavior: prefersReducedMotion ? "auto" : "smooth",
      block: "center",
    });

    clearTimeout(coachPositionTimer);
    positionCoachTooltip();
    coachPositionTimer = setTimeout(() => {
      positionCoachTooltip();
      coachTooltip
        .querySelector('[data-c="next"]')
        .focus({ preventScroll: true });
    }, 450);
  }

  coachTooltip.addEventListener("click", (event) => {
    const actionBtn = event.target.closest("[data-c]");
    if (!actionBtn) return;

    const action = actionBtn.dataset.c;
    if (action === "skip") {
      endCoachTour();
    } else if (action === "prev") {
      showCoachStep(activeCoachStep - 1);
    } else if (activeCoachStep === GUIDE_STEPS.length - 1) {
      endCoachTour();
    } else {
      showCoachStep(activeCoachStep + 1);
    }
  });

  function positionCoachTooltip() {
    if (activeCoachStep < 0) return;

    const stepData = GUIDE_STEPS[activeCoachStep];
    const targetRect = $(stepData.target).getBoundingClientRect();
    const padding = 8;
    const gap = 18;
    const viewportW = innerWidth;
    const viewportH = innerHeight;

    coachRing.style.cssText = `
      left:${targetRect.left - padding}px;
      top:${targetRect.top - padding}px;
      width:${targetRect.width + 2 * padding}px;
      height:${targetRect.height + 2 * padding}px
    `;

    const tipW = coachTooltip.offsetWidth;
    const tipH = coachTooltip.offsetHeight;

    const fitsInViewport = {
      below: targetRect.bottom + padding + gap + tipH < viewportH,
      above: targetRect.top - padding - gap - tipH > 0,
      left: targetRect.left - padding - gap - tipW > 0,
      right: targetRect.right + padding + gap + tipW < viewportW,
    };

    const preferredSides = [stepData.side, "below", "above", "left", "right"];
    const chosenSide =
      preferredSides.find((side) => fitsInViewport[side]) || "below";
    const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

    let posX;
    let posY;

    if (chosenSide === "below" || chosenSide === "above") {
      posX = clamp(targetRect.left, 16, viewportW - tipW - 16);
      posY =
        chosenSide === "below"
          ? Math.min(targetRect.bottom + padding + gap, viewportH - tipH - 8)
          : Math.max(targetRect.top - padding - gap - tipH, 8);

      const arrowX = clamp(
        targetRect.left + Math.min(targetRect.width / 2, 60) - posX - 8,
        16,
        tipW - 32,
      );
      coachTooltip.style.setProperty("--arrow-x", `${arrowX}px`);
    } else {
      posY = clamp(targetRect.top, 16, viewportH - tipH - 16);
      posX =
        chosenSide === "left"
          ? targetRect.left - padding - gap - tipW
          : targetRect.right + padding + gap;

      const arrowY = clamp(targetRect.top + 24 - posY, 16, tipH - 32);
      coachTooltip.style.setProperty("--arrow-y", `${arrowY}px`);
    }

    coachTooltip.dataset.side = chosenSide;
    coachTooltip.style.left = `${posX}px`;
    coachTooltip.style.top = `${posY}px`;
  }

  addEventListener(
    "scroll",
    () => {
      if (activeCoachStep >= 0) positionCoachTooltip();
    },
    { passive: true },
  );

  addEventListener("resize", () => {
    if (activeCoachStep >= 0) positionCoachTooltip();
  });

  /* =====================================================================
     LƯU NHÁP VÀ KHÔI PHỤC DỮ LIỆU TỪ URL / SESSION STORAGE
     ===================================================================== */

  function saveDraft() {
    const draftData = {
      date: state.date,
      slot: state.slot,
      guests: state.guests,
      floor: state.floor,
      table: state.table,
      pkg: state.pkg,
      name: getFormField("name").value,
      phone: getFormField("phone").value,
      note: getFormField("note").value,
    };
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draftData));
    } catch (e) {}
  }

  function restoreDraftAndParams() {
    let draft = null;
    try {
      draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY));
    } catch (e) {}

    // Đọc tham số từ form "Đặt bàn nhanh" ở trang chủ: ?date=YYYY-MM-DD&time=HH:MM&guests=N&phone=…
    const query = FB.params;

    const isValidBookingDate = (isoStr) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(isoStr || "")) return false;
      const parsed = parseISODate(isoStr);
      return parsed >= getTodayStart() && parsed <= getMaxBookingDate();
    };

    const queryDate = query.get("date");
    let restoredDate = null;
    if (isValidBookingDate(queryDate)) {
      restoredDate = queryDate;
    } else if (draft && isValidBookingDate(draft.date)) {
      restoredDate = draft.date;
    }

    let restoredSlot = draft && draft.date === restoredDate ? draft.slot : null;

    // Nếu trang chủ truyền giờ lẻ (VD: 18:15), quy đổi về suất 90 phút gần nhất
    const queryTime = query.get("time");
    if (/^\d{1,2}:\d{2}$/.test(queryTime || "")) {
      const toMinutes = (hhmm) => {
        const [h, m] = hhmm.split(":").map(Number);
        return h * 60 + m;
      };
      const targetMins = toMinutes(queryTime);
      const exactSlot = BookingData.SLOTS.find(
        (s) =>
          targetMins >= toMinutes(s.start) && targetMins < toMinutes(s.end),
      );
      const nearestSlot = BookingData.SLOTS.reduce((best, curr) =>
        Math.abs(toMinutes(curr.start) - targetMins) <
        Math.abs(toMinutes(best.start) - targetMins)
          ? curr
          : best,
      );
      restoredSlot = (exactSlot || nearestSlot).id;
    }

    const rawGuests =
      Number(query.get("guests") || (draft && draft.guests) || 2) || 2;
    state.guests = Math.max(1, Math.min(BookingData.MAX_GUESTS, rawGuests));
    $("#db-guests").value = state.guests;

    if (draft) {
      const validPkg = BookingData.PACKAGES.some((p) => p.id === draft.pkg);
      state.pkg = validPkg ? draft.pkg : "mac_dinh";
      getFormField("name").value = draft.name || "";
      getFormField("phone").value = draft.phone || "";
      getFormField("note").value = draft.note || "";
    }

    if (query.get("phone")) {
      getFormField("phone").value = query.get("phone");
    }

    if (draft && draft.floor === 2) {
      setFloor(2);
    }

    if (restoredDate) {
      state.date = restoredDate;
      const dateValueEl = $("#db-date-value");
      dateValueEl.textContent = formatDateVN(restoredDate);
      dateValueEl.classList.remove("is-empty");
    }

    if (
      restoredDate &&
      restoredSlot &&
      !isSlotPassed(restoredDate, getSlotById(restoredSlot))
    ) {
      state.slot = restoredSlot;
      const slotValueEl = $("#db-slot-value");
      slotValueEl.textContent = formatSlotLabel(getSlotById(restoredSlot));
      slotValueEl.classList.remove("is-empty");
    }

    if (
      draft &&
      draft.table &&
      restoredDate === draft.date &&
      state.slot === draft.slot
    ) {
      state.table = draft.table;
    }
  }

  /* =====================================================================
     KHỞI TẠO TRANG
     ===================================================================== */

  (async function initBookingPage() {
    renderDecorPackages();
    restoreDraftAndParams();
    renderDecorPackages();

    renderMap();
    renderQuickList();
    updateSummary();

    try {
      // TODO(BE): Lấy bảng giá từ API GET /api/dat-ban/bang-gia
      state.prices = await API.getPrices();
    } catch (err) {
      console.warn(
        "Không tải được bảng giá từ máy chủ, dùng giá mặc định:",
        err,
      );
    }

    renderDecorPackages();
    renderQuickList();
    updateSummary();

    await refreshTableStatus();

    // Đồng bộ chiều cao cột "Chọn nhanh" theo chiều cao khung sơ đồ 2D
    const syncQuickListHeight = () => {
      const mapWrapper = $(".db-mapwrap");
      if (mapWrapper) {
        document.documentElement.style.setProperty(
          "--db-qlist-h",
          `${mapWrapper.offsetHeight}px`,
        );
      }
    };
    syncQuickListHeight();
    addEventListener("resize", syncQuickListHeight);
    $("#db-map-bg").addEventListener("load", syncQuickListHeight);

    let hasSeenGuide = false;
    try {
      hasSeenGuide = localStorage.getItem(GUIDE_KEY) === "1";
    } catch (e) {}

    if (!hasSeenGuide && FB.demo !== "ban-da-dat") {
      setTimeout(openWelcomeGuidePopup, 800);
    }
  })();
});
