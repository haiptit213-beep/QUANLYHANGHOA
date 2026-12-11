// Vai trò, quyền, băm mật khẩu và phiên đăng nhập
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { errorPage } from '../views/layout.js';

export const ROLES = {
  admin:   'Quản trị hệ thống',
  quanly:  'Quản lý',
  kho:     'Thủ kho',
  banhang: 'Nhân viên bán hàng',
  ketoan:  'Kế toán',
  kythuat: 'Kỹ thuật bảo hành',
};

export const PERMISSIONS = {
  'products.view':  'Xem hàng hóa',
  'products.edit':  'Thêm/sửa hàng hóa',
  'partners.view':  'Xem khách hàng, nhà cung cấp',
  'partners.edit':  'Thêm/sửa khách hàng, nhà cung cấp',
  'stock.view':     'Xem tồn kho, serial, chứng từ',
  'import':         'Lập phiếu nhập',
  'export':         'Lập phiếu xuất',
  'docs.cancel':    'Hủy phiếu nhập/xuất, thu/chi',
  'warranty.view':  'Xem bảo hành',
  'warranty.edit':  'Tiếp nhận, xử lý bảo hành',
  'debt.view':      'Xem công nợ',
  'payment.edit':   'Lập phiếu thu/chi',
  'reports':        'Xem báo cáo, nhật ký',
  'users':          'Quản lý người dùng',
};

export const ROLE_PERMS = {
  admin:   Object.keys(PERMISSIONS),
  quanly:  Object.keys(PERMISSIONS).filter(p => p !== 'users'),
  kho:     ['products.view', 'products.edit', 'partners.view', 'stock.view', 'import', 'export', 'warranty.view'],
  banhang: ['products.view', 'partners.view', 'partners.edit', 'stock.view', 'export', 'warranty.view', 'debt.view'],
  ketoan:  ['products.view', 'partners.view', 'partners.edit', 'stock.view', 'debt.view', 'payment.edit', 'reports'],
  kythuat: ['products.view', 'partners.view', 'stock.view', 'warranty.view', 'warranty.edit'],
};

export const can = (user, perm) => !!user && (ROLE_PERMS[user.role] || []).includes(perm);

// ---- Mật khẩu: PBKDF2-SHA256 qua Web Crypto (nhanh, có sẵn trên Workers) ----
const ITER = 100000;
const enc = new TextEncoder();
const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const fromHex = hex => new Uint8Array(hex.match(/../g).map(h => parseInt(h, 16)));

async function derive(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITER}$${toHex(salt)}$${await derive(password, salt, ITER)}`;
}

export async function verifyPassword(password, stored) {
  const [alg, iter, salt, hash] = String(stored).split('$');
  if (alg !== 'pbkdf2') return false;
  const h = await derive(password, fromHex(salt), Number(iter));
  if (h.length !== hash.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ hash.charCodeAt(i);
  return diff === 0;
}

// ---- Phiên đăng nhập lưu trong D1 ----
const COOKIE = 'kh_sid';
const TTL = 12 * 3600e3;

export async function createSession(c, userId) {
  const id = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await c.env.DB.prepare('INSERT INTO sessions (id, user_id, expires) VALUES (?,?,?)').bind(id, userId, Date.now() + TTL).run();
  setCookie(c, COOKIE, id, { httpOnly: true, sameSite: 'Lax', secure: new URL(c.req.url).protocol === 'https:', path: '/', maxAge: TTL / 1000 });
}

export async function loadUser(c) {
  const sid = getCookie(c, COOKIE);
  if (!sid) return null;
  const u = await c.env.DB.prepare(`SELECT u.id, u.username, u.full_name, u.role, s.expires FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.id=? AND u.active=1`).bind(sid).first();
  if (!u || u.expires < Date.now()) return null;
  // Gia hạn phiên khi còn dưới một nửa thời gian
  if (u.expires - Date.now() < TTL / 2) {
    c.executionCtx?.waitUntil?.(c.env.DB.prepare('UPDATE sessions SET expires=? WHERE id=?').bind(Date.now() + TTL, sid).run());
  }
  return u;
}

export async function destroySession(c) {
  const sid = getCookie(c, COOKIE);
  if (sid) await c.env.DB.prepare('DELETE FROM sessions WHERE id=?').bind(sid).run();
  deleteCookie(c, COOKIE, { path: '/' });
}

// Middleware kiểm tra quyền
export const perm = p => async (c, next) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login');
  if (p && !can(user, p)) {
    return c.html(errorPage(c, 'Không có quyền', 'Tài khoản của bạn không có quyền: ' + PERMISSIONS[p]), 403);
  }
  await next();
};
