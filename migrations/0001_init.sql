-- Cấu trúc dữ liệu hệ thống quản lý kho (Cloudflare D1 / SQLite)
-- Giờ lưu theo giờ Việt Nam (UTC+7)

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+7 hours'))
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  sku TEXT UNIQUE NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id),
  brand TEXT,
  unit TEXT NOT NULL DEFAULT 'Cái',
  track_serial INTEGER NOT NULL DEFAULT 1,
  warranty_months INTEGER NOT NULL DEFAULT 12,
  cost_price INTEGER NOT NULL DEFAULT 0,
  sale_price INTEGER NOT NULL DEFAULT 0,
  min_stock INTEGER NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),  -- tồn hiện tại, không cho âm
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE partners (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('customer','supplier')),
  code TEXT UNIQUE NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  tax_code TEXT,
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE stock_docs (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('NHAP','XUAT')),
  partner_id INTEGER NOT NULL REFERENCES partners(id),
  doc_date TEXT NOT NULL,
  note TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','+7 hours'))
);
CREATE INDEX idx_docs_partner ON stock_docs(partner_id);
CREATE INDEX idx_docs_date ON stock_docs(doc_date);

CREATE TABLE stock_doc_items (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES stock_docs(id),
  line_no INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  price INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  UNIQUE (doc_id, line_no)
);
CREATE INDEX idx_items_product ON stock_doc_items(product_id);

-- status: in_stock (trong kho), sold (đã bán), cancelled (phiếu nhập bị hủy)
CREATE TABLE serials (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  serial TEXT NOT NULL COLLATE NOCASE,
  status TEXT NOT NULL DEFAULT 'in_stock',
  import_doc_id INTEGER REFERENCES stock_docs(id),
  export_doc_id INTEGER REFERENCES stock_docs(id),
  supplier_id INTEGER REFERENCES partners(id),
  customer_id INTEGER REFERENCES partners(id),
  import_date TEXT,
  sold_date TEXT,
  supplier_warranty_until TEXT,
  warranty_until TEXT,
  UNIQUE (product_id, serial)
);
CREATE INDEX idx_serial_text ON serials(serial);

CREATE TABLE doc_item_serials (
  item_id INTEGER NOT NULL REFERENCES stock_doc_items(id),
  serial_id INTEGER NOT NULL REFERENCES serials(id),
  PRIMARY KEY (item_id, serial_id)
);

-- Ràng buộc chống bán trùng / nhập trùng serial khi nhiều người thao tác cùng lúc
CREATE TRIGGER trg_serial_sell BEFORE UPDATE OF status ON serials
WHEN NEW.status = 'sold' AND OLD.status <> 'in_stock'
BEGIN SELECT RAISE(ABORT, 'SERIAL_NOT_IN_STOCK'); END;

CREATE TRIGGER trg_serial_reimport BEFORE UPDATE OF status, import_doc_id ON serials
WHEN NEW.status = 'in_stock' AND OLD.status = 'in_stock' AND NEW.import_doc_id IS NOT OLD.import_doc_id
BEGIN SELECT RAISE(ABORT, 'SERIAL_ALREADY_IN_STOCK'); END;

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('THU','CHI')),
  partner_id INTEGER NOT NULL REFERENCES partners(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL DEFAULT 'Tiền mặt',
  pay_date TEXT NOT NULL,
  doc_id INTEGER REFERENCES stock_docs(id),
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','+7 hours'))
);
CREATE INDEX idx_pay_partner ON payments(partner_id);

-- status: tiep_nhan, dang_xu_ly, gui_ncc, da_xong, da_tra, tu_choi
CREATE TABLE warranty_tickets (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  serial_id INTEGER REFERENCES serials(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  serial_text TEXT,
  customer_id INTEGER REFERENCES partners(id),
  customer_name TEXT,
  customer_phone TEXT,
  received_date TEXT NOT NULL,
  issue TEXT NOT NULL,
  accessories TEXT,
  in_warranty INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'tiep_nhan',
  solution TEXT,
  fee INTEGER NOT NULL DEFAULT 0,
  return_date TEXT,
  technician TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','+7 hours'))
);
CREATE INDEX idx_war_serial ON warranty_tickets(serial_id);

CREATE TABLE activity_logs (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','+7 hours'))
);

INSERT INTO categories (name) VALUES
 ('Linh kiện máy tính'), ('Máy in & vật tư in'), ('Camera & đầu ghi'), ('Thiết bị mạng'), ('Phụ kiện');

CREATE TRIGGER trg_serial_cancel BEFORE UPDATE OF status ON serials
WHEN NEW.status = 'cancelled' AND OLD.status <> 'in_stock'
BEGIN SELECT RAISE(ABORT, 'SERIAL_NOT_IN_STOCK'); END;

-- Chứng từ đã hủy thì không cho hủy lại / khôi phục
CREATE TRIGGER trg_doc_cancel_once BEFORE UPDATE OF status ON stock_docs
WHEN OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'DOC_ALREADY_CANCELLED'); END;

CREATE TRIGGER trg_pay_cancel_once BEFORE UPDATE OF status ON payments
WHEN OLD.status = 'cancelled'
BEGIN SELECT RAISE(ABORT, 'DOC_ALREADY_CANCELLED'); END;
