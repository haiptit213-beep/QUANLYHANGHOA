// Nghiệp vụ kho: nhập/xuất theo serial, hủy phiếu, thu chi, công nợ.
// D1 không có transaction tương tác, nên mỗi nghiệp vụ được gom thành một db.batch()
// (chạy nguyên khối: lỗi một câu thì hoàn tác cả khối). Các trigger và CHECK trong
// cơ sở dữ liệu chặn bán trùng serial và tồn âm khi nhiều người thao tác cùng lúc.
import { BizError, today, addMonths, isDate, int, str, parseSerials, nextCode, logStmt } from './util.js';

export function mapDbError(e) {
  const m = String(e && (e.cause?.message || e.message) || '');
  if (m.includes('SERIAL_NOT_IN_STOCK')) return new BizError('Có serial vừa được người khác xuất/xử lý. Vui lòng kiểm tra lại.');
  if (m.includes('SERIAL_ALREADY_IN_STOCK')) return new BizError('Có serial đã nằm trong kho (vừa được nhập bởi người khác).');
  if (m.includes('DOC_ALREADY_CANCELLED')) return new BizError('Phiếu đã bị hủy trước đó.');
  if (m.includes('CHECK constraint failed') && m.includes('stock')) return new BizError('Tồn kho không đủ (có thể người khác vừa xuất hàng).');
  if (m.includes('UNIQUE constraint failed')) return new BizError('Dữ liệu bị trùng (mã đã tồn tại).');
  return null;
}

const isCodeClash = e => /UNIQUE constraint failed: (stock_docs|payments|warranty_tickets)\.code/.test(String(e?.cause?.message || e?.message));

// Chạy batch, tự sinh lại mã nếu hai người tạo phiếu cùng lúc bị trùng mã
async function runWithCode(db, prefix, table, build) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const code = await nextCode(db, prefix, table);
    try {
      await db.batch(await build(code));
      return code;
    } catch (e) {
      if (isCodeClash(e) && attempt < 3) continue;
      throw mapDbError(e) || e;
    }
  }
}

const docIdSql = '(SELECT id FROM stock_docs WHERE code=?)';

/**
 * Tạo phiếu nhập (NHAP) hoặc xuất (XUAT).
 * data: { type, partner_id, doc_date, note, paid, method, items: [{product_id, qty, price, serials}] }
 * Trả về id phiếu.
 */
export async function createStockDoc(db, data, user) {
  const type = data.type;
  if (!['NHAP', 'XUAT'].includes(type)) throw new BizError('Loại phiếu không hợp lệ');
  const partner = await db.prepare('SELECT * FROM partners WHERE id=?').bind(int(data.partner_id)).first();
  if (!partner) throw new BizError(type === 'NHAP' ? 'Chưa chọn nhà cung cấp' : 'Chưa chọn khách hàng');
  if (partner.type !== (type === 'NHAP' ? 'supplier' : 'customer')) throw new BizError('Đối tác không đúng loại');
  const docDate = isDate(data.doc_date) ? data.doc_date : today();
  const rawItems = (data.items || []).filter(it => int(it.product_id) > 0);
  if (!rawItems.length) throw new BizError('Phiếu chưa có hàng hóa');
  if (rawItems.length > 200) throw new BizError('Một phiếu tối đa 200 dòng');
  const paid = int(data.paid);
  if (paid < 0) throw new BizError('Số tiền thanh toán không hợp lệ');

  // Kiểm tra trước để báo lỗi dễ hiểu
  const lines = [];
  const seen = new Set();
  const needQty = new Map();
  for (const it of rawItems) {
    const p = await db.prepare('SELECT * FROM products WHERE id=?').bind(int(it.product_id)).first();
    if (!p) throw new BizError('Hàng hóa không tồn tại');
    const qty = int(it.qty);
    const price = int(it.price);
    if (!(qty > 0)) throw new BizError(`Số lượng của "${p.name}" phải lớn hơn 0`);
    if (price < 0) throw new BizError(`Đơn giá của "${p.name}" không hợp lệ`);
    const serials = p.track_serial ? parseSerials(it.serials) : [];
    const serialRows = [];
    if (p.track_serial) {
      if (serials.length !== qty) throw new BizError(`"${p.name}": số serial (${serials.length}) phải bằng số lượng (${qty})`);
      for (const s of serials) {
        if (s.length > 100) throw new BizError(`Serial quá dài: ${s.slice(0, 30)}...`);
        const k = p.id + '|' + s.toUpperCase();
        if (seen.has(k)) throw new BizError(`Serial ${s} bị lặp trong phiếu`);
        seen.add(k);
        const row = await db.prepare('SELECT * FROM serials WHERE product_id=? AND serial=?').bind(p.id, s).first();
        if (type === 'NHAP' && row && row.status === 'in_stock') throw new BizError(`Serial ${s} (${p.name}) đang có trong kho`);
        if (type === 'XUAT' && (!row || row.status !== 'in_stock')) throw new BizError(`Serial ${s} (${p.name}) không có trong kho`);
        serialRows.push({ serial: s, row });
      }
    }
    needQty.set(p.id, (needQty.get(p.id) || 0) + qty);
    if (type === 'XUAT' && p.stock < needQty.get(p.id)) throw new BizError(`"${p.name}" chỉ còn ${p.stock} ${p.unit}, không đủ để xuất ${needQty.get(p.id)}`);
    lines.push({ p, qty, price, amount: qty * price, serialRows });
  }
  const total = lines.reduce((s, l) => s + l.amount, 0);

  const code = await runWithCode(db, type === 'NHAP' ? 'PN' : 'PX', 'stock_docs', async code => {
    const st = [];
    st.push(db.prepare('INSERT INTO stock_docs (code,type,partner_id,doc_date,note,total,created_by) VALUES (?,?,?,?,?,?,?)')
      .bind(code, type, partner.id, docDate, str(data.note) || null, total, user.id));
    lines.forEach((l, idx) => {
      const lineNo = idx + 1;
      st.push(db.prepare(`INSERT INTO stock_doc_items (doc_id,line_no,product_id,qty,price,amount) VALUES (${docIdSql},?,?,?,?,?)`)
        .bind(code, lineNo, l.p.id, l.qty, l.price, l.amount));
      st.push(db.prepare(`UPDATE products SET stock = stock ${type === 'NHAP' ? '+' : '-'} ? WHERE id=?`).bind(l.qty, l.p.id));
      for (const { serial, row } of l.serialRows) {
        if (type === 'NHAP') {
          const supWar = addMonths(docDate, l.p.warranty_months);
          if (row) {
            st.push(db.prepare(`UPDATE serials SET status='in_stock', import_doc_id=${docIdSql}, export_doc_id=NULL, supplier_id=?, customer_id=NULL,
              import_date=?, sold_date=NULL, supplier_warranty_until=?, warranty_until=NULL WHERE id=?`).bind(code, partner.id, docDate, supWar, row.id));
          } else {
            st.push(db.prepare(`INSERT INTO serials (product_id,serial,status,import_doc_id,supplier_id,import_date,supplier_warranty_until)
              VALUES (?,?,'in_stock',${docIdSql},?,?,?)`).bind(l.p.id, serial, code, partner.id, docDate, supWar));
          }
        } else {
          st.push(db.prepare(`UPDATE serials SET status='sold', export_doc_id=${docIdSql}, customer_id=?, sold_date=?, warranty_until=? WHERE id=?`)
            .bind(code, partner.id, docDate, addMonths(docDate, l.p.warranty_months), row.id));
        }
        st.push(db.prepare(`INSERT INTO doc_item_serials (item_id, serial_id) VALUES (
            (SELECT i.id FROM stock_doc_items i JOIN stock_docs d ON d.id=i.doc_id WHERE d.code=? AND i.line_no=?),
            (SELECT id FROM serials WHERE product_id=? AND serial=?))`).bind(code, lineNo, l.p.id, serial));
      }
    });
    if (paid > 0) {
      const payType = type === 'NHAP' ? 'CHI' : 'THU';
      const payCode = await nextCode(db, payType === 'THU' ? 'PT' : 'PC', 'payments');
      st.push(db.prepare(`INSERT INTO payments (code,type,partner_id,amount,method,pay_date,doc_id,note,created_by) VALUES (?,?,?,?,?,?,${docIdSql},?,?)`)
        .bind(payCode, payType, partner.id, paid, str(data.method) || 'Tiền mặt', docDate, code, 'Thanh toán ' + code, user.id));
    }
    st.push(logStmt(db, user.id, type === 'NHAP' ? 'Lập phiếu nhập' : 'Lập phiếu xuất', `${code} - ${partner.name} - ${total}`));
    return st;
  });
  return (await db.prepare('SELECT id FROM stock_docs WHERE code=?').bind(code).first()).id;
}

export async function cancelStockDoc(db, docId, user) {
  const doc = await db.prepare('SELECT * FROM stock_docs WHERE id=?').bind(docId).first();
  if (!doc) throw new BizError('Không tìm thấy phiếu');
  if (doc.status !== 'active') throw new BizError('Phiếu đã bị hủy trước đó');
  const { results: items } = await db.prepare('SELECT i.*, p.name, p.track_serial, p.stock FROM stock_doc_items i JOIN products p ON p.id=i.product_id WHERE doc_id=?').bind(docId).all();

  // Trạng thái phiếu đổi đầu tiên: trigger chặn hai người cùng hủy một phiếu
  const st = [db.prepare("UPDATE stock_docs SET status='cancelled' WHERE id=?").bind(docId)];
  for (const it of items) {
    const { results: serials } = await db.prepare('SELECT s.* FROM doc_item_serials ds JOIN serials s ON s.id=ds.serial_id WHERE ds.item_id=?').bind(it.id).all();
    if (doc.type === 'NHAP') {
      if (it.stock < it.qty) throw new BizError(`"${it.name}" đã xuất bớt, không thể hủy phiếu nhập`);
      for (const s of serials) {
        if (s.status !== 'in_stock' || s.import_doc_id !== doc.id) throw new BizError(`Serial ${s.serial} đã được xuất/xử lý, không thể hủy phiếu nhập`);
        st.push(db.prepare("UPDATE serials SET status='cancelled' WHERE id=?").bind(s.id));
      }
      st.push(db.prepare('UPDATE products SET stock = stock - ? WHERE id=?').bind(it.qty, it.product_id));
    } else {
      for (const s of serials) {
        if (s.status !== 'sold' || s.export_doc_id !== doc.id) throw new BizError(`Serial ${s.serial} đã thay đổi trạng thái, không thể hủy phiếu xuất`);
        st.push(db.prepare("UPDATE serials SET status='in_stock', export_doc_id=NULL, customer_id=NULL, sold_date=NULL, warranty_until=NULL WHERE id=? AND status='sold'").bind(s.id));
      }
      st.push(db.prepare('UPDATE products SET stock = stock + ? WHERE id=?').bind(it.qty, it.product_id));
    }
  }
  st.push(db.prepare("UPDATE payments SET status='cancelled' WHERE doc_id=? AND status='active'").bind(docId));
  st.push(logStmt(db, user.id, 'Hủy phiếu', doc.code));
  try { await db.batch(st); } catch (e) { throw mapDbError(e) || e; }
}

export async function createPayment(db, data, user) {
  const partner = await db.prepare('SELECT * FROM partners WHERE id=?').bind(int(data.partner_id)).first();
  if (!partner) throw new BizError('Chưa chọn đối tác');
  const amount = int(data.amount);
  if (!(amount > 0)) throw new BizError('Số tiền phải lớn hơn 0');
  const type = data.type;
  if (!['THU', 'CHI'].includes(type)) throw new BizError('Loại phiếu không hợp lệ');
  const payDate = isDate(data.pay_date) ? data.pay_date : today();
  const code = await runWithCode(db, type === 'THU' ? 'PT' : 'PC', 'payments', async code => [
    db.prepare('INSERT INTO payments (code,type,partner_id,amount,method,pay_date,note,created_by) VALUES (?,?,?,?,?,?,?,?)')
      .bind(code, type, partner.id, amount, str(data.method) || 'Tiền mặt', payDate, str(data.note) || null, user.id),
    logStmt(db, user.id, type === 'THU' ? 'Lập phiếu thu' : 'Lập phiếu chi', `${code} - ${partner.name} - ${amount}`),
  ]);
  return code;
}

export async function cancelPayment(db, id, user) {
  const p = await db.prepare('SELECT * FROM payments WHERE id=?').bind(id).first();
  if (!p) throw new BizError('Không tìm thấy phiếu');
  if (p.status !== 'active') throw new BizError('Phiếu đã bị hủy');
  if (p.doc_id) throw new BizError('Phiếu này lập kèm phiếu nhập/xuất. Hãy hủy phiếu nhập/xuất tương ứng.');
  try {
    await db.batch([
      db.prepare("UPDATE payments SET status='cancelled' WHERE id=?").bind(id),
      logStmt(db, user.id, 'Hủy phiếu thu/chi', p.code),
    ]);
  } catch (e) { throw mapDbError(e) || e; }
}

export async function createWarrantyTicket(db, data, user) {
  const product = await db.prepare('SELECT * FROM products WHERE id=?').bind(int(data.product_id)).first();
  if (!product) throw new BizError('Chưa chọn sản phẩm');
  const issue = str(data.issue);
  if (!issue) throw new BizError('Chưa nhập tình trạng lỗi');
  let serial = null;
  if (int(data.serial_id)) serial = await db.prepare('SELECT * FROM serials WHERE id=?').bind(int(data.serial_id)).first();
  const received = isDate(data.received_date) ? data.received_date : today();
  const inWarranty = serial && serial.warranty_until ? (serial.warranty_until >= received ? 1 : 0) : (data.in_warranty ? 1 : 0);
  const customerId = serial?.customer_id || int(data.customer_id) || null;
  const code = await runWithCode(db, 'BH', 'warranty_tickets', async code => [
    db.prepare(`INSERT INTO warranty_tickets (code,serial_id,product_id,serial_text,customer_id,customer_name,customer_phone,received_date,issue,accessories,in_warranty,technician,created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(code, serial?.id || null, product.id, serial?.serial || str(data.serial_text) || null, customerId,
      str(data.customer_name) || null, str(data.customer_phone) || null, received, issue, str(data.accessories) || null, inWarranty, str(data.technician) || null, user.id),
    logStmt(db, user.id, 'Tiếp nhận bảo hành', code),
  ]);
  return (await db.prepare('SELECT id FROM warranty_tickets WHERE code=?').bind(code).first()).id;
}

// Số dư công nợ: dương = khách nợ mình (khách hàng) / mình nợ NCC (nhà cung cấp)
export const BALANCE_SQL = `(
  (SELECT COALESCE(SUM(total),0) FROM stock_docs d WHERE d.partner_id=pt.id AND d.status='active') -
  (SELECT COALESCE(SUM(amount),0) FROM payments y WHERE y.partner_id=pt.id AND y.status='active'))`;

export async function partnerLedger(db, partnerId) {
  const { results } = await db.prepare(`
    SELECT 'doc' AS kind, id, code, type, doc_date AS date, total AS debit, 0 AS credit, note, created_at FROM stock_docs WHERE partner_id=? AND status='active'
    UNION ALL
    SELECT 'pay', id, code, type, pay_date, 0, amount, note, created_at FROM payments WHERE partner_id=? AND status='active'
    ORDER BY date, created_at`).bind(partnerId, partnerId).all();
  let bal = 0;
  for (const r of results) { bal += r.debit - r.credit; r.balance = bal; }
  return results;
}
