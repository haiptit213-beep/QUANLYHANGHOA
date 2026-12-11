import { Hono } from 'hono';
import { layout, html, raw, money, vnDate, options, pager, badge, STATUS_DOC, STATUS_SERIAL } from '../views/layout.js';
import { perm, can, PERMISSIONS } from '../lib/auth.js';
import { int, str, today, isDate, toCsv, BizError } from '../lib/util.js';
import { createStockDoc, cancelStockDoc } from '../lib/services.js';
import { errorPage } from '../views/layout.js';

const r = new Hono();
const PAGE = 50;
const TYPE_LABEL = { NHAP: 'Phiếu nhập', XUAT: 'Phiếu xuất' };

// ================= TỒN KHO =================
r.get('/stock', perm('stock.view'), async c => {
  const db = c.env.DB;
  const q = str(c.req.query('q'));
  const cat = int(c.req.query('cat'));
  const only = c.req.query('only');
  const where = ['p.active=1'];
  const args = [];
  if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  if (cat) { where.push('p.category_id=?'); args.push(cat); }
  if (only === 'low') where.push('p.min_stock > 0 AND p.stock <= p.min_stock');
  if (only === 'instock') where.push('p.stock > 0');
  const [{ results: cats }, { results: rows }] = await db.batch([
    db.prepare('SELECT * FROM categories ORDER BY name'),
    db.prepare(`SELECT p.*, c.name cat FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${where.join(' AND ')} ORDER BY c.name, p.name`).bind(...args),
  ]);
  const showCost = can(c.get('user'), 'reports');
  if (c.req.query('csv')) {
    const csv = toCsv(['Mã', 'Tên hàng', 'Nhóm', 'ĐVT', 'Tồn', 'Tồn tối thiểu', ...(showCost ? ['Giá vốn', 'Giá trị'] : [])],
      rows.map(p => [p.sku, p.name, p.cat, p.unit, p.stock, p.min_stock, ...(showCost ? [p.cost_price, p.stock * p.cost_price] : [])]));
    return c.body(csv, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="ton-kho-${today()}.csv"` });
  }
  const totalQty = rows.reduce((s, p) => s + p.stock, 0);
  const totalVal = rows.reduce((s, p) => s + p.stock * p.cost_price, 0);
  const url = new URL(c.req.url); url.searchParams.set('csv', '1');
  return c.html(layout(c, 'Tồn kho', html`
<div class="toolbar">
  <form class="filters"><input name="q" value="${q}" placeholder="Tìm mã, tên...">
    <select name="cat"><option value="">Tất cả nhóm</option>${options(cats, cat)}</select>
    <select name="only"><option value="">Tất cả</option><option value="instock" ${only === 'instock' ? 'selected' : ''}>Còn hàng</option><option value="low" ${only === 'low' ? 'selected' : ''}>Sắp hết</option></select>
    <button class="btn">Lọc</button></form>
  <a class="btn" href="${url.pathname + url.search}">Xuất Excel (CSV)</a>
</div>
<div class="card"><table>
  <tr><th>Mã</th><th>Tên hàng</th><th>Nhóm</th><th>ĐVT</th><th class="r">Tồn</th><th class="r">Tối thiểu</th>${showCost ? html`<th class="r">Giá vốn</th><th class="r">Giá trị</th>` : ''}<th></th></tr>
  ${rows.map(p => html`<tr><td>${p.sku}</td><td>${p.name}</td><td>${p.cat || ''}</td><td>${p.unit}</td>
    <td class="r ${p.min_stock && p.stock <= p.min_stock ? 'red' : ''}"><b>${p.stock}</b></td><td class="r">${p.min_stock}</td>
    ${showCost ? html`<td class="r">${money(p.cost_price)}</td><td class="r">${money(p.stock * p.cost_price)}</td>` : ''}
    <td>${p.track_serial && p.stock ? html`<a href="/serials?product_id=${p.id}&status=in_stock">Xem serial</a>` : ''}</td></tr>`)}
  <tr class="total"><td colspan="4">Tổng cộng</td><td class="r">${money(totalQty)}</td><td></td>${showCost ? html`<td></td><td class="r">${money(totalVal)}</td>` : ''}<td></td></tr>
</table></div>`));
});

// ================= DANH SÁCH PHIẾU =================
r.get('/docs', perm('stock.view'), async c => {
  const db = c.env.DB;
  const type = ['NHAP', 'XUAT'].includes(c.req.query('type')) ? c.req.query('type') : '';
  const q = str(c.req.query('q'));
  const from = isDate(c.req.query('from')) ? c.req.query('from') : '';
  const to = isDate(c.req.query('to')) ? c.req.query('to') : '';
  const page = Math.max(1, int(c.req.query('page'), 1));
  const where = ['1=1'], args = [];
  if (type) { where.push('d.type=?'); args.push(type); }
  if (q) { where.push('(d.code LIKE ? OR p.name LIKE ? OR d.note LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (from) { where.push('d.doc_date>=?'); args.push(from); }
  if (to) { where.push('d.doc_date<=?'); args.push(to); }
  const w = where.join(' AND ');
  const [{ results: rows }, { results: [cnt] }] = await db.batch([
    db.prepare(`SELECT d.*, p.name partner, u.full_name creator FROM stock_docs d JOIN partners p ON p.id=d.partner_id LEFT JOIN users u ON u.id=d.created_by
      WHERE ${w} ORDER BY d.doc_date DESC, d.id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).bind(...args),
    db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN d.status='active' THEN d.total END),0) s FROM stock_docs d JOIN partners p ON p.id=d.partner_id WHERE ${w}`).bind(...args),
  ]);
  const user = c.get('user');
  return c.html(layout(c, 'Danh sách phiếu nhập / xuất', html`
<div class="toolbar">
  <form class="filters">
    <select name="type"><option value="">Tất cả loại</option><option value="NHAP" ${type === 'NHAP' ? 'selected' : ''}>Phiếu nhập</option><option value="XUAT" ${type === 'XUAT' ? 'selected' : ''}>Phiếu xuất</option></select>
    <input type="date" name="from" value="${from}"> <input type="date" name="to" value="${to}">
    <input name="q" value="${q}" placeholder="Mã phiếu, đối tác..."><button class="btn">Lọc</button></form>
  <div>${can(user, 'import') ? html`<a class="btn" href="/docs/new?type=NHAP">+ Phiếu nhập</a> ` : ''}${can(user, 'export') ? html`<a class="btn primary" href="/docs/new?type=XUAT">+ Phiếu xuất</a>` : ''}</div>
</div>
<div class="card"><table>
  <tr><th>Mã phiếu</th><th>Loại</th><th>Ngày</th><th>Đối tác</th><th class="r">Tổng tiền</th><th>Người lập</th><th>Trạng thái</th></tr>
  ${rows.map(d => html`<tr class="${d.status === 'cancelled' ? 'cancelled' : ''}"><td><a href="/docs/${d.id}">${d.code}</a></td><td>${TYPE_LABEL[d.type]}</td>
    <td>${vnDate(d.doc_date)}</td><td>${d.partner}</td><td class="r">${money(d.total)}</td><td>${d.creator || ''}</td><td>${badge(STATUS_DOC[d.status], d.status)}</td></tr>`)}
  <tr class="total"><td colspan="4">Tổng (phiếu hiệu lực)</td><td class="r">${money(cnt.s)}</td><td colspan="2"></td></tr>
</table>${pager(c, page, cnt.n, PAGE)}</div>`));
});

// ================= LẬP PHIẾU =================
r.get('/docs/new', perm(), async c => {
  const type = c.req.query('type') === 'NHAP' ? 'NHAP' : 'XUAT';
  const need = type === 'NHAP' ? 'import' : 'export';
  if (!can(c.get('user'), need)) return c.html(errorPage(c, 'Không có quyền', 'Tài khoản của bạn không có quyền: ' + PERMISSIONS[need]), 403);
  const canAddPartner = can(c.get('user'), 'partners.edit');
  return c.html(layout(c, type === 'NHAP' ? 'Lập phiếu nhập kho' : 'Lập phiếu xuất kho (bán hàng)', html`
<div id="doc-form" class="card" data-type="${type}" data-today="${today()}" data-add-partner="${canAddPartner ? 1 : 0}">
  <div class="form-grid">
    <label>${type === 'NHAP' ? 'Nhà cung cấp' : 'Khách hàng'} *
      <div class="row"><select id="partner" required></select>${canAddPartner ? html`<button type="button" class="btn" id="add-partner">+ Mới</button>` : ''}</div></label>
    <label>Ngày chứng từ<input type="date" id="doc_date" value="${today()}"></label>
    <label class="full">Ghi chú<input id="note" maxlength="500"></label>
  </div>
  <h3>Hàng hóa</h3>
  <div class="row scan">
    <input id="scan" placeholder="${type === 'NHAP' ? 'Quét/nhập serial rồi Enter để thêm vào dòng đang chọn' : 'Quét serial để tự thêm hàng vào phiếu'}">
  </div>
  <table class="lines"><thead><tr><th style="width:32%">Hàng hóa</th><th style="width:9%">SL</th><th style="width:14%">Đơn giá</th><th style="width:14%" class="r">Thành tiền</th><th>Serial (mỗi dòng 1 serial)</th><th></th></tr></thead>
    <tbody id="lines"></tbody></table>
  <button type="button" class="btn" id="add-line">+ Thêm dòng</button>
  <div class="doc-summary">
    <div>Tổng tiền: <b id="total">0</b> ₫</div>
    <label>${type === 'NHAP' ? 'Đã trả nhà cung cấp' : 'Khách đã trả'}<input id="paid" class="money" value="0"></label>
    <label>Hình thức<select id="method"><option>Tiền mặt</option><option>Chuyển khoản</option><option>Thẻ</option></select></label>
    <div>Còn nợ: <b id="debt">0</b> ₫</div>
  </div>
  <div id="form-error" class="alert error" hidden></div>
  <button class="btn primary big" id="save">Lưu phiếu</button>
</div>`, { scripts: html`<script src="/doc-form.js"></script>` }));
});

r.post('/docs', perm(), async c => {
  const data = await c.req.json();
  const need = data.type === 'NHAP' ? 'import' : 'export';
  if (!can(c.get('user'), need)) return c.json({ error: 'Không có quyền ' + PERMISSIONS[need] }, 403);
  const id = await createStockDoc(c.env.DB, data, c.get('user'));
  c.flash('success', 'Đã lưu phiếu');
  return c.json({ id });
});

// ================= CHI TIẾT PHIẾU =================
async function loadDoc(db, id) {
  const doc = await db.prepare(`SELECT d.*, p.name partner, p.code partner_code, p.phone, p.address, u.full_name creator
    FROM stock_docs d JOIN partners p ON p.id=d.partner_id LEFT JOIN users u ON u.id=d.created_by WHERE d.id=?`).bind(id).first();
  if (!doc) return null;
  const [{ results: items }, { results: serials }, { results: pays }] = await db.batch([
    db.prepare('SELECT i.*, p.sku, p.name, p.unit, p.warranty_months FROM stock_doc_items i JOIN products p ON p.id=i.product_id WHERE doc_id=? ORDER BY line_no').bind(id),
    db.prepare('SELECT ds.item_id, s.serial, s.id FROM doc_item_serials ds JOIN serials s ON s.id=ds.serial_id JOIN stock_doc_items i ON i.id=ds.item_id WHERE i.doc_id=? ORDER BY s.serial').bind(id),
    db.prepare("SELECT * FROM payments WHERE doc_id=? AND status='active'").bind(id),
  ]);
  for (const it of items) it.serials = serials.filter(s => s.item_id === it.id);
  doc.items = items;
  doc.pays = pays;
  doc.paid = pays.reduce((s, p) => s + p.amount, 0);
  return doc;
}

r.get('/docs/:id', perm('stock.view'), async c => {
  const doc = await loadDoc(c.env.DB, int(c.req.param('id')));
  if (!doc) return c.notFound();
  const user = c.get('user');
  return c.html(layout(c, `${TYPE_LABEL[doc.type]} ${doc.code}`, html`
<div class="toolbar">
  <div>${badge(STATUS_DOC[doc.status], doc.status)}</div>
  <div><a class="btn" href="/docs/${doc.id}/print" target="_blank">In phiếu</a>
  ${doc.status === 'active' && can(user, 'docs.cancel') ? html`
    <form method="post" action="/docs/${doc.id}/cancel" class="inline" onsubmit="return confirm('Hủy phiếu ${doc.code}? Tồn kho, serial và thanh toán kèm phiếu sẽ được hoàn lại.')">
    <button class="btn danger">Hủy phiếu</button></form>` : ''}</div>
</div>
<div class="card">
  <div class="info-grid">
    <div><span>${doc.type === 'NHAP' ? 'Nhà cung cấp' : 'Khách hàng'}</span><b>${doc.partner}</b> (${doc.partner_code})</div>
    <div><span>Ngày</span>${vnDate(doc.doc_date)}</div>
    <div><span>Người lập</span>${doc.creator || ''} · ${doc.created_at}</div>
    <div><span>Ghi chú</span>${doc.note || ''}</div>
  </div>
  <table><tr><th>#</th><th>Mã</th><th>Hàng hóa</th><th class="r">SL</th><th class="r">Đơn giá</th><th class="r">Thành tiền</th><th>Serial</th></tr>
  ${doc.items.map(it => html`<tr><td>${it.line_no}</td><td>${it.sku}</td><td>${it.name}</td><td class="r">${it.qty} ${it.unit}</td><td class="r">${money(it.price)}</td><td class="r">${money(it.amount)}</td>
    <td class="serials">${it.serials.map(s => html`<a href="/serials?q=${encodeURIComponent(s.serial)}">${s.serial}</a> `)}</td></tr>`)}
  <tr class="total"><td colspan="5">Tổng tiền</td><td class="r">${money(doc.total)}</td><td></td></tr>
  <tr><td colspan="5">Đã thanh toán kèm phiếu</td><td class="r">${money(doc.paid)}</td><td>${doc.pays.map(p => p.code + ' ')}</td></tr>
  </table>
</div>`));
});

r.post('/docs/:id/cancel', perm('docs.cancel'), async c => {
  const id = int(c.req.param('id'));
  await cancelStockDoc(c.env.DB, id, c.get('user'));
  c.flash('success', 'Đã hủy phiếu');
  return c.redirect('/docs/' + id);
});

r.get('/docs/:id/print', perm('stock.view'), async c => {
  const doc = await loadDoc(c.env.DB, int(c.req.param('id')));
  if (!doc) return c.notFound();
  const isOut = doc.type === 'XUAT';
  return c.html(html`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>${doc.code}</title><link rel="stylesheet" href="/app.css"></head>
<body class="print"><div class="print-page">
  <h2 class="center">${isOut ? 'PHIẾU XUẤT KHO KIÊM BẢO HÀNH' : 'PHIẾU NHẬP KHO'}</h2>
  <p class="center">Số: ${doc.code} · Ngày ${vnDate(doc.doc_date)} ${doc.status === 'cancelled' ? html`<b class="red">(ĐÃ HỦY)</b>` : ''}</p>
  <p>${isOut ? 'Khách hàng' : 'Nhà cung cấp'}: <b>${doc.partner}</b> · ĐT: ${doc.phone || ''}<br>Địa chỉ: ${doc.address || ''}<br>Ghi chú: ${doc.note || ''}</p>
  <table class="bordered"><tr><th>STT</th><th>Tên hàng</th><th>ĐVT</th><th>SL</th><th>Đơn giá</th><th>Thành tiền</th>${isOut ? html`<th>BH</th>` : ''}<th>Serial</th></tr>
  ${doc.items.map(it => html`<tr><td>${it.line_no}</td><td>${it.name}</td><td>${it.unit}</td><td class="r">${it.qty}</td><td class="r">${money(it.price)}</td><td class="r">${money(it.amount)}</td>
    ${isOut ? html`<td>${it.warranty_months} th</td>` : ''}<td>${it.serials.map(s => s.serial).join(', ')}</td></tr>`)}
  <tr><td colspan="5" class="r"><b>Tổng cộng</b></td><td class="r"><b>${money(doc.total)}</b></td><td colspan="${isOut ? 2 : 1}"></td></tr>
  <tr><td colspan="5" class="r">Đã thanh toán</td><td class="r">${money(doc.paid)}</td><td colspan="${isOut ? 2 : 1}"></td></tr>
  <tr><td colspan="5" class="r">Còn lại</td><td class="r">${money(doc.total - doc.paid)}</td><td colspan="${isOut ? 2 : 1}"></td></tr></table>
  <div class="signs"><div>${isOut ? 'Khách hàng' : 'Người giao hàng'}<br><small>(Ký, ghi rõ họ tên)</small></div><div>Thủ kho<br><small>(Ký, ghi rõ họ tên)</small></div><div>Người lập phiếu<br><small>${doc.creator || ''}</small></div></div>
</div><script>window.print()</script></body></html>`);
});

// ================= TRA CỨU SERIAL =================
r.get('/serials', perm('stock.view'), async c => {
  const db = c.env.DB;
  const q = str(c.req.query('q'));
  const productId = int(c.req.query('product_id'));
  const status = c.req.query('status');
  let rows = [];
  if (q || productId) {
    const where = [], args = [];
    if (q) { where.push('s.serial LIKE ?'); args.push(`%${q}%`); }
    if (productId) { where.push('s.product_id=?'); args.push(productId); }
    if (STATUS_SERIAL[status]) { where.push('s.status=?'); args.push(status); }
    ({ results: rows } = await db.prepare(`SELECT s.*, p.sku, p.name product, sup.name supplier, cus.name customer, di.code import_code, de.code export_code
      FROM serials s JOIN products p ON p.id=s.product_id LEFT JOIN partners sup ON sup.id=s.supplier_id LEFT JOIN partners cus ON cus.id=s.customer_id
      LEFT JOIN stock_docs di ON di.id=s.import_doc_id LEFT JOIN stock_docs de ON de.id=s.export_doc_id
      WHERE ${where.join(' AND ')} ORDER BY s.serial LIMIT 300`).bind(...args).all());
  }
  const now = today();
  const canWar = can(c.get('user'), 'warranty.edit');
  return c.html(layout(c, 'Tra cứu serial', html`
<div class="toolbar"><form class="filters"><input name="q" value="${q}" placeholder="Nhập hoặc quét serial..." autofocus size="40">
  ${productId ? html`<input type="hidden" name="product_id" value="${productId}">` : ''}<button class="btn primary">Tra cứu</button></form></div>
${q || productId ? html`<div class="card">${rows.length ? html`<table>
  <tr><th>Serial</th><th>Hàng hóa</th><th>Trạng thái</th><th>Nhập từ</th><th>Ngày nhập</th><th>BH hãng/NCC đến</th><th>Bán cho</th><th>Ngày bán</th><th>BH khách đến</th><th></th></tr>
  ${rows.map(s => html`<tr><td><b>${s.serial}</b></td><td>${s.sku} - ${s.product}</td><td>${badge(STATUS_SERIAL[s.status], s.status)}</td>
    <td>${s.supplier || ''} ${s.import_code ? html`<a href="/docs/${s.import_doc_id}">(${s.import_code})</a>` : ''}</td><td>${vnDate(s.import_date)}</td>
    <td class="${s.supplier_warranty_until && s.supplier_warranty_until < now ? 'red' : ''}">${vnDate(s.supplier_warranty_until)}</td>
    <td>${s.customer || ''} ${s.export_code ? html`<a href="/docs/${s.export_doc_id}">(${s.export_code})</a>` : ''}</td><td>${vnDate(s.sold_date)}</td>
    <td>${s.warranty_until ? (s.warranty_until >= now ? badge('Còn BH đến ' + vnDate(s.warranty_until), 'ok') : badge('Hết BH ' + vnDate(s.warranty_until), 'cancelled')) : ''}</td>
    <td>${canWar && s.status === 'sold' ? html`<a class="btn small" href="/warranty/new?serial_id=${s.id}">Nhận bảo hành</a>` : ''}
        <a href="/warranty?q=${encodeURIComponent(s.serial)}">Lịch sử BH</a></td></tr>`)}
</table>` : html`<p class="muted">Không tìm thấy serial nào.</p>`}</div>` : ''}`));
});

r.get('/api/serials', perm('stock.view'), async c => {
  const q = str(c.req.query('q'));
  const productId = int(c.req.query('product_id'));
  if (q) {
    const { results } = await c.env.DB.prepare(`SELECT s.id, s.serial, s.product_id, s.status FROM serials s WHERE s.serial=? AND s.status='in_stock'`).bind(q).all();
    return c.json(results);
  }
  const { results } = await c.env.DB.prepare(`SELECT id, serial FROM serials WHERE product_id=? AND status='in_stock' ORDER BY serial LIMIT 1000`).bind(productId).all();
  return c.json(results);
});

export default r;
