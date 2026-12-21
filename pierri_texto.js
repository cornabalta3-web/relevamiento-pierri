(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PierriTexto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CRITICOS = ['expediente', 'antiguedad', 'cuenta', 'rogantes_multiples'];

  const RE = {
    expediente: /expediente\s*N?\s*[°ºo*“"']*\s*(\d{4})\s*-?\s*(\d{5,7})\s*\/\s*(\d{4})/i,
    cuil: /(\d{2}\s*-\s*\d{8}\s*-\s*\d)/g,
    dni: /D\.?\s?N\.?\s?I\.?\s*:?\s*N?\s*[°º]?\s*([\d][\d.\s]{6,12}\d)/gi,
    matricula: /(?:MATRICULA|Matr[ií]cula|MATRÍCULA|MFR)\s*:?\s*N?\s*[°º]?\s*(\d{5,7})/g,
    cuenta: /\b(\d{2}\s*-?\s*\d{2}\s*-?\s*\d{7}\s*\/\s*\d)\b/g,
    superficie: /[Ss]uperficie\s+(?:[Tt]otal|de)?\s*:?\s*(?:de\s*)?([\d.]+,\d{2}|[\d.]+)\s*(?:m2|mts\.?2|m²)/g,
    fechaSello: /C[OÓ]RDOBA\s*,?\s*(\d{1,2})\s*([A-ZÁÉÍÓÚ]{3,10})\.?\s*(\d{4})/i,
    fechaSelloLarga: /C[OÓ]RDOBA\s*,?\s*(\d{1,2})\s+de\s+([A-ZÁÉÍÓÚa-záéíóú]{4,10})\s+(?:de\s+|del\s+)?((?:19|20)\d{2})\b/i,
    fechaSelloBarra: /C[OÓ]RDOBA\s*,?\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*((?:19|20)\d{2})\b/i,
    resolucion: /RESOLUCI[OÓ]N\s*(?:Nro\.?|N[°º])?\s*:?\s*(\d{1,4})\b(?!\s*\/)/i,
    verbo: /\b([O0]R[DO0][EÉ]NAR|DESESTIMAR|RECHAZAR|ARCHIVAR|RECTIFICAR|AMPLIAR|CANCELAR|DEJAR SIN EFECTO)\b/i,
    titular: /[Tt]itular\s+Re[qg]istral\s*:?\s*([A-ZÁÉÍÓÚÑ][^.;]{2,60}?)(?:\s*\(|\.|;|$)/,
    departamento: /(?:Departamento|Dpto\.?)\s*:?\s*([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ .]{2,28}?)\s*(?:,|;|\.|-|\s+Pedan|\s+Provincia|\s+de\s+esta)/i,
    pedania: /Pedan[ií]a\s*:?\s*([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ .]{2,28}?)(?:,|\s+Localidad|\s+Municipalidad|\.|;)/i,
    localidad: /(?:Localidad|Municipalidad)\s*:?\s*(?:de\s+)?([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ .]{2,32}?)\s*(?:,|;|\.|\s+Provincia|\s+Pedan|\s+Dpto|\s+Departamento)/i,
    barrio: /\bBarrio\s*:?\s*([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ .]{2,30}?)\s*(?:,|;|\.|\s+Localidad|\s+de\s+la)/i,
    cedula: /C[EÉ]DULA\s+DE\s+NOTIFICACI[OÓ]N/i,
    expedienteRuidoso: /Exp(?:ediente|te)\.?\s*N?[°ºo*“"'”:.\s]*([0-9^?*]{3,4})\s*-\s*0*(\d{5,7})\s*\/\s*(\d{4})/i,
    manzana: /(?:Manzana|MZA?\.?)\s*:?\s*N?[°º]?\s*(\d{1,4})/i,
    lote: /Lote\s*:?\s*N?[°º]?\s*(\d{1,4}[A-Z]?)/i,
    afectacion: /afecta\s+(?:en\s+forma\s+)?(parcial(?:mente)?|total(?:mente)?)/i,
    cesion: /[Cc]esi[óo]n\s+de\s+[Dd]erechos/,
    rogante: /(?:posesi[óo]n que (?:el|la)|a favor de\s*(?:l|la)?)\s*(?:Sr(?:a|es)?\.?\s*)?([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ'’,. ]{4,60}?)\s*,?\s*D\.?\s?N\.?\s?I/,
  };

  const MESES = { ENE:1, FEB:2, MAR:3, ABR:4, MAY:5, JUN:6, JUL:7, AGO:8, SEP:9, SET:9, OCT:10, NOV:11, DIC:12 };
  const PALABRAS = { CERO:0, UN:1, UNO:1, UNA:1, DOS:2, TRES:3, CUATRO:4, CINCO:5, SEIS:6, SIETE:7, OCHO:8, NUEVE:9, DIEZ:10,
    ONCE:11, DOCE:12, TRECE:13, CATORCE:14, QUINCE:15, DIECISEIS:16, DIECISIETE:17, DIECIOCHO:18, DIECINUEVE:19, VEINTE:20,
    VEINTIUNO:21, VEINTIDOS:22, VEINTITRES:23, VEINTICUATRO:24, VEINTICINCO:25, VEINTISEIS:26, VEINTISIETE:27, VEINTIOCHO:28,
    VEINTINUEVE:29, TREINTA:30, CUARENTA:40, CINCUENTA:50, SESENTA:60, SETENTA:70, OCHENTA:80, NOVENTA:90, CIEN:100 };

  function limpiar(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function aNumero(s) {
    if (s == null) return null;
    const t = limpiar(s);
    if (/^\d+$/.test(t)) return Number(t);
    let total = 0;
    for (const p of t.split(' ')) { if (p === 'Y' || !p) continue; if (!(p in PALABRAS)) return null; total += PALABRAS[p]; }
    return total || null;
  }
  function iso(d, m, a) {
    const dd = Number(d), mm = Number(m), aa = Number(a);
    if (!dd || !mm || !aa || mm > 12 || dd > 31) return null;
    return `${aa}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  }
  function fechaBarra(s) { const m = String(s).match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/); return m ? iso(m[1], m[2], m[3]) : null; }

  function todas(texto, re) {
    const out = [];
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(texto)) !== null) { out.push(m[1].replace(/\s/g, '')); if (!re.global) break; }
    return out;
  }

  const NUM_RE = '(\\d{1,3}|[A-Za-zÁÉÍÓÚÑáéíóúñ]+(?:\\s+y\\s+[A-Za-zÁÉÍÓÚÑáéíóúñ]+)?)';
  const FE_RE = '(\\d{1,2}\\s*[\\/\\-.]\\s*\\d{1,2}\\s*[\\/\\-.]\\s*\\d{4})';
  const RE_ANIOS = new RegExp('antig[üuúù]edad[\\s\\S]{0,220}?es\\s*(?:de\\s*)?(?:m[aá]s\\s+de\\s*)?' + NUM_RE + '\\s*a[nñ]os?(?:\\s*y\\s*' + NUM_RE + '\\s*mes(?:es)?)?[\\s,;.]*al\\s*' + FE_RE, 'gi');
  const RE_DATA = new RegExp('antig[üuúù]edad[\\s\\S]{0,160}?data del\\s*' + FE_RE, 'gi');
  const RE_ANIOS_INV = new RegExp('antig[üuúù]edad[\\s\\S]{0,160}?al\\s*' + FE_RE + '\\s*,?\\s*es\\s*(?:de\\s*)?' + NUM_RE + '\\s*a[nñ]os?(?:\\s*y\\s*' + NUM_RE + '\\s*mes(?:es)?)?', 'gi');
  const RE_DESDE_FECHA = new RegExp('antig[üuúù]edad[\\s\\S]{0,160}?desde el\\s*' + FE_RE, 'gi');
  const RE_DESDE_ANIO = new RegExp('antig[üuúù]edad[\\s\\S]{0,160}?(?:desde el|data del)\\s+a[nñ]o\\s*(\\d\\.?\\d{3})', 'gi');
  function scan(re, t, f) {
    const out = []; re.lastIndex = 0; let m;
    while ((m = re.exec(t)) !== null) { const r = f(m); if (r) out.push(Object.assign({ _pos: m.index }, r)); if (m.index === re.lastIndex) re.lastIndex++; }
    return out;
  }
  const MESES_N = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
  const numMes = x => MESES_N[String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')];
  const dos = n => String(n).padStart(2, '0');
  function fechasEnPalabras(t) {
    return String(t)
      .replace(/\b(\d{1,2})\s+de\s+([A-Za-zÁÉÍÓÚáéíóú]+)\s+(?:del?\s+)?(?:a[nñ]o\s+)?(\d{4})\b/g, (m, d, mes, a) => numMes(mes) ? `${dos(d)}/${dos(numMes(mes))}/${a}` : m)
      .replace(/\bmes\s+de\s+([A-Za-zÁÉÍÓÚáéíóú]+)\s+(?:del?\s+)?(?:a[nñ]o\s+)?(\d{4})\b/g, (m, mes, a) => numMes(mes) ? `01/${dos(numMes(mes))}/${a}` : m)
      .replace(/\bal\s+(\d{1,2})\s*\/\s*(\d{4})\b/g, (m, mm, a) => `al 01/${dos(mm)}/${a}`);
  }
  function antiguedadTodas(t) {
    t = fechasEnPalabras(t);
    const a = scan(RE_ANIOS, t, m => aNumero(m[1]) == null ? null : { antiguedad_anios: aNumero(m[1]), antiguedad_meses: m[2] ? (aNumero(m[2]) || 0) : 0,
      fecha_referencia: fechaBarra(m[3]), fecha_inicio_declarada: null, criterio: criterio(m[0]), texto_original: m[0].replace(/\s+/g, ' ') });
    const a2 = scan(RE_ANIOS_INV, t, m => aNumero(m[2]) == null ? null : { antiguedad_anios: aNumero(m[2]), antiguedad_meses: m[3] ? (aNumero(m[3]) || 0) : 0,
      fecha_referencia: fechaBarra(m[1]), fecha_inicio_declarada: null, criterio: criterio(m[0]), texto_original: m[0].replace(/\s+/g, ' ') });
    const b = scan(RE_DATA, t, m => ({ antiguedad_anios: null, antiguedad_meses: null, fecha_referencia: null, fecha_inicio_declarada: fechaBarra(m[1]),
      criterio: criterio(m[0]) || 'SURGE_EXPEDIENTE', texto_original: m[0].replace(/\s+/g, ' ') }));
    const c = scan(RE_DESDE_FECHA, t, m => ({ antiguedad_anios: null, antiguedad_meses: null, fecha_referencia: null, fecha_inicio_declarada: fechaBarra(m[1]),
      criterio: criterio(m[0]), texto_original: m[0].replace(/\s+/g, ' ') }));
    const d = scan(RE_DESDE_ANIO, t, m => ({ antiguedad_anios: null, antiguedad_meses: null, fecha_referencia: null, fecha_inicio_declarada: `${m[1].replace('.', '')}-01-01`,
      criterio: criterio(m[0]), texto_original: m[0].replace(/\s+/g, ' ') }));
    return a.concat(a2, b, c, d).sort((x, y) => x._pos - y._pos).map(x => { delete x._pos; return x; });
  }
  function antiguedad(t) {
    const todas = antiguedadTodas(t);
    if (!todas.length) return null;
    let m = todas[todas.length - 1];
    if (m.antiguedad_anios != null && !m.antiguedad_meses) {
      const conMeses = todas.filter(x => x.antiguedad_meses && x.fecha_referencia === m.fecha_referencia && x.antiguedad_anios === m.antiguedad_anios);
      if (conMeses.length) m = conMeses[conMeses.length - 1];
    }
    return m;
  }
  function criterio(frase) {
    const f = frase.toLowerCase();
    if (f.includes('documental')) return 'SURGE_DOCUMENTAL';
    if (f.includes('del expediente')) return 'SURGE_EXPEDIENTE';
    if (/declarad[ao] por (el|la) rogante/.test(f)) return 'DECLARADA_ROGANTE';
    return null;
  }

  const LETRAS = '[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ .]{2,32}?';
  const FIN = '\\s*(?:,|;|\\.|\\s+Provincia|\\s+provincia|\\s+Pedan|\\s+Dpto|\\s+Departamento|\\s+DEPARTAMENTO)';
  const RE_LOC = [
    new RegExp('(?:Localidad|LOCALIDAD)\\s*:?\\s*(?:de\\s+)?(' + LETRAS + ')' + FIN),
    new RegExp('(?:Pueblo|Ciudad\\s+de|Comuna\\s+de|Municipalidad\\s+de|Municipio\\s+de\\s+la\\s+Ciudad\\s+de)\\s+(' + LETRAS + ')' + FIN),
    new RegExp('(?:Lugar|Paraje)(?:\\s+denominado)?\\s*:?\\s+(' + LETRAS + ')' + FIN),
  ];
  function localidadDelInmueble(t) {
    const ini = t.search(/inmueble[\s,]*ubicado\s+en|ubicad[oa]\s+en/i);
    if (ini >= 0) {
      const zona = t.slice(ini, ini + 320);
      for (const re of [RE_LOC_ZONA].concat(RE_LOC.slice(1))) { const m = zona.match(re); if (m) return m[1].trim(); }
    }
    const m = t.match(RE_LOC[0]);
    return m ? m[1].trim() : null;
  }
  const RE_CTA = /(?:cuenta|cta\.?|Cuenta\s+DGR|N[°º]\s*de\s*cta\.?)\s*(?:de\s+Rentas)?\s*(?:N[°º]?\s*[:.]?)?\s*[:.]?\s*([0-9](?:[0-9 .\-\/]{9,20})[0-9])/gi;
  const RE_CTA_SUELTA = /\b(\d{2}\s*-?\s*\d{2}\s*-?\s*\d{7}\s*[\/-]\s*\d)\b/g;
  const MARCA_INMUEBLE = /afecta|empad\w*|cuenta\s+de\s+Rentas|designaci[oó]n\s+oficial|consulta\s+catastral|resto\s+de\s+parcela/gi;
  const MARCA_LINDERO = /lind(?:a|an|ando|ero|eros)\b/gi;
  function apariciones(t) {
    const out = [];
    for (const re of [RE_CTA, RE_CTA_SUELTA]) {
      re.lastIndex = 0; let m;
      while ((m = re.exec(t)) !== null) {
        const dig = m[1].replace(/\D/g, '');
        if (dig.length !== 12) continue;
        const antes = t.slice(Math.max(0, m.index - 170), m.index);
        const ultima = rx => { let k = -1, x; rx.lastIndex = 0; while ((x = rx.exec(antes)) !== null) k = x.index; return k; };
        const pi = ultima(MARCA_INMUEBLE), pl = ultima(MARCA_LINDERO);
        out.push({ dig, pos: m.index, lado: pl > pi ? 'lindero' : pi >= 0 ? 'inmueble' : 'neutra' });
      }
    }
    return out;
  }
  function cuentasDelInmueble(t) {
    const ap = apariciones(t);
    const inm = ap.filter(a => a.lado === 'inmueble').map(a => a.dig);
    const lin = new Set(ap.filter(a => a.lado === 'lindero').map(a => a.dig));
    const neu = ap.filter(a => a.lado === 'neutra' && !lin.has(a.dig)).map(a => a.dig);
    return Array.from(new Set(inm.concat(neu)));
  }
  function cuentasDeLinderos(t) { return apariciones(t).filter(a => a.lado === 'lindero').map(a => a.dig); }

  const RE_LOC_ZONA = new RegExp('(?:[Ll]ocalidad|LOCALIDAD)\\s*:?\\s*(?:de\\s+)?(' + LETRAS + ')' + FIN);
  const RE_SUSPENDE = /\bSUSP[EÉ]ND(?:[AÁ]N?SE|ER)\b[\s\S]{0,80}?(?:tr[aá]mite|curso|actuaciones|procedimiento)/gi;
  const RE_NO_SUSPENDE = /(?:sin\s+efecto|lev[aá]nt\w*|rean[uú]d\w*|que\s+(?:dispu|orden)\w*|por\s+la\s+(?:que|cual)|mediante\s+la\s+cual)[^.;]{0,120}$/i;
  const RE_ORDENA_LARGO = /\bORDENAR\b[\s\S]{0,1500}?(?:Registro\s+Personal\s+de\s+Poseedores|\bR\.?\s?P\.?\s?P\b|inscripci[oó]n[\s\S]{0,200}?Registro|\btom[ae]n?\s+raz[oó]n[\s\S]{0,80}?(?:\bRegistro\b|\bR\.?\s?P\.?\s?P\b))/i;
  const RE_INSCRIPCION_DESPUES = /^[\s\S]{0,1500}?(?:Registro\s+Personal\s+de\s+Poseedores|\bR\.?\s?P\.?\s?P\b|inscripci[oó]n[\s\S]{0,200}?Registro|\btom[ae]n?\s+raz[oó]n[\s\S]{0,80}?(?:\bRegistro\b|\bR\.?\s?P\.?\s?P\b))/i;
  const RE_ORDENAR_OCR = /\b[O0]R[DO0][EÉ]NAR\b/g;
  const RE_ORDENAR_OCR_I = /\b[O0]R[DO0][EÉ]NAR\b/gi;
  const RE_ORDENAR_ARTICULO = /\bART(?:[IÍ]CULO|\.)\s*(?:\d+\s*[°ºo]?|PRIMERO|SEGUNDO|TERCERO|CUARTO)\s*[.\-–—:)]*\s*[O0]R[DO0][EÉ]NAR\b/gi;
  function ordenaInscripcion(t) {
    const s = String(t || ''), i = s.search(/RESUELVE/i);
    const fines = i >= 0 ? [...s.slice(i).matchAll(RE_ORDENAR_OCR_I)].map(m => i + m.index + m[0].length)
      : [...s.matchAll(RE_ORDENAR_OCR)].concat([...s.matchAll(RE_ORDENAR_ARTICULO)]).map(m => m.index + m[0].length);
    return fines.some(f => RE_INSCRIPCION_DESPUES.test(s.slice(f, f + 1600)));
  }
  function suspendeTramite(t) {
    const s = String(t || '');
    if (ordenaInscripcion(s)) return false;
    const i = s.search(/RESUELVE/i), zona = i >= 0 ? s.slice(i) : s;
    for (const m of zona.matchAll(RE_SUSPENDE)) if (!RE_NO_SUSPENDE.test(zona.slice(Math.max(0, m.index - 160), m.index))) return true;
    return false;
  }
  const ocr = w => w.replace(/[iíoó]/gi, c => (/[iíIÍ]/.test(c) ? '[iíIÍl1|]' : '[oóOÓ0]'));
  const NOTIFICACION = ocr('notificacion');
  const CEDULA_TITULO = new RegExp(`C\\s?[EÉ]\\s?D\\s?U\\s?L\\s?A\\s+(?:DE\\s+)?${NOTIFICACION}|${ocr('OFICIO')}\\s+DE\\s+${NOTIFICACION}`, 'i');
  const UD = '(?:Ud|Uds|Vd|Vds|usted|ustedes|V\\.\\s?S)\\b\\.?';
  const CEDULA_FUERTES = Object.freeze([
    ['se_notifica', new RegExp(`\\bse\\s+(?:le|les)\\s+${ocr('notifica')}\\b|\\bse\\s+${ocr('notifica')}\\s+(?:a\\s+)?(?:${UD}|(?:al?\\s+)?(?:la\\s+|el\\s+)?(?:Sr|Sra|Srta|señor|señora)\\b)`, 'i')],
    ['hago_saber', new RegExp(`\\bh[aá]g[oó0]les?\\s+saber|\\b(?:le|les)\\s+hago\\s+saber|\\bhago\\s+saber\\s+a\\s+${UD}`, 'i')],
    ['queda_notificado', new RegExp(`\\bqued(?:a|an)\\s+(?:${UD}\\s*)?(?:debidamente\\s+)?${ocr('notificad')}[oa]s?\\b`, 'i')],
    ['se_hace_saber', new RegExp(`\\bse\\s+(?:le|les)\\s+hace\\s+saber|\\bse\\s+hace\\s+saber\\s+a\\s+${UD}`, 'i')],
    ['parte_pertinente', /\ben\s+su\s+parte\s+(?:pertinente|resolutiva|dispositiva)\s+(?:dice|reza|expresa|establece|dispone)/i],
    ['siguiente_resolucion', /\b(?:se\s+ha\s+dictado|ha\s+reca[ií1l]do|se\s+dict[oó0])\s+la\s+siguiente\b/i],
  ]);
  const CEDULA_DE_QUIEN_NOTIFICA = Object.freeze([
    ['domicilio', /\b(?:Sr|Sra|Srta|Sres|Señor|Señora)\b\.?\s[^:]{0,80}?\bDomicilio\s*:/i],
    ['notificador', new RegExp(`\\b${ocr('notificador')}a?\\b`, 'i')],
    ['recibi_copia', new RegExp(`\\brecib[ií1l]\\s+(?:una\\s+)?c[oó0]pia`, 'i')],
    ['me_constitui', new RegExp(`\\bme\\s+c[oó0]nst[ií1l]tu[ií1l]\\s+en\\s+(?:el\\s+)?d[oó0]m[ií1l]c[ií1l]l[ií1l][oó0]`, 'i')],
  ]);
  const CEDULA_COMUNES = Object.freeze([
    ['dia_de_la_fecha', /\ben\s+el\s+d[ií1l]a\s+de\s+la\s+fecha/i],
    ['notifiquese_a', new RegExp(`\\b${ocr('notifiquese')}\\s+al?\\b`, 'i')],
    ['cedula', /\bc[eé]dula\b/i],
    ['notificacion', new RegExp(`\\b${NOTIFICACION}\\b`, 'i')],
  ]);
  const RE_ABRE_RESOLUCION = new RegExp(`\\bV\\s?[IÍl1]\\s?S\\s?T\\s?[OÓ0]\\s?S?\\b|${ocr('RESOLUCION')}\\s*(?:N\\s*[°ºoO]|NRO|N\\.|N[UÚ]MERO)`, 'i');
  function marcasNotificacion(texto) {
    const s = String(texto || ''), fuertes = CEDULA_FUERTES.filter(([, re]) => re.test(s)).map(([k]) => k);
    if (fuertes.length) return fuertes;
    const propias = CEDULA_DE_QUIEN_NOTIFICA.filter(([, re]) => re.test(s)).map(([k]) => k), comunes = CEDULA_COMUNES.filter(([, re]) => re.test(s)).map(([k]) => k);
    return propias.length && propias.length + comunes.length >= 2 ? propias.concat(comunes) : null;
  }
  const CEDULA_TITULO_CARACTERES = 300;
  function esCedulaTexto(t) {
    const s = String(t || '').replace(/\s+/g, ' ').trim(), i = s.search(RE_ABRE_RESOLUCION), antes = i < 0 ? s : s.slice(0, i);
    return CEDULA_TITULO.test(antes.slice(0, CEDULA_TITULO_CARACTERES)) || !!marcasNotificacion(antes);
  }

  const APERCIBIMIENTO = `apercib${ocr('imiento')}\\s+de\\s+(?:(?:disponer|ordenar|proceder\\s+a)l?\\s+(?:el\\s+)?)?archiv`;
  const RE_APERCIBIMIENTO = new RegExp(`\\b${APERCIBIMIENTO}`, 'i');
  const RE_APERCIBIMIENTO_G = new RegExp(`\\b${APERCIBIMIENTO}\\w*(?:\\s+de\\s+(?:las\\s+(?:presentes\\s+)?actuaciones|los\\s+presentes|este\\s+expediente|el\\s+expediente))?`, 'gi');
  const EMPLAZAMIENTO = Object.freeze([
    ['emplaza', new RegExp(`\\bse\\s+(?:le\\s+|les\\s+|lo\\s+|la\\s+)?EMP[LlI1|][AÁ]ZA\\b|\\bEMP[LlI1|][AÁ]C[EÉ]SE(?:LE|LO|LA|LES)?\\b|\\bEMP[LlI1|][AÁ]ZASE\\b`
      + `|\\bse\\s+(?:le\\s+|lo\\s+)?${ocr('INTIMA')}\\b|\\b${ocr('INTIMESE')}\\b`, 'i')],
    ['previo_a_proseguir', new RegExp(`\\bprevi${ocr('o')}\\s+a\\s+(?:proseguir|continuar|dar\\s+curso|la\\s+(?:prosecuci${ocr('on')}|continuidad))`, 'i')],
    ['proveyente', /\bproveyente\b/i],
  ]);
  const RE_ARCHIVA = /hac(?:er|e|iendo)\s+efectivo\s+el\s+apercibimiento|\b(?:DISP[OÓ]N(?:ER|ESE)|ORD[EÉ]N(?:AR|ASE))\s+el\s+archivo|\barch[ií]v(?:ese|ense)\s+(?:el\s+expediente|las\s+(?:presentes\s+)?actuaciones|los\s+presentes|estos\s+obrados)/i;
  function marcasEmplazamiento(texto) {
    const s = String(texto || '').replace(/\s+/g, ' ');
    if (!RE_APERCIBIMIENTO.test(s)) return null;
    if (/\bORDENAR\b/.test(s) && RE_ORDENA_LARGO.test(s)) return null;
    if (RE_ARCHIVA.test(s.replace(RE_APERCIBIMIENTO_G, ' '))) return null;
    const otras = EMPLAZAMIENTO.filter(([, re]) => re.test(s)).map(([k]) => k);
    return otras.length ? ['apercibimiento_archivo'].concat(otras) : null;
  }

  function tipoDocumento(t) {
    if (esCedulaTexto(t)) return 'CEDULA_NOTIFICACION';
    if (ordenaInscripcion(t)) return 'RESOLUCION_INSCRIPCION';
    if (RE.cedula.test(t)) return 'CEDULA_NOTIFICACION';
    if (suspendeTramite(t)) return 'RESOLUCION_SUSPENDE';
    if (marcasEmplazamiento(t)) return 'RESOLUCION_TRAMITE';
    if (/\b(APROBAR\s+formalmente|EMPL[AÁ]CESE|SUSP[EÉ]NDASE|INT[IÍ]MESE|REQU[IÍ][EÉ]RASE)\b/i.test(t)) return 'RESOLUCION_TRAMITE';
    const iR = t.search(/RESUELVE/i), m = (iR >= 0 ? t.slice(iR) : t).match(RE.verbo);
    if (!m) return null;
    const v = limpiar(m[1]).replace(/0/g, 'O');
    if (/^OR[DO]ENAR$/.test(v)) return 'RESOLUCION_INSCRIPCION';
    if (v === 'RECTIFICAR' || v === 'AMPLIAR') return 'RESOLUCION_RECTIFICA';
    if (v === 'CANCELAR' || v.startsWith('DEJAR')) return 'RESOLUCION_CANCELA';
    return 'RESOLUCION_DESESTIMA';
  }

  function extraerDeTexto(texto, nombreArchivo) {
    const t = String(texto || '').replace(/\s+/g, ' ');
    const e = {
      tipo_documento: tipoDocumento(t), resolucion: { numero: null, fecha: null }, expediente: null,
      rogantes: [], inmueble: { departamento: null, pedania: null, localidad: null, calle: null, numero: null, manzana: null,
        lote: null, barrio: null, superficie_m2: null, superficie_texto: null, tipo: null },
      plano: { existe: /Plano de Mensura/i.test(t) || null, profesional: null, matricula_profesional: null, fecha_visado: null },
      dominio: { afectados: [], nomenclatura: null },
      posesion: { antiguedad_anios: null, antiguedad_meses: null, fecha_referencia: null, fecha_inicio_declarada: null,
        criterio: null, origen_mencionado: RE.cesion.test(t) ? 'CESION' : null, folio: null, texto_original: null },
      declaracion_jurada: { fecha: null, folio_unico: null, juzgado_paz: null, testigos: [] },
      documental: [],
      calidad: { legibilidad: null, campos_dudosos: [], observaciones: 'extraído de la capa de texto del PDF' },
      _fuente: 'texto',
    };

    let m = t.match(RE.expediente);
    if (m) e.expediente = `${m[1]}-${m[2]}/${m[3]}`;
    else {
      m = t.match(RE.expedienteRuidoso);
      if (m) {
        const pref = /^\d{4}$/.test(m[1]) ? m[1] : (/^0?53/.test(m[1]) ? '0535' : null);
        if (pref) e.expediente = `${pref}-${m[2].padStart(6, '0')}/${m[3]}`;
      }
    }
    m = t.match(RE.fechaSello);
    if (m) { const mes = MESES[limpiar(m[2]).slice(0, 3)]; if (mes) e.resolucion.fecha = iso(m[1], mes, m[3]); }
    if (!e.resolucion.fecha && (m = t.match(RE.fechaSelloLarga))) { const mes = MESES[limpiar(m[2]).slice(0, 3)]; if (mes) e.resolucion.fecha = iso(m[1], mes, m[3]); }
    if (!e.resolucion.fecha && (m = t.match(RE.fechaSelloBarra))) e.resolucion.fecha = iso(m[1], Number(m[2]), m[3]);
    m = t.match(RE.resolucion);
    if (m) e.resolucion.numero = m[1];

    const cuils = todas(t, RE.cuil);
    const visto = t.slice(0, 900);
    const cuilRogante = todas(visto, RE.cuil)[0] || (cuils.length === 1 ? cuils[0] : null) ||
      (cuils.length && cuils.every(c => c === cuils[0]) ? cuils[0] : null);
    const art1 = (t.match(/ORDENAR[\s\S]{0,700}?Registro Personal/i) || [''])[0];
    const cuilsArt1 = Array.from(new Set(todas(art1, RE.cuil)));
    if (cuilsArt1.length > 1) e.calidad.observaciones = `${cuilsArt1.length} rogantes en el art. 1° (${cuilsArt1.join(', ')}); el texto solo estructura el primero`;
    let nombre = null;
    const mn = t.match(RE.rogante);
    if (mn) {
      nombre = mn[1].replace(/\s+/g, ' ').replace(/[.,]\s*$/, '').trim();
      if (limpiar(nombre).split(' ').length > 8 || /\d/.test(nombre)) nombre = null;
      else nombre = nombre.toUpperCase();
    }
    if (cuilRogante) {
      const d = cuilRogante.replace(/\D/g, '');
      e.rogantes.push({ apellido_nombre: nombre, dni: d.slice(2, 10).replace(/^0+/, ''), cuil: `${d.slice(0,2)}-${d.slice(2,10)}-${d.slice(10)}`,
        estado_civil: null, domicilio: { calle: null, numero: null, barrio: null, cp: null, localidad: null, departamento: null } });
    }

    m = t.match(RE.departamento); if (m) e.inmueble.departamento = m[1].trim();
    m = t.match(RE.pedania); if (m) e.inmueble.pedania = m[1].trim();
    e.inmueble.localidad = localidadDelInmueble(t);
    { const ini = t.search(/inmueble\s+ubicado\s+en|ubicad[oa]\s+en/i);
      if (ini >= 0) { m = t.slice(ini, ini + 260).match(RE.barrio); if (m) e.inmueble.barrio = m[1].trim(); } }
    m = t.match(RE.manzana); if (m) e.inmueble.manzana = m[1];
    m = t.match(RE.lote); if (m) e.inmueble.lote = m[1];
    const sups = todas(t, RE.superficie).map(s => Number(s.replace(/\./g, '').replace(',', '.'))).filter(n => n > 0);
    if (sups.length) { e.inmueble.superficie_m2 = sups[0]; e.inmueble.superficie_texto = String(sups[0]); }
    e.inmueble.tipo = e.inmueble.manzana ? 'urbano' : null;

    const matriculas = Array.from(new Set(todas(t, RE.matricula)));
    const cuentas = cuentasDelInmueble(t);
    const deLinderos = new Set(cuentasDeLinderos(t));
    const pares = {};
    const reParejas = /(?:MATRICULA|Matr[ií]cula|MFR)\s*:?\s*[-]?\s*(\d{5,7})[^.;]{0,40}?cta\.?\s*:?\s*(\d{2}\s*-?\s*\d{2}\s*-?\s*\d{7}\s*\/\s*\d)/gi;
    let p;
    while ((p = reParejas.exec(t)) !== null) pares[p[1]] = p[2].replace(/\D/g, '');
    const afect = t.match(RE.afectacion);
    const afectacion = afect ? (limpiar(afect[1]).startsWith('PARCIAL') ? 'parcial' : 'total') : null;
    const afectadas = [];
    const reOracionAfecta = /afecta[^.]{0,400}/gi;
    let oa;
    while ((oa = reOracionAfecta.exec(t)) !== null) {
      const reM = /(?:MATRICULA|Matr[ií]cula|MATRÍCULA|MFR)\s*:?\s*N?\s*[°º]?\s*(\d{5,7})/g;
      let mm2; while ((mm2 = reM.exec(oa[0])) !== null) if (!afectadas.includes(mm2[1])) afectadas.push(mm2[1]);
    }
    const listaMat = afectadas.length ? afectadas : matriculas;
    for (const mat of listaMat) e.dominio.afectados.push({ matricula: mat, cuenta: pares[mat] || null, titular_registral: null, afectacion });
    if (!e.dominio.afectados.length && cuentas.length) e.dominio.afectados.push({ matricula: null, cuenta: cuentas[0], titular_registral: null, afectacion });
    if (e.dominio.afectados.length && !e.dominio.afectados[0].cuenta && cuentas.length === 1) e.dominio.afectados[0].cuenta = cuentas[0];
    m = t.match(RE.titular); if (m && e.dominio.afectados.length) e.dominio.afectados[0].titular_registral = m[1].trim();

    const ants = antiguedadTodas(t);
    let antConflicto = false;
    if (ants.length) {
      const claves = new Set(ants.map(a => a.fecha_inicio_declarada || `${a.antiguedad_anios}|${a.fecha_referencia}`));
      antConflicto = claves.size > 1;
      Object.assign(e.posesion, ants[ants.length - 1]);
      if (antConflicto) e.calidad.observaciones = 'las frases de antigüedad de las dos páginas no coinciden: ' + ants.map(a => a.texto_original).join(' || ');
    }

    const faltan = [];
    if (!e.expediente) faltan.push('expediente');
    else if (nombreArchivo) {
      const m2 = String(nombreArchivo).match(/(\d{4})[-_](\d{5,7})[-_\/](\d{4})/);
      if (m2 && `${m2[1]}-${m2[2]}/${m2[3]}` !== e.expediente) faltan.push('expediente_distinto_al_archivo');
    }
    if (antConflicto) faltan.push('antiguedad_inconsistente');
    if (e.posesion.fecha_referencia) {
      const anio = Number(e.posesion.fecha_referencia.slice(0, 4));
      if (anio < 2003 || anio > new Date().getFullYear()) faltan.push('fecha_referencia_fuera_de_rango');
    }
    if (e.posesion.antiguedad_anios != null && (e.posesion.antiguedad_anios < 1 || e.posesion.antiguedad_anios > 100)) faltan.push('antiguedad_fuera_de_rango');
    if (e.dominio.afectados.some(a => a.cuenta)) {
      const dep = Number(String(e.dominio.afectados.find(a => a.cuenta).cuenta).slice(0, 2));
      if (dep < 11 || dep > 36) faltan.push('cuenta_con_departamento_invalido');
    }
    if (!e.posesion.antiguedad_anios && !e.posesion.fecha_inicio_declarada) faltan.push('antiguedad');
    if (!e.dominio.afectados.some(a => a.cuenta)) faltan.push('cuenta');
    if (!e.tipo_documento) faltan.push('tipo_documento');
    if (!e.rogantes.length) faltan.push('rogante');
    if (e.rogantes.length && !e.rogantes[0].apellido_nombre) faltan.push('nombre_rogante');
    if (cuilsArt1.length > 1) faltan.push('rogantes_multiples');
    if (!e.dominio.afectados.some(a => a.matricula)) faltan.push('matricula');

    const INCONSISTENCIAS = ['expediente_distinto_al_archivo', 'antiguedad_inconsistente', 'fecha_referencia_fuera_de_rango', 'antiguedad_fuera_de_rango', 'cuenta_con_departamento_invalido'];
    const noEvaluable = ['RESOLUCION_DESESTIMA', 'RESOLUCION_CANCELA', 'CEDULA_NOTIFICACION', 'RESOLUCION_TRAMITE', 'RESOLUCION_SUSPENDE'].includes(e.tipo_documento);
    const criticosFaltantes = faltan.filter(f => noEvaluable ? (f === 'expediente' || f === 'expediente_distinto_al_archivo') : (CRITICOS.includes(f) || f === 'tipo_documento' || INCONSISTENCIAS.includes(f)));
    e.calidad.legibilidad = criticosFaltantes.length ? 'mala' : (faltan.length ? 'regular' : 'buena');
    e.calidad.campos_dudosos = faltan;
    const totales = ['expediente', 'antiguedad', 'cuenta', 'tipo_documento', 'rogante', 'matricula'];
    return { extraido: e, faltan, suficiente: criticosFaltantes.length === 0, cobertura: (totales.length - faltan.length) / totales.length };
  }

  const POS_DJ = /pose(?:o|e|emos|en|yendo|ido|sion|sor|edor)|ocup(?:o|a|amos|an|ando|acion)|habit(?:o|a|amos|an|ando)|\bviv(?:o|e|imos|en)\b|resid(?:o|e|imos|en)\b/;
  const ANTECESOR_DJ = /cedente|antecesor|causante|vendedor|transmitente|anterior(?:es)? posee?dor|(?:su|mi) (?:padre|madre|abuel)/;
  const NACIMIENTO_DJ = /naci(?:do|da|miento)|nac\./;
  const DOMICILIO_DJ = /domicili|constitu/;
  const VUELVE_DJ = /\.\s|\by (?:pose|ocup|habit)|\b(?:poseo|ocupo|habito|vivo|resido|declaro)\b/;
  function deOtro(trozo, re) {
    let ult = -1; for (const m of trozo.matchAll(new RegExp(re.source, 'g'))) ult = m.index + m[0].length;
    return ult >= 0 && !VUELVE_DJ.test(trozo.slice(ult));
  }
  const MESES_DJ = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre';
  const CENTENAS_DJ = { novecientos: 900, ochocientos: 800 };
  function anioEnLetras(s) {
    const p = String(s).trim().split(/\s+/);
    let i = 0, n = 0;
    if (p[i] === 'dos' && p[i + 1] === 'mil') { n = 2000; i += 2; } else if (p[i] === 'mil') { n = 1000; i++; } else return null;
    if (CENTENAS_DJ[p[i]]) n += CENTENAS_DJ[p[i++]];
    const resto = p.slice(i).join(' ');
    if (resto) { const r = aNumero(resto); if (r == null || r >= 100) return null; n += r; }
    return n;
  }
  function normalDj(t) {
    let s = String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');
    s = s.replace(/\ba(?:fi|ni|ii|n)o(s?)\b/g, 'ano$1');
    s = s.replace(/\b[12l][9o0][0-9ol]{2}\b/g, m => /[lo]/.test(m) ? m.replace(/l/g, '1').replace(/o/g, '0') : m);
    s = s.replace(/\b(ano|de|del|desde) ((?:dos )?mil(?: (?:novecientos|ochocientos))?(?: (?:[a-z]+)(?: y [a-z]+)?)?)\b/g, (m, a, x) => {
      const w = x.split(' ');
      for (let k = w.length; k > 0; k--) { const n = anioEnLetras(w.slice(0, k).join(' ')); if (n && n >= 1800 && n <= 2099) return `${a} ${n}${k < w.length ? ' ' + w.slice(k).join(' ') : ''}`; }
      return m;
    });
    const mes = x => String(MESES_DJ.split('|').indexOf(x) + 1 - (MESES_DJ.split('|').indexOf(x) >= 9 ? 1 : 0)).padStart(2, '0');
    const dd = x => { const n = /^\d+$/.test(x) ? Number(x) : aNumero(x); return n && n <= 31 ? String(n).padStart(2, '0') : null; };
    s = s.replace(new RegExp(`a los (\\d{1,2}|[a-z]+(?: y [a-z]+)?) dias? del mes de (${MESES_DJ}),? (?:del? )?(?:ano )?(\\d{4})`, 'g'), (m, d, me, a) => (dd(d) ? `fecha: ${dd(d)}/${mes(me)}/${a}` : m));
    s = s.replace(new RegExp(`\\b(\\d{1,2}) de (${MESES_DJ}),? (?:del? )?(?:ano )?(\\d{4})\\b`, 'g'), (m, d, me, a) => (dd(d) ? `${dd(d)}/${mes(me)}/${a}` : m));
    s = s.replace(/\b(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4})\b/g, (m, d, me, a) => `${d.padStart(2, '0')}/${me.padStart(2, '0')}/${a}`);
    return s;
  }
  const isoDj = (d, m, a) => { const D = Number(d), M = Number(m), A = Number(a); if (!D || !M || !A || M > 12 || D > 31) return null; return `${A}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`; };
  function restarDj(iso, anios, meses) {
    const [a, m, d] = iso.split('-').map(Number), f = new Date(Date.UTC(a, m - 1, d));
    f.setUTCFullYear(f.getUTCFullYear() - anios);
    if (meses) f.setUTCMonth(f.getUTCMonth() - meses);
    return f.toISOString().slice(0, 10);
  }
  const NUM_DJ = '(\\d{1,3}|[a-z]+(?: y [a-z]+)?)';
  const RE_DJ = [
    ['desde_fecha', /desde (?:el (?:dia )?|la fecha (?:del? )?|el dia )?(\d{2})\/(\d{2})\/(\d{4})/g],
    ['desde_mes', new RegExp(`desde (?:el mes de |el |principios de |fines de |mediados de )?(${MESES_DJ}),? (?:del? )?(?:ano )?(\\d{4})\\b`, 'g')],
    ['desde_anio', /desde (?:el |los |(?:fines|principios|mediados|comienzos|finales) )?(?:del? )?(?:ano |anos )?(\d{4})\b(?!\/)/g],
    ['hace_anios', new RegExp(`(?:desde hace|hace|por (?:un )?(?:periodo|lapso|termino|plazo) (?:de )?|durante|antiguedad (?:es )?de) (?:mas de |aproximadamente |unos |alrededor de |mas o menos )?${NUM_DJ} (?:\\(\\d{1,3}\\) )?anos?(?: y ${NUM_DJ} (?:\\(\\d{1,2}\\) )?mes(?:es)?)?`, 'g')],
    ['hace_anios', new RegExp(`\\b${NUM_DJ} (?:\\(\\d{1,3}\\) )?anos? de (?:posesion|ocupacion|antiguedad)`, 'g')],
  ];
  function posesionDeclarada(textos, op) {
    const pags = (Array.isArray(textos) ? textos : [textos]).map(normalDj), s = pags.join(' ');
    const inicio = []; { let k = 0; for (const p of pags) { inicio.push(k); k += p.length + 1; } }
    const paginaDe = i => { let p = 0; for (let k = 0; k < inicio.length; k++) if (inicio[k] <= i) p = k; return p; };
    let fechaDj = null;
    for (const m of s.matchAll(/(?:lugar y fecha|fecha|cordoba)\s*:?,?\s*(?:[a-z .]{0,40}?,\s*)?(\d{2})\/(\d{2})\/(\d{4})/g)) if (!/desde (?:la )?$/.test(s.slice(Math.max(0, m.index - 10), m.index))) fechaDj = isoDj(m[1], m[2], m[3]) || fechaDj;
    const hoy = (op && op.hoy) || new Date().toISOString().slice(0, 10);
    const cand = [];
    let sinRef = false;
    for (const [regla, re] of RE_DJ) {
      re.lastIndex = 0;
      for (const m of s.matchAll(re)) {
        const antes = s.slice(Math.max(0, m.index - 200), m.index).replace(/declaracion jurada de posesion/g, ' '), cerca = antes.slice(-80);
        const conPosesion = POS_DJ.test(antes) || /posesion|ocupacion/.test(m[0]);
        if (!conPosesion || deOtro(cerca, ANTECESOR_DJ) || deOtro(antes.slice(-40), NACIMIENTO_DJ) || deOtro(antes.slice(-40), DOMICILIO_DJ)) continue;
        let c = null;
        if (regla === 'desde_fecha') { const f = isoDj(m[1], m[2], m[3]); if (f) c = { f, p: 'fecha', o: 'fecha_inicio_declarada', pos: { fecha_inicio_declarada: f } }; }
        else if (regla === 'desde_mes') { const me = MESES_DJ.split('|').indexOf(m[1]); const n = me + 1 - (me >= 9 ? 1 : 0); const f = isoDj(1, n, m[2]); if (f) c = { f, p: 'mes', o: 'fecha_inicio_declarada', pos: { fecha_inicio_declarada: f } }; }
        else if (regla === 'desde_anio') { const a = Number(m[1]); if (a >= 1800 && a <= 2099) c = { f: `${a}-01-01`, p: 'anio', o: 'fecha_inicio_declarada', pos: { fecha_inicio_declarada: `${a}-01-01` } }; }
        else {
          const anios = aNumero(m[1]), meses = m[2] ? aNumero(m[2]) || 0 : 0;
          if (anios == null || anios < 1 || anios > 100) continue;
          const sig = s.slice(m.index + m[0].length, m.index + m[0].length + 40).match(/^[ ,;]*(?:al|a la fecha(?: del?)?|a la de hoy,?)\s*(\d{2})\/(\d{2})\/(\d{4})/);
          const ref = (sig && isoDj(sig[1], sig[2], sig[3])) || fechaDj;
          if (!ref) { sinRef = true; continue; }
          c = { f: restarDj(ref, anios, meses), p: meses ? 'mes' : 'anio', o: 'antiguedad_y_referencia', pos: { antiguedad_anios: anios, antiguedad_meses: meses, fecha_referencia: ref } };
        }
        if (c) cand.push(Object.assign(c, { regla, i: m.index }));
      }
    }
    if (!cand.length) return { falla: sinRef ? 'sin_referencia' : 'sin_frase' };
    const anio = c => c.f.slice(0, 4);
    if (new Set(cand.map(anio)).size > 1) return { falla: 'distintas' };
    const orden = { fecha: 0, mes: 1, anio: 2 };
    const fechas = new Set(cand.filter(c => c.p === 'fecha').map(c => c.f));
    if (fechas.size > 1) return { falla: 'distintas' };
    const x = cand.slice().sort((a, b) => orden[a.p] - orden[b.p] || a.i - b.i)[0];
    if (Number(anio(x)) < 1900 || x.f > hoy || (fechaDj && x.o === 'fecha_inicio_declarada' && x.f > fechaDj)) return { falla: 'imposible' };
    return { f: x.f, p: x.p, o: x.o, regla: x.regla, pagina: paginaDe(x.i), pos: x.pos };
  }

  return { extraerDeTexto, ordenaInscripcion, posesionDeclarada, normalDj, antiguedad, antiguedadTodas, aNumero, suspendeTramite, esCedulaTexto, marcasNotificacion, marcasEmplazamiento,
    CEDULA_TITULO,
    CEDULA_FUERTES,
    CEDULA_DE_QUIEN_NOTIFICA,
    CEDULA_COMUNES,
    EMPLAZAMIENTO,
    CRITICOS };
});
