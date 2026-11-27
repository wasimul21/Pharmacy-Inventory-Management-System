/* ============================================================
   PharmaCare - Pharmacy Inventory Management System (Backend)
   Zero npm dependencies: Node.js built-ins only
   (http, fs, crypto, node:sqlite)  -> Requires Node.js 22.5+
   ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch {
  console.error(`\n[ERROR] Your Node.js (${process.version}) has no built-in SQLite.\n` +
    'Please install Node.js 22.5 or newer from https://nodejs.org (LTS) and try again.\n');
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const RX_DIR = path.join(DATA_DIR, 'prescriptions');
const LOW_STOCK_LIMIT = 10;      // below this qty => low stock
const EXPIRY_ALERT_DAYS = 30;    // expiring within N days => red alert & blocked
const SECRET = process.env.SECRET || 'pharmacy-ims-secret-change-me';

/* ---------------- Date / number helpers (local time) ---------------- */
const pad = n => String(n).padStart(2, '0');
const fmtDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDateTime = d => `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const today = () => fmtDate(new Date());
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return fmtDate(d); };
const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/* ---------------- Database ---------------- */
const db = new DatabaseSync(path.join(DATA_DIR, 'pharmacy.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','staff'))
);
CREATE TABLE IF NOT EXISTS medicines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_name TEXT NOT NULL,
  generic_name TEXT NOT NULL,
  category TEXT DEFAULT '',
  batch_no TEXT DEFAULT '',
  expiry_date TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  purchase_price REAL NOT NULL DEFAULT 0,
  sell_price REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  address TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT,
  customer TEXT DEFAULT '',
  total REAL NOT NULL,
  profit REAL NOT NULL,
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  medicine_id INTEGER,
  name TEXT NOT NULL,
  batch_no TEXT DEFAULT '',
  qty INTEGER NOT NULL,
  price REAL NOT NULL,
  cost REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (            -- customer due (khata) book
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,                          -- OPENING | SALE | PAYMENT | RETURN
  amount REAL NOT NULL,                        -- + increases due, - reduces due
  sale_id INTEGER,
  note TEXT DEFAULT '',
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sale_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_no TEXT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  total_refund REAL NOT NULL,
  due_adjusted REAL NOT NULL DEFAULT 0,
  cash_refund REAL NOT NULL DEFAULT 0,
  profit_reversed REAL NOT NULL DEFAULT 0,
  reason TEXT DEFAULT '',
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES sale_returns(id),
  sale_item_id INTEGER,
  medicine_id INTEGER,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  price REAL NOT NULL,
  cost REAL NOT NULL
);
`);

// Safe migration for databases created by the older version
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('medicines', 'rack_location', "TEXT DEFAULT ''");
addColumn('medicines', 'rx_required', 'INTEGER DEFAULT 0');
addColumn('sales', 'customer_id', 'INTEGER');
addColumn('sales', 'paid', 'REAL DEFAULT 0');
addColumn('sales', 'due', 'REAL DEFAULT 0');
addColumn('sales', 'doctor_name', "TEXT DEFAULT ''");
addColumn('sales', 'prescription_file', "TEXT DEFAULT ''");
addColumn('sale_items', 'returned_qty', 'INTEGER DEFAULT 0');
addColumn('sale_items', 'rx', 'INTEGER DEFAULT 0');
db.exec('UPDATE sales SET paid = total WHERE paid = 0 AND due = 0 AND customer_id IS NULL');

/* ---------------- Password & token helpers ---------------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const h = crypto.scryptSync(pw, salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(hash));
}
function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 12 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifyToken(token) {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  const data = JSON.parse(Buffer.from(body, 'base64url').toString());
  return data.exp > Date.now() ? data : null;
}

/* ---------------- Seed data (first run only) ---------------- */
function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
    const ins = db.prepare('INSERT INTO users (username,password,name,role) VALUES (?,?,?,?)');
    ins.run('admin', hashPassword('admin123'), 'Admin (Pharmacist)', 'admin');
    ins.run('staff', hashPassword('staff123'), 'Salesman Rahim', 'staff');
  }
  if (db.prepare('SELECT COUNT(*) c FROM medicines').get().c === 0) {
    // brand, generic, category, batch, expiry offset(days), qty, buy, sell, rack, rx_required
    const rows = [
      ['Napa 500mg', 'Paracetamol', 'Tablet', 'B-1001', 300, 0, 0.9, 1.2, 'Rack-A / Shelf-1', 0],      // out of stock
      ['Ace 500mg', 'Paracetamol', 'Tablet', 'B-1002', 400, 150, 0.95, 1.25, 'Rack-A / Shelf-1', 0],
      ['Fast 500mg', 'Paracetamol', 'Tablet', 'B-1003', 200, 8, 0.9, 1.2, 'Rack-A / Shelf-1', 0],      // low stock
      ['Reset 500mg', 'Paracetamol', 'Tablet', 'B-1004', -20, 60, 0.9, 1.2, 'Rack-A / Shelf-2', 0],    // expired
      ['Napa Extra', 'Paracetamol + Caffeine', 'Tablet', 'B-1005', 250, 90, 1.7, 2.2, 'Rack-A / Shelf-2', 0],
      ['Seclo 20mg', 'Omeprazole', 'Capsule', 'B-2001', 500, 200, 3.5, 5.0, 'Rack-B / Shelf-1', 0],
      ['Losectil 20mg', 'Omeprazole', 'Capsule', 'B-2002', 20, 70, 3.4, 5.0, 'Rack-B / Shelf-1', 0],    // expiring soon
      ['Maxpro 20mg', 'Esomeprazole', 'Tablet', 'B-2003', 600, 120, 4.5, 7.0, 'Rack-B / Shelf-2', 0],
      ['Sergel 20mg', 'Esomeprazole', 'Capsule', 'B-2004', 450, 85, 4.7, 7.0, 'Rack-B / Shelf-2', 0],
      ['Alatrol 10mg', 'Cetirizine', 'Tablet', 'B-3001', 380, 140, 1.2, 2.0, 'Rack-C / Shelf-1', 0],
      ['Cetrizin 10mg', 'Cetirizine', 'Tablet', 'B-3002', 330, 5, 1.1, 2.0, 'Rack-C / Shelf-1', 0],     // low stock
      ['Montair 10mg', 'Montelukast', 'Tablet', 'B-3003', 280, 75, 8.0, 12.0, 'Rack-C / Shelf-2', 0],
      ['Zimax 500mg', 'Azithromycin', 'Tablet', 'B-4001', 450, 60, 28, 38, 'Rack-D / Shelf-1', 1],       // antibiotic
      ['Azin 500mg', 'Azithromycin', 'Tablet', 'B-4002', 15, 40, 27, 38, 'Rack-D / Shelf-1', 1],         // expiring soon
      ['Ciprocin 500mg', 'Ciprofloxacin', 'Tablet', 'B-4003', 330, 90, 8.5, 12, 'Rack-D / Shelf-1', 1],
      ['Amoxil 500mg', 'Amoxicillin', 'Capsule', 'B-4004', 360, 110, 6.5, 9.5, 'Rack-D / Shelf-2', 1],
      ['Moxacil 500mg', 'Amoxicillin', 'Capsule', 'B-4005', -5, 30, 6.2, 9.5, 'Rack-D / Shelf-2', 1],    // expired
      ['Comet 500mg', 'Metformin', 'Tablet', 'B-5001', 540, 180, 1.8, 2.8, 'Rack-E / Shelf-1', 0],
      ['Glucomin 500mg', 'Metformin', 'Tablet', 'B-5002', 420, 9, 1.7, 2.8, 'Rack-E / Shelf-1', 0],      // low stock
      ['Amlosun 5mg', 'Amlodipine', 'Tablet', 'B-5003', 480, 130, 2.0, 3.5, 'Rack-E / Shelf-2', 0],
      ['Losectan 50mg', 'Losartan Potassium', 'Tablet', 'B-5004', 390, 95, 4.0, 6.5, 'Rack-E / Shelf-2', 0],
      ['Brodil 2mg', 'Salbutamol', 'Tablet', 'B-6001', 240, 100, 0.8, 1.5, 'Rack-C / Shelf-3', 0],
      ['ORS-N Saline', 'Oral Rehydration Salt', 'Sachet', 'B-6002', 700, 300, 4.0, 6.0, 'Drawer-1', 0],
      ['Entacyd Plus', 'Aluminium + Magnesium Hydroxide', 'Suspension', 'B-6003', 210, 50, 45, 65, 'Rack-B / Shelf-3', 0],
      ['Neotack 20mg', 'Famotidine', 'Tablet', 'B-6004', 310, 3, 2.2, 3.5, 'Rack-B / Shelf-3', 0],        // low stock
      // Controlled / sleeping pills (locked cabinet, prescription mandatory)
      ['Alprax 0.5mg', 'Alprazolam', 'Tablet', 'B-7001', 400, 60, 3.0, 5.0, 'Locked Cabinet-1', 1],
      ['Epnil 0.5mg', 'Clonazepam', 'Tablet', 'B-7002', 380, 50, 2.5, 4.0, 'Locked Cabinet-1', 1],
      ['Sedil 5mg', 'Diazepam', 'Tablet', 'B-7003', 350, 45, 1.5, 2.5, 'Locked Cabinet-1', 1],
    ];
    const ins = db.prepare(`INSERT INTO medicines
      (brand_name,generic_name,category,batch_no,expiry_date,quantity,purchase_price,sell_price,rack_location,rx_required)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const r of rows) ins.run(r[0], r[1], r[2], r[3], addDays(r[4]), r[5], r[6], r[7], r[8], r[9]);
  }
  if (db.prepare('SELECT COUNT(*) c FROM customers').get().c === 0) {
    const now = fmtDateTime(new Date());
    const insC = db.prepare('INSERT INTO customers (name,phone,address,created_at) VALUES (?,?,?,?)');
    const insL = db.prepare("INSERT INTO ledger (customer_id,type,amount,note,created_at) VALUES (?,'OPENING',?,?,?)");
    const c1 = insC.run('Karim Uddin', '01711000001', 'Mirpur-10, Dhaka', now).lastInsertRowid;
    const c2 = insC.run('Rahima Begum', '01811000002', 'Uttara, Dhaka', now).lastInsertRowid;
    insC.run('Shafiq Ahmed', '01911000003', 'Mohammadpur, Dhaka', now);
    insL.run(c1, 850, 'Previous due (old khata)', now);
    insL.run(c2, 320, 'Previous due (old khata)', now);
  }
}
seed();

/* ---------------- Helpers ---------------- */
const withStatus = m => {
  const t = today(), soon = addDays(EXPIRY_ALERT_DAYS);
  const expired = m.expiry_date < t;
  const expiring = !expired && m.expiry_date <= soon;
  return {
    ...m,
    rx_required: !!m.rx_required,
    expired,
    expiring_soon: expiring,
    low_stock: m.quantity < LOW_STOCK_LIMIT,
    // Rule: expired OR expiring within 30 days => NOT sellable
    sellable: !expired && !expiring && m.quantity > 0
  };
};
const getBalance = id => r2(db.prepare('SELECT COALESCE(SUM(amount),0) b FROM ledger WHERE customer_id = ?').get(id).b);
const getCustomer = id => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  return c ? { ...c, balance: getBalance(id) } : null;
};

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 9e6) req.destroy(); });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
  });
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function validateMedicine(b) {
  const brand = String(b.brand_name || '').trim();
  const generic = String(b.generic_name || '').trim();
  if (!brand) throw new HttpError(400, 'Brand name is required');
  if (!generic) throw new HttpError(400, 'Generic name is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.expiry_date || '')) throw new HttpError(400, 'Valid expiry date is required');
  const qty = Number(b.quantity), buy = Number(b.purchase_price), sell = Number(b.sell_price);
  if (!Number.isInteger(qty) || qty < 0) throw new HttpError(400, 'Quantity must be a whole number (0 or more)');
  if (!(buy >= 0) || !(sell >= 0)) throw new HttpError(400, 'Prices must be 0 or more');
  const rx = (b.rx_required === true || b.rx_required === 'true' || b.rx_required === 'on' || b.rx_required === 1 || b.rx_required === '1') ? 1 : 0;
  return [brand, generic, String(b.category || '').trim(), String(b.batch_no || '').trim(), b.expiry_date, qty, buy, sell,
    String(b.rack_location || '').trim(), rx];
}
function validateCustomer(b) {
  const name = String(b.name || '').trim();
  const phone = String(b.phone || '').trim();
  if (!name) throw new HttpError(400, 'Customer name is required');
  if (!/^[0-9+\-\s]{6,20}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number');
  return [name, phone, String(b.address || '').trim()];
}
function parseImage(dataUrl) {
  const m = /^data:image\/(jpeg|png|webp);base64,/.exec(dataUrl || '');
  if (!m) throw new HttpError(400, 'Prescription must be a JPG, PNG or WEBP image');
  const buf = Buffer.from(dataUrl.slice(m[0].length), 'base64');
  if (!buf.length || buf.length > 6 * 1024 * 1024) throw new HttpError(400, 'Prescription image is empty or larger than 6 MB');
  return { ext: m[1] === 'jpeg' ? 'jpg' : m[1], buf };
}

/* ---------------- API routes ---------------- */
async function handleApi(req, res, url) {
  const route = req.method + ' ' + url.pathname;

  // ---- Login ----
  if (route === 'POST /api/login') {
    const { username, password } = await readBody(req);
    const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
    if (!u || !checkPassword(String(password || ''), u.password)) throw new HttpError(401, 'Invalid username or password');
    const user = { id: u.id, username: u.username, name: u.name, role: u.role };
    return send(res, 200, { token: signToken(user), user });
  }

  // ---- Everything below needs authentication ----
  const auth = (req.headers.authorization || '').replace('Bearer ', '');
  const me = verifyToken(auth);
  if (!me) throw new HttpError(401, 'Please login first');
  const adminOnly = () => { if (me.role !== 'admin') throw new HttpError(403, 'Admin access required'); };

  // ---- Dashboard ----
  if (route === 'GET /api/dashboard') {
    const t = today(), soon = addDays(EXPIRY_ALERT_DAYS);
    const sold = db.prepare("SELECT COALESCE(SUM(total),0) s, COUNT(*) c FROM sales WHERE date(created_at) = ?").get(t);
    const ret = db.prepare("SELECT COALESCE(SUM(total_refund),0) s FROM sale_returns WHERE date(created_at) = ?").get(t);
    const totalMeds = db.prepare('SELECT COUNT(*) c FROM medicines').get().c;
    const lowStock = db.prepare('SELECT * FROM medicines WHERE quantity < ? ORDER BY quantity ASC').all(LOW_STOCK_LIMIT);
    const expired = db.prepare('SELECT * FROM medicines WHERE expiry_date < ? ORDER BY expiry_date').all(t);
    const expiring = db.prepare('SELECT * FROM medicines WHERE expiry_date >= ? AND expiry_date <= ? ORDER BY expiry_date').all(t, soon);
    const debtors = db.prepare(`SELECT c.id, c.name, c.phone, SUM(l.amount) AS balance FROM customers c
      JOIN ledger l ON l.customer_id = c.id GROUP BY c.id HAVING SUM(l.amount) > 0.005 ORDER BY balance DESC`).all();
    return send(res, 200, {
      today_sales: r2(sold.s - ret.s), today_returns: r2(ret.s), today_invoices: sold.c,
      total_medicines: totalMeds,
      low_stock_count: lowStock.length, expired_count: expired.length,
      low_stock: lowStock, expired, expiring,
      total_due: r2(debtors.reduce((a, d) => a + d.balance, 0)), due_customers: debtors.length, top_due: debtors.slice(0, 5),
      low_stock_limit: LOW_STOCK_LIMIT, expiry_alert_days: EXPIRY_ALERT_DAYS
    });
  }

  // ---- Medicines: list ----
  if (route === 'GET /api/medicines') {
    const like = `%${(url.searchParams.get('q') || '').trim()}%`;
    const rows = db.prepare(`SELECT * FROM medicines
      WHERE brand_name LIKE ? OR generic_name LIKE ? OR batch_no LIKE ? OR category LIKE ? OR rack_location LIKE ?
      ORDER BY brand_name, expiry_date`).all(like, like, like, like, like);
    return send(res, 200, rows.map(withStatus));
  }

  // ---- Smart search for POS: brand OR generic + alternatives ----
  if (route === 'GET /api/search') {
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return send(res, 200, { results: [], alternatives: [] });
    const like = `%${q}%`;
    const results = db.prepare(`SELECT * FROM medicines
      WHERE brand_name LIKE ? OR generic_name LIKE ? ORDER BY brand_name, expiry_date`).all(like, like).map(withStatus);
    const brandOk = {};
    for (const m of results) brandOk[m.brand_name] = brandOk[m.brand_name] || m.sellable;
    const unavailableGenerics = new Set(results.filter(m => !brandOk[m.brand_name]).map(m => m.generic_name));
    const alternatives = [];
    const shownIds = new Set(results.map(m => m.id));
    for (const g of unavailableGenerics) {
      db.prepare('SELECT * FROM medicines WHERE generic_name = ? AND quantity > 0').all(g)
        .map(withStatus).filter(m => m.sellable && !shownIds.has(m.id))
        .forEach(a => alternatives.push({ ...a, alt_for_generic: g }));
    }
    return send(res, 200, { results, alternatives });
  }

  // ---- Medicines: create / update / delete (admin) ----
  if (route === 'POST /api/medicines') {
    adminOnly();
    const v = validateMedicine(await readBody(req));
    const r = db.prepare(`INSERT INTO medicines
      (brand_name,generic_name,category,batch_no,expiry_date,quantity,purchase_price,sell_price,rack_location,rx_required)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(...v);
    return send(res, 201, { id: Number(r.lastInsertRowid) });
  }
  const medMatch = url.pathname.match(/^\/api\/medicines\/(\d+)$/);
  if (medMatch && req.method === 'PUT') {
    adminOnly();
    const v = validateMedicine(await readBody(req));
    const r = db.prepare(`UPDATE medicines SET brand_name=?,generic_name=?,category=?,batch_no=?,
      expiry_date=?,quantity=?,purchase_price=?,sell_price=?,rack_location=?,rx_required=? WHERE id=?`).run(...v, Number(medMatch[1]));
    if (!r.changes) throw new HttpError(404, 'Medicine not found');
    return send(res, 200, { ok: true });
  }
  if (medMatch && req.method === 'DELETE') {
    adminOnly();
    const r = db.prepare('DELETE FROM medicines WHERE id = ?').run(Number(medMatch[1]));
    if (!r.changes) throw new HttpError(404, 'Medicine not found');
    return send(res, 200, { ok: true });
  }

  // ---- Customers ----
  if (route === 'GET /api/customers') {
    const like = `%${(url.searchParams.get('q') || '').trim()}%`;
    const rows = db.prepare(`SELECT c.*, COALESCE((SELECT SUM(amount) FROM ledger WHERE customer_id = c.id),0) AS balance
      FROM customers c WHERE c.name LIKE ? OR c.phone LIKE ? ORDER BY c.name LIMIT 300`).all(like, like);
    return send(res, 200, rows.map(c => ({ ...c, balance: r2(c.balance) })));
  }
  if (route === 'POST /api/customers') {
    const b = await readBody(req);
    const [name, phone, address] = validateCustomer(b);
    if (db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone)) throw new HttpError(400, 'A customer with this phone number already exists');
    const now = fmtDateTime(new Date());
    const id = Number(db.prepare('INSERT INTO customers (name,phone,address,created_at) VALUES (?,?,?,?)').run(name, phone, address, now).lastInsertRowid);
    const opening = r2(b.opening_due);
    if (opening > 0) db.prepare("INSERT INTO ledger (customer_id,type,amount,note,user_id,created_at) VALUES (?,'OPENING',?,?,?,?)")
      .run(id, opening, 'Previous due (opening balance)', me.id, now);
    return send(res, 201, getCustomer(id));
  }
  const custMatch = url.pathname.match(/^\/api\/customers\/(\d+)(\/ledger|\/payments)?$/);
  if (custMatch) {
    const id = Number(custMatch[1]);
    const c = getCustomer(id);
    if (!c) throw new HttpError(404, 'Customer not found');
    if (!custMatch[2] && req.method === 'PUT') {
      const [name, phone, address] = validateCustomer(await readBody(req));
      const dup = db.prepare('SELECT id FROM customers WHERE phone = ? AND id != ?').get(phone, id);
      if (dup) throw new HttpError(400, 'Another customer already uses this phone number');
      db.prepare('UPDATE customers SET name=?, phone=?, address=? WHERE id=?').run(name, phone, address, id);
      return send(res, 200, getCustomer(id));
    }
    if (custMatch[2] === '/ledger' && req.method === 'GET') {
      let run = 0;
      const entries = db.prepare(`SELECT l.*, s.invoice_no FROM ledger l LEFT JOIN sales s ON s.id = l.sale_id
        WHERE l.customer_id = ? ORDER BY l.id`).all(id).map(e => ({ ...e, running: (run = r2(run + e.amount)) }));
      return send(res, 200, { customer: c, entries: entries.reverse() });
    }
    if (custMatch[2] === '/payments' && req.method === 'POST') {
      const b = await readBody(req);
      const amount = r2(b.amount);
      if (!(amount > 0)) throw new HttpError(400, 'Enter a payment amount greater than 0');
      if (amount > c.balance + 0.001) throw new HttpError(400, `Payment exceeds the due balance (${c.balance.toFixed(2)})`);
      db.prepare("INSERT INTO ledger (customer_id,type,amount,note,user_id,created_at) VALUES (?,'PAYMENT',?,?,?,?)")
        .run(id, -amount, String(b.note || '').trim().slice(0, 120) || 'Payment received', me.id, fmtDateTime(new Date()));
      return send(res, 201, getCustomer(id));
    }
  }

  // ---- Create sale (POS): validates + auto stock minus in one transaction ----
  if (route === 'POST /api/sales') {
    const body = await readBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new HttpError(400, 'Cart is empty');
    const merged = new Map();
    for (const it of items) {
      const id = Number(it.id), qty = Number(it.qty);
      if (!Number.isInteger(id) || !Number.isInteger(qty) || qty <= 0) throw new HttpError(400, 'Invalid cart item');
      merged.set(id, (merged.get(id) || 0) + qty);
    }

    let savedFile = null;
    db.exec('BEGIN');
    try {
      const lines = [];
      for (const [id, qty] of merged) {
        const m = db.prepare('SELECT * FROM medicines WHERE id = ?').get(id);
        if (!m) throw new HttpError(404, 'A medicine in the cart no longer exists');
        const s = withStatus(m);
        if (s.expired) throw new HttpError(400, `${m.brand_name} (batch ${m.batch_no}) is EXPIRED and cannot be sold`);
        if (s.expiring_soon) throw new HttpError(400, `${m.brand_name} (batch ${m.batch_no}) expires within ${EXPIRY_ALERT_DAYS} days and cannot be sold`);
        if (m.quantity < qty) throw new HttpError(400, `Only ${m.quantity} pcs of ${m.brand_name} available in stock`);
        lines.push({ m, qty });
      }

      // Prescription rule for antibiotics / controlled drugs
      const rxNames = lines.filter(l => l.m.rx_required).map(l => l.m.brand_name);
      let image = null;
      if (rxNames.length && !body.prescription) throw new HttpError(400, `Prescription image is required for: ${rxNames.join(', ')}`);
      if (body.prescription) image = parseImage(body.prescription);

      const total = r2(lines.reduce((a, l) => a + l.qty * l.m.sell_price, 0));
      const profit = r2(lines.reduce((a, l) => a + l.qty * (l.m.sell_price - l.m.purchase_price), 0));

      // Payment / due
      let paid = (body.paid === undefined || body.paid === null || body.paid === '') ? total : r2(body.paid);
      if (!(paid >= 0)) throw new HttpError(400, 'Invalid paid amount');
      if (paid > total + 0.001) throw new HttpError(400, 'Paid amount cannot be more than the bill total');
      paid = Math.min(paid, total);
      const due = r2(total - paid);
      let customer = null;
      if (body.customer_id) {
        customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(Number(body.customer_id));
        if (!customer) throw new HttpError(404, 'Selected customer not found');
      }
      if (due > 0 && !customer) throw new HttpError(400, 'Select a customer (name & phone) to sell on credit / due');

      const now = new Date();
      const sale = db.prepare(`INSERT INTO sales (customer,customer_id,total,profit,paid,due,doctor_name,user_id,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(customer ? customer.name : '', customer ? customer.id : null, total, profit, paid, due,
        String(body.doctor_name || '').trim().slice(0, 80), me.id, fmtDateTime(now));
      const saleId = Number(sale.lastInsertRowid);
      const invoice = `INV-${fmtDate(now).replace(/-/g, '')}-${String(saleId).padStart(4, '0')}`;
      db.prepare('UPDATE sales SET invoice_no = ? WHERE id = ?').run(invoice, saleId);

      const insItem = db.prepare('INSERT INTO sale_items (sale_id,medicine_id,name,batch_no,qty,price,cost,rx) VALUES (?,?,?,?,?,?,?,?)');
      const dec = db.prepare('UPDATE medicines SET quantity = quantity - ? WHERE id = ?');   // AUTO STOCK MINUS
      for (const { m, qty } of lines) {
        insItem.run(saleId, m.id, m.brand_name, m.batch_no, qty, m.sell_price, m.purchase_price, m.rx_required ? 1 : 0);
        dec.run(qty, m.id);
      }
      if (due > 0) db.prepare("INSERT INTO ledger (customer_id,type,amount,sale_id,note,user_id,created_at) VALUES (?,'SALE',?,?,?,?,?)")
        .run(customer.id, due, saleId, `Due from ${invoice}`, me.id, fmtDateTime(now));

      if (image) {
        fs.mkdirSync(RX_DIR, { recursive: true });
        savedFile = `rx_${saleId}.${image.ext}`;
        fs.writeFileSync(path.join(RX_DIR, savedFile), image.buf);
        db.prepare('UPDATE sales SET prescription_file = ? WHERE id = ?').run(savedFile, saleId);
      }
      db.exec('COMMIT');
      return send(res, 201, getSale(saleId));
    } catch (e) {
      db.exec('ROLLBACK');
      if (savedFile) fs.rm(path.join(RX_DIR, savedFile), () => {});
      throw e;
    }
  }

  // ---- Search sales (invoice no / customer / phone) ----
  if (route === 'GET /api/sales') {
    const like = `%${(url.searchParams.get('q') || '').trim()}%`;
    const rows = db.prepare(`SELECT s.id, s.invoice_no, s.created_at, s.customer, s.total, s.due, c.phone
      FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.invoice_no LIKE ? OR s.customer LIKE ? OR c.phone LIKE ? ORDER BY s.id DESC LIMIT 30`).all(like, like, like);
    return send(res, 200, rows);
  }

  // ---- Prescription tracking ----
  if (route === 'GET /api/prescriptions') {
    const like = `%${(url.searchParams.get('q') || '').trim()}%`;
    const rows = db.prepare(`SELECT s.id, s.invoice_no, s.created_at, s.customer, s.doctor_name, c.phone,
        (SELECT group_concat(name, ', ') FROM sale_items WHERE sale_id = s.id AND rx = 1) AS rx_meds
      FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.prescription_file != '' AND (s.invoice_no LIKE ? OR s.customer LIKE ? OR s.doctor_name LIKE ? OR c.phone LIKE ?)
      ORDER BY s.id DESC LIMIT 200`).all(like, like, like, like);
    return send(res, 200, rows);
  }
  const saleMatch = url.pathname.match(/^\/api\/sales\/(\d+)(\/prescription)?$/);
  if (saleMatch && req.method === 'GET') {
    const id = Number(saleMatch[1]);
    if (saleMatch[2]) {
      const s = db.prepare('SELECT prescription_file FROM sales WHERE id = ?').get(id);
      if (!s || !s.prescription_file) throw new HttpError(404, 'No prescription saved for this invoice');
      const file = path.join(RX_DIR, path.basename(s.prescription_file));
      if (!fs.existsSync(file)) throw new HttpError(404, 'Prescription file is missing');
      const ext = path.extname(file).slice(1);
      res.writeHead(200, { 'Content-Type': ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' });
      return res.end(fs.readFileSync(file));
    }
    const s = getSale(id);
    if (!s) throw new HttpError(404, 'Invoice not found');
    return send(res, 200, s);
  }

  // ---- Sales return (stock plus) ----
  if (route === 'POST /api/returns') {
    const b = await readBody(req);
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(Number(b.sale_id));
    if (!sale) throw new HttpError(404, 'Invoice not found');
    const reqItems = (Array.isArray(b.items) ? b.items : []).filter(i => Number(i.qty) > 0);
    if (!reqItems.length) throw new HttpError(400, 'Enter a return quantity for at least one medicine');

    db.exec('BEGIN');
    try {
      const lines = [];
      for (const it of reqItems) {
        const si = db.prepare('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?').get(Number(it.sale_item_id), sale.id);
        const qty = Number(it.qty);
        if (!si) throw new HttpError(400, 'Item does not belong to this invoice');
        if (!Number.isInteger(qty) || qty <= 0) throw new HttpError(400, 'Invalid return quantity');
        const left = si.qty - si.returned_qty;
        if (qty > left) throw new HttpError(400, `${si.name}: only ${left} pc(s) can still be returned`);
        lines.push({ si, qty });
      }
      const totalRefund = r2(lines.reduce((a, l) => a + l.qty * l.si.price, 0));
      const profitRev = r2(lines.reduce((a, l) => a + l.qty * (l.si.price - l.si.cost), 0));

      let dueAdj = 0;
      if (b.refund_mode === 'due') {
        if (!sale.customer_id) throw new HttpError(400, 'This invoice has no customer account to adjust');
        const bal = getBalance(sale.customer_id);
        if (!(bal > 0)) throw new HttpError(400, 'This customer has no due balance to adjust');
        dueAdj = r2(Math.min(totalRefund, bal));
      }
      const cashRefund = r2(totalRefund - dueAdj);
      const now = new Date();
      const rid = Number(db.prepare(`INSERT INTO sale_returns
        (sale_id,total_refund,due_adjusted,cash_refund,profit_reversed,reason,user_id,created_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(sale.id, totalRefund, dueAdj, cashRefund, profitRev, String(b.reason || '').trim().slice(0, 150), me.id, fmtDateTime(now)).lastInsertRowid);
      const retNo = `RET-${fmtDate(now).replace(/-/g, '')}-${String(rid).padStart(4, '0')}`;
      db.prepare('UPDATE sale_returns SET return_no = ? WHERE id = ?').run(retNo, rid);

      const insR = db.prepare('INSERT INTO return_items (return_id,sale_item_id,medicine_id,name,qty,price,cost) VALUES (?,?,?,?,?,?,?)');
      for (const { si, qty } of lines) {
        insR.run(rid, si.id, si.medicine_id, si.name, qty, si.price, si.cost);
        db.prepare('UPDATE sale_items SET returned_qty = returned_qty + ? WHERE id = ?').run(qty, si.id);
        db.prepare('UPDATE medicines SET quantity = quantity + ? WHERE id = ?').run(qty, si.medicine_id);   // STOCK PLUS
      }
      if (dueAdj > 0) db.prepare("INSERT INTO ledger (customer_id,type,amount,sale_id,note,user_id,created_at) VALUES (?,'RETURN',?,?,?,?,?)")
        .run(sale.customer_id, -dueAdj, sale.id, `Return ${retNo} against ${sale.invoice_no}`, me.id, fmtDateTime(now));
      db.exec('COMMIT');

      return send(res, 201, {
        id: rid, return_no: retNo, invoice_no: sale.invoice_no, customer: sale.customer, created_at: fmtDateTime(now),
        total_refund: totalRefund, due_adjusted: dueAdj, cash_refund: cashRefund, reason: String(b.reason || '').trim(),
        items: lines.map(l => ({ name: l.si.name, qty: l.qty, price: l.si.price }))
      });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  if (route === 'GET /api/returns') {
    return send(res, 200, db.prepare(`SELECT r.*, s.invoice_no, s.customer FROM sale_returns r JOIN sales s ON s.id = r.sale_id
      ORDER BY r.id DESC LIMIT 30`).all());
  }

  // ---- Sales report (admin) ----
  if (route === 'GET /api/reports/sales') {
    adminOnly();
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) throw new HttpError(400, 'Select both From and To dates');
    if (from > to) throw new HttpError(400, '"From" date cannot be after "To" date');
    const sales = db.prepare(`SELECT s.id, s.invoice_no, s.customer, s.total, s.profit, s.paid, s.due, s.created_at,
        u.name AS cashier, (SELECT SUM(qty) FROM sale_items WHERE sale_id = s.id) AS items
      FROM sales s LEFT JOIN users u ON u.id = s.user_id
      WHERE date(s.created_at) BETWEEN ? AND ? ORDER BY s.created_at DESC`).all(from, to);
    const returns = db.prepare(`SELECT r.return_no, r.created_at, r.total_refund, r.profit_reversed, r.reason, s.invoice_no
      FROM sale_returns r JOIN sales s ON s.id = r.sale_id WHERE date(r.created_at) BETWEEN ? AND ? ORDER BY r.id DESC`).all(from, to);
    const medicines = db.prepare(`SELECT si.name, SUM(si.qty) AS qty, SUM(si.qty*si.price) AS revenue,
        SUM(si.qty*(si.price-si.cost)) AS profit
      FROM sale_items si JOIN sales s ON s.id = si.sale_id
      WHERE date(s.created_at) BETWEEN ? AND ? GROUP BY si.name ORDER BY revenue DESC`).all(from, to);
    const collected = db.prepare("SELECT COALESCE(-SUM(amount),0) c FROM ledger WHERE type='PAYMENT' AND date(created_at) BETWEEN ? AND ?").get(from, to).c;
    const gross = sales.reduce((a, s) => a + s.total, 0), grossProfit = sales.reduce((a, s) => a + s.profit, 0);
    const retTotal = returns.reduce((a, r) => a + r.total_refund, 0), retProfit = returns.reduce((a, r) => a + r.profit_reversed, 0);
    return send(res, 200, {
      from, to, sales, returns, medicines, invoice_count: sales.length,
      gross_sales: r2(gross), total_returns: r2(retTotal), total_sales: r2(gross - retTotal),
      gross_profit: r2(grossProfit), profit_reversed: r2(retProfit), total_profit: r2(grossProfit - retProfit),
      due_given: r2(sales.reduce((a, s) => a + s.due, 0)), due_collected: r2(collected)
    });
  }

  throw new HttpError(404, 'API route not found');
}

function getSale(id) {
  const s = db.prepare(`SELECT s.*, u.name AS cashier FROM sales s LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(id);
  if (!s) return null;
  s.items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id);
  s.has_prescription = !!s.prescription_file;
  if (s.customer_id) {
    const c = getCustomer(s.customer_id);
    s.customer_phone = c.phone; s.customer_balance = c.balance;
  }
  return s;
}

/* ---------------- Static files + server ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const PUBLIC = path.join(__dirname, 'public');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Server error' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Pharmacy IMS running -> http://localhost:${PORT}`);
  console.log('  Admin: admin / admin123   |   Staff: staff / staff123\n');
});
