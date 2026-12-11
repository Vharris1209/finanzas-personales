'use strict';
/*
  Excel de Finanzas personales
  - generar(lista)  -> Buffer .xlsx con todas las personas y sus cálculos hechos con FÓRMULAS de Excel.
  - leer(buffer)    -> lo que el administrador modificó, listo para guardarse en el sitio.
  Las columnas con fondo gris son fórmulas: no hace falta tocarlas, Excel las calcula solo.
*/
const ExcelJS = require('exceljs');
const crypto = require('crypto');
const uid = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

const TIPOS_MOV = ['ingreso', 'gasto', 'transferencia', 'pago', 'inversion', 'retiro', 'prestamo', 'cobro'];
const RELS = ['familiar', 'amigo', 'pareja', 'companero', 'otro'];
const INTS = ['ninguno', 'porcentaje', 'fijo'];
const TIPOS_CTA = ['efectivo', 'debito', 'ahorro', 'inversion'];
const TIPOS_CRED = ['tarjeta', 'prestamo'];
const TIPOS_INV = ['cetes', 'pagare', 'fondo', 'acciones', 'cripto', 'afore', 'otro'];
const EXTRA = 400; // filas vacías con listas desplegables para capturar nuevos registros

const MONEDA = '"$"#,##0.00;[Red]-"$"#,##0.00';
const PCT = '0.0%';
const FECHA = 'dd/mm/yyyy';
const TINTA = 'FF06222E', HIELO = 'FFDFF1F7', GRIS = 'FFEEF3F5';

const aFecha = s => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return y ? new Date(Date.UTC(y, m - 1, d)) : null; };
const MES1 = 'DATE(YEAR(TODAY()),MONTH(TODAY()),1)';

function hoja(wb, nombre, cols, opciones) {
  const ws = wb.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 1 }], properties: { tabColor: { argb: (opciones && opciones.tab) || 'FF0F7D93' } } });
  ws.columns = cols.map(c => ({ header: c.h, key: c.k, width: c.w || 14, style: c.f ? { numFmt: c.f } : {} }));
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.alignment = { vertical: 'middle', wrapText: true }; h.height = 32;
  cols.forEach((c, i) => { h.getCell(i + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: c.calc ? 'FF3B6272' : TINTA } }; if (c.nota) h.getCell(i + 1).note = c.nota; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  ws._calc = cols.map((c, i) => c.calc ? i + 1 : 0).filter(Boolean);
  return ws;
}
function fila(ws, valores, formulas) {
  const r = ws.addRow(valores), n = r.number;
  for (const [k, f] of Object.entries(formulas || {})) r.getCell(k).value = { formula: f(n) };
  for (const c of ws._calc) r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRIS } };
  return r;
}
function lista(ws, col, desde, hasta, valores) {
  for (let i = desde; i <= hasta; i++) ws.getCell(col + i).dataValidation = { type: 'list', allowBlank: true, formulae: ['"' + valores.join(',') + '"'], showErrorMessage: true, errorTitle: 'Valor no válido', error: 'Elige un valor de la lista: ' + valores.join(', ') };
}

/* moratorios: misma regla que el sitio (corren día a día sobre lo vencido y no pagado) */
const dF = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fD = x => x.getUTCFullYear() + '-' + String(x.getUTCMonth() + 1).padStart(2, '0') + '-' + String(x.getUTCDate()).padStart(2, '0');
const masDias = (s, n) => { const x = dF(s); x.setUTCDate(x.getUTCDate() + n); return fD(x); };
const masMeses = (s, n) => { const [y, m, d] = s.split('-').map(Number), x = new Date(Date.UTC(y, m - 1 + n, 1)), u = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); x.setUTCDate(Math.min(d, u)); return fD(x); };
const entre = (a, b) => Math.round((dF(b) - dF(a)) / 864e5);
function cuotasL(l) { if (l.forma !== 'parcialidades' || !(+l.numPagos > 0) || !l.primerPago) return []; const o = []; for (let k = 0; k < Math.min(360, Math.round(+l.numPagos)); k++) o.push(l.frecuencia === 'semanal' ? masDias(l.primerPago, 7 * k) : l.frecuencia === 'quincenal' ? masDias(l.primerPago, 15 * k) : masMeses(l.primerPago, k)); return o; }
function ordL(l, d) { if (d < l.fecha) return 0; if (l.interes === 'fijo') return +l.fijo || 0; if (l.interes !== 'porcentaje') return 0; const cs = cuotasL(l), v = cs.length ? cs[cs.length - 1] : l.vence, fin = v ? v : (l.closed && l.closed < d ? l.closed : d), n = Math.max(0, entre(l.fecha, fin)); return (+l.monto || 0) * (+l.tasa || 0) / 100 * (l.periodo === 'anual' ? n / 365 : n / 30.4375); }
function moraL(l, tx, hoy) {
  const rate = +l.tasaMora || 0, cs = cuotasL(l), v = cs.length ? cs[cs.length - 1] : (l.vence || ''); if (!(rate > 0) || !v) return 0;
  const fin = l.closed && l.closed < hoy ? l.closed : hoy, cap = +l.monto || 0, per = l.periodoMora === 'anual' ? 365 : 30.4375, gr = Math.max(0, +l.gracia || 0);
  const ev = [...tx.filter(t => t.type === 'cobro' && t.lent === l.id && t.date <= fin).map(t => ({ d: t.date, tipo: 'pago', m: +t.amount })), ...(l.descuentos || []).filter(x => x.fecha <= fin).map(x => ({ d: x.fecha, tipo: 'desc', m: +x.monto, a: x.aplica }))].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : a.tipo === 'desc' ? -1 : 1);
  let mora = 0, moraP = 0, ordP = 0, capP = 0, i = 0;
  const ap = (e, day) => { let m = e.m; const tk = max => { const x = Math.max(0, Math.min(m, max)); m -= x; return x; };
    if (e.tipo === 'desc' && e.a) { if (e.a === 'mora') moraP += tk(mora - moraP); else if (e.a === 'ord') ordP += tk(ordL(l, day) - ordP); else capP += tk(cap - capP); }
    else { moraP += tk(mora - moraP); ordP += tk(ordL(l, day) - ordP); capP += tk(cap - capP); } };
  const lim = (cs.length ? cs : [v]).map(f => masDias(f, gr)), cuota = (cap + ordL(l, v || fin)) / lim.length;
  let day = masDias(lim[0], 1); while (i < ev.length && ev[i].d < day) { ap(ev[i], ev[i].d); i++; }
  let g = 0; while (day <= fin && g++ < 20000) { while (i < ev.length && ev[i].d <= day) { ap(ev[i], day); i++; } const base = Math.max(0, lim.filter(f => f < day).length * cuota - (ordP + capP)); if (base > 0.005) mora += base * rate / 100 / per; day = masDias(day, 1); }
  return Math.round(mora * 100) / 100;
}
const CATS_G = ['Comida', 'Transporte', 'Vivienda', 'Servicios', 'Escuela', 'Salud', 'Entretenimiento', 'Ropa', 'Suscripciones', 'Regalos', 'Otros gastos'];
// mensualidades ya cobradas a la fecha X (columna I = primera mensualidad, G = meses)
const CNT = (X, n) => `IF(${X}<I${n},0,MIN(G${n},DATEDIF(I${n},${X},"m")+1))`;
function msiPrimerL(c, date) { const cd = +(c && c.cutDay) || +date.slice(8), en = (s, k) => masMeses(s.slice(0, 8) + '01', k).slice(0, 8), dia = m => { const u = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate(); return m + String(Math.min(cd, u)).padStart(2, '0'); };
  const d = dia(en(date, 0)); return d >= date ? d : dia(en(date, 1)); }
const hoyMX = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

async function generar(personas) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Finanzas personales'; wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  /* ---------- Usuarios ---------- */
  const U = hoja(wb, 'Usuarios', [
    { h: 'Usuario', k: 'u', w: 16, nota: 'No lo cambies: así se identifica a cada persona.' }, { h: 'Nombre', k: 'nombre', w: 26 }, { h: 'Correo', k: 'correo', w: 26 },
    { h: 'Cuenta activa', k: 'activa', w: 10, nota: 'Sí o No. Si pones No, la persona ya no puede entrar.' }, { h: 'Registro', k: 'creado', w: 12, f: FECHA }, { h: 'Último acceso', k: 'ultimo', w: 12, f: FECHA },
    { h: 'Dinero en cuentas', k: 'cash', w: 15, f: MONEDA, calc: 1 }, { h: 'Inversiones', k: 'inv', w: 15, f: MONEDA, calc: 1 }, { h: 'Deuda', k: 'deuda', w: 15, f: MONEDA, calc: 1 },
    { h: 'Patrimonio neto', k: 'nw', w: 16, f: MONEDA, calc: 1 }, { h: 'Ingresos del mes', k: 'im', w: 15, f: MONEDA, calc: 1 }, { h: 'Gastos del mes', k: 'gm', w: 15, f: MONEDA, calc: 1 },
    { h: 'Ahorro del mes', k: 'am', w: 15, f: MONEDA, calc: 1 }, { h: 'Te deben', k: 'td', w: 14, f: MONEDA, calc: 1 }
  ], { tab: TINTA });
  for (const p of personas) {
    fila(U, { u: p.perfil.usuario, nombre: p.perfil.nombre, correo: p.perfil.correo || '', activa: p.perfil.activo === false ? 'No' : 'Sí', creado: p.perfil.creado ? new Date(p.perfil.creado) : null, ultimo: p.perfil.ultimoAcceso ? new Date(p.perfil.ultimoAcceso) : null }, {
      cash: n => `SUMIFS(Cuentas!$G:$G,Cuentas!$A:$A,$A${n})`,
      inv: n => `SUMIFS(Inversiones!$M:$M,Inversiones!$A:$A,$A${n})`,
      deuda: n => `SUMIFS(Creditos!$O:$O,Creditos!$A:$A,$A${n})`,
      nw: n => `G${n}+H${n}-I${n}+N${n}`,
      td: n => `SUMIFS(Prestamos!$Q:$Q,Prestamos!$A:$A,$A${n})`,
      im: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$C:$C,"ingreso",Movimientos!$B:$B,">="&${MES1})`,
      gm: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$C:$C,"gasto",Movimientos!$B:$B,">="&${MES1})+SUMIFS(ComprasMeses!$O:$O,ComprasMeses!$A:$A,$A${n})`,
      am: n => `K${n}-L${n}`
    });
  }
  const tot = U.rowCount + 1, last = U.rowCount;
  if (personas.length) {
    const r = U.getRow(tot + 1); r.getCell(1).value = 'TOTAL'; r.font = { bold: true };
    for (const c of ['G', 'H', 'I', 'J', 'K', 'L', 'M', 'N']) r.getCell(c).value = { formula: `SUM(${c}2:${c}${last})` };
    r.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HIELO } }; });
  }
  lista(U, 'D', 2, last, ['Sí', 'No']);

  /* ---------- Movimientos (se crea antes de usarse en fórmulas; el orden de hojas no importa) ---------- */
  const C = hoja(wb, 'Cuentas', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Cuenta', k: 'n', w: 22, nota: 'Si le cambias el nombre, cámbialo también en Movimientos.' }, { h: 'Tipo', k: 't', w: 12 }, { h: 'Saldo inicial', k: 'ini', w: 14, f: MONEDA },
    { h: 'Entradas', k: 'ent', w: 14, f: MONEDA, calc: 1 }, { h: 'Salidas', k: 'sal', w: 14, f: MONEDA, calc: 1 }, { h: 'Saldo actual', k: 'saldo', w: 15, f: MONEDA, calc: 1 }, { h: 'ID (no tocar)', k: 'id', w: 12 }
  ]);
  const M = hoja(wb, 'Movimientos', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Fecha', k: 'f', w: 12, f: FECHA }, { h: 'Tipo', k: 't', w: 13, nota: 'ingreso, gasto, transferencia, pago (a un crédito), inversion, retiro (de una inversión), prestamo (le prestas a alguien), cobro (te paga un préstamo)' },
    { h: 'Categoría', k: 'cat', w: 16 }, { h: 'Concepto', k: 'nota', w: 26 }, { h: 'Monto', k: 'm', w: 13, f: MONEDA },
    { h: 'Cuenta o tarjeta', k: 'acc', w: 20, nota: 'Nombre de la cuenta (o de la tarjeta de crédito, solo en gastos) tal como aparece en la hoja Cuentas / Creditos.' },
    { h: 'Cuenta destino', k: 'to', w: 18, nota: 'Solo en transferencias.' }, { h: 'Crédito', k: 'cr', w: 18, nota: 'Solo en pagos: nombre del crédito.' }, { h: 'Inversión', k: 'inv', w: 18, nota: 'Solo en inversion / retiro.' }, { h: 'ID (no tocar)', k: 'id', w: 12 },
    { h: 'Préstamo', k: 'pres', w: 18, nota: 'Solo en prestamo / cobro: nombre del préstamo tal como aparece en la hoja Prestamos.' }
  ]);
  const R = hoja(wb, 'Creditos', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Crédito', k: 'n', w: 22 }, { h: 'Tipo', k: 't', w: 11 }, { h: 'Límite (tarjeta)', k: 'lim', w: 14, f: MONEDA },
    { h: 'Saldo inicial / monto prestado', k: 'ini', w: 16, f: MONEDA }, { h: 'Tasa anual %', k: 'rate', w: 10, f: '0.00' }, { h: 'Día de corte', k: 'cut', w: 9 }, { h: 'Día de pago', k: 'pay', w: 9 },
    { h: 'Plazo (meses)', k: 'meses', w: 9 }, { h: 'Fecha 1er pago', k: 'start', w: 12, f: FECHA }, { h: 'Pago mínimo %', k: 'minp', w: 9, f: '0.0' },
    { h: 'Cargos', k: 'carg', w: 13, f: MONEDA, calc: 1 }, { h: 'Pagos', k: 'pag', w: 13, f: MONEDA, calc: 1 }, { h: 'Núm. pagos', k: 'np', w: 9, calc: 1 },
    { h: 'Saldo actual', k: 'saldo', w: 15, f: MONEDA, calc: 1, nota: 'Préstamos: calculado con interés compuesto mensual y el promedio de pagos.' },
    { h: 'Pago mensual / mínimo', k: 'pm', w: 15, f: MONEDA, calc: 1 }, { h: 'Uso de la tarjeta', k: 'uso', w: 11, f: PCT, calc: 1 }, { h: 'ID (no tocar)', k: 'id', w: 12 },
    { h: 'Compras a meses por pagar', k: 'msi', w: 15, f: MONEDA, calc: 1, nota: 'Lo que falta de capital de las compras a meses de esta tarjeta (hoja ComprasMeses).' }
  ], { tab: 'FFFF2E7E' });
  const CM = hoja(wb, 'ComprasMeses', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Tarjeta', k: 'card', w: 18, nota: 'Nombre de la tarjeta tal como aparece en la hoja Creditos.' }, { h: 'Fecha de compra', k: 'f', w: 12, f: FECHA },
    { h: 'Concepto', k: 'nota', w: 24 }, { h: 'Categoría', k: 'cat', w: 15 }, { h: 'Monto total', k: 'm', w: 13, f: MONEDA, nota: 'La compra completa: se carga entera a la tarjeta.' },
    { h: 'Meses', k: 'meses', w: 7 }, { h: 'Tasa anual %', k: 'rate', w: 9, f: '0.00', nota: '0 si es a meses sin intereses.' }, { h: 'Primera mensualidad', k: 'first', w: 12, f: FECHA },
    { h: 'Liquidada el', k: 'liq', w: 12, f: FECHA, nota: 'Solo si la pagaste completa antes de tiempo.' },
    { h: 'Mensualidad', k: 'mens', w: 13, f: MONEDA, calc: 1 }, { h: 'Mensualidades cobradas', k: 'cob', w: 11, calc: 1 }, { h: 'Intereses cobrados', k: 'int', w: 13, f: MONEDA, calc: 1 },
    { h: 'Por pagar', k: 'pend', w: 13, f: MONEDA, calc: 1 }, { h: 'Mensualidad de este mes', k: 'mes', w: 13, f: MONEDA, calc: 1, nota: 'Lo que cuenta como gasto este mes.' }, { h: 'ID (no tocar)', k: 'id', w: 12 }
  ], { tab: 'FFFF2E7E' });
  const I = hoja(wb, 'Inversiones', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Inversión', k: 'n', w: 22 }, { h: 'Tipo', k: 't', w: 11 }, { h: 'Institución', k: 'inst', w: 16 }, { h: 'Fecha de inicio', k: 'start', w: 12, f: FECHA },
    { h: 'Monto invertido', k: 'm', w: 14, f: MONEDA }, { h: 'Tasa anual %', k: 'rate', w: 10, f: '0.00' }, { h: 'Plazo (días)', k: 'days', w: 9 },
    { h: 'Valor registrado', k: 'val', w: 14, f: MONEDA, nota: 'Opcional: el valor real que reporta la institución. Si lo pones, se usa en lugar de la tasa.' }, { h: 'Fecha del valor', k: 'vd', w: 12, f: FECHA },
    { h: 'Fecha de liquidación', k: 'cl', w: 12, f: FECHA }, { h: 'Retirado', k: 'ret', w: 13, f: MONEDA, calc: 1 }, { h: 'Valor actual', k: 'va', w: 14, f: MONEDA, calc: 1 },
    { h: 'Ganancia', k: 'g', w: 13, f: MONEDA, calc: 1 }, { h: 'Rendimiento', k: 'rend', w: 11, f: PCT, calc: 1 }, { h: 'ID (no tocar)', k: 'id', w: 12 },
    { h: 'Tasa promocional %', k: 'pr', w: 11, f: '0.00', nota: 'Opcional: tasa de temporada. Después de la fecha de abajo se usa la Tasa anual.' }, { h: 'Promoción hasta', k: 'ph', w: 12, f: FECHA }, { h: 'Plazo (meses)', k: 'pmes', w: 9, nota: 'Opcional: si el plazo es en meses, ponlo aquí (el plazo en días se calcula solo).' }
  ], { tab: 'FF0B7A5A' });
  const PR = hoja(wb, 'Prestamos', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Préstamo', k: 'n', w: 20, nota: 'Nombre único del préstamo. Si lo cambias, cámbialo igual en Movimientos.' }, { h: 'Persona', k: 'per', w: 20 },
    { h: 'Relación', k: 'rel', w: 12, nota: 'familiar, amigo, pareja, companero, otro' }, { h: 'Fecha', k: 'f', w: 12, f: FECHA }, { h: 'Monto prestado', k: 'm', w: 14, f: MONEDA },
    { h: 'Tipo de interés', k: 'ti', w: 12, nota: 'ninguno, porcentaje o fijo' }, { h: 'Tasa %', k: 'tasa', w: 8, f: '0.00' }, { h: 'Periodo de la tasa', k: 'per2', w: 10, nota: 'mensual o anual' },
    { h: 'Interés fijo', k: 'fijo', w: 12, f: MONEDA }, { h: 'Fecha de pago acordada', k: 'vence', w: 12, f: FECHA, nota: 'Si la pones, el interés en porcentaje se calcula hasta esta fecha.' },
    { h: 'Cerrado el', k: 'cl', w: 12, f: FECHA, nota: 'Fecha en que lo perdonaste o diste por perdido. Vacío si sigue activo.' }, { h: 'Nota', k: 'nota', w: 22 },
    { h: 'Interés', k: 'int', w: 12, f: MONEDA, calc: 1 }, { h: 'Total a cobrar', k: 'tot', w: 14, f: MONEDA, calc: 1 }, { h: 'Te ha pagado', k: 'cob', w: 13, f: MONEDA, calc: 1 },
    { h: 'Pendiente', k: 'pend', w: 13, f: MONEDA, calc: 1 }, { h: 'ID (no tocar)', k: 'id', w: 12 },
    { h: 'Forma de pago', k: 'forma', w: 12, nota: 'unico o parcialidades' }, { h: 'Número de pagos', k: 'np', w: 9 }, { h: 'Frecuencia', k: 'freq', w: 11, nota: 'semanal, quincenal o mensual' }, { h: 'Primer pago', k: 'pp', w: 12, f: FECHA },
    { h: 'Tasa moratoria %', k: 'tm', w: 10, f: '0.00', nota: 'Interés si se atrasa (opcional). Necesita fecha de pago o plan de pagos.' }, { h: 'Periodo moratorio', k: 'pm', w: 10, nota: 'mensual o anual' }, { h: 'Días de gracia', k: 'gr', w: 9 },
    { h: 'Moratorios', k: 'mor', w: 12, f: MONEDA, calc: 1, nota: 'Calculado por el sitio al descargar este Excel (corre día a día sobre lo vencido).' }, { h: 'Descuentos', k: 'desc', w: 12, f: MONEDA, calc: 1 }
  ], { tab: 'FFFFD23F' });
  const DS = hoja(wb, 'Descuentos', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Préstamo', k: 'n', w: 20 }, { h: 'Fecha', k: 'f', w: 12, f: FECHA }, { h: 'Monto', k: 'm', w: 12, f: MONEDA },
    { h: 'Aplicado a', k: 'a', w: 14, nota: 'moratorios, interes o capital' }, { h: 'Motivo', k: 'mot', w: 30 }, { h: 'ID (no tocar)', k: 'id', w: 12 }
  ], { tab: 'FFFFD23F' });
  const G = hoja(wb, 'Metas', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Meta', k: 'n', w: 24 }, { h: 'Objetivo', k: 'obj', w: 14, f: MONEDA }, { h: 'Ahorrado', k: 'ah', w: 14, f: MONEDA }, { h: 'Fecha objetivo', k: 'fecha', w: 12, f: FECHA },
    { h: 'Avance', k: 'av', w: 10, f: PCT, calc: 1 }, { h: 'Falta', k: 'falta', w: 14, f: MONEDA, calc: 1 }, { h: 'Ahorro mensual necesario', k: 'mens', w: 15, f: MONEDA, calc: 1 }, { h: 'ID (no tocar)', k: 'id', w: 12 }
  ]);
  const P = hoja(wb, 'Presupuestos', [
    { h: 'Usuario', k: 'u', w: 14 }, { h: 'Categoría', k: 'cat', w: 18 }, { h: 'Límite mensual', k: 'lim', w: 14, f: MONEDA },
    { h: 'Gastado este mes', k: 'g', w: 15, f: MONEDA, calc: 1 }, { h: 'Disponible', k: 'd', w: 14, f: MONEDA, calc: 1 }, { h: 'Usado', k: 'p', w: 10, f: PCT, calc: 1 }
  ]);

  for (const p of personas) {
    const u = p.perfil.usuario, f = p.finanzas || {};
    const ac = f.accounts || [], cr = f.credits || [], iv = f.investments || [], txs = f.tx || [];
    const nomAcc = id => { if (!id) return ''; if (String(id).startsWith('cr:')) return (cr.find(c => 'cr:' + c.id === id) || {}).name || ''; return (ac.find(a => a.id === id) || {}).name || ''; };
    for (const a of ac) fila(C, { u, n: a.name, t: a.type, ini: +a.initial || 0, id: a.id }, {
      ent: n => ['ingreso', 'retiro', 'cobro'].map(t => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$G:$G,$B${n},Movimientos!$C:$C,"${t}")`).join('+') + `+SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$H:$H,$B${n},Movimientos!$C:$C,"transferencia")`,
      sal: n => ['gasto', 'pago', 'inversion', 'prestamo', 'transferencia'].map(t => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$G:$G,$B${n},Movimientos!$C:$C,"${t}")`).join('+'),
      saldo: n => `D${n}+E${n}-F${n}`
    });
    for (const t of txs.slice().sort((a, b) => a.date < b.date ? -1 : 1)) fila(M, {
      u, f: aFecha(t.date), t: t.type, cat: t.cat || '', nota: t.note || '', m: +t.amount || 0, acc: nomAcc(t.acc), to: nomAcc(t.to),
      cr: t.credit ? ((cr.find(c => c.id === t.credit) || {}).name || '') : '', inv: t.inv ? ((iv.find(x => x.id === t.inv) || {}).name || '') : '', id: t.id,
      pres: t.lent ? (((f.lent || []).find(x => x.id === t.lent) || {}).nombre || ((f.lent || []).find(x => x.id === t.lent) || {}).persona || '') : ''
    });
    for (const c of cr) fila(R, {
      u, n: c.name, t: c.kind, lim: c.kind === 'tarjeta' ? +c.limit || 0 : null, ini: c.kind === 'tarjeta' ? +c.balance || 0 : +c.principal || 0, rate: +c.rate || 0,
      cut: c.kind === 'tarjeta' ? +c.cutDay || null : null, pay: c.kind === 'tarjeta' ? +c.payDay || null : null, meses: c.kind === 'prestamo' ? +c.months || null : null,
      start: c.kind === 'prestamo' ? aFecha(c.start) : null, minp: c.kind === 'tarjeta' ? +c.minPct || 5 : null, id: c.id
    }, {
      carg: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$G:$G,$B${n},Movimientos!$C:$C,"gasto")+SUMIFS(ComprasMeses!$F:$F,ComprasMeses!$A:$A,$A${n},ComprasMeses!$B:$B,$B${n})+SUMIFS(ComprasMeses!$M:$M,ComprasMeses!$A:$A,$A${n},ComprasMeses!$B:$B,$B${n})`,
      msi: n => `IF(C${n}="tarjeta",SUMIFS(ComprasMeses!$N:$N,ComprasMeses!$A:$A,$A${n},ComprasMeses!$B:$B,$B${n}),"")`,
      pag: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$I:$I,$B${n},Movimientos!$C:$C,"pago")`,
      np: n => `COUNTIFS(Movimientos!$A:$A,$A${n},Movimientos!$I:$I,$B${n},Movimientos!$C:$C,"pago")`,
      saldo: n => `IF(C${n}="tarjeta",E${n}+L${n}-M${n},IF(N${n}=0,E${n},MAX(0,-FV(F${n}/1200,N${n},-(M${n}/N${n}),E${n}))))`,
      pm: n => `IF(C${n}="prestamo",IF(I${n}>0,IF(F${n}=0,E${n}/I${n},PMT(F${n}/1200,I${n},-E${n})),""),MAX(0,O${n})*K${n}/100)`,
      uso: n => `IF(AND(C${n}="tarjeta",D${n}>0),O${n}/D${n},"")`
    });
    for (const x of iv) fila(I, {
      u, n: x.name, t: x.type, inst: x.inst || '', start: aFecha(x.start), m: +x.amount || 0, rate: x.rate === '' || x.rate == null ? null : +x.rate, days: +x.days || null,
      val: x.value === '' || x.value == null ? null : +x.value, vd: aFecha(x.valueDate), cl: aFecha(x.closed), id: x.id,
      pr: +x.promoRate > 0 ? +x.promoRate : null, ph: +x.promoRate > 0 ? aFecha(x.promoHasta) : null, pmes: x.plazoU === 'meses' && +x.plazo > 0 ? +x.plazo : null
    }, {
      ret: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$J:$J,$B${n},Movimientos!$C:$C,"retiro")`,
      va: n => `IF(K${n}<>"",0,MAX(0,IF(I${n}<>"",I${n},F${n}*(1+(IF(Q${n}>0,Q${n},0)*IF(AND(Q${n}>0,R${n}<>""),MAX(0,MIN(MAX(0,MIN(TODAY()-E${n},IF(H${n}>0,H${n},100000))),R${n}-E${n})),0)+G${n}*(MAX(0,MIN(TODAY()-E${n},IF(H${n}>0,H${n},100000)))-IF(AND(Q${n}>0,R${n}<>""),MAX(0,MIN(MAX(0,MIN(TODAY()-E${n},IF(H${n}>0,H${n},100000))),R${n}-E${n})),0)))/36500))-IF(I${n}<>"",SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$J:$J,$B${n},Movimientos!$C:$C,"retiro",Movimientos!$B:$B,">"&J${n}),L${n})))`,
      g: n => `M${n}+L${n}-F${n}`, rend: n => `IF(F${n}>0,N${n}/F${n},"")`
    });
    for (const x of f.compras || []) { const tc = cr.find(c => c.id === x.card); if (!tc) continue; fila(CM, {
      u, card: tc.name, f: aFecha(x.date), nota: x.note || '', cat: x.cat || 'Otros gastos', m: +x.amount || 0, meses: Math.round(+x.months) || 1, rate: +x.rate || 0, first: aFecha(x.first || msiPrimerL(tc, x.date)), liq: aFecha(x.liq), id: x.id
    }, {
      mens: n => `IF(H${n}>0,PMT(H${n}/1200,G${n},-F${n}),F${n}/G${n})`,
      cob: n => `IF(AND(J${n}<>"",J${n}<=TODAY()),G${n},${CNT('TODAY()', n)})`,
      int: n => { const k = CNT(`IF(J${n}<>"",MIN(TODAY(),J${n}),TODAY())`, n); return `IF(OR(H${n}=0,${k}=0),0,-CUMIPMT(H${n}/1200,G${n},F${n},1,${k},0))`; },
      pend: n => { const k = CNT('TODAY()', n); return `IF(AND(J${n}<>"",J${n}<=TODAY()),0,IF(${k}=0,F${n},IF(H${n}=0,MAX(0,F${n}-F${n}/G${n}*${k}),MAX(0,F${n}+CUMPRINC(H${n}/1200,G${n},F${n},1,${k},0)))))`; },
      mes: n => { const c1 = CNT('EOMONTH(TODAY(),0)', n), c0 = CNT('EOMONTH(TODAY(),-1)', n), kj = CNT(`J${n}`, n), norm = `IF(${c1}>${c0},K${n},0)`;
        return `IF(J${n}="",${norm},IF(J${n}<${MES1},0,IF(J${n}>EOMONTH(TODAY(),0),${norm},MAX(0,${kj}-${c0})*K${n}+IF(${kj}=0,F${n},IF(H${n}=0,MAX(0,F${n}-F${n}/G${n}*${kj}),MAX(0,F${n}+CUMPRINC(H${n}/1200,G${n},F${n},1,${kj},0)))))))`; }
    }); }
    for (const l of f.lent || []) fila(PR, {
      u, n: l.nombre || l.persona, per: l.persona, rel: l.relacion || 'otro', f: aFecha(l.fecha), m: +l.monto || 0, ti: l.interes || 'ninguno',
      tasa: l.interes === 'porcentaje' ? +l.tasa || 0 : null, per2: l.interes === 'porcentaje' ? (l.periodo || 'mensual') : null, fijo: l.interes === 'fijo' ? +l.fijo || 0 : null,
      vence: aFecha(l.vence), cl: aFecha(l.closed), nota: [l.motivo === 'incobrable' ? '[no se cobró]' : '', l.nota || ''].filter(Boolean).join(' '), id: l.id,
      forma: l.forma === 'parcialidades' ? 'parcialidades' : 'unico', np: l.forma === 'parcialidades' ? +l.numPagos || null : null, freq: l.forma === 'parcialidades' ? (l.frecuencia || 'mensual') : null, pp: l.forma === 'parcialidades' ? aFecha(l.primerPago) : null,
      tm: +l.tasaMora > 0 ? +l.tasaMora : null, pm: +l.tasaMora > 0 ? (l.periodoMora || 'mensual') : null, gr: +l.tasaMora > 0 ? (+l.gracia || 0) : null, mor: moraL(l, txs, hoyMX())
    }, {
      desc: n => `SUMIFS(Descuentos!$D:$D,Descuentos!$A:$A,$A${n},Descuentos!$B:$B,$B${n})`,
      int: n => `IF(G${n}="porcentaje",F${n}*H${n}/100*MAX(0,IF(K${n}<>"",K${n},IF(AND(L${n}<>"",L${n}<TODAY()),L${n},TODAY()))-E${n})/IF(I${n}="anual",365,30.4375),IF(G${n}="fijo",J${n},0))`,
      tot: n => `F${n}+N${n}+Z${n}`,
      cob: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$L:$L,$B${n},Movimientos!$C:$C,"cobro")`,
      pend: n => `IF(AND(L${n}<>"",L${n}<=TODAY()),0,MAX(0,O${n}-P${n}-AA${n}))`
    });
    for (const l of f.lent || []) for (const x of l.descuentos || []) fila(DS, { u, n: l.nombre || l.persona, f: aFecha(x.fecha), m: +x.monto || 0, a: x.aplica === 'mora' ? 'moratorios' : x.aplica === 'ord' ? 'interes' : 'capital', mot: x.motivo || '', id: x.id });
    for (const g of f.goals || []) fila(G, { u, n: g.name, obj: +g.target || 0, ah: +g.saved || 0, fecha: aFecha(g.date), id: g.id }, {
      av: n => `IF(C${n}>0,D${n}/C${n},"")`, falta: n => `MAX(0,C${n}-D${n})`,
      mens: n => `IF(AND(E${n}<>"",G${n}>0),G${n}/MAX(1,IFERROR(DATEDIF(TODAY(),E${n},"m"),1)),"")`
    });
    for (const [cat, lim] of Object.entries(f.budgets || {})) fila(P, { u, cat, lim: +lim || 0 }, {
      g: n => `SUMIFS(Movimientos!$F:$F,Movimientos!$A:$A,$A${n},Movimientos!$D:$D,$B${n},Movimientos!$C:$C,"gasto",Movimientos!$B:$B,">="&${MES1})+SUMIFS(ComprasMeses!$O:$O,ComprasMeses!$A:$A,$A${n},ComprasMeses!$E:$E,$B${n})`,
      d: n => `C${n}-D${n}`, p: n => `IF(C${n}>0,D${n}/C${n},"")`
    });
  }
  lista(M, 'C', 2, M.rowCount + EXTRA, TIPOS_MOV);
  lista(PR, 'D', 2, PR.rowCount + 50, RELS); lista(PR, 'G', 2, PR.rowCount + 50, INTS); lista(PR, 'I', 2, PR.rowCount + 50, ['mensual', 'anual']); lista(PR, 'S', 2, PR.rowCount + 50, ['unico', 'parcialidades']); lista(PR, 'U', 2, PR.rowCount + 50, ['semanal', 'quincenal', 'mensual']); lista(PR, 'X', 2, PR.rowCount + 50, ['mensual', 'anual']); lista(DS, 'E', 2, DS.rowCount + 50, ['moratorios', 'interes', 'capital']);
  lista(C, 'C', 2, C.rowCount + 50, TIPOS_CTA);
  lista(R, 'C', 2, R.rowCount + 50, TIPOS_CRED);
  lista(I, 'C', 2, I.rowCount + 50, TIPOS_INV);
  lista(CM, 'E', 2, CM.rowCount + 50, CATS_G);
  for (const ws of [M, C, R, I, G, PR, DS, CM]) { const k = ws.getRow(1).values.findIndex(v => String(v || '').startsWith('ID')); if (k > 0) ws.getColumn(k).font = { color: { argb: 'FF9CB5BF' } }; }

  /* ---------- Instrucciones ---------- */
  const H = wb.addWorksheet('Instrucciones', { properties: { tabColor: { argb: 'FFFFD23F' } } });
  H.getColumn(1).width = 110;
  [
    ['Finanzas personales — copia en Excel', true],
    ['Generado: ' + new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })],
    [''],
    ['• Las columnas con encabezado gris claro son FÓRMULAS: Excel las calcula solo (saldos, deudas, patrimonio, rendimientos, presupuestos).'],
    ['• Puedes modificar las demás columnas: nombres, montos, fechas, tasas, etc. También puedes agregar filas nuevas (deja vacío el ID).'],
    ['• Para que tus cambios se vean en el sitio: entra a tu Panel de administración → "Subir Excel con cambios" y elige este archivo.'],
    ['• Antes de aplicar tus cambios, el sitio guarda un respaldo automático por si algo sale mal.'],
    ['• Si cambias el nombre de una cuenta, crédito o inversión, cámbialo igual en la hoja Movimientos.'],
    ['• Si borras una fila, ese registro se borra del sitio al subir el archivo. No borres la columna Usuario ni las columnas ID.'],
    ['• Tipos de movimiento: ingreso, gasto, transferencia (usa Cuenta destino), pago (usa Crédito), inversion y retiro (usan Inversión), prestamo y cobro (usan Préstamo).'],
    ['• Préstamos a otros: tipo de interés ninguno, porcentaje (con Tasa % y Periodo mensual o anual) o fijo (con Interés fijo). Forma de pago unico o parcialidades (con número de pagos, frecuencia y primer pago).'],
    ['• Los moratorios los calcula el sitio al descargar el Excel. Los descuentos van en la hoja Descuentos (aplicados a moratorios, interes o capital).'],
    ['• Compras a meses (hoja ComprasMeses): pon la tarjeta, la fecha, el monto total, los meses y la tasa anual (0 si es sin intereses). El monto completo se carga a la tarjeta; en gastos y presupuestos cuenta una mensualidad por mes.'],
    ['• Tipos de cuenta: efectivo, debito, ahorro, inversion.   Créditos: tarjeta o prestamo.   Inversiones: cetes, pagare, fondo, acciones, cripto, afore, otro.']
  ].forEach(([t, b], i) => { const c = H.getCell('A' + (i + 1)); c.value = t; c.font = b ? { bold: true, size: 16, color: { argb: TINTA } } : { size: 11 }; c.alignment = { wrapText: true }; });
  wb.worksheets.forEach((w, i) => { w.orderNo = i; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* =================== leer un Excel modificado =================== */
function val(c) {
  let v = c && c.value;
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) v = v.result; else if (v.richText) v = v.richText.map(r => r.text).join(''); else if ('text' in v) v = v.text; else if ('formula' in v || 'sharedFormula' in v) v = null;
  }
  return v === undefined ? null : v;
}
const txt = v => v == null ? '' : String(v).trim();
const num = v => { if (v == null || v === '') return null; if (typeof v === 'number') return v; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? NaN : n; };
const pad = n => String(n).padStart(2, '0');
function fecha(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date) return v.getUTCFullYear() + '-' + pad(v.getUTCMonth() + 1) + '-' + pad(v.getUTCDate());
  if (typeof v === 'number') { const d = new Date(Math.round((v - 25569) * 864e5)); return fecha(d); }
  let m = String(v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = String(v).trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/); if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
  return null;
}
const sinAcento = s => txt(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

async function leer(buffer, actuales) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); }
  catch (e) {   // algunos programas guardan las notas de celda de forma que la librería no entiende: se quitan y se vuelve a intentar
    const JSZip = require('jszip'), z = await JSZip.loadAsync(buffer);
    for (const f of Object.keys(z.files)) if (/^xl\/(comments\d*\.xml|drawings\/vmlDrawing\d*\.vml|threadedComments\/)/i.test(f)) z.remove(f);
    for (const f of Object.keys(z.files)) if (/^xl\/worksheets\/_rels\/.*\.rels$/.test(f)) { const t = await z.file(f).async('string'); z.file(f, t.replace(/<Relationship[^>]*(comments|vmlDrawing)[^>]*\/>/gi, '')); }
    for (const f of Object.keys(z.files)) if (/^xl\/worksheets\/sheet\d+\.xml$/.test(f)) { const t = await z.file(f).async('string'); z.file(f, t.replace(/<legacyDrawing[^>]*\/>/g, '')); }
    const ct = await z.file('[Content_Types].xml').async('string'); z.file('[Content_Types].xml', ct.replace(/<Override[^>]*(comments|vmlDrawing)[^>]*\/>/gi, ''));
    await wb.xlsx.load(await z.generateAsync({ type: 'nodebuffer' }));
  }
  const errores = [], avisos = [];
  const sh = n => wb.getWorksheet(n);
  for (const n of ['Usuarios', 'Cuentas', 'Movimientos', 'Creditos', 'Inversiones', 'Metas', 'Presupuestos']) if (!sh(n)) errores.push('Falta la hoja "' + n + '". Usa un Excel descargado desde el panel.');
  if (errores.length) return { errores };
  const filas = (n, f) => { const ws = sh(n); ws.eachRow({ includeEmpty: false }, (r, i) => { if (i === 1) return; const v = k => val(r.getCell(k)); if (!txt(v(1)) || txt(v(1)).toUpperCase() === 'TOTAL') return; f(v, i); }); };
  const err = (hoja, i, m) => { if (errores.length < 40) errores.push(`${hoja}, fila ${i}: ${m}`); };
  const existentes = new Map(actuales.map(p => [p.perfil.usuario, p]));
  const out = new Map(); // usuario -> {perfil cambios, finanzas}

  filas('Usuarios', (v, i) => {
    const u = txt(v(1)).toLowerCase();
    if (!existentes.has(u)) { avisos.push(`Usuarios, fila ${i}: "${u}" no existe en el sitio (las cuentas nuevas se crean registrándose).`); return; }
    if (out.has(u)) { err('Usuarios', i, `"${u}" está repetido.`); return; }
    const act = sinAcento(v(4));
    const base = existentes.get(u).finanzas || {};
    out.set(u, { perfil: { nombre: txt(v(2)) || existentes.get(u).perfil.nombre, correo: txt(v(3)), activo: act ? !['no', 'n', 'false', '0'].includes(act) : true },
      finanzas: { v: 1, demo: false, accounts: [], credits: [], investments: [], lent: sh('Prestamos') ? [] : (base.lent || []), compras: sh('ComprasMeses') ? [] : (base.compras || []), goals: [], budgets: {}, tx: [], ...{ v: base.v || 1 } } });
  });
  const de = (hoja, i, v) => { const u = txt(v(1)).toLowerCase(); const o = out.get(u); if (!o && existentes.has(u)) err(hoja, i, `el usuario "${u}" no está en la hoja Usuarios.`); else if (!o) avisos.push(`${hoja}, fila ${i}: usuario "${u}" desconocido; se ignoró.`); return o; };
  const monto = (hoja, i, x, campo, req) => { const n = num(x); if (n == null) { if (req) err(hoja, i, `falta ${campo}.`); return req ? 0 : ''; } if (isNaN(n)) { err(hoja, i, `${campo} no es un número.`); return 0; } return n; };

  filas('Cuentas', (v, i) => { const o = de('Cuentas', i, v); if (!o) return; const name = txt(v(2)); if (!name) return err('Cuentas', i, 'falta el nombre de la cuenta.');
    let t = sinAcento(v(3)) || 'debito'; if (!TIPOS_CTA.includes(t)) { err('Cuentas', i, `tipo "${txt(v(3))}" no válido (${TIPOS_CTA.join(', ')}).`); t = 'debito'; }
    if (o.finanzas.accounts.some(a => sinAcento(a.name) === sinAcento(name))) return err('Cuentas', i, `la cuenta "${name}" está repetida para ese usuario.`);
    o.finanzas.accounts.push({ id: txt(v(8)) || uid(), name, type: t, initial: monto('Cuentas', i, v(4), 'el saldo inicial') || 0 }); });
  filas('Creditos', (v, i) => { const o = de('Creditos', i, v); if (!o) return; const name = txt(v(2)); if (!name) return err('Creditos', i, 'falta el nombre.');
    const kind = sinAcento(v(3)); if (!TIPOS_CRED.includes(kind)) return err('Creditos', i, 'el tipo debe ser tarjeta o prestamo.');
    const c = { id: txt(v(18)) || uid(), kind, name, rate: monto('Creditos', i, v(6), 'la tasa') || 0 };
    if (kind === 'tarjeta') Object.assign(c, { limit: monto('Creditos', i, v(4), 'el límite', 1), balance: monto('Creditos', i, v(5), 'el saldo inicial') || 0, cutDay: monto('Creditos', i, v(7), 'el día de corte') || 1, payDay: monto('Creditos', i, v(8), 'el día de pago') || 1, minPct: monto('Creditos', i, v(11), 'el pago mínimo') || 5 });
    else { const st = fecha(v(10)); if (!st) err('Creditos', i, 'falta la fecha del 1er pago (dd/mm/aaaa).'); Object.assign(c, { principal: monto('Creditos', i, v(5), 'el monto prestado', 1), months: monto('Creditos', i, v(9), 'el plazo', 1), start: st || '' }); }
    o.finanzas.credits.push(c); });
  if (sh('ComprasMeses')) filas('ComprasMeses', (v, i) => { const o = de('ComprasMeses', i, v); if (!o) return;
    const tc = o.finanzas.credits.find(c => c.kind === 'tarjeta' && sinAcento(c.name) === sinAcento(v(2))); if (!tc) return err('ComprasMeses', i, `la tarjeta "${txt(v(2))}" no existe en la hoja Creditos.`);
    const date = fecha(v(3)); if (!date) return err('ComprasMeses', i, 'fecha de compra no válida (dd/mm/aaaa).');
    const amount = monto('ComprasMeses', i, v(6), 'el monto', 1); if (!(amount > 0)) return err('ComprasMeses', i, 'el monto debe ser mayor que cero.');
    const months = Math.round(monto('ComprasMeses', i, v(7), 'los meses', 1)); if (!(months >= 1 && months <= 120)) return err('ComprasMeses', i, 'los meses deben ser de 1 a 120.');
    const first = fecha(v(9)) || msiPrimerL(tc, date); if (first < date) return err('ComprasMeses', i, 'la primera mensualidad no puede ser antes de la compra.');
    o.finanzas.compras.push({ id: txt(v(16)) || uid(), card: tc.id, date, note: txt(v(4)) || 'Compra a meses', cat: txt(v(5)) || 'Otros gastos', amount, months, rate: monto('ComprasMeses', i, v(8), 'la tasa') || 0, first, liq: fecha(v(10)) || '' }); });
  filas('Inversiones', (v, i) => { const o = de('Inversiones', i, v); if (!o) return; const name = txt(v(2)); if (!name) return err('Inversiones', i, 'falta el nombre.');
    let t = sinAcento(v(3)) || 'otro'; if (!TIPOS_INV.includes(t)) { err('Inversiones', i, `tipo "${txt(v(3))}" no válido (${TIPOS_INV.join(', ')}).`); t = 'otro'; }
    const st = fecha(v(5)); if (!st) err('Inversiones', i, 'falta la fecha de inicio (dd/mm/aaaa).');
    const x = { id: txt(v(16)) || uid(), name, type: t, inst: txt(v(4)), start: st || '', amount: monto('Inversiones', i, v(6), 'el monto', 1), rate: monto('Inversiones', i, v(7), 'la tasa'), days: monto('Inversiones', i, v(8), 'el plazo') };
    const pmes = monto('Inversiones', i, v(19), 'el plazo en meses');
    if (pmes > 0 && st) { x.plazoU = 'meses'; x.plazo = pmes; const [yy, mm, dd] = st.split('-').map(Number), a = new Date(Date.UTC(yy, mm - 1, 1)); a.setUTCMonth(a.getUTCMonth() + pmes); const last = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 0)).getUTCDate(); a.setUTCDate(Math.min(dd, last)); x.days = Math.round((a - Date.UTC(yy, mm - 1, dd)) / 864e5); }
    else { x.plazoU = 'dias'; x.plazo = x.days; }
    const pr = monto('Inversiones', i, v(17), 'la tasa promocional'), ph = fecha(v(18));
    if (pr > 0) { if (!ph) err('Inversiones', i, 'pusiste tasa promocional pero falta "Promoción hasta".'); x.promoRate = pr; x.promoHasta = ph || ''; } else { x.promoRate = ''; x.promoHasta = ''; }
    const va = monto('Inversiones', i, v(9), 'el valor registrado'); if (va !== '') { x.value = va; x.valueDate = fecha(v(10)) || st; }
    const cl = fecha(v(11)); if (cl) x.closed = cl; o.finanzas.investments.push(x); });
  if (sh('Prestamos')) filas('Prestamos', (v, i) => { const o = de('Prestamos', i, v); if (!o) return; const per = txt(v(3)) || txt(v(2)), nombre = txt(v(2)) || per; if (!per) return err('Prestamos', i, 'falta la persona.');
    if (o.finanzas.lent.some(x => sinAcento(x.nombre) === sinAcento(nombre))) return err('Prestamos', i, `el préstamo "${nombre}" está repetido; usa nombres distintos.`);
    const f = fecha(v(5)); if (!f) err('Prestamos', i, 'falta la fecha (dd/mm/aaaa).');
    let ti = sinAcento(v(7)) || 'ninguno'; if (!INTS.includes(ti)) { err('Prestamos', i, 'el tipo de interés debe ser ninguno, porcentaje o fijo.'); ti = 'ninguno'; }
    let rel = sinAcento(v(4)).replace('companera', 'companero').replace('amiga', 'amigo') || 'otro'; if (!RELS.includes(rel)) rel = 'otro';
    const l = { id: txt(v(18)) || uid(), nombre, persona: per, relacion: rel, fecha: f || '', monto: monto('Prestamos', i, v(6), 'el monto', 1), interes: ti, tasa: '', periodo: sinAcento(v(9)) === 'anual' ? 'anual' : 'mensual', fijo: '', vence: fecha(v(11)) || '', nota: txt(v(13)).replace('[no se cobró]', '').trim() };
    if (ti === 'porcentaje') { l.tasa = monto('Prestamos', i, v(8), 'la tasa'); if (!(l.tasa > 0)) err('Prestamos', i, 'falta la tasa %.'); }
    if (ti === 'fijo') { l.fijo = monto('Prestamos', i, v(10), 'el interés fijo'); if (!(l.fijo > 0)) err('Prestamos', i, 'falta el interés fijo.'); }
    const cl = fecha(v(12)); if (cl) { l.closed = cl; l.motivo = txt(v(13)).includes('[no se cobró]') ? 'incobrable' : 'perdonado'; }
    if (sinAcento(v(19)) === 'parcialidades') { l.forma = 'parcialidades'; l.numPagos = Math.round(monto('Prestamos', i, v(20), 'el número de pagos', 1)); l.frecuencia = ['semanal', 'quincenal'].includes(sinAcento(v(21))) ? sinAcento(v(21)) : 'mensual'; l.primerPago = fecha(v(22)) || ''; if (!l.primerPago) err('Prestamos', i, 'falta la fecha del primer pago.'); else l.vence = cuotasL(l).slice(-1)[0]; }
    else { l.forma = 'unico'; l.numPagos = ''; l.primerPago = ''; l.frecuencia = 'mensual'; }
    const tm = monto('Prestamos', i, v(23), 'la tasa moratoria'); l.tasaMora = tm > 0 ? tm : ''; l.periodoMora = sinAcento(v(24)) === 'anual' ? 'anual' : 'mensual'; l.gracia = tm > 0 ? (monto('Prestamos', i, v(25), 'los días de gracia') || '') : '';
    if (tm > 0 && !l.vence) err('Prestamos', i, 'para cobrar moratorios hace falta la fecha de pago o el plan de pagos.');
    const prev = ((existentes.get(txt(v(1)).toLowerCase()) || {}).finanzas || {}).lent || []; l.descuentos = sh('Descuentos') ? [] : (((prev.find(x => x.id === l.id) || {}).descuentos) || []);
    o.finanzas.lent.push(l); });
  if (sh('Descuentos')) filas('Descuentos', (v, i) => { const o = de('Descuentos', i, v); if (!o) return; const l = o.finanzas.lent.find(x => sinAcento(x.nombre) === sinAcento(v(2))); if (!l) return err('Descuentos', i, `el préstamo "${txt(v(2))}" no existe en la hoja Prestamos.`);
    const f = fecha(v(3)); if (!f) return err('Descuentos', i, 'fecha no válida.'); const m = monto('Descuentos', i, v(4), 'el monto', 1); if (!(m > 0)) return;
    const a = sinAcento(v(5)); l.descuentos.push({ id: txt(v(7)) || uid(), fecha: f, monto: m, aplica: a.startsWith('mora') ? 'mora' : a.startsWith('cap') ? 'cap' : 'ord', motivo: txt(v(6)) }); });
  filas('Metas', (v, i) => { const o = de('Metas', i, v); if (!o) return; const name = txt(v(2)); if (!name) return err('Metas', i, 'falta el nombre.');
    o.finanzas.goals.push({ id: txt(v(9)) || uid(), name, target: monto('Metas', i, v(3), 'el objetivo', 1), saved: monto('Metas', i, v(4), 'lo ahorrado') || 0, date: fecha(v(5)) || '' }); });
  filas('Presupuestos', (v, i) => { const o = de('Presupuestos', i, v); if (!o) return; const cat = txt(v(2)); if (!cat) return; const l = monto('Presupuestos', i, v(3), 'el límite'); if (l > 0) o.finanzas.budgets[cat] = l; });
  filas('Movimientos', (v, i) => { const o = de('Movimientos', i, v); if (!o) return; const F = o.finanzas;
    const type = sinAcento(v(3)); if (!TIPOS_MOV.includes(type)) return err('Movimientos', i, `tipo "${txt(v(3))}" no válido (${TIPOS_MOV.join(', ')}).`);
    const date = fecha(v(2)); if (!date) return err('Movimientos', i, 'fecha no válida (usa dd/mm/aaaa).');
    const amount = monto('Movimientos', i, v(6), 'el monto', 1); if (!(amount > 0)) return err('Movimientos', i, 'el monto debe ser mayor que cero.');
    const cuenta = n => F.accounts.find(a => sinAcento(a.name) === sinAcento(n));
    const t = { id: txt(v(11)) || uid(), date, type, amount, cat: txt(v(4)), note: txt(v(5)) };
    const accN = txt(v(7)), a = cuenta(accN);
    if (a) t.acc = a.id;
    else { const tc = type === 'gasto' && F.credits.find(c => c.kind === 'tarjeta' && sinAcento(c.name) === sinAcento(accN)); if (tc) t.acc = 'cr:' + tc.id; else return err('Movimientos', i, accN ? `la cuenta "${accN}" no existe en la hoja Cuentas para ese usuario.` : 'falta la cuenta.'); }
    if (type === 'transferencia') { const d = cuenta(txt(v(8))); if (!d) return err('Movimientos', i, 'falta o no existe la cuenta destino.'); t.to = d.id; t.cat = ''; }
    if (type === 'pago') { const c = F.credits.find(c => sinAcento(c.name) === sinAcento(v(9))); if (!c) return err('Movimientos', i, `el crédito "${txt(v(9))}" no existe.`); t.credit = c.id; t.cat = ''; }
    if (type === 'prestamo' || type === 'cobro') { const l = F.lent.find(x => sinAcento(x.nombre) === sinAcento(v(12))); if (!l) return err('Movimientos', i, `el préstamo "${txt(v(12))}" no existe en la hoja Prestamos.`); t.lent = l.id; t.cat = ''; }
    if (type === 'inversion' || type === 'retiro') { const x = F.investments.find(x => sinAcento(x.name) === sinAcento(v(10))); if (!x) return err('Movimientos', i, `la inversión "${txt(v(10))}" no existe.`); t.inv = x.id; t.cat = ''; }
    if (type === 'gasto' && !t.cat) t.cat = 'Otros gastos';
    if (type === 'ingreso' && !t.cat) t.cat = 'Otros ingresos';
    F.tx.push(t); });
  return { errores, avisos, cambios: out };
}

module.exports = { generar, leer };
