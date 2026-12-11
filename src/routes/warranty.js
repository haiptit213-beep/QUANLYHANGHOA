import { Hono } from 'hono';
import { layout, html, money, vnDate, options, pager, badge, STATUS_WAR } from '../views/layout.js';
import { perm, can } from '../lib/auth.js';
import { int, str, today, isDate, logStmt, BizError } from '../lib/util.js';
import { createWarrantyTicket } from '../lib/services.js';

const r = new Hono();
const PAGE = 50;

r.get('/warranty', perm('warranty.view'), async c => {
  const db = c.env.DB;
  const q = str(c.req.query('q'));
  const status = STATUS_WAR[c.req.query('status')] ? c.req.query('status') : '';
  const open = c.req.query('open') === '1';
  const page = Math.max(1, int(c.req.query('page'), 1));
  const where = ['1=1'], args = [];
  if (q) { where.push('(w.code LIKE ? OR w.serial_text LIKE ? OR w.customer_name LIKE ? OR w.customer_phone LIKE ? OR cus.name LIKE ?)'); args.push(...Array(5).fill(`%${q}%`)); }
  if (status) { where.push('w.status=?'); args.push(status); }
  if (open) where.push("w.status NOT IN ('da_tra','tu_choi')");
  const w = where.join(' AND ');
  const [{ results: rows }, { results: [cnt] }] = await db.batch([
    db.prepare(`SELECT w.*, p.name product, cus.name customer FROM warranty_tickets w JOIN products p ON p.id=w.product_id LEFT JOIN partners cus ON cus.id=w.customer_id
      WHERE ${w} ORDER BY w.id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).bind(...args),
    db.prepare(`SELECT COUNT(*) n FROM warranty_tickets w LEFT JOIN partners cus ON cus.id=w.customer_id WHERE ${w}`).bind(...args),
  ]);
  const statusOpts = Object.entries(STATUS_WAR).map(([id, name]) => ({ id, name }));
  return c.html(layout(c, 'Phiếu bảo hành', html`
<div class="toolbar">
  <form class="filters"><input name="q" value="${q}" placeholder="Mã phiếu, serial, khách, SĐT...">
    <select name="status"><option value="">Mọi trạng thái</option>${options(statusOpts, status)}</select>
    <label class="check"><input type="checkbox" name="open" value="1" ${open ? 'checked' : ''}> Chỉ phiếu chưa trả</label><button class="btn">Lọc</button></form>
  ${can(c.get('user'), 'warranty.edit') ? html`<a class="btn primary" href="/warranty/new">+ Tiếp nhận bảo hành</a>` : ''}
</div>
<div class="card"><table>
  <tr><th>Mã phiếu</th><th>Ngày nhận</th><th>Sản phẩm</th><th>Serial</th><th>Khách hàng</th><th>Lỗi</th><th>BH</th><th>Trạng thái</th></tr>
  ${rows.map(x => html`<tr><td><a href="/warranty/${x.id}">${x.code}</a></td><td>${vnDate(x.received_date)}</td><td>${x.product}</td><td>${x.serial_text || ''}</td>
    <td>${x.customer || x.customer_name || ''} ${x.customer_phone || ''}</td><td>${x.issue}</td><td>${x.in_warranty ? 'Trong hạn' : html`<span class="red">Ngoài hạn</span>`}</td>
    <td>${badge(STATUS_WAR[x.status], x.status)}</td></tr>`)}
</table>${pager(c, page, cnt.n, PAGE)}</div>`));
});

r.get('/warranty/new', perm('warranty.edit'), async c => {
  const db = c.env.DB;
  const serialId = int(c.req.query('serial_id'));
  let s = null;
  if (serialId) {
    s = await db.prepare(`SELECT s.*, p.name product, cus.name customer, cus.phone FROM serials s JOIN products p ON p.id=s.product_id
      LEFT JOIN partners cus ON cus.id=s.customer_id WHERE s.id=?`).bind(serialId).first();
  }
  const [{ results: products }, { results: customers }] = await db.batch([
    db.prepare("SELECT id, sku || ' - ' || name AS name FROM products ORDER BY name"),
    db.prepare("SELECT id, name || COALESCE(' - ' || phone, '') AS name FROM partners WHERE type='customer' AND active=1 ORDER BY name"),
  ]);
  const now = today();
  return c.html(layout(c, 'Tiếp nhận bảo hành', html`
${s ? html`<div class="card info-grid">
  <div><span>Serial</span><b>${s.serial}</b></div><div><span>Sản phẩm</span>${s.product}</div>
  <div><span>Khách mua</span>${s.customer || ''} ${s.phone || ''}</div><div><span>Ngày bán</span>${vnDate(s.sold_date)}</div>
  <div><span>Hạn bảo hành</span>${s.warranty_until ? (s.warranty_until >= now ? badge('Còn hạn đến ' + vnDate(s.warranty_until), 'ok') : badge('Hết hạn từ ' + vnDate(s.warranty_until), 'cancelled')) : 'Không rõ'}</div>
  <div><span>BH hãng/NCC đến</span>${vnDate(s.supplier_warranty_until)}</div>
</div>` : html`<div class="card"><form class="row" action="/serials"><input name="q" placeholder="Quét serial để tự điền thông tin máy đã bán" size="40"><button class="btn">Tìm serial</button></form>
  <p class="muted">Hoặc điền tay bên dưới nếu máy không có trong hệ thống.</p></div>`}
<form method="post" action="/warranty" class="card form-grid">
  ${s ? html`<input type="hidden" name="serial_id" value="${s.id}"><input type="hidden" name="product_id" value="${s.product_id}">` : html`
  <label>Sản phẩm *<select name="product_id" required><option value="">-- chọn --</option>${options(products, '')}</select></label>
  <label>Serial<input name="serial_text"></label>
  <label>Khách hàng (nếu có)<select name="customer_id"><option value="">--</option>${options(customers, '')}</select></label>
  <label class="check"><input type="checkbox" name="in_warranty" value="1" checked> Trong hạn bảo hành</label>`}
  <label>Tên người gửi${s ? '' : ' (khách lẻ)'}<input name="customer_name" value="${s?.customer || ''}"></label>
  <label>SĐT liên hệ<input name="customer_phone" value="${s?.phone || ''}"></label>
  <label>Ngày nhận<input type="date" name="received_date" value="${now}"></label>
  <label>Kỹ thuật phụ trách<input name="technician" value="${c.get('user').full_name}"></label>
  <label class="full">Tình trạng lỗi khách báo *<textarea name="issue" required></textarea></label>
  <label class="full">Phụ kiện kèm theo<input name="accessories" placeholder="VD: hộp, sạc, cáp..."></label>
  <div class="full"><button class="btn primary">Tạo phiếu bảo hành</button></div>
</form>`));
});

r.post('/warranty', perm('warranty.edit'), async c => {
  const id = await createWarrantyTicket(c.env.DB, await c.req.parseBody(), c.get('user'));
  c.flash('success', 'Đã tạo phiếu bảo hành');
  return c.redirect('/warranty/' + id);
});

async function loadTicket(db, id) {
  return db.prepare(`SELECT w.*, p.name product, p.sku, cus.name customer, cus.phone cphone, s.sold_date, s.warranty_until, s.supplier_warranty_until, sup.name supplier, u.full_name creator
    FROM warranty_tickets w JOIN products p ON p.id=w.product_id LEFT JOIN partners cus ON cus.id=w.customer_id
    LEFT JOIN serials s ON s.id=w.serial_id LEFT JOIN partners sup ON sup.id=s.supplier_id LEFT JOIN users u ON u.id=w.created_by WHERE w.id=?`).bind(id).first();
}

r.get('/warranty/:id', perm('warranty.view'), async c => {
  const db = c.env.DB;
  const w = await loadTicket(db, int(c.req.param('id')));
  if (!w) return c.notFound();
  const { results: history } = w.serial_id
    ? await db.prepare('SELECT id, code, received_date, issue, status FROM warranty_tickets WHERE serial_id=? AND id<>? ORDER BY id DESC').bind(w.serial_id, w.id).all()
    : { results: [] };
  const edit = can(c.get('user'), 'warranty.edit');
  const statusOpts = Object.entries(STATUS_WAR).map(([id, name]) => ({ id, name }));
  return c.html(layout(c, 'Phiếu bảo hành ' + w.code, html`
<div class="toolbar"><div>${badge(STATUS_WAR[w.status], w.status)} ${w.in_warranty ? badge('Trong hạn BH', 'ok') : badge('Ngoài hạn BH', 'cancelled')}</div>
  <a class="btn" href="/warranty/${w.id}/print" target="_blank">In phiếu nhận</a></div>
<div class="card info-grid">
  <div><span>Sản phẩm</span>${w.sku} - ${w.product}</div><div><span>Serial</span><b>${w.serial_text || ''}</b></div>
  <div><span>Khách hàng</span>${w.customer || ''} ${w.customer_name && w.customer_name !== w.customer ? '(' + w.customer_name + ')' : ''} ${w.customer_phone || w.cphone || ''}</div>
  <div><span>Ngày nhận</span>${vnDate(w.received_date)} · ${w.creator || ''}</div>
  <div><span>Ngày bán / hạn BH khách</span>${vnDate(w.sold_date)} → ${vnDate(w.warranty_until)}</div>
  <div><span>Nhà cung cấp / hạn BH NCC</span>${w.supplier || ''} → ${vnDate(w.supplier_warranty_until)}</div>
  <div class="full"><span>Tình trạng lỗi</span>${w.issue}</div>
  <div class="full"><span>Phụ kiện kèm</span>${w.accessories || ''}</div>
</div>
${edit ? html`<form method="post" action="/warranty/${w.id}" class="card form-grid">
  <h3 class="full">Cập nhật xử lý</h3>
  <label>Trạng thái<select name="status">${options(statusOpts, w.status)}</select></label>
  <label>Kỹ thuật phụ trách<input name="technician" value="${w.technician || ''}"></label>
  <label>Phí sửa chữa (nếu ngoài hạn)<input name="fee" class="money" value="${w.fee}"></label>
  <label>Ngày trả khách<input type="date" name="return_date" value="${w.return_date || ''}"></label>
  <label class="full">Hướng xử lý / kết quả<textarea name="solution">${w.solution || ''}</textarea></label>
  <div class="full"><button class="btn primary">Lưu cập nhật</button></div>
</form>` : html`<div class="card"><p><b>Xử lý:</b> ${w.solution || ''}</p><p><b>Phí:</b> ${money(w.fee)} · <b>Ngày trả:</b> ${vnDate(w.return_date)}</p></div>`}
${history.length ? html`<div class="card"><h3>Các lần bảo hành trước của serial này</h3><table>
  ${history.map(h => html`<tr><td><a href="/warranty/${h.id}">${h.code}</a></td><td>${vnDate(h.received_date)}</td><td>${h.issue}</td><td>${badge(STATUS_WAR[h.status], h.status)}</td></tr>`)}</table></div>` : ''}`));
});

r.post('/warranty/:id', perm('warranty.edit'), async c => {
  const db = c.env.DB;
  const id = int(c.req.param('id'));
  const b = await c.req.parseBody();
  const status = STATUS_WAR[b.status] ? b.status : null;
  if (!status) throw new BizError('Trạng thái không hợp lệ');
  let ret = isDate(b.return_date) ? b.return_date : null;
  if (status === 'da_tra' && !ret) ret = today();
  const w = await db.prepare('SELECT code FROM warranty_tickets WHERE id=?').bind(id).first();
  if (!w) return c.notFound();
  await db.batch([
    db.prepare('UPDATE warranty_tickets SET status=?, technician=?, fee=?, return_date=?, solution=? WHERE id=?')
      .bind(status, str(b.technician) || null, Math.max(0, int(b.fee)), ret, str(b.solution) || null, id),
    logStmt(db, c.get('user').id, 'Cập nhật bảo hành', `${w.code}: ${STATUS_WAR[status]}`),
  ]);
  c.flash('success', 'Đã cập nhật phiếu bảo hành');
  return c.redirect('/warranty/' + id);
});

r.get('/warranty/:id/print', perm('warranty.view'), async c => {
  const w = await loadTicket(c.env.DB, int(c.req.param('id')));
  if (!w) return c.notFound();
  return c.html(html`<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>${w.code}</title><link rel="stylesheet" href="/app.css"></head>
<body class="print"><div class="print-page">
  <h2 class="center">PHIẾU TIẾP NHẬN BẢO HÀNH</h2><p class="center">Số: ${w.code} · Ngày ${vnDate(w.received_date)}</p>
  <table class="bordered">
    <tr><td>Khách hàng</td><td>${w.customer || w.customer_name || ''} · ${w.customer_phone || w.cphone || ''}</td></tr>
    <tr><td>Sản phẩm</td><td>${w.product}</td></tr><tr><td>Serial</td><td><b>${w.serial_text || ''}</b></td></tr>
    <tr><td>Tình trạng lỗi</td><td>${w.issue}</td></tr><tr><td>Phụ kiện kèm</td><td>${w.accessories || ''}</td></tr>
    <tr><td>Bảo hành</td><td>${w.in_warranty ? 'Trong hạn' : 'Ngoài hạn (có thể tính phí)'}${w.warranty_until ? ' · hạn đến ' + vnDate(w.warranty_until) : ''}</td></tr>
  </table>
  <p><small>Quý khách vui lòng mang theo phiếu này khi nhận lại sản phẩm.</small></p>
  <div class="signs"><div>Khách hàng<br><small>(Ký, ghi rõ họ tên)</small></div><div>Nhân viên tiếp nhận<br><small>${w.creator || ''}</small></div></div>
</div><script>window.print()</script></body></html>`);
});

export default r;
