'use strict';
/*
  Estados de cuenta descargables: PDF, XML y CSV.
  Recibe los datos ya calculados por el sitio (resumen, cuentas, créditos, préstamos, inversiones, movimientos).
*/
const PDFDocument = require('pdfkit');

const TINTA = '#06222e', HIELO = '#dff1f7', LINEA = '#cfe3ea', GRIS = '#3b6272', ROSA = '#d1155e', VERDE = '#0b7a5a';
const num = v => { const n = +v; return isFinite(n) ? n : 0; };
const MXN = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const fmt = v => MXN.format(Math.round(num(v) * 100) / 100).replace('−', '-');
const txt = v => String(v == null ? '' : v).replace(/[−–—]/g, '-').replace(/[→]/g, '->').replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ]/g, '').slice(0, 300);
const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaCorta = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : txt(s); };
const nombreMes = mes => { const [y, m] = String(mes).split('-'); return (MES[+m - 1] || '') + ' ' + y; };
const arr = a => Array.isArray(a) ? a.slice(0, 5000) : [];

function validar(d) {
  if (!d || typeof d !== 'object' || !/^\d{4}-\d{2}$/.test(String(d.mes || ''))) throw new Error('Datos del estado de cuenta incompletos.');
  return d;
}
const nombreArchivo = (d, ext) => ('Estado de cuenta ' + nombreMes(d.mes) + ' ' + txt(d.titular && d.titular.usuario)).trim().replace(/[^\wáéíóúñÁÉÍÓÚÑ .-]/g, '') + '.' + ext;

/* ---------------- PDF ---------------- */
function pdf(d) {
  validar(d);
  return new Promise((ok, mal) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: 48, bottom: 56, left: 44, right: 44 }, bufferPages: true, info: { Title: 'Estado de cuenta ' + nombreMes(d.mes), Author: 'Finanzas personales' } });
    const partes = []; doc.on('data', c => partes.push(c)); doc.on('end', () => ok(Buffer.concat(partes))); doc.on('error', mal);
    const W = doc.page.width - 88, X = 44;
    // encabezado
    doc.rect(0, 0, doc.page.width, 112).fill(TINTA);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(22).text('Estado de cuenta', X, 34);
    doc.font('Helvetica').fontSize(11).fillColor('#dff1f7').text(txt(d.titular && d.titular.nombre) + '  ·  @' + txt(d.titular && d.titular.usuario), X, 64);
    doc.text('Periodo: ' + fechaCorta(d.desde) + ' al ' + fechaCorta(d.hasta), X, 80);
    doc.fontSize(9).text('Generado: ' + txt(d.generado), X, 64, { width: W, align: 'right' });
    doc.fontSize(9).text('Finanzas personales', X, 80, { width: W, align: 'right' });
    doc.y = 130;
    // resumen
    const r = d.resumen || {};
    const kp = [['Ingresos', r.ingresos], ['Gastos', r.gastos], ['Pagos a créditos', r.pagos], ['Dinero en cuentas', r.cuentas], ['Inversiones', r.inversiones], ['Te deben', r.teDeben], ['Deuda', r.deuda], ['Patrimonio neto', r.patrimonio]];
    const cw = (W - 3 * 8) / 4, ch = 44;
    const y0 = doc.y;
    kp.forEach(([l, v], i) => { const cx = X + (i % 4) * (cw + 8), cy = y0 + Math.floor(i / 4) * (ch + 8);
      doc.roundedRect(cx, cy, cw, ch, 6).fill(i === 7 ? TINTA : HIELO);
      doc.fillColor(i === 7 ? '#dff1f7' : GRIS).font('Helvetica').fontSize(8).text(l, cx + 9, cy + 8, { width: cw - 18 });
      doc.fillColor(i === 7 ? '#ffffff' : TINTA).font('Helvetica-Bold').fontSize(12).text(fmt(v), cx + 9, cy + 22, { width: cw - 18 }); });
    doc.x = X; doc.y = y0 + 2 * ch + 8 + 22;

    const titulo = t => { if (doc.y > doc.page.height - 120) doc.addPage(); doc.moveDown(0.2); doc.fillColor(TINTA).font('Helvetica-Bold').fontSize(12).text(t, X, doc.y); const y = doc.y + 3; doc.moveTo(X, y).lineTo(X + W, y).lineWidth(1.5).strokeColor(TINTA).stroke(); doc.y = y + 6; };
    const vacio = t => { doc.fillColor(GRIS).font('Helvetica').fontSize(9).text(t, X, doc.y); doc.moveDown(0.8); };
    function tabla(cols, filas, opc) {
      const tot = cols.reduce((s, c) => s + c.w, 0), ws = cols.map(c => c.w / tot * W);
      const cab = () => { let x = X; doc.font('Helvetica-Bold').fontSize(8).fillColor(GRIS); const y = doc.y;
        cols.forEach((c, i) => { doc.text(c.h, x + 3, y, { width: ws[i] - 6, align: c.r ? 'right' : 'left' }); x += ws[i]; });
        doc.y = y + 13; doc.moveTo(X, doc.y - 2).lineTo(X + W, doc.y - 2).lineWidth(0.6).strokeColor(LINEA).stroke(); };
      cab();
      filas.forEach((f, k) => {
        doc.font('Helvetica').fontSize(8.5);
        const hs = f.map((v, i) => doc.heightOfString(txt(v), { width: ws[i] - 6 })), h = Math.max(12, ...hs) + 5;
        if (doc.y + h > doc.page.height - 60) { doc.addPage(); doc.y = 48; cab(); }
        const y = doc.y; if (k % 2) doc.rect(X, y - 2, W, h).fill('#f4f9fb');
        let x = X; f.forEach((v, i) => { const c = cols[i]; doc.fillColor(c.color ? c.color(v, f) : TINTA).font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).text(txt(v), x + 3, y, { width: ws[i] - 6, align: c.r ? 'right' : 'left' }); x += ws[i]; });
        doc.y = y + h;
      });
      if (opc && opc.total) { const y = doc.y + 2; doc.moveTo(X, y).lineTo(X + W, y).lineWidth(0.6).strokeColor(TINTA).stroke(); let x = X; doc.font('Helvetica-Bold').fontSize(8.5).fillColor(TINTA);
        opc.total.forEach((v, i) => { doc.text(txt(v), x + 3, y + 4, { width: ws[i] - 6, align: cols[i].r ? 'right' : 'left' }); x += ws[i]; }); doc.y = y + 18; }
      doc.moveDown(0.8);
    }

    titulo('Cuentas');
    arr(d.cuentas).length ? tabla([{ h: 'Cuenta', w: 3 }, { h: 'Tipo', w: 1.6 }, { h: 'Saldo inicial', w: 1.6, r: 1 }, { h: 'Entradas', w: 1.6, r: 1 }, { h: 'Salidas', w: 1.6, r: 1 }, { h: 'Saldo final', w: 1.7, r: 1, bold: 1 }],
      arr(d.cuentas).map(c => [c.nombre, c.tipo, fmt(c.saldoInicial), fmt(c.entradas), fmt(c.salidas), fmt(c.saldoFinal)]),
      { total: ['Total', '', fmt(arr(d.cuentas).reduce((s, c) => s + num(c.saldoInicial), 0)), fmt(arr(d.cuentas).reduce((s, c) => s + num(c.entradas), 0)), fmt(arr(d.cuentas).reduce((s, c) => s + num(c.salidas), 0)), fmt(arr(d.cuentas).reduce((s, c) => s + num(c.saldoFinal), 0))] }) : vacio('Sin cuentas.');

    if (arr(d.creditos).length) { titulo('Créditos'); tabla([{ h: 'Crédito', w: 3 }, { h: 'Tipo', w: 1.6 }, { h: 'Saldo al inicio', w: 1.8, r: 1 }, { h: 'Cargos', w: 1.5, r: 1 }, { h: 'Pagos', w: 1.5, r: 1 }, { h: 'Saldo al cierre', w: 1.8, r: 1, bold: 1 }],
      arr(d.creditos).map(c => [c.nombre, c.tipo, fmt(c.saldoInicial), fmt(c.cargos), fmt(c.pagos), fmt(c.saldoFinal)])); }
    if (arr(d.comprasMeses).length) { titulo('Compras a meses'); tabla([{ h: 'Compra', w: 2.6 }, { h: 'Tarjeta', w: 1.6 }, { h: 'Plazo', w: 2.2 }, { h: 'Monto', w: 1.4, r: 1 }, { h: 'Mensualidad del mes', w: 1.5, r: 1 }, { h: 'Van', w: 0.8, r: 1 }, { h: 'Por pagar', w: 1.4, r: 1, bold: 1 }],
      arr(d.comprasMeses).map(c => [c.concepto + ' (' + fechaCorta(c.fecha) + ')', c.tarjeta, c.plazo, fmt(c.monto), fmt(c.esteMes), num(c.cobradas) + '/' + num(c.meses), fmt(c.pendiente)]),
      { total: ['Total', '', '', fmt(arr(d.comprasMeses).reduce((s, c) => s + num(c.monto), 0)), fmt(arr(d.comprasMeses).reduce((s, c) => s + num(c.esteMes), 0)), '', fmt(arr(d.comprasMeses).reduce((s, c) => s + num(c.pendiente), 0))] }); }
    if (arr(d.prestamos).length) { titulo('Préstamos a otros'); tabla([{ h: 'Persona', w: 2.4 }, { h: 'Interés', w: 2 }, { h: 'Prestado', w: 1.5, r: 1 }, { h: 'Moratorios', w: 1.4, r: 1 }, { h: 'Abonado', w: 1.5, r: 1 }, { h: 'Pendiente', w: 1.6, r: 1, bold: 1 }],
      arr(d.prestamos).map(p => [p.persona, p.interes, fmt(p.prestado), fmt(p.moratorios), fmt(p.abonado), fmt(p.pendiente)])); }
    if (arr(d.inversiones).length) { titulo('Inversiones'); tabla([{ h: 'Inversión', w: 3 }, { h: 'Tipo', w: 2.4 }, { h: 'Invertido', w: 1.8, r: 1 }, { h: 'Valor al cierre', w: 1.8, r: 1, bold: 1 }, { h: 'Ganancia', w: 1.6, r: 1, color: v => /^-/.test(v) ? ROSA : VERDE }],
      arr(d.inversiones).map(i => [i.nombre, i.tipo, fmt(i.invertido), fmt(i.valor), fmt(num(i.valor) - num(i.invertido))])); }
    if (arr(d.categorias).length) { titulo('Gastos por categoría'); tabla([{ h: 'Categoría', w: 4 }, { h: 'Monto', w: 2, r: 1 }, { h: '% del gasto', w: 1.5, r: 1 }],
      arr(d.categorias).map(c => [c.categoria, fmt(c.monto), (num(c.porcentaje)).toFixed(0) + '%'])); }

    titulo('Movimientos');
    arr(d.movimientos).length ? tabla([{ h: 'Fecha', w: 1.25 }, { h: 'Concepto', w: 3 }, { h: 'Tipo / categoría', w: 2 }, { h: 'Cuenta', w: 1.7 }, { h: 'Cargo', w: 1.35, r: 1, color: () => ROSA }, { h: 'Abono', w: 1.35, r: 1, color: () => VERDE }, { h: 'Saldo', w: 1.45, r: 1 }],
      arr(d.movimientos).map(m => [fechaCorta(m.fecha), m.concepto || '-', m.tipo + (m.categoria ? ' · ' + m.categoria : ''), m.cuenta, num(m.cargo) ? fmt(m.cargo) : '', num(m.abono) ? fmt(m.abono) : '', m.saldo !== '' && m.saldo != null ? fmt(m.saldo) : '']),
      { total: ['', 'Totales', '', '', fmt(arr(d.movimientos).reduce((s, m) => s + num(m.cargo), 0)), fmt(arr(d.movimientos).reduce((s, m) => s + num(m.abono), 0)), ''] }) : vacio('Sin movimientos en el periodo.');

    // pie de página
    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i++) { doc.switchToPage(i); const mb = doc.page.margins.bottom; doc.page.margins.bottom = 0; const y = doc.page.height - 36;
      doc.font('Helvetica').fontSize(8).fillColor(GRIS).text('Estado de cuenta ' + nombreMes(d.mes) + ' · ' + txt(d.titular && d.titular.nombre), X, y, { width: W / 2, lineBreak: false });
      doc.text('Página ' + (i + 1) + ' de ' + rango.count, X + W / 2, y, { width: W / 2, align: 'right', lineBreak: false }); doc.page.margins.bottom = mb; }
    doc.end();
  });
}

/* ---------------- XML ---------------- */
const ex = v => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const n2 = v => num(v).toFixed(2);
function xml(d) {
  validar(d); const r = d.resumen || {}, t = d.titular || {};
  const L = ['<?xml version="1.0" encoding="UTF-8"?>',
    `<EstadoDeCuenta version="1.0" moneda="MXN" generado="${ex(d.generadoISO || '')}">`,
    `  <Titular nombre="${ex(t.nombre)}" usuario="${ex(t.usuario)}"/>`,
    `  <Periodo mes="${ex(d.mes)}" desde="${ex(d.desde)}" hasta="${ex(d.hasta)}"/>`,
    `  <Resumen ingresos="${n2(r.ingresos)}" gastos="${n2(r.gastos)}" pagosCreditos="${n2(r.pagos)}" dineroEnCuentas="${n2(r.cuentas)}" inversiones="${n2(r.inversiones)}" teDeben="${n2(r.teDeben)}" deuda="${n2(r.deuda)}" patrimonioNeto="${n2(r.patrimonio)}"/>`,
    '  <Cuentas>', ...arr(d.cuentas).map(c => `    <Cuenta nombre="${ex(c.nombre)}" tipo="${ex(c.tipo)}" saldoInicial="${n2(c.saldoInicial)}" entradas="${n2(c.entradas)}" salidas="${n2(c.salidas)}" saldoFinal="${n2(c.saldoFinal)}"/>`), '  </Cuentas>',
    '  <Creditos>', ...arr(d.creditos).map(c => `    <Credito nombre="${ex(c.nombre)}" tipo="${ex(c.tipo)}" saldoInicial="${n2(c.saldoInicial)}" cargos="${n2(c.cargos)}" pagos="${n2(c.pagos)}" saldoFinal="${n2(c.saldoFinal)}"/>`), '  </Creditos>',
    '  <ComprasAMeses>', ...arr(d.comprasMeses).map(c => `    <Compra tarjeta="${ex(c.tarjeta)}" fecha="${ex(c.fecha)}" plazo="${ex(c.plazo)}" monto="${n2(c.monto)}" mensualidad="${n2(c.mensualidad)}" mensualidadDelMes="${n2(c.esteMes)}" cobradas="${num(c.cobradas)}" meses="${num(c.meses)}" porPagar="${n2(c.pendiente)}">${ex(c.concepto)}</Compra>`), '  </ComprasAMeses>',
    '  <PrestamosAOtros>', ...arr(d.prestamos).map(p => `    <Prestamo persona="${ex(p.persona)}" interes="${ex(p.interes)}" prestado="${n2(p.prestado)}" moratorios="${n2(p.moratorios)}" abonado="${n2(p.abonado)}" pendiente="${n2(p.pendiente)}"/>`), '  </PrestamosAOtros>',
    '  <Inversiones>', ...arr(d.inversiones).map(i => `    <Inversion nombre="${ex(i.nombre)}" tipo="${ex(i.tipo)}" invertido="${n2(i.invertido)}" valorAlCierre="${n2(i.valor)}"/>`), '  </Inversiones>',
    '  <GastosPorCategoria>', ...arr(d.categorias).map(c => `    <Categoria nombre="${ex(c.categoria)}" monto="${n2(c.monto)}" porcentaje="${num(c.porcentaje).toFixed(1)}"/>`), '  </GastosPorCategoria>',
    '  <Movimientos>', ...arr(d.movimientos).map(m => `    <Movimiento fecha="${ex(m.fecha)}" tipo="${ex(m.tipo)}" categoria="${ex(m.categoria)}" cuenta="${ex(m.cuenta)}" cargo="${n2(m.cargo)}" abono="${n2(m.abono)}"${m.saldo != null && m.saldo !== '' ? ` saldo="${n2(m.saldo)}"` : ''}>${ex(m.concepto)}</Movimiento>`), '  </Movimientos>',
    '</EstadoDeCuenta>'];
  return Buffer.from(L.join('\n') + '\n', 'utf8');
}

/* ---------------- CSV (como lo dan los bancos) ---------------- */
function csv(d) {
  validar(d);
  const q = v => { let s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const L = [['Fecha', 'Cuenta', 'Concepto', 'Tipo', 'Categoría', 'Cargo', 'Abono', 'Saldo'].map(q).join(',')];
  for (const m of arr(d.movimientos)) L.push([fechaCorta(m.fecha), m.cuenta, m.concepto, m.tipo, m.categoria, num(m.cargo) ? n2(m.cargo) : '', num(m.abono) ? n2(m.abono) : '', m.saldo != null && m.saldo !== '' ? n2(m.saldo) : ''].map(q).join(','));
  return Buffer.from('﻿' + L.join('\r\n') + '\r\n', 'utf8');
}

module.exports = { pdf, xml, csv, nombreArchivo, nombreMes };
