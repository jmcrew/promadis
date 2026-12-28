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
  const r = db.run(`INSERT INTO units (condo_id, label, type, monthly_fee, meter_number, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [b.condo_id, b.label, b.type || 'casa', b.monthly_fee === '' || b.monthly_fee == null ? null : Number(b.monthly_fee), b.meter_number || '', b.notes || '', now()]);
  res.json(db.get('SELECT * FROM units WHERE id = ?', [r.lastID]));
});
app.put('/api/units/:id', requireAdmin, (req, res) => {
  const b = req.body;
  db.run(`UPDATE units SET label = ?, type = ?, monthly_fee = ?, meter_number = ?, notes = ? WHERE id = ?`,
    [b.label, b.type || 'casa', b.monthly_fee === '' || b.monthly_fee == null ? null : Number(b.monthly_fee), b.meter_number || '', b.notes || '', req.params.id]);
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
  if (s.role === 'resident') {
    const me = db.get('SELECT * FROM residents WHERE id = ?', [s.resident_id]);
    const unit = me && db.get('SELECT * FROM units WHERE id = ?', [me.unit_id]);
    if (!unit || unit.condo_id !== condo.id) return res.status(403).json({ error: 'Sin acceso a este condominio' });
  }
  const amount = req.query.amount ? Number(req.query.amount) : null;
  const payload = [
    'Pago PROMADIS',
    'Beneficiario: ' + (condo.account_holder || condo.name),
    'Banco: ' + (condo.bank_name || ''),
    'CLABE: ' + (condo.clabe || ''),
    condo.bank_account ? 'Cuenta: ' + condo.bank_account : '',
    amount ? 'Monto: $' + amount.toFixed(2) : '',
    req.query.concept ? 'Concepto: ' + req.query.concept : '',
  ].filter(Boolean).join('\n');
  let qr = null;
  try {
    const QRCode = require('qrcode');
    qr = await QRCode.toDataURL(payload, { width: 320, margin: 2 });
  } catch (e) { qr = null; }
  res.json({ condo: { id: condo.id, name: condo.name, bank_name: condo.bank_name, account_holder: condo.account_holder, clabe: condo.clabe, bank_account: condo.bank_account }, payload, qr });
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

// ---------------------------------------------------------- respaldo / importación
// Pensado para la migración desde el Space: exporta todo en JSON (sin sesiones
// ni la contraseña) y permite importar ese mismo formato en una base vacía.
const EXPORT_TABLES = ['condos', 'units', 'residents', 'charges', 'readings', 'reservations', 'announcements', 'visits', 'tickets', 'feedback', 'assets'];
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
