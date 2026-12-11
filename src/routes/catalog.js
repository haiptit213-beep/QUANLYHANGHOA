import { Hono } from 'hono';
import { layout, html, money, options, pager, badge } from '../views/layout.js';
import { perm, can } from '../lib/auth.js';
import { int, str, logStmt, BizError } from '../lib/util.js';
import { BALANCE_SQL } from '../lib/services.js';

const r = new Hono();
const PAGE = 50;

// ================= HÀNG HÓA =================
r.get('/products', perm('products.view'), async c => {
  const db = c.env.DB;
  const q = str(c.req.query('q'));
  const cat = int(c.req.query('cat'));
  const page = Math.max(1, int(c.req.query('page'), 1));
  const where = ['1=1'];
  const args = [];
  if (q) { where.push('(p.sku LIKE ? OR p.name LIKE ? OR p.brand LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (cat) { where.push('p.category_id=?'); args.push(cat); }
  const w = where.join(' AND ');
  const [{ results: cats }, { results: rows }, { results: [cnt] }] = await db.batch([
    db.prepare('SELECT * FROM categories ORDER BY name'),
    db.prepare(`SELECT p.*, c.name AS cat FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE ${w} ORDER BY p.active DESC, p.name LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).bind(...args),
    db.prepare(`SELECT COUNT(*) n FROM products p WHERE ${w}`).bind(...args),
  ]);
  const edit = can(c.get('user'), 'products.edit');
  return c.html(layout(c, 'Hàng hóa', html`
<div class="toolbar">
  <form class="filters"><input name="q" value="${q}" placeholder="Tìm mã, tên, hãng...">
    <select name="cat"><option value="">Tất cả nhóm</option>${options(cats, cat)}</select><button class="btn">Lọc</button></form>
  ${edit ? html`<a class="btn primary" href="/products/new">+ Thêm hàng hóa</a> <a class="btn" href="/categories">Nhóm hàng</a>` : ''}
</div>
<div class="card"><table>
  <tr><th>Mã</th><th>Tên hàng</th><th>Nhóm</th><th>Hãng</th><th>ĐVT</th><th>Serial</th><th class="r">BH (tháng)</th><th class="r">Giá bán</th><th class="r">Tồn</th><th></th></tr>
  ${rows.map(p => html`<tr class="${p.active ? '' : 'cancelled'}">
    <td>${p.sku}</td><td>${p.name}</td><td>${p.cat || ''}</td><td>${p.brand || ''}</td><td>${p.unit}</td>
    <td>${p.track_serial ? '✓' : ''}</td><td class="r">${p.warranty_months}</td><td class="r">${money(p.sale_price)}</td>
    <td class="r ${p.min_stock && p.stock <= p.min_stock ? 'red' : ''}">${p.stock}</td>
    <td>${edit ? html`<a href="/products/${p.id}/edit">Sửa</a>` : ''}</td></tr>`)}
</table>${pager(c, page, cnt.n, PAGE)}</div>`));
});

async function productForm(c, p) {
  const { results: cats } = await c.env.DB.prepare('SELECT * FROM categories ORDER BY name').all();
  return c.html(layout(c, p.id ? 'Sửa hàng hóa' : 'Thêm hàng hóa', html`
<form method="post" class="card form-grid">
  <label>Mã hàng (SKU) *<input name="sku" value="${p.sku || ''}" required maxlength="50"></label>
  <label>Tên hàng *<input name="name" value="${p.name || ''}" required maxlength="200"></label>
  <label>Nhóm hàng<select name="category_id"><option value="">--</option>${options(cats, p.category_id)}</select></label>
  <label>Hãng<input name="brand" value="${p.brand || ''}"></label>
  <label>Đơn vị tính<input name="unit" value="${p.unit || 'Cái'}"></label>
  <label>Thời hạn bảo hành (tháng)<input name="warranty_months" type="number" min="0" value="${p.warranty_months ?? 12}"></label>
  <label>Giá nhập tham khảo<input name="cost_price" class="money" value="${p.cost_price || 0}"></label>
  <label>Giá bán tham khảo<input name="sale_price" class="money" value="${p.sale_price || 0}"></label>
  <label>Tồn tối thiểu (cảnh báo)<input name="min_stock" type="number" min="0" value="${p.min_stock || 0}"></label>
  <label class="check"><input type="checkbox" name="track_serial" value="1" ${p.track_serial ?? 1 ? 'checked' : ''} ${p.id && p.stock > 0 ? 'disabled' : ''}>
    Quản lý theo serial ${p.id && p.stock > 0 ? html`<small class="muted">(không đổi được khi còn tồn)</small>` : ''}</label>
  ${p.id ? html`<label class="check"><input type="checkbox" name="active" value="1" ${p.active ? 'checked' : ''}> Đang kinh doanh</label>` : ''}
  <label class="full">Ghi chú<textarea name="note">${p.note || ''}</textarea></label>
  <div class="full"><button class="btn primary">Lưu</button> <a class="btn" href="/products">Hủy</a></div>
</form>`));
}

r.get('/products/new', perm('products.edit'), c => productForm(c, {}));
r.get('/products/:id/edit', perm('products.edit'), async c => {
  const p = await c.env.DB.prepare('SELECT * FROM products WHERE id=?').bind(int(c.req.param('id'))).first();
  if (!p) return c.notFound();
  return productForm(c, p);
});

async function saveProduct(c, id) {
  const db = c.env.DB;
  const b = await c.req.parseBody();
  const sku = str(b.sku), name = str(b.name);
  if (!sku || !name) throw new BizError('Mã và tên hàng là bắt buộc');
  const vals = [sku, name, int(b.category_id) || null, str(b.brand) || null, str(b.unit) || 'Cái', Math.max(0, int(b.warranty_months)),
    Math.max(0, int(b.cost_price)), Math.max(0, int(b.sale_price)), Math.max(0, int(b.min_stock)), str(b.note) || null];
  if (id) {
    const old = await db.prepare('SELECT * FROM products WHERE id=?').bind(id).first();
    if (!old) return c.notFound();
    const track = old.stock > 0 ? old.track_serial : (b.track_serial ? 1 : 0);
    await db.batch([
      db.prepare(`UPDATE products SET sku=?, name=?, category_id=?, brand=?, unit=?, warranty_months=?, cost_price=?, sale_price=?, min_stock=?, note=?, track_serial=?, active=? WHERE id=?`)
        .bind(...vals, track, b.active ? 1 : 0, id),
      logStmt(db, c.get('user').id, 'Sửa hàng hóa', sku),
    ]);
  } else {
    await db.batch([
      db.prepare(`INSERT INTO products (sku, name, category_id, brand, unit, warranty_months, cost_price, sale_price, min_stock, note, track_serial) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(...vals, b.track_serial ? 1 : 0),
      logStmt(db, c.get('user').id, 'Thêm hàng hóa', sku),
    ]);
  }
  c.flash('success', 'Đã lưu hàng hóa ' + sku);
  return c.redirect('/products');
}
r.post('/products/new', perm('products.edit'), c => saveProduct(c, null));
r.post('/products/:id/edit', perm('products.edit'), c => saveProduct(c, int(c.req.param('id'))));

r.get('/categories', perm('products.edit'), async c => {
  const { results } = await c.env.DB.prepare('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id=c.id) n FROM categories c ORDER BY name').all();
  return c.html(layout(c, 'Nhóm hàng', html`
<div class="card narrow">
  <form method="post" class="row"><input name="name" placeholder="Tên nhóm mới" required><button class="btn primary">Thêm</button></form>
  <table><tr><th>Nhóm hàng</th><th class="r">Số mặt hàng</th></tr>
  ${results.map(x => html`<tr><td>${x.name}</td><td class="r">${x.n}</td></tr>`)}</table>
</div>`));
});
r.post('/categories', perm('products.edit'), async c => {
  const b = await c.req.parseBody();
  if (str(b.name)) await c.env.DB.prepare('INSERT INTO categories (name) VALUES (?)').bind(str(b.name)).run();
  return c.redirect('/categories');
});

// API cho form lập phiếu
r.get('/api/products', perm('products.view'), async c => {
  const { results } = await c.env.DB.prepare('SELECT id, sku, name, unit, track_serial, cost_price, sale_price, stock FROM products WHERE active=1 ORDER BY name').all();
  return c.json(results);
});

// ================= KHÁCH HÀNG / NHÀ CUNG CẤP =================
const PT_LABEL = { customer: 'Khách hàng', supplier: 'Nhà cung cấp' };

r.get('/partners', perm('partners.view'), async c => {
  const db = c.env.DB;
  const type = c.req.query('type') === 'supplier' ? 'supplier' : 'customer';
  const q = str(c.req.query('q'));
  const page = Math.max(1, int(c.req.query('page'), 1));
  const args = [type];
  let w = 'pt.type=?';
  if (q) { w += ' AND (pt.code LIKE ? OR pt.name LIKE ? OR pt.phone LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const showDebt = can(c.get('user'), 'debt.view');
  const [{ results: rows }, { results: [cnt] }] = await db.batch([
    db.prepare(`SELECT pt.* ${showDebt ? `, ${BALANCE_SQL} AS balance` : ''} FROM partners pt WHERE ${w} ORDER BY pt.active DESC, pt.name LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).bind(...args),
    db.prepare(`SELECT COUNT(*) n FROM partners pt WHERE ${w}`).bind(...args),
  ]);
  const edit = can(c.get('user'), 'partners.edit');
  return c.html(layout(c, PT_LABEL[type], html`
<div class="toolbar">
  <form class="filters"><input type="hidden" name="type" value="${type}"><input name="q" value="${q}" placeholder="Tìm mã, tên, SĐT..."><button class="btn">Tìm</button></form>
  ${edit ? html`<a class="btn primary" href="/partners/new?type=${type}">+ Thêm ${PT_LABEL[type].toLowerCase()}</a>` : ''}
</div>
<div class="card"><table>
  <tr><th>Mã</th><th>Tên</th><th>Điện thoại</th><th>Địa chỉ</th><th>MST</th>${showDebt ? html`<th class="r">Công nợ</th>` : ''}<th></th></tr>
  ${rows.map(p => html`<tr class="${p.active ? '' : 'cancelled'}"><td>${p.code}</td><td>${p.name}</td><td>${p.phone || ''}</td><td>${p.address || ''}</td><td>${p.tax_code || ''}</td>
    ${showDebt ? html`<td class="r"><a href="/debts/${p.id}">${money(p.balance)}</a></td>` : ''}
    <td>${edit ? html`<a href="/partners/${p.id}/edit">Sửa</a>` : ''}</td></tr>`)}
</table>${pager(c, page, cnt.n, PAGE)}</div>`));
});

function partnerForm(c, p) {
  return c.html(layout(c, (p.id ? 'Sửa ' : 'Thêm ') + PT_LABEL[p.type].toLowerCase(), html`
<form method="post" class="card form-grid">
  <input type="hidden" name="type" value="${p.type}">
  <label>Mã *<input name="code" value="${p.code || ''}" required maxlength="30"></label>
  <label>Tên *<input name="name" value="${p.name || ''}" required maxlength="200"></label>
  <label>Điện thoại<input name="phone" value="${p.phone || ''}"></label>
  <label>Mã số thuế<input name="tax_code" value="${p.tax_code || ''}"></label>
  <label class="full">Địa chỉ<input name="address" value="${p.address || ''}"></label>
  <label class="full">Ghi chú<textarea name="note">${p.note || ''}</textarea></label>
  ${p.id ? html`<label class="check"><input type="checkbox" name="active" value="1" ${p.active ? 'checked' : ''}> Đang giao dịch</label>` : ''}
  <div class="full"><button class="btn primary">Lưu</button> <a class="btn" href="/partners?type=${p.type}">Hủy</a></div>
</form>`));
}

r.get('/partners/new', perm('partners.edit'), c => partnerForm(c, { type: c.req.query('type') === 'supplier' ? 'supplier' : 'customer' }));
r.get('/partners/:id/edit', perm('partners.edit'), async c => {
  const p = await c.env.DB.prepare('SELECT * FROM partners WHERE id=?').bind(int(c.req.param('id'))).first();
  return p ? partnerForm(c, p) : c.notFound();
});

async function savePartner(c, id) {
  const db = c.env.DB;
  const b = await c.req.parseBody();
  const code = str(b.code), name = str(b.name);
  if (!code || !name) throw new BizError('Mã và tên là bắt buộc');
  const vals = [code, name, str(b.phone) || null, str(b.address) || null, str(b.tax_code) || null, str(b.note) || null];
  let type;
  if (id) {
    const old = await db.prepare('SELECT type FROM partners WHERE id=?').bind(id).first();
    if (!old) return c.notFound();
    type = old.type;
    await db.prepare('UPDATE partners SET code=?, name=?, phone=?, address=?, tax_code=?, note=?, active=? WHERE id=?').bind(...vals, b.active ? 1 : 0, id).run();
  } else {
    type = b.type === 'supplier' ? 'supplier' : 'customer';
    await db.prepare('INSERT INTO partners (code, name, phone, address, tax_code, note, type) VALUES (?,?,?,?,?,?,?)').bind(...vals, type).run();
  }
  c.flash('success', 'Đã lưu ' + name);
  return c.redirect('/partners?type=' + type);
}
r.post('/partners/new', perm('partners.edit'), c => savePartner(c, null));
r.post('/partners/:id/edit', perm('partners.edit'), c => savePartner(c, int(c.req.param('id'))));

r.get('/api/partners', perm('partners.view'), async c => {
  const type = c.req.query('type') === 'supplier' ? 'supplier' : 'customer';
  const { results } = await c.env.DB.prepare('SELECT id, code, name, phone FROM partners WHERE type=? AND active=1 ORDER BY name').bind(type).all();
  return c.json(results);
});

// Thêm nhanh đối tác ngay trong form lập phiếu
r.post('/api/partners', perm('partners.edit'), async c => {
  const b = await c.req.json();
  const type = b.type === 'supplier' ? 'supplier' : 'customer';
  const name = str(b.name);
  if (!name) throw new BizError('Chưa nhập tên');
  const code = str(b.code) || (type === 'customer' ? 'KH' : 'NCC') + Date.now().toString().slice(-7);
  const res = await c.env.DB.prepare('INSERT INTO partners (code, name, phone, type) VALUES (?,?,?,?)').bind(code, name, str(b.phone) || null, type).run();
  return c.json({ id: res.meta.last_row_id, code, name });
});

export default r;
