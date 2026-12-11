// Kiểm thử toàn luồng trên máy chủ đang chạy (mặc định wrangler dev cổng 8787, D1 cục bộ trống).
// Chạy: npm run db:migrate:local && npx wrangler dev & npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';

function client() {
  const jar = new Map();
  async function req(path, { method = 'GET', form, json } = {}) {
    const headers = { origin: BASE, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
    let body;
    if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (json) { headers['content-type'] = 'application/json'; headers.accept = 'application/json'; body = JSON.stringify(json); }
    const r = await fetch(BASE + path, { method, headers, body, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) {
      const [kv] = sc.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (!v || /max-age=0/i.test(sc)) jar.delete(k); else jar.set(k, v);
    }
    const text = await r.text();
    return { status: r.status, location: r.headers.get('location'), text, json: () => JSON.parse(text) };
  }
  return req;
}

const admin = client();
const sale = client();
const tech = client();
const uniq = Date.now().toString().slice(-6);
let ids = {};

test('khởi tạo admin và đăng nhập', async () => {
  let r = await admin('/');
  assert.equal(r.status, 302);
  r = await admin('/setup');
  if (r.status === 200) {
    r = await admin('/setup', { method: 'POST', form: { full_name: 'Admin', username: 'admin', password: 'matkhau123' } });
    assert.equal(r.status, 302);
  } else {
    r = await admin('/login', { method: 'POST', form: { username: 'admin', password: 'matkhau123' } });
    assert.equal(r.status, 302);
  }
  r = await admin('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Tổng quan/);
});

test('chặn form gửi từ tên miền khác (CSRF)', async () => {
  const r = await fetch(BASE + '/login', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'username=a&password=b', redirect: 'manual' });
  assert.equal(r.status, 403);
});

test('tạo danh mục: hàng hóa, NCC, khách hàng', async () => {
  let r = await admin('/products/new', { method: 'POST', form: { sku: 'SSD' + uniq, name: 'SSD Samsung 980 1TB', category_id: '1', unit: 'Cái', warranty_months: '36', cost_price: '1.500.000', sale_price: '1.900.000', min_stock: '2', track_serial: '1' } });
  assert.equal(r.status, 302);
  r = await admin('/products/new', { method: 'POST', form: { sku: 'CAP' + uniq, name: 'Cáp mạng Cat6 (mét)', category_id: '4', unit: 'Mét', warranty_months: '0', cost_price: '5000', sale_price: '8000' } });
  assert.equal(r.status, 302);
  const prods = (await admin('/api/products')).json();
  ids.ssd = prods.find(p => p.sku === 'SSD' + uniq).id;
  ids.cap = prods.find(p => p.sku === 'CAP' + uniq).id;
  r = await admin('/partners/new', { method: 'POST', form: { type: 'supplier', code: 'NCC' + uniq, name: 'Công ty Phân phối ABC' } });
  assert.equal(r.status, 302);
  r = await admin('/partners/new', { method: 'POST', form: { type: 'customer', code: 'KH' + uniq, name: 'Anh Minh', phone: '0901234567' } });
  ids.sup = (await admin('/api/partners?type=supplier')).json().find(p => p.code === 'NCC' + uniq).id;
  ids.cus = (await admin('/api/partners?type=customer')).json().find(p => p.code === 'KH' + uniq).id;
  // Trùng mã -> báo lỗi
  r = await admin('/products/new', { method: 'POST', form: { sku: 'SSD' + uniq, name: 'Trùng' } });
  assert.equal(r.status, 302);
  r = await admin('/products');
  assert.match(r.text, /trùng/i);
});

test('nhập kho có serial, kiểm tra số serial = số lượng', async () => {
  const bad = await admin('/docs', { method: 'POST', json: { type: 'NHAP', partner_id: ids.sup, items: [{ product_id: ids.ssd, qty: 3, price: 1500000, serials: ['A1', 'A2'] }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.json().error, /số serial/);
  const r = await admin('/docs', { method: 'POST', json: { type: 'NHAP', partner_id: ids.sup, paid: 2000000, items: [
    { product_id: ids.ssd, qty: 3, price: 1500000, serials: [`S${uniq}1`, `S${uniq}2`, `S${uniq}3`] },
    { product_id: ids.cap, qty: 100, price: 5000 },
  ] } });
  assert.equal(r.status, 200, r.text);
  ids.pn = r.json().id;
  const prods = (await admin('/api/products')).json();
  assert.equal(prods.find(p => p.id === ids.ssd).stock, 3);
  assert.equal(prods.find(p => p.id === ids.cap).stock, 100);
  // Nhập trùng serial đang trong kho -> lỗi
  const dup = await admin('/docs', { method: 'POST', json: { type: 'NHAP', partner_id: ids.sup, items: [{ product_id: ids.ssd, qty: 1, price: 1, serials: [`S${uniq}1`] }] } });
  assert.equal(dup.status, 400);
});

test('xuất kho theo serial, chặn bán serial không có trong kho và tồn âm', async () => {
  let r = await admin('/docs', { method: 'POST', json: { type: 'XUAT', partner_id: ids.cus, items: [{ product_id: ids.ssd, qty: 1, price: 1900000, serials: ['KHONGCO'] }] } });
  assert.equal(r.status, 400);
  r = await admin('/docs', { method: 'POST', json: { type: 'XUAT', partner_id: ids.cus, items: [{ product_id: ids.cap, qty: 101, price: 8000 }] } });
  assert.equal(r.status, 400);
  assert.match(r.json().error, /không đủ/);
  r = await admin('/docs', { method: 'POST', json: { type: 'XUAT', partner_id: ids.cus, paid: 1000000, items: [
    { product_id: ids.ssd, qty: 2, price: 1900000, serials: [`S${uniq}1`, `S${uniq}2`] },
    { product_id: ids.cap, qty: 20, price: 8000 },
  ] } });
  assert.equal(r.status, 200, r.text);
  ids.px = r.json().id;
  r = await admin('/docs', { method: 'POST', json: { type: 'XUAT', partner_id: ids.cus, items: [{ product_id: ids.ssd, qty: 1, price: 1, serials: [`S${uniq}1`] }] } });
  assert.equal(r.status, 400);
  const scan = (await admin('/api/serials?q=' + `S${uniq}3`)).json();
  assert.equal(scan.length, 1);
  const page = await admin('/docs/' + ids.px);
  assert.match(page.text, new RegExp(`S${uniq}2`));
});

test('công nợ khách và NCC, phiếu thu', async () => {
  // Khách: 2*1.900.000 + 20*8.000 = 3.960.000 - 1.000.000 = 2.960.000
  let r = await admin('/debts/' + ids.cus);
  assert.match(r.text, /2\.960\.000/);
  r = await admin('/payments', { method: 'POST', form: { type: 'THU', partner_id: String(ids.cus), amount: '960.000', back: '/debts/' + ids.cus } });
  assert.equal(r.status, 302);
  r = await admin('/debts/' + ids.cus);
  assert.match(r.text, /2\.000\.000/);
  // NCC: 3*1.500.000 + 100*5.000 = 5.000.000 - 2.000.000 = 3.000.000
  r = await admin('/debts/' + ids.sup);
  assert.match(r.text, /3\.000\.000/);
});

test('bảo hành theo serial đã bán', async () => {
  let r = await admin('/serials?q=' + `S${uniq}1`);
  assert.match(r.text, /Còn BH đến/);
  const serialId = (r.text.match(/serial_id=(\d+)/) || [])[1];
  assert.ok(serialId);
  r = await admin('/warranty', { method: 'POST', form: { serial_id: serialId, product_id: String(ids.ssd), issue: 'Không nhận ổ', customer_name: 'Anh Minh' } });
  assert.equal(r.status, 302);
  ids.war = r.location.split('/').pop();
  r = await admin('/warranty/' + ids.war);
  assert.match(r.text, /Trong hạn BH/);
  r = await admin('/warranty/' + ids.war, { method: 'POST', form: { status: 'da_tra', solution: 'Đổi ổ mới', fee: '0' } });
  assert.equal(r.status, 302);
  r = await admin('/warranty/' + ids.war);
  assert.match(r.text, /Đã trả khách/);
});

test('hủy phiếu: không hủy được phiếu nhập khi serial đã bán; hủy phiếu xuất hoàn tồn', async () => {
  let r = await admin(`/docs/${ids.pn}/cancel`, { method: 'POST', form: {} });
  assert.equal(r.status, 302);
  r = await admin('/docs/' + ids.pn);
  assert.match(r.text, /đã xuất bớt|đã được xuất/);
  r = await admin(`/docs/${ids.px}/cancel`, { method: 'POST', form: {} });
  r = await admin('/docs/' + ids.px);
  assert.match(r.text, /Đã hủy/);
  const prods = (await admin('/api/products')).json();
  assert.equal(prods.find(p => p.id === ids.ssd).stock, 3);
  assert.equal(prods.find(p => p.id === ids.cap).stock, 100);
  // Hủy lần 2 -> báo đã hủy
  r = await admin(`/docs/${ids.px}/cancel`, { method: 'POST', form: {} });
  r = await admin('/docs/' + ids.px);
  assert.match(r.text, /đã bị hủy/);
  // Công nợ khách sau khi hủy phiếu xuất: chỉ còn phiếu thu 960.000 => -960.000
  r = await admin('/debts/' + ids.cus);
  assert.match(r.text, /-960\.000/);
});

test('báo cáo nhập xuất tồn và CSV', async () => {
  let r = await admin('/reports/nxt');
  assert.equal(r.status, 200);
  assert.match(r.text, /SSD Samsung/);
  r = await admin('/stock?csv=1');
  assert.match(r.text, /SSD Samsung/);
});

test('phân quyền: bán hàng không nhập kho, không quản lý người dùng; kỹ thuật không bán', async () => {
  let r = await admin('/users/new', { method: 'POST', form: { username: 'banhang' + uniq, full_name: 'NV Bán', role: 'banhang', password: 'banhang123' } });
  assert.equal(r.status, 302);
  r = await admin('/users/new', { method: 'POST', form: { username: 'kythuat' + uniq, full_name: 'KTV', role: 'kythuat', password: 'kythuat123' } });
  r = await sale('/login', { method: 'POST', form: { username: 'banhang' + uniq, password: 'banhang123' } });
  assert.equal(r.location, '/');
  assert.equal((await sale('/users')).status, 403);
  assert.equal((await sale('/docs/new?type=NHAP')).status, 403);
  assert.equal((await sale('/docs/new?type=XUAT')).status, 200);
  r = await sale('/docs', { method: 'POST', json: { type: 'NHAP', partner_id: ids.sup, items: [{ product_id: ids.cap, qty: 1, price: 1 }] } });
  assert.equal(r.status, 403);
  assert.equal((await sale('/reports/nxt')).status, 403);
  await tech('/login', { method: 'POST', form: { username: 'kythuat' + uniq, password: 'kythuat123' } });
  assert.equal((await tech('/warranty/new')).status, 200);
  assert.equal((await tech('/debts?type=customer')).status, 403);
  r = await tech('/docs', { method: 'POST', json: { type: 'XUAT', partner_id: ids.cus, items: [{ product_id: ids.cap, qty: 1, price: 1 }] } });
  assert.equal(r.status, 403);
});

test('khóa tài khoản thì đăng xuất ngay', async () => {
  const users = await admin('/users');
  const id = users.text.match(new RegExp(`banhang${uniq}[\\s\\S]*?href="/users/(\\d+)"`))[1];
  await admin('/users/' + id, { method: 'POST', form: { full_name: 'NV Bán', role: 'banhang' } });
  const r = await sale('/');
  assert.equal(r.status, 302);
});
