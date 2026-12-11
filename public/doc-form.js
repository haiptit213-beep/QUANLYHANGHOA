// Form lập phiếu nhập/xuất: chọn hàng, nhập/quét serial, tính tiền
(function () {
  const root = document.getElementById('doc-form');
  if (!root) return;
  const TYPE = root.dataset.type;
  const $ = id => document.getElementById(id);
  const fmt = n => Number(n || 0).toLocaleString('vi-VN');
  const num = v => parseInt(String(v || '').replace(/[^\d-]/g, ''), 10) || 0;
  let products = [];
  let byLabel = new Map();
  let activeRow = null;

  const label = p => `${p.sku} - ${p.name}`;

  async function getJSON(url, opts) {
    const r = await fetch(url, Object.assign({ headers: { accept: 'application/json', 'content-type': 'application/json' } }, opts));
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Lỗi ' + r.status);
    return data;
  }

  async function loadPartners(selectId) {
    const list = await getJSON('/api/partners?type=' + (TYPE === 'NHAP' ? 'supplier' : 'customer'));
    const sel = $('partner');
    sel.innerHTML = '<option value="">-- chọn --</option>' + list.map(p =>
      `<option value="${p.id}">${esc(p.name)}${p.phone ? ' - ' + esc(p.phone) : ''} (${esc(p.code)})</option>`).join('');
    if (selectId) sel.value = selectId;
  }

  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function serialList(tr) { return tr.querySelector('.serials').value.split(/[\n,;\t]+/).map(s => s.trim()).filter(Boolean); }

  function addLine(product) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><input class="prod" list="product-list" placeholder="Gõ mã hoặc tên hàng..."><div class="hint muted"></div></td>
      <td><input class="qty" type="number" min="1" value="1"></td>
      <td><input class="price money" value="0"></td>
      <td class="r amount">0</td>
      <td><textarea class="serials" rows="2" placeholder="Không quản lý serial" disabled></textarea><div class="serial-count muted"></div></td>
      <td><button type="button" class="link red del" title="Xóa dòng">✕</button></td>`;
    $('lines').appendChild(tr);
    tr.addEventListener('focusin', () => { activeRow = tr; });
    tr.querySelector('.prod').addEventListener('change', () => setProduct(tr, byLabel.get(tr.querySelector('.prod').value)));
    tr.querySelector('.qty').addEventListener('input', recalc);
    tr.querySelector('.price').addEventListener('input', recalc);
    tr.querySelector('.serials').addEventListener('input', () => syncQty(tr));
    tr.querySelector('.del').addEventListener('click', () => { tr.remove(); recalc(); });
    if (product) setProduct(tr, product);
    activeRow = tr;
    return tr;
  }

  function setProduct(tr, p) {
    tr.product = p || null;
    const ser = tr.querySelector('.serials');
    const hint = tr.querySelector('.hint');
    if (!p) { hint.textContent = tr.querySelector('.prod').value ? 'Không tìm thấy hàng này' : ''; recalc(); return; }
    tr.querySelector('.prod').value = label(p);
    tr.querySelector('.price').value = fmt(TYPE === 'NHAP' ? p.cost_price : p.sale_price);
    hint.textContent = `Tồn: ${p.stock} ${p.unit}`;
    ser.disabled = !p.track_serial;
    ser.placeholder = p.track_serial ? 'Quét hoặc gõ serial, mỗi dòng 1 serial' : 'Không quản lý serial';
    tr.querySelector('.qty').readOnly = !!p.track_serial;
    syncQty(tr);
  }

  function syncQty(tr) {
    if (tr.product && tr.product.track_serial) {
      const n = serialList(tr).length;
      tr.querySelector('.qty').value = n;
      tr.querySelector('.serial-count').textContent = n + ' serial';
    }
    recalc();
  }

  function recalc() {
    let total = 0;
    for (const tr of $('lines').children) {
      const amt = num(tr.querySelector('.qty').value) * num(tr.querySelector('.price').value);
      tr.querySelector('.amount').textContent = fmt(amt);
      total += amt;
    }
    $('total').textContent = fmt(total);
    $('debt').textContent = fmt(total - num($('paid').value));
  }

  // Định dạng ô tiền khi rời ô
  root.addEventListener('focusout', e => { if (e.target.classList.contains('money')) { e.target.value = fmt(num(e.target.value)); recalc(); } });

  function appendSerial(tr, s) {
    const ta = tr.querySelector('.serials');
    if (serialList(tr).some(x => x.toUpperCase() === s.toUpperCase())) return flash(`Serial ${s} đã có trong dòng này`);
    ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + s;
    syncQty(tr);
  }

  async function onScan(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const s = $('scan').value.trim();
    if (!s) return;
    $('scan').value = '';
    if (TYPE === 'XUAT') {
      try {
        const found = await getJSON('/api/serials?q=' + encodeURIComponent(s));
        if (!found.length) return flash(`Serial ${s} không có trong kho`);
        const p = products.find(x => x.id === found[0].product_id);
        let tr = [...$('lines').children].find(r => r.product && r.product.id === p.id);
        if (!tr) {
          tr = [...$('lines').children].find(r => !r.product) || addLine();
          setProduct(tr, p);
        }
        appendSerial(tr, found[0].serial);
      } catch (err) { flash(err.message); }
    } else {
      const tr = activeRow && activeRow.product && activeRow.product.track_serial ? activeRow
        : [...$('lines').children].reverse().find(r => r.product && r.product.track_serial);
      if (!tr) return flash('Hãy chọn hàng hóa (loại có serial) trước khi quét');
      appendSerial(tr, s);
    }
  }

  function flash(msg) {
    const el = $('form-error');
    el.textContent = msg;
    el.hidden = !msg;
    if (msg) el.scrollIntoView({ block: 'nearest' });
  }

  async function save() {
    flash('');
    const items = [...$('lines').children].filter(tr => tr.product).map(tr => ({
      product_id: tr.product.id, qty: num(tr.querySelector('.qty').value), price: num(tr.querySelector('.price').value), serials: serialList(tr),
    }));
    if (!$('partner').value) return flash(TYPE === 'NHAP' ? 'Chưa chọn nhà cung cấp' : 'Chưa chọn khách hàng');
    if (!items.length) return flash('Phiếu chưa có hàng hóa');
    const btn = $('save');
    btn.disabled = true;
    try {
      const res = await getJSON('/docs', { method: 'POST', body: JSON.stringify({
        type: TYPE, partner_id: $('partner').value, doc_date: $('doc_date').value, note: $('note').value,
        paid: num($('paid').value), method: $('method').value, items,
      }) });
      location.href = '/docs/' + res.id;
    } catch (err) {
      flash(err.message);
      btn.disabled = false;
    }
  }

  async function addPartner() {
    const name = prompt(TYPE === 'NHAP' ? 'Tên nhà cung cấp mới:' : 'Tên khách hàng mới:');
    if (!name) return;
    const phone = prompt('Số điện thoại (có thể bỏ trống):') || '';
    try {
      const p = await getJSON('/api/partners', { method: 'POST', body: JSON.stringify({ type: TYPE === 'NHAP' ? 'supplier' : 'customer', name, phone }) });
      await loadPartners(p.id);
    } catch (err) { flash(err.message); }
  }

  async function init() {
    products = await getJSON('/api/products');
    byLabel = new Map(products.map(p => [label(p), p]));
    const dl = document.createElement('datalist');
    dl.id = 'product-list';
    dl.innerHTML = products.map(p => `<option value="${esc(label(p))}">Tồn ${p.stock}</option>`).join('');
    document.body.appendChild(dl);
    await loadPartners();
    addLine();
    $('add-line').onclick = () => addLine().querySelector('.prod').focus();
    $('paid').addEventListener('input', recalc);
    $('scan').addEventListener('keydown', onScan);
    $('save').onclick = save;
    if ($('add-partner')) $('add-partner').onclick = addPartner;
  }
  init().catch(err => flash('Không tải được dữ liệu: ' + err.message));
})();
