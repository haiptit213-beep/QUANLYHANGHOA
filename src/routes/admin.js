import { Hono } from 'hono';
import { layout, html, money, vnDate, options, pager } from '../views/layout.js';
import { perm, ROLES, ROLE_PERMS, PERMISSIONS, hashPassword } from '../lib/auth.js';
import { int, str, today, isDate, toCsv, logStmt, BizError } from '../lib/util.js';

const r = new Hono();

// ================= BÁO CÁO NHẬP XUẤT TỒN =================
r.get('/reports/nxt', perm('reports'), async c => {
  const db = c.env.DB;
  const t = today();
  const from = isDate(c.req.query('from')) ? c.req.query('from') : t.slice(0, 8) + '01';
  const to = isDate(c.req.query('to')) ? c.req.query('to') : t;
  const cat = int(c.req.query('cat'));
  const [{ results: cats }, { results: rows }] = await db.batch([
    db.prepare('SELECT * FROM categories ORDER BY name'),
    db.prepare(`SELECT p.id, p.sku, p.name, p.unit,
        COALESCE(SUM(CASE WHEN d.doc_date < ?1 THEN (CASE d.type WHEN 'NHAP' THEN i.qty ELSE -i.qty END) END),0) AS open_qty,
        COALESCE(SUM(CASE WHEN d.doc_date BETWEEN ?1 AND ?2 AND d.type='NHAP' THEN i.qty END),0) AS in_qty,
        COALESCE(SUM(CASE WHEN d.doc_date BETWEEN ?1 AND ?2 AND d.type='NHAP' THEN i.amount END),0) AS in_amt,
        COALESCE(SUM(CASE WHEN d.doc_date BETWEEN ?1 AND ?2 AND d.type='XUAT' THEN i.qty END),0) AS out_qty,
        COALESCE(SUM(CASE WHEN d.doc_date BETWEEN ?1 AND ?2 AND d.type='XUAT' THEN i.amount END),0) AS out_amt
      FROM products p
      LEFT JOIN stock_doc_items i ON i.product_id=p.id
      LEFT JOIN stock_docs d ON d.id=i.doc_id AND d.status='active' AND d.doc_date <= ?2
      WHERE (?3 = 0 OR p.category_id = ?3)
      GROUP BY p.id HAVING open_qty <> 0 OR in_qty <> 0 OR out_qty <> 0 ORDER BY p.name`).bind(from, to, cat),
  ]);
  for (const x of rows) x.close_qty = x.open_qty + x.in_qty - x.out_qty;
  if (c.req.query('csv')) {
    return c.body(toCsv(['Mã', 'Tên hàng', 'ĐVT', 'Tồn đầu', 'SL nhập', 'Tiền nhập', 'SL xuất', 'Tiền xuất', 'Tồn cuối'],
      rows.map(x => [x.sku, x.name, x.unit, x.open_qty, x.in_qty, x.in_amt, x.out_qty, x.out_amt, x.close_qty])), 200,
      { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="nhap-xuat-ton-${from}-${to}.csv"` });
  }
  const sum = k => rows.reduce((s, x) => s + x[k], 0);
  return c.html(layout(c, 'Báo cáo nhập - xuất - tồn', html`
<div class="toolbar"><form class="filters">Từ <input type="date" name="from" value="${from}"> đến <input type="date" name="to" value="${to}">
  <select name="cat"><option value="">Tất cả nhóm</option>${options(cats, cat)}</select><button class="btn">Xem</button></form>
  <a class="btn" href="/reports/nxt?from=${from}&to=${to}&cat=${cat || ''}&csv=1">Xuất Excel (CSV)</a></div>
<div class="card"><table>
  <tr><th>Mã</th><th>Tên hàng</th><th>ĐVT</th><th class="r">Tồn đầu</th><th class="r">SL nhập</th><th class="r">Tiền nhập</th><th class="r">SL xuất</th><th class="r">Doanh thu</th><th class="r">Tồn cuối</th></tr>
  ${rows.map(x => html`<tr><td>${x.sku}</td><td>${x.name}</td><td>${x.unit}</td><td class="r">${x.open_qty}</td><td class="r">${x.in_qty}</td><td class="r">${money(x.in_amt)}</td>
    <td class="r">${x.out_qty}</td><td class="r">${money(x.out_amt)}</td><td class="r"><b>${x.close_qty}</b></td></tr>`)}
  <tr class="total"><td colspan="3">Tổng cộng</td><td class="r">${sum('open_qty')}</td><td class="r">${sum('in_qty')}</td><td class="r">${money(sum('in_amt'))}</td>
    <td class="r">${sum('out_qty')}</td><td class="r">${money(sum('out_amt'))}</td><td class="r">${sum('close_qty')}</td></tr>
</table></div>`));
});

// ================= NHẬT KÝ =================
r.get('/logs', perm('reports'), async c => {
  const db = c.env.DB;
  const page = Math.max(1, int(c.req.query('page'), 1));
  const [{ results: rows }, { results: [cnt] }] = await db.batch([
    db.prepare(`SELECT l.*, u.full_name FROM activity_logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 100 OFFSET ${(page - 1) * 100}`),
    db.prepare('SELECT COUNT(*) n FROM activity_logs'),
  ]);
  return c.html(layout(c, 'Nhật ký thao tác', html`<div class="card"><table>
  <tr><th>Thời gian</th><th>Người dùng</th><th>Thao tác</th><th>Chi tiết</th></tr>
  ${rows.map(l => html`<tr><td>${l.created_at}</td><td>${l.full_name || ''}</td><td>${l.action}</td><td>${l.detail || ''}</td></tr>`)}
</table>${pager(c, page, cnt.n, 100)}</div>`));
});

// ================= NGƯỜI DÙNG =================
const roleOpts = Object.entries(ROLES).map(([id, name]) => ({ id, name }));

r.get('/users', perm('users'), async c => {
  const { results } = await c.env.DB.prepare('SELECT * FROM users ORDER BY active DESC, role, full_name').all();
  return c.html(layout(c, 'Người dùng', html`
<div class="toolbar"><div class="muted">${results.filter(u => u.active).length} tài khoản đang hoạt động</div><a class="btn primary" href="/users/new">+ Thêm người dùng</a></div>
<div class="card"><table>
  <tr><th>Tên đăng nhập</th><th>Họ tên</th><th>Vai trò</th><th>Trạng thái</th><th>Ngày tạo</th><th></th></tr>
  ${results.map(u => html`<tr class="${u.active ? '' : 'cancelled'}"><td>${u.username}</td><td>${u.full_name}</td><td>${ROLES[u.role] || u.role}</td>
    <td>${u.active ? 'Hoạt động' : 'Đã khóa'}</td><td>${vnDate(u.created_at)}</td><td><a href="/users/${u.id}">Sửa</a></td></tr>`)}
</table></div>
<div class="card"><h3>Bảng phân quyền theo vai trò</h3><div class="scroll"><table class="matrix">
  <tr><th>Quyền</th>${Object.values(ROLES).map(n => html`<th>${n}</th>`)}</tr>
  ${Object.entries(PERMISSIONS).map(([k, label]) => html`<tr><td>${label}</td>${Object.keys(ROLES).map(role => html`<td class="center">${ROLE_PERMS[role].includes(k) ? '✓' : ''}</td>`)}</tr>`)}
</table></div></div>`));
});

const userForm = (c, u) => c.html(layout(c, u.id ? 'Sửa người dùng' : 'Thêm người dùng', html`
<form method="post" class="card form-grid">
  <label>Tên đăng nhập *<input name="username" value="${u.username || ''}" ${u.id ? 'readonly' : 'required'} pattern="[a-zA-Z0-9._\\-]{3,30}" title="3-30 ký tự: chữ không dấu, số, . _ -"></label>
  <label>Họ tên *<input name="full_name" value="${u.full_name || ''}" required></label>
  <label>Vai trò<select name="role">${options(roleOpts, u.role || 'banhang')}</select></label>
  <label>${u.id ? 'Đặt lại mật khẩu (để trống nếu không đổi)' : 'Mật khẩu * (tối thiểu 8 ký tự)'}<input name="password" type="password" autocomplete="new-password" ${u.id ? '' : 'required minlength=8'}></label>
  ${u.id ? html`<label class="check"><input type="checkbox" name="active" value="1" ${u.active ? 'checked' : ''}> Cho phép đăng nhập</label>` : ''}
  <div class="full"><button class="btn primary">Lưu</button> <a class="btn" href="/users">Hủy</a></div>
</form>`));

r.get('/users/new', perm('users'), c => userForm(c, {}));
r.get('/users/:id', perm('users'), async c => {
  const u = await c.env.DB.prepare('SELECT * FROM users WHERE id=?').bind(int(c.req.param('id'))).first();
  return u ? userForm(c, u) : c.notFound();
});

r.post('/users/new', perm('users'), async c => {
  const db = c.env.DB;
  const b = await c.req.parseBody();
  const username = str(b.username).toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw new BizError('Tên đăng nhập 3-30 ký tự: chữ không dấu, số, . _ -');
  if (String(b.password || '').length < 8) throw new BizError('Mật khẩu tối thiểu 8 ký tự');
  if (!ROLES[b.role]) throw new BizError('Vai trò không hợp lệ');
  if (!str(b.full_name)) throw new BizError('Chưa nhập họ tên');
  await db.batch([
    db.prepare('INSERT INTO users (username, password_hash, full_name, role) VALUES (?,?,?,?)').bind(username, await hashPassword(String(b.password)), str(b.full_name), b.role),
    logStmt(db, c.get('user').id, 'Thêm người dùng', `${username} (${ROLES[b.role]})`),
  ]);
  c.flash('success', 'Đã tạo tài khoản ' + username);
  return c.redirect('/users');
});

r.post('/users/:id', perm('users'), async c => {
  const db = c.env.DB;
  const id = int(c.req.param('id'));
  const b = await c.req.parseBody();
  const u = await db.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
  if (!u) return c.notFound();
  if (!ROLES[b.role]) throw new BizError('Vai trò không hợp lệ');
  const active = b.active ? 1 : 0;
  const me = c.get('user');
  if (id === me.id && (!active || b.role !== 'admin')) throw new BizError('Không thể tự khóa hoặc tự bỏ quyền quản trị của chính mình');
  if (u.role === 'admin' && (b.role !== 'admin' || !active)) {
    const n = await db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND id<>?").bind(id).first();
    if (!n.n) throw new BizError('Phải còn ít nhất một quản trị hệ thống');
  }
  const pw = String(b.password || '');
  if (pw && pw.length < 8) throw new BizError('Mật khẩu tối thiểu 8 ký tự');
  const st = [db.prepare('UPDATE users SET full_name=?, role=?, active=? WHERE id=?').bind(str(b.full_name) || u.full_name, b.role, active, id)];
  if (pw) st.push(db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(pw), id));
  // Khóa tài khoản hoặc đổi mật khẩu thì đăng xuất mọi phiên của người đó
  if (pw || !active) st.push(db.prepare('DELETE FROM sessions WHERE user_id=?').bind(id));
  st.push(logStmt(db, me.id, 'Sửa người dùng', `${u.username}: ${ROLES[b.role]}${active ? '' : ', khóa'}${pw ? ', đặt lại mật khẩu' : ''}`));
  await db.batch(st);
  c.flash('success', 'Đã lưu người dùng ' + u.username);
  return c.redirect('/users');
});

export default r;
