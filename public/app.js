// PROMADIS · Administración Integral — frontend
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => '$' + Number(v || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => { if (!d) return ''; const p = String(d).slice(0, 10).split('-'); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : d; };
const fmtDateTime = (d) => { if (!d) return ''; const s = String(d); return fmtDate(s) + (s.length > 10 ? ' ' + s.slice(11, 16) : ''); };
const AGENT_VISIT_TYPES = ['rondín', 'supervisión', 'mantenimiento', 'cobranza', 'junta', 'otro'];

let token = localStorage.getItem('promadis_token') || null;
let role = localStorage.getItem('promadis_role') || null;
let cache = { condos: [], units: [], residents: [], agents: [] };
let adminSection = 'resumen';
let residentSection = 'inicio';
let agentSection = 'inicio';
let meData = null;
let agentData = null;

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(path, { ...opts, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ('Error ' + r.status));
  return data;
}
function setSession(t, r) {
  token = t; role = r;
  if (t) { localStorage.setItem('promadis_token', t); localStorage.setItem('promadis_role', r); }
  else { localStorage.removeItem('promadis_token'); localStorage.removeItem('promadis_role'); }
}
function show(view) {
  $('#authView').classList.toggle('hidden', view !== 'auth');
  $('#adminView').classList.toggle('hidden', view !== 'admin');
  $('#residentView').classList.toggle('hidden', view !== 'resident');
  $('#agentView').classList.toggle('hidden', view !== 'agent');
  $('#sessionBox').classList.toggle('hidden', view === 'auth');
  $('#sessionLabel').textContent = view === 'admin' ? 'Administración'
    : view === 'resident' && meData ? ('Residente: ' + meData.resident.name)
    : view === 'agent' && agentData ? ('Agente: ' + agentData.agent.name) : '';
}
function msg(text, ok = false) { const m = $('#authMsg'); m.textContent = text || ''; m.className = 'msg' + (ok ? ' ok' : ''); }

// ------------------------------------------------------------ acceso
$$('.tab').forEach(b => b.addEventListener('click', () => {
  $$('.tab').forEach(x => x.classList.toggle('active', x === b));
  $('#authAdmin').classList.toggle('hidden', b.dataset.authtab !== 'admin');
  $('#authResident').classList.toggle('hidden', b.dataset.authtab !== 'resident');
  $('#authAgent').classList.toggle('hidden', b.dataset.authtab !== 'agent');
  msg('');
}));
async function bootAuth() {
  const st = await api('/api/state');
  $('#adminSetupBox').classList.toggle('hidden', st.hasAdmin);
  $('#adminLoginBox').classList.toggle('hidden', !st.hasAdmin);
}
$('#adminSetupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/admin/setup', { method: 'POST', body: JSON.stringify({ password: $('#setupPassword').value }) });
    setSession(r.token, 'admin'); await enterAdmin();
  } catch (err) { msg(err.message); }
});
$('#adminLoginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: $('#loginPassword').value }) });
    setSession(r.token, 'admin'); await enterAdmin();
  } catch (err) { msg(err.message); }
});
$('#residentLoginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/resident/login', { method: 'POST', body: JSON.stringify({ code: $('#residentCode').value }) });
    setSession(r.token, 'resident'); await enterResident();
  } catch (err) { msg(err.message); }
});
$('#agentLoginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await api('/api/agent/login', { method: 'POST', body: JSON.stringify({ code: $('#agentCode').value }) });
    setSession(r.token, 'agent'); await enterAgent();
  } catch (err) { msg(err.message); }
});
$('#logoutBtn').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* sesión ya inválida */ }
  setSession(null, null); meData = null; agentData = null; show('auth'); bootAuth();
});

// ------------------------------------------------------------ utilidades admin
async function refreshCache() {
  cache.condos = await api('/api/condos');
  cache.units = await api('/api/units');
  cache.residents = await api('/api/residents');
  cache.agents = await api('/api/agents');
}
function agentOptions(sel = '') {
  return cache.agents.map(a => `<option value="${a.id}" ${String(sel) === String(a.id) ? 'selected' : ''}>${esc(a.name)}${a.role ? ' · ' + esc(a.role) : ''}</option>`).join('');
}
function condoOptions(sel = '') {
  return cache.condos.map(c => `<option value="${c.id}" ${String(sel) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
}
function unitOptions(sel = '', condoId = null) {
  return cache.units.filter(u => !condoId || String(u.condo_id) === String(condoId))
    .map(u => `<option value="${u.id}" ${String(sel) === String(u.id) ? 'selected' : ''}>${esc(u.condo_name ? u.condo_name + ' · ' : '')}${esc(u.label)}</option>`).join('');
}
function statusPill(status) {
  const map = { pagado: 'ok', pendiente: 'warn', aprobada: 'ok', rechazada: 'bad', cancelada: 'bad', abierto: 'warn', en_proceso: 'warn', cerrado: 'ok', registrada: 'warn', ingresada: 'ok', activo: 'ok', inactivo: 'bad', sin_asignar: 'warn', asignado: 'ok', ignorado: '' };
  return `<span class="pill ${map[status] || ''}">${esc(String(status || '').replace('_', ' '))}</span>`;
}
async function enterAdmin() {
  show('admin');
  await refreshCache();
  renderAdmin();
}
$('#adminNav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-section]'); if (!b) return;
  adminSection = b.dataset.section;
  $$('#adminNav button').forEach(x => x.classList.toggle('active', x === b));
  renderAdmin();
});
async function renderAdmin() {
  const el = $('#adminContent');
  const fn = { resumen: aResumen, condominios: aCondominios, unidades: aUnidades, residentes: aResidentes, agentes: aAgentes, cargos: aCargos, conciliacion: aConciliacion, lecturas: aLecturas, reservaciones: aReservaciones, anuncios: aAnuncios, visitas: aVisitas, tickets: aTickets, notas: aNotas, reportes: aReportes, respaldo: aRespaldo }[adminSection];
  el.innerHTML = '<div class="panel">Cargando…</div>';
  try { await fn(el); } catch (err) { el.innerHTML = `<div class="panel"><p class="msg">${esc(err.message)}</p></div>`; }
}
function formData(form) {
  const o = {};
  new FormData(form).forEach((v, k) => { o[k] = v; });
  return o;
}

// ------------------------------------------------------------ admin: secciones
async function aResumen(el) {
  const st = await api('/api/state');
  const charges = await api('/api/charges?status=pendiente');
  const deuda = charges.reduce((a, c) => a + Number(c.amount || 0), 0);
  const tickets = await api('/api/tickets');
  el.innerHTML = `<div class="panel"><h2>Resumen</h2>
    <div class="grid">
      <div class="stat"><div class="num">${st.counts.condos}</div><div class="lbl">Condominios</div></div>
      <div class="stat"><div class="num">${st.counts.units}</div><div class="lbl">Unidades</div></div>
      <div class="stat"><div class="num">${st.counts.residents}</div><div class="lbl">Residentes</div></div>
      <div class="stat"><div class="num">${st.counts.agents || 0}</div><div class="lbl">Agentes</div></div>
      <div class="stat"><div class="num">${st.counts.agent_visits || 0}</div><div class="lbl">Visitas de agente a plaza</div></div>
      <div class="stat"><div class="num">${st.counts.charges_pending}</div><div class="lbl">Cargos pendientes</div></div>
      <div class="stat"><div class="num money">${money(deuda)}</div><div class="lbl">Saldo por cobrar</div></div>
      <div class="stat"><div class="num">${tickets.filter(t => t.status !== 'cerrado').length}</div><div class="lbl">Tickets abiertos</div></div>
    </div></div>`;
}

async function aCondominios(el) {
  await refreshCache();
  el.innerHTML = `<div class="panel"><h2>Condominios</h2>
    <form id="condoForm" class="form-grid">
      <label>Nombre *<input name="name" required></label>
      <label>Dirección<input name="address"></label>
      <label>Cuota mensual default<input name="monthly_fee" type="number" step="0.01" min="0"></label>
      <label>Banco<input name="bank_name"></label>
      <label>Beneficiario (asociación)<input name="account_holder"></label>
      <label>CLABE<input name="clabe" maxlength="18"></label>
      <label>Cuenta<input name="bank_account"></label>
      <label>Notas<input name="notes"></label>
      <div><button class="btn btn-primary" type="submit">Agregar condominio</button></div>
    </form>
    <p class="msg" id="condoMsg"></p></div>
    <div class="panel"><h3>Registrados</h3>
    ${cache.condos.length ? `<table><tr><th>Nombre</th><th>Dirección</th><th>Cuota</th><th>Banco / CLABE</th><th></th></tr>
      ${cache.condos.map(c => `<tr><td><strong>${esc(c.name)}</strong></td><td>${esc(c.address)}</td><td class="money">${money(c.monthly_fee)}</td>
      <td>${esc(c.bank_name)}<br><span class="muted">${esc(c.clabe || '')}</span></td>
      <td><button class="btn btn-small btn-danger" data-del-condo="${c.id}">Eliminar</button></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay condominios.</p>'}</div>`;
  $('#condoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/condos', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#condoMsg').textContent = err.message; }
  });
  $$('[data-del-condo]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este condominio con sus unidades, residentes y cargos?')) return;
    await api('/api/condos/' + b.dataset.delCondo, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aUnidades(el) {
  await refreshCache();
  el.innerHTML = `<div class="panel"><h2>Unidades</h2>
    <form id="unitForm" class="form-grid">
      <label>Condominio *<select name="condo_id" required>${condoOptions()}</select></label>
      <label>Número / casa *<input name="label" required placeholder="Ej. Casa 12, Depto 301"></label>
      <label>Tipo<select name="type"><option value="casa">Casa</option><option value="departamento">Departamento</option></select></label>
      <label>Cuota mensual (vacío = la del condominio)<input name="monthly_fee" type="number" step="0.01" min="0"></label>
      <label>Núm. de medidor<input name="meter_number"></label>
      <label>Referencia de pago (vacío = automática)<input name="pay_ref" inputmode="numeric" maxlength="7" placeholder="6-7 dígitos"></label>
      <label>Notas<input name="notes"></label>
      <div><button class="btn btn-primary" type="submit">Agregar unidad</button></div>
    </form><p class="msg" id="unitMsg"></p>
    <p class="muted">La referencia de pago es única por unidad: el residente la pone al transferir y con ella la conciliación bancaria identifica su depósito automáticamente. Para cambiarla, escribe la nueva aquí junto con el resto de los datos de la unidad y usa «Guardar referencia» en la tabla.</p></div>
    <div class="panel"><h3>Registradas</h3>
    ${cache.units.length ? `<table><tr><th>Condominio</th><th>Unidad</th><th>Tipo</th><th>Cuota</th><th>Medidor</th><th>Referencia de pago</th><th></th></tr>
      ${cache.units.map(u => `<tr><td>${esc(u.condo_name)}</td><td><strong>${esc(u.label)}</strong></td><td>${esc(u.type)}</td>
      <td class="money">${u.monthly_fee == null ? '<span class="muted">del condominio</span>' : money(u.monthly_fee)}</td><td>${esc(u.meter_number)}</td>
      <td><input class="ref-edit" data-ref-unit="${u.id}" value="${esc(u.pay_ref || '')}" size="8" maxlength="7" inputmode="numeric">
      <button class="btn btn-small" data-save-ref="${u.id}">Guardar referencia</button></td>
      <td><button class="btn btn-small btn-danger" data-del-unit="${u.id}">Eliminar</button></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay unidades.</p>'}</div>`;
  $('#unitForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/units', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#unitMsg').textContent = err.message; }
  });
  $$('[data-del-unit]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar esta unidad con sus residentes, cargos y lecturas?')) return;
    await api('/api/units/' + b.dataset.delUnit, { method: 'DELETE' }); renderAdmin();
  }));
  $$('[data-save-ref]').forEach(b => b.addEventListener('click', async () => {
    const u = cache.units.find(x => String(x.id) === String(b.dataset.saveRef));
    const input = $(`input[data-ref-unit="${b.dataset.saveRef}"]`);
    if (!u || !input) return;
    try {
      await api('/api/units/' + u.id, { method: 'PUT', body: JSON.stringify({ label: u.label, type: u.type, monthly_fee: u.monthly_fee, meter_number: u.meter_number, notes: u.notes, pay_ref: input.value.trim() }) });
      renderAdmin();
    } catch (err) { $('#unitMsg').textContent = err.message; }
  }));
}

async function aResidentes(el) {
  await refreshCache();
  el.innerHTML = `<div class="panel"><h2>Residentes</h2>
    <form id="resForm" class="form-grid">
      <label>Unidad *<select name="unit_id" required>${unitOptions()}</select></label>
      <label>Nombre *<input name="name" required></label>
      <label>Tipo<select name="type"><option value="propietario">Propietario</option><option value="inquilino">Inquilino</option></select></label>
      <label>Teléfono<input name="phone"></label>
      <label>Correo<input name="email" type="email"></label>
      <label>Código (vacío = automático)<input name="code" maxlength="8" style="text-transform:uppercase"></label>
      <div><button class="btn btn-primary" type="submit">Agregar residente</button></div>
    </form><p class="msg" id="resMsg"></p></div>
    <div class="panel"><h3>Registrados</h3>
    ${cache.residents.length ? `<table><tr><th>Nombre</th><th>Unidad</th><th>Tipo</th><th>Contacto</th><th>Código</th><th>Estado</th><th></th></tr>
      ${cache.residents.map(r => `<tr><td><strong>${esc(r.name)}</strong></td><td>${esc(r.unit_label)}</td><td>${esc(r.type)}</td>
      <td>${esc(r.phone)}<br><span class="muted">${esc(r.email)}</span></td><td><code>${esc(r.code)}</code></td><td>${statusPill(r.status)}</td>
      <td><div class="row-actions"><button class="btn btn-small" data-newcode="${r.id}">Nuevo código</button>
      <button class="btn btn-small btn-danger" data-del-res="${r.id}">Eliminar</button></div></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay residentes.</p>'}</div>`;
  $('#resForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/residents', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#resMsg').textContent = err.message; }
  });
  $$('[data-newcode]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Generar un código nuevo? El anterior dejará de funcionar.')) return;
    await api('/api/residents/' + b.dataset.newcode + '/new-code', { method: 'POST' }); renderAdmin();
  }));
  $$('[data-del-res]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este residente?')) return;
    await api('/api/residents/' + b.dataset.delRes, { method: 'DELETE' }); renderAdmin();
  }));
}

// Lee varias fotos de un input file y las reduce a un tamaño razonable
// (máx. 1400 px, JPEG) para guardarlas como evidencia sin saturar la base.
function readOneImageDownscaled(file) {
  return new Promise((resolve) => {
    const rd = new FileReader();
    rd.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 1400;
        let w = img.width, h = img.height;
        if (w > max || h > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        cv.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => resolve(rd.result);
      img.src = rd.result;
    };
    rd.onerror = () => resolve(null);
    rd.readAsDataURL(file);
  });
}
async function readVisitPhotos(input) {
  const files = [...((input && input.files) || [])].slice(0, 12);
  const out = [];
  for (const f of files) { const d = await readOneImageDownscaled(f); if (d) out.push(d); }
  return out;
}
function visitPhotosHtml(v) {
  if (!v.photo_keys || !v.photo_keys.length) return '';
  return `<div class="photo-strip">${v.photo_keys.map(k => `<a href="/api/photos/${esc(k)}?token=${encodeURIComponent(token)}" target="_blank" rel="noopener"><img class="thumb" src="/api/photos/${esc(k)}?token=${encodeURIComponent(token)}" alt="Evidencia de la visita"></a>`).join('')}</div>`;
}
function visitTypeOptions(sel = '') {
  return AGENT_VISIT_TYPES.map(t => `<option value="${esc(t)}" ${sel === t ? 'selected' : ''}>${esc(t)}</option>`).join('');
}
function nowLocalInput() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

let assignAgentId = null;
let bitacoraFilter = { condo_id: '', agent_id: '' };
async function aAgentes(el) {
  await refreshCache();
  const q = new URLSearchParams();
  if (bitacoraFilter.condo_id) q.set('condo_id', bitacoraFilter.condo_id);
  if (bitacoraFilter.agent_id) q.set('agent_id', bitacoraFilter.agent_id);
  const visits = await api('/api/agent-visits' + (q.toString() ? '?' + q.toString() : ''));
  const assignAgent = assignAgentId ? cache.agents.find(a => String(a.id) === String(assignAgentId)) : null;
  el.innerHTML = `<div class="panel"><h2>Agentes</h2>
    <p class="muted">Personal de la administradora. Cada agente entra a su portal con su código personal y solo ve las cuentas (condominios) que le asignes.</p>
    <form id="agentForm" class="form-grid">
      <label>Nombre *<input name="name" required></label>
      <label>Puesto / rol<input name="role" placeholder="Ej. Supervisor, Cobranza"></label>
      <label>Teléfono<input name="phone"></label>
      <label>Correo<input name="email" type="email"></label>
      <label>Código (vacío = automático)<input name="code" maxlength="8" style="text-transform:uppercase"></label>
      <div><button class="btn btn-primary" type="submit">Agregar agente</button></div>
    </form><p class="msg" id="agentMsg"></p></div>
    <div class="panel"><h3>Registrados</h3>
    ${cache.agents.length ? `<table><tr><th>Nombre</th><th>Puesto</th><th>Contacto</th><th>Código</th><th>Estado</th><th>Cuentas asignadas</th><th></th></tr>
      ${cache.agents.map(a => `<tr><td><strong>${esc(a.name)}</strong></td><td>${esc(a.role)}</td>
      <td>${esc(a.phone)}<br><span class="muted">${esc(a.email)}</span></td><td><code>${esc(a.code)}</code></td><td>${statusPill(a.status)}</td>
      <td>${a.condo_names.length ? a.condo_names.map(esc).join('<br>') : '<span class="muted">Ninguna</span>'}</td>
      <td><div class="row-actions"><button class="btn btn-small" data-assign="${a.id}">Asignar cuentas</button>
      <button class="btn btn-small" data-newcode-agent="${a.id}">Nuevo código</button>
      <button class="btn btn-small btn-danger" data-del-agent="${a.id}">Eliminar</button></div></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay agentes.</p>'}
    ${assignAgent ? `<div class="assign-box"><h3>Asignar cuentas a ${esc(assignAgent.name)}</h3>
      <form id="assignForm">
        <div class="check-grid">
          ${cache.condos.map(c => `<label class="check-item"><input type="checkbox" name="condo_id" value="${c.id}" ${assignAgent.condo_ids.includes(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('') || '<p class="muted">Primero registra un condominio.</p>'}
        </div>
        <div class="row-actions"><button class="btn btn-primary" type="submit" style="width:auto">Guardar asignación</button>
        <button class="btn" type="button" id="assignCancel">Cerrar</button></div>
      </form><p class="msg" id="assignMsg"></p></div>` : ''}
    </div>
    <div class="panel"><h3>Bitácora de visitas a plaza</h3>
    <p class="muted">Registro de las visitas del agente a cada cuenta: quién fue, cuándo, qué hizo y sus fotos de evidencia. (Estas son las visitas del personal; las «Visitas» de invitados a las unidades están en su propia pestaña.)</p>
    <form id="bitacoraForm" class="form-grid">
      <label>Agente *<select name="agent_id" required>${agentOptions()}</select></label>
      <label>Condominio / cuenta *<select name="condo_id" required>${condoOptions()}</select></label>
      <label>Fecha y hora *<input name="visited_at" type="datetime-local" required value="${nowLocalInput()}"></label>
      <label>Motivo / actividad<select name="activity_type">${visitTypeOptions()}</select></label>
      <label>Fotos de evidencia<input name="photos" type="file" accept="image/*" multiple></label>
      <label style="grid-column:1/-1">Descripción de lo realizado<textarea name="description" placeholder="Qué se hizo en la visita"></textarea></label>
      <div><button class="btn btn-primary" type="submit">Registrar visita</button></div>
    </form><p class="msg" id="bitacoraMsg"></p>
    <div class="toolbar">
      <label>Condominio <select id="bitCondoFilter"><option value="">Todos</option>${condoOptions(bitacoraFilter.condo_id)}</select></label>
      <label>Agente <select id="bitAgentFilter"><option value="">Todos</option>${agentOptions(bitacoraFilter.agent_id)}</select></label>
    </div>
    ${visits.length ? `<table><tr><th>Fecha y hora</th><th>Agente</th><th>Cuenta</th><th>Actividad</th><th>Lo realizado</th><th>Fotos</th><th></th></tr>
      ${visits.map(v => `<tr><td style="white-space:nowrap">${fmtDateTime(v.visited_at)}</td><td><strong>${esc(v.agent_name)}</strong></td><td>${esc(v.condo_name)}</td>
      <td>${esc(v.activity_type)}</td><td>${esc(v.description)}</td><td>${visitPhotosHtml(v) || '<span class="muted">—</span>'}</td>
      <td><button class="btn btn-small btn-danger" data-del-visit-log="${v.id}">Eliminar</button></td></tr>`).join('')}</table>`
      : '<p class="muted">No hay visitas registradas con este filtro.</p>'}</div>`;
  $('#agentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/agents', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#agentMsg').textContent = err.message; }
  });
  $$('[data-newcode-agent]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Generar un código nuevo? El anterior dejará de funcionar.')) return;
    await api('/api/agents/' + b.dataset.newcodeAgent + '/new-code', { method: 'POST' }); renderAdmin();
  }));
  $$('[data-del-agent]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este agente con su bitácora de visitas?')) return;
    await api('/api/agents/' + b.dataset.delAgent, { method: 'DELETE' });
    if (String(assignAgentId) === String(b.dataset.delAgent)) assignAgentId = null;
    renderAdmin();
  }));
  $$('[data-assign]').forEach(b => b.addEventListener('click', () => {
    assignAgentId = String(assignAgentId) === String(b.dataset.assign) ? null : b.dataset.assign;
    renderAdmin();
  }));
  if (assignAgent) {
    $('#assignCancel').addEventListener('click', () => { assignAgentId = null; renderAdmin(); });
    $('#assignForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const ids = $$('input[name=condo_id]:checked', e.target).map(i => Number(i.value));
      try {
        await api('/api/agents/' + assignAgent.id + '/condos', { method: 'POST', body: JSON.stringify({ condo_ids: ids }) });
        renderAdmin();
      } catch (err) { $('#assignMsg').textContent = err.message; }
    });
  }
  $('#bitacoraForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const d = formData(e.target);
      const photos = await readVisitPhotos($('input[name=photos]', e.target));
      await api('/api/agent-visits', { method: 'POST', body: JSON.stringify({ agent_id: d.agent_id, condo_id: d.condo_id, visited_at: d.visited_at, activity_type: d.activity_type, description: d.description, photos }) });
      renderAdmin();
    } catch (err) { $('#bitacoraMsg').textContent = err.message; }
  });
  $('#bitCondoFilter').addEventListener('change', (e) => { bitacoraFilter.condo_id = e.target.value; renderAdmin(); });
  $('#bitAgentFilter').addEventListener('change', (e) => { bitacoraFilter.agent_id = e.target.value; renderAdmin(); });
  $$('[data-del-visit-log]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar esta visita de la bitácora con sus fotos?')) return;
    await api('/api/agent-visits/' + b.dataset.delVisitLog, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aReportes(el) {
  await refreshCache();
  const period = new Date().toISOString().slice(0, 7);
  el.innerHTML = `<div class="panel"><h2>Reportes mensuales</h2>
    <p class="muted">Elige la cuenta y el mes. Cada reporte se abre en una pestaña nueva, listo para imprimir o guardar como PDF.</p>
    <form id="reportForm" class="form-grid">
      <label>Condominio / cuenta *<select id="repCondo">${condoOptions()}</select></label>
      <label>Mes *<input id="repPeriod" type="month" value="${period}"></label>
    </form>
    <div class="row-actions" style="margin-top:10px">
      <button class="btn btn-primary" style="width:auto" id="repActivity">Reporte de actividades</button>
      <button class="btn" id="repFinancial">Reporte financiero</button>
    </div>
    <p class="muted" style="margin-top:12px"><strong>Actividades:</strong> visitas del agente a la plaza en el mes (con fotos), tickets, anuncios y reservaciones.<br>
    <strong>Financiero:</strong> cargos generados por tipo, cobranza del mes, depósitos conciliados y pendientes al cierre, con totales.</p>
    <p class="msg" id="repMsg"></p></div>`;
  const open = (kind) => {
    const cid = $('#repCondo').value;
    const per = $('#repPeriod').value;
    if (!cid) { $('#repMsg').textContent = 'Primero registra un condominio'; return; }
    if (!per) { $('#repMsg').textContent = 'Elige el mes'; return; }
    window.open(`/api/reports/${kind}?condo_id=${cid}&period=${per}&token=${encodeURIComponent(token)}`, '_blank');
  };
  $('#repActivity').addEventListener('click', () => open('activity'));
  $('#repFinancial').addEventListener('click', () => open('financial'));
}

async function aCargos(el) {
  await refreshCache();
  const charges = await api('/api/charges');
  const period = new Date().toISOString().slice(0, 7);
  el.innerHTML = `<div class="panel"><h2>Cargos y cuotas</h2>
    <h3>Generar cargos del mes (todas las unidades de un condominio)</h3>
    <form id="genForm" class="form-grid">
      <label>Condominio *<select name="condo_id" required>${condoOptions()}</select></label>
      <label>Periodo *<input name="period" type="month" value="${period}" required></label>
      <label>Tipo<select name="type"><option value="cuota">Cuota</option><option value="agua">Agua</option><option value="extraordinario">Extraordinario</option></select></label>
      <label>Concepto<input name="concept" placeholder="Automático según el tipo"></label>
      <label>Monto (vacío = cuota de cada unidad)<input name="amount" type="number" step="0.01" min="0"></label>
      <label>Vence<input name="due_date" type="date"></label>
      <div><button class="btn btn-primary" type="submit">Generar cargos</button></div>
    </form>
    <h3>Cargo individual</h3>
    <form id="chargeForm" class="form-grid">
      <label>Unidad *<select name="unit_id" required>${unitOptions()}</select></label>
      <label>Tipo<select name="type"><option value="cuota">Cuota</option><option value="agua">Agua</option><option value="extraordinario">Extraordinario</option></select></label>
      <label>Concepto<input name="concept"></label>
      <label>Monto *<input name="amount" type="number" step="0.01" min="0" required></label>
      <label>Periodo<input name="period" type="month" value="${period}"></label>
      <label>Vence<input name="due_date" type="date"></label>
      <div><button class="btn" type="submit">Agregar cargo</button></div>
    </form><p class="msg" id="chargeMsg"></p></div>
    <div class="panel"><h3>Cargos recientes</h3>
    ${charges.length ? `<table><tr><th>Periodo</th><th>Unidad</th><th>Tipo</th><th>Concepto</th><th>Monto</th><th>Estado</th><th></th></tr>
      ${charges.map(c => `<tr><td>${esc(c.period)}</td><td>${esc(c.unit_label)}</td><td>${esc(c.type)}</td><td>${esc(c.concept)}</td>
      <td class="money">${money(c.amount)}</td><td>${statusPill(c.status)}${c.status === 'pagado' ? `<br><span class="muted">${fmtDate(c.paid_at)} · ${esc(c.paid_method)}</span>` : ''}</td>
      <td><div class="row-actions">
        ${c.status === 'pendiente' ? `<button class="btn btn-small" data-pay="${c.id}">Marcar pagado</button>` : `<button class="btn btn-small" data-unpay="${c.id}">Desmarcar</button>`}
        <button class="btn btn-small btn-danger" data-del-charge="${c.id}">Eliminar</button></div></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay cargos.</p>'}</div>`;
  $('#genForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api('/api/charges/generate', { method: 'POST', body: JSON.stringify(formData(e.target)) });
      $('#chargeMsg').textContent = `Generados: ${r.created} · ya existían: ${r.skipped} · unidades: ${r.total_units}`;
      $('#chargeMsg').className = 'msg ok'; setTimeout(renderAdmin, 900);
    } catch (err) { $('#chargeMsg').textContent = err.message; }
  });
  $('#chargeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/charges', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#chargeMsg').textContent = err.message; }
  });
  $$('[data-pay]').forEach(b => b.addEventListener('click', async () => {
    const method = prompt('Método de pago (transferencia, efectivo, CoDi…)', 'transferencia');
    if (method === null) return;
    await api('/api/charges/' + b.dataset.pay + '/pay', { method: 'POST', body: JSON.stringify({ paid_method: method }) });
    renderAdmin();
  }));
  $$('[data-unpay]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/charges/' + b.dataset.unpay + '/unpay', { method: 'POST', body: '{}' }); renderAdmin();
  }));
  $$('[data-del-charge]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este cargo?')) return;
    await api('/api/charges/' + b.dataset.delCharge, { method: 'DELETE' }); renderAdmin();
  }));
}

function readFileAsBase64(input) {
  return new Promise((resolve) => {
    const f = input.files && input.files[0];
    if (!f) return resolve(null);
    const rd = new FileReader();
    rd.onload = () => resolve({ name: f.name, b64: String(rd.result || '').split(',')[1] || '' });
    rd.onerror = () => resolve(null);
    rd.readAsDataURL(f);
  });
}

let reconFilter = 'sin_asignar';
async function aConciliacion(el) {
  await refreshCache();
  const movements = await api('/api/reconciliation');
  const counts = { sin_asignar: 0, asignado: 0, ignorado: 0 };
  movements.forEach(m => { counts[m.status] = (counts[m.status] || 0) + 1; });
  const shown = movements.filter(m => reconFilter === 'todos' || m.status === reconFilter);
  const unitsOf = (m) => cache.units.filter(u => !m.condo_id || String(u.condo_id) === String(m.condo_id));
  const proposalHtml = (m) => {
    if (m.status === 'asignado') {
      let n = 0;
      try { n = JSON.parse(m.assigned_charges || '[]').length; } catch (e) { n = 0; }
      return `<span class="pill ok">Asignado</span> ${esc(m.assigned_unit_label || '')}${m.condo_name ? ` <span class="muted">(${esc(m.condo_name)})</span>` : ''}<br><span class="muted">${n} cargo(s) marcados pagados</span>`;
    }
    if (m.status === 'ignorado') return '<span class="muted">Ignorado por el administrador</span>';
    if (!(m.deposit > 0)) return '<span class="muted">Es un retiro/cargo, no un pago de residente</span>';
    const p = m.proposal;
    if (!p) return '<span class="muted">Sin propuesta</span>';
    if (p.type === 'referencia') return `<span class="pill ok">Por referencia</span> La referencia <code>${esc(p.pay_ref)}</code> es de <strong>${esc(p.unit_label)}</strong> <span class="muted">(${esc(p.condo_name)})</span>`;
    if (p.type === 'monto') return `<span class="pill warn">Por monto</span> Hay cargo(s) pendiente(s) de este monto en: ${p.candidates.map(c => `<strong>${esc(c.unit_label)}</strong> <span class="muted">(${esc(c.condo_name)} · ${c.charges.map(ch => esc(ch.period)).join(', ')})</span>`).join(' · ')}`;
    return '<span class="muted">Sin coincidencia automática; asigna la unidad manualmente</span>';
  };
  const defaultUnit = (m) => {
    if (m.proposal && m.proposal.type === 'referencia') return m.proposal.unit_id;
    if (m.proposal && m.proposal.type === 'monto' && m.proposal.candidates.length === 1) return m.proposal.candidates[0].unit_id;
    return '';
  };
  el.innerHTML = `<div class="panel"><h2>Conciliación bancaria</h2>
    <p class="muted">Sube el estado de cuenta del banco (CSV o Excel) y la app identifica quién pagó cada depósito: primero busca la <strong>referencia de pago</strong> de la unidad en el concepto, y si no viene, propone las unidades con cargos pendientes de ese mismo monto. Tú confirmas cada asignación.</p>
    <form id="importForm" class="form-grid">
      <label>Condominio (cuenta del estado)<select name="condo_id">${condoOptions()}</select></label>
      <label>Archivo del estado de cuenta (CSV o .xlsx)<input type="file" id="stmtFile" accept=".csv,.xlsx,.txt"></label>
      <label style="grid-column:1/-1">…o pega aquí el texto del estado de cuenta<textarea name="text" placeholder="Fecha, Concepto, Depósito, Saldo&#10;05/01/2026, SPEI Casa 12 ref 4839201, 1500.00, 20150.00"></textarea></label>
      <div><button class="btn btn-primary" type="submit">Importar movimientos</button></div>
    </form><p class="msg" id="reconMsg"></p></div>
    <div class="panel"><h3>Movimientos importados</h3>
    <div class="toolbar">
      <label>Ver <select id="reconFilterSel">
        <option value="sin_asignar" ${reconFilter === 'sin_asignar' ? 'selected' : ''}>Sin asignar (${counts.sin_asignar})</option>
        <option value="asignado" ${reconFilter === 'asignado' ? 'selected' : ''}>Asignados (${counts.asignado})</option>
        <option value="ignorado" ${reconFilter === 'ignorado' ? 'selected' : ''}>Ignorados (${counts.ignorado})</option>
        <option value="todos" ${reconFilter === 'todos' ? 'selected' : ''}>Todos (${movements.length})</option>
      </select></label>
    </div>
    ${shown.length ? `<table><tr><th>Fecha</th><th>Concepto</th><th>Depósito</th><th>Retiro</th><th>Estado</th><th>Propuesta / asignación</th><th>Acción</th></tr>
      ${shown.map(m => `<tr>
        <td>${fmtDate(m.date)}</td>
        <td>${esc(m.concept)}${m.condo_name ? `<br><span class="muted">${esc(m.condo_name)}</span>` : ''}</td>
        <td class="money">${m.deposit > 0 ? money(m.deposit) : '—'}</td>
        <td class="money">${m.withdrawal > 0 ? money(m.withdrawal) : '—'}</td>
        <td>${statusPill(m.status)}</td>
        <td>${proposalHtml(m)}</td>
        <td>${m.status === 'sin_asignar' && m.deposit > 0 ? `<div class="row-actions">
            <select data-assign-unit="${m.id}">${unitsOf(m).map(u => `<option value="${u.id}" ${String(defaultUnit(m)) === String(u.id) ? 'selected' : ''}>${esc(u.condo_name ? u.condo_name + ' · ' : '')}${esc(u.label)}</option>`).join('')}</select>
            <button class="btn btn-small" data-assign="${m.id}">Confirmar</button>
            <button class="btn btn-small" data-ignore="${m.id}">Ignorar</button>
            <button class="btn btn-small btn-danger" data-del-mov="${m.id}">Eliminar</button></div>`
          : m.status === 'asignado' ? `<div class="row-actions"><button class="btn btn-small" data-unassign="${m.id}">Deshacer asignación</button></div>`
          : m.status === 'ignorado' ? `<div class="row-actions"><button class="btn btn-small" data-unignore="${m.id}">Reactivar</button>
            <button class="btn btn-small btn-danger" data-del-mov="${m.id}">Eliminar</button></div>`
          : `<div class="row-actions"><button class="btn btn-small" data-ignore="${m.id}">Ignorar</button>
            <button class="btn btn-small btn-danger" data-del-mov="${m.id}">Eliminar</button></div>`}</td>
      </tr>`).join('')}</table>`
      : '<p class="muted">No hay movimientos en esta vista. Importa un estado de cuenta arriba.</p>'}</div>`;
  $('#importForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    const body = { condo_id: d.condo_id || null };
    const file = await readFileAsBase64($('#stmtFile'));
    if (file) { body.filename = file.name; body.data_base64 = file.b64; }
    else if (d.text && d.text.trim()) { body.text = d.text; }
    else { $('#reconMsg').textContent = 'Elige un archivo o pega el texto del estado de cuenta'; return; }
    try {
      const r = await api('/api/reconciliation/import', { method: 'POST', body: JSON.stringify(body) });
      reconFilter = 'sin_asignar';
      $('#reconMsg').textContent = `Importados nuevos: ${r.inserted} · duplicados omitidos: ${r.duplicates} · movimientos leídos: ${r.total}`;
      $('#reconMsg').className = 'msg ok';
      setTimeout(renderAdmin, 1000);
    } catch (err) { $('#reconMsg').textContent = err.message; }
  });
  $('#reconFilterSel').addEventListener('change', (e) => { reconFilter = e.target.value; renderAdmin(); });
  $$('[data-assign]').forEach(b => b.addEventListener('click', async () => {
    const sel = $(`select[data-assign-unit="${b.dataset.assign}"]`);
    if (!sel || !sel.value) return;
    try {
      const r = await api('/api/reconciliation/' + b.dataset.assign + '/assign', { method: 'POST', body: JSON.stringify({ unit_id: sel.value }) });
      alert(`Asignado. Se marcaron pagados ${r.paid_charges.length} cargo(s) por ${money(r.applied)}.${r.leftover > 0 ? ' Sobraron ' + money(r.leftover) + ' sin aplicar (la unidad no tenía más cargos que lo cubrieran).' : ''}`);
      renderAdmin();
    } catch (err) { alert(err.message); }
  }));
  $$('[data-unassign]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Deshacer la asignación? Los cargos pagados con este depósito regresan a pendientes.')) return;
    try { await api('/api/reconciliation/' + b.dataset.unassign + '/unassign', { method: 'POST', body: '{}' }); renderAdmin(); }
    catch (err) { alert(err.message); }
  }));
  $$('[data-ignore]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/reconciliation/' + b.dataset.ignore + '/ignore', { method: 'POST', body: '{}' }); renderAdmin();
  }));
  $$('[data-unignore]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/reconciliation/' + b.dataset.unignore + '/unignore', { method: 'POST', body: '{}' }); renderAdmin();
  }));
  $$('[data-del-mov]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar este movimiento importado?')) return;
    await api('/api/reconciliation/' + b.dataset.delMov, { method: 'DELETE' }); renderAdmin();
  }));
}

function readFileAsDataURL(input) {
  return new Promise((resolve) => {
    const f = input.files && input.files[0];
    if (!f) return resolve(null);
    const rd = new FileReader();
    rd.onload = () => resolve(rd.result);
    rd.onerror = () => resolve(null);
    rd.readAsDataURL(f);
  });
}

async function aLecturas(el) {
  await refreshCache();
  const readings = await api('/api/readings');
  el.innerHTML = `<div class="panel"><h2>Lecturas de medidor de agua</h2>
    <form id="readingForm" class="form-grid">
      <label>Unidad *<select name="unit_id" required>${unitOptions()}</select></label>
      <label>Lectura (m³) *<input name="value" type="number" step="0.001" min="0" required></label>
      <label>Fecha<input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>
      <label>Foto del medidor<input name="photo" type="file" accept="image/*"></label>
      <label>Nota<input name="note"></label>
      <div><button class="btn btn-primary" type="submit">Registrar lectura</button></div>
    </form><p class="msg" id="readingMsg"></p></div>
    <div class="panel"><h3>Historial</h3>
    ${readings.length ? `<table><tr><th>Fecha</th><th>Unidad</th><th>Lectura</th><th>Consumo</th><th>Foto</th><th>Origen</th><th></th></tr>
      ${readings.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.unit_label)}</td><td>${r.value} m³</td>
      <td>${r.consumption == null ? '<span class="muted">primera</span>' : r.consumption + ' m³'}</td>
      <td>${r.has_photo ? `<img class="thumb" src="/api/photos/${esc(r.photo_key)}?token=${encodeURIComponent(token)}" alt="Foto de medidor">` : ''}</td>
      <td>${esc(r.source)}</td>
      <td><button class="btn btn-small btn-danger" data-del-reading="${r.id}">Eliminar</button></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay lecturas.</p>'}</div>`;
  $('#readingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const d = formData(e.target);
      d.photo = await readFileAsDataURL($('input[name=photo]', e.target));
      await api('/api/readings', { method: 'POST', body: JSON.stringify(d) });
      renderAdmin();
    } catch (err) { $('#readingMsg').textContent = err.message; }
  });
  $$('[data-del-reading]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('¿Eliminar esta lectura?')) return;
    await api('/api/readings/' + b.dataset.delReading, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aReservaciones(el) {
  await refreshCache();
  const items = await api('/api/reservations');
  el.innerHTML = `<div class="panel"><h2>Reservaciones de áreas comunes</h2>
    <form id="resvForm" class="form-grid">
      <label>Unidad *<select name="unit_id" required>${unitOptions()}</select></label>
      <label>Área *<input name="area" required placeholder="Ej. Alberca, Salón de eventos"></label>
      <label>Fecha *<input name="date" type="date" required></label>
      <label>De<input name="start_time" type="time"></label>
      <label>A<input name="end_time" type="time"></label>
      <label>Notas<input name="notes"></label>
      <div><button class="btn btn-primary" type="submit">Registrar (aprobada)</button></div>
    </form><p class="msg" id="resvMsg"></p></div>
    <div class="panel"><h3>Reservaciones</h3>
    ${items.length ? `<table><tr><th>Fecha</th><th>Área</th><th>Unidad</th><th>Horario</th><th>Estado</th><th></th></tr>
      ${items.map(r => `<tr><td>${fmtDate(r.date)}</td><td><strong>${esc(r.area)}</strong></td><td>${esc(r.unit_label || '')}</td>
      <td>${esc(r.start_time)} – ${esc(r.end_time)}</td><td>${statusPill(r.status)}</td>
      <td><div class="row-actions">
        <button class="btn btn-small" data-resv-status="${r.id}:aprobada">Aprobar</button>
        <button class="btn btn-small" data-resv-status="${r.id}:rechazada">Rechazar</button>
        <button class="btn btn-small btn-danger" data-del-resv="${r.id}">Eliminar</button></div></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay reservaciones.</p>'}</div>`;
  $('#resvForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/reservations', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#resvMsg').textContent = err.message; }
  });
  $$('[data-resv-status]').forEach(b => b.addEventListener('click', async () => {
    const [id, status] = b.dataset.resvStatus.split(':');
    await api('/api/reservations/' + id + '/status', { method: 'POST', body: JSON.stringify({ status }) }); renderAdmin();
  }));
  $$('[data-del-resv]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/reservations/' + b.dataset.delResv, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aAnuncios(el) {
  await refreshCache();
  const items = await api('/api/announcements');
  el.innerHTML = `<div class="panel"><h2>Anuncios</h2>
    <form id="annForm" class="form-grid">
      <label>Condominio<select name="condo_id"><option value="">Todos</option>${condoOptions()}</select></label>
      <label>Título *<input name="title" required></label>
      <label style="grid-column:1/-1">Texto<textarea name="body"></textarea></label>
      <div><button class="btn btn-primary" type="submit">Publicar anuncio</button></div>
    </form><p class="msg" id="annMsg"></p></div>
    <div class="panel"><h3>Publicados</h3>
    ${items.length ? items.map(a => `<p><strong>${esc(a.title)}</strong> <span class="muted">${fmtDate(a.created_at)}</span><br>${esc(a.body)}
      <br><button class="btn btn-small btn-danger" data-del-ann="${a.id}">Eliminar</button></p><hr style="border:none;border-top:1px solid var(--line)">`).join('')
      : '<p class="muted">Todavía no hay anuncios.</p>'}</div>`;
  $('#annForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (!d.condo_id) d.condo_id = null;
    try { await api('/api/announcements', { method: 'POST', body: JSON.stringify(d) }); renderAdmin(); }
    catch (err) { $('#annMsg').textContent = err.message; }
  });
  $$('[data-del-ann]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/announcements/' + b.dataset.delAnn, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aVisitas(el) {
  await refreshCache();
  const items = await api('/api/visits');
  el.innerHTML = `<div class="panel"><h2>Visitas</h2>
    <form id="visitForm" class="form-grid">
      <label>Unidad *<select name="unit_id" required>${unitOptions()}</select></label>
      <label>Visitante *<input name="visitor_name" required></label>
      <label>Fecha *<input name="date" type="date" required value="${new Date().toISOString().slice(0, 10)}"></label>
      <label>Notas<input name="notes"></label>
      <div><button class="btn btn-primary" type="submit">Registrar visita</button></div>
    </form><p class="msg" id="visitMsg"></p></div>
    <div class="panel"><h3>Registradas</h3>
    ${items.length ? `<table><tr><th>Fecha</th><th>Visitante</th><th>Unidad</th><th>Código de acceso</th><th>Estado</th><th></th></tr>
      ${items.map(v => `<tr><td>${fmtDate(v.date)}</td><td><strong>${esc(v.visitor_name)}</strong></td><td>${esc(v.unit_label)}</td>
      <td><code>${esc(v.access_code)}</code></td><td>${statusPill(v.status)}</td>
      <td><div class="row-actions">
        ${v.status === 'registrada' ? `<button class="btn btn-small" data-visit-in="${v.id}">Marcar ingreso</button>` : ''}
        <button class="btn btn-small btn-danger" data-del-visit="${v.id}">Eliminar</button></div></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay visitas.</p>'}</div>`;
  $('#visitForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/visits', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin(); }
    catch (err) { $('#visitMsg').textContent = err.message; }
  });
  $$('[data-visit-in]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/visits/' + b.dataset.visitIn + '/status', { method: 'POST', body: JSON.stringify({ status: 'ingresada' }) }); renderAdmin();
  }));
  $$('[data-del-visit]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/visits/' + b.dataset.delVisit, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aTickets(el) {
  const items = await api('/api/tickets');
  el.innerHTML = `<div class="panel"><h2>Tickets / reportes</h2>
    ${items.length ? `<table><tr><th>Fecha</th><th>Título</th><th>Unidad</th><th>Descripción</th><th>Estado</th><th></th></tr>
      ${items.map(t => `<tr><td>${fmtDate(t.created_at)}</td><td><strong>${esc(t.title)}</strong></td><td>${esc(t.unit_label || '')}</td>
      <td>${esc(t.description)}</td><td>${statusPill(t.status)}</td>
      <td><div class="row-actions">
        <button class="btn btn-small" data-ticket-status="${t.id}:en_proceso">En proceso</button>
        <button class="btn btn-small" data-ticket-status="${t.id}:cerrado">Cerrar</button>
        <button class="btn btn-small" data-ticket-status="${t.id}:abierto">Reabrir</button></div></td></tr>`).join('')}</table>`
      : '<p class="muted">Todavía no hay tickets.</p>'}</div>`;
  $$('[data-ticket-status]').forEach(b => b.addEventListener('click', async () => {
    const [id, status] = b.dataset.ticketStatus.split(':');
    await api('/api/tickets/' + id + '/status', { method: 'POST', body: JSON.stringify({ status }) }); renderAdmin();
  }));
}

async function aNotas(el) {
  const items = await api('/api/feedback');
  el.innerHTML = `<div class="panel"><h2>Notas de prueba (feedback)</h2>
    <form id="fbForm" class="form-grid">
      <label>Autor<input name="author"></label>
      <label style="grid-column:1/-1">Nota *<textarea name="text" required></textarea></label>
      <div><button class="btn btn-primary" type="submit">Guardar nota</button></div>
    </form></div>
    <div class="panel"><h3>Notas</h3>
    ${items.length ? items.map(f => `<p><strong>${esc(f.author || 'Anónimo')}</strong> <span class="muted">${fmtDate(f.created_at)}</span><br>${esc(f.text)}
      <br><button class="btn btn-small btn-danger" data-del-fb="${f.id}">Eliminar</button></p><hr style="border:none;border-top:1px solid var(--line)">`).join('')
      : '<p class="muted">Todavía no hay notas.</p>'}</div>`;
  $('#fbForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/feedback', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderAdmin();
  });
  $$('[data-del-fb]').forEach(b => b.addEventListener('click', async () => {
    await api('/api/feedback/' + b.dataset.delFb, { method: 'DELETE' }); renderAdmin();
  }));
}

async function aRespaldo(el) {
  el.innerHTML = `<div class="panel"><h2>Respaldo de datos</h2>
    <p class="muted">Descarga un respaldo completo en JSON (condominios, unidades, residentes, cargos, lecturas, reservaciones, anuncios, visitas, tickets, notas y fotos). Sirve también para migrar los datos del Space actual con el importador.</p>
    <div class="row-actions">
      <button class="btn" id="dlBackup">Descargar respaldo JSON</button>
    </div>
    <h3>Importar respaldo</h3>
    <p class="muted">Importa un respaldo en el formato de esta app. Los registros que ya existan (mismo id) se omiten; no se duplica nada.</p>
    <input type="file" id="importFile" accept="application/json">
    <p class="msg" id="importMsg"></p></div>`;
  $('#dlBackup').addEventListener('click', async () => {
    const data = await api('/api/backup');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'promadis-respaldo.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const r = await api('/api/import', { method: 'POST', body: JSON.stringify(data) });
      $('#importMsg').textContent = 'Importado: ' + Object.entries(r.inserted).map(([k, v]) => `${k}: ${v}`).join(' · ');
      $('#importMsg').className = 'msg ok';
    } catch (err) { $('#importMsg').textContent = err.message; }
  });
}

// ------------------------------------------------------------ portal del residente
async function enterResident() {
  meData = await api('/api/me');
  show('resident');
  renderResident();
}
$('#residentNav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-rsection]'); if (!b) return;
  residentSection = b.dataset.rsection;
  $$('#residentNav button').forEach(x => x.classList.toggle('active', x === b));
  renderResident();
});
async function renderResident() {
  const el = $('#residentContent');
  try { meData = await api('/api/me'); } catch (err) { el.innerHTML = `<div class="panel"><p class="msg">${esc(err.message)}</p></div>`; return; }
  const m = meData;
  const head = `<div class="panel"><h2>Hola, ${esc(m.resident.name)}</h2>
    <p class="muted">${esc(m.condo ? m.condo.name : '')} · ${esc(m.unit ? m.unit.label : '')} (${esc(m.unit ? m.unit.type : '')}) · ${esc(m.resident.type)}</p>
    <div class="grid">
      <div class="stat"><div class="num money">${money(m.balance)}</div><div class="lbl">Saldo pendiente</div></div>
      <div class="stat"><div class="num">${m.charges.filter(c => c.status === 'pendiente').length}</div><div class="lbl">Cargos pendientes</div></div>
      <div class="stat"><div class="num">${m.readings.length && m.readings[0].consumption != null ? m.readings[0].consumption + ' m³' : '—'}</div><div class="lbl">Último consumo de agua</div></div>
      <div class="stat"><div class="num">${esc(m.unit ? m.unit.pay_ref || '—' : '—')}</div><div class="lbl">Mi referencia de pago</div></div>
    </div></div>`;
  if (residentSection === 'inicio') { el.innerHTML = head + rAnunciosHtml(m) ; return; }
  if (residentSection === 'cargos') {
    el.innerHTML = head + `<div class="panel"><h3>Mis cargos</h3>
      ${m.charges.length ? `<table><tr><th>Periodo</th><th>Tipo</th><th>Concepto</th><th>Monto</th><th>Estado</th></tr>
        ${m.charges.map(c => `<tr><td>${esc(c.period)}</td><td>${esc(c.type)}</td><td>${esc(c.concept)}</td><td class="money">${money(c.amount)}</td>
        <td>${statusPill(c.status)}${c.status === 'pagado' ? `<br><span class="muted">${fmtDate(c.paid_at)}</span>` : ''}</td></tr>`).join('')}</table>`
        : '<p class="muted">No tienes cargos registrados.</p>'}</div>`;
    return;
  }
  if (residentSection === 'consumo') {
    el.innerHTML = head + `<div class="panel"><h3>Subir lectura del medidor</h3>
      <form id="rReadingForm" class="form-grid">
        <label>Lectura (m³) *<input name="value" type="number" step="0.001" min="0" required></label>
        <label>Fecha<input name="date" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>
        <label>Foto del medidor<input name="photo" type="file" accept="image/*"></label>
        <div><button class="btn btn-primary" type="submit">Enviar lectura</button></div>
      </form><p class="msg" id="rReadingMsg"></p>
      <h3>Mi historial de consumo</h3>
      ${m.readings.length ? `<table><tr><th>Fecha</th><th>Lectura</th><th>Consumo</th><th>Foto</th></tr>
        ${m.readings.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${r.value} m³</td>
        <td>${r.consumption == null ? '<span class="muted">primera</span>' : r.consumption + ' m³'}</td>
        <td>${r.has_photo ? `<img class="thumb" src="/api/photos/${esc(r.photo_key)}?token=${encodeURIComponent(token)}" alt="Foto de medidor">` : ''}</td></tr>`).join('')}</table>`
        : '<p class="muted">Todavía no hay lecturas.</p>'}</div>`;
    $('#rReadingForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const d = formData(e.target);
        d.photo = await readFileAsDataURL($('input[name=photo]', e.target));
        await api('/api/me/readings', { method: 'POST', body: JSON.stringify(d) });
        renderResident();
      } catch (err) { $('#rReadingMsg').textContent = err.message; }
    });
    return;
  }
  if (residentSection === 'pago') {
    el.innerHTML = head + `<div class="panel"><h3>Datos de pago de mi asociación</h3>
      ${m.unit && m.unit.pay_ref ? `<div class="stat" style="margin-bottom:12px">
        <div class="lbl">Tu referencia de pago — úsala al transferir</div>
        <div class="ref-big">${esc(m.unit.pay_ref)}</div>
        <p class="muted" style="margin:6px 0 0">Escribe esta referencia en el campo «referencia» o «concepto» de tu transferencia SPEI/CoDi. Con ella tu pago se identifica automáticamente y se aplica a tu saldo; sin ella, la administración tiene que adivinar de quién es el depósito.</p>
      </div>` : ''}
      <div id="payBox">Cargando…</div></div>`;
    try {
      const params = new URLSearchParams();
      if (m.balance > 0) { params.set('amount', m.balance); params.set('concept', 'Pago de saldo · ' + m.unit.label); }
      if (m.unit && m.unit.pay_ref) params.set('ref', m.unit.pay_ref);
      const q = await api('/api/payment-qr/' + m.condo.id + (params.toString() ? '?' + params.toString() : ''));
      $('#payBox').innerHTML = `<div class="grid" style="align-items:start">
        <div>
          <p><strong>Beneficiario:</strong> ${esc(q.condo.account_holder || q.condo.name)}<br>
          <strong>Banco:</strong> ${esc(q.condo.bank_name || '')}<br>
          <strong>CLABE:</strong> ${esc(q.condo.clabe || '')}<br>
          ${q.condo.bank_account ? `<strong>Cuenta:</strong> ${esc(q.condo.bank_account)}<br>` : ''}
          ${q.pay_ref ? `<strong>Referencia:</strong> ${esc(q.pay_ref)}<br>` : ''}
          ${m.balance > 0 ? `<strong>Saldo a pagar:</strong> <span class="money">${money(m.balance)}</span>` : '<strong>Estás al corriente.</strong>'}</p>
          <p class="muted">Paga por SPEI o CoDi a la cuenta de la asociación con los datos de arriba, poniendo tu referencia de pago.</p>
        </div>
        <div>${q.qr ? `<img class="qr-img" src="${q.qr}" alt="QR de pago">` : '<p class="muted">QR no disponible.</p>'}</div>
      </div>`;
    } catch (err) { $('#payBox').innerHTML = `<p class="msg">${esc(err.message)}</p>`; }
    return;
  }
  if (residentSection === 'anuncios') { el.innerHTML = head + rAnunciosHtml(m); return; }
  if (residentSection === 'reservaciones') {
    el.innerHTML = head + `<div class="panel"><h3>Pedir una reservación</h3>
      <form id="rResvForm" class="form-grid">
        <label>Área *<input name="area" required placeholder="Ej. Alberca, Salón de eventos"></label>
        <label>Fecha *<input name="date" type="date" required></label>
        <label>De<input name="start_time" type="time"></label>
        <label>A<input name="end_time" type="time"></label>
        <label>Notas<input name="notes"></label>
        <div><button class="btn btn-primary" type="submit">Enviar solicitud</button></div>
      </form><p class="msg" id="rResvMsg"></p>
      <h3>Mis reservaciones</h3>
      ${m.reservations.length ? `<table><tr><th>Fecha</th><th>Área</th><th>Horario</th><th>Estado</th></tr>
        ${m.reservations.map(r => `<tr><td>${fmtDate(r.date)}</td><td>${esc(r.area)}</td><td>${esc(r.start_time)} – ${esc(r.end_time)}</td><td>${statusPill(r.status)}</td></tr>`).join('')}</table>`
        : '<p class="muted">Todavía no tienes reservaciones.</p>'}</div>`;
    $('#rResvForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/api/me/reservations', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderResident(); }
      catch (err) { $('#rResvMsg').textContent = err.message; }
    });
    return;
  }
  if (residentSection === 'visitas') {
    el.innerHTML = head + `<div class="panel"><h3>Registrar una visita</h3>
      <form id="rVisitForm" class="form-grid">
        <label>Visitante *<input name="visitor_name" required></label>
        <label>Fecha *<input name="date" type="date" required value="${new Date().toISOString().slice(0, 10)}"></label>
        <label>Notas<input name="notes"></label>
        <div><button class="btn btn-primary" type="submit">Registrar visita</button></div>
      </form><p class="msg" id="rVisitMsg"></p>
      <h3>Mis visitas</h3>
      ${m.visits.length ? `<table><tr><th>Fecha</th><th>Visitante</th><th>Código de acceso</th><th>Estado</th></tr>
        ${m.visits.map(v => `<tr><td>${fmtDate(v.date)}</td><td>${esc(v.visitor_name)}</td><td><code>${esc(v.access_code)}</code></td><td>${statusPill(v.status)}</td></tr>`).join('')}</table>`
        : '<p class="muted">Todavía no tienes visitas registradas.</p>'}</div>`;
    $('#rVisitForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/api/me/visits', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderResident(); }
      catch (err) { $('#rVisitMsg').textContent = err.message; }
    });
    return;
  }
  if (residentSection === 'reportes') {
    el.innerHTML = head + `<div class="panel"><h3>Levantar un reporte</h3>
      <form id="rTicketForm" class="form-grid">
        <label>Título *<input name="title" required placeholder="Ej. Fuga de agua en la calle"></label>
        <label style="grid-column:1/-1">Descripción<textarea name="description"></textarea></label>
        <div><button class="btn btn-primary" type="submit">Enviar reporte</button></div>
      </form><p class="msg" id="rTicketMsg"></p>
      <h3>Mis reportes</h3>
      ${m.tickets.length ? `<table><tr><th>Fecha</th><th>Título</th><th>Estado</th></tr>
        ${m.tickets.map(t => `<tr><td>${fmtDate(t.created_at)}</td><td><strong>${esc(t.title)}</strong><br><span class="muted">${esc(t.description)}</span></td><td>${statusPill(t.status)}</td></tr>`).join('')}</table>`
        : '<p class="muted">Todavía no tienes reportes.</p>'}</div>`;
    $('#rTicketForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('/api/me/tickets', { method: 'POST', body: JSON.stringify(formData(e.target)) }); renderResident(); }
      catch (err) { $('#rTicketMsg').textContent = err.message; }
    });
    return;
  }
}
function rAnunciosHtml(m) {
  return `<div class="panel"><h3>Anuncios</h3>
    ${m.announcements.length ? m.announcements.map(a => `<p><strong>${esc(a.title)}</strong> <span class="muted">${fmtDate(a.created_at)}</span><br>${esc(a.body)}</p><hr style="border:none;border-top:1px solid var(--line)">`).join('')
      : '<p class="muted">No hay anuncios.</p>'}</div>`;
}

// ------------------------------------------------------------ portal del agente
async function enterAgent() {
  agentData = await api('/api/agent/me');
  show('agent');
  renderAgent();
}
$('#agentNav').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-gsection]'); if (!b) return;
  agentSection = b.dataset.gsection;
  $$('#agentNav button').forEach(x => x.classList.toggle('active', x === b));
  renderAgent();
});
async function renderAgent() {
  const el = $('#agentContent');
  try { agentData = await api('/api/agent/me'); } catch (err) { el.innerHTML = `<div class="panel"><p class="msg">${esc(err.message)}</p></div>`; return; }
  const g = agentData;
  const month = new Date().toISOString().slice(0, 7);
  const myMonthVisits = g.visits.filter(v => String(v.visited_at).slice(0, 7) === month).length;
  const head = `<div class="panel"><h2>Hola, ${esc(g.agent.name)}</h2>
    <p class="muted">${esc(g.agent.role || 'Agente')} · PROMADIS · Administración Integral</p>
    <div class="grid">
      <div class="stat"><div class="num">${g.condos.length}</div><div class="lbl">Cuentas asignadas</div></div>
      <div class="stat"><div class="num">${myMonthVisits}</div><div class="lbl">Visitas registradas este mes</div></div>
      <div class="stat"><div class="num">${g.visits.length}</div><div class="lbl">Visitas en mi bitácora</div></div>
    </div></div>`;
  if (agentSection === 'inicio') {
    el.innerHTML = head + `<div class="panel"><h3>Mis condominios asignados</h3>
      ${g.condos.length ? `<table><tr><th>Cuenta</th><th>Dirección</th><th>Mis visitas</th></tr>
        ${g.condos.map(c => `<tr><td><strong>${esc(c.name)}</strong></td><td>${esc(c.address)}</td>
        <td>${g.visits.filter(v => String(v.condo_id) === String(c.id)).length}</td></tr>`).join('')}</table>`
        : '<p class="muted">Todavía no tienes cuentas asignadas. Pide a la administración que te asigne tus condominios.</p>'}</div>`;
    return;
  }
  if (agentSection === 'bitacora') {
    el.innerHTML = head + `<div class="panel"><h3>Registrar visita a plaza</h3>
      <p class="muted">Deja asentada tu visita: a qué cuenta fuiste, qué actividad realizaste y las fotos de evidencia.</p>
      <form id="gVisitForm" class="form-grid">
        <label>Condominio / cuenta *<select name="condo_id" required>${g.condos.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
        <label>Fecha y hora *<input name="visited_at" type="datetime-local" required value="${nowLocalInput()}"></label>
        <label>Motivo / actividad<select name="activity_type">${visitTypeOptions()}</select></label>
        <label>Fotos de evidencia<input name="photos" type="file" accept="image/*" multiple></label>
        <label style="grid-column:1/-1">Descripción de lo realizado<textarea name="description" placeholder="Qué se hizo en la visita"></textarea></label>
        <div><button class="btn btn-primary" type="submit">Registrar visita</button></div>
      </form><p class="msg" id="gVisitMsg"></p>
      <h3>Mi bitácora</h3>
      ${g.visits.length ? `<table><tr><th>Fecha y hora</th><th>Cuenta</th><th>Actividad</th><th>Lo realizado</th><th>Fotos</th></tr>
        ${g.visits.map(v => `<tr><td style="white-space:nowrap">${fmtDateTime(v.visited_at)}</td><td>${esc(v.condo_name)}</td>
        <td>${esc(v.activity_type)}</td><td>${esc(v.description)}</td><td>${visitPhotosHtml(v) || '<span class="muted">—</span>'}</td></tr>`).join('')}</table>`
        : '<p class="muted">Todavía no registras visitas.</p>'}</div>`;
    $('#gVisitForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const d = formData(e.target);
        const photos = await readVisitPhotos($('input[name=photos]', e.target));
        await api('/api/agent/visits', { method: 'POST', body: JSON.stringify({ condo_id: d.condo_id, visited_at: d.visited_at, activity_type: d.activity_type, description: d.description, photos }) });
        renderAgent();
      } catch (err) { $('#gVisitMsg').textContent = err.message; }
    });
    return;
  }
  if (agentSection === 'reporte') {
    el.innerHTML = head + `<div class="panel"><h3>Reporte mensual de actividades</h3>
      <p class="muted">Genera el reporte de una de tus cuentas: visitas del mes con fotos, tickets, anuncios y reservaciones. Se abre listo para imprimir o guardar como PDF.</p>
      <form id="gReportForm" class="form-grid">
        <label>Condominio / cuenta *<select id="gRepCondo">${g.condos.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
        <label>Mes *<input id="gRepPeriod" type="month" value="${month}"></label>
        <div><button class="btn btn-primary" type="submit">Generar reporte</button></div>
      </form><p class="msg" id="gRepMsg"></p></div>`;
    $('#gReportForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const cid = $('#gRepCondo').value;
      const per = $('#gRepPeriod').value;
      if (!cid) { $('#gRepMsg').textContent = 'No tienes cuentas asignadas'; return; }
      if (!per) { $('#gRepMsg').textContent = 'Elige el mes'; return; }
      window.open(`/api/agent/reports/activity?condo_id=${cid}&period=${per}&token=${encodeURIComponent(token)}`, '_blank');
    });
    return;
  }
}

// ------------------------------------------------------------ arranque
(async function init() {
  if (token && role === 'admin') {
    try { await enterAdmin(); return; } catch (e) { setSession(null, null); }
  }
  if (token && role === 'resident') {
    try { await enterResident(); return; } catch (e) { setSession(null, null); }
  }
  if (token && role === 'agent') {
    try { await enterAgent(); return; } catch (e) { setSession(null, null); }
  }
  show('auth');
  bootAuth();
})();
