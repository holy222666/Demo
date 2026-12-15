/* Giỏ hàng: chọn món, số lượng, mã ưu đãi (E09), đơn tối thiểu (E12), giỏ trống (E07) */
document.addEventListener('fb:ready', () => {
  const { $, $$, icon, money, vnd, Cart } = FB;
  const MIN_ORDER = 150000, SHIP_FEE = 25000;
  let off = new Set();               // món bỏ chọn (theo index)
  let mode = 'ship';
  let coupon = 'FREESHIP';           // thiết kế: mã FREESHIP đang được áp dụng

  if (FB.demo === 'empty') Cart.set([]);
  if (FB.demo === 'min-order') Cart.set([{ id: 'risotto-kem', qty: 1, opt: 'Phần tiêu chuẩn', unit: 89000 }]);

  $('#upsell').innerHTML = [['bruschetta', 'Bánh mì Bruschetta'], ['caprese', 'Salad Caprese'], ['minestrone', 'Súp Minestrone']].map(([id, n]) => {
    const d = FB_DATA.byId(id); return `<div class="up"><img src="${d.img}" alt=""><div class="stack"><strong style="font:600 15px/1.4 var(--f-sans)">${n}</strong><span style="font:400 16px/1.2 var(--f-price)" class="c-wine">${money(d.price)}</span></div><button data-up="${id}" aria-label="Thêm ${n}">${icon('plus')}</button></div>`;
  }).join('');
  $('#loved').innerHTML = ['burrata', 'lasagna', 'bolognese', 'risotto-kem'].map(id => FB.dishCard(FB_DATA.byId(id), { tag: '' })).join('');

  const COUPON_RULES = {
    FREESHIP: { minOrder: 300000, channel: 'ship' },
    FIAB20: { minOrder: 300000, channel: 'all' },
  };
  function validateCoupon(code, sub, curMode) {
    if (!code) return { valid: false, reason: '' };
    const c = FB_DATA.coupons[code];
    if (!c) return { valid: false, reason: `Mã ${code} không tồn tại hoặc không áp dụng cho đơn này. Xem mã còn hiệu lực trong mục <a href="khuyen_mai.html">Khuyến mãi</a>.` };
    if (c.expired) return { valid: false, reason: `Mã ${code} đã hết hạn ngày ${c.expiredAt}. Xem mã còn hiệu lực trong mục <a href="khuyen_mai.html">Khuyến mãi</a>.` };
    const rule = COUPON_RULES[code] || {};
    const minOrder = c.minOrder || rule.minOrder || 0;
    const channel = c.channel || rule.channel || 'all';
    if (channel === 'ship' && curMode !== 'ship') {
      return { valid: false, reason: `Mã ${code} chỉ áp dụng cho đơn giao hàng.` };
    }
    if (minOrder > 0 && sub < minOrder) {
      return { valid: false, reason: `Mã ${code} chỉ áp dụng cho đơn từ ${vnd(minOrder)}đ (thiếu ${vnd(minOrder - sub)}đ).` };
    }
    return { valid: true, couponObj: c };
  }

  function calc() {
    const items = Cart.get(); const sel = items.filter((_, i) => !off.has(i));
    const sub = sel.reduce((s, i) => s + i.qty * i.unit, 0); const portions = sel.reduce((s, i) => s + i.qty, 0);
    const fee = mode === 'ship' ? SHIP_FEE : 0;
    const check = validateCoupon(coupon, sub, mode);
    const activeCoupon = check.valid ? coupon : null;
    const c = check.valid ? check.couponObj : null;
    let disc = 0;
    if (c) { if (c.type === 'ship') disc = fee; else if (c.type === 'percent') disc = Math.round(sub * c.value / 100); else if (c.type === 'fixed') disc = Math.min(c.value, sub); }
    return { items, sel, sub, portions, fee, disc, activeCoupon, total: Math.max(0, sub + fee - disc) };
  }

  function render() {
    const r = calc(); const empty = r.items.length === 0;
    $('#cart-full').hidden = empty; $('#cart-head').hidden = empty; $('#cart-empty').hidden = !empty;
    if (empty) { FB.initReveal(); return; }
    $('#items').innerHTML = r.items.map((it, i) => {
      const d = FB_DATA.byId(it.id) || {};
      return `<div class="cart-item${off.has(i) ? ' is-off' : ''}" data-i="${i}">
        <label class="checkbox"><input type="checkbox" ${off.has(i) ? '' : 'checked'} data-sel="${i}"><span class="checkbox__box">${icon('check')}</span></label>
        <img class="cart-item__img" src="${d.img}" alt="">
        <div class="cart-item__info"><strong class="t-title">${d.name}</strong><span class="t-body-s c-gray">${it.opt}</span>
          ${it.combo ? '' : `<a class="cart-item__edit" href="chi_tiet_mon.html?id=${it.id}">${icon('edit')}Sửa lựa chọn</a>`}</div>
        <div class="stepper stepper--sm"><button data-dec="${i}" aria-label="Giảm">${icon('minus')}</button><output>${it.qty}</output><button data-inc="${i}" aria-label="Tăng">${icon('plus')}</button></div>
        <div class="cart-item__price"><span class="t-price c-wine">${money(it.qty * it.unit)}</span>${it.qty > 1 ? `<span class="t-caption c-gray">${vnd(it.unit)} / phần</span>` : ''}</div>
        <button class="cart-item__del" data-del="${i}" aria-label="Xóa món">${icon('trash')}</button></div>`;
    }).join('');
    $('#all').checked = off.size === 0;
    $('#all-label').textContent = `Chọn tất cả (${r.items.length} món)`;
    $('#sub-label').textContent = `Tạm tính (${r.portions} phần)`;
    $('#sub').textContent = money(r.sub);
    $('#fee').textContent = money(r.fee);
    $('#disc').textContent = (r.disc ? '−' : '') + money(r.disc);
    $('#total').textContent = money(r.total);
    $('#points').textContent = `Bạn sẽ nhận +${Math.round(r.total / 10000)} điểm thành viên`;
    // E12 – chưa đạt giá trị đơn tối thiểu (chỉ áp dụng giao hàng)
    const lack = mode === 'ship' && r.sub < MIN_ORDER && r.sel.length > 0;
    $('#min-alert').hidden = !lack;
    if (lack) { $('#min-text').textContent = `Thêm ${vnd(MIN_ORDER - r.sub)}đ để đạt đơn giao hàng tối thiểu ${vnd(MIN_ORDER)}đ`; $('#min-bar').style.width = (r.sub / MIN_ORDER * 100) + '%'; }
    $('#go').classList.toggle('is-disabled', lack || r.sel.length === 0);
    showCoupon(r.activeCoupon);
    try { sessionStorage.setItem('fb_checkout', JSON.stringify({ items: r.sel, sub: r.sub, fee: r.fee, disc: r.disc, total: r.total, mode, coupon: r.activeCoupon, note: $('#note').value })); } catch (e) {}
  }
  window.FB_CART_RENDER = render;
  document.addEventListener('cart:change', () => render());

  $('#items').addEventListener('click', e => {
    const items = Cart.get(); const t = e.target.closest('[data-inc],[data-dec],[data-del]'); if (!t) return;
    if (t.dataset.inc) items[+t.dataset.inc].qty++;
    if (t.dataset.dec) { const i = +t.dataset.dec; items[i].qty = Math.max(1, items[i].qty - 1); }
    if (t.dataset.del) { items.splice(+t.dataset.del, 1); off = new Set(); }
    Cart.set(items); render();
  });
  $('#items').addEventListener('change', e => { const i = e.target.dataset.sel; if (i === undefined) return; e.target.checked ? off.delete(+i) : off.add(+i); render(); });
  $('#all').addEventListener('change', e => { off = e.target.checked ? new Set() : new Set(Cart.get().map((_, i) => i)); render(); });
  $('#del-sel').addEventListener('click', () => { const keep = Cart.get().filter((_, i) => off.has(i)); off = new Set(); Cart.set(keep); render(); });
  $('#upsell').addEventListener('click', e => { const b = e.target.closest('[data-up]'); if (!b) return; Cart.add(b.dataset.up); render(); FB.toast('Đã thêm vào giỏ hàng', FB_DATA.byId(b.dataset.up).name, '', '', 'navy'); });
  $$('#mode button').forEach(b => b.addEventListener('click', () => { $$('#mode button').forEach(x => x.classList.toggle('is-active', x === b)); mode = b.dataset.mode; render(); }));
  $('#note').addEventListener('input', render);

  // Mã ưu đãi (E09) — kiểm tra thật qua /api/khuyen-mai/kiem-tra (fallback cục bộ nếu mất mạng)
  let serverCoupon = null;
  function showCoupon(activeCode = calc().activeCoupon) {
    $('#coupon-ok').hidden = !activeCode; $('#coupon-err').hidden = true; $('#coupon').classList.remove('is-error');
    if (activeCode) {
      const lbl = (serverCoupon && serverCoupon.code === activeCode && serverCoupon.label) ||
        (FB_DATA.coupons[activeCode] && FB_DATA.coupons[activeCode].label) || activeCode;
      $('#coupon-label').textContent = lbl;
    }
  }
  $('#coupon').addEventListener('submit', async e => {
    e.preventDefault(); const code = e.target.code.value.trim().toUpperCase(); if (!code) return;
    const r = calc();
    try {
      if (FB.api && typeof FB.api.checkCoupon === 'function') {
        const res = await FB.api.checkCoupon({ code, subtotal: r.sub, mode });
        if (res && res.ok) {
          serverCoupon = { code, label: res.label || code, type: res.type, value: res.value, minOrder: 0, channel: mode };
          FB_DATA.coupons[code] = FB_DATA.coupons[code] || serverCoupon;
          coupon = code; e.target.code.value = ''; render(); return;
        }
        if (res && res.ok === false) {
          coupon = null; serverCoupon = null;
          render();
          $('#coupon-ok').hidden = true; $('#coupon').classList.add('is-error'); $('#coupon-err').hidden = false;
          $('#coupon-msg').innerHTML = res.message || `Mã ${code} không hợp lệ hoặc không áp dụng cho đơn này.`;
          return;
        }
      }
    } catch (_) {}
    const check = validateCoupon(code, r.sub, mode);
    if (check.valid) { coupon = code; e.target.code.value = ''; render(); return; }
    coupon = null; serverCoupon = null;
    render();
    $('#coupon-ok').hidden = true; $('#coupon').classList.add('is-error'); $('#coupon-err').hidden = false;
    $('#coupon-msg').innerHTML = check.reason;
  });
  $('#coupon-rm').addEventListener('click', () => { coupon = null; serverCoupon = null; showCoupon(); render(); });
  showCoupon(); render();
  // E09 theo thiết kế: mã FREESHIP đang áp dụng đã hết hạn
  if (FB.demo === 'coupon-expired') {
    FB_DATA.coupons.FREESHIP = { ...FB_DATA.coupons.FREESHIP, expired: true, expiredAt: '20/11/2026' };
    $('#coupon').code.value = 'FREESHIP'; $('#coupon').requestSubmit();
  }
});
