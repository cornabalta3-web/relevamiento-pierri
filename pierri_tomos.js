(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./pierri_core.js'), require('./pierri_texto.js'));
  else root.PierriTomos = factory(root.PierriCore, root.PierriTexto);
})(typeof self !== 'undefined' ? self : this, function (PierriCore, PierriTexto) {
  'use strict';

  const RE_INICIO = /VISTO\s*:?\s*El\s+expediente/i;
  const RE_EXP = /expediente\s*N?\s*[°ºo*“"']*\s*(\d{4})\s*-?\s*(\d{5,7})\s*\/\s*(\d{4})/i;
  const RE_EXP_TEMPRANO = /^[\s\S]{0,400}?(\d{4})\s*-?\s*(\d{5,7})\s*\/\s*(\d{4})/;
  const RE_FIN = /PROTOCOL[IÍ]CESE|PROTOCOLICESE|RESUELVE\s*:|\bORDENAR\b|\bDESESTIMAR\b/i;
  const RE_FIN_FUERTE = /PROTOCOL[IÍ]CESE|PROTOCOLICESE/i;
  const RE_RESOLUTIVA = /RESUELVE\s*:|PROTOCOL[IÍ]CESE|PROTOCOLICESE|\bORDENAR\b|\bDESESTIMAR\b|\bART[IÍ]CULO\s+1/i;
  const RE_ORDEN_INSCRIPCION = /ORDENAR[\s\S]{0,1200}?(Registro\s+Personal\s+de\s+Poseedores|inscripci[oó]n[\s\S]{0,200}?Registro)/i;
  const RE_ORDENAR = /\bORDENAR\b/i;
  function puntajeResolucion(texto) {
    if (RE_ORDEN_INSCRIPCION.test(texto)) return 3;      // ordena la inscripción: es la que buscamos
    if (RE_ORDENAR.test(texto)) return 2;                 // ordena algo, pero no la inscripción
    return 1;                                             // rectifica, desestima, archiva
  }
  function textoDeItems(items) { return items.map(t => t.str).join(' ').replace(/\s+/g, ' ').trim(); }
  function esTomo(pags) { return pags.length > 6 || pags.filter(t => RE_INICIO.test(t)).length > 1; }
  function expedienteDelNombre(nombre) {
    const m = String(nombre || '').match(/(\d{4})-(\d{5,7})-(\d{4})/);
    return m ? `${m[1]}-${m[2]}/${m[3]}` : null;
  }
  function cortarTomo(pags, expArchivo, opciones) {
    if (opciones && opciones.modo === 'expediente') return cortarExpediente(pags, expArchivo);
    const unidades = [], sueltas = [];
    let abierta = null;
    const cerrar = () => { if (abierta) { unidades.push(abierta); abierta = null; } };
    for (let p = 0; p < pags.length; p++) {
      const t = pags[p] || '';
      const esInicio = RE_INICIO.test(t) || (RE_EXP_TEMPRANO.test(t) && !RE_FIN.test(t));
      const esFin = RE_FIN.test(t);
      if (esInicio) {
        cerrar();
        const m = t.match(RE_EXP);
        abierta = { desde: p, hasta: p, expediente: m ? `${m[1]}-${m[2]}/${m[3]}` : null };
        if (esFin && RE_FIN_FUERTE.test(t)) cerrar();
        continue;
      }
      if (abierta) {
        abierta.hasta = p;
        if (!abierta.expediente) { const m = t.match(RE_EXP); if (m) abierta.expediente = `${m[1]}-${m[2]}/${m[3]}`; }
        if (esFin || abierta.hasta - abierta.desde >= 3) cerrar();
        continue;
      }
      if (esFin && sueltas.length && sueltas[sueltas.length - 1] === p - 1) {
        const desde = sueltas.pop();
        const m = t.match(RE_EXP) || (pags[desde] || '').match(RE_EXP);
        unidades.push({ desde, hasta: p, expediente: m ? `${m[1]}-${m[2]}/${m[3]}` : null, dudosa: true });
        continue;
      }
      sueltas.push(p);
    }
    cerrar();
    const texto = u => pags.slice(u.desde, u.hasta + 1).join(' ');
    const conParteResolutiva = unidades.filter(u => RE_RESOLUTIVA.test(texto(u)));
    const cuerpo = unidades.filter(u => !RE_RESOLUTIVA.test(texto(u)));
    if (conParteResolutiva.length) {
      const paginasCuerpo = cuerpo.reduce((a, u) => a + (u.hasta - u.desde + 1), 0);
      const elegidas = unaPorExpediente(conParteResolutiva, texto, expArchivo);
      return { unidades: elegidas, sueltas, paginasCuerpo, bloquesDescartados: cuerpo.length,
        resolucionesTramite: conParteResolutiva.length - elegidas.length };
    }
    return { unidades, sueltas, paginasCuerpo: 0, bloquesDescartados: 0 };
  }
  function mejorDe(lista, texto, puntaje) {
    const pj = puntaje || puntajeResolucion;   // el modo expediente pasa el suyo (ORDENAR en mayúsculas)
    let mejor = lista[0], mejorPuntaje = pj(texto(lista[0]));
    for (const u of lista.slice(1)) {
      const p = pj(texto(u));
      if (p > mejorPuntaje || (p === mejorPuntaje && u.desde > mejor.desde)) { mejor = u; mejorPuntaje = p; }
    }
    mejor.descartadasDelExpediente = lista.length - 1;
    return mejor;
  }
  function unaPorExpediente(unidades, texto, expArchivo, puntaje) {
    if (expArchivo) {
      const elegida = mejorDe(unidades, texto, puntaje);
      if (!elegida.expediente) elegida.expediente = expArchivo;
      return [elegida];
    }
    const porExp = new Map(), sinExp = [];
    for (const u of unidades) {
      if (!u.expediente) { sinExp.push(u); continue; }
      if (!porExp.has(u.expediente)) porExp.set(u.expediente, []);
      porExp.get(u.expediente).push(u);
    }
    if (porExp.size === 1) {
      const [exp, lista] = [...porExp][0];
      const elegida = mejorDe(lista.concat(sinExp), texto, puntaje);
      if (!elegida.expediente) elegida.expediente = exp;
      return [elegida];
    }
    const elegidas = [];
    for (const [, lista] of porExp) elegidas.push(lista.length === 1 ? lista[0] : mejorDe(lista, texto, puntaje));
    return elegidas.concat(sinExp).sort((a, b) => a.desde - b.desde);
  }


  const TEXTO_UTIL_MIN_CARACTERES = 200;
  const TEXTO_UTIL_MIN_PROPORCION = 0.6;   // de las palabras, cuántas tienen dos letras seguidas o más
  function esTextoUtil(t) {
    const s = String(t || '').replace(/\s+/g, ' ').trim();
    if (s.length < TEXTO_UTIL_MIN_CARACTERES) return false;
    let palabras = 0, buenas = 0;
    for (const p of s.split(' ')) {
      if (!/\p{L}/u.test(p)) continue;
      palabras++;
      if (/\p{L}\p{L}/u.test(p)) buenas++;
    }
    return palabras > 0 && buenas / palabras >= TEXTO_UTIL_MIN_PROPORCION;
  }
  function calidadTexto(t) {
    if (!/[\p{L}\p{N}]/u.test(String(t || ''))) return 0;
    return esTextoUtil(t) ? 2 : 1;
  }

  const MARCAS = Object.freeze({ INICIO: 1, DISPOSITIVA: 2, FIN: 4, ORDENA: 8, CEDULA: 16, DDJJ: 32, DOC_FECHA: 64, EMPLAZA: 128 });
  function nombresMarcas(bits) { return Object.keys(MARCAS).filter(k => bits & MARCAS[k]); }

  const N_DE = '(?:N\\s*[°ºoO]\\.?|N[Rr][Oo]\\.?|N\\.|N[UuÚú][Mm][Ee][Rr][Oo])';
  const RE_RESOLUCION_NRO = new RegExp(`(?:RESOLUCI[OÓ]N\\s*${N_DE}?|(?<![a-záéíóúñü,;]\\s{0,2})Resoluci[oó]n\\s*${N_DE})\\s*:?\\s*(\\d[\\d.]*)`);
  const INICIO_RESOLUCION_CARACTERES = 400;
  const numeroTitulo = t => { const m = String(t || '').slice(0, INICIO_RESOLUCION_CARACTERES).match(RE_RESOLUCION_NRO); return m ? m[1].replace(/\./g, '') : null; };
  const RE_TITULO_SIN_NUMERO = new RegExp(`R\\s?E\\s?S\\s?[O0]\\s?L\\s?U\\s?C\\s?[IÍ1l]\\s?[OÓ0]\\s?N\\s*${N_DE}(?![A-Za-zÁÉÍÓÚÑáéíóúñ])`);
  const tituloResolucion = t => !!numeroTitulo(t) || RE_TITULO_SIN_NUMERO.test(String(t || '').slice(0, INICIO_RESOLUCION_CARACTERES));
  const RE_INICIO_VISTO = /\b(?:VISTO\s*:?|[Vv]isto\s*:)\s*[Ee][Ll]\s+[Ee][Xx][Pp](?:[Ee][Dd][Ii][Ee][Nn][Tt][Ee]|[Tt][Ee]\b)|\bY\s+VISTOS\s*:/;
  const RE_INICIO_VISTO_MINUSCULAS = new RegExp(`(?<![a-záéíóúñü,;]\\s{0,2})\\bVisto\\s+el\\s+Exp(?:ediente|te\\b\\.?)\\s*${N_DE}\\s*\\d`);
  function posicionVisto(s) {
    const i = s.search(RE_INICIO_VISTO), j = s.slice(0, INICIO_RESOLUCION_CARACTERES).search(RE_INICIO_VISTO_MINUSCULAS);
    return i < 0 ? j : j < 0 ? i : Math.min(i, j);
  }
  const RE_DISPOSITIVA_FUERTE = /RESUELVE\s*:|PROTOCOL[IÍ]CESE/i;
  const RE_VERBO_MAYUSCULAS = /\b(?:ORDENAR|DESESTIMAR)\b/;
  const RE_ARTICULO_PRIMERO = /\bART(?:[IÍ]CULO|\.)\s*(?:1(?!\d)|PRIMERO\b)/gi;
  const RE_VERBO_DISPOSITIVO = /\b(?:ORDENAR|DESESTIMAR|RECHAZAR|HACER\s+LUGAR|DISPONER)\b/i;
  const ART_VERBO_CARACTERES = 80;
  const RE_ART_DE_NORMA = /^\s*[°ºo]?\s*\.?\s*(?:[,)\-–]\s*)?(?:inc(?:iso|\.)?\s*\w+\)?\s*,?\s*)?(?:de\s+la\s+(?:Ley|Resoluci[oó]n|Constituci[oó]n)|del?\s+(?:Decreto|C[oó]digo|Reglamento))/i;
  function articuloPrimeroDispositivo(t) {
    for (const m of String(t).matchAll(RE_ARTICULO_PRIMERO)) {
      const fin = m.index + m[0].length, despues = t.slice(fin, fin + ART_VERBO_CARACTERES);
      if (RE_ART_DE_NORMA.test(despues)) continue;
      if (/RESUELVE/i.test(t.slice(0, m.index)) || RE_VERBO_DISPOSITIVO.test(despues)) return true;
    }
    return false;
  }
  function esDispositiva(t) { const s = String(t || ''); return RE_DISPOSITIVA_FUERTE.test(s) || RE_VERBO_MAYUSCULAS.test(s) || articuloPrimeroDispositivo(s); }
  const RE_CEDULA_TITULO = PierriTexto.CEDULA_TITULO;
  const CEDULA_TITULO_CARACTERES = 300;
  const RE_NOTIFICADO = /n[oó0]t[iíl1]f[iíl1]cad[oa]s?\b|\brecib[ií1l]\s+(?:una\s+)?c[oó0]pia/i;
  const tituloCedula = s => RE_CEDULA_TITULO.test(String(s || '').slice(0, CEDULA_TITULO_CARACTERES));
  function inicioOCedula(t) {
    const s = String(t || '');
    const visto = posicionVisto(s);
    const arriba = s.slice(0, INICIO_RESOLUCION_CARACTERES);
    const pos = [visto, arriba.search(RE_RESOLUCION_NRO), arriba.search(RE_TITULO_SIN_NUMERO)].filter(i => i >= 0);
    const inicio = pos.length ? Math.min(...pos) : -1;
    const titulo = s.slice(0, CEDULA_TITULO_CARACTERES).search(RE_CEDULA_TITULO);
    const cedula = titulo >= 0 ? (inicio < 0 || titulo < inicio) : !!PierriTexto.marcasNotificacion(inicio < 0 ? s : s.slice(0, inicio));
    return { inicio: !cedula && inicio >= 0, cedula, soloNumero: !cedula && inicio >= 0 && visto < 0 };
  }
  function esCedula(t) { return inicioOCedula(t).cedula; }
  const RE_ORDENAR_MAYUSCULAS = /\b[O0]R[DO0][EÉ]NAR\b/g;
  const RE_INSCRIPCION_DESPUES = /^[\s\S]{0,1200}?(?:Registro\s+Personal\s+de\s+Poseedores|\bR\.?\s?P\.?\s?P\b|inscripci[oó]n[\s\S]{0,200}?Registro|\btom[ae]n?\s+raz[oó]n[\s\S]{0,80}?(?:\bRegistro\b|\bR\.?\s?P\.?\s?P\b))/i;
  const RE_VERBO_DE_ARTICULO = /(?:RESUELVE\s*:|\bART(?:[IÍ]CULO|\.)\s*(?:\d+\s*[°ºo]?|PRIMERO|SEGUNDO|TERCERO|CUARTO)\s*[.\-–—:]*)\s*(ORDENAR|DESESTIMAR)\b/gi;
  function verbosDeArticulos(s) {
    const i = s.search(/RESUELVE\s*:/i);
    if (i < 0) return [];
    return [...s.slice(i).matchAll(RE_VERBO_DE_ARTICULO)].map(m => ({ verbo: m[1].toUpperCase(), fin: i + m.index + m[0].length }));
  }
  function ordenaInscripcion(t) {
    const s = String(t || '');
    const finales = [...s.matchAll(RE_ORDENAR_MAYUSCULAS)].map(m => m.index + m[0].length)
      .concat(verbosDeArticulos(s).filter(v => v.verbo === 'ORDENAR').map(v => v.fin));
    return finales.some(fin => RE_INSCRIPCION_DESPUES.test(s.slice(fin, fin + 1500)));
  }
  const puntajeExpediente = t => (ordenaInscripcion(t) ? 3 : /\b(?:ORDENAR|DESESTIMAR)\b/.test(t) || verbosDeArticulos(String(t || '')).length ? 2 : 1);
  const RE_PROVIDENCIA = /^[\s\S]{0,200}?\bRef(?:erencia|\.)?\s*:?\s*Exp(?:ediente|te)\b|Previo\s+a\s+emitir\s+(?:el\s+)?Dictamen|\bEmpl[aá]cese\b|previo\s+a\s+la\s+prosecuci[oó]n/i;
  const esProvidencia = t => { const s = String(t || ''); return !!s && !RE_DISPOSITIVA_FUERTE.test(s) && !tituloResolucion(s) && !ordenaInscripcion(s) && RE_PROVIDENCIA.test(s); };
  const esFinExpediente = s => RE_DISPOSITIVA_FUERTE.test(s) || RE_VERBO_MAYUSCULAS.test(s);
  const RESOLUCION_FOJAS_TEXTO = 6, RESOLUCION_FOJAS = 10, BLOQUE_FOJAS_TEXTO = 4, BLOQUE_FOJAS = 8;
  const RE_DDJJ = /DECLARACI[OÓ]N\s+JURADA/gi;
  const RE_DDJJ_CERCA = /posesi[oó]n|\bpose[oe]\b|antig[üuú]edad|9150/i;
  const DDJJ_CERCA_CARACTERES = 300;
  function hayDDJJ(t) {
    for (const m of String(t).matchAll(RE_DDJJ)) {
      const zona = t.slice(Math.max(0, m.index - DDJJ_CERCA_CARACTERES), m.index + m[0].length + DDJJ_CERCA_CARACTERES);
      if (RE_DDJJ_CERCA.test(zona)) return true;
    }
    return false;
  }
  const RE_DOCUMENTO = /\b(?:boletos?|cesi[oó]n(?:es)?|recibos?|boletas?|facturas?)\b/gi;
  const RE_FECHA_DOC = /\b\d{1,2}\s*[\/\-.]\s*\d{1,2}\s*[\/\-.]\s*(?:19|20)\d{2}\b|\b(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre)\s+(?:del?\s+)?(?:a[nñ]o\s+)?(?:19|20)\d{2}\b/i;
  const DOC_FECHA_CARACTERES = 200;
  function hayDocumentoConFecha(t) {
    for (const m of String(t).matchAll(RE_DOCUMENTO)) {
      if (RE_FECHA_DOC.test(t.slice(Math.max(0, m.index - DOC_FECHA_CARACTERES), m.index + m[0].length + DOC_FECHA_CARACTERES))) return true;
    }
    return false;
  }
  function marcasPagina(t) {
    const s = String(t || '').replace(/\s+/g, ' ').trim();
    if (!s) return 0;
    let m = 0;
    const ic = inicioOCedula(s);
    if (ic.inicio) m |= MARCAS.INICIO;
    if (esDispositiva(s)) m |= MARCAS.DISPOSITIVA;
    if (RE_FIN_FUERTE.test(s)) m |= MARCAS.FIN;
    if (ordenaInscripcion(s)) m |= MARCAS.ORDENA;
    if (ic.cedula) m |= MARCAS.CEDULA;
    if (hayDDJJ(s)) m |= MARCAS.DDJJ;
    if (!(m & (MARCAS.INICIO | MARCAS.DISPOSITIVA | MARCAS.CEDULA)) && hayDocumentoConFecha(s)) m |= MARCAS.DOC_FECHA;
    if (PierriTexto.marcasEmplazamiento(s)) m |= MARCAS.EMPLAZA;
    return m;
  }
  function cortarExpediente(pags, expArchivo) {
    const n = pags.length;
    const txt = pags.map(t => esTextoUtil(t) ? String(t).replace(/\s+/g, ' ').trim() : '');
    const marcas = txt.map(marcasPagina);
    for (let p = 0; p < n; p++) {
      if (!txt[p] || (marcas[p] & MARCAS.EMPLAZA)) continue;
      const q = p + 1 < n && !txt[p + 1] ? p + 2 : p + 1;
      if (q < n && txt[q] && !(marcas[q] & MARCAS.EMPLAZA) && PierriTexto.marcasEmplazamiento(txt[p] + ' ' + txt[q])) marcas[q] |= MARCAS.EMPLAZA;
    }
    const sinTexto = [];
    txt.forEach((t, p) => { if (!t) sinTexto.push(p); });
    const expDe = t => { const m = t.match(RE_EXP); return m ? `${m[1]}-${m[2]}/${m[3]}` : null; };
    const bloques = [], sueltas = [];
    let abierta = null;
    const cerrar = () => { if (abierta) { bloques.push(abierta); abierta = null; } };
    const repiteTitulo = (a, q) => !!a && !a.cedula && !!a.titulo && q < n && !!txt[q] && inicioOCedula(txt[q]).soloNumero
      && (!a.numero || numeroTitulo(txt[q]) === a.numero);
    const cerrarConCola = p => {
      const sig = p + 1 < n && !txt[p + 1] && p + 2 < n && txt[p + 2] ? p + 2 : p + 1;
      if (!(marcas[p] & MARCAS.FIN) && repiteTitulo(abierta, sig)) { abierta.hasta = sig - 1; return sig - 1; }
      const tomar = !abierta.cedula && !(marcas[p] & MARCAS.FIN) && sig < n
        && (marcas[sig] & MARCAS.FIN) && !(marcas[sig] & (MARCAS.INICIO | MARCAS.CEDULA));
      if (tomar) abierta.hasta = sig;
      cerrar();
      return tomar ? sig : p;
    };
    const largoCumplido = a => (a.titulo && !a.dispositiva
      ? a.conTexto >= RESOLUCION_FOJAS_TEXTO || a.hasta - a.desde + 1 >= RESOLUCION_FOJAS
      : a.conTexto >= BLOQUE_FOJAS_TEXTO || a.hasta - a.desde + 1 >= BLOQUE_FOJAS);
    const cerrarPorLargo = p => {
      let q = p;
      while (q > abierta.desde && !txt[q]) q--;
      if (q <= abierta.desde) return cerrar();
      abierta.hasta = q - 1;
      cerrar();
      for (let i = q; i <= p; i++) sueltas.push(i);
    };
    for (let p = 0; p < n; p++) {
      const t = txt[p], mk = marcas[p], esFin = esFinExpediente(t);
      if ((mk & MARCAS.CEDULA) && !(abierta && !abierta.cedula && !tituloCedula(t))) {
        if (abierta && abierta.cedula && !tituloCedula(t) && abierta.hasta === p - 1) {
          abierta.hasta = p;
          if (esFin || RE_NOTIFICADO.test(t) || abierta.hasta - abierta.desde >= 3) cerrar();
          continue;
        }
        cerrar();
        abierta = { desde: p, hasta: p, expediente: expDe(t), cedula: true };
        if (esFin || RE_NOTIFICADO.test(t)) cerrar();
        continue;
      }
      const sigue = repiteTitulo(abierta, p);
      if ((mk & MARCAS.INICIO) && !sigue) {
        cerrar();
        abierta = { desde: p, hasta: p, expediente: expDe(t), conTexto: 1, dispositiva: !!(mk & MARCAS.DISPOSITIVA),
          numero: numeroTitulo(t), titulo: tituloResolucion(t) };
        if (mk & MARCAS.FIN) cerrar();
        continue;
      }
      if (abierta) {
        abierta.hasta = p;
        if (t) abierta.conTexto = (abierta.conTexto || 0) + 1;
        if (mk & MARCAS.DISPOSITIVA) abierta.dispositiva = true;
        if (!abierta.expediente) abierta.expediente = expDe(t);
        if (abierta.cedula) { if (esFin || RE_NOTIFICADO.test(t) || abierta.hasta - abierta.desde >= 3) cerrar(); }
        else if (esFin) p = cerrarConCola(p);
        else if (!sigue && largoCumplido(abierta)) cerrarPorLargo(p);
        continue;
      }
      if (RE_DISPOSITIVA_FUERTE.test(t) && sueltas.length && sueltas[sueltas.length - 1] === p - 1) {
        let desde = p - 1;
        if (!txt[desde] && sueltas[sueltas.length - 2] === p - 2 && txt[p - 2]) desde = p - 2;
        if (esProvidencia(txt[desde])) desde = p;   // la anterior es una providencia: la «dudosa» es la foja sola
        while (sueltas.length && sueltas[sueltas.length - 1] >= desde) sueltas.pop();
        abierta = { desde, hasta: p, expediente: expDe(t) || expDe(txt[desde]), dudosa: true };
        p = cerrarConCola(p);
        continue;
      }
      sueltas.push(p);
    }
    cerrar();
    const texto = u => txt.slice(u.desde, u.hasta + 1).join(' ');
    const cedulas = [], candidatas = [], cuerpo = [];
    for (const b of bloques) {
      if (!b.cedula && b.dudosa && PierriTexto.esCedulaTexto(texto(b))) b.cedula = true;
      if (b.cedula) cedulas.push({ desde: b.desde, hasta: b.hasta, expediente: b.expediente, transcribe: esDispositiva(texto(b)) });
      else (esDispositiva(texto(b)) && !esProvidencia(texto(b)) ? candidatas : cuerpo).push(b);
    }
    const paginasCuerpo = cuerpo.reduce((a, u) => a + (u.hasta - u.desde + 1), 0);
    const elegidas = candidatas.length ? unaPorExpediente(candidatas, texto, expArchivo, puntajeExpediente) : [];
    for (const u of elegidas) u.ordena = ordenaInscripcion(texto(u));
    const tramite = candidatas.filter(u => !elegidas.includes(u))
      .map(u => ({ desde: u.desde, hasta: u.hasta, expediente: u.expediente, ordena: ordenaInscripcion(texto(u)) }));
    const enElegida = new Set();
    for (const u of elegidas) for (let p = u.desde; p <= u.hasta; p++) enElegida.add(p);
    const resto = [];
    for (let p = 0; p < n; p++) if (!enElegida.has(p)) resto.push(p);
    return { modo: 'expediente', unidades: elegidas, sueltas, paginasCuerpo, bloquesDescartados: cuerpo.length,
      resolucionesTramite: tramite.length, tramite, cedulas, resto, sinTexto, marcas };
  }

  function unidadesDe(pags, nombre, h) {
    const unidades = [];
    let sueltas = [];
    const tipo = esTomo(pags) ? 'tomo' : 'suelta';
    let paginasCuerpo = 0, bloquesDescartados = 0, resolucionesTramite = 0;
    if (tipo === 'tomo') {
      const r = cortarTomo(pags, expedienteDelNombre(nombre));
      sueltas = r.sueltas; paginasCuerpo = r.paginasCuerpo || 0; bloquesDescartados = r.bloquesDescartados || 0;
      resolucionesTramite = r.resolucionesTramite || 0;
      r.unidades.forEach(u => unidades.push({ nombre: `${nombre}#p${u.desde + 1}-${u.hasta + 1}`, texto: pags.slice(u.desde, u.hasta + 1).join(' '), paginas: u.hasta - u.desde + 1,
        tomo: { archivo: nombre, desde: u.desde, hasta: u.hasta, expedienteVisto: u.expediente, dudosa: !!u.dudosa },
        nombreControl: u.expediente ? `documento_${u.expediente.replace('/', '-')}_tomo.pdf` : null, id: `${h}#${u.desde}` }));
    } else {
      unidades.push({ nombre, texto: pags.join(' '), paginas: pags.length, tomo: null, nombreControl: nombre, id: h });
    }
    return { unidades, tipo, sueltas, paginasCuerpo, bloquesDescartados, resolucionesTramite };
  }

  function leerTexto(u) { return PierriTexto.extraerDeTexto(u.texto, u.nombreControl); }
  function registroBase(u, h) {
    return { archivo: u.nombre, hash: u.id, hash_archivo: h, paginas: u.paginas, tomo: u.tomo, tokens: 0 };
  }
  function registroPorTexto(base, u, lect, cfg, tabla, vistos) {
    const derivado = PierriCore.procesarRegistro(lect.extraido, cfg, tabla, vistos, { nombreArchivo: u.nombreControl, textoCapaPDF: u.texto });
    return Object.assign(base, { extraido: lect.extraido, derivado, fuente: 'texto', lectura: { fuente: 'texto', cobertura: lect.cobertura, faltan: lect.faltan } });
  }
  function registroIncompleto(base, u, lect, cfg, tabla, vistos, porque, fallaModelo) {
    const derivado = PierriCore.procesarRegistro(lect.extraido, cfg, tabla, vistos, { nombreArchivo: u.nombreControl, textoCapaPDF: u.texto });
    derivado.revisar = true;
    derivado.motivos_revision = (derivado.motivos_revision || []).concat(['el texto del PDF no alcanzó: faltan ' + lect.faltan.join(', ') + (porque || '')]);
    return Object.assign(base, { extraido: lect.extraido, derivado, fuente: 'texto_incompleto', falla_modelo: fallaModelo || null,
      lectura: { fuente: 'texto_incompleto', cobertura: lect.cobertura, faltan: lect.faltan } });
  }

  const MODELO_POR_DEFECTO = 'claude-haiku-4-5-20251001';
  const MODELO_DISCO = 'claude-haiku-5-5';
  const RE_GENERACION_5 = /^claude-(?:haiku|sonnet|opus)-5(?:-|$)|^claude-(?:fable|mythos)-/;
  function parametrosModelo(modelo, o) {
    if (!RE_GENERACION_5.test(String(modelo || ''))) return { temperature: 0 };
    const x = { output_config: { effort: (o && o.esfuerzo) || 'low' } };
    if (o && o.pensamiento === 'apagado') x.thinking = { type: /^claude-sonnet-5-5$/.test(String(modelo)) ? 'between_tools' : 'disabled' };
    else if (o && o.pensamiento === 'adaptativo') x.thinking = { type: 'adaptive' };
    return x;
  }
  function cuerpoModelo(datosB64, modelo, sistema, usuario) {
    return {
      model: modelo || MODELO_POR_DEFECTO, max_tokens: 3000, ...parametrosModelo(modelo || MODELO_POR_DEFECTO),
      system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: datosB64 } },
        { type: 'text', text: usuario },
      ] }],
    };
  }
  function tokensDe(data) {
    const u = (data && data.usage) || {};
    return (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  }
  function respuestaModelo(data) {
    const texto = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
    const extraido = PierriCore.parsearJSON(texto);
    if (!extraido) return null;
    extraido._fuente = 'modelo';
    return { extraido, tokens: tokensDe(data) };
  }
  const RE_LIMITE_GASTO = /reached your specified (?:workspace )?API usage limits|enforced_spend_limit_reached|monthly API usage threshold/i;
  function motivoModelo(err) {
    const m = String((err && err.message) || err || '');
    const api = (m.match(/la API respondió (\d{3})/) || [])[1], pdf = (m.match(/GitHub no devolvió el PDF \(respuesta (\d{3})\)/) || [])[1];
    if (pdf) return Number(pdf) >= 500
      ? { texto: 'GitHub no está entregando los PDF guardados (falla de su lado); probá en unos minutos', grave: false }
      : { texto: 'GitHub no devolvió el PDF de esa resolución: si recién se cargó, hay que esperar unos minutos', grave: false, documento: true };
    if (/conexión con GitHub/i.test(m)) return { texto: 'no hay conexión con GitHub', grave: false };
    if (api) {
      const st = Number(api);
      if (st === 401) return { texto: 'la clave de API no es válida', grave: true };
      if ((st === 400 || st === 429) && RE_LIMITE_GASTO.test(m)) return { texto: 'se llegó al límite de gasto de la cuenta de Anthropic', grave: true };
      if (st === 402 || (st === 400 && /credit balance|billing/i.test(m))) return { texto: 'la cuenta de Anthropic no tiene crédito', grave: true };
      if (st === 403) return { texto: 'la clave no tiene permiso para usar la IA', grave: true };
      if (st === 429) return { texto: 'demasiados pedidos seguidos; reintentar en unos minutos', grave: false };
      if (st === 529) return { texto: 'Anthropic está sobrecargado; probá en unos minutos', grave: false };
      if (st >= 500) return { texto: 'Anthropic tuvo una falla de su lado; probá en unos minutos', grave: false };
      if (st === 413) return { texto: 'el PDF de esa resolución es demasiado grande para mandarlo a la IA', grave: false, documento: true };
      if (st === 400) return { texto: 'la API rechazó el PDF de esa resolución: puede estar dañado o ser demasiado grande', grave: false, documento: true };
    }
    if (/invalid x-api-key|API key is invalid|authentication_error/i.test(m)) return { texto: 'la clave de API no es válida', grave: true };
    if (/credit balance|billing/i.test(m)) return { texto: 'la cuenta de Anthropic no tiene crédito', grave: true };
    if (RE_LIMITE_GASTO.test(m)) return { texto: 'se llegó al límite de gasto de la cuenta de Anthropic', grave: true };
    if (/no devolvió JSON/i.test(m)) return { texto: 'la IA contestó, pero no pudo leerla', grave: false, documento: true };
    if (/fetch failed|ENOTFOUND|ECONN|network|No hay conexión|error de red/i.test(m)) return { texto: 'no hay conexión a internet', grave: false };
    return { texto: 'la IA no respondió (' + m.slice(0, 120) + ')', grave: false };
  }
  function fusionar(deTexto, delModelo) {
    const e = JSON.parse(JSON.stringify(delModelo || {}));
    const t = deTexto || {}, afT = Array.isArray(t.dominio && t.dominio.afectados) ? t.dominio.afectados : [], posT = t.posesion || {};
    e._fuente = 'mixto';
    e.dominio = e.dominio || {}; e.posesion = e.posesion || {};
    if (!e.expediente && t.expediente) e.expediente = t.expediente;
    if (afT.length) {
      for (const a of e.dominio.afectados || []) {
        if (!a || a.cuenta) continue;
        const x = afT.find(y => y && y.matricula === a.matricula && y.cuenta);
        if (x) a.cuenta = x.cuenta;
      }
      if (!(e.dominio.afectados || []).length) e.dominio.afectados = afT;
    }
    if (!e.posesion.antiguedad_anios && !e.posesion.fecha_inicio_declarada && (posT.antiguedad_anios || posT.fecha_inicio_declarada))
      Object.assign(e.posesion, posT);
    if (posT.antiguedad_anios || posT.fecha_inicio_declarada)
      e._posesion_texto = { antiguedad_anios: posT.antiguedad_anios == null ? null : posT.antiguedad_anios, antiguedad_meses: posT.antiguedad_meses || 0,
        fecha_referencia: posT.fecha_referencia || null, fecha_inicio_declarada: posT.fecha_inicio_declarada || null, frase: posT.texto_original || 'lectura por texto' };
    return e;
  }
  function cuerpoImagenes(imagenes, modelo, sistema, usuario, maxTokens, opciones) {
    const contenido = [];
    (imagenes || []).forEach((datos, i) => {
      contenido.push({ type: 'text', text: `Imagen ${i + 1} de ${imagenes.length}` });
      contenido.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: datos } });
    });
    contenido.push({ type: 'text', text: usuario });
    return {
      model: modelo || MODELO_DISCO, max_tokens: maxTokens || 3000, ...parametrosModelo(modelo || MODELO_DISCO, opciones),
      system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: contenido }],
    };
  }
  const AGREGADO_VENTANA = 'Las imágenes son páginas consecutivas de un expediente, numeradas en el orden en que van. Pueden no ser todas de la '
    + 'resolución: leé solo la resolución original, no una cédula ni una nota que la transcriba o la nombre. Agregá al JSON tres claves: '
    + '"_hay_resolucion" (true o false), "_paginas_resolucion" ([primera, última], los números de imagen) y "_pagina_posesion" (el número de '
    + 'imagen donde dice desde cuándo se posee, o null). Si en estas imágenes no está la resolución, devolvé solo {"_hay_resolucion": false}.';
  const AGREGADO_UBICADA = 'Las imágenes son las páginas donde la lectura por texto ubicó la resolución de este expediente, en orden. Leé solo la '
    + 'resolución original, no una cédula ni una nota que la transcriba. Agregá al JSON tres claves: "_hay_resolucion" (true o false), '
    + '"_paginas_resolucion" ([primera, última], los números de imagen) y "_pagina_posesion" (el número de imagen donde dice desde cuándo se '
    + 'posee, o null). Si en estas imágenes no está la resolución, devolvé solo {"_hay_resolucion": false}.';
  const PEDIDO_DDJJ = Object.freeze({
    sistema: 'Leés páginas escaneadas de un expediente administrativo de la Provincia de Córdoba, de un trámite de regularización '
      + 'dominial. Buscás la declaración jurada de posesión que firma quien inicia el trámite. Contestás solo con un objeto JSON, sin '
      + 'texto antes ni después, con estas claves: "hay_declaracion" (true o false); "pagina" (el número de imagen donde está, o null); '
      + '"fecha_posesion" (desde cuándo dice poseer quien declara: aaaa-mm-dd, o aaaa si solo dice el año; null si no lo dice); '
      + '"antiguedad_anios" y "antiguedad_meses" (si en vez de una fecha declara una antigüedad; si no, null); "fecha_declaracion" '
      + '(la fecha de la declaración, aaaa-mm-dd, o null); "antecesor_desde" (si menciona la posesión de un antecesor, cedente o '
      + 'causante, desde cuándo, aaaa-mm-dd o aaaa; si no, null). En "fecha_posesion" va solo lo que declara la propia persona: lo del '
      + 'antecesor va aparte y no se suma. No copies nombres, números de documento, domicilios ni ningún otro texto de las páginas.',
    usuario: 'Estas son las primeras páginas del expediente. Contestá con el JSON pedido.',
  });

  function nombreControlDe(r) { return r.tomo ? (r.tomo.expedienteVisto ? `documento_${r.tomo.expedienteVisto.replace('/', '-')}_tomo.pdf` : r.archivo) : r.archivo; }

  return { textoDeItems, MODELO_POR_DEFECTO, cuerpoModelo, respuestaModelo, tokensDe, motivoModelo, fusionar, nombreControlDe,
    cuerpoImagenes, parametrosModelo, MODELO_DISCO,
    AGREGADO_VENTANA,
    AGREGADO_UBICADA,
    PEDIDO_DDJJ,
    RE_INICIO, RE_EXP, RE_EXP_TEMPRANO, RE_FIN, RE_FIN_FUERTE, RE_RESOLUTIVA, RE_ORDEN_INSCRIPCION, RE_ORDENAR,
    puntajeResolucion, esTomo, expedienteDelNombre, cortarTomo, mejorDe, unaPorExpediente,
    unidadesDe, leerTexto, registroBase, registroPorTexto, registroIncompleto,
    MARCAS, nombresMarcas, marcasPagina, esTextoUtil, calidadTexto, esDispositiva, esCedula, esProvidencia,
    TEXTO_UTIL_MIN_CARACTERES,
    TEXTO_UTIL_MIN_PROPORCION,
  };
});
