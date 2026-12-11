// Khung giao diện chung (HTML dựng phía máy chủ bằng hono/html, tự chống XSS)
import { html, raw } from 'hono/html';
import { can, ROLES } from '../lib/auth.js';
import { money, vnDate } from '../lib/util.js';

export { html, raw, money, vnDate };

const MENU = [
  { href: '/', label: 'Tổng quan', icon: '◧' },
  { group: 'Kho hàng' },
  { href: '/stock', label: 'Tồn kho', icon: '▤', perm: 'stock.view' },
  { href: '/docs/new?type=NHAP', label: 'Lập phiếu nhập', icon: '↓', perm: 'import' },
  { href: '/docs/new?type=XUAT', label: 'Lập phiếu xuất', icon: '↑', perm: 'export' },
  { href: '/docs', label: 'Danh sách phiếu', icon: '☰', perm: 'stock.view' },
  { href: '/serials', label: 'Tra cứu serial', icon: '⌕', perm: 'stock.view' },
  { group: 'Bảo hành' },
  { href: '/warranty', label: 'Phiếu bảo hành', icon: '⚙', perm: 'warranty.view' },
  { group: 'Tài chính' },
  { href: '/debts?type=customer', label: 'Công nợ khách hàng', icon: '₫', perm: 'debt.view' },
  { href: '/debts?type=supplier', label: 'Công nợ nhà cung cấp', icon: '₫', perm: 'debt.view' },
  { href: '/payments', label: 'Phiếu thu / chi', icon: '⇄', perm: 'debt.view' },
  { group: 'Danh mục' },
  { href: '/products', label: 'Hàng hóa', icon: '▣', perm: 'products.view' },
  { href: '/partners?type=customer', label: 'Khách hàng', icon: '☺', perm: 'partners.view' },
  { href: '/partners?type=supplier', label: 'Nhà cung cấp', icon: '⌂', perm: 'partners.view' },
  { group: 'Hệ thống' },
  { href: '/reports/nxt', label: 'Báo cáo nhập xuất tồn', icon: '▦', perm: 'reports' },
  { href: '/logs', label: 'Nhật ký thao tác', icon: '✎', perm: 'reports' },
  { href: '/users', label: 'Người dùng', icon: '⚑', perm: 'users' },
];

function nav(c) {
  const user = c.get('user');
  const url = new URL(c.req.url);
  const cur = url.pathname + url.search;
  const items = MENU.filter(m => m.group || !m.perm || can(user, m.perm));
  // Bỏ tiêu đề nhóm không còn mục nào
  const out = items.filter((m, i) => !m.group || (items[i + 1] && !items[i + 1].group));
  // Mục đang mở: mục có đường dẫn khớp dài nhất
  const matches = m => (m.href === '/' ? url.pathname === '/' : cur.startsWith(m.href));
  const active = out.filter(m => !m.group && matches(m)).sort((a, b) => b.href.length - a.href.length)[0];
  return out.map(m => m.group
    ? html`<div class="nav-group">${m.group}</div>`
    : html`<a href="${m.href}" class="${m === active ? 'active' : ''}"><span class="ic">${m.icon}</span>${m.label}</a>`);
}

export function layout(c, title, body, opts = {}) {
  const user = c.get('user');
  const flash = c.get('flash');
  return html`<!DOCTYPE html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Quản lý kho</title><link rel="stylesheet" href="/app.css"><link rel="icon" href="data:,"></head>
<body class="${opts.bare ? 'bare' : ''}">
${opts.bare ? '' : html`
<aside class="sidebar" id="sidebar">
  <div class="brand">KHO HÀNG</div>
  <nav>${nav(c)}</nav>
</aside>`}
<main>
  ${opts.bare ? '' : html`<header class="topbar">
    <button class="menu-btn" onclick="document.getElementById('sidebar').classList.toggle('open')">☰</button>
    <h1>${title}</h1>
    <div class="me">${user.full_name} <small>(${ROLES[user.role]})</small>
      <a href="/account">Đổi mật khẩu</a>
      <form method="post" action="/logout" class="inline"><button class="link">Đăng xuất</button></form>
    </div>
  </header>`}
  <div class="content">
    ${flash ? html`<div class="alert ${flash.type}">${flash.msg}</div>` : ''}
    ${body}
  </div>
</main>
${opts.scripts || ''}
</body></html>`;
}

export function errorPage(c, title, message) {
  if (!c.get('user')) return layout(c, title, html`<div class="card narrow"><h2>${title}</h2><p>${message}</p><a href="/login">Đăng nhập</a></div>`, { bare: true });
  return layout(c, title, html`<div class="card"><p>${message}</p><a class="btn" href="/">Về trang chủ</a></div>`);
}

export const options = (list, selected, valueKey = 'id', labelKey = 'name') =>
  list.map(o => html`<option value="${o[valueKey]}" ${String(o[valueKey]) === String(selected ?? '') ? 'selected' : ''}>${o[labelKey]}</option>`);

export function pager(c, page, total, size) {
  const pages = Math.ceil(total / size);
  if (pages <= 1) return '';
  const url = new URL(c.req.url);
  const link = p => { url.searchParams.set('page', p); return url.pathname + url.search; };
  return html`<div class="pager">
    ${page > 1 ? html`<a href="${link(page - 1)}">‹ Trước</a>` : ''}
    <span>Trang ${page}/${pages} · ${total} dòng</span>
    ${page < pages ? html`<a href="${link(page + 1)}">Sau ›</a>` : ''}
  </div>`;
}

export const STATUS_DOC = { active: 'Hiệu lực', cancelled: 'Đã hủy' };
export const STATUS_SERIAL = { in_stock: 'Trong kho', sold: 'Đã bán', cancelled: 'Đã hủy nhập' };
export const STATUS_WAR = {
  tiep_nhan: 'Tiếp nhận', dang_xu_ly: 'Đang xử lý', gui_ncc: 'Gửi hãng/NCC', da_xong: 'Đã xử lý xong, chờ trả', da_tra: 'Đã trả khách', tu_choi: 'Từ chối bảo hành',
};
export const badge = (text, kind = '') => html`<span class="badge ${kind}">${text}</span>`;
