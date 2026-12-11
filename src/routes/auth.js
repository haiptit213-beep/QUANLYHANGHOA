import { Hono } from 'hono';
import { layout, html } from '../views/layout.js';
import { hashPassword, verifyPassword, createSession, destroySession, perm } from '../lib/auth.js';
import { str } from '../lib/util.js';

const r = new Hono();

const loginForm = (c, err, setup) => layout(c, setup ? 'Khởi tạo hệ thống' : 'Đăng nhập', html`
<div class="login-box card">
  <div class="brand big">KHO HÀNG</div>
  <p class="muted">${setup ? 'Lần đầu sử dụng: tạo tài khoản quản trị' : 'Hệ thống quản lý kho linh kiện'}</p>
  ${err ? html`<div class="alert error">${err}</div>` : ''}
  <form method="post" action="${setup ? '/setup' : '/login'}">
    ${setup ? html`<label>Họ tên<input name="full_name" required></label>` : ''}
    <label>Tên đăng nhập<input name="username" required autofocus autocomplete="username"></label>
    <label>Mật khẩu<input name="password" type="password" required autocomplete="${setup ? 'new-password' : 'current-password'}" ${setup ? 'minlength=8' : ''}></label>
    <button class="btn primary block">${setup ? 'Tạo tài khoản quản trị' : 'Đăng nhập'}</button>
  </form>
</div>`, { bare: true });

const hasUsers = async c => !!(await c.env.DB.prepare('SELECT 1 FROM users LIMIT 1').first());

r.get('/login', async c => {
  if (c.get('user')) return c.redirect('/');
  if (!(await hasUsers(c))) return c.redirect('/setup');
  return c.html(loginForm(c));
});

r.post('/login', async c => {
  const db = c.env.DB;
  const b = await c.req.parseBody();
  const username = str(b.username).toLowerCase();
  const fails = await db.prepare(`SELECT COUNT(*) n FROM activity_logs WHERE action='Đăng nhập sai' AND detail=? AND created_at > datetime('now','+7 hours','-15 minutes')`).bind(username).first();
  if (fails.n >= 8) return c.html(loginForm(c, 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.'), 429);
  const u = await db.prepare('SELECT * FROM users WHERE username=? AND active=1').bind(username).first();
  if (!u || !(await verifyPassword(String(b.password || ''), u.password_hash))) {
    await db.prepare("INSERT INTO activity_logs (user_id, action, detail) VALUES (NULL, 'Đăng nhập sai', ?)").bind(username).run();
    return c.html(loginForm(c, 'Sai tên đăng nhập hoặc mật khẩu'), 401);
  }
  await createSession(c, u.id);
  await db.prepare("INSERT INTO activity_logs (user_id, action) VALUES (?, 'Đăng nhập')").bind(u.id).run();
  return c.redirect('/');
});

r.get('/setup', async c => {
  if (await hasUsers(c)) return c.redirect('/login');
  return c.html(loginForm(c, null, true));
});

r.post('/setup', async c => {
  const db = c.env.DB;
  if (await hasUsers(c)) return c.redirect('/login');
  const b = await c.req.parseBody();
  const username = str(b.username).toLowerCase();
  const pw = String(b.password || '');
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) return c.html(loginForm(c, 'Tên đăng nhập 3-30 ký tự, chỉ gồm chữ không dấu, số, . _ -', true), 400);
  if (pw.length < 8) return c.html(loginForm(c, 'Mật khẩu tối thiểu 8 ký tự', true), 400);
  // INSERT có điều kiện để hai người không cùng tạo admin đầu tiên
  const res = await db.prepare(`INSERT INTO users (username, password_hash, full_name, role)
    SELECT ?, ?, ?, 'admin' WHERE NOT EXISTS (SELECT 1 FROM users)`).bind(username, await hashPassword(pw), str(b.full_name) || 'Quản trị').run();
  if (!res.meta.changes) return c.redirect('/login');
  const u = await db.prepare('SELECT id FROM users WHERE username=?').bind(username).first();
  await createSession(c, u.id);
  return c.redirect('/');
});

r.post('/logout', async c => {
  await destroySession(c);
  return c.redirect('/login');
});

r.get('/account', perm(), c => c.html(layout(c, 'Đổi mật khẩu', html`
<div class="card narrow">
  <form method="post" action="/account">
    <label>Mật khẩu hiện tại<input type="password" name="old" required autocomplete="current-password"></label>
    <label>Mật khẩu mới (tối thiểu 8 ký tự)<input type="password" name="new1" required minlength="8" autocomplete="new-password"></label>
    <label>Nhập lại mật khẩu mới<input type="password" name="new2" required minlength="8" autocomplete="new-password"></label>
    <button class="btn primary">Lưu mật khẩu</button>
  </form>
</div>`)));

r.post('/account', perm(), async c => {
  const db = c.env.DB;
  const b = await c.req.parseBody();
  const me = c.get('user');
  const u = await db.prepare('SELECT * FROM users WHERE id=?').bind(me.id).first();
  if (!(await verifyPassword(String(b.old || ''), u.password_hash))) { c.flash('error', 'Mật khẩu hiện tại không đúng'); return c.redirect('/account'); }
  if (String(b.new1).length < 8 || b.new1 !== b.new2) { c.flash('error', 'Mật khẩu mới không hợp lệ hoặc không khớp'); return c.redirect('/account'); }
  await db.batch([
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(await hashPassword(String(b.new1)), me.id),
    db.prepare("INSERT INTO activity_logs (user_id, action) VALUES (?, 'Đổi mật khẩu')").bind(me.id),
  ]);
  c.flash('success', 'Đã đổi mật khẩu');
  return c.redirect('/');
});

export default r;
