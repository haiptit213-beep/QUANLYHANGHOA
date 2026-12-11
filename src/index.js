// Điểm vào ứng dụng (Cloudflare Workers)
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { csrf } from 'hono/csrf';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { loadUser } from './lib/auth.js';
import { BizError } from './lib/util.js';
import { mapDbError } from './lib/services.js';
import { errorPage } from './views/layout.js';

import authRoutes from './routes/auth.js';
import dashboardRoutes from './routes/dashboard.js';
import catalogRoutes from './routes/catalog.js';
import stockRoutes from './routes/stock.js';
import warrantyRoutes from './routes/warranty.js';
import debtRoutes from './routes/debt.js';
import adminRoutes from './routes/admin.js';

const app = new Hono();

// Chống CSRF: chỉ nhận form gửi từ chính tên miền của ứng dụng
app.use('*', csrf());

app.use('*', async (c, next) => {
  c.set('user', await loadUser(c));
  // Thông báo một lần (flash) truyền qua cookie
  const f = getCookie(c, 'kh_flash');
  if (f) {
    try { c.set('flash', JSON.parse(decodeURIComponent(f))); } catch {}
    deleteCookie(c, 'kh_flash', { path: '/' });
  }
  c.flash = (type, msg) => setCookie(c, 'kh_flash', encodeURIComponent(JSON.stringify({ type, msg })), { path: '/', httpOnly: true, sameSite: 'Lax', maxAge: 60 });
  await next();
  c.header('X-Frame-Options', 'DENY');
  c.header('X-Content-Type-Options', 'nosniff');
});

app.route('/', authRoutes);
app.route('/', dashboardRoutes);
app.route('/', catalogRoutes);
app.route('/', stockRoutes);
app.route('/', warrantyRoutes);
app.route('/', debtRoutes);
app.route('/', adminRoutes);

app.notFound(c => c.html(errorPage(c, 'Không tìm thấy', 'Trang bạn yêu cầu không tồn tại.'), 404));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.html(errorPage(c, 'Yêu cầu bị từ chối', 'Yêu cầu không hợp lệ hoặc gửi từ trang khác. Vui lòng tải lại trang và thử lại.'), err.status);
  }
  const biz = err instanceof BizError ? err : mapDbError(err);
  const wantsJson = (c.req.header('accept') || '').includes('application/json');
  if (biz) {
    if (wantsJson) return c.json({ error: biz.message }, 400);
    c.flash('error', biz.message);
    return c.redirect(c.req.header('referer') || '/');
  }
  console.error(err);
  if (wantsJson) return c.json({ error: 'Lỗi hệ thống, vui lòng thử lại' }, 500);
  return c.html(errorPage(c, 'Lỗi hệ thống', 'Đã xảy ra lỗi. Vui lòng thử lại hoặc báo quản trị.'), 500);
});

export default app;
