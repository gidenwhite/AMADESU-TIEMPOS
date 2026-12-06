// Planilla de Tiempos: hoja tipo Excel para cargar Hr. Salida / Hr. Paso de cada PE.
// Guarda en rally.tiempos y rally.penalizaciones igual que el Control de Tiempos,
// así que la página pública, las estadísticas y los avisos se actualizan solos.
import { supabase } from './supabase_config.js';

const db = () => supabase.schema('rally');
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tactil = window.matchMedia('(pointer: coarse)').matches;
const ESPECIALES = { abandono: 'ABANDONO', no_presentado: 'NO LARGÓ', doblado: 'DOBLADO' };

const estado = {
  esAdmin: false, rally: null, etapas: [], pes: [], inscritos: [],
  tiempos: new Map(),     // "ins|rec" -> { id, salidaMs, pasoMs, brutoMs, estado, brutoSinHoras }
  penales: new Map(),     // "ins|rec" -> [{ id, ms, motivo }]
  grilla: new Map(),      // Carrera: ins -> tiempo de Clasificación (ordena a los que no tienen tiempos)
  config: {}, orden: 'resultado', alcance: 'general', clase: '', ultimoSync: null,
  activa: null, editando: null, guardando: new Map(),
};
const clave = (i, r) => `${i}|${r}`;
// Circuito: dos planillas.
//  - Clasificación: una toma por auto (como la planilla de clasificación) y
//    desde acá se reparten los autos en mangas.
//  - Carrera: Hr. Salida y un Hr. Paso por vuelta. Se CARGA por manga (los
//    autos que están en pista, de varias clases) y los RESULTADOS van por clase.
//    Cada vuelta es una "PE" interna con id "<recorrido>#<vuelta>" y se guarda
//    en rally.tiempos (vuelta = N), igual que el Control de Tiempos.
const esCircuito = () => estado.rally?.tipo_evento === 'circuito';
const esClasif = () => esCircuito() && estado.modo !== 'carrera';
const esCarrera = () => esCircuito() && estado.modo === 'carrera';
const vueltaDe = id => { const s = String(id), i = s.indexOf('#'); return i < 0 ? null : { rec: s.slice(0, i), v: +s.slice(i + 1) }; };
const nombrePE = pe => pe.vuelta ? `Vuelta ${pe.vuelta}` : `PE${pe.numero}`;
const kmDe = r => parseFloat(r.distancia_km) || 0;
const leerModo = id => { const u = new URLSearchParams(location.search).get('modo'); if (u === 'carrera' || u === 'clasif') return u; try { return localStorage.getItem('pl_modo_' + id) || 'carrera'; } catch (e) { return 'carrera'; } };
const claveCopia = id => 'pl_copia_' + id + (estado.modo === 'carrera' ? ':carrera' : '');
const mangaDe = ins => estado.mangas?.find(m => m.id === ins.manga_id) || null;

// ------------------------------------------------------------------
// Tiempos: conversión, lectura de lo que se tipea y formatos de pantalla
// ------------------------------------------------------------------
const pad = (n, l = 2) => String(n).padStart(l, '0');

function msDesdeISO(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d)) return null;
  return ((d.getUTCHours() * 60 + d.getUTCMinutes()) * 60 + d.getUTCSeconds()) * 1000 + d.getUTCMilliseconds();
}
function isoDesdeMs(ms) {
  const hoy = new Date().toISOString().slice(0, 10);
  return `${hoy}T${hms(ms, true)}Z`;
}
function hms(ms, conCentesimas) {
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, c = Math.floor((ms % 1000) / 10);
  return `${pad(h)}:${pad(m)}:${pad(s)}${conCentesimas ? '.' + pad(c) : ''}`;
}
// Igual que formatTimeMs del Control de Tiempos: "HH:MM:SS.cc" (formato de interval).
const intervalo = ms => hms(ms, true);
function msDesdeIntervalo(iv) {
  if (iv === null || iv === undefined || iv === '') return null;
  let s = String(iv).trim(), dias = 0;
  const d = s.match(/(-?\d+)\s+days?/i);
  if (d) { dias = parseInt(d[1], 10) * 86400000; s = s.replace(d[0], '').trim(); }
  const p = s.split(':');
  let h = 0, m = 0, seg = '0';
  if (p.length === 3) [h, m, seg] = p; else if (p.length === 2) [m, seg] = p; else seg = p[0];
  const [si, frac = ''] = String(seg).split('.');
  return dias + ((+h * 60 + +m) * 60 + (+si || 0)) * 1000 + (parseInt(frac.padEnd(3, '0').slice(0, 3), 10) || 0);
}

// Lo que se escribe en la celda -> ms del día (o un estado especial).
function leerHora(texto, esSalida) {
  const t = String(texto || '').trim().toUpperCase().replace(',', '.');
  if (!t) return { vacio: true };
  if (/^(AB|ABA|ABANDONO|ABAND)$/.test(t)) return { especial: 'abandono' };
  if (/^(NL|NP|NO ?LARG[OÓ]|NO ?LARGO|DNS)$/.test(t)) return { especial: 'no_presentado' };
  if (esCarrera() && /^(DB|DOB|DOBLADO|META|BC|B\/?C)$/.test(t)) return { especial: 'doblado' };
  let h, m, s = 0, frac = '';
  if (t.includes(':')) {
    const p = t.split(':');
    if (p.length < 2 || p.length > 3) return { error: true };
    h = p[0]; m = p[1];
    if (p.length === 3) { const q = p[2].split('.'); s = q[0]; frac = q[1] || ''; }
  } else {
    const [dig, f = ''] = t.split('.');
    if (!/^\d+$/.test(dig)) return { error: true };
    frac = f;
    const n = dig;
    if (n.length <= 2) { h = n; m = 0; }
    else if (n.length === 3) { h = n.slice(0, 1); m = n.slice(1); }
    else if (n.length === 4) { h = n.slice(0, 2); m = n.slice(2); }
    else if (n.length === 5) { h = n.slice(0, 1); m = n.slice(1, 3); s = n.slice(3); }
    else if (n.length === 6) { h = n.slice(0, 2); m = n.slice(2, 4); s = n.slice(4); }
    else if (n.length === 7) { h = n.slice(0, 2); m = n.slice(2, 4); s = n.slice(4, 6); frac = n.slice(6); }
    else if (n.length === 8) { h = n.slice(0, 2); m = n.slice(2, 4); s = n.slice(4, 6); frac = n.slice(6); }
    else return { error: true };
  }
  h = +h; m = +m; s = +s;
  if (![h, m, s].every(Number.isFinite) || h > 23 || m > 59 || s > 59 || !/^\d{0,3}$/.test(frac)) return { error: true };
  if (esSalida && frac) frac = '';
  return { ms: ((h * 60 + m) * 60 + s) * 1000 + (parseInt(frac.padEnd(3, '0').slice(0, 3), 10) || 0) };
}

const decimas = ms => (ms % 100 === 0 ? String(Math.floor((ms % 1000) / 100)) : pad(Math.floor((ms % 1000) / 10)));
function verSalida(ms) { if (ms == null) return ''; const b = hms(ms); return b.endsWith(':00') ? b.slice(0, 5) : b; }
function verPaso(ms) { return ms == null ? '' : `${hms(ms)}.${decimas(ms)}`; }
function verDuracion(ms) {
  if (ms == null) return '';
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${h ? h + ':' + pad(m) : pad(m)}:${pad(s)}.${decimas(ms)}`;
}
function verTotal(ms) {
  if (ms == null) return '';
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${h}:${pad(m)}:${pad(s)}.${decimas(ms)}`;
}
const verPenal = ms => { if (!ms) return ''; const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };

// ------------------------------------------------------------------
// Sin internet: cada cambio se guarda PRIMERO en este equipo (localStorage,
// sobrevive a un apagón o a cerrar el navegador) y se sube cuando hay conexión.
// ------------------------------------------------------------------
const CLAVE_PEND = 'pl_pendientes_v1';
const leerPend = () => { try { return JSON.parse(localStorage.getItem(CLAVE_PEND) || '{}'); } catch (e) { return {}; } };
function escribirPend(p) {
  try { localStorage.setItem(CLAVE_PEND, JSON.stringify(p)); }
  catch (e) { toast('La memoria de este equipo está llena: conectate a internet para subir los cambios.', true); }
}
const clavePend = k => `${estado.rally.id}|${k}`;
function anotarPendiente(k) {
  const p = leerPend();
  p[clavePend(k)] = { rally: estado.rally.id, k, t: { ...estado.tiempos.get(k) }, ts: Date.now() };
  escribirPend(p);
  return p[clavePend(k)].ts;
}
function quitarPendiente(k, ts) {
  const p = leerPend(), c = clavePend(k);
  if (p[c] && p[c].ts <= ts) { delete p[c]; escribirPend(p); }
}
const pendientesDelRally = () => estado.rally ? Object.values(leerPend()).filter(x => x.rally === estado.rally.id) : [];
const esPendiente = k => !!leerPend()[clavePend(k)];
// Error de red (sin internet / servidor inalcanzable), distinto de un rechazo real del servidor.
// Hay red de verdad: el navegador puede decir "conectado" con wifi sin internet.
const enLinea = () => navigator.onLine && !estado.sinConexion;
const esErrorDeRed = e => !enLinea() || e instanceof TypeError || /fetch|network|Load failed|conex/i.test(String(e && (e.message || e)));

function guardarCopiaLocal() {
  if (!estado.rally) return;
  try {
    localStorage.setItem(claveCopia(estado.rally.id), JSON.stringify({
      modo: esCarrera() ? 'carrera' : undefined,
      rally: estado.rally, etapas: estado.etapas, inscritos: estado.inscritos, config: estado.config, defecto: estado.defecto, mangas: estado.mangas,
      tiempos: [...estado.tiempos], penales: [...estado.penales], ultimoSync: estado.ultimoSync, ts: Date.now(),
      grilla: esCarrera() ? [...estado.grilla] : undefined,
    }));
  } catch (e) { }
}
function leerCopiaLocal(rallyId) {
  const leer = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const c = leer(claveCopia(rallyId));
  if (c) return c;
  // Sin internet no se sabe si es rally o circuito: si no está la copia de ese
  // modo, se usa la otra (un rally siempre se guarda sin ":carrera").
  // En un circuito NO se cambia de modo solo: si se pidió Carrera y no hay copia
  // de Carrera, no se muestra la Clasificación en su lugar.
  const otra = leer('pl_copia_' + rallyId + (estado.modo === 'carrera' ? '' : ':carrera'));
  if (!otra || otra.rally?.tipo_evento === 'circuito') return null;
  return otra;
}

// Las demás planillas guardadas en este equipo (otros rallies que se abrieron
// acá) también se mantienen al día mientras hay internet, así cualquiera de
// ellas abre con lo último aunque después se corte la conexión.
async function refrescarOtrasCopias() {
  if (!enLinea()) return;
  const HACE_30_DIAS = Date.now() - 30 * 86400000;
  const ids = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('pl_copia_') || k.includes(':')) continue; // las de carrera se refrescan al abrirlas
    const id = k.slice(9);
    if (id === estado.rally?.id) continue;
    const c = leerCopiaLocal(id);
    if (!c || c.ts < HACE_30_DIAS) { localStorage.removeItem(k); continue; }
    if (Date.now() - c.ts > 5 * 60000) ids.push(id);
  }
  for (const id of ids.slice(0, 5)) {
    try {
      const c = leerCopiaLocal(id);
      const recIds = c.etapas.flatMap(e => e.recorridos.map(r => r.id));
      if (!recIds.length) continue;
      const [filas, pen, ins] = await Promise.all([
        leerTiempos(recIds, null),
        todo(() => db().from('penalizaciones').select('id, inscripcion_id, recorrido_id, tiempo_penalizacion, motivo, created_at').in('recorrido_id', recIds).eq('tipo', 'tiempo').is('deleted_at', null).order('created_at')),
        todo(() => db().from('inscripciones').select('id, numero, piloto:pilotos(nombre, apellido), navegante:navegantes(nombre, apellido), categoria:categorias(nombre, codigo, orden), asociacion:asociaciones(nombre), orden_salida, created_at' + (c.rally?.tipo_evento === 'circuito' ? ', manga_id' : '')).eq('rally_id', id).is('deleted_at', null).order('numero')),
      ]);
      const tiempos = new Map(), penales = new Map();
      let ultimo = null;
      for (const f of filas) {
        if ((f.vuelta || 1) !== 1) continue;
        const pasoMs = msDesdeISO(f.hora_llegada), brutoMs = msDesdeIntervalo(f.tiempo_bruto);
        tiempos.set(clave(f.inscripcion_id, f.recorrido_id), { id: f.id, salidaMs: msDesdeISO(f.hora_salida), pasoMs, brutoMs, estado: f.estado, brutoSinHoras: !!brutoMs && pasoMs == null });
        if (!ultimo || f.updated_at > ultimo) ultimo = f.updated_at;
      }
      for (const p of pen) {
        const k = clave(p.inscripcion_id, p.recorrido_id);
        if (!penales.has(k)) penales.set(k, []);
        penales.get(k).push({ id: p.id, ms: msDesdeIntervalo(p.tiempo_penalizacion) || 0, motivo: p.motivo });
      }
      localStorage.setItem('pl_copia_' + id, JSON.stringify({ ...c, inscritos: ins, tiempos: [...tiempos], penales: [...penales], ultimoSync: ultimo, ts: Date.now() }));
    } catch (e) { /* se reintenta la próxima vez */ }
  }
}

let sincronizando = false;
// Rechazo por sesión vencida o sin sesión (no es un problema de los datos).
const esErrorDeSesion = e => [401, 403].includes(e?.status) || ['42501', 'PGRST301', 'PGRST302', 'PGRST303'].includes(e?.code) ||
  /jwt|row-level security|permission denied|not authorized|sin sesi/i.test(String(e?.message || e || ''));
let reintentoSesion = false;
async function renovarSesion() {
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session && data.session.expires_at * 1000 > Date.now() + 30000) return true;
    const r = await supabase.auth.refreshSession();
    return !!r.data?.session;
  } catch (e) { return false; }
}

async function sincronizar(avisar = true) {
  if (sincronizando || !estado.rally || !enLinea()) { estadoBarra(); return; }
  // Solo los de la planilla abierta (en circuito, Clasificación y Carrera son distintas).
  const lista = pendientesDelRally().filter(x => estado.pes.some(p => p.id === x.k.split('|')[1]));
  if (!lista.length) { estadoBarra(); return; }
  // Antes de subir, que la sesión esté vigente (si se abrió sin internet puede haber vencido).
  if (!(await renovarSesion())) { estado.sinSesion = true; estadoBarra(); return; }
  estado.sinSesion = false;
  // Las celdas que quedaron en rojo por la sesión se vuelven a intentar.
  for (const [k, v] of estado.guardando) if (v === 'error') estado.guardando.delete(k);
  sincronizando = true; estadoBarra();
  let subidos = 0;
  for (const x of lista) {
    if (!estado.tiempos.has(x.k)) estado.tiempos.set(x.k, { ...x.t });
    const [ins, rec] = x.k.split('|');
    if (await guardar(ins, rec) === true) subidos++;
    if (!enLinea()) break;
  }
  sincronizando = false;
  if (subidos && avisar) toast(`✓ Sincronizado: ${subidos} cambio${subidos > 1 ? 's' : ''} subido${subidos > 1 ? 's' : ''}.`);
  if (subidos) guardarCopiaLocal();
  estadoBarra();
}
window.addEventListener('online', () => { estado.sinConexion = false; sincronizar(); });
window.addEventListener('offline', () => { estado.sinConexion = true; estadoBarra(); });

// ------------------------------------------------------------------
// Avisos en pantalla
// ------------------------------------------------------------------
let timerToast;
function toast(texto, mal = false) {
  const t = $('pl-toast');
  t.textContent = texto; t.classList.toggle('mal', mal); t.classList.add('visible');
  clearTimeout(timerToast); timerToast = setTimeout(() => t.classList.remove('visible'), 3200);
}
function estadoBarra() {
  const pend = [...estado.guardando.values()].filter(v => v === 'guardando').length;
  const err = [...estado.guardando.values()].filter(v => v === 'error').length;
  const enEquipo = pendientesDelRally().length;
  const offline = !navigator.onLine || estado.sinConexion;
  if (estado.sinSesion && !offline) {
    // Al iniciar sesión vuelve sola a esta planilla y sube lo pendiente.
    const volver = encodeURIComponent(location.pathname.split('/').pop() + location.search);
    $('pl-estado').innerHTML = `<span class="sin-red">🔒 Se cerró tu sesión. ${enEquipo ? `Tus <b>${enEquipo} cambio${enEquipo > 1 ? 's' : ''}</b> están guardados en este equipo y` : 'Lo que cargues queda guardado en este equipo y'} se suben apenas inicies sesión.
      <a class="pl-btn" href="admin_login.html?volver=${volver}" style="padding:3px 10px; text-decoration:none;">Iniciar sesión</a></span>`;
    return;
  }
  $('pl-estado').innerHTML = [
    offline ? `<span class="sin-red">📴 Sin conexión${enEquipo ? ` · <b>${enEquipo} cambio${enEquipo > 1 ? 's' : ''} guardado${enEquipo > 1 ? 's' : ''} en este equipo</b> — se suben solos cuando vuelva internet` : ' · podés seguir cargando, todo se guarda en este equipo'}</span>` : '',
    !offline && enEquipo && !pend ? `<span class="sin-red">⏳ ${enEquipo} cambio${enEquipo > 1 ? 's' : ''} por subir… <button type="button" class="pl-btn" id="pl-sync" style="padding:3px 10px;">Subir ahora</button></span>` : '',
    pend ? `<span>⏳ Guardando ${pend}…</span>` : '',
    err ? `<span class="mal">⚠ ${err} celda(s) rechazada(s) por el servidor — tocá la celda roja para ver el motivo y reintentar</span>` : '',
    !offline && !pend && !err && !enEquipo && estado.ultimoGuardado ? `<span class="ok">✓ Sincronizado · ${estado.ultimoGuardado}</span>` : '',
    estado.copiaDe ? `<span>Mostrando lo guardado en este equipo (${estado.copiaDe})</span>` : '',
  ].join('');
  $('pl-sync')?.addEventListener('click', () => sincronizar());
}

// ------------------------------------------------------------------
// Carga
// ------------------------------------------------------------------
async function todo(consulta) {
  const filas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await consulta().range(desde, desde + 999);
    if (error) throw error;
    filas.push(...(data || []));
    if (!data || data.length < 1000) return filas;
  }
}

// El navegador puede decir "hay red" con el wifi conectado pero sin internet:
// se prueba de verdad contra el servidor (cualquier respuesta = hay internet).
async function hayInternet() {
  if (!navigator.onLine) return false;
  try {
    await fetch('https://wnkqjsjdwgjnpzognvhb.supabase.co/auth/v1/health', { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    return true;
  } catch (e) { return false; }
}

// Rallies con planilla guardada en este equipo (para la lista sin internet).
function ralliesGuardados() {
  const lista = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('pl_copia_')) continue;
    try { const c = JSON.parse(localStorage.getItem(k)); if (c && c.rally) lista.push(c.rally); } catch (e) { }
  }
  return lista;
}

async function iniciar() {
  // Sin internet real no se espera al servidor: se abre con lo guardado en el equipo.
  if (!(await hayInternet())) estado.sinConexion = true;
  let session = null;
  // Sin internet, renovar la sesión puede quedarse reintentando: se corta a los 6 s.
  try { session = (await Promise.race([supabase.auth.getSession(), new Promise(r => setTimeout(() => r({ data: {} }), 6000))])).data.session; } catch (e) { }
  // Sin internet y con la sesión vencida igual se abre (con lo guardado en el
  // equipo); la sesión se renueva sola cuando vuelve la conexión.
  if (!session && !(localStorage.getItem('pl_usuario') && estado.sinConexion)) { location.href = 'admin_login.html'; return; }
  let usuario = null;
  try {
    if (!session || estado.sinConexion) throw new Error('sin sesión');
    const r = await db().from('usuarios').select('rol_id, rally_id').eq('id', session.user.id).maybeSingle();
    if (r.error) throw r.error;
    usuario = r.data;
    try { localStorage.setItem('pl_usuario', JSON.stringify(usuario || {})); } catch (e) { }
  } catch (e) {
    try { usuario = JSON.parse(localStorage.getItem('pl_usuario') || 'null'); } catch (e2) { }
  }
  estado.esAdmin = !usuario || Number(usuario.rol_id) !== 3;
  $('pl-volver').href = estado.esAdmin ? 'admin_dashboard.html' : 'operador_dashboard.html';
  $('pl-config').hidden = !estado.esAdmin;
  $('pl-orden-clases').hidden = !estado.esAdmin;

  // Por defecto: por resultado (por clase, el menor tiempo arriba).
  try { estado.orden = localStorage.getItem('pl_orden_v2') || 'resultado'; if (localStorage.getItem('pl_sin_ayuda')) $('pl-ayuda').remove(); } catch (e) { }
  document.querySelectorAll('.pl-orden button').forEach(b => b.classList.toggle('activo', b.dataset.orden === estado.orden));

  let rallyId = new URLSearchParams(location.search).get('rally');
  if (!estado.esAdmin) rallyId = usuario?.rally_id || localStorage.getItem('operator_rally_id') || rallyId;

  if (estado.esAdmin) {
    const { data: rallies } = estado.sinConexion ? { data: ralliesGuardados() } : await db().from('rallies').select('id, nombre, fecha_inicio, tipo_evento').is('deleted_at', null).order('fecha_inicio', { ascending: false }).then(r => r, () => ({ data: [] }));
    const sel = $('pl-rally');
    sel.innerHTML = '<option value="">Elegí el rally…</option>' + (rallies || []).map(r => `<option value="${r.id}">${esc(r.nombre)}${r.tipo_evento === 'circuito' ? ' (circuito)' : ''}</option>`).join('');
    sel.hidden = false;
    sel.onchange = () => { if (sel.value) { history.replaceState(null, '', '?rally=' + sel.value); cargarRally(sel.value); } };
    if (rallyId) sel.value = rallyId;
  }
  if (!rallyId) { $('pl-marco').innerHTML = '<div class="pl-vacio">Elegí un rally arriba para abrir su planilla.</div>'; $('pl-sub').textContent = ''; return; }
  await cargarRally(rallyId);
}

// Cada carga tiene su número: si mientras carga se pide otra (por ej. se tocó
// CARRERA mientras cargaba la Clasificación), la vieja se descarta y no pisa a la nueva.
let cargaActual = 0;
async function cargarRally(rallyId) {
  const carga = ++cargaActual, vigente = () => carga === cargaActual;
  clearInterval(estado.timerSync);
  $('pl-marco').innerHTML = '<div class="pl-cargando">Cargando planilla…</div>';
  estado.modo = leerModo(rallyId);
  try { estado.mangaVista = localStorage.getItem('pl_manga_' + rallyId) || ''; } catch (e) { estado.mangaVista = ''; }
  estado.tiempos = new Map(); estado.penales = new Map(); estado.grilla = new Map(); estado.ultimoSync = null; estado.activa = null;
  try {
    if (estado.sinConexion) throw new TypeError('sin conexión');
    const { data: rally, error } = await leerRally(rallyId);
    if (!vigente()) return;
    if (error || !rally) throw error || new Error('No se encontró el rally.');
    estado.rally = rally;
    $('pl-sub').textContent = rally.nombre;
    document.title = `Planilla — ${rally.nombre}`;
    // Circuito: Clasificación (etapa "Clasificación", una toma por auto) o
    // Carrera (la PE del circuito, por vueltas).
    const circ = rally.tipo_evento === 'circuito';
    if (!circ) estado.modo = 'clasif';
    const [etapas, inscritos, cfg, mangas] = await Promise.all([
      db().from('etapas').select('id, numero, nombre, recorridos(id, numero, nombre, distancia_km, numero_vueltas, deleted_at)').eq('rally_id', rallyId).eq('es_shakedown', circ && estado.modo !== 'carrera').is('deleted_at', null).order('numero'),
      todo(() => db().from('inscripciones').select('id, numero, piloto:pilotos(nombre, apellido), navegante:navegantes(nombre, apellido), categoria:categorias(nombre, codigo, orden), asociacion:asociaciones(nombre), orden_salida, created_at' + (circ ? ', manga_id' : '')).eq('rally_id', rallyId).is('deleted_at', null).order('numero')),
      db().from('planillas').select('config').eq('rally_id', rallyId).maybeSingle(),
      circ ? db().from('mangas').select('id, numero, nombre').eq('rally_id', rallyId).is('deleted_at', null).order('numero') : { data: [] },
    ]);
    if (!vigente()) return;
    if (etapas.error) throw etapas.error;
    estado.etapas = (etapas.data || []).map(e => ({ ...e, recorridos: (e.recorridos || []).filter(r => !r.deleted_at).sort((a, b) => a.numero - b.numero) })).filter(e => e.recorridos.length);
    if (circ) estado.etapas = estado.etapas.slice(0, 1).map(e => ({ ...e, recorridos: e.recorridos.slice(0, 1) }));
    // Carrera: una columna por vuelta (las que se pusieron al crear el circuito).
    if (circ && estado.modo === 'carrera') estado.etapas = estado.etapas.map(e => {
      const r = e.recorridos[0], n = Math.max(1, parseInt(r.numero_vueltas, 10) || 1);
      return { ...e, recorridos: Array.from({ length: n }, (_, k) => ({ ...r, id: `${r.id}#${k + 1}`, realId: r.id, numero: k + 1, vuelta: k + 1, nombre: `Vuelta ${k + 1}` })) };
    });
    estado.pes = estado.etapas.flatMap(e => e.recorridos.map(r => ({ ...r, etapaId: e.id, km: kmDe(r) })));
    estado.mangas = mangas.data || [];
    estado.inscritos = inscritos;
    estado.config = cfg.data?.config || {};
    const defecto = await cargarDefecto();
    if (!vigente()) return;
    estado.defecto = defecto;
    await traerTiemposYPenales(true);
    if (!vigente()) return;
    // Carrera: el tiempo de Clasificación de cada auto ordena a los que todavía
    // no tienen tiempos de carrera (como la grilla de largada).
    const grilla = esCarrera() ? await leerGrilla(rallyId).catch(() => new Map()) : new Map();
    if (!vigente()) return;
    estado.grilla = grilla;
    estado.sinConexion = false; estado.copiaDe = null;
    aplicarPendientes();
    guardarCopiaLocal();
    llenarFiltroClases();
    dibujar();
    sincronizar();
    setTimeout(refrescarOtrasCopias, 4000);
    clearInterval(estado.timerSync);
    estado.timerSync = setInterval(() => {
      if (document.hidden) return;
      if (pendientesDelRally().length) sincronizar();
      if (!navigator.onLine) return;
      traerTiemposYPenales(false).then(() => { estado.sinConexion = false; guardarCopiaLocal(); if (!estado.editando) dibujar(); }).catch(() => { estado.sinConexion = true; estadoBarra(); });
    }, 20000);
  } catch (e) {
    if (!vigente()) return;
    const copia = leerCopiaLocal(rallyId);
    if (!copia) {
      $('pl-marco').innerHTML = `<div class="pl-vacio">${esErrorDeRed(e) ? '📴 Sin conexión y este equipo todavía no tiene guardada esta planilla. Abrila una vez con internet y después va a funcionar sin conexión.<br><br><a href="sin_internet.html" style="color:#ffb547;font-weight:700;">Ver las planillas que sí están guardadas en este equipo</a>' : 'No se pudo cargar la planilla: ' + esc(e.message || e)}</div>`;
      return;
    }
    estado.rally = copia.rally; estado.etapas = copia.etapas; estado.inscritos = copia.inscritos;
    estado.config = copia.config || {}; estado.defecto = copia.defecto; estado.mangas = copia.mangas || [];
    estado.pes = estado.etapas.flatMap(et => et.recorridos.map(r => ({ ...r, etapaId: et.id, km: kmDe(r) })));
    estado.tiempos = new Map(copia.tiempos); estado.penales = new Map(copia.penales); estado.ultimoSync = copia.ultimoSync;
    estado.grilla = new Map(copia.grilla || []);
    estado.copiaDe = new Date(copia.ts).toLocaleString('es-BO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    estado.sinConexion = true;
    $('pl-sub').textContent = estado.rally.nombre;
    aplicarPendientes();
    llenarFiltroClases();
    dibujar();
    clearInterval(estado.timerSync);
    // Cuando vuelve internet, se recarga todo del servidor y se suben los cambios.
    estado.timerSync = setInterval(async () => {
      if (!(await hayInternet()) || !estado.sinConexion) return;
      clearInterval(estado.timerSync); estado.sinConexion = false; estado.copiaDe = null; cargarRally(rallyId);
    }, 8000);
  }
}

// Cambios cargados en este equipo que todavía no llegaron al servidor: ganan
// sobre lo que vino del servidor (son más nuevos) hasta que se suban.
function aplicarPendientes() {
  for (const x of pendientesDelRally()) if (estado.pes.some(p => p.id === x.k.split('|')[1])) estado.tiempos.set(x.k, { ...(estado.tiempos.get(x.k) || {}), ...x.t });
}

// Formato por defecto: el guardado desde ⚙ (en la base) o, si no hay, el de
// fábrica que viene con el sitio (sacado de la PLANILLA.xlsx oficial).
async function cargarDefecto() {
  try {
    const { data, error } = await db().from('planilla_formato').select('config').eq('clave', 'defecto').maybeSingle();
    if (!error && data?.config && Object.keys(data.config).length) return { ...data.config, _origen: 'guardado' };
  } catch (e) { }
  try {
    const r = await fetch('planilla_formato/defecto.json', { cache: 'no-cache' });
    if (r.ok) return { ...(await r.json()), _origen: 'fabrica' };
  } catch (e) { }
  return null;
}

// La planilla tiene sus propios tiempos (rally.planilla_tiempos, script 74):
// lo que se carga fuera de la planilla se ve en la página, pero no acá.
// Si todavía no se corrió el script 74, muestra los de la página (como antes).
const esTablaFaltante = e => ['42P01', 'PGRST205', 'PGRST202'].includes(e?.code) || (/planilla_tiempos/.test(e?.message || '') && /exist|find|schema cache/i.test(e?.message || ''));
async function leerTiempos(recIds, desde) {
  // Carrera de circuito: las vueltas se leen y guardan directo en rally.tiempos.
  if (estado.tablaPropia !== false && !esCarrera()) {
    try {
      const filas = await todo(() => {
        let q = db().from('planilla_tiempos').select('inscripcion_id, recorrido_id, hora_salida, hora_llegada, tiempo_bruto, estado, updated_at').in('recorrido_id', recIds).order('updated_at');
        if (desde) q = q.gt('updated_at', desde);
        return q;
      });
      estado.tablaPropia = true;
      return filas.map(f => ({ ...f, vuelta: 1, propia: true }));
    } catch (e) {
      if (!esTablaFaltante(e)) throw e;
      estado.tablaPropia = false;
    }
  }
  return todo(() => {
    let q = db().from('tiempos').select('id, inscripcion_id, recorrido_id, vuelta, hora_salida, hora_llegada, tiempo_bruto, estado, updated_at')
      .in('recorrido_id', recIds).is('deleted_at', null).order('updated_at');
    if (desde) q = q.gt('updated_at', desde);
    return q;
  });
}

// Tiempo de Clasificación (con penalización) de cada auto, para ordenar la
// Carrera mientras no tenga tiempos. Se lee de donde lo carga la planilla de
// Clasificación (planilla_tiempos; si no existe, rally.tiempos).
async function leerGrilla(rallyId) {
  const out = new Map();
  const { data: et } = await db().from('etapas').select('recorridos(id, numero, deleted_at)').eq('rally_id', rallyId).eq('es_shakedown', true).is('deleted_at', null).order('numero').limit(1).maybeSingle();
  const rec = (et?.recorridos || []).filter(r => !r.deleted_at).sort((a, b) => a.numero - b.numero)[0];
  if (!rec) return out;
  let filas;
  try {
    filas = await todo(() => db().from('planilla_tiempos').select('inscripcion_id, hora_salida, hora_llegada, tiempo_bruto, estado').eq('recorrido_id', rec.id));
  } catch (e) {
    if (!esTablaFaltante(e)) throw e;
    filas = (await todo(() => db().from('tiempos').select('inscripcion_id, vuelta, hora_salida, hora_llegada, tiempo_bruto, estado').eq('recorrido_id', rec.id).is('deleted_at', null))).filter(f => (f.vuelta || 1) === 1);
  }
  const pen = await todo(() => db().from('penalizaciones').select('inscripcion_id, tiempo_penalizacion').eq('recorrido_id', rec.id).eq('tipo', 'tiempo').is('deleted_at', null));
  const penal = new Map();
  for (const p of pen) penal.set(p.inscripcion_id, (penal.get(p.inscripcion_id) || 0) + (msDesdeIntervalo(p.tiempo_penalizacion) || 0));
  for (const f of filas) {
    if (ESPECIALES[f.estado]) continue;
    const s = msDesdeISO(f.hora_salida), p = msDesdeISO(f.hora_llegada);
    const bruto = s != null && p != null && p > s ? p - s : msDesdeIntervalo(f.tiempo_bruto);
    if (bruto > 0) out.set(f.inscripcion_id, bruto + (penal.get(f.inscripcion_id) || 0));
  }
  return out;
}

async function traerTiemposYPenales(completo) {
  const recIds = [...new Set(estado.pes.map(p => p.realId || p.id))];
  if (!recIds.length) return;
  const desde = completo ? null : estado.ultimoSync;
  const pesDeEsta = estado.pes; // si cambió la planilla mientras se leía, no se mezcla
  const filas = await leerTiempos(recIds, desde);
  if (estado.pes !== pesDeEsta) return;
  const anteriores = estado.tiempos;
  if (completo) estado.tiempos = new Map([...anteriores].filter(([k]) => estado.editando === k || estado.guardando.get(k) === 'guardando' || esPendiente(k)));
  const carrera = esCarrera();
  for (const f of filas) {
    if (carrera ? !estado.pes.some(p => p.id === `${f.recorrido_id}#${f.vuelta || 1}`) : (f.vuelta || 1) !== 1) continue;
    const k = clave(f.inscripcion_id, carrera ? `${f.recorrido_id}#${f.vuelta || 1}` : f.recorrido_id);
    if (estado.editando === k || estado.guardando.get(k) === 'guardando' || esPendiente(k)) continue;
    const salidaMs = msDesdeISO(f.hora_salida), pasoMs = msDesdeISO(f.hora_llegada), brutoMs = msDesdeIntervalo(f.tiempo_bruto);
    // id = la fila de la página (rally.tiempos) a reemplazar, si ya se conoce.
    estado.tiempos.set(k, { id: f.id ?? anteriores.get(k)?.id, salidaMs, pasoMs, brutoMs, estado: f.estado, brutoSinHoras: !!brutoMs && pasoMs == null, enPlanilla: !!f.propia });
    if (!estado.ultimoSync || f.updated_at > estado.ultimoSync) estado.ultimoSync = f.updated_at;
  }
  const pen = await todo(() => db().from('penalizaciones').select('id, inscripcion_id, recorrido_id, tiempo_penalizacion, motivo, created_at')
    .in('recorrido_id', recIds).eq('tipo', 'tiempo').is('deleted_at', null).order('created_at'));
  if (estado.pes !== pesDeEsta) return;
  estado.penales.clear();
  for (const p of pen) {
    const k = clave(p.inscripcion_id, p.recorrido_id);
    if (!estado.penales.has(k)) estado.penales.set(k, []);
    estado.penales.get(k).push({ id: p.id, ms: msDesdeIntervalo(p.tiempo_penalizacion) || 0, motivo: p.motivo });
  }
}

// ------------------------------------------------------------------
// Cálculo (mismas reglas que la página pública)
// ------------------------------------------------------------------
const nombreClase = ins => {
  let c = String(ins.categoria?.nombre || 'Sin Clase').trim().toUpperCase();
  if (c === 'PROMO') c = 'PROMOCIONAL';
  return c;
};
// Orden de las clases: el manual del rally (↕ Orden de clases); si no hay,
// el "orden" de cada clase en el catálogo; las que no tienen, al final.
const normalClase = c => { let x = String(c || '').trim().toUpperCase(); if (x === 'PROMO') x = 'PROMOCIONAL'; return x; };
function posClase(c) {
  const manual = (estado.rally?.orden_clases || []).map(normalClase);
  const i = manual.indexOf(c);
  if (i >= 0) return i;
  const ins = estado.inscritos.find(x => nombreClase(x) === c);
  return 1000 + (ins?.categoria?.orden ?? 9000);
}
const ordenarClases = lista => [...lista].sort((a, b) => posClase(a) - posClase(b) || a.localeCompare(b));

// Rally con su orden de clases (si todavía no se corrió el script 73, sin él).
async function leerRally(id) {
  const campos = 'id, nombre, fecha_inicio, fecha_fin, ciudad, tipo_evento, imagen_url';
  const r = await db().from('rallies').select(campos + ', orden_clases').eq('id', id).maybeSingle();
  if (r.error && r.error.code === '42703') return db().from('rallies').select(campos).eq('id', id).maybeSingle();
  return r;
}

// ↕ Orden de clases: se acomoda con flechas y se guarda en el rally.
function abrirOrdenClases() {
  if (!enLinea()) return toast('Para cambiar el orden de las clases hace falta internet.', true);
  let lista = ordenarClases([...new Set(estado.inscritos.map(nombreClase))]);
  if (!lista.length) return toast('Este rally todavía no tiene inscritos.', true);
  const d = dialogo(`<h3>↕ Orden de clases</h3>
    <p>Así salen las clases en la planilla, el Excel, el PDF, la lista y la página pública de <b>${esc(estado.rally.nombre)}</b>.</p>
    <ol class="pl-orden-clases" id="pl-oc"></ol>
    <div class="acciones">
      <button type="button" class="pl-btn" data-cerrar>Cancelar</button>
      ${estado.rally.orden_clases?.length ? '<button type="button" class="pl-btn" id="pl-oc-cat" title="Vuelve al orden del catálogo de clases">Orden del catálogo</button>' : ''}
      <button type="button" class="pl-btn primario" id="pl-oc-ok">Guardar orden</button>
    </div>`);
  const pintar = () => {
    d.querySelector('#pl-oc').innerHTML = lista.map((c, i) => `<li><b>${i + 1}</b><span>${esc(c)}</span>
      <button type="button" class="pl-btn" data-sube="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Subir">▲</button>
      <button type="button" class="pl-btn" data-baja="${i}" ${i === lista.length - 1 ? 'disabled' : ''} aria-label="Bajar">▼</button></li>`).join('');
  };
  pintar();
  d.addEventListener('click', e => {
    const s = e.target.closest('[data-sube]'), b = e.target.closest('[data-baja]');
    const i = s ? +s.dataset.sube : b ? +b.dataset.baja : -1;
    if (i < 0) return;
    const j = s ? i - 1 : i + 1;
    [lista[i], lista[j]] = [lista[j], lista[i]];
    pintar();
  });
  const guardarOrden = async valor => {
    const { error } = await db().from('rallies').update({ orden_clases: valor }).eq('id', estado.rally.id);
    if (error) return toast('No se pudo guardar: ' + error.message + (error.code === '42703' || /orden_clases/.test(error.message) ? ' (¿corriste el script 73?)' : ''), true);
    estado.rally.orden_clases = valor;
    guardarCopiaLocal(); llenarFiltroClases(); d.remove(); dibujar();
    toast(valor ? 'Orden de clases guardado para este rally.' : 'Volvió al orden del catálogo.');
  };
  d.querySelector('#pl-oc-ok').onclick = () => guardarOrden(lista);
  d.querySelector('#pl-oc-cat')?.addEventListener('click', () => guardarOrden(null));
}
// Carrera: la penalización es de toda la carrera; se cuenta una vez (en la vuelta 1).
const penalPE = (i, r) => { const x = vueltaDe(r); if (x && x.v !== 1) return 0; return (estado.penales.get(clave(i, x ? x.rec : r)) || []).reduce((a, p) => a + p.ms, 0); };

function celdaPE(insId, pe) {
  const t = estado.tiempos.get(clave(insId, pe.id));
  if (!t) return { brutoMs: null };
  // Carrera: la vuelta N arranca en el paso de la vuelta anterior (el auto no para).
  let salidaMs = t.salidaMs;
  const x = vueltaDe(pe.id);
  if (x && x.v > 1) salidaMs = estado.tiempos.get(clave(insId, `${x.rec}#${x.v - 1}`))?.pasoMs ?? t.salidaMs ?? null;
  if (ESPECIALES[t.estado]) return { ...t, salidaMs, especial: t.estado, brutoMs: null };
  let brutoMs = null;
  if (salidaMs != null && t.pasoMs != null && t.pasoMs > salidaMs) brutoMs = t.pasoMs - salidaMs;
  else if (t.brutoSinHoras) brutoMs = t.brutoMs;
  return { ...t, salidaMs, brutoMs };
}

function calcular(ins) {
  const f = { ins, clase: nombreClase(ins), porPE: {}, etapas: {}, completas: 0, total: 0, km: 0, penal: 0, especial: null, conDatos: false };
  for (const pe of estado.pes) {
    const c = celdaPE(ins.id, pe);
    f.porPE[pe.id] = c;
    f.penal += penalPE(ins.id, pe.id);
    if (c.salidaMs != null || c.pasoMs != null || c.brutoMs != null || c.especial) f.conDatos = true;
    if (c.especial && !f.especial) f.especial = c.especial;
    if (c.brutoMs) { f.completas++; f.total += c.brutoMs; f.km += pe.km; }
  }
  for (const et of estado.etapas) {
    const brutos = et.recorridos.map(r => f.porPE[r.id].brutoMs);
    f.etapas[et.id] = { ms: brutos.reduce((a, b) => a + (b || 0), 0), completa: brutos.every(b => b), alguna: brutos.some(b => b) };
  }
  f.completa = f.completas === estado.pes.length && estado.pes.length > 0;
  f.general = f.completa ? f.total + f.penal : null;
  f.vel = f.total ? f.km / (f.total / 3600000) : null;
  return f;
}

// Por clase: completas por tiempo, después las incompletas (más PE primero),
// después abandono / no largó, y al final los que todavía no tienen nada.
// Qué se clasifica: 'general' (suma de todas las etapas), 'etapa:<id>' o 'pe:<id>'.
function pesDelAlcance(alcance) {
  if (String(alcance).startsWith('etapa:')) {
    const et = estado.etapas.find(e => e.id === alcance.slice(6));
    if (et) return et.recorridos.map(r => estado.pes.find(p => p.id === r.id)).filter(Boolean);
  }
  if (String(alcance).startsWith('pe:')) { const pe = estado.pes.find(p => p.id === alcance.slice(3)); if (pe) return [pe]; }
  return estado.pes;
}
function nombreAlcance(alcance = estado.alcance) {
  if (String(alcance).startsWith('etapa:')) { const et = estado.etapas.find(e => e.id === alcance.slice(6)); if (et) return et.nombre; }
  if (String(alcance).startsWith('pe:')) { const pe = estado.pes.find(p => p.id === alcance.slice(3)); if (pe) return `PE${pe.numero} ${pe.nombre || ''}`.trim(); }
  return 'General';
}
// Tiempo de cada auto contando solo las PE del alcance (con sus penalizaciones).
function enAlcance(f, pes) {
  const c = { n: pes.length, completas: 0, total: 0, penal: 0, especial: null, conDatos: false };
  for (const pe of pes) {
    const x = f.porPE[pe.id];
    c.penal += penalPE(f.ins.id, pe.id);
    if (x.salidaMs != null || x.pasoMs != null || x.brutoMs != null || x.especial) c.conDatos = true;
    if (x.especial && !c.especial) c.especial = x.especial;
    if (x.brutoMs) { c.completas++; c.total += x.brutoMs; }
  }
  c.completa = c.completas === c.n && c.n > 0;
  c.tiempo = c.completa ? c.total + c.penal : null;
  return c;
}

// Orden de largada, igual que la Planilla de Inscripción: primero el puesto
// que se acomodó a mano (orden_salida); a los que no tienen, en el orden en
// que se cargaron; y si falta eso, por número.
const cuando = i => (i.created_at ? Date.parse(i.created_at) : Infinity);
const cmpLargada = (a, b) => ((a.ins.orden_salida ?? Infinity) - (b.ins.orden_salida ?? Infinity))
  || ((cuando(a.ins) - cuando(b.ins)) || 0) || (a.ins.numero - b.ins.numero);
// Carrera: mientras no haya tiempos que los separen, manda la Clasificación
// (el mejor tiempo primero, como la grilla); los que no clasificaron, después.
const tGrilla = f => estado.grilla.get(f.ins.id) ?? Infinity;
const cmpGrilla = (a, b) => (esCarrera() ? (tGrilla(a) - tGrilla(b)) || 0 : 0) || cmpLargada(a, b);

// Por clase: los que completaron todas las PE del alcance, del menor tiempo al
// mayor; después los que les faltan PE (más PE primero, y a igual cantidad el
// menor tiempo); después abandono / no largó; al final los que no tienen nada.
function clasificar(alcance = estado.alcance) {
  const pes = pesDelAlcance(alcance);
  const grupos = {};
  for (const ins of estado.inscritos) { const f = calcular(ins); f.cl = enAlcance(f, pes); (grupos[f.clase] ||= []).push(f); }
  const rango = f => f.cl.especial ? 2 : f.cl.completa ? 0 : f.cl.conDatos ? 1 : 3;
  for (const lista of Object.values(grupos)) {
    // (Carrera: abandono / doblado también se ordenan por vueltas hechas y tiempo.)
    const porVueltas = r => r === 1 || (r === 2 && esCarrera());
    lista.sort((a, b) => rango(a) - rango(b) || (rango(a) === 0 ? a.cl.tiempo - b.cl.tiempo : porVueltas(rango(a)) ? (b.cl.completas - a.cl.completas) || (a.cl.total + a.cl.penal - b.cl.total - b.cl.penal) : 0) || cmpGrilla(a, b));
    let lider = null, previo = null;
    lista.forEach((f, i) => {
      f.psto = rango(f) <= 2 ? i + 1 : null;
      if (f.cl.completa) {
        if (lider == null) lider = f.cl.tiempo;
        else { f.difPrimero = f.cl.tiempo - lider; f.difAnterior = f.cl.tiempo - previo; }
        previo = f.cl.tiempo;
      }
    });
  }
  return grupos;
}

// ------------------------------------------------------------------
// Dibujo de la hoja
// ------------------------------------------------------------------
const tieneFormatoPropio = () => !!(estado.config && Object.keys(estado.config).length);
function adaptarDefecto(d) {
  if (!d) return {};
  const titulos = [...(d.titulos || [])];
  while (titulos.length < 4) titulos.push('');
  titulos[3] = estado.rally.nombre.toUpperCase();
  return { ...d, titulos, fecha: undefined, hora_publicacion: '' };
}

// Logos que van SIEMPRE, a la derecha (como FIA / FEBAD en la planilla oficial).
const LOGOS_FIJOS = { fia: 'planilla_formato/fia.png', amadesu: 'planilla_formato/amadesu.jpg', febad: 'planilla_formato/febad.jpg' };

// Enlace de Google Drive -> imagen directa (o la URL tal cual si no es de Drive).
function urlImagen(url) {
  const u = String(url || '').trim();
  const id = (u.match(/\/d\/([a-zA-Z0-9_-]{15,})/) || u.match(/[?&]id=([a-zA-Z0-9_-]{15,})/) || [])[1] || (/^[a-zA-Z0-9_-]{25,}$/.test(u) ? u : null);
  return id ? `https://lh3.googleusercontent.com/d/${id}=w800` : u;
}

function cfg() {
  const c = tieneFormatoPropio() ? estado.config : adaptarDefecto(estado.defecto);
  const fecha = estado.rally.fecha_inicio ? new Date(estado.rally.fecha_inicio + 'T12:00:00').toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  return {
    titulos: (c.titulos && c.titulos.length ? c.titulos : ['', '', '', estado.rally.nombre.toUpperCase()]).concat(['', '', '', '']).slice(0, 4),
    fecha: c.fecha ?? (fecha ? `Fecha: ${fecha.charAt(0).toUpperCase() + fecha.slice(1)}` : ''),
    hora: c.hora_publicacion || '',
    logoEvento: estado.rally.imagen_url || '',
    logosExtra: (c.logos_extra || []).filter(Boolean),
    firmas: (c.firmas && c.firmas.length ? c.firmas : [{ nombre: '', cargo: 'COMISIÓN CRONOMETRAJE' }, { nombre: '', cargo: 'DIRECTOR DE PRUEBA' }]),
  };
}

// Distribución del encabezado, en píxeles, calcada de la planilla oficial:
//  - evento: A1 → D5 (262 × 126)
//  - extras: al lado, en la columna E (se reparten en grilla según cuántos sean)
//  - fijos:  a la derecha (FIA y AMADESU arriba, FEBAD abajo)
// Cada caja es el espacio máximo; la imagen se ajusta adentro sin deformarse.
function disenoCabecera(c) {
  const ev = c.logoEvento ? [{ url: c.logoEvento, x: 0, y: 0, w: 262, h: 126 }] : [];
  const n = c.logosExtra.length;
  const cols = n <= 2 ? 1 : n <= 4 ? 2 : n <= 6 ? 3 : 4;
  const filas = Math.max(1, Math.ceil(n / cols));
  const ZW = n <= 2 ? 120 : 230, ZH = 120;
  const extras = c.logosExtra.map((u, i) => ({
    url: urlImagen(u), x: (i % cols) * (ZW / cols), y: Math.floor(i / cols) * (ZH / filas), w: ZW / cols, h: ZH / filas,
  }));
  const fijos = [
    { url: LOGOS_FIJOS.fia, x: 0, y: 0, w: 118, h: 72 },
    { url: LOGOS_FIJOS.amadesu, x: 124, y: 0, w: 118, h: 72 },
    { url: LOGOS_FIJOS.febad, x: 0, y: 78, w: 242, h: 70 },
  ];
  return { ev, extras, fijos, anchoExtras: ZW, altoExtras: ZH };
}

// Zona de logos en pantalla: cada uno en su caja, ajustado sin deformar.
function zonaLogos(cajas, W, H) {
  if (!cajas.length) return '';
  W = W || Math.max(...cajas.map(i => i.x + i.w)); H = H || Math.max(...cajas.map(i => i.y + i.h));
  return `<div class="pl-zona" style="width:${Math.round(W)}px; aspect-ratio:${W} / ${H};">${cajas.map(i => `<img src="${esc(i.url)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" style="left:${(i.x / W * 100).toFixed(2)}%; top:${(i.y / H * 100).toFixed(2)}%; width:${(i.w / W * 100).toFixed(2)}%; height:${(i.h / H * 100).toFixed(2)}%;">`).join('')}</div>`;
}

// "Clasificación": General (suma de todas las etapas), cada etapa o cada PE.
function llenarAlcance() {
  const sel = $('pl-alcance');
  if (!sel) return;
  const valido = estado.alcance === 'general' || estado.etapas.some(e => estado.alcance === 'etapa:' + e.id) || estado.pes.some(p => estado.alcance === 'pe:' + p.id);
  if (!valido) estado.alcance = 'general';
  sel.innerHTML = '<option value="general">Clasificación: General</option>' +
    (estado.etapas.length > 1 ? `<optgroup label="Por etapa">${estado.etapas.map(e => `<option value="etapa:${e.id}">${esc(e.nombre)}</option>`).join('')}</optgroup>` : '') +
    `<optgroup label="Por PE">${estado.pes.map(p => `<option value="pe:${p.id}">PE${p.numero}${p.nombre ? ' · ' + esc(p.nombre) : ''}</option>`).join('')}</optgroup>`;
  sel.value = estado.alcance;
}

// Color de cada etapa (se repiten cada 6) y tono alternado de sus PE.
const colorEtapa = et => 'et' + (Math.max(0, estado.etapas.indexOf(et)) % 6);
const colorPE = (et, pe) => `${colorEtapa(et)} ${et.recorridos.indexOf(pe) % 2 ? 'pe-b' : 'pe-a'}`;

function llenarFiltroClases() {
  // Circuito: no hay "General / etapa / PE"; se elige Clasificación o Carrera
  // y, en la carrera, la manga que se está cargando.
  if (esCircuito()) estado.alcance = 'general';
  $('pl-alcance').hidden = esCircuito();
  $('pl-mangas').hidden = !(esClasif() && estado.esAdmin);
  $('pl-modo').hidden = !esCircuito();
  $('pl-modo').querySelectorAll('button').forEach(b => b.classList.toggle('activo', b.dataset.modo === (esCarrera() ? 'carrera' : 'clasif')));
  $('pl-manga').hidden = !esCarrera();
  if (esCarrera()) {
    const validas = estado.mangas.map(m => m.id).concat(['sin']);
    if (estado.mangaVista && !validas.includes(estado.mangaVista)) estado.mangaVista = '';
    pintarBarraMangas();
  }
  llenarAlcance();
  const clases = ordenarClases([...new Set(estado.inscritos.map(nombreClase))]);
  $('pl-clase').innerHTML = '<option value="">Todas las clases</option>' + clases.map(c => `<option>${esc(c)}</option>`).join('');
  $('pl-clase').value = clases.includes(estado.clase) ? estado.clase : '';
}

// ------------------------------------------------------------------
// Tiempos para revisar: cada PE se compara con lo "normal" de su clase en esa
// misma PE (la mediana, que no se mueve por uno o dos tiempos mal cargados).
// Solo avisa con un color; no bloquea ni cambia nada.
// ------------------------------------------------------------------
const MARGEN = 0.20, MIN_MS = 30000, MAX_MS = 180000;   // 20%, entre 30 s y 3 min
const MARGEN_POCOS = 0.35;                               // clase con menos de 3 autos: contra toda la PE
const VEL_IMPOSIBLE = 160;                               // km/h
const mediana = l => { const a = [...l].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const leerRevisados = () => { try { return new Set(JSON.parse(localStorage.getItem('pl_revisados_v1') || '[]')); } catch (e) { return new Set(); } };
const claveRevisado = (k, ms) => `${k}|${ms}`; // si el tiempo cambia, se vuelve a revisar

function tiemposParaRevisar() {
  const out = new Map();
  const revisados = leerRevisados();
  for (const pe of estado.pes) {
    const porClase = {}, todos = [];
    for (const ins of estado.inscritos) {
      const ms = celdaPE(ins.id, pe).brutoMs;
      if (!ms) continue;
      (porClase[nombreClase(ins)] ||= []).push({ ins, ms });
      todos.push(ms);
    }
    if (!todos.length) continue;
    const normalPE = mediana(todos);
    for (const [cl, lista] of Object.entries(porClase)) {
      const pocos = lista.length < 3;
      const normal = pocos ? normalPE : mediana(lista.map(x => x.ms));
      const lim = Math.min(Math.max(normal * (pocos ? MARGEN_POCOS : MARGEN), MIN_MS), pocos ? MAX_MS * 1.5 : MAX_MS);
      for (const { ins, ms } of lista) {
        const k = clave(ins.id, pe.id);
        if (revisados.has(claveRevisado(k, ms))) continue;
        const vel = pe.km ? pe.km / (ms / 3600000) : 0;
        const pct = Math.round((ms - normal) / normal * 100);
        const ref = pocos ? `en toda la ${nombrePE(pe)}` : `en ${cl}`;
        if (vel > VEL_IMPOSIBLE) out.set(k, { tipo: 'imposible', msg: `Velocidad imposible: ${Math.round(vel)} km/h (${verDuracion(ms)} en ${pe.km} km). Revisá la hora de salida y de paso.` });
        else if (ms < normal - lim) out.set(k, { tipo: 'rapido', msg: `Muy rápido: ${verDuracion(ms)} contra ${verDuracion(normal)} normal ${ref} (${pct}%). ¿Hora mal cargada?` });
        else if (ms > normal + lim) out.set(k, { tipo: 'lento', msg: `Muy lento: ${verDuracion(ms)} contra ${verDuracion(normal)} normal ${ref} (+${pct}%). Puede ser real (problema en la PE) o un error.` });
      }
    }
  }
  return out;
}

function verRevision(insId, recId) {
  const k = clave(insId, recId), a = estado.atipicos?.get(k);
  if (!a) return;
  const ins = estado.inscritos.find(i => i.id === insId), pe = estado.pes.find(p => p.id === recId);
  const ms = celdaPE(insId, pe).brutoMs;
  const d = dialogo(`<h3>${a.tipo === 'lento' ? '🟠' : a.tipo === 'rapido' ? '🟣' : '🔴'} Tiempo para revisar</h3>
    <p><b>#${esc(ins.numero)} ${esc(nombresFila(ins))}</b> · ${esc(nombrePE(pe))}</p>
    <p>${esc(a.msg)}</p>
    <div class="acciones"><button type="button" class="pl-btn" data-cerrar>Cerrar</button>
    <button type="button" class="pl-btn" id="pl-rev-ok" title="Deja de resaltarlo (vuelve si el tiempo cambia)">✓ Está bien</button>
    <button type="button" class="pl-btn primario" id="pl-rev-corregir">Corregir la hora de paso</button></div>`);
  d.querySelector('#pl-rev-ok').onclick = () => {
    const r = leerRevisados(); r.add(claveRevisado(k, ms));
    try { localStorage.setItem('pl_revisados_v1', JSON.stringify([...r])); } catch (e) { }
    d.remove(); dibujar(); toast('Marcado como revisado.');
  };
  d.querySelector('#pl-rev-corregir').onclick = () => {
    d.remove();
    const td = document.querySelector(`tr[data-ins="${insId}"] td.ed[data-r="${recId}"][data-c="p"]`);
    if (td) { seleccionar(td); empezarEdicion(td); }
  };
}
// "⚠ N para revisar": lleva al siguiente, en el orden de la hoja.
function irAlSiguienteParaRevisar() {
  const celdas = [...document.querySelectorAll('.pl-tabla td[data-revisar]')];
  if (!celdas.length) return toast('No hay tiempos para revisar.');
  estado.idxRevisar = ((estado.idxRevisar ?? -1) + 1) % celdas.length;
  const td = celdas[estado.idxRevisar];
  td.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  setTimeout(() => verRevision(td.closest('tr').dataset.ins, td.dataset.r), 350);
}

function dibujar() {
  if (!estado.rally || !estado.pes.length) {
    if (estado.rally) $('pl-marco').innerHTML = esCarrera()
      ? '<div class="pl-vacio">Este circuito todavía no tiene su <b>prueba (carrera)</b> con vueltas. Revisá en el panel: <b>Editar circuito</b> (vueltas y km).</div>'
      : esClasif()
      ? '<div class="pl-vacio">Este circuito todavía no tiene <b>Clasificación</b>. Creala en el panel: <b>Control de Tiempos → Clasificación</b> (vueltas y km) y volvé a abrir la planilla.</div>'
      : '<div class="pl-vacio">Este rally todavía no tiene etapas ni PE cargadas.</div>';
    return;
  }
  const scroll = { x: $('pl-marco').scrollLeft, y: $('pl-marco').scrollTop };
  const c = cfg();
  const grupos = clasificar();
  const kmTotal = estado.pes.reduce((a, p) => a + p.km, 0);
  estado.atipicos = tiemposParaRevisar();
  const nRev = estado.atipicos.size;
  $('pl-revisar').hidden = !nRev;
  $('pl-revisar').textContent = `⚠ ${nRev} ${nRev === 1 ? 'tiempo' : 'tiempos'} para revisar`;

  const clasif = esClasif(), carrera = esCarrera();
  const N = estado.pes.length;
  // Los botones de orden cambian de nombre al cargar una manga.
  const enMangaVista = carrera && !!estado.mangaVista;
  const nombresOrden = enMangaVista ? { resultado: 'Por clase', largada: 'Por salida', numero: 'Por Nº' } : { resultado: 'Por resultado', largada: 'Largada', numero: 'Por Nº' };
  document.querySelectorAll('.pl-orden button').forEach(b => { b.textContent = nombresOrden[b.dataset.orden]; });
  let cab = `<tr>
    <th rowspan="1">Nro</th><th title="Puesto en la clase según: ${esc(nombreAlcance())}">Psto.${estado.alcance !== 'general' ? `<small style="display:block;font-size:10px;">${esc(nombreAlcance())}</small>` : ''}</th><th class="fijo c-num">Nº COCHE</th><th>CLASE</th><th class="fijo c-pil pil">PILOTO / NAVEGANTE</th><th>ASOCIACIÓN</th>`;
  // Colores: cada etapa tiene el suyo y sus PE alternan dos tonos (colorEtapa / colorPE).
  if (clasif) {
    const cc = colorPE(estado.etapas[0], estado.etapas[0].recorridos[0]);
    cab += `<th class="${cc} pe-ini">Hr. Salida</th><th class="${cc}">Hr. Paso</th><th>PENALIZACIÓN</th><th class="gen" title="Hr. Paso − Hr. Salida + penalización">TIEMPO EMPLEADO</th><th>Promedio Velocidad km/h</th><th>DIF. CON ANTERIOR</th><th>DIF. CON PRIMERO</th><th class="c-manga-th" title="${estado.esAdmin ? 'Elegí la manga de cada auto (o usá 🏁 Armar mangas)' : 'Las mangas las arma un administrador'}">MANGA</th></tr>`;
  } else if (carrera) {
    // Como la planilla de circuito: Hr. Salida, y por vuelta Hr. Paso, TIEMPO VUELTA y ACUMULADO.
    const et = estado.etapas[0];
    cab += `<th class="${colorPE(et, estado.pes[0])} pe-ini">Hr. Salida</th>`;
    estado.pes.forEach((pe, idx) => {
      const cc = colorPE(et, pe);
      cab += `<th class="${cc}">Hr. Paso V${pe.vuelta}</th><th class="pe ${cc}">TIEMPO VUELTA ${pe.vuelta}</th>`;
      if (idx > 0) cab += `<th class="etapa ${colorEtapa(et)}">ACUMULADO ${pe.vuelta} VUELTAS</th>`;
    });
    cab += `<th>PENALIZACIÓN</th><th class="gen" title="Suma de las vueltas + penalización">TIEMPO GENERAL</th><th>Promedio Velocidad km/h</th><th>DIF. CON ANTERIOR</th><th>DIF. CON PRIMERO</th><th class="c-manga-th">MANGA</th></tr>`;
  } else {
  for (const et of estado.etapas) {
    for (const pe of et.recorridos) {
      const cc = colorPE(et, pe), t = `title="${esc(et.nombre)} · ${esc(pe.nombre)} · ${pe.km} km"`;
      cab += `<th class="${cc} pe-ini" ${t}>Hr. Salida</th><th class="${cc}" ${t}>Hr. Paso P${pe.numero}</th><th class="pe ${cc} ${estado.alcance === 'pe:' + pe.id ? 'alcance' : ''}" ${t}>PE${pe.numero}</th>`;
    }
    cab += `<th class="etapa ${colorEtapa(et)} ${estado.alcance === 'etapa:' + et.id ? 'alcance' : ''}">${esc(et.nombre)}</th>`;
  }
  cab += `<th>penalización</th><th class="gen">GENERAL</th><th>Promedio Velocidad km/h</th><th>DIF. CON ANTERIOR</th><th>DIF. CON PRIMERO</th></tr>`;
  // Banda de arriba: el nombre de cada etapa con su color, sobre todas sus columnas.
  const banda = `<tr class="banda"><th class="vacia" colspan="6"></th>${estado.etapas.map(et => `<th class="${colorEtapa(et)}" colspan="${et.recorridos.length * 3 + 1}">${esc(et.nombre)}</th>`).join('')}<th class="vacia" colspan="5"></th></tr>`;
  cab = banda + cab;
  }

  const totalCols = clasif ? 14 : carrera ? 3 * N + 12 : 6 + estado.etapas.reduce((a, e) => a + e.recorridos.length * 3 + 1, 0) + 5;
  let cuerpo = '', nro = 0;
  const clases = ordenarClases(Object.keys(grupos)).filter(cl => !estado.clase || cl === estado.clase);
  let secciones;
  const vistaManga = carrera && estado.mangaVista;
  if (vistaManga) {
    // Cargar por manga: solo los autos de esa manga (pueden ser de varias clases).
    //  Por clase: cada clase con su resultado · Por salida: en el orden en que
    //  salen (Hr. Salida) · Por Nº: por número de auto.
    const enManga = f => estado.mangaVista === 'sin' ? !mangaDe(f.ins) : f.ins.manga_id === estado.mangaVista;
    const sal = f => f.porPE[estado.pes[0].id]?.salidaMs ?? Infinity;
    if (estado.orden === 'resultado') secciones = clases.map(cl => grupos[cl].filter(enManga)).filter(l => l.length);
    else {
      const orden = estado.orden === 'numero' ? (a, b) => a.ins.numero - b.ins.numero : (a, b) => sal(a) - sal(b) || cmpLargada(a, b);
      secciones = [clases.flatMap(cl => grupos[cl]).filter(enManga).sort(orden)];
    }
  } else secciones = clases.map(cl => {
    let lista = grupos[cl];
    if (estado.orden === 'numero') lista = [...lista].sort((a, b) => a.ins.numero - b.ins.numero);
    // Largada: el orden que se acomodó en la Planilla de Inscripción (orden_salida).
    else if (estado.orden === 'largada') lista = [...lista].sort(cmpLargada);
    return lista;
  });
  secciones.forEach((lista, ci) => {
    for (const f of lista) {
      const cl = f.clase;
      nro++;
      const i = f.ins;
      const piloto = i.piloto ? `${i.piloto.nombre} ${i.piloto.apellido}`.trim() : 'Sin piloto';
      const nav = i.navegante ? `${i.navegante.nombre} ${i.navegante.apellido}`.trim() : '';
      let tr = `<tr data-ins="${i.id}" data-num="${i.numero}">
        <td class="c-nro">${nro}</td><td class="c-psto">${f.psto ?? ''}</td>
        <td class="fijo c-num">${esc(i.numero)}</td><td class="c-clase">${esc(cl)}</td>
        <td class="fijo c-pil" title="${esc(piloto)}${nav ? ' / ' + esc(nav) : ''}"><span class="nom">${esc(piloto)}</span>${nav ? `<small>${esc(nav)}</small>` : ''}</td>
        <td class="c-asoc">${esc(i.asociacion?.nombre || '')}</td>`;
      if (clasif) { cuerpo += tr + filaClasif(f); continue; }
      if (carrera) { cuerpo += tr + filaCarrera(f); continue; }
      for (const et of estado.etapas) {
        for (const pe of et.recorridos) {
          const p = f.porPE[pe.id];
          const k = clave(i.id, pe.id);
          const marca = estado.guardando.get(k) || (esPendiente(k) ? 'espera' : '');
          const pasoTxt = p.especial ? ESPECIALES[p.especial] : verPaso(p.pasoMs);
          const cc = colorPE(et, pe);
          tr += `<td class="ed salida ${cc} ${marca}" tabindex="-1" data-r="${pe.id}" data-c="s">${verSalida(p.salidaMs)}</td>`;
          tr += `<td class="ed paso ${cc} ${marca} ${p.especial ? 'especial' : ''}" tabindex="-1" data-r="${pe.id}" data-c="p">${pasoTxt}</td>`;
          const at = estado.atipicos.get(k);
          tr += `<td class="c-pe ${cc} ${at ? 'atipico-' + at.tipo : ''}" data-r="${pe.id}" ${at ? `data-revisar="1" title="${esc(at.msg)} — tocá para ver"` : ''}>${verDuracion(p.brutoMs)}</td>`;
        }
        const e = f.etapas[et.id];
        tr += `<td class="c-etapa ${colorEtapa(et)} ${e.completa ? '' : 'parcial'}">${e.alguna ? verTotal(e.ms) : ''}</td>`;
      }
      const genTxt = f.completa ? verTotal(f.general) : f.especial ? ESPECIALES[f.especial] : f.completas ? `Faltan ${estado.pes.length - f.completas} PE` : '';
      tr += `<td class="c-penal" data-penal="${i.id}" title="Ver o agregar penalizaciones">${verPenal(f.penal)}</td>`;
      tr += `<td class="c-gen ${f.completa ? '' : f.especial ? 'especial' : 'parcial'}">${genTxt}</td>`;
      tr += `<td class="c-vel">${f.vel ? f.vel.toFixed(2) : ''}</td>`;
      tr += `<td class="c-dif">${f.difAnterior != null ? '+' + verDuracion(f.difAnterior) : ''}</td>`;
      tr += `<td class="c-dif">${f.difPrimero != null ? '+' + verDuracion(f.difPrimero) : ''}</td></tr>`;
      cuerpo += tr;
    }
    if (ci < secciones.length - 1) cuerpo += `<tr class="sep"><td colspan="${totalCols}"></td></tr>`;
  });

  $('pl-marco').innerHTML = `
    <div class="pl-hoja">
      <div class="pl-cab">
        ${(() => { const dz = disenoCabecera(c); return `
        <div class="pl-cab-logos pl-cab-izq">${zonaLogos(dz.ev, 262, 126)}${zonaLogos(dz.extras, dz.anchoExtras, dz.altoExtras)}</div>
        <div class="pl-cab-titulos">${c.titulos.filter(Boolean).map(t => `<div>${esc(t)}</div>`).join('')}</div>
        <div class="pl-cab-logos der">${zonaLogos(dz.fijos, 242, 148)}</div>`; })()}
      </div>
      <div class="pl-cab-info">
        ${c.fecha ? `<b>${esc(c.fecha)}</b>` : ''}
        <span><i>Hora de Publicación:</i> ${esc(c.hora || '—')}</span>
        ${clasif ? '<span class="pl-titulo-clasif">TIEMPOS CLASIFICACIÓN</span>' : ''}
        ${carrera ? `<span class="pl-titulo-clasif">${vistaManga ? `⏱ CARGA · ${esc(estado.mangaVista === 'sin' ? 'SIN MANGA' : (estado.mangas.find(m => m.id === estado.mangaVista)?.nombre || '').toUpperCase())}` : 'RESULTADOS OFICIALES'}</span>` : ''}
        <span>${clasif || carrera ? 'Kilometraje' : 'Kilometraje total'}: <span class="pl-km">${kmTotal.toFixed(2)}</span>${carrera ? ` <small>(${N} ${N === 1 ? 'vuelta' : 'vueltas'} de ${estado.pes[0].km} km)</small>` : ''}</span>
        ${clasif ? resumenMangas() : ''}
        ${vistaManga ? (() => { const todos = secciones.flat(); return `<span class="pl-mangas-res"><b>${todos.length} autos</b>${[...new Set(todos.map(f => f.clase))].map(x => `<b>${esc(x)}</b>`).join('')}</span>`; })() : ''}
      </div>
      <table class="pl-tabla"><thead>${cab}</thead><tbody>${cuerpo || `<tr><td colspan="${totalCols}" style="padding:30px;">${vistaManga ? 'Esta manga no tiene autos. Las mangas se arman en la planilla de Clasificación (🏁 Armar mangas).' : 'Este rally todavía no tiene pilotos inscritos.'}</td></tr>`}</tbody></table>
      <div class="pl-firmas">${c.firmas.map(fi => `<div class="pl-firma">${fi.img ? `<img src="${esc(urlImagen(fi.img))}" alt="">` : '<div style="height:60px"></div>'}<div class="linea">${esc(fi.nombre || ' ')}</div><b>${esc(fi.cargo || '')}</b></div>`).join('')}</div>
    </div>`;
  $('pl-marco').scrollLeft = scroll.x; $('pl-marco').scrollTop = scroll.y;
  if (estado.activa) {
    const td = celdaDe(estado.activa);
    if (td) { td.classList.add('activa'); marcarCruz(td); }
  }
  estadoBarra();
}

// Fila de la Clasificación de circuito: Hr. Salida · Hr. Paso · penalización ·
// TIEMPO EMPLEADO (paso − salida + penalización) · velocidad · diferencias · manga.
function filaClasif(f) {
  const i = f.ins, pe = estado.pes[0], et = estado.etapas[0];
  const p = f.porPE[pe.id];
  const k = clave(i.id, pe.id);
  const marca = estado.guardando.get(k) || (esPendiente(k) ? 'espera' : '');
  const cc = colorPE(et, et.recorridos[0]);
  const at = estado.atipicos.get(k);
  const genTxt = f.completa ? verDuracion(f.general) : f.especial ? ESPECIALES[f.especial] : '';
  return `<td class="ed salida ${cc} ${marca}" tabindex="-1" data-r="${pe.id}" data-c="s">${verSalida(p.salidaMs)}</td>`
    + `<td class="ed paso ${cc} ${marca} ${p.especial ? 'especial' : ''}" tabindex="-1" data-r="${pe.id}" data-c="p">${p.especial ? ESPECIALES[p.especial] : verPaso(p.pasoMs)}</td>`
    + `<td class="c-penal" data-penal="${i.id}" title="Ver o agregar penalizaciones">${verPenal(f.penal)}</td>`
    + `<td class="c-gen ${f.completa ? '' : f.especial ? 'especial' : 'parcial'} ${at ? 'atipico-' + at.tipo : ''}" data-r="${pe.id}" ${at ? `data-revisar="1" title="${esc(at.msg)} — tocá para ver"` : ''}>${genTxt}</td>`
    + `<td class="c-vel">${f.vel ? f.vel.toFixed(2) : ''}</td>`
    + `<td class="c-dif">${f.difAnterior != null ? '+' + verDuracion(f.difAnterior) : ''}</td>`
    + `<td class="c-dif">${f.difPrimero != null ? '+' + verDuracion(f.difPrimero) : ''}</td>`
    + celdaManga(i) + '</tr>';
}

// Carrera: barra con TODAS (resultados por clase) y un botón por manga para cargar.
function pintarBarraMangas() {
  const n = id => estado.inscritos.filter(i => id === 'sin' ? !mangaDe(i) : i.manga_id === id).length;
  const sin = n('sin');
  const boton = (id, txt, extra = '') => `<button type="button" data-manga-ver="${id}" class="${(estado.mangaVista || '') === id ? 'activo' : ''} ${extra}">${txt}</button>`;
  $('pl-manga').innerHTML = `<span class="pl-mb-tit">Ver:</span>`
    + boton('', '🏆 RESULTADOS (todas las mangas)', 'todas')
    + estado.mangas.map(m => boton(m.id, `⏱ ${esc(m.nombre)} <small>${n(m.id)}</small>`, colorManga(m))).join('')
    + (sin ? boton('sin', `⏱ Sin manga <small>${sin}</small>`) : '')
    + (!estado.mangas.length ? '<span class="pl-mb-tit">Este circuito no tiene mangas (se definen en Editar circuito y se arman en la Clasificación).</span>' : '');
}

// Fila de la carrera de circuito: Hr. Salida · por vuelta Hr. Paso, TIEMPO
// VUELTA y ACUMULADO · penalización · TIEMPO GENERAL · velocidad · difs · manga.
function filaCarrera(f) {
  const i = f.ins, et = estado.etapas[0], N = estado.pes.length;
  let html = '', acum = 0, acumOk = true;
  estado.pes.forEach((pe, idx) => {
    const p = f.porPE[pe.id], k = clave(i.id, pe.id);
    const marca = estado.guardando.get(k) || (esPendiente(k) ? 'espera' : '');
    const cc = colorPE(et, pe);
    if (idx === 0) html += `<td class="ed salida ${cc} ${marca}" tabindex="-1" data-r="${pe.id}" data-c="s">${verSalida(p.salidaMs)}</td>`;
    html += `<td class="ed paso ${cc} ${marca} ${p.especial ? 'especial' : ''}" tabindex="-1" data-r="${pe.id}" data-c="p">${p.especial ? ESPECIALES[p.especial] : verPaso(p.pasoMs)}</td>`;
    const at = estado.atipicos.get(k);
    html += `<td class="c-pe ${cc} ${at ? 'atipico-' + at.tipo : ''}" data-r="${pe.id}" ${at ? `data-revisar="1" title="${esc(at.msg)} — tocá para ver"` : ''}>${verDuracion(p.brutoMs)}</td>`;
    if (p.brutoMs && acumOk) acum += p.brutoMs; else acumOk = false;
    if (idx > 0) html += `<td class="c-etapa ${colorEtapa(et)}">${acumOk ? verDuracion(acum) : ''}</td>`;
  });
  const genTxt = f.completa ? verTotal(f.general)
    : f.especial ? ESPECIALES[f.especial] + (f.completas ? ` (${f.completas}/${N})` : '')
    : f.completas ? `${f.completas}/${N} vueltas` : '';
  const m = mangaDe(i);
  return html
    + `<td class="c-penal" data-penal="${i.id}" title="Ver o agregar penalizaciones">${verPenal(f.penal)}</td>`
    + `<td class="c-gen ${f.completa ? '' : f.especial ? 'especial' : 'parcial'}">${genTxt}</td>`
    + `<td class="c-vel">${f.completa && f.vel ? f.vel.toFixed(2) : ''}</td>`
    + `<td class="c-dif">${f.difAnterior != null ? '+' + verDuracion(f.difAnterior) : ''}</td>`
    + `<td class="c-dif">${f.difPrimero != null ? '+' + verDuracion(f.difPrimero) : ''}</td>`
    + `<td class="c-manga ${colorManga(m)}">${esc(m?.nombre || '—')}</td></tr>`;
}

// ------------------------------------------------------------------
// Mangas (circuito): se arman desde la Clasificación. Cada auto se pasa a una
// manga con su selector, o con "🏁 Armar mangas" por clase (los N más rápidos
// a una manga y el resto a otra). Se guarda en la inscripción (manga_id).
// ------------------------------------------------------------------
const colorManga = m => m ? 'mg' + ((Math.max(1, m.numero) - 1) % 6) : '';
function celdaManga(ins) {
  const m = mangaDe(ins);
  if (!estado.esAdmin || !estado.mangas.length) return `<td class="c-manga ${colorManga(m)}">${esc(m?.nombre || (estado.mangas.length ? '—' : ''))}</td>`;
  return `<td class="c-manga ${colorManga(m)}"><select data-manga="${ins.id}" aria-label="Manga del #${esc(ins.numero)}">
    <option value="">—</option>${estado.mangas.map(x => `<option value="${x.id}" ${m?.id === x.id ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select></td>`;
}
function resumenMangas() {
  if (!estado.mangas.length) return estado.esAdmin ? '<span class="pl-mangas-res">Sin mangas: definí cuántas en <b>Editar circuito</b>.</span>' : '';
  const n = id => estado.inscritos.filter(i => i.manga_id === id).length;
  const sin = estado.inscritos.filter(i => !mangaDe(i)).length;
  return `<span class="pl-mangas-res">${estado.mangas.map(m => `<b class="${colorManga(m)}">${esc(m.nombre)}: ${n(m.id)}</b>`).join('')}${sin ? `<b class="sin">Sin manga: ${sin}</b>` : ''}</span>`;
}
async function asignarMangas(ids, mangaId) {
  if (!ids.length) return true;
  if (!enLinea()) { toast('Para asignar mangas hace falta internet.', true); return false; }
  const { data, error } = await db().from('inscripciones').update({ manga_id: mangaId || null }).in('id', ids).select('id');
  if (error || !data?.length) { toast('No se pudo guardar la manga: ' + (error?.message || 'sin permiso o sin sesión'), true); return false; }
  for (const i of estado.inscritos) if (ids.includes(i.id)) i.manga_id = mangaId || null;
  guardarCopiaLocal();
  return true;
}
function abrirArmarMangas() {
  if (!estado.mangas.length) return toast('Este circuito no tiene mangas: definí cuántas en el panel (Editar circuito → Mangas).', true);
  const grupos = clasificar('general');
  const clases = ordenarClases(Object.keys(grupos));
  if (!clases.length) return toast('Todavía no hay inscritos.', true);
  let cl = estado.clase && clases.includes(estado.clase) ? estado.clase : clases[0];
  const opciones = sel => estado.mangas.map(m => `<option value="${m.id}" ${m.id === sel ? 'selected' : ''}>${esc(m.nombre)}</option>`).join('');
  const d = dialogo(`<h3>🏁 Armar mangas</h3>
    <p>Cada clase sale ordenada por la Clasificación (el más rápido arriba). Elegí cuántos van a la primera manga y el resto pasa a la otra; después podés cambiar cualquier auto con su selector en la planilla.</p>
    <label>Clase</label><select id="pl-am-clase">${clases.map(c => `<option ${c === cl ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <div class="fila pl-am-reglas">
      <div><label>Los primeros</label><input type="number" id="pl-am-n" min="0"></div>
      <div><label>van a</label><select id="pl-am-a">${opciones(estado.mangas[0].id)}</select></div>
      <div><label>y el resto a</label><select id="pl-am-b"><option value="">— (sin manga)</option>${opciones(estado.mangas[1]?.id)}</select></div>
    </div>
    <ol class="pl-am-lista" id="pl-am-lista"></ol>
    <div class="acciones"><button type="button" class="pl-btn" data-cerrar>Cerrar</button>
      <button type="button" class="pl-btn primario" id="pl-am-ok">Aplicar a esta clase</button></div>`);
  d.querySelector('.pl-dialogo').style.width = 'min(760px, 100%)';
  const $d = q => d.querySelector(q);
  const pintar = (nuevaClase) => {
    if (nuevaClase) $d('#pl-am-n').value = Math.ceil(grupos[cl].length / 2);
    const n = Math.max(0, parseInt($d('#pl-am-n').value, 10) || 0);
    const a = estado.mangas.find(m => m.id === $d('#pl-am-a').value), b = estado.mangas.find(m => m.id === $d('#pl-am-b').value);
    $d('#pl-am-lista').innerHTML = grupos[cl].map((f, k) => {
      const dest = k < n ? a : b;
      return `<li class="${k === n - 1 ? 'corte' : ''}"><b>${f.psto ?? '–'}</b><span>#${esc(f.ins.numero)} ${esc(nombresFila(f.ins))}</span><em>${f.cl.completa ? verDuracion(f.cl.tiempo) : f.cl.especial ? ESPECIALES[f.cl.especial] : 'sin tiempo'}</em><i class="${colorManga(dest)}">${esc(dest?.nombre || '—')}</i></li>`;
    }).join('');
  };
  pintar(true);
  $d('#pl-am-clase').onchange = () => { cl = $d('#pl-am-clase').value; pintar(true); };
  ['#pl-am-n', '#pl-am-a', '#pl-am-b'].forEach(q => $d(q).addEventListener('input', () => pintar()));
  $d('#pl-am-ok').onclick = async () => {
    const n = Math.max(0, parseInt($d('#pl-am-n').value, 10) || 0);
    const lista = grupos[cl].map(f => f.ins.id);
    const btn = $d('#pl-am-ok'); btn.disabled = true;
    const ok = await asignarMangas(lista.slice(0, n), $d('#pl-am-a').value) && await asignarMangas(lista.slice(n), $d('#pl-am-b').value);
    btn.disabled = false;
    if (!ok) return;
    dibujar();
    toast(`${cl}: mangas guardadas.`);
  };
}

// ------------------------------------------------------------------
// Edición tipo Excel
// ------------------------------------------------------------------
const idCelda = td => ({ ins: td.closest('tr').dataset.ins, rec: td.dataset.r, campo: td.dataset.c });
const celdaDe = a => document.querySelector(`tr[data-ins="${a.ins}"] td.ed[data-r="${a.rec}"][data-c="${a.campo}"]`);

function marcarCruz(td) {
  document.querySelectorAll('.pl-tabla .fila-activa').forEach(x => x.classList.remove('fila-activa'));
  document.querySelectorAll('.pl-tabla .col-activa').forEach(x => x.classList.remove('col-activa'));
  if (!td) return;
  const tr = td.closest('tr'), idx = td.cellIndex;
  tr.classList.add('fila-activa');
  document.querySelectorAll('.pl-tabla tbody tr[data-ins]').forEach(f => f.cells[idx]?.classList.add('col-activa'));
  document.querySelector('.pl-tabla thead tr:last-child')?.cells[idx]?.classList.add('col-activa');
}

function seleccionar(td, enfocar = true) {
  document.querySelectorAll('td.ed.activa').forEach(x => x.classList.remove('activa'));
  if (!td) { estado.activa = null; marcarCruz(null); return; }
  td.classList.add('activa');
  marcarCruz(td);
  estado.activa = idCelda(td);
  if (enfocar) td.focus({ preventScroll: true });
  td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function mover(td, dx, dy) {
  if (!td || !td.isConnected) td = estado.activa && celdaDe(estado.activa);
  if (!td) return;
  const filas = [...document.querySelectorAll('.pl-tabla tbody tr[data-ins]')];
  const fila = td.closest('tr');
  const celdas = [...fila.querySelectorAll('td.ed')];
  let col = celdas.indexOf(td), fi = filas.indexOf(fila);
  if (dx) {
    col += dx;
    if (col >= celdas.length) { col = 0; fi = Math.min(filas.length - 1, fi + 1); }
    if (col < 0) { fi = Math.max(0, fi - 1); col = filas[fi].querySelectorAll('td.ed').length - 1; }
  }
  if (dy) fi = Math.max(0, Math.min(filas.length - 1, fi + dy));
  const destino = filas[fi]?.querySelectorAll('td.ed')[col];
  if (destino) seleccionar(destino);
}

function empezarEdicion(td, inicial) {
  if (estado.editando) return;
  seleccionar(td);
  const a = idCelda(td);
  estado.editando = clave(a.ins, a.rec);
  const valor = inicial ?? (td.classList.contains('especial') ? (td.textContent === 'ABANDONO' ? 'AB' : 'NL') : td.textContent.trim());
  td.dataset.antes = td.textContent;
  td.innerHTML = `<input type="text" autocomplete="off" spellcheck="false" ${tactil ? 'inputmode="decimal"' : ''} value="${esc(valor)}">`;
  const inp = td.querySelector('input');
  inp.focus();
  if (inicial == null) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
  if (tactil) $('pl-teclas').hidden = false;
  inp.addEventListener('keydown', e => {
    // La tecla no sigue hacia la hoja (si no, Enter guardaría y además volvería a abrir la celda).
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); confirmar(td, inp.value).then(ok => ok && mover(td, 0, 1)); }
    else if (e.key === 'Tab') { e.preventDefault(); confirmar(td, inp.value).then(ok => ok && mover(td, e.shiftKey ? -1 : 1, 0)); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelar(td); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !tactil) { e.preventDefault(); confirmar(td, inp.value).then(ok => ok && mover(td, 0, e.key === 'ArrowDown' ? 1 : -1)); }
  });
  inp.addEventListener('blur', () => setTimeout(() => { if (td.isConnected && td.querySelector('input') === inp && !estado.usandoTeclas) confirmar(td, inp.value); }, 120));
}

function cancelar(td) {
  td.textContent = td.dataset.antes || '';
  estado.editando = null;
  $('pl-teclas').hidden = true;
  seleccionar(td);
}

// Valida lo escrito, actualiza la hoja al instante y guarda en segundo plano.
async function confirmar(td, texto, especialForzado) {
  if (!td.querySelector('input') && especialForzado === undefined) return true;
  const a = idCelda(td);
  const k = clave(a.ins, a.rec);
  const r = especialForzado === 'borrar' ? { vacio: true } : especialForzado ? { especial: especialForzado } : leerHora(texto, a.campo === 's');
  if (r.error) {
    toast(a.campo === 's' ? 'Hora de salida inválida. Ej: 0801 o 08:01' : 'Hora de paso inválida. Ej: 080527 o 08:05:27.7', true);
    td.querySelector('input')?.focus();
    return false;
  }
  const t = { ...(estado.tiempos.get(k) || {}) };
  if (r.especial) { t.estado = r.especial; if (a.campo === 'p') t.pasoMs = null; }
  else if (r.vacio) {
    if (a.campo === 's') t.salidaMs = null; else { t.pasoMs = null; t.brutoSinHoras = false; }
    if (ESPECIALES[t.estado] && a.campo === 'p') t.estado = null;
  } else {
    if (a.campo === 's') t.salidaMs = r.ms; else { t.pasoMs = r.ms; t.brutoSinHoras = false; }
    if (ESPECIALES[t.estado]) t.estado = null;
  }
  const xv = vueltaDe(a.rec);
  const salidaRef = xv && xv.v > 1 ? (estado.tiempos.get(clave(a.ins, `${xv.rec}#${xv.v - 1}`))?.pasoMs ?? null) : t.salidaMs;
  if (salidaRef != null && t.pasoMs != null && t.pasoMs <= salidaRef) {
    toast(xv && xv.v > 1 ? `El paso de la vuelta ${xv.v} tiene que ser mayor que el de la vuelta ${xv.v - 1}.` : 'La hora de paso tiene que ser mayor que la de salida.', true);
    td.querySelector('input')?.focus();
    return false;
  }
  estado.tiempos.set(k, t);
  anotarPendiente(k);
  estado.editando = null;
  $('pl-teclas').hidden = true;
  dibujar();
  guardarCopiaLocal();
  guardar(a.ins, a.rec);
  // Carrera: cambió un paso -> también cambia el tiempo de la vuelta siguiente.
  if (xv && a.campo === 'p') {
    const sig = `${xv.rec}#${xv.v + 1}`, ks = clave(a.ins, sig);
    if (estado.tiempos.has(ks) && estado.pes.some(p => p.id === sig)) { anotarPendiente(ks); guardar(a.ins, sig); }
  }
  return true;
}

const cadenas = new Map();
function guardar(insId, recId) {
  const k = clave(insId, recId);
  const anterior = cadenas.get(k) || Promise.resolve();
  const p = anterior.then(() => guardarAhora(insId, recId)).catch(() => false);
  cadenas.set(k, p);
  return p;
}

async function guardarAhora(insId, recId) {
  const k = clave(insId, recId);
  const t = estado.tiempos.get(k);
  if (!t) return;
  const tsPend = leerPend()[clavePend(k)]?.ts ?? Date.now();
  if (!enLinea()) { estado.guardando.set(k, 'espera'); marcar(k, 'espera'); estadoBarra(); return false; }
  const pe = estado.pes.find(p => p.id === recId);
  const especial = ESPECIALES[t.estado] ? t.estado : null;
  const c = celdaPE(insId, pe);
  const bruto = especial ? null : c.brutoMs;
  const pen = penalPE(insId, recId);
  const vacia = t.salidaMs == null && t.pasoMs == null && !especial && !t.brutoSinHoras;
  if (!t.id && !t.enPlanilla && vacia) { estado.tiempos.delete(k); quitarPendiente(k, tsPend); return true; }
  const datos = {
    hora_salida: c.salidaMs != null ? isoDesdeMs(c.salidaMs) : null,
    hora_llegada: !especial && t.pasoMs != null ? isoDesdeMs(t.pasoMs) : null,
    tiempo_bruto: bruto != null ? intervalo(bruto) : null,
    tiempo_penalizacion: intervalo(pen),
    tiempo_neto: bruto != null ? intervalo(bruto + pen) : null,
    velocidad_promedio_kmh: bruto ? Number((pe.km / ((bruto + pen) / 3600000)).toFixed(2)) : 0,
    estado: especial || (bruto != null ? 'valido' : 'pendiente'),
  };
  estado.guardando.set(k, 'guardando'); marcar(k, 'guardando'); estadoBarra();
  const xv = vueltaDe(recId);
  if (xv) {
    // Carrera: una fila de rally.tiempos por vuelta (la misma que usa el Control de Tiempos).
    try {
      const { data, error } = await db().from('tiempos')
        .upsert({ ...datos, inscripcion_id: insId, recorrido_id: xv.rec, vuelta: xv.v, deleted_at: null }, { onConflict: 'inscripcion_id,recorrido_id,vuelta' })
        .select('id');
      if (error) throw error;
      if (!data || !data.length) { const { data: ss } = await supabase.auth.getSession(); throw new Error(ss?.session ? 'No se pudo guardar la vuelta.' : 'sin sesión'); }
      t.id = data[0].id; t.brutoMs = bruto;
      estado.guardando.delete(k); quitarPendiente(k, tsPend);
      estado.ultimoGuardado = new Date().toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      marcar(k, 'ok'); estadoBarra();
      return true;
    } catch (e) { return falloAlGuardar(e, k, insId, recId); }
  }
  try {
    // Una corrección que no tocó ninguna fila NO es un "guardado": sin sesión
    // el servidor la ignora en silencio (o la fila fue borrada desde otro lado).
    const sinFilas = async () => {
      const { data: s } = await supabase.auth.getSession();
      return new Error(s?.session ? 'Ese tiempo ya no existe en el servidor (lo borraron desde otro lado). Recargá la planilla.' : 'sin sesión');
    };
    // 1) Los tiempos propios de la planilla (lo que la planilla muestra).
    if (estado.tablaPropia !== false) {
      const { data: fp, error: ep } = await db().from('planilla_tiempos')
        .upsert({ inscripcion_id: insId, recorrido_id: recId, hora_salida: datos.hora_salida, hora_llegada: datos.hora_llegada, tiempo_bruto: datos.tiempo_bruto, estado: datos.estado }, { onConflict: 'inscripcion_id,recorrido_id' })
        .select('inscripcion_id');
      if (ep && esTablaFaltante(ep)) estado.tablaPropia = false;
      else if (ep) throw ep;
      else if (!fp || !fp.length) throw await sinFilas();
      else t.enPlanilla = true;
    }
    // 2) La página: lo de la planilla REEMPLAZA el tiempo de ese auto en esa PE.
    let hecho = false;
    if (t.id) {
      const { data: filas, error } = await db().from('tiempos').update(datos).eq('id', t.id).is('deleted_at', null).select('id');
      if (error) throw error;
      hecho = !!(filas && filas.length);
      if (!hecho) { const { data: s } = await supabase.auth.getSession(); if (!s?.session) throw new Error('sin sesión'); t.id = null; }
    }
    if (!hecho && vacia) {
      // Celda borrada en la planilla: si la página tiene un tiempo de ese auto en esa PE, también se borra.
      const { data: ex } = await db().from('tiempos').select('id').eq('inscripcion_id', insId).eq('recorrido_id', recId).eq('vuelta', 1).is('deleted_at', null).maybeSingle();
      if (ex) { const { error: e3 } = await db().from('tiempos').update(datos).eq('id', ex.id); if (e3) throw e3; t.id = ex.id; }
    } else if (!hecho) {
      const { data, error } = await db().from('tiempos').insert({ ...datos, inscripcion_id: insId, recorrido_id: recId, vuelta: 1 }).select('id').single();
      if (error && error.code === '23505') {
        // Otro operador cargó este mismo auto/PE recién: se actualiza esa fila.
        const { data: ex } = await db().from('tiempos').select('id').eq('inscripcion_id', insId).eq('recorrido_id', recId).eq('vuelta', 1).is('deleted_at', null).maybeSingle();
        if (!ex) throw error;
        const { data: f2, error: e2 } = await db().from('tiempos').update(datos).eq('id', ex.id).select('id');
        if (e2) throw e2;
        if (!f2 || !f2.length) throw await sinFilas();
        t.id = ex.id;
      } else if (error) throw error;
      else t.id = data.id;
    }
    t.brutoMs = bruto;
    estado.guardando.delete(k);
    quitarPendiente(k, tsPend);
    estado.ultimoGuardado = new Date().toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    marcar(k, 'ok');
    estadoBarra();
    return true;
  } catch (e) {
    return falloAlGuardar(e, k, insId, recId);
  }
}

async function falloAlGuardar(e, k, insId, recId) {
  {
    if (esErrorDeRed(e)) {
      // Sin internet: el cambio queda guardado en el equipo y se sube después.
      estado.sinConexion = true;
      estado.guardando.set(k, 'espera');
      marcar(k, 'espera');
    } else if (esErrorDeSesion(e)) {
      // La sesión venció (pasa al abrir sin internet y volver después): se
      // renueva sola y se reintenta; si no se puede, se pide iniciar sesión.
      // El cambio sigue guardado en el equipo, no se pierde.
      if (!reintentoSesion && await renovarSesion()) { reintentoSesion = true; const ok = await guardarAhora(insId, recId); reintentoSesion = false; return ok; }
      // Con la sesión vigente igual lo rechazó: es un permiso, no la sesión -> se avisa en rojo.
      const { data: ss } = await supabase.auth.getSession().catch(() => ({ data: null }));
      if (ss?.session && reintentoSesion) {
        estado.guardando.set(k, 'error');
        marcar(k, 'error', e.message);
        toast('No se pudo guardar (permiso): ' + (e.message || e) + '. No llegó a la página pública.', true);
      } else {
        estado.sinSesion = true;
        estado.guardando.set(k, 'espera');
        marcar(k, 'espera');
      }
    } else {
      estado.guardando.set(k, 'error');
      marcar(k, 'error', e.message);
      toast('No se pudo guardar: ' + (e.message || e), true);
    }
  }
  estadoBarra();
  return false;
}

function marcar(k, tipo, msg) {
  const [ins, rec] = k.split('|');
  document.querySelectorAll(`tr[data-ins="${ins}"] td.ed[data-r="${rec}"]`).forEach(td => {
    td.classList.remove('guardando', 'error', 'ok');
    void td.offsetWidth;
    td.classList.add(tipo);
    td.title = tipo === 'error' ? 'No se guardó: ' + (msg || '') + ' — tocá para reintentar' : tipo === 'espera' ? 'Guardado en este equipo: se sube solo cuando vuelva internet' : '';
  });
}

// ------------------------------------------------------------------
// Penalizaciones (las mismas del Control de Tiempos: por PE, con motivo)
// ------------------------------------------------------------------
function dialogo(html) {
  const f = document.createElement('div');
  f.className = 'pl-dialogo-fondo';
  f.innerHTML = `<div class="pl-dialogo" role="dialog" aria-modal="true">${html}</div>`;
  f.addEventListener('click', e => { if (e.target === f || e.target.closest('[data-cerrar]')) f.remove(); });
  document.body.appendChild(f);
  return f;
}

function abrirPenales(insId) {
  if (!enLinea()) return toast('Para cargar penalizaciones hace falta internet.', true);
  const ins = estado.inscritos.find(i => i.id === insId);
  // Carrera: la penalización es de toda la carrera (no de una vuelta).
  const pesPen = esCarrera() ? [{ id: estado.pes[0].realId, numero: '', nombre: 'Carrera', carrera: true }] : estado.pes;
  const etiqueta = pe => pe.carrera ? 'Carrera' : `PE${pe.numero}`;
  const pinta = () => {
    const items = pesPen.flatMap(pe => (estado.penales.get(clave(insId, pe.id)) || []).map(p => ({ ...p, pe })));
    return items.length ? `<ul class="pl-lista-penal">${items.map(p => `<li><span><b>+${verPenal(p.ms)}</b> · ${etiqueta(p.pe)} · ${esc(p.motivo)}</span><button type="button" class="pl-btn" data-quitar="${p.id}" data-rec="${p.pe.id}">Quitar</button></li>`).join('')}</ul>` : '<p>Sin penalizaciones.</p>';
  };
  const d = dialogo(`
    <h3>Penalizaciones · #${esc(ins.numero)}</h3>
    <p>${esc(ins.piloto ? ins.piloto.nombre + ' ' + ins.piloto.apellido : '')}</p>
    <div id="pl-pen-lista">${pinta()}</div>
    <div class="grupo"><b>Agregar penalización</b>
      <label>${esCarrera() ? 'Prueba' : 'PE'}</label><select id="pl-pen-pe">${pesPen.map(pe => `<option value="${pe.id}">${pe.carrera ? 'Carrera (toda la prueba)' : `PE${pe.numero} · ${esc(pe.nombre)}`}</option>`).join('')}</select>
      <div class="fila"><div><label>Minutos</label><input type="number" id="pl-pen-mm" min="0" value="0"></div><div><label>Segundos</label><input type="number" id="pl-pen-ss" min="0" max="59" value="0"></div></div>
      <label>Motivo *</label><input type="text" id="pl-pen-motivo" placeholder="Ej: Adelanto en control horario">
    </div>
    <div class="acciones"><button type="button" class="pl-btn" data-cerrar>Cerrar</button><button type="button" class="pl-btn primario" id="pl-pen-add">Aplicar</button></div>`);
  const recalcular = async recId => {
    if (esCarrera()) recId = `${recId}#1`;
    await traerTiemposYPenales(false);
    const tp = estado.tiempos.get(clave(insId, recId));
    if (tp?.id || tp?.enPlanilla) await guardar(insId, recId);
    d.querySelector('#pl-pen-lista').innerHTML = pinta();
    dibujar();
  };
  d.querySelector('#pl-pen-add').onclick = async () => {
    const seg = (parseInt(d.querySelector('#pl-pen-mm').value, 10) || 0) * 60 + (parseInt(d.querySelector('#pl-pen-ss').value, 10) || 0);
    const motivo = d.querySelector('#pl-pen-motivo').value.trim();
    const recId = d.querySelector('#pl-pen-pe').value;
    if (seg <= 0) return toast('Poné minutos y/o segundos.', true);
    if (!motivo) return toast('Escribí el motivo.', true);
    const { error } = await db().from('penalizaciones').insert({ inscripcion_id: insId, recorrido_id: recId, tipo: 'tiempo', tiempo_penalizacion: `${seg} seconds`, motivo });
    if (error) return toast('No se pudo aplicar: ' + error.message, true);
    toast('Penalización aplicada.');
    d.querySelector('#pl-pen-motivo').value = '';
    await recalcular(recId);
  };
  d.addEventListener('click', async e => {
    const b = e.target.closest('[data-quitar]');
    if (!b) return;
    const { error } = await db().from('penalizaciones').update({ deleted_at: new Date().toISOString() }).eq('id', b.dataset.quitar);
    if (error) return toast('No se pudo quitar: ' + error.message, true);
    toast('Penalización quitada.');
    await recalcular(b.dataset.rec);
  });
}

// ------------------------------------------------------------------
// Encabezado, logos y firmas (solo administradores)
// ------------------------------------------------------------------
async function subirImagen(archivo, extension) {
  const ext = (extension || archivo.name?.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
  const ruta = `planillas/${estado.rally.id}/${crypto.randomUUID ? crypto.randomUUID() : Date.now()}.${ext}`;
  const tipo = archivo.type || (ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`);
  const { error } = await supabase.storage.from('logo-sitio').upload(ruta, archivo, { upsert: false, contentType: tipo });
  if (error) throw error;
  return supabase.storage.from('logo-sitio').getPublicUrl(ruta).data.publicUrl;
}

function abrirConfig() {
  const c = cfg();
  const borrador = JSON.parse(JSON.stringify({ titulos: c.titulos, fecha: c.fecha, hora_publicacion: c.hora, logos_extra: c.logosExtra, firmas: c.firmas.concat([{}, {}]).slice(0, 2) }));
  const miniatura = (u, quitar) => `<span><img src="${esc(urlImagen(u))}" alt="" onerror="this.outerHTML='<em>no se ve: ¿es público?</em>'">${quitar ? `<button type="button" ${quitar}>✕</button>` : ''}</span>`;
  const d = dialogo(`
    <h3>Encabezado y firmas</h3>
    <p>Así sale arriba y abajo de la planilla, en pantalla y en el Excel.</p>
    <div class="pl-formato-ok" style="margin-top:0;">${tieneFormatoPropio()
      ? '<span>Este rally tiene un <b>formato propio</b>.</span>'
      : '<span>Este rally usa el <b>formato por defecto</b>. El nombre y la fecha se ponen solos.</span>'}</div>

    <div class="grupo"><b>Logo del evento (izquierda)</b>
      <p style="margin:6px 0;">Es la <b>imagen principal del rally</b> (la que se sube al crear o editar el rally).</p>
      <div class="pl-img-prev">${c.logoEvento ? miniatura(c.logoEvento) : '<em>Este rally no tiene imagen principal todavía.</em>'}</div>
    </div>
    <div class="grupo"><b>Logos fijos (derecha, siempre)</b>
      <div class="pl-img-prev">${Object.values(LOGOS_FIJOS).map(u => miniatura(u)).join('')}</div>
    </div>
    <div class="grupo"><b>Logos extra (auspiciantes, clubes)</b>
      <p style="margin:6px 0;">Pegá el enlace de <b>Google Drive</b> de cada logo (compartido como "Cualquier persona con el enlace"). Se acomodan solos al lado del logo del evento según cuántos sean.</p>
      <div id="pl-c-extras"></div>
      <div class="fila" style="margin-top:8px;"><input type="text" id="pl-c-extra-url" placeholder="https://drive.google.com/file/d/..."><button type="button" class="pl-btn" id="pl-c-extra-add" style="flex:0 0 auto;">+ Agregar</button></div>
      <label>o subí la imagen</label><input type="file" accept="image/*" id="pl-c-extra-f">
    </div>

    ${[0, 1, 2, 3].map(i => `<label>Título ${i + 1}${i === 3 ? ' (nombre del rally)' : ''}</label><input type="text" data-titulo="${i}" value="${esc(borrador.titulos[i] || '')}">`).join('')}
    <div class="fila"><div><label>Fecha (texto)</label><input type="text" id="pl-c-fecha" value="${esc(borrador.fecha || '')}"></div>
    <div><label>Hora de publicación</label><input type="text" id="pl-c-hora" placeholder="22:00" value="${esc(borrador.hora_publicacion || '')}"></div></div>
    ${[0, 1].map(i => `<div class="grupo"><b>Firma ${i + 1}</b>
      <div class="fila"><div><label>Nombre</label><input type="text" data-firma="${i}" data-k="nombre" value="${esc(borrador.firmas[i].nombre || '')}" placeholder="Sr. ..."></div>
      <div><label>Cargo</label><input type="text" data-firma="${i}" data-k="cargo" value="${esc(borrador.firmas[i].cargo || '')}"></div></div>
      <label>Imagen de la firma (opcional)</label><div class="pl-img-prev" id="pl-c-f${i}"></div><input type="file" accept="image/*" data-firma-img="${i}"></div>`).join('')}
    <p style="margin-top:12px;">Las imágenes subidas se guardan con un enlace imposible de adivinar. Si preferís, dejá la firma sin imagen y firmá a mano al imprimir.</p>
    <div class="acciones">
      <button type="button" class="pl-btn" data-cerrar>Cancelar</button>
      ${tieneFormatoPropio() ? '<button type="button" class="pl-btn" id="pl-c-volver">Volver al formato por defecto</button>' : ''}
      <button type="button" class="pl-btn" id="pl-c-defecto" title="Lo usan todos los rallies que no tengan formato propio">Guardar como formato por defecto</button>
      <button type="button" class="pl-btn primario" id="pl-c-guardar">Guardar solo para este rally</button>
    </div>`);
  const refrescar = () => {
    d.querySelector('#pl-c-extras').innerHTML = borrador.logos_extra.length
      ? `<div class="pl-img-prev">${borrador.logos_extra.map((u, i) => miniatura(u, `data-quitar-extra="${i}"`)).join('')}</div>`
      : '<em>Sin logos extra.</em>';
    [0, 1].forEach(i => { d.querySelector('#pl-c-f' + i).innerHTML = borrador.firmas[i].img ? miniatura(borrador.firmas[i].img, `data-quitar-firma="${i}"`) : ''; });
  };
  refrescar();
  const subir = async (input, alListo) => {
    const f = input.files[0]; if (!f) return;
    input.disabled = true;
    try { alListo(await subirImagen(f)); refrescar(); } catch (e) { toast('No se pudo subir la imagen: ' + e.message, true); }
    input.disabled = false; input.value = '';
  };
  d.querySelector('#pl-c-extra-add').onclick = () => {
    const inp = d.querySelector('#pl-c-extra-url'), v = inp.value.trim();
    if (!v) return;
    if (!/^https?:\/\//.test(v)) return toast('Pegá el enlace completo (empieza con https://).', true);
    borrador.logos_extra.push(v); inp.value = ''; refrescar();
  };
  d.querySelector('#pl-c-extra-url').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); d.querySelector('#pl-c-extra-add').click(); } });
  d.querySelector('#pl-c-extra-f').onchange = e => subir(e.target, u => { borrador.logos_extra.push(u); });
  d.querySelectorAll('[data-firma-img]').forEach(inp => inp.onchange = e => subir(e.target, u => { borrador.firmas[+inp.dataset.firmaImg].img = u; }));
  d.addEventListener('click', e => {
    const x = e.target.closest('[data-quitar-extra]'); if (x) { borrador.logos_extra.splice(+x.dataset.quitarExtra, 1); refrescar(); }
    const fq = e.target.closest('[data-quitar-firma]'); if (fq) { borrador.firmas[+fq.dataset.quitarFirma].img = ''; refrescar(); }
  });
  const juntar = () => {
    d.querySelectorAll('[data-titulo]').forEach(i => { borrador.titulos[+i.dataset.titulo] = i.value.trim(); });
    d.querySelectorAll('[data-firma]').forEach(i => { borrador.firmas[+i.dataset.firma][i.dataset.k] = i.value.trim(); });
    borrador.fecha = d.querySelector('#pl-c-fecha').value.trim();
    borrador.hora_publicacion = d.querySelector('#pl-c-hora').value.trim();
    return borrador;
  };
  d.querySelector('#pl-c-guardar').onclick = async () => {
    const config = juntar();
    const { error } = await db().from('planillas').upsert({ rally_id: estado.rally.id, config, updated_at: new Date().toISOString() });
    if (error) return toast('No se pudo guardar: ' + error.message + (/planillas/.test(error.message) ? ' (¿corriste el script 65?)' : ''), true);
    estado.config = config;
    d.remove(); dibujar();
    toast('Guardado solo para este rally.');
  };
  d.querySelector('#pl-c-defecto').onclick = async () => {
    if (!confirm('¿Usar estos títulos, logos extra y firmas como formato por defecto de TODOS los rallies que no tengan formato propio?')) return;
    const config = juntar();
    const { error } = await db().from('planilla_formato').upsert({ clave: 'defecto', config, updated_at: new Date().toISOString() });
    if (error) return toast('No se pudo guardar: ' + error.message + (/planilla_formato/.test(error.message) ? ' (¿corriste el script 66?)' : ''), true);
    estado.defecto = { ...config, _origen: 'guardado' };
    if (tieneFormatoPropio()) await db().from('planillas').upsert({ rally_id: estado.rally.id, config: {}, updated_at: new Date().toISOString() });
    estado.config = {};
    d.remove(); dibujar();
    toast('Formato por defecto guardado: lo usan todos los rallies.');
  };
  d.querySelector('#pl-c-volver')?.addEventListener('click', async () => {
    const { error } = await db().from('planillas').upsert({ rally_id: estado.rally.id, config: {}, updated_at: new Date().toISOString() });
    if (error) return toast('No se pudo cambiar: ' + error.message, true);
    estado.config = {};
    d.remove(); dibujar();
    toast('Este rally vuelve a usar el formato por defecto.');
  });
}

// ------------------------------------------------------------------
// Descargar Excel con el formato de la planilla oficial
// ------------------------------------------------------------------
const letra = n => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const DIA = 86400000;
const EMU = 9525;

async function imagenParaExcel(wb, url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const blob = await r.blob();
    const ext = /png/.test(blob.type) ? 'png' : /gif/.test(blob.type) ? 'gif' : 'jpeg';
    const buffer = await blob.arrayBuffer();
    const dim = await new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res({ w: 300, h: 150 }); im.src = URL.createObjectURL(blob); });
    return { id: wb.addImage({ buffer, extension: ext }), ...dim };
  } catch (e) { return null; }
}

// Qué columnas se exportan: 'completo' | 'pe' (sin horas: PE, etapas y general) | 'etapas' (etapas y general).
const MODOS_EXPORT = {
  completo: { nombre: 'Completo', ayuda: 'Todo: horas de salida y de paso, PE, etapas y general.' },
  pe: { nombre: 'PE y etapas', ayuda: 'Sin las horas de salida y de paso: cada PE, cada etapa y la general.' },
  etapas: { nombre: 'Etapas y general', ayuda: 'Solo el total de cada etapa y la general.' },
};
const columnaVisible = (k, modo) => !((k === 's' || k === 'p') && modo !== 'completo') && !(k === 't' && modo === 'etapas');

// Antes de exportar se elige qué columnas van (queda recordado en este equipo).
function elegirExportacion(formato) {
  if (!estado.rally || !estado.pes.length) return;
  // Clasificación de circuito: van siempre todas sus columnas.
  if (esCircuito()) return formato === 'pdf' ? descargarPdfPlanilla('completo') : descargarExcel('completo');
  let modo = 'completo';
  try { modo = localStorage.getItem('pl_export_modo') || 'completo'; } catch (e) { }
  if (!MODOS_EXPORT[modo]) modo = 'completo';
  const d = dialogo(`<h3>${formato === 'pdf' ? '📄 Exportar PDF' : '⬇ Exportar Excel'}</h3>
    <p>Elegí qué columnas van. El orden es la clasificación general, por clase.</p>
    <div class="pl-opciones-export">${Object.entries(MODOS_EXPORT).map(([k, m]) => `
      <label><input type="radio" name="pl-exp" value="${k}" ${k === modo ? 'checked' : ''}><span><b>${m.nombre}</b><small>${m.ayuda}</small></span></label>`).join('')}
    </div>
    <div class="acciones"><button type="button" class="pl-btn" data-cerrar>Cancelar</button>
      <button type="button" class="pl-btn ${formato === 'pdf' ? 'primario' : ''}" data-formato="pdf">📄 PDF</button>
      <button type="button" class="pl-btn ${formato !== 'pdf' ? 'primario' : ''}" data-formato="excel">⬇ Excel</button></div>`);
  d.addEventListener('click', e => {
    const b = e.target.closest('[data-formato]');
    if (!b) return;
    const elegido = d.querySelector('input[name="pl-exp"]:checked')?.value || 'completo';
    try { localStorage.setItem('pl_export_modo', elegido); } catch (er) { }
    d.remove();
    if (b.dataset.formato === 'pdf') descargarPdfPlanilla(elegido); else descargarExcel(elegido);
  });
}

async function descargarExcel(modo = 'completo') {
  if (!window.ExcelJS) return toast('Todavía está cargando el generador de Excel, probá en un segundo.', true);
  if (!estado.rally || !estado.pes.length) return;
  const btn = $('pl-excel'); btn.disabled = true; btn.textContent = 'Generando…';
  try {
    const c = cfg();
    const grupos = clasificar('general'); // el Excel oficial siempre va por la general
    const wb = new ExcelJS.Workbook();
    wb.creator = 'AMADESU RALLYS';
    const ws = wb.addWorksheet('TIEMPOS', {
      views: [{ state: 'frozen', xSplit: 5, ySplit: 7 }],
      // Hoja OFICIO (8,5 × 13 pulgadas = 216 × 330 mm, "Folio" en Excel), apaisada:
      // todas las columnas entran a lo ancho (33 cm) y las páginas que hagan falta a lo largo.
      pageSetup: { orientation: 'landscape', paperSize: 14, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.25, right: 0.25, top: 0.35, bottom: 0.45, header: 0.15, footer: 0.2 } },
      headerFooter: { oddFooter: '&L&8AMADESU RALLYS — Planilla de Tiempos&R&8Página &P de &N' },
    });
    const F = (size, extra = {}) => ({ name: 'Cambria', size, ...extra });
    const borde = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
    const centro = { horizontal: 'center', vertical: 'middle', wrapText: true };

    // Columnas
    const cols = [{ t: 'Nro', w: 4.6, f: 10 }, { t: 'Psto.', w: 6.9, f: 10 }, { t: 'Nº COCHE', w: 8.9, f: 12 }, { t: 'CLASE', w: 16.9, f: 12 }, { t: 'PILOTO / NAVEGANTE', w: 62, f: 14, b: true, i: true }, { t: 'ASOCIACION', w: 17.9, f: 12 }];
    const pos = {}; // ids de PE -> columnas
    const clasif = esClasif(), carrera = esCarrera();
    if (clasif) {
      // Clasificación de circuito: como su planilla (Hr. Salida, Hr. Paso, PENALIZACION, TIEMPO EMPLEADO…).
      cols[0].t = 'Nº';
      pos[estado.pes[0].id] = { s: 7, p: 8 };
      cols.push({ t: 'Hr. Salida', w: 10.7, f: 12, k: 's' }, { t: 'Hr. Paso', w: 13.7, f: 12, k: 'p' });
    } else if (carrera) {
      // Carrera de circuito: como su planilla (Hr. Paso / TIEMPO VUELTA / ACUMULADO por vuelta).
      cols[0].t = 'Nº';
      cols.push({ t: 'Hr. Salida', w: 10.7, f: 12, k: 's' });
      estado.pes.forEach((pe, idx) => {
        pos[pe.id] = { s: 7, p: cols.length + 1, t: cols.length + 2, a: idx > 0 ? cols.length + 3 : null };
        cols.push({ t: `Hr. Paso V${pe.vuelta}`, w: 13.7, f: 12, k: 'p' }, { t: `TIEMPO VUELTA ${pe.vuelta}`, w: 12.5, f: 12, b: true, k: 't' });
        if (idx > 0) cols.push({ t: `ACUMULADO ${pe.vuelta} VUELTAS`, w: 13.5, f: 12, b: true, k: 'acum' });
      });
    } else for (const et of estado.etapas) {
      for (const pe of et.recorridos) {
        pos[pe.id] = { s: cols.length + 1, p: cols.length + 2, t: cols.length + 3 };
        cols.push({ t: 'Hr. Salida', w: 10.7, f: 12, k: 's' }, { t: `Hr. Paso P${pe.numero}`, w: 13.7, f: 12, k: 'p' }, { t: `PE${pe.numero}`, w: 12.5, f: 16, b: true, k: 't' });
      }
      pos[et.id] = cols.length + 1;
      cols.push({ t: et.nombre.toUpperCase(), w: 18.5, f: 16, b: true });
    }
    const cPen = cols.length + 1, cGen = cols.length + 2, cVel = cols.length + 3, cAnt = cols.length + 4, cPri = cols.length + 5, cManga = cols.length + 6;
    // GENERAL más ancha: con letra 16 en negrita "1:02:33.4" necesita ~19 de ancho (si no, Excel muestra ####).
    cols.push({ t: clasif || carrera ? 'PENALIZACION' : 'penalización', w: 13, f: 12 }, { t: clasif ? 'TIEMPO EMPLEADO' : carrera ? 'TIEMPO GENERAL' : 'GENERAL', w: 19.5, f: clasif || carrera ? 13 : 16, b: true }, { t: 'Promedio Velocidad km/h', w: 11.8, f: 11 }, { t: 'DIF. CON ANTERIOR', w: 12, f: 10 }, { t: 'DIF. CON PRIMERO', w: 12, f: 10 });
    if (clasif) cols.push({ t: 'MANGA', w: 12, f: 11, b: true });
    const N = cols.length;
    ws.columns = cols.map(x => ({ width: x.w, hidden: !columnaVisible(x.k, modo) }));
    // Columnas ocultas (no se borran: así las fórmulas de PE, etapa y general siguen funcionando).
    const visibles = cols.map((x, i) => columnaVisible(x.k, modo) ? i + 1 : null).filter(Boolean);

    // Encabezado
    c.titulos.forEach((t, i) => {
      ws.mergeCells(i + 1, 1, i + 1, N);
      const cel = ws.getCell(i + 1, 1);
      cel.value = t || null; cel.font = F(18, { bold: true }); cel.alignment = { horizontal: 'center', vertical: 'middle' };
      ws.getRow(i + 1).height = 22.8;
    });
    ws.getRow(5).height = 28.8; ws.getRow(6).height = 18; ws.getRow(7).height = 41.4;
    ws.getCell('A5').value = c.fecha || null; ws.getCell('A5').font = F(11, { bold: true });
    ws.getCell('A6').value = 'Hora de Publicación:'; ws.getCell('A6').font = F(11, { italic: true });
    ws.getCell('D6').value = c.hora || null; ws.getCell('D6').font = F(12, { italic: true }); ws.getCell('D6').alignment = { horizontal: 'left' };
    if (clasif || carrera) {
      ws.mergeCells(5, 7, 5, 10);
      const tc = ws.getCell(5, 7);
      tc.value = carrera ? 'RESULTADOS OFICIALES' : 'TIEMPOS CLASIFICACION'; tc.font = F(16, { bold: true }); tc.alignment = { horizontal: 'center', vertical: 'middle' };
      tc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF99' } };
    }
    ws.getCell('E6').value = clasif || carrera ? 'Kilometraje:' : 'Kilometraje total:'; ws.getCell('E6').font = { name: 'Arial', size: 11 }; ws.getCell('E6').alignment = { horizontal: 'right' };
    const kmTotal = estado.pes.reduce((a, p) => a + p.km, 0);
    ws.getCell('F6').value = Number(kmTotal.toFixed(2)); ws.getCell('F6').font = { name: 'Calibri', size: 12 }; ws.getCell('F6').border = borde; ws.getCell('F6').alignment = { horizontal: 'left' };

    cols.forEach((x, i) => {
      const cel = ws.getCell(7, i + 1);
      cel.value = x.t; cel.font = F(x.f, { bold: !!x.b, italic: !!x.i, color: { argb: 'FFFFFFFF' } });
      cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF000000' } }; cel.border = borde; cel.alignment = centro;
    });

    // Filas (siempre por resultado, como la planilla oficial)
    let r = 8, nro = 0;
    const L = letra;
    const clases = ordenarClases(Object.keys(grupos));
    clases.forEach((cl, ci) => {
      let primeraFila = null, filaAnterior = null;
      for (const f of grupos[cl]) {
        nro++;
        const fila = ws.getRow(r); fila.height = 30;
        const i = f.ins;
        const piloto = i.piloto ? `${i.piloto.nombre} ${i.piloto.apellido}`.trim() : '';
        const nav = i.navegante ? `${i.navegante.nombre} ${i.navegante.apellido}`.trim() : '';
        const put = (col, valor, opc = {}) => {
          const cel = ws.getCell(r, col);
          cel.value = valor ?? null;
          cel.font = F(opc.f || 12, { bold: !!opc.b, italic: !!opc.i, color: opc.color ? { argb: opc.color } : undefined });
          cel.alignment = centro; cel.border = borde;
          if (opc.fmt) cel.numFmt = opc.fmt;
          if (opc.fill) cel.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: opc.fill } };
        };
        put(1, nro, { f: 11, b: true }); put(2, f.psto ?? null, { f: 11, b: true }); put(3, Number(i.numero) || i.numero, { f: 14 });
        put(4, cl, {}); put(5, nav ? `${piloto}//${nav}` : piloto, { b: true }); put(6, i.asociacion?.nombre || null, { b: true });
        if (clasif) {
          const pe = estado.pes[0], p = f.porPE[pe.id], ps = pos[pe.id];
          put(ps.s, p.salidaMs != null ? p.salidaMs / DIA : null, { fmt: 'h:mm:ss' });
          if (p.especial) put(ps.p, ESPECIALES[p.especial], { f: 11, b: true, color: 'FFC0392B' });
          else put(ps.p, p.pasoMs != null ? p.pasoMs / DIA : null, { fmt: 'h:mm:ss.0' });
          put(cManga, mangaDe(i)?.nombre || null, { f: 11, b: true });
        }
        let refCarrera = null;
        if (carrera) {
          let prevP = 7, prevAcum = null, ok = true;
          estado.pes.forEach((pe, idx) => {
            const p = f.porPE[pe.id], ps = pos[pe.id];
            if (idx === 0) put(7, p.salidaMs != null ? p.salidaMs / DIA : null, { fmt: 'h:mm' });
            if (p.especial) put(ps.p, ESPECIALES[p.especial], { f: 11, b: true, color: 'FFC0392B' });
            else put(ps.p, p.pasoMs != null ? p.pasoMs / DIA : null, { fmt: 'h:mm:ss.00' });
            const conHoras = p.salidaMs != null && p.pasoMs != null && p.brutoMs;
            put(ps.t, conHoras ? { formula: `${L(ps.p)}${r}-${L(prevP)}${r}`, result: p.brutoMs / DIA } : p.brutoMs ? p.brutoMs / DIA : null, { f: 12, b: true, fmt: '[m]:ss.00' });
            ok = ok && !!p.brutoMs;
            if (ps.a) {
              const antes = prevAcum ?? `${L(pos[estado.pes[0].id].t)}${r}`;
              put(ps.a, ok ? { formula: `${L(ps.t)}${r}+${antes}`, result: estado.pes.slice(0, idx + 1).reduce((x, q) => x + f.porPE[q.id].brutoMs, 0) / DIA } : null, { f: 12, b: true, fmt: '[m]:ss.00', fill: 'FFF2F2F2' });
              prevAcum = `${L(ps.a)}${r}`;
            }
            prevP = ps.p;
          });
          refCarrera = prevAcum ?? `${L(pos[estado.pes[0].id].t)}${r}`;
        }
        for (const et of (clasif || carrera ? [] : estado.etapas)) {
          const celdasPE = [];
          for (const pe of et.recorridos) {
            const p = f.porPE[pe.id], ps = pos[pe.id];
            put(ps.s, p.salidaMs != null ? p.salidaMs / DIA : null, { fmt: 'h:mm' });
            if (p.especial) put(ps.p, ESPECIALES[p.especial], { f: 11, b: true, color: 'FFC0392B' });
            else put(ps.p, p.pasoMs != null ? p.pasoMs / DIA : null, { fmt: 'h:mm:ss.0' });
            if (p.salidaMs != null && p.pasoMs != null && p.brutoMs) put(ps.t, { formula: `${L(ps.p)}${r}-${L(ps.s)}${r}`, result: p.brutoMs / DIA }, { f: 14, fmt: 'mm:ss.0' });
            else put(ps.t, p.brutoMs ? p.brutoMs / DIA : null, { f: 14, fmt: 'mm:ss.0' });
            celdasPE.push(`${L(ps.t)}${r}`);
          }
          const e = f.etapas[et.id];
          put(pos[et.id], e.alguna ? { formula: celdasPE.join('+'), result: e.ms / DIA } : null, { f: 16, b: true, fmt: 'h:mm:ss.0', fill: 'FFF2F2F2', i: !e.completa });
        }
        put(cPen, f.penal ? f.penal / DIA : null, { fmt: 'mm:ss' });
        const ps0 = clasif ? pos[estado.pes[0].id] : null, p0 = clasif ? f.porPE[estado.pes[0].id] : null;
        const etapasRef = carrera ? refCarrera : clasif
          ? (p0.salidaMs != null && p0.pasoMs != null ? `${L(ps0.p)}${r}-${L(ps0.s)}${r}` : String(f.total / DIA))
          : estado.etapas.map(et => `${L(pos[et.id])}${r}`).join('+');
        if (f.completa) {
          put(cGen, { formula: `${etapasRef}+${L(cPen)}${r}`, result: f.general / DIA }, { f: clasif || carrera ? 14 : 16, b: true, fmt: clasif ? '[m]:ss.0' : carrera ? 'h:mm:ss.00' : 'h:mm:ss.0', fill: 'FFDCE6F2' });
          put(cVel, { formula: `$F$6/((${L(cGen)}${r}-${L(cPen)}${r})*24)`, result: f.vel }, { f: 11, fmt: '0.00' });
          if (primeraFila == null) { put(cAnt, null); put(cPri, null); primeraFila = r; }
          else {
            put(cAnt, { formula: `${L(cGen)}${r}-${L(cGen)}${filaAnterior}`, result: f.difAnterior / DIA }, { f: 11, fmt: '\\+mm:ss.0' });
            put(cPri, { formula: `${L(cGen)}${r}-${L(cGen)}$${primeraFila}`, result: f.difPrimero / DIA }, { f: 11, fmt: '\\+mm:ss.0' });
          }
          filaAnterior = r;
        } else {
          // Al exportar, al que le faltan PE se lo da como ABANDONO (en pantalla sigue "Faltan N PE").
          const abandono = !f.especial && f.completas > 0;
          const txt = f.especial === 'doblado' && carrera ? `DOBLADO (${f.completas}/${estado.pes.length})` : f.especial ? ESPECIALES[f.especial] : abandono ? ESPECIALES.abandono : null;
          const destacado = !!f.especial || abandono;
          put(cGen, txt, { f: destacado ? 12 : 11, b: destacado, i: !destacado, fill: 'FFDCE6F2', color: destacado ? 'FFC0392B' : 'FF777777' });
          put(cVel, f.vel ? Number(f.vel.toFixed(2)) : null, { f: 11, fmt: '0.00' });
          put(cAnt, null); put(cPri, null);
        }
        r++;
      }
      if (ci < clases.length - 1) { ws.getRow(r).height = 15; r++; }
    });

    // Firmas: como en la planilla oficial (columna E y L→R), 5 filas abajo del último auto.
    const filaFirma = r + 4;
    // La segunda firma va sobre columnas que se ven (en los modos cortos hay columnas ocultas).
    const i2 = Math.max(6, visibles.length - 9);
    const lugares = [{ c1: 5, c2: 5 }, { c1: visibles[i2], c2: visibles[Math.min(visibles.length - 4, i2 + 5)] }];
    c.firmas.slice(0, 2).forEach((fi, k) => {
      const lug = lugares[k];
      if (lug.c2 > lug.c1) { ws.mergeCells(filaFirma, lug.c1, filaFirma, lug.c2); ws.mergeCells(filaFirma + 1, lug.c1, filaFirma + 1, lug.c2); }
      const n = ws.getCell(filaFirma, lug.c1), cg = ws.getCell(filaFirma + 1, lug.c1);
      n.value = fi.nombre || null; n.font = { name: 'Calibri', size: 12 }; n.alignment = { horizontal: 'center' };
      n.border = { top: { style: 'thin' } };
      cg.value = fi.cargo || null; cg.font = { name: 'Calibri', size: 11, bold: true }; cg.alignment = { horizontal: 'center', vertical: 'top' };
    });

    // Logos: mismas cajas que en pantalla, convertidas a celda + desplazamiento.
    const anchosPx = cols.map(x => columnaVisible(x.k, modo) ? Math.round(x.w * 7 + 5) : 0);
    const altosPx = [22.8, 22.8, 22.8, 22.8, 28.8, 18].map(h => Math.round(h * 96 / 72));
    const celdaX = px => { let col = 0; while (col < anchosPx.length - 1 && px >= anchosPx[col]) { px -= anchosPx[col]; col++; } return { col, off: px }; };
    const celdaY = px => { let row = 0; while (row < altosPx.length - 1 && px >= altosPx[row]) { px -= altosPx[row]; row++; } return { row, off: px }; };
    const totalAncho = anchosPx.reduce((a, b) => a + b, 0);
    const xExtras = anchosPx.slice(0, 4).reduce((a, b) => a + b, 0) + 4;   // columna E
    const xFijos = totalAncho - anchosPx.slice(-3).reduce((a, b) => a + b, 0) + 2; // últimas 3 columnas
    const dz = disenoCabecera(c);
    const fallaron = [];
    const ponerEnCaja = async (caja, x0, y0) => {
      const im = await imagenParaExcel(wb, caja.url);
      if (!im) { fallaron.push(caja.url); return; }
      const margen = 3, escala = Math.min((caja.w - 2 * margen) / im.w, (caja.h - 2 * margen) / im.h);
      const w = Math.max(4, Math.round(im.w * escala)), h = Math.max(4, Math.round(im.h * escala));
      const x1 = x0 + caja.x + (caja.w - w) / 2, y1 = y0 + caja.y + (caja.h - h) / 2;
      const a = celdaX(x1), b = celdaY(y1), c2 = celdaX(x1 + w), d2 = celdaY(y1 + h);
      // Celda de inicio y de fin, igual que en la planilla oficial.
      ws.addImage(im.id, {
        tl: { nativeCol: a.col, nativeColOff: Math.round(a.off * EMU), nativeRow: b.row, nativeRowOff: Math.round(b.off * EMU) },
        br: { nativeCol: c2.col, nativeColOff: Math.round(c2.off * EMU), nativeRow: d2.row, nativeRowOff: Math.round(d2.off * EMU) },
        editAs: 'oneCell',
      });
    };
    for (const caja of dz.ev) await ponerEnCaja(caja, 0, 2);
    for (const caja of dz.extras) await ponerEnCaja(caja, xExtras, 20);
    for (const caja of dz.fijos) await ponerEnCaja(caja, xFijos, 4);
    for (const [k, fi] of c.firmas.slice(0, 2).entries()) {
      if (!fi.img) continue;
      const im = await imagenParaExcel(wb, urlImagen(fi.img));
      if (!im) { fallaron.push(fi.img); continue; }
      const alto = 90, ancho = Math.round(im.w * (alto / im.h));
      ws.addImage(im.id, { tl: { col: lugares[k].c1 - 1 + 0.3, row: filaFirma - 4 }, ext: { width: ancho, height: alto }, editAs: 'oneCell' });
    }
    if (fallaron.length) setTimeout(() => toast(`${fallaron.length} logo(s) no se pudieron poner en el Excel: revisá que el enlace de Drive sea público, o subí la imagen.`, true), 1500);

    ws.pageSetup.printArea = `A1:${letra(N)}${filaFirma + 2}`;
    ws.pageSetup.printTitlesRow = '7:7'; // el encabezado negro se repite en cada hoja
    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${clasif ? 'CLASIFICACION' : carrera ? 'RESULTADOS CARRERA' : 'PLANILLA'}${modo === 'completo' ? '' : modo === 'pe' ? ' (PE y etapas)' : ' (etapas y general)'} - ${estado.rally.nombre.replace(/[\\/:*?"<>|]/g, '')}.xlsx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Excel descargado.');
  } catch (e) {
    toast('No se pudo generar el Excel: ' + (e.message || e), true);
  } finally {
    btn.disabled = false; btn.textContent = '⬇ Descargar Excel';
  }
}

// ------------------------------------------------------------------
// Clasificación por clase (menor tiempo arriba): copiar como texto y PDF
// ------------------------------------------------------------------
// Mismo orden que "Por resultado": completas por tiempo, después las que les
// faltan PE (más PE primero), después abandono / no largó y al final sin tiempos.
function clasificacionPorClase() {
  const grupos = clasificar();
  return ordenarClases(Object.keys(grupos)).filter(cl => !estado.clase || cl === estado.clase).map(cl => ({ clase: cl, filas: grupos[cl] }));
}
const nombresFila = i => {
  const p = i.piloto ? `${i.piloto.nombre} ${i.piloto.apellido}`.trim() : 'Sin piloto';
  const n = i.navegante ? `${i.navegante.nombre} ${i.navegante.apellido}`.trim() : '';
  return n ? `${p} / ${n}` : p;
};
// exportar = PDF: al que le faltan PE se lo da como ABANDONO (Copiar lista sigue con "Faltan N PE").
function tiempoFila(f, exportar = false) {
  const c = f.cl;
  if (c.completa) return esClasif() ? verDuracion(c.tiempo) : verTotal(c.tiempo);
  if (c.especial) return ESPECIALES[c.especial];
  if (c.completas) return exportar ? ESPECIALES.abandono : `Faltan ${c.n - c.completas} ${esCarrera() ? 'vueltas' : 'PE'} (${verTotal(c.total + c.penal)})`;
  return c.conDatos ? 'En carrera' : 'Sin tiempos';
}
const momento = () => new Date().toLocaleString('es-BO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

async function copiarLista() {
  if (!estado.rally || !estado.pes.length) return;
  const grupos = clasificacionPorClase();
  // Sin ningún tiempo todavía: sale el orden de largada (el de la Planilla de Inscripción).
  const hayTiempos = grupos.some(g => g.filas.some(f => f.conDatos));
  const lineas = [`🏁 *${estado.rally.nombre.toUpperCase()}*`, hayTiempos
    ? (esClasif() ? `Tiempos de Clasificación por clase · ${momento()}` : esCarrera() ? `Resultados de la carrera por clase · ${momento()}` : `Clasificación ${nombreAlcance() === 'General' ? 'general' : nombreAlcance()} por clase · ${momento()}`)
    : `Orden de largada por clase · ${momento()}`];
  for (const { clase, filas } of grupos) {
    lineas.push('', `*${clase}*`);
    const sinTiempo = [];
    filas.forEach((f, k) => {
      if (!hayTiempos) return lineas.push(`${k + 1}. #${f.ins.numero} ${nombresFila(f.ins)}`);
      if (!f.conDatos) return sinTiempo.push(`#${f.ins.numero} ${nombresFila(f.ins)}`);
      const dif = f.difPrimero != null ? ` (+${verDuracion(f.difPrimero)})` : '';
      const pen = f.cl.penal ? ` [pen. ${verPenal(f.cl.penal)}]` : '';
      const mg = esClasif() && mangaDe(f.ins) ? ` · ${mangaDe(f.ins).nombre}` : '';
      lineas.push(`${f.psto ?? '-'}. #${f.ins.numero} ${nombresFila(f.ins)} — ${tiempoFila(f)}${f.cl.completa ? dif + pen : ''}${mg}`);
    });
    if (sinTiempo.length) lineas.push('_Sin tiempo todavía:_', ...sinTiempo.map(t => `· ${t}`));
  }
  const texto = lineas.join('\n');
  try { await navigator.clipboard.writeText(texto); }
  catch (e) {
    const t = document.createElement('textarea');
    t.value = texto; t.style.cssText = 'position:fixed; opacity:0;';
    document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
  toast(hayTiempos ? '📋 Clasificación copiada: pegala en WhatsApp o donde quieras.' : '📋 Orden de largada copiado (todavía no hay tiempos): pegalo en WhatsApp o donde quieras.');
}

// PDF con el mismo formato que el Excel: encabezado con logos y títulos, tabla
// negra, etapas en gris, general en celeste, una fila en blanco entre clases y
// las firmas. Hoja OFICIO apaisada. Mismas opciones de columnas que el Excel.
async function imagenParaPdf(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const blob = await r.blob();
    const data = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(blob); });
    if (!data) return null;
    const dim = await new Promise(res => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res(null); im.src = data; });
    return dim ? { data, ...dim, formato: /png/.test(blob.type) ? 'PNG' : 'JPEG' } : null;
  } catch (e) { return null; }
}

async function descargarPdfPlanilla(modo = 'completo') {
  if (!window.jspdf?.jsPDF) return toast('Todavía está cargando el generador de PDF, probá en un segundo.', true);
  if (!estado.rally || !estado.pes.length) return;
  const btn = $('pl-pdf'); btn.disabled = true; btn.textContent = 'Generando…';
  try {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [216, 330] }); // Oficio apaisada
    const ancho = doc.internal.pageSize.getWidth(), M = 8;
    const c = cfg();
    const grupos = clasificar('general');

    // Columnas (mismos títulos y proporciones que el Excel)
    const cols = [{ t: 'Nro', w: 6, k: 'nro' }, { t: 'Psto.', w: 7, k: 'psto' }, { t: 'Nº COCHE', w: 9.5, k: 'num' }, { t: 'CLASE', w: 12, k: 'clase' }, { t: 'PILOTO / NAVEGANTE', w: 42, k: 'pil' }, { t: 'ASOCIACIÓN', w: 16, k: 'asoc' }];
    const clasif = esClasif(), carrera = esCarrera();
    if (clasif) { cols[0].t = 'Nº'; cols.push({ t: 'Hr. Salida', w: 11, k: 's', pe: estado.pes[0] }, { t: 'Hr. Paso', w: 13.7, k: 'p', pe: estado.pes[0] }); }
    else if (carrera) {
      cols[0].t = 'Nº';
      cols.push({ t: 'Hr. Salida', w: 10, k: 's', pe: estado.pes[0] });
      estado.pes.forEach((pe, idx) => {
        cols.push({ t: `Hr. Paso V${pe.vuelta}`, w: 12.5, k: 'p', pe }, { t: `TIEMPO V${pe.vuelta}`, w: 11.5, k: 't', pe });
        if (idx > 0) cols.push({ t: `ACUM. ${pe.vuelta} V.`, w: 12, k: 'acum', pe, idx });
      });
    }
    else for (const et of estado.etapas) {
      for (const pe of et.recorridos) cols.push({ t: 'Hr. Salida', w: 10.7, k: 's', pe }, { t: `Hr. Paso P${pe.numero}`, w: 13.7, k: 'p', pe }, { t: `PE${pe.numero}`, w: 12.5, k: 't', pe });
      cols.push({ t: et.nombre.toUpperCase(), w: 17, k: 'etapa', et });
    }
    cols.push({ t: clasif || carrera ? 'PENALIZACIÓN' : 'Penal.', w: clasif || carrera ? 13 : 10, k: 'pen' }, { t: clasif ? 'TIEMPO EMPLEADO' : carrera ? 'TIEMPO GENERAL' : 'GENERAL', w: 18, k: 'gen' }, { t: 'Vel. km/h', w: 10, k: 'vel' }, { t: 'DIF. ANTERIOR', w: 12, k: 'ant' }, { t: 'DIF. PRIMERO', w: 12, k: 'pri' });
    if (clasif) cols.push({ t: 'MANGA', w: 13, k: 'manga' });
    const vis = cols.filter(x => columnaVisible(x.k, modo));
    const totalW = vis.reduce((a, x) => a + x.w, 0), escala = (ancho - 2 * M) / totalW;
    const letra = Math.max(5.5, Math.min(10, 11.5 - vis.length * 0.17));

    // Encabezado: logo del evento a la izquierda, FIA / AMADESU / FEBAD a la derecha, títulos al medio.
    const caja = async (url, x, y, w, h) => {
      const im = await imagenParaPdf(url);
      if (!im) return;
      const k = Math.min(w / im.w, h / im.h), iw = im.w * k, ih = im.h * k;
      try { doc.addImage(im.data, im.formato, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih); } catch (e) { }
    };
    const dz = disenoCabecera(c);
    if (dz.ev[0]) await caja(dz.ev[0].url, M, 6, 58, 28);
    for (const [i, f] of dz.fijos.entries()) await caja(f.url, ancho - M - 54 + (i === 1 ? 28 : 0), i === 2 ? 22 : 5, i === 2 ? 54 : 26, i === 2 ? 14 : 16);
    doc.setFont('times', 'bold'); doc.setFontSize(13);
    let y = 11;
    for (const t of c.titulos.filter(Boolean)) {
      const lineas = doc.splitTextToSize(t, ancho - 2 * M - 130);
      doc.text(lineas, ancho / 2, y, { align: 'center' });
      y += 5.4 * lineas.length;
    }
    y = Math.max(y, 37);
    doc.setFontSize(9.5);
    const km = estado.pes.reduce((a, p) => a + p.km, 0).toFixed(2);
    doc.text(c.fecha || '', M, y);
    doc.setFont('times', 'italic'); doc.text(`Hora de Publicación: ${c.hora || '—'}`, M + 75, y);
    doc.setFont('times', 'normal'); doc.text(`${clasif || carrera ? 'Kilometraje' : 'Kilometraje total'}: ${km}`, M + 150, y);
    if (clasif || carrera) {
      doc.setFont('times', 'bold'); doc.setFontSize(13);
      const tt = carrera ? 'RESULTADOS OFICIALES' : 'TIEMPOS CLASIFICACIÓN', tw = doc.getTextWidth(tt) + 8;
      doc.setFillColor(255, 255, 153); doc.rect(ancho - M - tw, y - 5, tw, 7, 'F');
      doc.text(tt, ancho - M - tw / 2, y, { align: 'center' });
      doc.setFont('times', 'normal'); doc.setFontSize(9.5);
    }
    y += 3;

    // Cuerpo: igual que el Excel (ABANDONO para los que tienen PE faltantes)
    const body = [], tipos = [];
    const clases = ordenarClases(Object.keys(grupos));
    let nro = 0;
    clases.forEach((cl, ci) => {
      for (const f of grupos[cl]) {
        nro++;
        const i = f.ins;
        const piloto = i.piloto ? `${i.piloto.nombre} ${i.piloto.apellido}`.trim() : '';
        const nav = i.navegante ? `${i.navegante.nombre} ${i.navegante.apellido}`.trim() : '';
        const abandono = !f.completa && (f.especial || f.completas > 0);
        body.push(vis.map(x => {
          if (x.k === 'nro') return nro;
          if (x.k === 'psto') return f.psto ?? '';
          if (x.k === 'num') return i.numero;
          if (x.k === 'clase') return cl;
          if (x.k === 'pil') return nav ? `${piloto} // ${nav}` : piloto;
          if (x.k === 'asoc') return i.asociacion?.nombre || '';
          if (x.k === 's') return verSalida(f.porPE[x.pe.id].salidaMs);
          if (x.k === 'p') { const p = f.porPE[x.pe.id]; return p.especial ? ESPECIALES[p.especial] : verPaso(p.pasoMs); }
          if (x.k === 't') return verDuracion(f.porPE[x.pe.id].brutoMs);
          if (x.k === 'etapa') { const e = f.etapas[x.et.id]; return e.alguna ? verTotal(e.ms) : ''; }
          if (x.k === 'pen') return f.penal ? verPenal(f.penal) : '';
          if (x.k === 'gen') return f.completa ? (clasif ? verDuracion(f.general) : verTotal(f.general)) : carrera && f.especial === 'doblado' ? `DOBLADO (${f.completas}/${estado.pes.length})` : abandono ? ESPECIALES[f.especial] || ESPECIALES.abandono : '';
          if (x.k === 'vel') return f.vel ? f.vel.toFixed(2) : '';
          if (x.k === 'ant') return f.difAnterior != null ? '+' + verDuracion(f.difAnterior) : '';
          if (x.k === 'pri') return f.difPrimero != null ? '+' + verDuracion(f.difPrimero) : '';
          if (x.k === 'manga') return mangaDe(i)?.nombre || '';
          if (x.k === 'acum') { const v = estado.pes.slice(0, x.idx + 1).map(q => f.porPE[q.id].brutoMs); return v.every(Boolean) ? verDuracion(v.reduce((a, b) => a + b, 0)) : ''; }
          return '';
        }));
        tipos.push('fila');
      }
      if (ci < clases.length - 1) { body.push(vis.map(() => '')); tipos.push('sep'); }
    });

    doc.autoTable({
      startY: y, head: [vis.map(x => x.t)], body,
      theme: 'grid', margin: { left: M, right: M, bottom: 12 },
      styles: { font: 'times', fontSize: letra, cellPadding: 0.9, halign: 'center', valign: 'middle', lineColor: [120, 120, 120], lineWidth: 0.15, textColor: 0, overflow: 'linebreak' },
      headStyles: { fillColor: [0, 0, 0], textColor: 255, fontStyle: 'bold', fontSize: letra * 0.82 },
      columnStyles: Object.fromEntries(vis.map((x, i) => [i, { cellWidth: x.w * escala, ...(x.k === 'pil' ? { fontStyle: 'bold', halign: 'center' } : {}), ...(['etapa', 'gen', 't', 'acum'].includes(x.k) ? { fontStyle: 'bold' } : {}) }])),
      didParseCell: dd => {
        if (dd.section !== 'body') return;
        const x = vis[dd.column.index];
        if (tipos[dd.row.index] === 'sep') { dd.cell.styles.minCellHeight = 2.2; dd.cell.styles.lineWidth = 0; dd.cell.styles.fillColor = [255, 255, 255]; return; }
        if (x.k === 'etapa' || x.k === 'acum') dd.cell.styles.fillColor = [242, 242, 242];
        if (x.k === 'gen') dd.cell.styles.fillColor = [220, 230, 242];
        if (/ABANDONO|NO LARG/.test(String(dd.cell.raw))) {
          dd.cell.styles.textColor = [192, 57, 43]; dd.cell.styles.fontStyle = 'bold';
          if (x.k !== 'gen') dd.cell.styles.fontSize = letra * 0.78; // en una celda angosta (Hr. Paso), un poco más chica para que entre
        }
      },
    });

    // Firmas, como en el Excel
    let yf = doc.lastAutoTable.finalY + 22;
    if (yf > doc.internal.pageSize.getHeight() - 20) { doc.addPage(); yf = 40; }
    const firmas = c.firmas.slice(0, 2).filter(fi => fi.nombre || fi.cargo);
    for (const [k, fi] of firmas.entries()) {
      const cx = firmas.length === 1 ? ancho / 2 : (k === 0 ? ancho * 0.28 : ancho * 0.72);
      if (fi.img) await caja(urlImagen(fi.img), cx - 25, yf - 22, 50, 20);
      doc.setDrawColor(0); doc.setLineWidth(0.3); doc.line(cx - 35, yf, cx + 35, yf);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.text(fi.nombre || '', cx, yf + 4.5, { align: 'center' });
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.text(fi.cargo || '', cx, yf + 9, { align: 'center' });
    }
    const paginas = doc.internal.getNumberOfPages();
    for (let i = 1; i <= paginas; i++) {
      doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(110);
      doc.text('AMADESU RALLYS — Planilla de Tiempos', M, doc.internal.pageSize.getHeight() - 5);
      doc.text(`Página ${i} de ${paginas}`, ancho - M, doc.internal.pageSize.getHeight() - 5, { align: 'right' });
      doc.setTextColor(0);
    }
    doc.save(`${clasif ? 'CLASIFICACION' : carrera ? 'RESULTADOS CARRERA' : 'PLANILLA'}${modo === 'completo' ? '' : modo === 'pe' ? ' (PE y etapas)' : ' (etapas y general)'} - ${estado.rally.nombre.replace(/[\\/:*?"<>|]/g, '')}.pdf`);
    toast('📄 PDF descargado.');
  } catch (e) {
    toast('No se pudo generar el PDF: ' + (e.message || e), true);
  } finally {
    btn.disabled = false; btn.textContent = '📄 PDF';
  }
}

// ------------------------------------------------------------------
// Eventos
// ------------------------------------------------------------------
$('pl-marco').addEventListener('click', e => {
  const rev = e.target.closest('td[data-revisar]');
  if (rev) return verRevision(rev.closest('tr').dataset.ins, rev.dataset.r);
  const pen = e.target.closest('td[data-penal]');
  if (pen) return abrirPenales(pen.dataset.penal);
  const td = e.target.closest('td.ed');
  if (!td || td.querySelector('input')) return;
  if (td.classList.contains('error')) { const a = idCelda(td); guardar(a.ins, a.rec); return; }
  if (tactil) empezarEdicion(td); else seleccionar(td);
});
$('pl-marco').addEventListener('change', async e => {
  const s = e.target.closest('select[data-manga]');
  if (!s) return;
  const ins = estado.inscritos.find(i => i.id === s.dataset.manga);
  const antes = ins?.manga_id || '';
  s.disabled = true;
  const ok = await asignarMangas([s.dataset.manga], s.value);
  if (!ok) { s.value = antes; s.disabled = false; return; }
  dibujar();
  toast(`#${ins.numero} → ${mangaDe(ins)?.nombre || 'sin manga'}`);
});
$('pl-marco').addEventListener('dblclick', e => { const td = e.target.closest('td.ed'); if (td && !td.querySelector('input')) empezarEdicion(td); });

document.addEventListener('keydown', e => {
  if (estado.editando || !estado.activa || document.querySelector('.pl-dialogo-fondo')) return;
  if (e.target.matches?.('input, select, textarea')) return; // escribiendo en "Ir al Nº" o eligiendo una manga
  const td = celdaDe(estado.activa);
  if (!td) return;
  const flechas = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  if (flechas[e.key]) { e.preventDefault(); mover(td, ...flechas[e.key]); }
  else if (e.key === 'Tab') { e.preventDefault(); mover(td, e.shiftKey ? -1 : 1, 0); }
  else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); empezarEdicion(td); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); confirmar(td, '', 'borrar'); }
  else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); empezarEdicion(td, e.key); }
});

// Teclas rápidas en celular
$('pl-teclas').addEventListener('pointerdown', () => { estado.usandoTeclas = true; });
$('pl-teclas').addEventListener('click', e => {
  const b = e.target.closest('[data-especial]');
  estado.usandoTeclas = false;
  if (!b || !estado.activa) return;
  const td = celdaDe(estado.activa);
  if (!td) return;
  const tipo = b.dataset.especial;
  if (tipo === 'listo') confirmar(td, td.querySelector('input')?.value ?? '');
  else confirmar(td, '', tipo);
});

document.querySelectorAll('.pl-orden button').forEach(b => b.onclick = () => {
  estado.orden = b.dataset.orden;
  try { localStorage.setItem('pl_orden_v2', estado.orden); } catch (e) { }
  document.querySelectorAll('.pl-orden button').forEach(x => x.classList.toggle('activo', x === b));
  dibujar();
});
$('pl-clase').onchange = () => { estado.clase = $('pl-clase').value; dibujar(); };
$('pl-alcance').onchange = () => { estado.alcance = $('pl-alcance').value; dibujar(); toast(`Ordenado por ${nombreAlcance()}: en cada clase, el menor tiempo arriba.`); };
$('pl-ir').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const tr = document.querySelector(`tr[data-num="${CSS.escape($('pl-ir').value.trim())}"]`);
  if (!tr) return toast('No hay ningún auto con ese número' + (estado.clase ? ' en esta clase.' : '.'), true);
  tr.classList.add('destacada'); setTimeout(() => tr.classList.remove('destacada'), 2500);
  const primera = [...tr.querySelectorAll('td.ed')].find(td => !td.textContent.trim()) || tr.querySelector('td.ed');
  seleccionar(primera);
  if (tactil) empezarEdicion(primera);
  $('pl-ir').value = '';
});
$('pl-excel').onclick = () => elegirExportacion('excel');
$('pl-copiar-lista').onclick = copiarLista;
$('pl-pdf').onclick = () => elegirExportacion('pdf');
$('pl-revisar').onclick = irAlSiguienteParaRevisar;
$('pl-orden-clases').onclick = abrirOrdenClases;
$('pl-config').onclick = abrirConfig;
$('pl-mangas').onclick = abrirArmarMangas;
$('pl-modo').onclick = e => {
  const b = e.target.closest('button[data-modo]');
  if (!b || !estado.rally) return;
  const m = b.dataset.modo;
  // Se compara con el modo pedido (no con el botón pintado, que se actualiza al terminar de cargar).
  if (m === (estado.modo === 'carrera' ? 'carrera' : 'clasif')) return;
  document.querySelectorAll('#pl-modo button').forEach(x => x.classList.toggle('activo', x === b));
  try { localStorage.setItem('pl_modo_' + estado.rally.id, m); } catch (e) { }
  history.replaceState(null, '', `?rally=${estado.rally.id}&modo=${m}`);
  cargarRally(estado.rally.id);
};
$('pl-manga').onclick = e => {
  const b = e.target.closest('[data-manga-ver]');
  if (!b) return;
  estado.mangaVista = b.dataset.mangaVer; estado.activa = null;
  try { localStorage.setItem('pl_manga_' + estado.rally.id, estado.mangaVista); } catch (er) { }
  pintarBarraMangas(); dibujar();
  $('pl-marco').scrollTop = 0;
};
$('pl-ayuda-x')?.addEventListener('click', () => { $('pl-ayuda').remove(); try { localStorage.setItem('pl_sin_ayuda', '1'); } catch (e) { } });
window.addEventListener('beforeunload', e => { if ([...estado.guardando.values()].includes('guardando')) { e.preventDefault(); e.returnValue = ''; } });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => { });
// Que el celular / la compu no borre los datos guardados de la planilla por falta de espacio.
try { navigator.storage?.persist?.(); } catch (e) { }
iniciar();
