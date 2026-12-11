import { Hono } from 'hono';
import { layout, html, money, vnDate, STATUS_WAR, badge } from '../views/layout.js';
import { perm, can } from '../lib/auth.js';
import { today } from '../lib/util.js';

const r = new Hono();

r.get('/', perm(), async c => {
  const db = c.env.DB;
  const user = c.get('user');
  const month = today().slice(0, 7);
  const q = sql => db.prepare(sql);
  const [stats, low, docs, war, debt] = await db.batch([
    q(`SELECT
        (SELECT COUNT(*) FROM products WHERE active=1) AS products,
        (SELECT COALESCE(SUM(stock),0) FROM products) AS qty,
        (SELECT COALESCE(SUM(stock*cost_price),0) FROM products) AS value,
        (SELECT COALESCE(SUM(total),0) FROM stock_docs WHERE type='XUAT' AND status='active' AND substr(doc_date,1,7)='${month}') AS sales_month,
        (SELECT COALESCE(SUM(total),0) FROM stock_docs WHERE type='NHAP' AND status='active' AND substr(doc_date,1,7)='${month}') AS import_month,
        (SELECT COUNT(*) FROM warranty_tickets WHERE status NOT IN ('da_tra','tu_choi')) AS war_open`),
    q('SELECT id, sku, name, stock, min_stock, unit FROM products WHERE active=1 AND stock <= min_stock AND min_stock > 0 ORDER BY stock LIMIT 10'),
    q(`SELECT d.*, p.name AS partner FROM stock_docs d JOIN partners p ON p.id=d.partner_id ORDER BY d.id DESC LIMIT 8`),
    q(`SELECT w.*, pr.name AS product FROM warranty_tickets w JOIN products pr ON pr.id=w.product_id WHERE w.status NOT IN ('da_tra','tu_choi') ORDER BY w.received_date LIMIT 8`),
    q(`SELECT
        (SELECT COALESCE(SUM(total),0) FROM stock_docs WHERE type='XUAT' AND status='active') - (SELECT COALESCE(SUM(amount),0) FROM payments WHERE type='THU' AND status='active') AS receivable,
        (SELECT COALESCE(SUM(total),0) FROM stock_docs WHERE type='NHAP' AND status='active') - (SELECT COALESCE(SUM(amount),0) FROM payments WHERE type='CHI' AND status='active') AS payable`),
  ]);
  const s = stats.results[0];
  const d = debt.results[0];
  return c.html(layout(c, 'Tổng quan', html`
<div class="stats">
  <div class="stat"><span>Mặt hàng</span><b>${money(s.products)}</b></div>
  <div class="stat"><span>Tổng số lượng tồn</span><b>${money(s.qty)}</b></div>
  ${can(user, 'reports') ? html`<div class="stat"><span>Giá trị tồn (giá vốn)</span><b>${money(s.value)} ₫</b></div>` : ''}
  <div class="stat"><span>Bán ra tháng này</span><b>${money(s.sales_month)} ₫</b></div>
  ${can(user, 'debt.view') ? html`
  <div class="stat"><span>Khách hàng đang nợ</span><b>${money(d.receivable)} ₫</b></div>
  <div class="stat"><span>Đang nợ nhà cung cấp</span><b>${money(d.payable)} ₫</b></div>` : ''}
  <div class="stat"><span>Bảo hành đang xử lý</span><b>${s.war_open}</b></div>
</div>
<div class="grid2">
  <div class="card"><h3>Hàng sắp hết (dưới mức tối thiểu)</h3>
    ${low.results.length ? html`<table><tr><th>Mã</th><th>Tên hàng</th><th class="r">Tồn</th><th class="r">Tối thiểu</th></tr>
      ${low.results.map(p => html`<tr><td>${p.sku}</td><td>${p.name}</td><td class="r red">${p.stock}</td><td class="r">${p.min_stock}</td></tr>`)}</table>`
      : html`<p class="muted">Không có mặt hàng nào dưới mức tối thiểu.</p>`}
  </div>
  <div class="card"><h3>Bảo hành chưa trả khách</h3>
    ${war.results.length ? html`<table><tr><th>Mã</th><th>Sản phẩm</th><th>Ngày nhận</th><th>Trạng thái</th></tr>
      ${war.results.map(w => html`<tr><td><a href="/warranty/${w.id}">${w.code}</a></td><td>${w.product}</td><td>${vnDate(w.received_date)}</td><td>${badge(STATUS_WAR[w.status], w.status)}</td></tr>`)}</table>`
      : html`<p class="muted">Không có phiếu bảo hành đang mở.</p>`}
  </div>
</div>
${can(user, 'stock.view') ? html`<div class="card"><h3>Phiếu gần đây</h3>
  <table><tr><th>Mã phiếu</th><th>Loại</th><th>Ngày</th><th>Đối tác</th><th class="r">Tổng tiền</th></tr>
  ${docs.results.map(x => html`<tr class="${x.status === 'cancelled' ? 'cancelled' : ''}"><td><a href="/docs/${x.id}">${x.code}</a></td><td>${x.type === 'NHAP' ? 'Nhập' : 'Xuất'}</td><td>${vnDate(x.doc_date)}</td><td>${x.partner}</td><td class="r">${money(x.total)}</td></tr>`)}
  </table></div>` : ''}
`));
});

export default r;
