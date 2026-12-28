// PROMADIS · Administración Integral — servidor standalone
// Node + Express + SQLite (node:sqlite). Sin Postgres: la base vive en
// DATA_DIR/promadis.db y las fotos de lecturas se guardan como data URL
// en la tabla assets, igual que en JM Crew Central.
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3100;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------- DB layer
const { DatabaseSync } = require('node:sqlite');
const sql = new DatabaseSync(path.join(DATA_DIR, 'promadis.db'));
sql.exec('PRAGMA journal_mode = WAL;');
const db = {
  get: (s, p = []) => sql.prepare(s).get(...p) || null,
  all: (s, p = []) => sql.prepare(s).all(...p),
  run: (s, p = []) => {
    if (/RETURNING/i.test(s)) {
      const row = sql.prepare(s).get(...p);
      return { lastID: row ? row.id : null, changes: row ? 1 : 0 };
    }
    const r = sql.prepare(s).run(...p);
    return { lastID: r.lastInsertRowid ?? null, changes: r.changes };
  },
  exec: (s) => sql.exec(s),
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, role TEXT NOT NULL, resident_id INTEGER,
  created_at TEXT, expires_at TEXT
);
CREATE TABLE IF NOT EXISTS condos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, address TEXT DEFAULT '',
  bank_name TEXT DEFAULT '', account_holder TEXT DEFAULT '',
  clabe TEXT DEFAULT '', bank_account TEXT DEFAULT '',
  monthly_fee REAL DEFAULT 0, notes TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  condo_id INTEGER NOT NULL, label TEXT NOT NULL,
  type TEXT DEFAULT 'casa', monthly_fee REAL,
  meter_number TEXT DEFAULT '', notes TEXT DEFAULT '',
  pay_ref TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS bank_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  condo_id INTEGER,
  date TEXT NOT NULL, concept TEXT DEFAULT '',
  deposit REAL DEFAULT 0, withdrawal REAL DEFAULT 0, balance REAL,
  fingerprint TEXT UNIQUE NOT NULL,
  status TEXT DEFAULT 'sin_asignar',
  assigned_unit_id INTEGER, assigned_charges TEXT DEFAULT '',
  source TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS residents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL, name TEXT NOT NULL,
  type TEXT DEFAULT 'propietario', phone TEXT DEFAULT '', email TEXT DEFAULT '',
  code TEXT UNIQUE NOT NULL, status TEXT DEFAULT 'activo',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS charges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  condo_id INTEGER NOT NULL, unit_id INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'cuota', concept TEXT DEFAULT '',
  amount REAL NOT NULL DEFAULT 0, period TEXT DEFAULT '',
  due_date TEXT, status TEXT DEFAULT 'pendiente',
  paid_at TEXT, paid_method TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL, value REAL NOT NULL,
  date TEXT NOT NULL, photo_key TEXT,
  source TEXT DEFAULT 'admin', note TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  condo_id INTEGER NOT NULL, unit_id INTEGER, resident_id INTEGER,
  area TEXT NOT NULL, date TEXT NOT NULL,
  start_time TEXT DEFAULT '', end_time TEXT DEFAULT '',
  status TEXT DEFAULT 'pendiente', notes TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  condo_id INTEGER, title TEXT NOT NULL, body TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL, resident_id INTEGER,
  visitor_name TEXT NOT NULL, date TEXT NOT NULL,
  access_code TEXT DEFAULT '', status TEXT DEFAULT 'registrada',
  notes TEXT DEFAULT '', created_at TEXT
);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER, resident_id INTEGER,
  title TEXT NOT NULL, description TEXT DEFAULT '',
  status TEXT DEFAULT 'abierto', created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author TEXT DEFAULT '', text TEXT NOT NULL, created_at TEXT
);
CREATE TABLE IF NOT EXISTS assets (key TEXT PRIMARY KEY, data TEXT NOT NULL, kind TEXT DEFAULT '', created_at TEXT);
`;
db.exec(SCHEMA);

// Migraciones suaves para bases creadas antes de la conciliación bancaria
function ensureColumn(table, col, ddl) {
  const cols = db.all(`PRAGMA table_info(${table})`).map(r => r.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
ensureColumn('units', 'pay_ref', "pay_ref TEXT DEFAULT ''");

// ---------------------------------------------------------------- helpers
const now = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function genCode(len = 8) {
  for (let tries = 0; tries < 50; tries++) {
    let c = '';
    const bytes = crypto.randomBytes(len);
    for (let i = 0; i < len; i++) c += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    if (!db.get('SELECT id FROM residents WHERE code = ?', [c]) &&
        !db.get('SELECT id FROM visits WHERE access_code = ?', [c])) return c;
  }
  throw new Error('No se pudo generar código único');
}
// Referencia de pago por unidad: numérica, 6-7 dígitos, única. El residente la
// pone al transferir y así el depósito se identifica solo en el estado de cuenta.
function genPayRef() {
  for (let tries = 0; tries < 100; tries++) {
    const ref = String(Math.floor(100000 + Math.random() * 9900000)); // 100000..9999999
    if (!db.get('SELECT id FROM units WHERE pay_ref = ?', [ref])) return ref;
  }
  throw new Error('No se pudo generar referencia única');
}
function validatePayRef(ref, excludeUnitId) {
  const v = String(ref || '').trim();
  if (!/^\d{6,7}$/.test(v)) return 'La referencia debe ser numérica de 6 o 7 dígitos';
  const dup = db.get('SELECT id FROM units WHERE pay_ref = ?', [v]);
  if (dup && String(dup.id) !== String(excludeUnitId || '')) return 'Esa referencia ya la usa otra unidad';
  return null;
}
// Unidades creadas antes de este módulo: generarles su referencia
for (const u of db.all("SELECT id FROM units WHERE pay_ref IS NULL OR pay_ref = ''")) {
  db.run('UPDATE units SET pay_ref = ? WHERE id = ?', [genPayRef(), u.id]);
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const calc = crypto.scryptSync(pw, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(calc, 'hex'));
}
function getSetting(k) { const r = db.get('SELECT value FROM settings WHERE key = ?', [k]); return r ? r.value : null; }
function setSetting(k, v) { db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v]); }

function newSession(role, residentId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  db.run('INSERT INTO sessions (token, role, resident_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    [token, role, residentId || null, now(), expires]);
  return token;
}
function getSession(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (req.query.token || null);
  if (!token) return null;
  const s = db.get('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!s) return null;
  if (s.expires_at && s.expires_at < now()) { db.run('DELETE FROM sessions WHERE token = ?', [token]); return null; }
  return s;
}
function requireAdmin(req, res, next) {
  const s = getSession(req);
  if (!s || s.role !== 'admin') return res.status(401).json({ error: 'Sesión de administrador requerida' });
  req.session = s; next();
}
function requireResident(req, res, next) {
  const s = getSession(req);
  if (!s || s.role !== 'resident' || !s.resident_id) return res.status(401).json({ error: 'Sesión de residente requerida' });
  const r = db.get('SELECT * FROM residents WHERE id = ? AND status = ?', [s.resident_id, 'activo']);
  if (!r) return res.status(401).json({ error: 'Residente no válido' });
  req.session = s; req.resident = r; next();
}
// Enriquecer lectura con consumo (diferencia contra la lectura anterior de la unidad)
function withConsumption(rows) {
  return rows.map(r => {
    const prev = db.get('SELECT value FROM readings WHERE unit_id = ? AND (date < ? OR (date = ? AND id < ?)) ORDER BY date DESC, id DESC LIMIT 1',
      [r.unit_id, r.date, r.date, r.id]);
    return { ...r, consumption: prev ? Math.round((r.value - prev.value) * 1000) / 1000 : null, has_photo: !!r.photo_key };
  });
}
function unitBalance(unitId) {
  const row = db.get("SELECT COALESCE(SUM(amount),0) AS total FROM charges WHERE unit_id = ? AND status = 'pendiente'", [unitId]);
  return row ? row.total : 0;
}

// ---------------------------------------------------------------- app
const app = express();
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/state', (req, res) => {
  res.json({
    app: 'PROMADIS · Administración Integral',
    hasAdmin: !!getSetting('admin_password'),
    counts: {
      condos: db.get('SELECT COUNT(*) c FROM condos').c,
      units: db.get('SELECT COUNT(*) c FROM units').c,
      residents: db.get('SELECT COUNT(*) c FROM residents').c,
      charges_pending: db.get("SELECT COUNT(*) c FROM charges WHERE status = 'pendiente'").c,
    },
  });
});

// ---------------------------------------------------------- autenticación
app.post('/api/admin/setup', (req, res) => {
  if (getSetting('admin_password')) return res.status(400).json({ error: 'La contraseña de administrador ya existe' });
  const pw = String(req.body.password || '');
  if (pw.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
  setSetting('admin_password', hashPassword(pw));
  res.json({ ok: true, token: newSession('admin', null) });
});
app.post('/api/admin/login', (req, res) => {
  const stored = getSetting('admin_password');
  if (!stored) return res.status(400).json({ error: 'Aún no hay contraseña de administrador' });
  if (!verifyPassword(String(req.body.password || ''), stored)) return res.status(401).json({ error: 'Contraseña incorrecta' });
  res.json({ ok: true, token: newSession('admin', null) });
});
app.post('/api/resident/login', (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const r = db.get('SELECT * FROM residents WHERE code = ? AND status = ?', [code, 'activo']);
  if (!r) return res.status(401).json({ error: 'Código no válido' });
  res.json({ ok: true, token: newSession('resident', r.id), resident: { id: r.id, name: r.name, unit_id: r.unit_id } });
});
app.post('/api/logout', (req, res) => {
  const s = getSession(req);
  if (s) db.run('DELETE FROM sessions WHERE token = ?', [s.token]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- admin: condominios
app.get('/api/condos', requireAdmin, (req, res) => {
  res.json(db.all('SELECT * FROM condos ORDER BY name'));
});
app.post('/api/condos', requireAdmin, (req, res) => {
  const b = req.body;
  if (!b.name) return res.status(400).json({ error: 'El condominio necesita nombre' });
  const r = db.run(`INSERT INTO condos (name, address, bank_name, account_holder, clabe, bank_account, monthly_fee, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [b.name, b.address || '', b.bank_name || '', b.account_holder || '', b.clabe || '', b.bank_account || '', Number(b.monthly_fee) || 0, b.notes || '', now()]);
  res.json(db.get('SELECT * FROM condos WHERE id = ?', [r.lastID]));
});
app.put('/api/condos/:id', requireAdmin, (req, res) => {
  const b = req.body;
  db.run(`UPDATE condos SET name = ?, address = ?, bank_name = ?, account_holder = ?, clabe = ?, bank_account = ?, monthly_fee = ?, notes = ? WHERE id = ?`,
    [b.name, b.address || '', b.bank_name || '', b.account_holder || '', b.clabe || '', b.bank_account || '', Number(b.monthly_fee) || 0, b.notes || '', req.params.id]);
  res.json(db.get('SELECT * FROM condos WHERE id = ?', [req.params.id]));
});
app.delete('/api/condos/:id', requireAdmin, (req, res) => {
  const units = db.all('SELECT id FROM units WHERE condo_id = ?', [req.params.id]).map(u => u.id);
  for (const uid of units) {
    db.run('DELETE FROM charges WHERE unit_id = ?', [uid]);
    db.run('DELETE FROM readings WHERE unit_id = ?', [uid]);
    db.run('DELETE FROM visits WHERE unit_id = ?', [uid]);
    db.run('DELETE FROM tickets WHERE unit_id = ?', [uid]);
    db.run('DELETE FROM residents WHERE unit_id = ?', [uid]);
  }
  db.run('DELETE FROM reservations WHERE condo_id = ?', [req.params.id]);
  db.run('DELETE FROM announcements WHERE condo_id = ?', [req.params.id]);
  db.run('DELETE FROM units WHERE condo_id = ?', [req.params.id]);
  db.run('DELETE FROM condos WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- admin: unidades
app.get('/api/units', requireAdmin, (req, res) => {
  const q = req.query.condo_id ? 'WHERE u.condo_id = ?' : '';
  const p = req.query.condo_id ? [req.query.condo_id] : [];
  res.json(db.all(`SELECT u.*, c.name AS condo_name FROM units u JOIN condos c ON c.id = u.condo_id ${q} ORDER BY c.name, u.label`, p));
});
app.post('/api/units', requireAdmin, (req, res) => {
  const b = req.body;
  if (!b.condo_id || !b.label) return res.status(400).json({ error: 'Faltan condominio o número de unidad' });
  let payRef = String(b.pay_ref || '').trim();
  if (payRef) { const err = validatePayRef(payRef, null); if (err) return res.status(400).json({ error: err }); }
  else payRef = genPayRef();
  const r = db.run(`INSERT INTO units (condo_id, label, type, monthly_fee, meter_number, notes, pay_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [b.condo_id, b.label, b.type || 'casa', b.monthly_fee === '' || b.monthly_fee == null ? null : Number(b.monthly_fee), b.meter_number || '', b.notes || '', payRef, now()]);
  res.json(db.get('SELECT * FROM units WHERE id = ?', [r.lastID]));
});
app.put('/api/units/:id', requireAdmin, (req, res) => {
  const b = req.body;
  const current = db.get('SELECT * FROM units WHERE id = ?', [req.params.id]);
  if (!current) return res.status(404).json({ error: 'Unidad no encontrada' });
  let payRef = String(b.pay_ref ?? current.pay_ref ?? '').trim();
  if (payRef) { const err = validatePayRef(payRef, req.params.id); if (err) return res.status(400).json({ error: err }); }
  else payRef = genPayRef();
  db.run(`UPDATE units SET label = ?, type = ?, monthly_fee = ?, meter_number = ?, notes = ?, pay_ref = ? WHERE id = ?`,
    [b.label, b.type || 'casa', b.monthly_fee === '' || b.monthly_fee == null ? null : Number(b.monthly_fee), b.meter_number || '', b.notes || '', payRef, req.params.id]);
  res.json(db.get('SELECT * FROM units WHERE id = ?', [req.params.id]));
});
app.delete('/api/units/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM charges WHERE unit_id = ?', [req.params.id]);
  db.run('DELETE FROM readings WHERE unit_id = ?', [req.params.id]);
  db.run('DELETE FROM visits WHERE unit_id = ?', [req.params.id]);
  db.run('DELETE FROM tickets WHERE unit_id = ?', [req.params.id]);
  db.run('DELETE FROM residents WHERE unit_id = ?', [req.params.id]);
  db.run('DELETE FROM units WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- admin: residentes
app.get('/api/residents', requireAdmin, (req, res) => {
  const q = req.query.condo_id ? 'WHERE u.condo_id = ?' : '';
  const p = req.query.condo_id ? [req.query.condo_id] : [];
  res.json(db.all(`SELECT r.*, u.label AS unit_label, u.condo_id FROM residents r JOIN units u ON u.id = r.unit_id ${q} ORDER BY r.name`, p));
});
app.post('/api/residents', requireAdmin, (req, res) => {
  const b = req.body;
  if (!b.unit_id || !b.name) return res.status(400).json({ error: 'Faltan unidad o nombre' });
  const code = (b.code || '').trim().toUpperCase() || genCode(8);
  if (!/^[A-Z0-9]{8}$/.test(code)) return res.status(400).json({ error: 'El código debe tener 8 caracteres (letras y números)' });
  if (db.get('SELECT id FROM residents WHERE code = ?', [code])) return res.status(409).json({ error: 'Ese código ya está en uso' });
  const r = db.run(`INSERT INTO residents (unit_id, name, type, phone, email, code, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'activo', ?) RETURNING id`,
    [b.unit_id, b.name, b.type || 'propietario', b.phone || '', b.email || '', code, now()]);
  res.json(db.get('SELECT * FROM residents WHERE id = ?', [r.lastID]));
});
app.put('/api/residents/:id', requireAdmin, (req, res) => {
  const b = req.body;
  db.run(`UPDATE residents SET name = ?, type = ?, phone = ?, email = ?, status = ? WHERE id = ?`,
    [b.name, b.type || 'propietario', b.phone || '', b.email || '', b.status || 'activo', req.params.id]);
  res.json(db.get('SELECT * FROM residents WHERE id = ?', [req.params.id]));
});
app.post('/api/residents/:id/new-code', requireAdmin, (req, res) => {
  const code = genCode(8);
  db.run('UPDATE residents SET code = ? WHERE id = ?', [code, req.params.id]);
  res.json({ ok: true, code });
});
app.delete('/api/residents/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM sessions WHERE resident_id = ?', [req.params.id]);
  db.run('DELETE FROM residents WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- admin: cargos
app.get('/api/charges', requireAdmin, (req, res) => {
  const where = [], p = [];
  if (req.query.condo_id) { where.push('ch.condo_id = ?'); p.push(req.query.condo_id); }
  if (req.query.unit_id) { where.push('ch.unit_id = ?'); p.push(req.query.unit_id); }
  if (req.query.status) { where.push('ch.status = ?'); p.push(req.query.status); }
  if (req.query.period) { where.push('ch.period = ?'); p.push(req.query.period); }
  const q = where.length ? 'WHERE ' + where.join(' AND ') : '';
  res.json(db.all(`SELECT ch.*, u.label AS unit_label FROM charges ch JOIN units u ON u.id = ch.unit_id ${q} ORDER BY ch.period DESC, ch.id DESC LIMIT 1000`, p));
});
app.post('/api/charges', requireAdmin, (req, res) => {
  const b = req.body;
  const unit = db.get('SELECT * FROM units WHERE id = ?', [b.unit_id]);
  if (!unit) return res.status(400).json({ error: 'Unidad no válida' });
  const r = db.run(`INSERT INTO charges (condo_id, unit_id, type, concept, amount, period, due_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pendiente', ?) RETURNING id`,
    [unit.condo_id, unit.id, b.type || 'cuota', b.concept || '', Number(b.amount) || 0, b.period || today().slice(0, 7), b.due_date || null, now()]);
  res.json(db.get('SELECT * FROM charges WHERE id = ?', [r.lastID]));
});
// Generación mensual masiva: un cargo por unidad del condominio
app.post('/api/charges/generate', requireAdmin, (req, res) => {
  const b = req.body;
  const condo = db.get('SELECT * FROM condos WHERE id = ?', [b.condo_id]);
  if (!condo) return res.status(400).json({ error: 'Condominio no válido' });
  const period = b.period || today().slice(0, 7);
  const type = b.type || 'cuota';
  const concept = b.concept || (type === 'cuota' ? 'Cuota de mantenimiento' : type === 'agua' ? 'Consumo de agua' : 'Cargo extraordinario');
  const units = db.all('SELECT * FROM units WHERE condo_id = ?', [condo.id]);
  let created = 0, skipped = 0;
  for (const u of units) {
    const exists = db.get('SELECT id FROM charges WHERE unit_id = ? AND period = ? AND type = ? AND concept = ?', [u.id, period, type, concept]);
    if (exists) { skipped++; continue; }
    const amount = b.amount != null && b.amount !== '' ? Number(b.amount) : (u.monthly_fee != null ? u.monthly_fee : condo.monthly_fee) || 0;
    db.run(`INSERT INTO charges (condo_id, unit_id, type, concept, amount, period, due_date, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pendiente', ?)`,
      [condo.id, u.id, type, concept, amount, period, b.due_date || null, now()]);
    created++;
  }
  res.json({ ok: true, created, skipped, total_units: units.length });
});
app.post('/api/charges/:id/pay', requireAdmin, (req, res) => {
  db.run("UPDATE charges SET status = 'pagado', paid_at = ?, paid_method = ? WHERE id = ?",
    [req.body.paid_at || today(), req.body.paid_method || 'transferencia', req.params.id]);
  res.json(db.get('SELECT * FROM charges WHERE id = ?', [req.params.id]));
});
app.post('/api/charges/:id/unpay', requireAdmin, (req, res) => {
  db.run("UPDATE charges SET status = 'pendiente', paid_at = NULL, paid_method = '' WHERE id = ?", [req.params.id]);
  res.json(db.get('SELECT * FROM charges WHERE id = ?', [req.params.id]));
});
app.delete('/api/charges/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM charges WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- admin: lecturas
app.get('/api/readings', requireAdmin, (req, res) => {
  const q = req.query.unit_id ? 'WHERE r.unit_id = ?' : '';
  const p = req.query.unit_id ? [req.query.unit_id] : [];
  const rows = db.all(`SELECT r.*, u.label AS unit_label, u.condo_id FROM readings r JOIN units u ON u.id = r.unit_id ${q} ORDER BY r.date DESC, r.id DESC LIMIT 500`, p);
  res.json(withConsumption(rows));
});
function saveReading(b, source) {
  const unit = db.get('SELECT * FROM units WHERE id = ?', [b.unit_id]);
  if (!unit) return { error: 'Unidad no válida' };
  if (b.value === '' || b.value == null || isNaN(Number(b.value))) return { error: 'La lectura debe ser un número' };
  let photoKey = null;
  if (b.photo && String(b.photo).startsWith('data:image/')) {
    photoKey = 'reading-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
    db.run('INSERT INTO assets (key, data, kind, created_at) VALUES (?, ?, ?, ?)', [photoKey, b.photo, 'reading', now()]);
  }
  const r = db.run(`INSERT INTO readings (unit_id, value, date, photo_key, source, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [unit.id, Number(b.value), b.date || today(), photoKey, source, b.note || '', now()]);
  return db.get('SELECT * FROM readings WHERE id = ?', [r.lastID]);
}
app.post('/api/readings', requireAdmin, (req, res) => {
  const out = saveReading(req.body, 'admin');
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(withConsumption([out])[0]);
});
app.delete('/api/readings/:id', requireAdmin, (req, res) => {
  const r = db.get('SELECT * FROM readings WHERE id = ?', [req.params.id]);
  if (r && r.photo_key) db.run('DELETE FROM assets WHERE key = ?', [r.photo_key]);
  db.run('DELETE FROM readings WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});
app.get('/api/photos/:key', (req, res) => {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: 'Sesión requerida' });
  const a = db.get('SELECT * FROM assets WHERE key = ?', [req.params.key]);
  if (!a) return res.status(404).json({ error: 'Foto no encontrada' });
  if (s.role === 'resident') {
    const reading = db.get('SELECT * FROM readings WHERE photo_key = ?', [req.params.key]);
    const me = db.get('SELECT * FROM residents WHERE id = ?', [s.resident_id]);
    if (!reading || !me || reading.unit_id !== me.unit_id) return res.status(403).json({ error: 'Sin acceso a esta foto' });
  }
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(a.data || '');
  if (!m) return res.status(415).json({ error: 'Formato de imagen no válido' });
  res.type(m[1]).send(Buffer.from(m[2], 'base64'));
});

// ---------------------------------------------------------- admin: reservaciones, anuncios, visitas, tickets, notas
app.get('/api/reservations', requireAdmin, (req, res) => {
  const q = req.query.condo_id ? 'WHERE r.condo_id = ?' : '';
  const p = req.query.condo_id ? [req.query.condo_id] : [];
  res.json(db.all(`SELECT r.*, u.label AS unit_label FROM reservations r LEFT JOIN units u ON u.id = r.unit_id ${q} ORDER BY r.date DESC, r.id DESC LIMIT 500`, p));
});
function saveReservation(b, resident) {
  const unit = db.get('SELECT * FROM units WHERE id = ?', [resident ? resident.unit_id : b.unit_id]);
  if (!unit) return { error: 'Unidad no válida' };
  if (!b.area || !b.date) return { error: 'Faltan área o fecha' };
  const r = db.run(`INSERT INTO reservations (condo_id, unit_id, resident_id, area, date, start_time, end_time, status, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [unit.condo_id, unit.id, resident ? resident.id : (b.resident_id || null), b.area, b.date, b.start_time || '', b.end_time || '',
     resident ? 'pendiente' : (b.status || 'aprobada'), b.notes || '', now()]);
  return db.get('SELECT * FROM reservations WHERE id = ?', [r.lastID]);
}
app.post('/api/reservations', requireAdmin, (req, res) => {
  const out = saveReservation(req.body, null);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});
app.post('/api/reservations/:id/status', requireAdmin, (req, res) => {
  if (!['pendiente', 'aprobada', 'rechazada', 'cancelada'].includes(req.body.status)) return res.status(400).json({ error: 'Estado no válido' });
  db.run('UPDATE reservations SET status = ? WHERE id = ?', [req.body.status, req.params.id]);
  res.json(db.get('SELECT * FROM reservations WHERE id = ?', [req.params.id]));
});
app.delete('/api/reservations/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM reservations WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/announcements', requireAdmin, (req, res) => {
  res.json(db.all('SELECT * FROM announcements ORDER BY id DESC LIMIT 500'));
});
app.post('/api/announcements', requireAdmin, (req, res) => {
  if (!req.body.title) return res.status(400).json({ error: 'El anuncio necesita título' });
  const r = db.run('INSERT INTO announcements (condo_id, title, body, created_at) VALUES (?, ?, ?, ?) RETURNING id',
    [req.body.condo_id || null, req.body.title, req.body.body || '', now()]);
  res.json(db.get('SELECT * FROM announcements WHERE id = ?', [r.lastID]));
});
app.delete('/api/announcements/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM announcements WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/visits', requireAdmin, (req, res) => {
  const q = req.query.condo_id ? 'WHERE u.condo_id = ?' : '';
  const p = req.query.condo_id ? [req.query.condo_id] : [];
  res.json(db.all(`SELECT v.*, u.label AS unit_label FROM visits v JOIN units u ON u.id = v.unit_id ${q} ORDER BY v.date DESC, v.id DESC LIMIT 500`, p));
});
function saveVisit(b, resident) {
  const unit = db.get('SELECT * FROM units WHERE id = ?', [resident ? resident.unit_id : b.unit_id]);
  if (!unit) return { error: 'Unidad no válida' };
  if (!b.visitor_name || !b.date) return { error: 'Faltan nombre del visitante o fecha' };
  const r = db.run(`INSERT INTO visits (unit_id, resident_id, visitor_name, date, access_code, status, notes, created_at)
    VALUES (?, ?, ?, ?, ?, 'registrada', ?, ?) RETURNING id`,
    [unit.id, resident ? resident.id : (b.resident_id || null), b.visitor_name, b.date, genCode(8), b.notes || '', now()]);
  return db.get('SELECT * FROM visits WHERE id = ?', [r.lastID]);
}
app.post('/api/visits', requireAdmin, (req, res) => {
  const out = saveVisit(req.body, null);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});
app.post('/api/visits/:id/status', requireAdmin, (req, res) => {
  db.run('UPDATE visits SET status = ? WHERE id = ?', [req.body.status || 'registrada', req.params.id]);
  res.json(db.get('SELECT * FROM visits WHERE id = ?', [req.params.id]));
});
app.delete('/api/visits/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM visits WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/tickets', requireAdmin, (req, res) => {
  res.json(db.all(`SELECT t.*, u.label AS unit_label FROM tickets t LEFT JOIN units u ON u.id = t.unit_id ORDER BY t.id DESC LIMIT 500`));
});
function saveTicket(b, resident) {
  if (!b.title) return { error: 'El reporte necesita título' };
  const r = db.run(`INSERT INTO tickets (unit_id, resident_id, title, description, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'abierto', ?, ?) RETURNING id`,
    [resident ? resident.unit_id : (b.unit_id || null), resident ? resident.id : (b.resident_id || null), b.title, b.description || '', now(), now()]);
  return db.get('SELECT * FROM tickets WHERE id = ?', [r.lastID]);
}
app.post('/api/tickets', requireAdmin, (req, res) => {
  const out = saveTicket(req.body, null);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});
app.post('/api/tickets/:id/status', requireAdmin, (req, res) => {
  if (!['abierto', 'en_proceso', 'cerrado'].includes(req.body.status)) return res.status(400).json({ error: 'Estado no válido' });
  db.run('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?', [req.body.status, now(), req.params.id]);
  res.json(db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]));
});
app.delete('/api/tickets/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM tickets WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/feedback', requireAdmin, (req, res) => {
  res.json(db.all('SELECT * FROM feedback ORDER BY id DESC LIMIT 500'));
});
app.post('/api/feedback', (req, res) => {
  if (!req.body.text) return res.status(400).json({ error: 'La nota no puede ir vacía' });
  const r = db.run('INSERT INTO feedback (author, text, created_at) VALUES (?, ?, ?) RETURNING id',
    [req.body.author || '', req.body.text, now()]);
  res.json(db.get('SELECT * FROM feedback WHERE id = ?', [r.lastID]));
});
app.delete('/api/feedback/:id', requireAdmin, (req, res) => {
  db.run('DELETE FROM feedback WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- QR de pago (CoDi / SPEI)
// Devuelve los datos bancarios de la asociación y un QR (PNG en data URL) con
// la cadena de pago: beneficiario, CLABE y, si se pide, monto y concepto.
app.get('/api/payment-qr/:condoId', async (req, res) => {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: 'Sesión requerida' });
  const condo = db.get('SELECT * FROM condos WHERE id = ?', [req.params.condoId]);
  if (!condo) return res.status(404).json({ error: 'Condominio no encontrado' });
  let myUnit = null;
  if (s.role === 'resident') {
    const me = db.get('SELECT * FROM residents WHERE id = ?', [s.resident_id]);
    myUnit = me && db.get('SELECT * FROM units WHERE id = ?', [me.unit_id]);
    if (!myUnit || myUnit.condo_id !== condo.id) return res.status(403).json({ error: 'Sin acceso a este condominio' });
  }
  const amount = req.query.amount ? Number(req.query.amount) : null;
  const payRef = String(req.query.ref || (myUnit ? myUnit.pay_ref : '') || '').trim();
  const payload = [
    'Pago PROMADIS',
    'Beneficiario: ' + (condo.account_holder || condo.name),
    'Banco: ' + (condo.bank_name || ''),
    'CLABE: ' + (condo.clabe || ''),
    condo.bank_account ? 'Cuenta: ' + condo.bank_account : '',
    amount ? 'Monto: $' + amount.toFixed(2) : '',
    req.query.concept ? 'Concepto: ' + req.query.concept : '',
    payRef ? 'Referencia: ' + payRef : '',
  ].filter(Boolean).join('\n');
  let qr = null;
  try {
    const QRCode = require('qrcode');
    qr = await QRCode.toDataURL(payload, { width: 320, margin: 2 });
  } catch (e) { qr = null; }
  res.json({ condo: { id: condo.id, name: condo.name, bank_name: condo.bank_name, account_holder: condo.account_holder, clabe: condo.clabe, bank_account: condo.bank_account }, pay_ref: payRef || null, payload, qr });
});

// ---------------------------------------------------------- portal del residente
app.get('/api/me', requireResident, (req, res) => {
  const me = req.resident;
  const unit = db.get('SELECT * FROM units WHERE id = ?', [me.unit_id]);
  const condo = unit && db.get('SELECT * FROM condos WHERE id = ?', [unit.condo_id]);
  const charges = db.all('SELECT * FROM charges WHERE unit_id = ? ORDER BY period DESC, id DESC LIMIT 200', [me.unit_id]);
  const readings = withConsumption(db.all('SELECT * FROM readings WHERE unit_id = ? ORDER BY date DESC, id DESC LIMIT 100', [me.unit_id]));
  res.json({
    resident: { id: me.id, name: me.name, type: me.type },
    unit, condo,
    balance: unitBalance(me.unit_id),
    charges, readings,
    announcements: db.all('SELECT * FROM announcements WHERE condo_id IS NULL OR condo_id = ? ORDER BY id DESC LIMIT 100', [unit ? unit.condo_id : -1]),
    reservations: db.all('SELECT * FROM reservations WHERE unit_id = ? ORDER BY date DESC, id DESC LIMIT 100', [me.unit_id]),
    visits: db.all('SELECT * FROM visits WHERE unit_id = ? ORDER BY date DESC, id DESC LIMIT 100', [me.unit_id]),
    tickets: db.all('SELECT * FROM tickets WHERE unit_id = ? ORDER BY id DESC LIMIT 100', [me.unit_id]),
  });
});
app.post('/api/me/readings', requireResident, (req, res) => {
  const out = saveReading({ ...req.body, unit_id: req.resident.unit_id }, 'residente');
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(withConsumption([out])[0]);
});
app.post('/api/me/reservations', requireResident, (req, res) => {
  const out = saveReservation(req.body, req.resident);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});
app.post('/api/me/visits', requireResident, (req, res) => {
  const out = saveVisit(req.body, req.resident);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});
app.post('/api/me/tickets', requireResident, (req, res) => {
  const out = saveTicket(req.body, req.resident);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});

// ---------------------------------------------------------- conciliación bancaria
// El admin sube el estado de cuenta (CSV o Excel, o pega el texto) y la app
// identifica quién pagó cada depósito: primero por la referencia de pago de la
// unidad dentro del concepto, y si no trae referencia, por cargos pendientes
// del mismo monto exacto. El admin confirma, reasigna o ignora cada depósito.
function normText(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
}
function parseMoney(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[$\s]/g, '').replace(/,/g, '');
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
  const n = parseFloat(s);
  if (isNaN(n)) return null;
  return neg ? -n : n;
}
function parseStmtDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) { // serial de fecha de Excel
    const d = new Date(Math.round((v - 25569) * 86400 * 1000));
    return isNaN(d) ? null : d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/.exec(s);
  if (m) {
    let a = Number(m[1]), b = Number(m[2]), y = m[3];
    if (y.length === 2) y = '20' + y;
    const d = a > 12 ? b : a, mo = a > 12 ? a : b; // en México: día/mes/año
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}
function parseCsvText(text) {
  const clean = String(text || '').replace(/^﻿/, '');
  const firstLine = clean.split(/\r?\n/).find(l => l.trim()) || '';
  const delim = [';', '\t', ','].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQ) {
      if (ch === '"') { if (clean[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim() !== ''));
}
const STMT_COLS = [
  ['date', ['fecha', 'date', 'dia', 'fechaoperacion', 'fechamovimiento', 'fechadetransaccion']],
  ['concept', ['concepto', 'descripcion', 'detalle', 'movimiento', 'description', 'concept', 'nombredelmovimiento']],
  ['ref', ['referencia', 'referencianumerica', 'folio']],
  ['deposit', ['deposito', 'depositos', 'abono', 'abonos', 'importeabono', 'credito', 'creditos', 'haber', 'ingreso', 'ingresos', 'deposit']],
  ['withdrawal', ['retiro', 'retiros', 'cargo', 'cargos', 'importecargo', 'debito', 'debitos', 'debe', 'egreso', 'egresos', 'withdrawal']],
  ['amount', ['monto', 'importe', 'cantidad', 'valor', 'amount']],
  ['balance', ['saldo', 'balance']],
];
function mapStmtHeader(row) {
  const map = {};
  row.forEach((cell, i) => {
    const n = normText(cell);
    if (!n) return;
    for (const [key, words] of STMT_COLS) {
      if (map[key] != null) continue;
      if (words.some(w => n === w || n.startsWith(w))) { map[key] = i; break; }
    }
  });
  return map;
}
function rowsToMovements(rows) {
  let hi = -1, map = null;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const m = mapStmtHeader(rows[i]);
    if (m.date != null && (m.concept != null || m.deposit != null || m.amount != null)) { hi = i; map = m; break; }
  }
  if (hi < 0) return { error: 'No se encontró la fila de encabezados del estado de cuenta (se buscan columnas de fecha, concepto y depósito/abono).' };
  const out = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i];
    const date = parseStmtDate(r[map.date]);
    if (!date) continue;
    let concept = map.concept != null ? String(r[map.concept] ?? '').trim() : '';
    if (map.ref != null && r[map.ref]) concept = (concept + ' ' + String(r[map.ref]).trim()).trim();
    let deposit = map.deposit != null ? parseMoney(r[map.deposit]) : null;
    let withdrawal = map.withdrawal != null ? parseMoney(r[map.withdrawal]) : null;
    if (deposit == null && withdrawal == null && map.amount != null) {
      const a = parseMoney(r[map.amount]);
      if (a != null) { if (a >= 0) deposit = a; else withdrawal = -a; }
    }
    deposit = Math.abs(deposit || 0); withdrawal = Math.abs(withdrawal || 0);
    if (!deposit && !withdrawal) continue;
    const balance = map.balance != null ? parseMoney(r[map.balance]) : null;
    out.push({ date, concept, deposit, withdrawal, balance });
  }
  return { movements: out };
}
app.post('/api/reconciliation/import', requireAdmin, (req, res) => {
  const b = req.body;
  let rows = null;
  const source = b.filename || 'texto pegado';
  try {
    if (b.data_base64) {
      const buf = Buffer.from(b.data_base64, 'base64');
      if (buf[0] === 0x50 && buf[1] === 0x4B) { // firma ZIP = archivo .xlsx
        const XLSX = require('xlsx');
        const wb = XLSX.read(buf, { type: 'buffer', cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
      } else {
        rows = parseCsvText(buf.toString('utf8'));
      }
    } else if (b.text) {
      rows = parseCsvText(b.text);
    }
  } catch (e) {
    return res.status(400).json({ error: 'No se pudo leer el archivo: ' + e.message });
  }
  if (!rows) return res.status(400).json({ error: 'Sube un archivo CSV o Excel, o pega el texto del estado de cuenta' });
  const parsed = rowsToMovements(rows);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const condoId = b.condo_id ? Number(b.condo_id) : null;
  let inserted = 0, duplicates = 0;
  for (const mv of parsed.movements) {
    const fp = crypto.createHash('sha256')
      .update([condoId || '', mv.date, mv.deposit - mv.withdrawal, mv.concept.toLowerCase(), mv.balance ?? ''].join('|'))
      .digest('hex');
    if (db.get('SELECT id FROM bank_movements WHERE fingerprint = ?', [fp])) { duplicates++; continue; }
    db.run(`INSERT INTO bank_movements (condo_id, date, concept, deposit, withdrawal, balance, fingerprint, status, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'sin_asignar', ?, ?)`,
      [condoId, mv.date, mv.concept, mv.deposit, mv.withdrawal, mv.balance, fp, source, now()]);
    inserted++;
  }
  res.json({ ok: true, inserted, duplicates, total: parsed.movements.length });
});
function movementProposal(mv) {
  if (mv.status !== 'sin_asignar' || !(mv.deposit > 0)) return null;
  // (a) La referencia de pago de una unidad aparece en el concepto
  for (const d of (mv.concept.match(/\d{4,}/g) || [])) {
    const u = db.get(`SELECT u.*, c.name AS condo_name FROM units u JOIN condos c ON c.id = u.condo_id
      WHERE u.pay_ref = ? ${mv.condo_id ? 'AND u.condo_id = ?' : ''}`, mv.condo_id ? [d, mv.condo_id] : [d]);
    if (u) return { type: 'referencia', unit_id: u.id, unit_label: u.label, condo_name: u.condo_name, pay_ref: u.pay_ref };
  }
  // (b) Cargos pendientes del monto exacto
  const rows = db.all(`SELECT ch.id, ch.unit_id, ch.period, ch.concept, u.label AS unit_label, c.name AS condo_name
    FROM charges ch JOIN units u ON u.id = ch.unit_id JOIN condos c ON c.id = u.condo_id
    WHERE ch.status = 'pendiente' AND ABS(ch.amount - ?) < 0.005 ${mv.condo_id ? 'AND ch.condo_id = ?' : ''} ORDER BY ch.period, ch.id`,
    mv.condo_id ? [mv.deposit, mv.condo_id] : [mv.deposit]);
  if (!rows.length) return { type: 'sin_coincidencia' };
  const byUnit = {};
  for (const r of rows) {
    (byUnit[r.unit_id] = byUnit[r.unit_id] || { unit_id: r.unit_id, unit_label: r.unit_label, condo_name: r.condo_name, charges: [] })
      .charges.push({ id: r.id, period: r.period, concept: r.concept });
  }
  return { type: 'monto', candidates: Object.values(byUnit) };
}
app.get('/api/reconciliation', requireAdmin, (req, res) => {
  const where = [], p = [];
  if (req.query.condo_id) { where.push('bm.condo_id = ?'); p.push(req.query.condo_id); }
  if (req.query.status) { where.push('bm.status = ?'); p.push(req.query.status); }
  const q = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const rows = db.all(`SELECT bm.*, u.label AS assigned_unit_label, c.name AS condo_name FROM bank_movements bm
    LEFT JOIN units u ON u.id = bm.assigned_unit_id LEFT JOIN condos c ON c.id = bm.condo_id ${q}
    ORDER BY bm.date DESC, bm.id DESC LIMIT 1000`, p);
  res.json(rows.map(mv => ({ ...mv, proposal: movementProposal(mv) })));
});
app.post('/api/reconciliation/:id/assign', requireAdmin, (req, res) => {
  const mv = db.get('SELECT * FROM bank_movements WHERE id = ?', [req.params.id]);
  if (!mv) return res.status(404).json({ error: 'Movimiento no encontrado' });
  if (mv.status === 'asignado') return res.status(400).json({ error: 'Este movimiento ya está asignado; primero deshaz la asignación' });
  if (!(mv.deposit > 0)) return res.status(400).json({ error: 'Solo se pueden asignar depósitos (abonos)' });
  const unit = db.get('SELECT * FROM units WHERE id = ?', [req.body.unit_id]);
  if (!unit) return res.status(400).json({ error: 'Unidad no válida' });
  const pending = db.all("SELECT * FROM charges WHERE unit_id = ? AND status = 'pendiente' ORDER BY period ASC, id ASC", [unit.id]);
  if (!pending.length) return res.status(400).json({ error: 'Esa unidad no tiene cargos pendientes' });
  let remaining = Math.round(mv.deposit * 100) / 100;
  const paid = [];
  for (const ch of pending) {
    const amt = Math.round(Number(ch.amount) * 100) / 100;
    if (amt > remaining + 0.001) break;
    db.run("UPDATE charges SET status = 'pagado', paid_at = ?, paid_method = 'transferencia' WHERE id = ?", [mv.date, ch.id]);
    paid.push(ch.id);
    remaining = Math.round((remaining - amt) * 100) / 100;
  }
  if (!paid.length) {
    return res.status(400).json({ error: `El depósito de ${mv.deposit} no cubre el cargo pendiente más antiguo de la unidad (${pending[0].concept} ${pending[0].period}: ${pending[0].amount})` });
  }
  db.run("UPDATE bank_movements SET status = 'asignado', assigned_unit_id = ?, assigned_charges = ? WHERE id = ?",
    [unit.id, JSON.stringify(paid), mv.id]);
  res.json({ ok: true, paid_charges: paid, applied: Math.round((mv.deposit - remaining) * 100) / 100, leftover: remaining });
});
app.post('/api/reconciliation/:id/unassign', requireAdmin, (req, res) => {
  const mv = db.get('SELECT * FROM bank_movements WHERE id = ?', [req.params.id]);
  if (!mv) return res.status(404).json({ error: 'Movimiento no encontrado' });
  if (mv.status !== 'asignado') return res.status(400).json({ error: 'Este movimiento no está asignado' });
  let ids = [];
  try { ids = JSON.parse(mv.assigned_charges || '[]'); } catch (e) { ids = []; }
  let reverted = 0;
  for (const cid of ids) {
    const ch = db.get('SELECT * FROM charges WHERE id = ?', [cid]);
    if (ch && ch.status === 'pagado') {
      db.run("UPDATE charges SET status = 'pendiente', paid_at = NULL, paid_method = '' WHERE id = ?", [cid]);
      reverted++;
    }
  }
  db.run("UPDATE bank_movements SET status = 'sin_asignar', assigned_unit_id = NULL, assigned_charges = '' WHERE id = ?", [mv.id]);
  res.json({ ok: true, reverted });
});
app.post('/api/reconciliation/:id/ignore', requireAdmin, (req, res) => {
  const mv = db.get('SELECT * FROM bank_movements WHERE id = ?', [req.params.id]);
  if (!mv) return res.status(404).json({ error: 'Movimiento no encontrado' });
  if (mv.status === 'asignado') return res.status(400).json({ error: 'Primero deshaz la asignación' });
  db.run("UPDATE bank_movements SET status = 'ignorado' WHERE id = ?", [mv.id]);
  res.json({ ok: true });
});
app.post('/api/reconciliation/:id/unignore', requireAdmin, (req, res) => {
  db.run("UPDATE bank_movements SET status = 'sin_asignar' WHERE id = ? AND status = 'ignorado'", [req.params.id]);
  res.json({ ok: true });
});
app.delete('/api/reconciliation/:id', requireAdmin, (req, res) => {
  const mv = db.get('SELECT * FROM bank_movements WHERE id = ?', [req.params.id]);
  if (!mv) return res.status(404).json({ error: 'Movimiento no encontrado' });
  if (mv.status === 'asignado') return res.status(400).json({ error: 'Primero deshaz la asignación para poder eliminar el movimiento' });
  db.run('DELETE FROM bank_movements WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
});

// ---------------------------------------------------------- respaldo / importación
// Pensado para la migración desde el Space: exporta todo en JSON (sin sesiones
// ni la contraseña) y permite importar ese mismo formato en una base vacía.
const EXPORT_TABLES = ['condos', 'units', 'residents', 'charges', 'readings', 'reservations', 'announcements', 'visits', 'tickets', 'feedback', 'assets', 'bank_movements'];
app.get('/api/backup', requireAdmin, (req, res) => {
  const out = { app: 'promadis', version: 1, exported_at: now() };
  for (const t of EXPORT_TABLES) out[t] = db.all(`SELECT * FROM ${t}`);
  res.json(out);
});
app.post('/api/import', requireAdmin, (req, res) => {
  const data = req.body;
  if (!data || data.app !== 'promadis') return res.status(400).json({ error: 'Archivo de respaldo no válido' });
  const counts = {};
  sql.exec('BEGIN');
  try {
    for (const t of EXPORT_TABLES) {
      const rows = Array.isArray(data[t]) ? data[t] : [];
      counts[t] = 0;
      for (const row of rows) {
        const cols = Object.keys(row).filter(c => c !== 'id' || t === 'assets');
        const keyCol = t === 'assets' ? 'key' : 'id';
        const exists = t === 'assets'
          ? db.get('SELECT key FROM assets WHERE key = ?', [row.key])
          : db.get(`SELECT id FROM ${t} WHERE id = ?`, [row.id]);
        if (exists) continue;
        const ph = cols.map(() => '?').join(', ');
        db.run(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${ph})`, cols.map(c => row[c]));
        counts[t]++;
      }
    }
    sql.exec('COMMIT');
  } catch (e) {
    sql.exec('ROLLBACK');
    return res.status(400).json({ error: 'Error al importar: ' + e.message });
  }
  res.json({ ok: true, inserted: counts });
});

// ---------------------------------------------------------------- arranque
app.listen(PORT, () => {
  console.log(`PROMADIS · Administración Integral en puerto ${PORT} (db: sqlite ${path.join(DATA_DIR, 'promadis.db')})`);
});
