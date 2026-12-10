'use strict';
/*
  Finanzas personales — servidor

  Funciona de dos formas:
  • EN LA NUBE (Render u otro hosting): si existe la variable DATABASE_URL, todo se guarda en
    una base de datos PostgreSQL (por ejemplo, Neon). El sitio funciona siempre, sin tu computadora.
    El administrador es la cuenta ADMIN_USUARIO / ADMIN_CONTRASENA y entra con un código
    de verificación de Google Authenticator (o similar). Nadie más puede ser administrador.
  • EN TU COMPUTADORA: sin DATABASE_URL, guarda en la carpeta "datos" y el administrador
    solo entra desde esa computadora.

  Variables de entorno (en la nube):
    DATABASE_URL       conexión a PostgreSQL (la copias de Neon)
    ADMIN_USUARIO      tu usuario de administrador (minúsculas, sin espacios)
    ADMIN_CONTRASENA   tu contraseña de administrador (la primera vez)
    ADMIN_RESTABLECER  pon "1" solo si perdiste tu contraseña o tu celular: vuelve a usar
                       ADMIN_CONTRASENA y te pide configurar de nuevo el código. Luego bórrala.
*/
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os'), { spawn } = require('child_process');

const PUERTO = +process.env.PORT || 3000;
const BASE = __dirname, PUB = path.join(BASE, 'public');
const NUBE = !!process.env.DATABASE_URL;
/* Cuenta de administrador: vharris. La contraseña está guardada solo cifrada (no se puede leer).
   Puedes cambiarla con las variables ADMIN_USUARIO / ADMIN_CONTRASENA en tu hosting. */
const ADMIN_U = String(process.env.ADMIN_USUARIO || 'vharris').trim().toLowerCase();
const ADMIN_PW_CIFRADA = {"salt": "bbe9af84a676a8f057c28ed1de2cf9c3", "hash": "833046e6b413258ecd4b81905a0805c6c77642d4812ba75a0f4527c3203eaaf6372765649e4bb972d7eda4efdd4bc004bdaf6fcf11824a56c13fd6356b37efc7"};

/* =================== almacenamiento =================== */
function almacenArchivos() {
  const DATOS = path.join(BASE, 'datos'), USU = path.join(DATOS, 'usuarios'), SOL = path.join(DATOS, 'solicitudes.json'), SESF = path.join(DATOS, 'sesiones.json');
  fs.mkdirSync(USU, { recursive: true });
  const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
  const escribir = (f, o) => { const t = JSON.stringify(o, null, 1), tmp = f + '.tmp'; try { fs.writeFileSync(tmp, t); fs.renameSync(tmp, f); } catch (e) { fs.writeFileSync(f, t); try { fs.unlinkSync(tmp); } catch (_) {} } };
  const dirU = u => path.join(USU, u), pf = u => path.join(dirU(u), 'perfil.json'), ff = u => path.join(dirU(u), 'finanzas.json'), ed = u => path.join(dirU(u), 'estados');
  const SES = new Map(Object.entries(leer(SESF, {})));
  const guardarSes = () => { const o = {}; for (const [k, v] of SES) if (v.exp > Date.now()) o[k] = v; escribir(SESF, o); };
  return {
    donde: DATOS,
    async perfil(u) { return okUser(u) ? leer(pf(u), null) : null; },
    async guardarPerfil(p) { fs.mkdirSync(ed(p.usuario), { recursive: true }); escribir(pf(p.usuario), p); },
    async usuarios() { return fs.readdirSync(USU).filter(u => okUser(u) && fs.existsSync(pf(u))).map(u => leer(pf(u), null)).filter(Boolean); },
    async eliminar(u) { const d = path.join(DATOS, 'eliminados', u + '-' + Date.now()); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.renameSync(dirU(u), d); },
    async finanzas(u) { return leer(ff(u), null); },
    async guardarFinanzas(u, f) { escribir(ff(u), f); },
    async estados(u) { const d = ed(u); if (!fs.existsSync(d)) return []; return fs.readdirSync(d).filter(f => !f.startsWith('.')).map(f => { const s = fs.statSync(path.join(d, f)); return { archivo: f, bytes: s.size, fecha: s.mtime.toISOString() }; }).sort((a, b) => a.fecha < b.fecha ? 1 : -1); },
    async estado(u, f) { const r = path.join(ed(u), f); return fs.existsSync(r) ? fs.readFileSync(r) : null; },
    async existeEstado(u, f) { return fs.existsSync(path.join(ed(u), f)); },
    async guardarEstado(u, f, buf) { fs.mkdirSync(ed(u), { recursive: true }); fs.writeFileSync(path.join(ed(u), f), buf); },
    async borrarEstado(u, f) { const r = path.join(ed(u), f); if (!fs.existsSync(r)) return false; fs.unlinkSync(r); return true; },
    async solicitudes() { return leer(SOL, []); },
    async guardarSolicitudes(l) { escribir(SOL, l); },
    async sesion(t) { return SES.get(t) || null; },
    async crearSesion(t, s) { SES.set(t, s); guardarSes(); },
    async borrarSesion(t) { SES.delete(t); guardarSes(); },
    async borrarSesionesDe(u, excepto) { let c = false; for (const [k, v] of SES) if (v.u === u && k !== excepto) { SES.delete(k); c = true; } if (c) guardarSes(); },
    async guardarRespaldo(o) { const d = path.join(DATOS, 'respaldos'); fs.mkdirSync(d, { recursive: true }); escribir(path.join(d, 'respaldo-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'), o); }
  };
}

function almacenPostgres() {
  let pg; try { pg = require('pg'); } catch (e) { console.error('\n  Falta la librería "pg". Ejecuta: npm install\n'); process.exit(1); }
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL);
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: local ? false : { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 30000 });
  pool.on('error', e => console.error('Base de datos:', e.message));
  const q = (s, v) => pool.query(s, v);
  const listo = q(`
    CREATE TABLE IF NOT EXISTS usuarios (usuario TEXT PRIMARY KEY, perfil JSONB NOT NULL, finanzas JSONB, eliminado TIMESTAMPTZ);
    CREATE TABLE IF NOT EXISTS estados (usuario TEXT NOT NULL, archivo TEXT NOT NULL, bytes INT NOT NULL, fecha TIMESTAMPTZ NOT NULL DEFAULT now(), datos BYTEA NOT NULL, PRIMARY KEY (usuario, archivo));
    CREATE TABLE IF NOT EXISTS solicitudes (id TEXT PRIMARY KEY, datos JSONB NOT NULL, fecha TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS sesiones (token TEXT PRIMARY KEY, usuario TEXT NOT NULL, exp BIGINT NOT NULL);
    CREATE TABLE IF NOT EXISTS respaldos (id SERIAL PRIMARY KEY, fecha TIMESTAMPTZ NOT NULL DEFAULT now(), datos JSONB NOT NULL);
  `);
  const w = fn => async (...a) => { await listo; return fn(...a); };
  return {
    donde: 'base de datos PostgreSQL',
    listo,
    perfil: w(async u => (await q('SELECT perfil FROM usuarios WHERE usuario=$1 AND eliminado IS NULL', [u])).rows[0]?.perfil || null),
    guardarPerfil: w(async p => { await q('INSERT INTO usuarios (usuario, perfil) VALUES ($1,$2) ON CONFLICT (usuario) DO UPDATE SET perfil=EXCLUDED.perfil, eliminado=NULL', [p.usuario, p]); }),
    usuarios: w(async () => (await q('SELECT perfil FROM usuarios WHERE eliminado IS NULL ORDER BY usuario')).rows.map(r => r.perfil)),
    eliminar: w(async u => { await q("UPDATE usuarios SET eliminado=now(), usuario=usuario||'~'||extract(epoch from now())::bigint WHERE usuario=$1", [u]); await q("UPDATE estados SET usuario=usuario||'~eliminado' WHERE usuario=$1", [u]); }),
    finanzas: w(async u => (await q('SELECT finanzas FROM usuarios WHERE usuario=$1 AND eliminado IS NULL', [u])).rows[0]?.finanzas || null),
    guardarFinanzas: w(async (u, f) => { await q('UPDATE usuarios SET finanzas=$2 WHERE usuario=$1', [u, f]); }),
    estados: w(async u => (await q('SELECT archivo, bytes, fecha FROM estados WHERE usuario=$1 ORDER BY fecha DESC', [u])).rows.map(r => ({ archivo: r.archivo, bytes: r.bytes, fecha: new Date(r.fecha).toISOString() }))),
    estado: w(async (u, f) => (await q('SELECT datos FROM estados WHERE usuario=$1 AND archivo=$2', [u, f])).rows[0]?.datos || null),
    existeEstado: w(async (u, f) => (await q('SELECT 1 FROM estados WHERE usuario=$1 AND archivo=$2', [u, f])).rowCount > 0),
    guardarEstado: w(async (u, f, buf) => { await q('INSERT INTO estados (usuario, archivo, bytes, datos) VALUES ($1,$2,$3,$4)', [u, f, buf.length, buf]); }),
    borrarEstado: w(async (u, f) => (await q('DELETE FROM estados WHERE usuario=$1 AND archivo=$2', [u, f])).rowCount > 0),
    solicitudes: w(async () => (await q('SELECT datos FROM solicitudes ORDER BY fecha')).rows.map(r => r.datos)),
    guardarSolicitudes: w(async l => { const c = await pool.connect(); try { await c.query('BEGIN'); await c.query('DELETE FROM solicitudes'); for (const s of l) await c.query('INSERT INTO solicitudes (id, datos, fecha) VALUES ($1,$2,$3)', [s.id, s, s.fecha]); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } }),
    sesion: w(async t => { const r = (await q('SELECT usuario, exp FROM sesiones WHERE token=$1', [t])).rows[0]; return r ? { u: r.usuario, exp: +r.exp } : null; }),
    crearSesion: w(async (t, s) => { await q('INSERT INTO sesiones (token, usuario, exp) VALUES ($1,$2,$3)', [t, s.u, s.exp]); await q('DELETE FROM sesiones WHERE exp < $1', [Date.now()]); }),
    borrarSesion: w(async t => { await q('DELETE FROM sesiones WHERE token=$1', [t]); }),
    borrarSesionesDe: w(async (u, ex) => { await q('DELETE FROM sesiones WHERE usuario=$1 AND token<>$2', [u, ex || '']); }),
    guardarRespaldo: w(async o => { await q('INSERT INTO respaldos (datos) VALUES ($1)', [o]); await q('DELETE FROM respaldos WHERE id NOT IN (SELECT id FROM respaldos ORDER BY id DESC LIMIT 30)'); })
  };
}

const okUser = u => typeof u === 'string' && /^[a-z0-9._-]{3,30}$/.test(u);
const DB = NUBE ? almacenPostgres() : almacenArchivos();

/* =================== Excel =================== */
let EXCEL = null; const excel = () => EXCEL || (EXCEL = require('./excel'));
async function personas() { const l = []; for (const p of await DB.usuarios()) l.push({ perfil: p, finanzas: await DB.finanzas(p.usuario) }); return l; }
const pubPersonas = async () => (await personas()).map(x => ({ perfil: publico(x.perfil), finanzas: x.finanzas }));
const nombreExcel = () => 'Finanzas personales ' + new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }) + '.xlsx';
function enviarExcel(res, buf, nombre) {
  res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(nombre), 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
/* En tu PC: el Excel se guarda solo en la carpeta EXCEL cada vez que alguien hace un cambio */
let tExcel = null;
function programarExcel() {
  if (NUBE) return;
  clearTimeout(tExcel);
  tExcel = setTimeout(async () => {
    try {
      const dir = path.join(BASE, 'EXCEL'); fs.mkdirSync(dir, { recursive: true });
      const buf = await excel().generar(await pubPersonas());
      try { fs.writeFileSync(path.join(dir, 'Finanzas personales.xlsx'), buf); }
      catch (e) { fs.writeFileSync(path.join(dir, 'Finanzas personales (más reciente).xlsx'), buf); console.log('  El Excel estaba abierto: guardé la versión nueva como "Finanzas personales (más reciente).xlsx".'); }
    } catch (e) { console.log('  No se pudo guardar el Excel: ' + e.message); }
  }, 4000);
}
if (!NUBE) for (const k of ['guardarPerfil', 'guardarFinanzas', 'eliminar']) { const f = DB[k]; DB[k] = async (...a) => { const r = await f(...a); programarExcel(); return r; }; }
const CLAVE_EXCEL = String(process.env.EXCEL_CLAVE || '');

/* =================== seguridad =================== */
function cifrar(t) { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: crypto.scryptSync(String(t), salt, 64).toString('hex') }; }
function verificar(t, h) { if (!h || !h.salt) return false; const a = crypto.scryptSync(String(t), h.salt, 64), b = Buffer.from(h.hash, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const normal = s => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');
const tempPass = () => { const c = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (const b of crypto.randomBytes(8)) s += c[b % c.length]; return s; };
const validarPass = p => typeof p === 'string' && p.length >= 6 && p.length <= 100;

/* código de 6 dígitos (TOTP, compatible con Google Authenticator, Microsoft Authenticator, Authy) */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) { let bits = 0, val = 0, out = ''; for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(val << (5 - bits)) & 31]; return out; }
function desdeBase32(s) { s = String(s).replace(/=+$/, '').toUpperCase(); let bits = 0, val = 0; const out = []; for (const c of s) { const i = B32.indexOf(c); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secreto, paso) { const k = desdeBase32(secreto), b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(paso)); const h = crypto.createHmac('sha1', k).update(b).digest(), o = h[h.length - 1] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); }
function codigoOk(secreto, cod) { cod = String(cod || '').replace(/\D/g, ''); if (cod.length !== 6) return false; const p = Math.floor(Date.now() / 30000); for (const d of [-1, 0, 1]) if (crypto.timingSafeEqual(Buffer.from(totp(secreto, p + d)), Buffer.from(cod))) return true; return false; }

const FALLOS = new Map();
const bloqueado = k => { const f = FALLOS.get(k); return f && f.hasta > Date.now(); };
function fallo(k, max, min) { const f = FALLOS.get(k) || { n: 0, hasta: 0, desde: Date.now() }; if (Date.now() - f.desde > 3600e3) { f.n = 0; f.desde = Date.now(); } f.n++; if (f.n >= (max || 5)) { f.hasta = Date.now() + (min || 10) * 60e3; f.n = 0; } FALLOS.set(k, f); }

function esLocal(req) {
  const a = req.socket.remoteAddress || '';
  const loop = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  const reenv = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['cf-ray'] || req.headers['x-forwarded-host'];
  return loop && !reenv && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
}
const ipDe = req => String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');
const segura = req => (req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https' ? '; Secure' : '';

/* ¿quién es administrador?  En la nube: solo ADMIN_USUARIO.  En tu PC: la cuenta admin, y solo desde esa PC. */
const esAdmin = p => !!p && p.rol === 'admin' && p.usuario === ADMIN_U;
const adminPuedeAqui = (p, req) => NUBE ? true : esLocal(req);
async function hayAdmin() { return (await DB.usuarios()).some(esAdmin); }

const DURA = 30 * 24 * 3600e3;
const TICKETS = new Map(); // inicio de sesión del admin a medio camino (falta el código)
async function crearSes(res, req, u, extra) {
  const t = crypto.randomBytes(32).toString('hex');
  await DB.crearSesion(t, { u, exp: Date.now() + DURA });
  return Object.assign({ 'Set-Cookie': `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${DURA / 1000}${segura(req)}` }, extra || {});
}
function cookie(req, n) { const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + n + '=([^;]+)')); return m ? m[1] : null; }
async function quien(req) {
  const t = cookie(req, 'sid'); if (!t) return null;
  const s = await DB.sesion(t);
  if (!s || s.exp < Date.now()) return null;
  const p = await DB.perfil(s.u);
  if (!p || p.activo === false) return null;
  if (p.rol === 'admin' && (!esAdmin(p) || !adminPuedeAqui(p, req))) return null;
  return { t, p };
}
const publico = p => p && ({ usuario: p.usuario, nombre: p.nombre, correo: p.correo || '', rol: esAdmin(p) ? 'admin' : 'usuario', activo: p.activo !== false,
  creado: p.creado, ultimoAcceso: p.ultimoAcceso || null, pregunta: p.pregunta || '', debeCambiar: !!p.debeCambiar });

/* =================== http =================== */
function json(res, code, obj, extra) {
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, extra || {}));
  res.end(JSON.stringify(obj));
}
const err = (res, code, msg) => json(res, code, { error: msg });
function cuerpo(req, max) {
  return new Promise((ok, mal) => {
    let n = 0; const partes = [];
    req.on('data', c => { n += c.length; if (n > max) { mal(new Error('El archivo es demasiado grande')); req.destroy(); } else partes.push(c); });
    req.on('end', () => { try { const s = Buffer.concat(partes).toString('utf8'); ok(s ? JSON.parse(s) : {}); } catch (e) { mal(new Error('Datos inválidos')); } });
    req.on('error', mal);
  });
}
const TIPOS = { '.html': 'text/html; charset=utf-8', '.pdf': 'application/pdf', '.xml': 'application/xml; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel', '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.webmanifest': 'application/manifest+json', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const SUBIBLES = ['.html', '.pdf', '.xml', '.png', '.jpg', '.jpeg', '.webp', '.xlsx', '.xls', '.csv', '.txt', '.docx'];
function nombreArchivo(n) {
  let s = path.basename(String(n || 'estado')).replace(/[^\wáéíóúñÁÉÍÓÚÑüÜ .()-]/g, '_').replace(/^\.+/, '').slice(0, 120);
  if (!s) s = 'estado';
  if (!SUBIBLES.includes(path.extname(s).toLowerCase())) s += '.pdf';
  return s;
}
async function enviarEstado(res, u, f, descargar) {
  const nom = path.basename(String(f || ''));
  const buf = nom && !nom.startsWith('.') ? await DB.estado(u, nom) : null;
  if (!buf) return err(res, 404, 'No existe ese estado de cuenta');
  res.writeHead(200, {
    'Content-Type': TIPOS[path.extname(nom).toLowerCase()] || 'application/octet-stream',
    'Content-Disposition': (descargar ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(nom),
    'Content-Security-Policy': 'sandbox allow-scripts allow-modals allow-popups allow-downloads',
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Length': buf.length
  });
  res.end(buf);
}
/* guardar finanzas con número de versión: si se editó en otro lado mientras alguien estaba sin internet,
   se guarda un respaldo de la versión del servidor antes de reemplazarla */
async function guardarConVersion(u, nueva, baseRev, quien) {
  const cur = await DB.finanzas(u), rev = (cur && +cur._rev) || 0;
  if (cur && baseRev != null && +baseRev !== rev) await DB.guardarRespaldo({ fecha: new Date().toISOString(), motivo: 'cambios hechos sin internet por ' + quien + ' reemplazaron una versión más nueva', usuario: u, servidor: cur });
  nueva._rev = rev + 1; await DB.guardarFinanzas(u, nueva); return nueva._rev;
}
/* descargas: el sitio pide el archivo, el servidor lo arma y da un enlace directo (funciona en celulares) */
const DESCARGAS = new Map();
const TIPOS_DESC = { pdf: 'application/pdf', xml: 'application/xml; charset=utf-8', csv: 'text/csv; charset=utf-8' };
async function armarEstado(formato, datos) { const E = require('./estado'); const f = ['pdf', 'xml', 'csv'].includes(formato) ? formato : 'pdf'; return { buf: await E[f](datos), nombre: E.nombreArchivo(datos, f), tipo: TIPOS_DESC[f] }; }
function guardarDescarga(u, a) { const now = Date.now(); for (const [k, v] of DESCARGAS) if (v.exp < now) DESCARGAS.delete(k); const t = crypto.randomBytes(18).toString('hex'); DESCARGAS.set(t, { u, ...a, exp: now + 10 * 60e3 }); return '/api/descarga/' + t; }
async function guardarEstado(u, nombre, base64) {
  let nom = nombreArchivo(nombre); const ext = path.extname(nom), raiz = nom.slice(0, -ext.length); let i = 2;
  while (await DB.existeEstado(u, nom)) nom = `${raiz} (${i++})${ext}`;
  await DB.guardarEstado(u, nom, Buffer.from(String(base64 || ''), 'base64'));
  return nom;
}

/* =================== rutas =================== */
async function rutas(req, res, url) {
  const m = req.method, p = url.pathname;

  if (m === 'GET' && p === '/api/sistema') return json(res, 200, { hayAdmin: await hayAdmin(), local: esLocal(req), nube: NUBE });

  if (m === 'POST' && p === '/api/registro') {
    const b = await cuerpo(req, 1e5), u = String(b.usuario || '').trim().toLowerCase(), ip = 'reg:' + ipDe(req);
    if (bloqueado(ip)) return err(res, 429, 'Se crearon demasiadas cuentas desde esta conexión. Intenta más tarde.');
    if (!okUser(u)) return err(res, 400, 'El usuario debe tener de 3 a 30 letras minúsculas, números, punto, guion o guion bajo (sin espacios ni acentos).');
    if (await DB.perfil(u) || u === ADMIN_U) return err(res, 409, 'Ese usuario ya existe, elige otro.');
    if (!String(b.nombre || '').trim()) return err(res, 400, 'Escribe tu nombre.');
    if (!validarPass(b.contrasena)) return err(res, 400, 'La contraseña debe tener al menos 6 caracteres.');
    if (!String(b.pregunta || '').trim() || !normal(b.respuesta)) return err(res, 400, 'Elige una pregunta de seguridad y escribe tu respuesta.');
    fallo(ip, 6, 60);
    const ahora = new Date().toISOString();
    const per = { usuario: u, nombre: String(b.nombre).trim().slice(0, 80), correo: String(b.correo || '').trim().slice(0, 120), rol: 'usuario', activo: true,
      creado: ahora, ultimoAcceso: ahora, pw: cifrar(b.contrasena), pregunta: String(b.pregunta).trim().slice(0, 150), resp: cifrar(normal(b.respuesta)) };
    await DB.guardarPerfil(per);
    return json(res, 200, { yo: publico(per) }, await crearSes(res, req, u));
  }

  if (m === 'POST' && p === '/api/login') {
    const b = await cuerpo(req, 1e5), u = String(b.usuario || '').trim().toLowerCase();
    if (bloqueado('l:' + u)) return err(res, 429, 'Demasiados intentos. Espera 10 minutos e inténtalo de nuevo.');
    const per = okUser(u) && await DB.perfil(u);
    if (!per || !verificar(b.contrasena, per.pw)) { fallo('l:' + u); return err(res, 401, 'Usuario o contraseña incorrectos.'); }
    if (per.activo === false) return err(res, 403, 'Tu cuenta está desactivada. Habla con el administrador.');
    if (b.admin && !esAdmin(per)) { fallo('l:' + u); return err(res, 403, 'Esta cuenta no es de administrador. Entra desde "Iniciar sesión".'); }
    if (per.rol === 'admin' && !adminPuedeAqui(per, req)) return err(res, 403, 'La cuenta de administrador solo puede entrar desde la computadora donde está instalado el sitio.');
    FALLOS.delete('l:' + u);
    if (NUBE && esAdmin(per)) {   // el administrador necesita además su código de 6 dígitos
      const ticket = crypto.randomBytes(24).toString('hex');
      if (!per.totp) {
        const secreto = per.totpPend || base32(crypto.randomBytes(20));
        per.totpPend = secreto; await DB.guardarPerfil(per);
        TICKETS.set(ticket, { u, exp: Date.now() + 10 * 60e3 });
        const otpauth = `otpauth://totp/${encodeURIComponent('Finanzas personales:' + u)}?secret=${secreto}&issuer=${encodeURIComponent('Finanzas personales')}`;
        return json(res, 200, { paso: 'configurar2fa', ticket, secreto, otpauth });
      }
      TICKETS.set(ticket, { u, exp: Date.now() + 5 * 60e3 });
      return json(res, 200, { paso: 'codigo', ticket });
    }
    per.ultimoAcceso = new Date().toISOString(); await DB.guardarPerfil(per);
    return json(res, 200, { yo: publico(per) }, await crearSes(res, req, u));
  }
  if (m === 'POST' && p === '/api/login/codigo') {
    const b = await cuerpo(req, 1e4), tk = TICKETS.get(String(b.ticket || ''));
    if (!tk || tk.exp < Date.now()) return err(res, 401, 'Se venció el tiempo. Vuelve a escribir tu usuario y contraseña.');
    if (bloqueado('c:' + tk.u)) return err(res, 429, 'Demasiados códigos incorrectos. Espera 10 minutos.');
    const per = await DB.perfil(tk.u);
    const sec = per && (per.totp || per.totpPend);
    if (!sec || !codigoOk(sec, b.codigo)) { fallo('c:' + tk.u); return err(res, 401, 'El código no es correcto. Usa el que aparece ahora en tu app de autenticación.'); }
    TICKETS.delete(String(b.ticket)); FALLOS.delete('c:' + tk.u);
    if (!per.totp) { per.totp = per.totpPend; delete per.totpPend; }
    per.ultimoAcceso = new Date().toISOString(); await DB.guardarPerfil(per);
    return json(res, 200, { yo: publico(per) }, await crearSes(res, req, per.usuario));
  }

  if (m === 'POST' && p === '/api/olvide/pregunta') {
    const b = await cuerpo(req, 1e5), u = String(b.usuario || '').trim().toLowerCase(), per = okUser(u) && await DB.perfil(u);
    if (!per) return err(res, 404, 'No encontramos ese usuario.');
    if (per.rol === 'admin') return err(res, 403, 'La cuenta de administrador no se recupera por aquí.');
    return json(res, 200, { pregunta: per.pregunta || '' });
  }
  if (m === 'POST' && p === '/api/olvide/restablecer') {
    const b = await cuerpo(req, 1e5), u = String(b.usuario || '').trim().toLowerCase(), per = okUser(u) && await DB.perfil(u);
    if (!per) return err(res, 404, 'No encontramos ese usuario.');
    if (per.rol === 'admin') return err(res, 403, 'La cuenta de administrador no se recupera por aquí.');
    if (bloqueado('r:' + u)) return err(res, 429, 'Demasiados intentos. Espera 10 minutos o pide ayuda al administrador.');
    if (!verificar(normal(b.respuesta), per.resp)) { fallo('r:' + u); return err(res, 401, 'La respuesta no coincide.'); }
    if (!validarPass(b.nueva)) return err(res, 400, 'La nueva contraseña debe tener al menos 6 caracteres.');
    FALLOS.delete('r:' + u);
    per.pw = cifrar(b.nueva); per.debeCambiar = false; await DB.guardarPerfil(per); await DB.borrarSesionesDe(u);
    return json(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/olvide/solicitar') {
    const b = await cuerpo(req, 1e5), u = String(b.usuario || '').trim().toLowerCase(), per = okUser(u) && await DB.perfil(u);
    if (!per || per.rol === 'admin') return err(res, 404, 'No encontramos ese usuario.');
    if (bloqueado('s:' + ipDe(req))) return err(res, 429, 'Demasiadas solicitudes. Intenta más tarde.');
    const lista = await DB.solicitudes();
    if (lista.filter(s => s.usuario === u && !s.atendida).length >= 3) return err(res, 429, 'Ya tienes solicitudes pendientes; el administrador te contactará.');
    fallo('s:' + ipDe(req), 10, 60);
    lista.push({ id: crypto.randomBytes(6).toString('hex'), usuario: u, mensaje: String(b.mensaje || '').slice(0, 500), contacto: String(b.contacto || '').slice(0, 120), fecha: new Date().toISOString(), atendida: false });
    await DB.guardarSolicitudes(lista.slice(-500));
    return json(res, 200, { ok: true });
  }

  if (m === 'GET' && p === '/api/excel') {   // descarga con clave (para ACTUALIZAR EXCEL.bat)
    const k = String(req.headers['x-clave'] || ''), ip = 'x:' + ipDe(req);
    if (bloqueado(ip)) return err(res, 429, 'Demasiados intentos.');
    if (CLAVE_EXCEL.length < 16 || k.length !== CLAVE_EXCEL.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(CLAVE_EXCEL))) { fallo(ip, 5, 30); return err(res, 401, CLAVE_EXCEL.length < 16 ? 'Falta configurar EXCEL_CLAVE (mínimo 16 caracteres) en el servidor.' : 'Clave incorrecta.'); }
    return enviarExcel(res, await excel().generar(await pubPersonas()), nombreExcel());
  }

  /* --- con sesión --- */
  const yo = await quien(req);
  if (!yo) return err(res, 401, 'Inicia sesión para continuar.');
  const U = yo.p.usuario;

  if (m === 'GET' && p === '/api/yo') return json(res, 200, { yo: publico(yo.p) });
  if (m === 'POST' && p === '/api/logout') { await DB.borrarSesion(yo.t); return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' + segura(req) }); }
  if (m === 'GET' && p === '/api/finanzas') return json(res, 200, { finanzas: await DB.finanzas(U) });
  if (m === 'PUT' && p === '/api/finanzas') { const b = await cuerpo(req, 8e6); if (!b.finanzas || !Array.isArray(b.finanzas.tx)) return err(res, 400, 'Datos inválidos'); return json(res, 200, { ok: true, rev: await guardarConVersion(U, b.finanzas, b.baseRev, U) }); }
  if (m === 'POST' && p === '/api/contrasena') {
    const b = await cuerpo(req, 1e5);
    if (!verificar(b.actual, yo.p.pw)) return err(res, 401, 'Tu contraseña actual no es correcta.');
    if (!validarPass(b.nueva)) return err(res, 400, 'La nueva contraseña debe tener al menos 6 caracteres.');
    yo.p.pw = cifrar(b.nueva); yo.p.debeCambiar = false; await DB.guardarPerfil(yo.p); await DB.borrarSesionesDe(U, yo.t);
    return json(res, 200, { yo: publico(yo.p) });
  }
  if (m === 'POST' && p === '/api/perfil') {
    const b = await cuerpo(req, 1e5);
    if (!verificar(b.contrasena, yo.p.pw)) return err(res, 401, 'Tu contraseña no es correcta.');
    if (b.nombre) yo.p.nombre = String(b.nombre).trim().slice(0, 80);
    if (b.correo !== undefined) yo.p.correo = String(b.correo).trim().slice(0, 120);
    if (b.pregunta && normal(b.respuesta)) { yo.p.pregunta = String(b.pregunta).trim().slice(0, 150); yo.p.resp = cifrar(normal(b.respuesta)); }
    await DB.guardarPerfil(yo.p);
    return json(res, 200, { yo: publico(yo.p) });
  }
  if (m === 'POST' && p === '/api/importar') {   // leer un estado de cuenta del banco
    if (bloqueado('i:' + U)) return err(res, 429, 'Espera un momento antes de leer otro archivo.');
    fallo('i:' + U, 40, 10);
    const b = await cuerpo(req, 28e6);
    try { return json(res, 200, await require('./importar').leer(b.nombre, Buffer.from(String(b.base64 || ''), 'base64'))); }
    catch (e) { console.error('importar:', e.message); return err(res, 400, 'No pude leer ese archivo. Prueba con el Excel o CSV que da tu banca en línea.'); }
  }
  if (m === 'POST' && p === '/api/estado/descarga') {
    if (bloqueado('d:' + U)) return err(res, 429, 'Espera un momento antes de descargar otro archivo.');
    fallo('d:' + U, 60, 5);
    const b = await cuerpo(req, 6e6);
    try { return json(res, 200, { url: guardarDescarga(U, await armarEstado(String(b.formato || 'pdf'), b.datos)) }); }
    catch (e) { console.error('estado:', e.message); return err(res, 400, 'No se pudo generar el archivo: ' + e.message); }
  }
  let dm = p.match(/^\/api\/descarga\/([a-f0-9]{36})$/);
  if (m === 'GET' && dm) {
    const a = DESCARGAS.get(dm[1]);
    if (!a || a.exp < Date.now() || a.u !== U) return err(res, 404, 'El enlace ya venció. Vuelve a generar el archivo.');
    res.writeHead(200, { 'Content-Type': a.tipo, 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(a.nombre), 'Content-Length': a.buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(a.buf);
  }
  const esHtml = f => /\.html?$/i.test(String(f || ''));
  if (m === 'GET' && p === '/api/estados') return json(res, 200, { estados: (await DB.estados(U)).filter(f => !esHtml(f.archivo)) });
  if (m === 'GET' && p === '/api/estados/archivo' && esHtml(url.searchParams.get('f'))) return err(res, 404, 'Ese archivo ya no está disponible.');
  if (m === 'GET' && p === '/api/estados/archivo') return enviarEstado(res, U, url.searchParams.get('f'), url.searchParams.get('d'));

  /* --- administrador --- */
  if (!p.startsWith('/api/admin/')) return err(res, 404, 'No encontrado');
  if (!esAdmin(yo.p) || !adminPuedeAqui(yo.p, req)) return err(res, 403, 'Solo el administrador puede hacer esto.');
  if (m === 'GET' && p === '/api/admin/sistema') return json(res, 200, { link: LINK, compartiendo: COMPARTIR, estadoTunel: ESTADO_TUNEL, nube: NUBE, claveExcel: CLAVE_EXCEL.length >= 16 });
  if (m === 'GET' && p === '/api/admin/usuarios') {
    const lista = await DB.usuarios(), out = [];
    for (const per of lista) out.push({ perfil: publico(per), finanzas: await DB.finanzas(per.usuario) });
    return json(res, 200, { usuarios: out });
  }
  if (m === 'GET' && p === '/api/admin/excel') return enviarExcel(res, await excel().generar(await pubPersonas()), nombreExcel());
  if (m === 'POST' && p === '/api/admin/excel') {
    const b = await cuerpo(req, 30e6);
    let r; try { r = await excel().leer(Buffer.from(String(b.base64 || ''), 'base64'), await pubPersonas()); }
    catch (e) { return err(res, 400, 'No se pudo leer el archivo. Asegúrate de que sea el Excel (.xlsx) descargado del panel.'); }
    if (r.errores.length) return json(res, 400, { error: 'El Excel tiene datos por corregir. No se cambió nada.', errores: r.errores, avisos: r.avisos || [] });
    await DB.guardarRespaldo({ fecha: new Date().toISOString(), motivo: 'antes de subir Excel', personas: await personas() });
    let n = 0, movs = 0;
    for (const [u, c] of r.cambios) {
      const per = await DB.perfil(u); if (!per) continue;
      per.nombre = c.perfil.nombre.slice(0, 80); per.correo = c.perfil.correo.slice(0, 120);
      if (u !== U && per.activo !== c.perfil.activo) { per.activo = c.perfil.activo; if (!per.activo) await DB.borrarSesionesDe(u); }
      await DB.guardarPerfil(per); c.finanzas._rev = (((await DB.finanzas(u)) || {})._rev || 0) + 1; await DB.guardarFinanzas(u, c.finanzas); n++; movs += c.finanzas.tx.length;
    }
    return json(res, 200, { ok: true, usuarios: n, movimientos: movs, avisos: r.avisos });
  }
  if (m === 'GET' && p === '/api/admin/solicitudes') return json(res, 200, { solicitudes: (await DB.solicitudes()).slice(-200).reverse() });
  let r = p.match(/^\/api\/admin\/solicitudes\/([a-f0-9]+)$/);
  if (r && m === 'POST') { const l = await DB.solicitudes(), s = l.find(x => x.id === r[1]); if (!s) return err(res, 404, 'No existe'); s.atendida = true; s.atendidaEl = new Date().toISOString(); await DB.guardarSolicitudes(l); return json(res, 200, { ok: true }); }

  r = p.match(/^\/api\/admin\/usuarios\/([a-z0-9._-]{3,30})(\/.*)?$/);
  const per = r && await DB.perfil(r[1]);
  if (!per) return err(res, 404, 'Ese usuario no existe');
  const u = r[1], sub = r[2] || '';

  if (sub === '' && m === 'GET') return json(res, 200, { perfil: publico(per), finanzas: await DB.finanzas(u), estados: await DB.estados(u) });
  if (sub === '' && m === 'PUT') {
    const b = await cuerpo(req, 1e5);
    if (b.nombre) per.nombre = String(b.nombre).trim().slice(0, 80);
    if (b.correo !== undefined) per.correo = String(b.correo).trim().slice(0, 120);
    if (typeof b.activo === 'boolean') { if (u === U && !b.activo) return err(res, 400, 'No puedes desactivar tu propia cuenta.'); per.activo = b.activo; if (!b.activo) await DB.borrarSesionesDe(u); }
    await DB.guardarPerfil(per);
    return json(res, 200, { perfil: publico(per) });
  }
  if (sub === '' && m === 'DELETE') { if (u === U) return err(res, 400, 'No puedes eliminar tu propia cuenta.'); await DB.borrarSesionesDe(u); await DB.eliminar(u); return json(res, 200, { ok: true }); }
  if (sub === '/finanzas' && m === 'PUT') { const b = await cuerpo(req, 8e6); if (!b.finanzas || !Array.isArray(b.finanzas.tx)) return err(res, 400, 'Datos inválidos'); return json(res, 200, { ok: true, rev: await guardarConVersion(u, b.finanzas, b.baseRev, U) }); }
  if (sub === '/contrasena' && m === 'POST') {
    if (per.rol === 'admin') return err(res, 403, 'La contraseña del administrador no se cambia desde aquí.');
    const nueva = tempPass(); per.pw = cifrar(nueva); per.debeCambiar = true; await DB.guardarPerfil(per); await DB.borrarSesionesDe(u);
    return json(res, 200, { temporal: nueva });
  }
  if (sub === '/estados' && m === 'GET') return json(res, 200, { estados: await DB.estados(u) });
  if (sub === '/estado' && m === 'POST') {   // el administrador genera y envía el estado de cuenta en los formatos que elija
    const b = await cuerpo(req, 6e6), fs2 = [...new Set((Array.isArray(b.formatos) ? b.formatos : ['pdf']).filter(f => ['pdf', 'xml', 'csv'].includes(f)))];
    if (!fs2.length) return err(res, 400, 'Elige al menos un formato.');
    try { const hechos = []; for (const f of fs2) { const a = await armarEstado(f, b.datos); await DB.borrarEstado(u, nombreArchivo(a.nombre)); hechos.push(await guardarEstado(u, a.nombre, a.buf.toString('base64'))); }
      if (b.reemplaza && /\.html?$/i.test(String(b.reemplaza))) await DB.borrarEstado(u, path.basename(String(b.reemplaza)));
      return json(res, 200, { archivos: hechos, estados: await DB.estados(u) }); }
    catch (e) { return err(res, 400, 'No se pudo generar: ' + e.message); }
  }

  if (sub === '/estado/vista' && m === 'POST') { const b = await cuerpo(req, 6e6); try { return json(res, 200, { url: guardarDescarga(U, await armarEstado(String(b.formato || 'pdf'), b.datos)) }); } catch (e) { return err(res, 400, e.message); } }
  if (sub === '/estados' && m === 'POST') { const b = await cuerpo(req, 25e6); const nom = await guardarEstado(u, b.nombre, b.base64); return json(res, 200, { archivo: nom, estados: await DB.estados(u) }); }
  if (sub === '/estados/archivo' && m === 'GET') return enviarEstado(res, u, url.searchParams.get('f'), url.searchParams.get('d'));
  if (sub === '/estados/archivo' && m === 'DELETE') {
    const nom = path.basename(String(url.searchParams.get('f') || ''));
    if (!nom || !(await DB.borrarEstado(u, nom))) return err(res, 404, 'No existe');
    return json(res, 200, { estados: await DB.estados(u) });
  }
  return err(res, 404, 'No encontrado');
}

/* =================== cuenta del administrador en la nube =================== */
async function prepararAdmin() {
  if (!okUser(ADMIN_U)) { console.log('\n  AVISO: ADMIN_USUARIO no es válido (minúsculas, sin espacios). No habrá administrador.\n'); return; }
  let per = await DB.perfil(ADMIN_U);
  const reset = process.env.ADMIN_RESTABLECER === '1';
  if (!per || reset) {
    const pass = process.env.ADMIN_CONTRASENA;
    if (pass && !validarPass(pass)) { console.log('\n  AVISO: ADMIN_CONTRASENA debe tener al menos 6 caracteres.\n'); return; }
    const ahora = new Date().toISOString();
    per = Object.assign(per || { usuario: ADMIN_U, nombre: 'Víctor Armando Harris', correo: '', creado: ahora, pregunta: '', resp: null }, { rol: 'admin', activo: true, pw: pass ? cifrar(pass) : ADMIN_PW_CIFRADA, pwFija: pass ? undefined : ADMIN_PW_CIFRADA.hash, debeCambiar: false });
    delete per.totp; delete per.totpPend;
    await DB.guardarPerfil(per); await DB.borrarSesionesDe(ADMIN_U);
    console.log(reset ? '  Cuenta de administrador restablecida.' : '  Cuenta de administrador creada: ' + ADMIN_U);
  } else {
    let cambio = false;
    if (per.rol !== 'admin') { per.rol = 'admin'; cambio = true; }
    // si la cuenta se creó antes con otra contraseña, se aplica una vez la contraseña fija del administrador
    if (!process.env.ADMIN_CONTRASENA && per.pwFija !== ADMIN_PW_CIFRADA.hash) { per.pw = ADMIN_PW_CIFRADA; per.pwFija = ADMIN_PW_CIFRADA.hash; per.debeCambiar = false; cambio = true; console.log('  Contraseña de administrador actualizada.'); }
    if (cambio) { await DB.guardarPerfil(per); await DB.borrarSesionesDe(ADMIN_U); }
  }
  for (const x of await DB.usuarios()) if (x.rol === 'admin' && x.usuario !== ADMIN_U) { x.rol = 'usuario'; await DB.guardarPerfil(x); }
}

/* =================== link público desde tu PC (opcional) =================== */
const COMPARTIR = !NUBE && process.env.COMPARTIR === '1';
let LINK = '', ESTADO_TUNEL = COMPARTIR ? 'iniciando' : 'apagado';
const CF = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || BASE, 'FinanzasPersonales', 'cloudflared.exe') : 'cloudflared';
function descargar(url, dest, saltos) {
  return new Promise((ok, mal) => {
    https.get(url, { headers: { 'User-Agent': 'finanzas-personales' } }, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && (saltos || 0) < 6) { r.resume(); return descargar(new URL(r.headers.location, url).href, dest, (saltos || 0) + 1).then(ok, mal); }
      if (r.statusCode !== 200) { r.resume(); return mal(new Error('Descarga fallida: ' + r.statusCode)); }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const tmp = dest + '.parte', f = fs.createWriteStream(tmp);
      r.pipe(f); f.on('finish', () => f.close(() => { fs.renameSync(tmp, dest); ok(); })); f.on('error', mal);
    }).on('error', mal);
  });
}
let TUNEL = null, tVigia = null, fallasLink = 0;
function revisarLink() {   // cada 2 minutos comprueba que el link siga funcionando; si no, crea uno nuevo
  clearInterval(tVigia);
  tVigia = setInterval(() => {
    if (!LINK || !TUNEL) return;
    https.get(LINK + '/salud', { timeout: 15000 }, r => { r.resume(); if (r.statusCode === 200) fallasLink = 0; else fallo2(); }).on('error', fallo2).on('timeout', function () { this.destroy(); });
  }, 120000);
  function fallo2() { if (++fallasLink >= 2) { fallasLink = 0; console.log('  El link dejo de responder. Creando uno nuevo...'); reiniciarTunel(); } }
}
function reiniciarTunel() { const t = TUNEL; TUNEL = null; LINK = ''; ESTADO_TUNEL = 'reconectando'; try { t && t.kill(); } catch (e) {} setTimeout(iniciarTunel, 3000); }
async function iniciarTunel() {
  if (TUNEL) return;
  try { if (process.platform === 'win32' && !fs.existsSync(CF)) { ESTADO_TUNEL = 'descargando'; console.log('  Descargando la herramienta para compartir (solo la primera vez)...'); await descargar('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe', CF); } }
  catch (e) { ESTADO_TUNEL = 'error'; console.log('  No se pudo descargar la herramienta para compartir: ' + e.message + '. Reintentando en 1 minuto...'); setTimeout(iniciarTunel, 60000); return; }
  ESTADO_TUNEL = 'conectando'; console.log('  Creando el link para compartir...');
  const t = spawn(CF, ['tunnel', '--no-autoupdate', '--url', 'http://localhost:' + PUERTO], { windowsHide: true });
  TUNEL = t;
  const espera = setTimeout(() => { if (TUNEL === t && !LINK) { console.log('  Cloudflare no respondio. Reintentando...'); reiniciarTunel(); } }, 60000);
  const leer = d => {
    const txt = String(d), mm = txt.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (mm && mm[0] !== LINK && TUNEL === t) {
      clearTimeout(espera); LINK = mm[0]; ESTADO_TUNEL = 'activo'; fallasLink = 0;
      try { fs.writeFileSync(path.join(BASE, 'LINK PARA COMPARTIR.txt'), 'Link para compartir (cambia cada vez que reinicias el servidor):\r\n\r\n' + LINK + '\r\n\r\nCreado: ' + new Date().toLocaleString('es-MX') + '\r\n'); } catch (e) {}
      console.log('\n  ================================================================');
      console.log('   LINK PARA COMPARTIR:  ' + LINK);
      console.log('   (tarda unos 20 segundos en empezar a funcionar)');
      console.log('  ================================================================\n');
      revisarLink();
    }
    if (/ERR|failed|error/i.test(txt) && !/Cannot determine default/i.test(txt)) console.log('  [link] ' + txt.trim().split('\n')[0].slice(0, 160));
  };
  t.stdout.on('data', leer); t.stderr.on('data', leer);
  t.on('error', e => { ESTADO_TUNEL = 'error'; TUNEL = null; console.log('  No se pudo iniciar el link publico: ' + e.message); });
  t.on('exit', () => { clearTimeout(espera); if (TUNEL === t) { TUNEL = null; LINK = ''; ESTADO_TUNEL = 'reconectando'; console.log('  El link se cerro. Creando uno nuevo en 10 segundos...'); setTimeout(iniciarTunel, 10000); } });
}
process.on('exit', () => { try { TUNEL && TUNEL.kill(); } catch (e) {} });
process.on('SIGINT', () => process.exit());

/* =================== arranque =================== */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/salud') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (url.pathname.startsWith('/api/')) return await rutas(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return err(res, 405, 'No permitido');
    const f = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);
    const ruta = path.join(PUB, f);
    if (!fs.existsSync(ruta) || !fs.statSync(ruta).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('No encontrado'); }
    const cab = { 'Content-Type': TIPOS[path.extname(f)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-cache' };
    if (segura(req)) cab['Strict-Transport-Security'] = 'max-age=15552000';
    res.writeHead(200, cab);
    fs.createReadStream(ruta).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) err(res, 500, /Datos inválidos|demasiado grande/.test(e.message) ? e.message : 'Error del servidor. Intenta de nuevo.');
  }
});

(async () => {
  try { if (DB.listo) await DB.listo; await prepararAdmin(); }
  catch (e) { console.error('\n  No se pudo conectar a la base de datos: ' + e.message + '\n  Revisa la variable DATABASE_URL.\n'); process.exit(1); }
  server.listen(PUERTO, () => {
    console.log('\n  Finanzas personales esta funcionando (' + (NUBE ? 'en la nube' : 'en esta computadora') + ').');
    console.log('  Puerto: ' + PUERTO + ' · Datos en: ' + DB.donde);
    if (!NUBE) {
      console.log('  En esta computadora:      http://localhost:' + PUERTO);
      for (const l of Object.values(os.networkInterfaces())) for (const a of l || []) if (a.family === 'IPv4' && !a.internal) console.log('  Otros en tu misma red:    http://' + a.address + ':' + PUERTO);
      console.log('  No cierres esta ventana mientras la usen. Para apagar: Ctrl + C\n');
      if (COMPARTIR) iniciarTunel();
      programarExcel();
    }
  });
})();
