/* Liên hệ: chọn chi nhánh ↔ ghim bản đồ, chủ đề, kiểm tra form */
document.addEventListener('fb:ready', () => {
  const { $, $$, icon } = FB;
  const B = [
    {
      name: 'Fiabesco Lê Lợi',
      tag: 'Chi nhánh chính',
      addr: '68 Lê Lợi, P. Bến Nghé, Quận 1',
      phone: '0123 456 789',
      hours: '10:00 – 22:30',
      dist: '2,4 km',
      short: 'Lê Lợi · Q.1',
      lat: 10.7745,
      lng: 106.7011,
      mapQuery: '68 Lê Lợi, Bến Nghé, Quận 1, Thành phố Hồ Chí Minh'
    },
    {
      name: 'Fiabesco Thảo Điền',
      tag: 'Sân vườn',
      addr: '25 Xuân Thủy, P. Thảo Điền, TP. Thủ Đức',
      phone: '0123 456 790',
      hours: '10:00 – 22:00',
      dist: '6,8 km',
      short: 'Thảo Điền',
      lat: 10.8032,
      lng: 106.7318,
      mapQuery: '25 Xuân Thủy, Thảo Điền, Thủ Đức, Thành phố Hồ Chí Minh'
    },
    {
      name: 'Fiabesco Phú Mỹ Hưng',
      tag: 'Tiệc riêng',
      addr: '102 Tôn Dật Tiên, Quận 7',
      phone: '0123 456 791',
      hours: '10:30 – 22:00',
      dist: '9,1 km',
      short: 'Phú Mỹ Hưng',
      lat: 10.7289,
      lng: 106.7192,
      mapQuery: '102 Tôn Dật Tiên, Tân Phú, Quận 7, Thành phố Hồ Chí Minh'
    }
  ];

  const gmapEmbedUrl = q => `https://maps.google.com/maps?q=${encodeURIComponent(q)}&hl=vi&z=16&output=embed`;
  const gmapOpenUrl = q => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;

  $('#branch-list').innerHTML = B.map((b, i) => `<div class="branch${i ? '' : ' is-active'}" data-i="${i}" tabindex="0" role="button">
    <div class="between"><div class="branch__name"><h3>${b.name}</h3><span class="branch__tag">${b.tag}</span></div><span class="branch__dist">${b.dist}</span></div>
    <div class="branch__line">${icon('location-pin')}${b.addr}</div>
    <div class="row" style="gap:24px"><span class="branch__line">${icon('phone')}${b.phone}</span><span class="branch__line">${icon('clock')}${b.hours}</span></div>
    <a class="branch__dir" href="${gmapOpenUrl(b.mapQuery)}" target="_blank" rel="noopener">${icon('directions')}Chỉ đường</a></div>`).join('');

  $('#map-pills').innerHTML =
    B.map((b, i) => `<button type="button" class="map-pill${i ? '' : ' is-active'}" data-i="${i}" role="tab" aria-selected="${!i}">${icon('chef-hat')}<span>${b.short}</span></button>`).join('') +
    `<button type="button" class="map-pill map-pill--all" data-all>${icon('map')}<span>Cả 3 chi nhánh</span></button>`;

  const mapHost = $('#branch-gmap');
  const openBtn = $('#map-open');

  // Tạo SVG ghim giọt nước đỏ lớn giống Google Maps nhưng to & nổi bật hơn
  function makePinIcon(branch, active) {
    const w = active ? 62 : 44;
    const h = active ? 78 : 56;
    const fill = active ? '#E53935' : '#002842';
    const inner = active ? '#8E1313' : '#CCA661';
    return L.divIcon({
      className: 'fb-pin-wrap' + (active ? ' is-active' : ''),
      iconSize: [w, h],
      iconAnchor: [w / 2, h],
      popupAnchor: [0, -(h - 6)],
      html: `
        <div class="fb-pin${active ? ' is-active' : ''}">
          ${active ? '<span class="fb-pin__pulse" aria-hidden="true"></span>' : ''}
          <svg class="fb-pin__svg" viewBox="0 0 64 80" width="${w}" height="${h}" aria-hidden="true">
            <path d="M32 3C16.5 3 4 15.5 4 31c0 20.4 24.4 43.2 26.8 45.4a1.8 1.8 0 0 0 2.4 0C35.6 74.2 60 51.4 60 31 60 15.5 47.5 3 32 3Z" fill="${fill}" stroke="#FFFFFF" stroke-width="3.5"/>
            <circle cx="32" cy="30" r="11" fill="${inner}"/>
          </svg>
          <span class="fb-pin__label">${branch.short}</span>
        </div>`
    });
  }

  let map = null;
  const markers = [];

  if (window.L && mapHost) {
    map = L.map(mapHost, {
      center: [B[0].lat, B[0].lng],
      zoom: 16,
      zoomControl: true,
      scrollWheelZoom: false
    });

    // Dùng tile Google Maps tiếng Việt (có dự phòng OpenStreetMap nếu tile lỗi)
    const googleTiles = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}&hl=vi', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Maps'
    }).addTo(map);

    let fallbackUsed = false;
    googleTiles.on('tileerror', () => {
      if (fallbackUsed) return;
      fallbackUsed = true;
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      }).addTo(map);
    });

    B.forEach((b, i) => {
      const m = L.marker([b.lat, b.lng], {
        icon: makePinIcon(b, i === 0),
        zIndexOffset: i === 0 ? 500 : 100
      }).addTo(map);

      m.bindPopup(`
        <div class="fb-map-pop">
          <strong>${b.name}</strong>
          <p>${b.addr}</p>
          <small>${b.hours} · ${b.phone}</small>
          <a href="${gmapOpenUrl(b.mapQuery)}" target="_blank" rel="noopener">Chỉ đường trên Google Maps →</a>
        </div>
      `);

      m.on('click', () => select(i, { openPopup: true }));
      markers.push(m);
    });
  }

  const select = (i, opts = {}) => {
    const b = B[i] || B[0];
    $$('.branch').forEach(x => x.classList.toggle('is-active', +x.dataset.i === i));
    $$('.map-pill[data-i]').forEach(x => {
      const on = +x.dataset.i === i;
      x.classList.toggle('is-active', on);
      x.setAttribute('aria-selected', on);
    });
    const allBtn = $('.map-pill--all');
    if (allBtn) allBtn.classList.remove('is-active');

    if (map && markers.length) {
      markers.forEach((m, idx) => {
        m.setIcon(makePinIcon(B[idx], idx === i));
        m.setZIndexOffset(idx === i ? 500 : 100);
      });
      if (opts.instant) {
        map.setView([b.lat, b.lng], 16);
      } else {
        map.flyTo([b.lat, b.lng], 16, { duration: 0.7 });
      }
      if (opts.openPopup) markers[i].openPopup();
    } else if (mapHost) {
      mapHost.innerHTML = `<iframe src="${gmapEmbedUrl(b.mapQuery)}" title="Bản đồ Google Maps – ${b.name}" loading="lazy" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>`;
    }

    if (openBtn) openBtn.href = gmapOpenUrl(b.mapQuery);
    const sel = $('select[name=branch]');
    if (sel) sel.selectedIndex = i;
  };

  $$('.branch').forEach(b => {
    b.addEventListener('click', e => { if (!e.target.closest('a')) select(+b.dataset.i); });
    b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(+b.dataset.i); } });
  });
  $$('.map-pill[data-i]').forEach(p => p.addEventListener('click', () => select(+p.dataset.i)));
  const allBtn = $('.map-pill--all');
  if (allBtn) {
    allBtn.addEventListener('click', () => {
      if (!map || !markers.length) return;
      $$('.map-pill[data-i]').forEach(x => { x.classList.remove('is-active'); x.setAttribute('aria-selected', 'false'); });
      allBtn.classList.add('is-active');
      map.closePopup();
      map.fitBounds(L.latLngBounds(B.map(b => [b.lat, b.lng])), { padding: [70, 70] });
    });
  }
  const branchSelect = $('select[name=branch]');
  if (branchSelect) branchSelect.addEventListener('change', () => select(branchSelect.selectedIndex));
  select(0, { instant: true });

  $$('#topics .chip').forEach(c => c.addEventListener('click', () => $$('#topics .chip').forEach(x => x.classList.toggle('is-active', x === c))));
  if (location.hash === '#tuyen-dung') $$('#topics .chip')[2].click();

  const form = $('#contact-form');
  // Nhận dữ liệu đặt bàn nhanh từ trang chủ, điền sẵn để khách tiếp tục.
  const q = new URLSearchParams(location.search);
  const input = key => form.elements.namedItem(key);
  if (q.has('phone')) input('phone').value = q.get('phone') || '';
  if (q.has('date') || q.has('time') || q.has('guests')) {
    const details = [q.get('date') && 'Ngày: ' + q.get('date'),
      q.get('time') && 'Giờ: ' + q.get('time'),
      q.get('guests') && 'Số khách: ' + q.get('guests')].filter(Boolean).join(' · ');
    input('msg').value = 'Tôi muốn liên hệ đặt bàn. ' + details;
  }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const v = { name: input('name').value.trim() !== '', phone: FB.isPhone(input('phone').value), email: !input('email').value.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input('email').value.trim()), msg: input('msg').value.trim() !== '' };
    $$('[data-req]', form).forEach(f => f.classList.toggle('is-error', !v[f.dataset.req]));
    if (Object.values(v).every(Boolean)) {
      const topic = $('#topics .chip.is-active')?.textContent.trim() || '';
      const branchIds = ['le-loi', 'thao-dien', 'phu-my-hung'];
      const branchId = branchIds[$('select[name=branch]')?.selectedIndex || 0] || 'le-loi';
      try {
        await FB.api.sendContact({ sourcePage: 'lien_he', branchId, topic, name: input('name').value.trim(), phone: input('phone').value.trim(), email: input('email').value.trim(), msg: input('msg').value.trim() });
      } catch (_) {}
      FB.modal({ id: 'm-sent', icon: 'check', tone: 'green', title: 'Đã gửi liên hệ thành công', desc: 'Cảm ơn bạn đã liên hệ Fiabesco Palace. Đội ngũ nhà hàng sẽ phản hồi sớm nhất.', actions: [{ label: 'Đóng', style: 'navy' }] });
      FB.openModal('m-sent'); form.reset();
    }
  });
});
