'use strict';
/*
  Lector de estados de cuenta bancarios.
  Entra: el archivo (CSV, TXT, XLSX, XLS-HTML o PDF).  Sale: lista de movimientos
  { fecha:'AAAA-MM-DD', concepto, monto, tipo:'gasto'|'ingreso' } + avisos.
*/
const path = require('path');

const MESES = { ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, dec: 12 };
const pad = n => String(n).padStart(2, '0');
const sinAc = s => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

function anio2(y) { y = +y; return y < 100 ? 2000 + y : y; }
function valida(y, m, d) { return y > 1990 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31; }
/* Convierte muchas formas de fecha a AAAA-MM-DD. anioDef se usa cuando el banco no escribe el año. */
function aFecha(v, anioDef) {
  if (v == null || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return v.getUTCFullYear() + '-' + pad(v.getUTCMonth() + 1) + '-' + pad(v.getUTCDate());
  if (typeof v === 'number') { if (v > 20000 && v < 80000) return aFecha(new Date(Math.round((v - 25569) * 864e5))); return null; }
  const s = sinAc(v).replace(/\s+/g, ' ');
  let m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/); if (m && valida(+m[1], +m[2], +m[3])) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})\b/); if (m) { const y = anio2(m[3]); if (valida(y, +m[2], +m[1])) return y + '-' + pad(m[2]) + '-' + pad(m[1]); }
  m = s.match(/^(\d{1,2})[-\/. ]?([a-z]{3})[a-z]*\.?[-\/. ]?(\d{2,4})?\b/); if (m && MESES[m[2]]) { const y = m[3] ? anio2(m[3]) : anioDef; if (y && valida(y, MESES[m[2]], +m[1])) return y + '-' + pad(MESES[m[2]]) + '-' + pad(m[1]); }
  m = s.match(/^(\d{1,2})[-\/.](\d{1,2})$/); if (m && anioDef && valida(anioDef, +m[2], +m[1])) return anioDef + '-' + pad(m[2]) + '-' + pad(m[1]);
  return null;
}
/* "$1,234.56", "(1,234.56)", "-1234.56", "1,234.56-", "1.234,56" */
function aMonto(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v).trim(); if (!s) return null;
  let neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bcr\b/i.test(s) && false;
  s = s.replace(/[()$\s]|mxn|mn|usd/gi, '').replace(/^-|-$/g, '');
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  if (/,\d{2}$/.test(s) && /\.\d{3}/.test(s)) s = s.replace(/\./g, '').replace(',', '.');   // 1.234,56
  else if (/^\d+,\d{2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = parseFloat(s); if (isNaN(n)) return null;
  return neg ? -n : n;
}
const esMontoTxt = s => /^\(?-?\$?\s?\d{1,3}(,\d{3})*(\.\d{2})\)?-?$|^\(?-?\$?\s?\d+\.\d{2}\)?-?$/.test(String(s).trim());

/* ---------- tablas (CSV, Excel, Excel-HTML) ---------- */
const H = {
  fecha: /^(fecha|date|dia)|fecha (de )?(la )?oper|fecha mov|f\. ?oper/,
  desc: /descrip|concepto|detalle|movimiento|referencia|leyenda|description|establecimiento|comercio/,
  cargo: /cargo|retiro|debito|debe\b|egreso|salida|withdraw|debit/,
  abono: /abono|deposito|haber|ingreso|entrada|credit(o)?$|deposit/,
  importe: /^(importe|monto|cantidad|amount|valor)/,
  saldo: /saldo|balance/
};
function columnas(enc) {
  const c = {}; enc.forEach((h, i) => {
    const t = sinAc(h); if (!t) return;
    if (H.saldo.test(t)) return;
    if (c.fecha == null && H.fecha.test(t)) { c.fecha = i; return; }
    if (c.cargo == null && H.cargo.test(t)) { c.cargo = i; return; }
    if (c.abono == null && H.abono.test(t) && !/tarjeta/.test(t)) { c.abono = i; return; }
    if (c.importe == null && H.importe.test(t)) { c.importe = i; return; }
    if (c.desc == null && H.desc.test(t)) { c.desc = i; return; }
  });
  return c;
}
function desdeTabla(filas, anioDef) {
  filas = filas.map(r => (r || []).map(x => x == null ? '' : x)).filter(r => r.some(x => String(x).trim() !== ''));
  let col = null, ini = 0;
  for (let i = 0; i < Math.min(filas.length, 40); i++) { const c = columnas(filas[i]); if (c.fecha != null && (c.cargo != null || c.abono != null || c.importe != null)) { col = c; ini = i + 1; break; } }
  if (!col) {   // sin encabezados: adivinar por contenido
    const n = Math.max(...filas.slice(0, 60).map(r => r.length)), muestra = filas.slice(0, 60);
    const prop = f => [...Array(n).keys()].map(j => muestra.filter(r => f(r[j])).length / Math.max(1, muestra.length));
    const pf = prop(x => !!aFecha(x, anioDef)), pm = prop(x => aMonto(x) != null && !aFecha(x, anioDef)), pt = prop(x => typeof x === 'string' && /[a-z]{3}/i.test(x) && !aFecha(x, anioDef));
    const f = pf.indexOf(Math.max(...pf)), t = pt.indexOf(Math.max(...pt));
    const nums = pm.map((p, j) => [p, j]).filter(([p, j]) => p > .3 && j !== f).map(([, j]) => j);
    if (pf[f] < .3 || !nums.length) return { movimientos: [], avisos: ['No encontré columnas de fecha y monto en el archivo.'] };
    col = { fecha: f, desc: t, importe: nums[0] };
  }
  const out = [];
  for (const r of filas.slice(ini)) {
    const fecha = aFecha(r[col.fecha], anioDef); if (!fecha) continue;
    const desc = String(col.desc != null ? r[col.desc] : r.filter((x, j) => j !== col.fecha && typeof x === 'string').join(' ')).replace(/\s+/g, ' ').trim();
    let monto = null, tipo = null;
    const ca = col.cargo != null ? aMonto(r[col.cargo]) : null, ab = col.abono != null ? aMonto(r[col.abono]) : null;
    if (ca) { monto = Math.abs(ca); tipo = 'gasto'; } else if (ab) { monto = Math.abs(ab); tipo = 'ingreso'; }
    else if (col.importe != null) { const im = aMonto(r[col.importe]); if (im) { monto = Math.abs(im); tipo = im < 0 ? 'gasto' : 'ingreso'; } }
    if (!monto) continue;
    out.push({ fecha, concepto: desc.slice(0, 140), monto: Math.round(monto * 100) / 100, tipo });
  }
  return { movimientos: out, avisos: [] };
}
function csvFilas(txt) {
  const primera = txt.split(/\r?\n/).find(l => l.trim()) || '';
  const sep = [',', ';', '\t', '|'].map(s => [s, primera.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const filas = []; let fila = [], campo = '', q = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (q) { if (ch === '"') { if (txt[i + 1] === '"') { campo += '"'; i++; } else q = false; } else campo += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { fila.push(campo); campo = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && txt[i + 1] === '\n') i++; fila.push(campo); filas.push(fila); fila = []; campo = ''; }
    else campo += ch;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
}
function htmlFilas(html) {
  const dec = s => s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(n)).replace(/\s+/g, ' ').trim();
  return [...html.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(m => [...m[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => dec(c[1])));
}
function texto(buf) {
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return buf.slice(3).toString('utf8');
  if (buf[0] === 0xFF && buf[1] === 0xFE) return buf.slice(2).toString('utf16le');
  const u = buf.toString('utf8'); return u.includes('�') ? buf.toString('latin1') : u;
}

/* ---------- PDF ---------- */
async function pdfLineas(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
  const lineas = [];
  for (let p = 1; p <= Math.min(doc.numPages, 60); p++) {
    const pg = await doc.getPage(p), tc = await pg.getTextContent();
    const items = tc.items.filter(i => i.str && i.str.trim()).map(i => ({ s: i.str.trim(), x: i.transform[4], y: i.transform[5], w: i.width || 0 }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    for (const it of items) {
      const l = lineas.length && lineas[lineas.length - 1];
      if (l && l.p === p && Math.abs(l.y - it.y) < 3) l.items.push(it); else lineas.push({ p, y: it.y, items: [it] });
    }
    lineas.filter(l => l.p === p).forEach(l => l.items.sort((a, b) => a.x - b.x));
  }
  await doc.destroy();
  return lineas;
}
async function desdePdf(buf, anioDef) {
  let lineas;
  try { lineas = await pdfLineas(buf); } catch (e) { return { movimientos: [], avisos: ['No pude abrir el PDF (¿tiene contraseña?). Descarga tus movimientos en Excel o CSV desde tu banca en línea.'] }; }
  const todo = lineas.map(l => l.items.map(i => i.s).join(' ')).join('\n');
  if (todo.replace(/\s/g, '').length < 50) return { movimientos: [], avisos: ['El PDF parece una imagen escaneada y no tiene texto que se pueda leer. Usa el archivo Excel o CSV de tu banca en línea.'] };
  const anios = (todo.match(/\b20[1-3]\d\b/g) || []).reduce((m, y) => (m[y] = (m[y] || 0) + 1, m), {});
  const anio = +Object.entries(anios).sort((a, b) => b[1] - a[1])[0]?.[0] || anioDef;
  // columnas por posición: encabezados tipo CARGOS / ABONOS / SALDO
  const cols = [];
  for (const l of lineas) for (const it of l.items) {
    const t = sinAc(it.s);
    const tipo = /^(cargos?|retiros?|debitos?|cargos\/retiros)$/.test(t) ? 'gasto' : /^(abonos?|depositos?|creditos?|abonos\/depositos)$/.test(t) ? 'ingreso' : /^saldo/.test(t) || /^(operacion|liquidacion)$/.test(t) ? 'saldo' : null;
    if (tipo) cols.push({ p: l.p, tipo, x: it.x + it.w / 2 });
  }
  const colPag = p => { const c = cols.filter(c => c.p === p); return c.length ? c : cols; };
  const out = []; let saldoPrev = null;
  for (const l of lineas) {
    const its = l.items, f0 = its[0] && its[0].s;
    let fecha = aFecha(f0, anio), k = 1;
    if (!fecha && its[1]) { fecha = aFecha(f0 + ' ' + its[1].s, anio); k = 2; }
    if (!fecha) continue;
    if (its[k] && aFecha(its[k].s, anio)) k++;   // muchos bancos ponen fecha de operación y de liquidación
    const montos = its.slice(k).filter(i => esMontoTxt(i.s));
    if (!montos.length) continue;
    const resto = k === 1 ? String(f0).replace(/^\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}([-\/.]\d{2,4})?|\d{1,2}[-\/. ]?[a-záéíóú]{3}[a-z]*\.?([-\/. ]?\d{2,4})?)\s*/i, '') : '';
    const desc = [resto, ...its.slice(k).filter(i => !esMontoTxt(i.s)).map(i => i.s)].join(' ').replace(/\s+/g, ' ').trim();
    if (/^saldo (anterior|inicial|final)|^total/i.test(sinAc(desc))) { const s = aMonto(montos[montos.length - 1].s); if (s != null) saldoPrev = s; continue; }
    let monto = null, tipo = null;
    const c = colPag(l.p).filter(c => c.tipo !== 'saldo'), cs = colPag(l.p).filter(c => c.tipo === 'saldo');
    if (c.length) {
      for (const m of montos) {
        const cx = m.x + m.w / 2, todas = colPag(l.p), cerca = todas.reduce((a, b) => Math.abs(b.x - cx) < Math.abs(a.x - cx) ? b : a);
        if (cerca.tipo !== 'saldo' && Math.abs(cerca.x - cx) < 90 && monto == null) { monto = Math.abs(aMonto(m.s)); tipo = cerca.tipo; }
        else if (cerca.tipo === 'saldo') { const s = aMonto(m.s); if (s != null) saldoPrev = s; }
      }
    }
    if (monto == null) {   // sin columnas: el primer monto es el movimiento; el saldo (si viene) dice si fue cargo o abono
      const a = aMonto(montos[0].s); if (a == null) continue;
      monto = Math.abs(a);
      const s = montos.length > 1 ? aMonto(montos[montos.length - 1].s) : null;
      if (a < 0) tipo = 'gasto';
      else if (s != null && saldoPrev != null) tipo = Math.abs(saldoPrev - monto - s) < 0.02 ? 'gasto' : Math.abs(saldoPrev + monto - s) < 0.02 ? 'ingreso' : null;
      if (!tipo) tipo = /abono|deposito|nomina|recibid|spei recib|pago recibido|devolucion|reembolso|interes ganado/.test(sinAc(desc)) ? 'ingreso' : 'gasto';
      if (s != null) saldoPrev = s;
    }
    if (!monto) continue;
    out.push({ fecha, concepto: desc.slice(0, 140), monto: Math.round(monto * 100) / 100, tipo });
  }
  // año: si el estado cruza de diciembre a enero, ajustar
  const meses = out.map(m => +m.fecha.slice(5, 7));
  if (meses.includes(12) && meses.includes(1)) for (const m of out) if (+m.fecha.slice(5, 7) === 12 && +m.fecha.slice(0, 4) === anio) m.fecha = (anio - 1) + m.fecha.slice(4);
  const avisos = out.length ? ['Leí el PDF por posiciones de texto: revisa que cada movimiento diga bien si es gasto o ingreso.'] : ['No encontré movimientos en el PDF. Prueba con el archivo Excel o CSV de tu banca en línea.'];
  return { movimientos: out, avisos };
}

/* ---------- entrada ---------- */
async function leer(nombre, buf) {
  const ext = path.extname(String(nombre || '')).toLowerCase(), anio = new Date().getFullYear();
  const cabeza = buf.slice(0, 1024).toString('latin1');
  let r;
  if (ext === '.pdf' || cabeza.startsWith('%PDF')) r = await desdePdf(buf, anio);
  else if (cabeza.startsWith('PK')) {   // xlsx
    const ExcelJS = require('exceljs'), wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(buf); } catch (e) { return { movimientos: [], avisos: ['No pude abrir ese Excel. Guárdalo de nuevo como .xlsx o .csv e inténtalo otra vez.'] }; }
    let mejor = { movimientos: [], avisos: [] };
    for (const ws of wb.worksheets) {
      const filas = []; ws.eachRow({ includeEmpty: false }, row => { const v = []; row.eachCell({ includeEmpty: true }, (c, i) => { let x = c.value; if (x && typeof x === 'object' && !(x instanceof Date)) x = 'result' in x ? x.result : x.richText ? x.richText.map(t => t.text).join('') : x.text || ''; v[i - 1] = x; }); filas.push(v); });
      const t = desdeTabla(filas, anio); if (t.movimientos.length > mejor.movimientos.length) mejor = t;
    }
    r = mejor;
  } else if (cabeza[0] === '\xD0' && cabeza[1] === '\xCF') r = { movimientos: [], avisos: ['Ese archivo .xls es de un formato antiguo. Ábrelo en Excel y guárdalo como .xlsx o .csv, y súbelo de nuevo.'] };
  else { const t = texto(buf); r = /<table|<tr/i.test(t) ? desdeTabla(htmlFilas(t), anio) : desdeTabla(csvFilas(t), anio); }
  r.movimientos = r.movimientos.filter(m => m.monto > 0 && m.monto < 1e9).slice(0, 3000);
  return r;
}

module.exports = { leer, _p: { aFecha, aMonto } };
