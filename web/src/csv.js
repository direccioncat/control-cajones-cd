// CSV mínimo: lectura (para el seed) y escritura (para las exportaciones).

/** Parsea CSV con comillas dobles. Detecta separador ',' o ';' mirando la primera línea. */
export function parsearCsv(texto) {
  texto = texto.replace(/^﻿/, '');
  const primera = texto.split(/\r?\n/, 1)[0] || '';
  const sep = (primera.split(';').length > primera.split(',').length) ? ';' : ',';
  const filas = [];
  let fila = [], campo = '', comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (comillas) {
      if (ch === '"') {
        if (texto[i + 1] === '"') { campo += '"'; i++; } else comillas = false;
      } else campo += ch;
    } else if (ch === '"') comillas = true;
    else if (ch === sep) { fila.push(campo); campo = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo); filas.push(fila); fila = []; campo = '';
    } else campo += ch;
  }
  if (campo !== '' || fila.length) { fila.push(campo); filas.push(fila); }
  const datos = filas.filter(f => f.join('').trim() !== '');
  if (!datos.length) return [];
  const cab = datos.shift().map(c => c.trim().toLowerCase());
  return datos.map(f => Object.fromEntries(cab.map((c, i) => [c, (f[i] ?? '').trim()])));
}

/** Un valor como celda CSV. Los textos que empiezan con = + - @ se neutralizan (inyección de fórmulas en Excel). */
function celda(v, sep) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) v = v.toISOString();
  if (typeof v === 'number') return String(v);
  let s = String(v);
  if (/^[=+@\t\r]/.test(s) || /^-[^\d]/.test(s)) s = "'" + s;
  if (s.includes(sep) || /["\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** Arma un CSV (con BOM para que Excel lo abra en UTF-8). */
export function armarCsv(columnas, filas, sep = ';') {
  const lineas = [columnas.join(sep)];
  for (const f of filas) lineas.push(columnas.map(c => celda(f[c], sep)).join(sep));
  return '﻿' + lineas.join('\r\n') + '\r\n';
}
