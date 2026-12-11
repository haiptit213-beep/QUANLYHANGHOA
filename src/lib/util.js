// Tiện ích chung
export class BizError extends Error {}

const VN_OFFSET = 7 * 3600e3;

export function today() {
  return new Date(Date.now() + VN_OFFSET).toISOString().slice(0, 10);
}

export function addMonths(dateStr, months) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + Number(months || 0), 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

export function isDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

export const money = n => Number(n || 0).toLocaleString('vi-VN');
export const vnDate = s => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
export const int = (v, def = 0) => {
  const n = parseInt(String(v ?? '').replace(/[.,\s]/g, ''), 10);
  return Number.isFinite(n) ? n : def;
};
export const str = v => (v == null ? '' : String(v).trim());

export function parseSerials(text) {
  if (Array.isArray(text)) return text.map(s => String(s).trim()).filter(Boolean);
  return String(text || '').split(/[\n,;\t]+/).map(s => s.trim()).filter(Boolean);
}

// Mã chứng từ dạng PN2612-0001 (tiền tố + năm tháng + số thứ tự)
export async function nextCode(db, prefix, table) {
  const ym = today().slice(2, 7).replace('-', '');
  const p = `${prefix}${ym}-`;
  const row = await db.prepare(`SELECT code FROM ${table} WHERE code LIKE ? ORDER BY code DESC LIMIT 1`).bind(p + '%').first();
  const n = row ? parseInt(row.code.slice(p.length), 10) + 1 : 1;
  return p + String(n).padStart(4, '0');
}

export function logStmt(db, userId, action, detail) {
  return db.prepare('INSERT INTO activity_logs (user_id, action, detail) VALUES (?,?,?)').bind(userId, action, detail ?? null);
}

export function csvEscape(v) {
  const s = v == null ? '' : String(v);
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function toCsv(headers, rows) {
  return '﻿' + [headers, ...rows].map(r => r.map(csvEscape).join(',')).join('\r\n');
}
