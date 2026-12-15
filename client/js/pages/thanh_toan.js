/* Thanh toán: kiểm tra form (E10), ngoài vùng giao (E08), thanh toán thất bại (E11)
   + Địa chỉ giao hàng tách trường: số nhà/đường, tỉnh/thành, khu vực cũ (gợi ý), phường/xã hiện hành.
   Dữ liệu phường/xã: js/data/dia_chi_tphcm.js (window.FB_DIA_CHI_TPHCM). */
document.addEventListener('fb:ready', () => {
  const { $, $$, icon, money, Cart } = FB;
  let data; try { data = JSON.parse(sessionStorage.getItem('fb_checkout')); } catch (e) {}
  if (!data) { const items = Cart.get(); const sub = items.reduce((s, i) => s + i.qty * i.unit, 0); data = { items, sub, fee: 25000, disc: 25000, total: sub, mode: 'ship', coupon: 'FREESHIP' }; }
  let pickup = data.mode === 'pickup';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  $('#count').textContent = `Đơn hàng (${data.items.length} món)`;
  $('#lines').innerHTML = data.items.map(it => { const d = FB_DATA.byId(it.id) || {}; return `<div class="line-item"><img src="${d.img}" alt=""><div class="stack"><strong style="font:600 15px/1.4 var(--f-sans)">${d.name}</strong><span class="t-caption c-gray">× ${it.qty}</span></div><span class="price">${FB.vnd(it.qty * it.unit)}</span></div>`; }).join('');

  function totals() {
    const fee = pickup ? 0 : 25000;
    const c = data.coupon && FB_DATA.coupons[data.coupon];
    let disc = 0; if (c) { if (c.type === 'ship') disc = fee; else if (c.type === 'percent') disc = Math.round(data.sub * c.value / 100); else if (c.type === 'fixed') disc = c.value; }
    const bonusEl = $('.pay.is-active'); const bonus = bonusEl && bonusEl.dataset.bonus ? +bonusEl.dataset.bonus : 0;
    const total = Math.max(0, data.sub + fee - disc - bonus);
    $('#sub').textContent = money(data.sub); $('#fee').textContent = money(fee);
    $('#row-coupon').hidden = !c; if (c) { $('#coupon-name').textContent = 'Mã ' + data.coupon; $('#disc').textContent = '−' + money(disc); }
    $('#row-bonus').hidden = !bonus;
    $('#total').textContent = money(total);
    return total;
  }

  $$('#when .choice').forEach(c => c.addEventListener('click', () => { $$('#when .choice').forEach(x => x.classList.toggle('is-active', x === c)); $('#sched').classList.toggle('is-on', c.dataset.when === 'later'); }));
  $$('#sched .chip').forEach(c => c.addEventListener('click', () => $$('#sched .chip').forEach(x => x.classList.toggle('is-active', x === c))));
  $$('#pays .pay').forEach(p => p.addEventListener('click', () => { $$('#pays .pay').forEach(x => x.classList.toggle('is-active', x === p)); totals(); }));
  totals();

  const form = $('#co');
  const setErr = (key, msg) => { const f = $(`[data-f="${key}"]`, form); const l = $('.field__label', f); f.classList.toggle('is-error', !!msg); l.textContent = l.dataset.l + (msg ? ' — ' + msg : ''); };

  /* ================= ĐỊA CHỈ GIAO HÀNG ================= */
  const DC = window.FB_DIA_CHI_TPHCM || null;
  if (!DC) console.error('Không tải được js/data/dia_chi_tphcm.js – danh sách phường/xã trống.');
  const PICKUP_ADDR = '102 Tôn Dật Tiên (khu vực Quận 7 cũ) – tự đến lấy';
  const SAVE_KEY = 'fb_dia_chi_gan_nhat';
  const el = { street: $('#co-street'), province: $('#co-province'), area: $('#co-area'), ward: $('#co-ward') };
  const wardHint = $('#hint-ward'); const WARD_HINT = wardHint.textContent;
  wardHint.setAttribute('aria-live', 'polite');

  // Hiện chỉ có dữ liệu TP. Hồ Chí Minh; cấu trúc cho phép thêm tỉnh khác sau này.
  const PROVINCES = DC ? [{ id: DC.thongTin.maTinhNoiBo, ten: DC.thongTin.tinh, areas: DC.khuVucCu, wards: DC.layDanhSachPhuongXa }] : [];
  const prov = () => PROVINCES.find(p => p.id === el.province.value) || null;

  // Đổ option; giữ lựa chọn cũ nếu vẫn còn hợp lệ. Trả về false khi lựa chọn cũ bị bỏ.
  function fill(select, placeholder, items) {
    const keep = select.value;
    select.replaceChildren(new Option(placeholder, ''), ...items.map(x => new Option(x.ten, x.id)));
    const ok = !keep || items.some(x => x.id === keep);
    select.value = ok ? keep : '';
    select.classList.toggle('is-placeholder', !select.value);
    return ok;
  }
  function fillProvince() {
    const keep = el.province.value || 'HCM';
    el.province.replaceChildren(...PROVINCES.map(p => new Option(p.ten, p.id)));
    if (!PROVINCES.length) el.province.replaceChildren(new Option('Chọn tỉnh/thành phố', ''));
    el.province.value = PROVINCES.some(p => p.id === keep) ? keep : (PROVINCES[0] ? PROVINCES[0].id : '');
  }
  const fillArea = () => { const p = prov(); fill(el.area, 'Tất cả khu vực', p ? p.areas : []); };
  function fillWard() {
    const p = prov();
    const kept = fill(el.ward, 'Chọn phường/xã', p ? p.wards(el.area.value) : []);
    wardHint.textContent = kept ? WARD_HINT : 'Phường/xã đã chọn không nằm trong khu vực này nên đã được bỏ chọn. Vui lòng chọn lại hoặc chọn “Tất cả khu vực”.';
  }

  function fieldErr(key, msg) {
    const f = $(`[data-f="${key}"]`, form); if (!f) return;
    const ctl = $('input,select', f); const e = $('.field__error', f);
    f.classList.toggle('is-error', !!msg);
    if (e) e.textContent = msg || '';
    if (ctl) ctl.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }
  const clearAddrErrors = () => ['street', 'province', 'ward'].forEach(k => fieldErr(k));

  function readAddress() {
    const p = prov(); const w = DC && DC.layPhuongXaTheoId(el.ward.value);
    const street = el.street.value.trim().replace(/\s+/g, ' ');
    if (!p || !w || !street) return null;
    const a = p.areas.find(x => x.id === el.area.value) || null;
    return {
      street, wardId: w.id, ward: w.ten, wardType: w.loai,
      provinceId: p.id, province: p.ten,
      // Khu vực cũ: chỉ thông tin hỗ trợ giao hàng, KHÔNG nằm trong địa chỉ hành chính.
      deliveryArea: a ? { id: a.id, name: a.ten } : null,
      full: DC.taoDiaChi(street, w.id) // "Số nhà và tên đường, Phường/Xã, Tỉnh/Thành phố"
    };
  }

  function validateAddress() {
    if (pickup) { clearAddrErrors(); return { n: 0, first: null }; }
    let n = 0, first = null; const bad = (k, msg, ctl) => { fieldErr(k, msg); n++; first = first || ctl; };
    const street = el.street.value.trim();
    if (!street) bad('street', 'Vui lòng nhập số nhà, tên đường.', el.street);
    else if (street.length < 5) bad('street', 'Số nhà, tên đường chưa đầy đủ — ví dụ: 123 Nguyễn Huệ.', el.street);
    else fieldErr('street');
    if (!prov()) bad('province', 'Vui lòng chọn tỉnh/thành phố.', el.province); else fieldErr('province');
    if (!el.ward.value) bad('ward', DC ? 'Vui lòng chọn phường/xã.' : 'Chưa tải được danh sách phường/xã, vui lòng tải lại trang.', el.ward); else fieldErr('ward');
    return { n, first };
  }

  // Hiển thị lại địa chỉ đã ghép trong phần tóm tắt đơn hàng.
  function renderShipTo() {
    const box = $('#ship-to'), areaEl = $('#ship-to-area');
    if (pickup) { box.hidden = false; $('#ship-to-text').textContent = PICKUP_ADDR; areaEl.hidden = true; return; }
    const a = readAddress();
    box.hidden = !a; if (!a) return;
    const apt = form.apt.value.trim();
    $('#ship-to-text').textContent = a.full + (apt ? ' · ' + apt : '');
    areaEl.hidden = !a.deliveryArea; areaEl.textContent = a.deliveryArea ? 'Khu vực giao hàng: ' + a.deliveryArea.name : '';
  }

  function setPickup(on) {
    pickup = on;
    // Gỡ mã chỉ áp dụng cho giao hàng (vd: FREESHIP) khi chuyển sang tự đến lấy
    if (on && data.coupon) {
      const cObj = FB_DATA.coupons[data.coupon];
      if ((cObj && cObj.type === 'ship') || data.coupon === 'FREESHIP') {
        data.coupon = null;
      }
    }
    $('#addr-block').hidden = on; $('#pickup-note').hidden = !on;
    if (on) clearAddrErrors();
    totals(); renderShipTo();
  }

  // Tự điền Họ tên, SĐT, Email nếu thành viên đã đăng nhập (fb_user_v1)
  try {
    const u = JSON.parse(localStorage.getItem('fb_user_v1') || 'null');
    if (u) {
      if (!form.name.value && u.name) form.name.value = u.name;
      const uPhone = u.phone || (FB.isPhone(u.id || '') ? u.id : '');
      const uEmail = u.email || (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u.id || '') ? u.id : '');
      if (!form.phone.value && uPhone) form.phone.value = uPhone;
      if (!form.email.value && uEmail) form.email.value = uEmail;
    }
  } catch (e) {}

  // Khởi tạo dropdown + điền lại địa chỉ lần trước (nếu có), không ghi đè giá trị đang nhập.
  fillProvince(); fillArea(); fillWard();
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (s && DC) {
      if (!el.street.value && s.street) el.street.value = s.street;
      if (!form.apt.value && s.apt) form.apt.value = s.apt;
      if (s.provinceId && PROVINCES.some(p => p.id === s.provinceId)) { el.province.value = s.provinceId; fillArea(); }
      if (s.areaId) { el.area.value = s.areaId; if (el.area.value !== s.areaId) el.area.value = ''; el.area.classList.toggle('is-placeholder', !el.area.value); }
      fillWard();
      if (s.wardId) { el.ward.value = s.wardId; if (el.ward.value !== s.wardId) el.ward.value = ''; el.ward.classList.toggle('is-placeholder', !el.ward.value); }
    }
  } catch (e) {}

  el.province.addEventListener('change', () => { fillArea(); fillWard(); if (prov()) fieldErr('province'); renderShipTo(); });
  el.area.addEventListener('change', () => { el.area.classList.toggle('is-placeholder', !el.area.value); fillWard(); renderShipTo(); });
  el.ward.addEventListener('change', () => { el.ward.classList.toggle('is-placeholder', !el.ward.value); wardHint.textContent = WARD_HINT; if (el.ward.value) fieldErr('ward'); renderShipTo(); });
  el.street.addEventListener('input', () => { if (el.street.value.trim().length >= 5) fieldErr('street'); renderShipTo(); });
  form.apt.addEventListener('input', renderShipTo);
  $('#pickup-undo').addEventListener('click', () => { setPickup(false); el.street.focus(); });
  setPickup(pickup);

  /* ================= VÙNG GIAO (demo) ================= */
  // Khu vực ngoài bán kính giao (demo). Ưu tiên khu vực người dùng chọn; nếu trống dùng khu vực gợi ý của phường/xã.
  const OUT_AREAS = new Set(['binh_chanh', 'cu_chi', 'can_gio', 'hoc_mon', 'nha_be', 'binh_duong_cu', 'brvt_cu']);
  const OUT_ZONE = /(bình chánh|binh chanh|củ chi|cu chi|cần giờ|can gio|hóc môn|hoc mon|nhà bè|nha be|long an|bình dương|binh duong|đồng nai|dong nai)/i;
  function isOutOfZone(a) {
    const w = DC && DC.layPhuongXaTheoId(a.wardId);
    const key = a.deliveryArea ? a.deliveryArea.id : (w && w.khuVucCu);
    return OUT_AREAS.has(key) || OUT_ZONE.test(a.street);
  }

  // E08 – ngoài vùng giao
  function outOfZone(addr) {
    FB.modal({ id: 'm-zone', icon: 'location-pin', tone: 'wine', title: 'Địa chỉ nằm ngoài vùng giao hàng',
      desc: 'Rất tiếc, chúng tôi chưa giao tới khu vực này. Bạn có thể đổi địa chỉ khác hoặc tự đến lấy tại chi nhánh gần nhất.',
      extra: `<div class="alert alert--gold" style="width:100%;flex-direction:column;gap:6px"><span class="row t-body-s" style="gap:8px"><span class="c-wine">${icon('location-pin')}</span>${esc(addr)} · cách 14,2 km</span><span class="t-caption c-gray">Vùng giao hiện tại: bán kính 10 km quanh 3 chi nhánh.</span></div>`,
      actions: [{ label: 'Đổi địa chỉ', style: 'outline', attr: 'data-close data-act="addr"' }, { label: 'Tự đến lấy (Q.7)', style: 'navy', attr: 'data-close data-act="pickup"' }] });
    FB.openModal('m-zone');
  }
  // E11 – thanh toán thất bại
  function payFailed() {
    const m = $('.pay.is-active').dataset.pay; const t = totals();
    FB.modal({ id: 'm-fail', icon: 'home/icons/credit-card', tone: 'wine', title: 'Thanh toán không thành công',
      desc: `Giao dịch ${m} #ZP2611-8842 đã bị từ chối. Bạn có thể thử lại hoặc chọn phương thức khác.`,
      extra: `<div class="alert alert--gold" style="width:100%;flex-direction:column;gap:8px;text-align:left">${[`Số dư ví ${m} không đủ (cần ${FB.vnd(t)}đ)`, 'Giao dịch đã quá thời gian xác nhận 5 phút', 'Đơn hàng được giữ thêm 10 phút — không bị trừ tiền'].map(s => `<span class="row t-body-s" style="gap:8px"><span class="c-wine">${icon('dot')}</span>${s}</span>`).join('')}</div>`,
      actions: [{ label: 'Đổi phương thức', style: 'outline', attr: 'data-close data-act="method"' }, { label: 'Thử lại', style: 'wine', attr: 'data-close data-act="retry"' }] });
    FB.openModal('m-fail');
  }
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-act]'); if (!a) return;
    if (a.dataset.act === 'addr') setTimeout(() => el.street.focus(), 50);
    if (a.dataset.act === 'pickup') setPickup(true);
    if (a.dataset.act === 'method') $('#pay-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (a.dataset.act === 'retry') submitOrder();
  });

  const mapPayMethod = (raw) => {
    const s = String(raw || '').toLowerCase();
    if (s.includes('tiền mặt') || s === 'cod') return 'cod';
    if (s.includes('zalopay')) return 'zalopay';
    if (s.includes('momo')) return 'momo';
    if (s.includes('vietqr')) return 'vietqr';
    return 'card';
  };

  function renderQrSvg(qrText, size = 210) {
    if (!window.FB_QR) return '';
    const qr = FB_QR.create(qrText, 'M');
    const n = qr.getModuleCount();
    const cell = size / n;
    let paths = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) {
          paths += `<rect x="${(c * cell).toFixed(2)}" y="${(r * cell).toFixed(2)}" width="${(cell + 0.2).toFixed(2)}" height="${(cell + 0.2).toFixed(2)}" fill="#002842"/>`;
        }
      }
    }
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Mã QR chuyển khoản VietQR" style="display:block;margin:0 auto;background:#fff;padding:10px;border-radius:12px;border:1px solid #e5dfd5">${paths}</svg>`;
  }

  function buildOrderVietQR(bank, amount, content) {
    const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
    const crc16 = (s) => {
      let c = 0xffff;
      for (let i = 0; i < s.length; i++) {
        c ^= s.charCodeAt(i) << 8;
        for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
      }
      return c.toString(16).toUpperCase().padStart(4, '0');
    };
    const acc = tlv('00', 'A000000727') + tlv('01', tlv('00', bank.bin) + tlv('01', bank.accountNo)) + tlv('02', 'QRIBFTTA');
    let s = tlv('00', '01') + tlv('01', amount ? '12' : '11') + tlv('38', acc) + tlv('53', '704');
    if (amount) s += tlv('54', String(Math.round(amount)));
    s += tlv('58', 'VN');
    if (content) s += tlv('62', tlv('08', content.slice(0, 50)));
    s += '6304';
    return s + crc16(s);
  }

  let currentOrderCode = null;
  let countdownTimer = null;

  function stopCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startCountdown(expiresAtIso, el, onExpire) {
    stopCountdown();
    if (!el || !expiresAtIso) return;
    const targetMs = new Date(expiresAtIso).getTime();
    const tick = () => {
      const diff = Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
      const mm = String(Math.floor(diff / 60)).padStart(2, '0');
      const ss = String(diff % 60).padStart(2, '0');
      el.textContent = `${mm}:${ss}`;
      if (diff <= 0) {
        stopCountdown();
        el.textContent = '00:00 (Hết hạn)';
        if (typeof onExpire === 'function') onExpire();
      }
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }

  function downloadQrSvgAsPng(svgEl, filename) {
    if (!svgEl) return;
    const svgData = new XMLSerializer().serializeToString(svgEl);
    const svgBlob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const size = 480;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.download = filename;
      a.href = canvas.toDataURL('image/png');
      a.click();
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  async function openPaymentModal(rawPay, payMethod, order) {
    const isVietQr = payMethod === 'vietqr';
    const hasQr = ['vietqr', 'zalopay', 'momo'].includes(payMethod);
    let bank = (window.FB_DAT_COC && FB_DAT_COC.BANK) || {
      bankName: 'Vietcombank',
      bin: '970436',
      accountNo: '7944569121',
      accountName: 'NGUYEN TRAN PHU CUONG',
      transferPrefix: 'FIAB',
    };
    let transferContent = `${bank.transferPrefix || 'FIAB'} ${order.code}`.toUpperCase();
    let extraHtml = '';

    if (hasQr) {
      try {
        const bRes = await FB.api.bankAccount();
        if (bRes && bRes.ok && bRes.accountNo) bank = bRes;
      } catch (_) {}
      transferContent = `${bank.transferPrefix || 'FIAB'} ${order.code}`.toUpperCase();
      const qrPayload = buildOrderVietQR(bank, order.total, transferContent);
      const qrSvg = renderQrSvg(qrPayload, 200);
      extraHtml = `
        <div style="width:100%;display:flex;flex-direction:column;gap:12px;margin-top:4px">
          <div style="display:flex;justify-content:center;align-items:center;gap:8px;font-size:13px;color:#b45309;font-weight:600">
            <span>Thời gian giữ đơn còn lại:</span>
            <span data-countdown style="font-variant-numeric:tabular-nums">--:--</span>
          </div>
          <div data-qr-wrap style="display:flex;flex-direction:column;align-items:center;gap:8px">
            ${qrSvg}
            <button type="button" data-download-qr style="padding:6px 14px;border:1px solid #d4cbbd;border-radius:8px;background:#fff;cursor:pointer;font-size:12px;font-weight:600;color:#1d2b3a">Tải ảnh mã QR (PNG)</button>
          </div>
          <div style="background:#f9f6f0;border:1px solid #e6dfd3;border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.6;text-align:left">
            <div class="between"><span class="c-gray">Mã đơn hàng</span><strong>#${esc(order.code)}</strong></div>
            ${isVietQr
              ? `<div class="between"><span class="c-gray">Ngân hàng</span><strong>${esc(bank.bankName)}</strong></div>
                 <div class="between"><span class="c-gray">Số tài khoản</span><strong>${esc(bank.accountNo)}</strong></div>
                 <div class="between"><span class="c-gray">Chủ tài khoản</span><strong>${esc(bank.accountName)}</strong></div>`
              : `<div class="between"><span class="c-gray">Ví thanh toán</span><strong>${esc(rawPay)} (hỗ trợ quét VietQR)</strong></div>
                 <div class="between"><span class="c-gray">Người nhận</span><strong>${esc(bank.accountName)}</strong></div>`
            }
            <div class="between"><span class="c-gray">Số tiền</span><strong class="c-wine">${money(order.total)}</strong></div>
            <div class="between" style="align-items:center;gap:8px">
              <span class="c-gray">Nội dung CK</span>
              <span><strong>${esc(transferContent)}</strong> <button type="button" data-copy-ck="${esc(transferContent)}" style="margin-left:6px;padding:2px 8px;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;font-size:12px">Sao chép</button></span>
            </div>
          </div>
          <p class="t-caption c-wine" style="margin:0;text-align:center">${isVietQr ? 'Vui lòng chuyển khoản đúng số tiền & nội dung rồi bấm “Tôi đã chuyển khoản”.' : `Mở ứng dụng ${esc(rawPay)} để quét mã QR trên, sau đó bấm “Tôi đã thanh toán”.`}</p>
        </div>`;
    } else {
      transferContent = `${payMethod.toUpperCase()} ${order.code}`;
      extraHtml = `
        <div style="width:100%;display:flex;flex-direction:column;gap:12px;margin-top:4px">
          <div style="display:flex;justify-content:center;align-items:center;gap:8px;font-size:13px;color:#b45309;font-weight:600">
            <span>Thời gian giữ đơn còn lại:</span>
            <span data-countdown style="font-variant-numeric:tabular-nums">--:--</span>
          </div>
          <div style="background:#f9f6f0;border:1px solid #e6dfd3;border-radius:12px;padding:14px 16px;font-size:13px;line-height:1.7;text-align:left">
            <div class="between"><span class="c-gray">Mã đơn hàng</span><strong>#${esc(order.code)}</strong></div>
            <div class="between"><span class="c-gray">Phương thức</span><strong>${esc(rawPay)}</strong></div>
            <div class="between"><span class="c-gray">Số tiền thanh toán</span><strong class="c-wine">${money(order.total)}</strong></div>
            <div class="between"><span class="c-gray">Mã tham chiếu</span><strong>${esc(transferContent)}</strong></div>
          </div>
          <p class="t-caption c-gray" style="margin:0;text-align:center">Sau khi hoàn tất thanh toán qua ${esc(rawPay)}, bấm “Tôi đã thanh toán” để gửi yêu cầu đối soát tới nhà hàng.</p>
        </div>`;
    }

    const modalEl = FB.modal({
      id: 'm-qr-pay',
      icon: 'credit-card',
      tone: 'navy',
      title: `Thanh toán qua ${esc(rawPay)}`,
      desc: hasQr
        ? `Quét mã QR bên dưới bằng ${isVietQr ? 'app ngân hàng' : esc(rawPay)} để thanh toán cho đơn hàng #${esc(order.code)}.`
        : `Xác nhận thanh toán trực tuyến cho đơn hàng #${esc(order.code)}.`,
      extra: extraHtml,
      actions: [
        { label: 'Hủy / Đổi phương thức', style: 'outline', attr: 'data-close' },
        { label: isVietQr ? 'Tôi đã chuyển khoản' : 'Tôi đã thanh toán', style: 'wine', attr: 'data-confirm-paid' },
      ],
    });
    FB.openModal('m-qr-pay');

    const okBtn = modalEl.querySelector('[data-confirm-paid]');
    const cdEl = modalEl.querySelector('[data-countdown]');
    startCountdown(order.paymentExpiresAt, cdEl, () => {
      if (okBtn) okBtn.disabled = true;
      FB.toast('Đơn hàng đã hết thời gian thanh toán', 'Vui lòng đặt lại đơn hàng mới.', '', '');
    });

    const closeBtn = modalEl.querySelector('[data-close]');
    if (closeBtn) closeBtn.addEventListener('click', stopCountdown);

    const copyBtn = modalEl.querySelector('[data-copy-ck]');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(transferContent).catch(() => {});
        FB.toast('Đã sao chép nội dung chuyển khoản', transferContent, '', '', 'navy');
      });
    }

    const dlBtn = modalEl.querySelector('[data-download-qr]');
    if (dlBtn) {
      dlBtn.addEventListener('click', () => {
        const svgEl = modalEl.querySelector('[data-qr-wrap] svg');
        downloadQrSvgAsPng(svgEl, `VietQR-${order.code}.png`);
      });
    }

    if (okBtn) {
      okBtn.addEventListener('click', async () => {
        okBtn.disabled = true;
        try {
          const rep = await FB.api.reportOrderTransfer(order.code);
          if (!rep || !rep.ok) {
            FB.toast('Không thể ghi nhận thanh toán', (rep && rep.message) || 'Vui lòng thử lại.', '', '');
            okBtn.disabled = false;
            return;
          }
          stopCountdown();
          order.status = 'awaiting_verification';
          try { sessionStorage.setItem('fb_order', JSON.stringify(order)); } catch (e) {}
          Cart.set([]);
          currentOrderCode = null;
          FB.closeModal('m-qr-pay');
          openWaitingRestaurantModal(order, transferContent);
        } catch (_) {
          FB.toast('Không kết nối được máy chủ', 'Vui lòng thử lại.', '', '');
          okBtn.disabled = false;
        }
      });
    }
  }

  function openWaitingRestaurantModal(order, transferNote) {
    FB.modal({
      id: 'm-qr-wait',
      icon: 'clock',
      tone: 'navy',
      title: 'Chờ nhà hàng xác nhận thanh toán',
      desc: `Hệ thống đã ghi nhận thông báo thanh toán cho đơn #${esc(order.code)}. Vui lòng chờ nhà hàng đối soát giao dịch.`,
      extra: `
        <div style="width:100%;display:flex;flex-direction:column;gap:10px;margin-top:4px">
          <div style="background:#f9f6f0;border:1px solid #e6dfd3;border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.6;text-align:left">
            <div class="between"><span class="c-gray">Mã đơn hàng</span><strong>#${esc(order.code)}</strong></div>
            <div class="between"><span class="c-gray">Số tiền</span><strong class="c-wine">${money(order.total)}</strong></div>
            <div class="between"><span class="c-gray">Nội dung / Mã CK</span><strong>${esc(transferNote)}</strong></div>
            <div class="between"><span class="c-gray">Trạng thái</span><strong style="color:#b45309">Chờ nhà hàng xác nhận tiền về</strong></div>
          </div>
          <p class="t-caption c-gray" style="margin:0;text-align:center">Bạn có thể đóng cửa sổ này hoặc chuyển sang trang theo dõi để xem trạng thái đơn hàng.</p>
        </div>`,
      actions: [
        { label: 'Đóng', style: 'outline', attr: 'data-close' },
        { label: 'Xem trạng thái đơn', style: 'wine', href: 'theo_doi_don_hang.html' },
      ],
    });
    FB.openModal('m-qr-wait');
  }

  async function submitOrder() {
    const address = pickup ? null : readAddress();
    const total = totals(), fee = pickup ? 0 : 25000;
    const rawPay = $('.pay.is-active').dataset.pay || 'Tiền mặt';
    const payMethod = mapPayMethod(rawPay);
    const order = {
      name: form.name.value.trim(), phone: form.phone.value.trim(), email: form.email.value.trim(),
      addr: pickup ? PICKUP_ADDR : address.full,
      address,
      deliveryArea: address ? address.deliveryArea : null,
      pickup, apt: form.apt.value.trim(), pay: rawPay,
      paid: false,
      total, items: data.items, sub: data.sub, fee, disc: data.sub + fee - total
    };
    const btn = $('#pay-btn'); if (btn) btn.disabled = true;
    try {
      let res;
      if (currentOrderCode) {
        res = await FB.api.changeOrderPayMethod(currentOrderCode, payMethod);
      } else {
        res = await FB.api.createOrder({
          items: data.items,
          isPickup: pickup,
          receiver: { name: order.name, phone: order.phone, email: order.email },
          address: address ? {
            street: address.street,
            provinceId: address.provinceId,
            deliveryAreaId: address.deliveryArea ? address.deliveryArea.id : null,
            wardId: address.wardId,
            apt: order.apt,
          } : null,
          orderNote: data.note || '',
          couponCode: data.coupon && !/^FB-/i.test(data.coupon) ? data.coupon : null,
          voucherCode: data.coupon && /^FB-/i.test(data.coupon) ? data.coupon : null,
          payMethod,
          idempotencyKey: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        });
      }
      if (!res.ok) {
        if (res.code === 'OUT_OF_DELIVERY_ZONE' && address) { outOfZone(address.full); return; }
        FB.toast('Không thể tạo đơn hàng', res.message || 'Vui lòng kiểm tra lại thông tin.', '', '');
        return;
      }
      currentOrderCode = res.order.code;
      order.code = res.order.code;
      order.placedAt = new Date(res.order.at).getTime();
      order.total = res.order.total;
      order.sub = res.order.subtotal;
      order.fee = res.order.shipFee;
      order.disc = res.order.discount;
      order.paid = Boolean(res.order.paid);
      order.status = res.order.status;
      order.paymentExpiresAt = res.order.paymentExpiresAt || new Date(Date.now() + 15 * 60 * 1000).toISOString();
    } catch (_) {
      FB.toast('Không kết nối được máy chủ', 'Vui lòng kiểm tra server Back-end trước khi đặt đơn.', '', '');
      return;
    } finally {
      if (btn) btn.disabled = false;
    }
    try { sessionStorage.setItem('fb_order', JSON.stringify(order)); } catch (e) {}
    if (address) {
      try { localStorage.setItem(SAVE_KEY, JSON.stringify({ street: address.street, provinceId: address.provinceId, areaId: address.deliveryArea ? address.deliveryArea.id : '', wardId: address.wardId, apt: order.apt })); } catch (e) {}
    }
    if (payMethod === 'cod') {
      Cart.set([]);
      currentOrderCode = null;
      FB.payProcessing(order.pay, order.total, () => { location.href = 'dat_hang_thanh_cong.html'; });
      return;
    }
    openPaymentModal(rawPay, payMethod, order);
  }

  form.addEventListener('submit', e => {
    e.preventDefault(); let n = 0;
    const name = form.name.value.trim(), phone = form.phone.value.trim(), email = form.email.value.trim();
    if (!name) { setErr('name', 'Vui lòng nhập họ tên'); n++; } else setErr('name');
    if (!FB.isPhone(phone)) { setErr('phone', 'Số điện thoại không hợp lệ'); n++; } else setErr('phone');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setErr('email', 'Email chưa đúng định dạng'); n++; } else setErr('email');
    const av = validateAddress(); n += av.n;
    const termsOk = form.terms.checked; $('#terms').classList.toggle('is-error', !termsOk); if (!termsOk) n++;
    $('#err-sum').classList.toggle('is-on', n > 0); $('#err-text').textContent = `Có ${n} thông tin cần kiểm tra lại trước khi thanh toán.`;
    if (n) { $('#err-sum').scrollIntoView({ behavior: 'smooth', block: 'center' }); if (av.first) av.first.focus({ preventScroll: true }); return; }
    renderShipTo();
    if (!pickup) { const a = readAddress(); if (isOutOfZone(a) || FB.demo === 'out-of-zone') { outOfZone(a.full); return; } }
    if (FB.demo === 'payment-failed') { payFailed(); return; }
    submitOrder();
  });
  form.terms.addEventListener('change', () => { $('#terms').classList.toggle('is-error', !form.terms.checked); $('#pay-btn').style.opacity = form.terms.checked ? '' : .45; });
});
