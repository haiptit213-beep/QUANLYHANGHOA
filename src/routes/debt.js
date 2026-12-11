import { Hono } from 'hono';
import { layout, html, money, vnDate, options, pager, badge, STATUS_DOC } from '../views/layout.js';
import { perm, can } from '../lib/auth.js';
import { int, str, today, isDate, toCsv } from '../lib/util.js';
import { BALANCE_SQL, partnerLedger, createPayment, cancelPayment } from '../lib/services.js';

const r = new Hono();
const PAGE = 50;

r.get('/debts', perm('debt.view'), async c => {
  const db = c.env.DB;
  const type = c.req.query('type') === 'supplier' ? 'supplier' : 'customer';
  const q = str(c.req.query('q'));
  const all = c.req.query('all') === '1';
  const args = [type];
  let w = 'pt.type=?';
  if (q) { w += ' AND (pt.code LIKE ? OR pt.name LIKE ? OR pt.phone LIKE ?)'; args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const { results } = await db.prepare(`SELECT * FROM (SELECT pt.*, ${BALANCE_SQL} AS balance FROM partners pt WHERE ${w}) ${all ? '' : 'WHERE balance <> 0'} ORDER BY balance DESC`).bind(...args).all();
  const title = type === 'customer' ? 'Công nợ khách hàng (phải thu)' : 'Công nợ nhà cung cấp (phải trả)';
  if (c.req.query('csv')) {
    return c.body(toCsv(['Mã', 'Tên', 'Điện thoại', 'Số dư nợ'], results.map(p => [p.code, p.name, p.phone, p.balance])), 200,
      { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="cong-no-${type}-${today()}.csv"` });
  }
  const total = results.reduce((s, p) => s + p.balance, 0);
  return c.html(layout(c, title, html`
<div class="toolbar"><form class="filters"><input type="hidden" name="type" value="${type}"><input name="q" value="${q}" placeholder="Tìm mã, tên, SĐT...">
  <label class="check"><input type="checkbox" name="all" value="1" ${all ? 'checked' : ''}> Hiện cả đối tác hết nợ</label><button class="btn">Lọc</button></form>
  <a class="btn" href="/debts?type=${type}&csv=1">Xuất Excel (CSV)</a></div>
<div class="card"><table>
  <tr><th>Mã</th><th>Tên</th><th>Điện thoại</th><th class="r">${type === 'customer' ? 'Khách còn nợ' : 'Mình còn nợ'}</th><th></th></tr>
  ${results.map(p => html`<tr><td>${p.code}</td><td>${p.name}</td><td>${p.phone || ''}</td><td class="r ${p.balance < 0 ? 'green' : ''}"><b>${money(p.balance)}</b></td>
    <td><a href="/debts/${p.id}">Chi tiết / ${type === 'customer' ? 'thu tiền' : 'trả tiền'}</a></td></tr>`)}
  <tr class="total"><td colspan="3">Tổng</td><td class="r">${money(total)}</td><td></td></tr>
</table><p class="muted">Số âm nghĩa là ${type === 'customer' ? 'khách đã trả dư (mình đang giữ tiền của khách)' : 'mình đã trả dư cho nhà cung cấp'}.</p></div>`));
});

r.get('/debts/:id', perm('debt.view'), async c => {
  const db = c.env.DB;
  const p = await db.prepare('SELECT * FROM partners WHERE id=?').bind(int(c.req.param('id'))).first();
  if (!p) return c.notFound();
  const rows = await partnerLedger(db, p.id);
  const bal = rows.length ? rows[rows.length - 1].balance : 0;
  const isCus = p.type === 'customer';
  const payType = isCus ? 'THU' : 'CHI';
  return c.html(layout(c, 'Sổ công nợ: ' + p.name, html`
<div class="stats"><div class="stat"><span>${isCus ? 'Khách còn nợ' : 'Mình còn nợ NCC'}</span><b>${money(bal)} ₫</b></div>
  <div class="stat"><span>Điện thoại</span><b>${p.phone || '-'}</b></div></div>
${can(c.get('user'), 'payment.edit') ? html`<form method="post" action="/payments" class="card form-grid">
  <h3 class="full">${isCus ? 'Lập phiếu thu tiền khách' : 'Lập phiếu chi trả nhà cung cấp'}</h3>
  <input type="hidden" name="type" value="${payType}"><input type="hidden" name="partner_id" value="${p.id}"><input type="hidden" name="back" value="/debts/${p.id}">
  <label>Số tiền *<input name="amount" class="money" required value="${bal > 0 ? bal : ''}"></label>
  <label>Ngày<input type="date" name="pay_date" value="${today()}"></label>
  <label>Hình thức<select name="method"><option>Tiền mặt</option><option>Chuyển khoản</option><option>Thẻ</option></select></label>
  <label>Ghi chú<input name="note"></label>
  <div class="full"><button class="btn primary">Lưu phiếu ${isCus ? 'thu' : 'chi'}</button></div>
</form>` : ''}
<div class="card"><h3>Chi tiết phát sinh</h3><table>
  <tr><th>Ngày</th><th>Chứng từ</th><th>Diễn giải</th><th class="r">Phát sinh nợ</th><th class="r">Đã thanh toán</th><th class="r">Số dư</th></tr>
  ${rows.map(x => html`<tr><td>${vnDate(x.date)}</td>
    <td>${x.kind === 'doc' ? html`<a href="/docs/${x.id}">${x.code}</a>` : x.code}</td>
    <td>${x.kind === 'doc' ? (x.type === 'XUAT' ? 'Bán hàng' : 'Nhập hàng') : (x.type === 'THU' ? 'Thu tiền' : 'Chi tiền')} ${x.note ? '· ' + x.note : ''}</td>
    <td class="r">${x.debit ? money(x.debit) : ''}</td><td class="r">${x.credit ? money(x.credit) : ''}</td><td class="r"><b>${money(x.balance)}</b></td></tr>`)}
</table></div>`));
});

r.get('/payments', perm('debt.view'), async c => {
  const db = c.env.DB;
  const type = ['THU', 'CHI'].includes(c.req.query('type')) ? c.req.query('type') : '';
  const from = isDate(c.req.query('from')) ? c.req.query('from') : '';
  const to = isDate(c.req.query('to')) ? c.req.query('to') : '';
  const page = Math.max(1, int(c.req.query('page'), 1));
  const where = ['1=1'], args = [];
  if (type) { where.push('y.type=?'); args.push(type); }
  if (from) { where.push('y.pay_date>=?'); args.push(from); }
  if (to) { where.push('y.pay_date<=?'); args.push(to); }
  const w = where.join(' AND ');
  const [{ results: rows }, { results: [cnt] }, { results: partners }] = await db.batch([
    db.prepare(`SELECT y.*, p.name partner, u.full_name creator, d.code doc_code FROM payments y JOIN partners p ON p.id=y.partner_id
      LEFT JOIN users u ON u.id=y.created_by LEFT JOIN stock_docs d ON d.id=y.doc_id WHERE ${w} ORDER BY y.pay_date DESC, y.id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).bind(...args),
    db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN status='active' AND type='THU' THEN amount END),0) thu, COALESCE(SUM(CASE WHEN status='active' AND type='CHI' THEN amount END),0) chi FROM payments y WHERE ${w}`).bind(...args),
    db.prepare(`SELECT id, (CASE type WHEN 'customer' THEN 'KH: ' ELSE 'NCC: ' END) || name AS name FROM partners WHERE active=1 ORDER BY type, name`),
  ]);
  const user = c.get('user');
  return c.html(layout(c, 'Phiếu thu / chi', html`
<div class="toolbar"><form class="filters">
  <select name="type"><option value="">Thu và chi</option><option value="THU" ${type === 'THU' ? 'selected' : ''}>Phiếu thu</option><option value="CHI" ${type === 'CHI' ? 'selected' : ''}>Phiếu chi</option></select>
  <input type="date" name="from" value="${from}"> <input type="date" name="to" value="${to}"><button class="btn">Lọc</button></form></div>
${can(user, 'payment.edit') ? html`<details class="card"><summary><b>+ Lập phiếu thu / chi</b></summary>
<form method="post" action="/payments" class="form-grid">
  <label>Loại<select name="type"><option value="THU">Thu tiền khách hàng</option><option value="CHI">Chi trả nhà cung cấp</option></select></label>
  <label>Đối tác *<select name="partner_id" required><option value="">-- chọn --</option>${options(partners, '')}</select></label>
  <label>Số tiền *<input name="amount" class="money" required></label>
  <label>Ngày<input type="date" name="pay_date" value="${today()}"></label>
  <label>Hình thức<select name="method"><option>Tiền mặt</option><option>Chuyển khoản</option><option>Thẻ</option></select></label>
  <label>Ghi chú<input name="note"></label>
  <div class="full"><button class="btn primary">Lưu</button></div>
</form></details>` : ''}
<div class="card"><table>
  <tr><th>Mã</th><th>Ngày</th><th>Loại</th><th>Đối tác</th><th class="r">Số tiền</th><th>Hình thức</th><th>Ghi chú</th><th>Người lập</th><th>Trạng thái</th><th></th></tr>
  ${rows.map(y => html`<tr class="${y.status === 'cancelled' ? 'cancelled' : ''}"><td>${y.code}</td><td>${vnDate(y.pay_date)}</td><td>${y.type === 'THU' ? 'Thu' : 'Chi'}</td>
    <td><a href="/debts/${y.partner_id}">${y.partner}</a></td><td class="r">${money(y.amount)}</td><td>${y.method}</td>
    <td>${y.doc_code ? html`<a href="/docs/${y.doc_id}">${y.doc_code}</a> ` : ''}${y.note || ''}</td><td>${y.creator || ''}</td><td>${badge(STATUS_DOC[y.status], y.status)}</td>
    <td>${y.status === 'active' && !y.doc_id && can(user, 'docs.cancel') ? html`<form method="post" action="/payments/${y.id}/cancel" class="inline" onsubmit="return confirm('Hủy phiếu ${y.code}?')"><button class="link red">Hủy</button></form>` : ''}</td></tr>`)}
  <tr class="total"><td colspan="4">Tổng thu / tổng chi</td><td class="r" colspan="2">${money(cnt.thu)} / ${money(cnt.chi)}</td><td colspan="4"></td></tr>
</table>${pager(c, page, cnt.n, PAGE)}
<p class="muted">Phiếu thu/chi lập kèm phiếu nhập/xuất sẽ tự hủy khi hủy phiếu nhập/xuất đó.</p></div>`));
});

r.post('/payments', perm('payment.edit'), async c => {
  const b = await c.req.parseBody();
  const code = await createPayment(c.env.DB, b, c.get('user'));
  c.flash('success', 'Đã lưu phiếu ' + code);
  const back = String(b.back || '');
  return c.redirect(back.startsWith('/debts/') ? back : '/payments');
});

r.post('/payments/:id/cancel', perm('docs.cancel'), async c => {
  await cancelPayment(c.env.DB, int(c.req.param('id')), c.get('user'));
  c.flash('success', 'Đã hủy phiếu');
  return c.redirect('/payments');
});

export default r;
