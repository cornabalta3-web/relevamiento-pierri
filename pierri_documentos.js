(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PierriDocumentos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION_DOCS = 'docs-3';
  const CAMBIAN_DOCS_2 = new Set(['NO_IDENTIFICADO', 'TRAMITE_INTERNO', 'RESOLUCION', 'RESOLUCION_TRAMITE']);
  const SIGUEN_DOCS = Object.freeze({ 'docs-2': () => true, 'docs-1': rd => !(rd.docs || []).some(d => CAMBIAN_DOCS_2.has(d.t)) });
  const MAX_FECHAS = 12;            // fechas que se guardan por documento: las más viejas y la más nueva
  const CONTINUA_MAX = 3;           // páginas «no se sabe» seguidas que pueden ser la continuación de un documento
  const TITULO_CARACTERES = 160;    // el título de una página: sus primeros caracteres [C]
  const ahora = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

  const TIPOS = [
    { k: 'DDJJ_POSESION', nombre: 'Declaración jurada de posesión', art: 'una', rol: 'DECLARA', familia: 'tramite' },
    { k: 'INFORME_CATASTRO', nombre: 'Informe de Catastro o de dominio', art: 'un', rol: 'INMUEBLE', familia: 'tramite' },
    { k: 'EDICTO_NOTIFICACION', nombre: 'Edicto', art: 'un', rol: 'ESTRUCTURA', familia: 'tramite' },
    { k: 'OPOSICION_MEDIACION', nombre: 'Oposición o mediación', art: 'una', rol: 'CIERRE', familia: 'tramite' },
    { k: 'PLANO_CROQUIS', nombre: 'Plano o croquis', art: 'un', rol: 'INMUEBLE', familia: 'tramite' },
    { k: 'REQUERIMIENTO', nombre: 'Requerimiento, emplazamiento o cédula', art: 'un', rol: 'TRAMITE', familia: 'tramite' },
    { k: 'PROVIDENCIA_ARCHIVO', nombre: 'Providencia de archivo', art: 'una', rol: 'CIERRE', familia: 'tramite' },
    { k: 'RESOLUCION', nombre: 'Resolución', art: 'una', rol: 'DECLARA', familia: 'tramite' },
    { k: 'RESOLUCION_TRAMITE', nombre: 'Resolución de trámite', art: 'una', rol: 'TRAMITE', familia: 'tramite' },
    { k: 'TRAMITE_INTERNO', nombre: 'Carátula, pase, oficio o constancia', art: 'una', rol: 'ESTRUCTURA', familia: 'tramite' },
    { k: 'BOLETO_COMPRAVENTA', nombre: 'Boleto de compraventa', art: 'un', rol: 'ORIGEN', familia: 'aporte' },
    { k: 'CESION_POSESORIA', nombre: 'Cesión de derechos posesorios', art: 'una', rol: 'ORIGEN', familia: 'aporte' },
    { k: 'DOC_SUCESORIO', nombre: 'Documento sucesorio', art: 'un', rol: 'ORIGEN', familia: 'aporte' },
    { k: 'TITULO_ANTECEDENTE', nombre: 'Título o escritura', art: 'un', rol: 'INMUEBLE', familia: 'aporte' },
    { k: 'ACTA_CONSTATACION', nombre: 'Acta de constatación', art: 'un', rol: 'FECHA', familia: 'aporte' },
    { k: 'BOLETA_TRIBUTO', nombre: 'Boleta de impuesto o tasa', art: 'una', rol: 'FECHA', familia: 'aporte' },
    { k: 'SERVICIO', nombre: 'Factura o certificado de un servicio', art: 'una', rol: 'FECHA', familia: 'aporte' },
    { k: 'RECIBO', nombre: 'Recibo', art: 'un', rol: 'FECHA', familia: 'aporte', agregado: true },
    { k: 'DNI_DOMICILIO', nombre: 'Documento de identidad o constancia de domicilio', art: 'un', rol: 'FECHA', familia: 'aporte' },
    { k: 'OTRO_CON_DOMICILIO', nombre: 'Otro documento con domicilio', art: 'otro', rol: 'FECHA', familia: 'aporte' },
    { k: 'DOC_SENSIBLE', nombre: 'Documento con datos de salud o sociales', art: 'un', rol: 'FECHA', familia: 'aporte' },
    { k: 'NO_IDENTIFICADO', nombre: 'No se sabe', art: '', rol: null, familia: null },
    { k: 'SIN_TEXTO', nombre: 'Página sin texto útil', art: '', rol: null, familia: null },
  ];
  const TIPO = Object.fromEntries(TIPOS.map(t => [t.k, t]));
  const nombreTipo = k => (TIPO[k] ? TIPO[k].nombre : 'No se sabe');
  const esAporte = k => !!(TIPO[k] && TIPO[k].familia === 'aporte');
  const CONTINUABLES = new Set(['BOLETO_COMPRAVENTA', 'CESION_POSESORIA', 'DOC_SUCESORIO', 'TITULO_ANTECEDENTE', 'ACTA_CONSTATACION',
    'DDJJ_POSESION', 'PLANO_CROQUIS', 'INFORME_CATASTRO', 'OPOSICION_MEDIACION', 'DOC_SENSIBLE']);

  const ROLES = {
    EMISION: 'del documento', ACTO: 'del acto', CERTIFICACION: 'certificación de firmas', PERIODO: 'período',
    VENCIMIENTO: 'vencimiento', PAGO: 'pago', DECLARADA_EN_DOC: 'la que declara el documento', SIN_ROL: 'el texto no dice qué fecha es',
  };
  const DEL_DOCUMENTO = r => r !== 'DECLARADA_EN_DOC';

  function normal(t) {
    const s = String(t == null ? '' : t).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
      .replace(/[“”«»"]/g, ' ').replace(/[º°]/g, 'O').replace(/\s+/g, ' ').trim();
    return s.replace(/(?<![A-Z0-9])[0-9OIL|]{1,4}(?:[\/.\-][0-9OIL|]{1,4}){1,2}(?![A-Z0-9])|[0-9OIL|]*[0-9][0-9OIL|]*/g, tira => {
      const digitos = tira.replace(/[^0-9]/g, '').length, partes = tira.split(/[\/.\-]/).length;
      if (digitos < (partes === 3 ? 2 : 3)) return tira;
      if (partes > 1) return tira.replace(/[OIL|]/g, c => (c === 'O' ? '0' : '1'));
      return tira.replace(/(?<=[0-9])[OIL|]|[OIL|](?=[0-9])/g, c => (c === 'O' ? '0' : '1'));
    });
  }
  const palabrasDe = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

  const REGLAS = [
    ['DOC_SENSIBLE', /CERTIFICADO MEDICO|HISTORIA CLINICA|CERTIFICADO (UNICO )?DE DISCAPACIDAD|INFORME (SOCIAL|SOCIOAMBIENTAL|SOCIO AMBIENTAL|PSICOLOGICO|MEDICO)|EPICRISIS/,
      /CERTIFICADO UNICO DE DISCAPACIDAD|HISTORIA CLINICA|DIAGNOSTICO MEDICO/],
    ['DNI_DOMICILIO', /DOCUMENTO NACIONAL DE IDENTIDAD|REGISTRO NACIONAL DE (LAS )?PERSONAS|CERTIFICADO DE (DOMICILIO|RESIDENCIA|VECINDAD)|CONSTANCIA DE (DOMICILIO|RESIDENCIA)/, null],
    ['DOC_SUCESORIO', /DECLARATORIA DE HEREDEROS|CESION DE (LOS )?DERECHOS (Y ACCIONES )?HEREDITARIOS|PARTIDA DE DEFUNCION|ACTA DE DEFUNCION|CERTIFICADO DE DEFUNCION|\bSUCESORIO\b|JUICIO SUCESORIO/,
      /DECLARA(R|SE)? (UNICOS |UNICA )?(Y UNIVERSALES )?HEREDER|DERECHOS HEREDITARIOS/],
    ['CESION_POSESORIA', /CESION DE (LOS )?DERECHOS( Y ACCIONES)?( POSESORIOS)?|CESION DE (LA )?POSESION|CESION DE DERECHOS/,
      /CEDE Y TRANSFIERE.{0,200}(POSESI|DERECHOS)|(EL|LA) CEDENTE.{0,300}(EL|LA) CESIONARI/],
    ['BOLETO_COMPRAVENTA', /BOLETO (DE )?COMPRA ?-?VENTA|BOLETO DE VENTA|CONTRATO DE COMPRA ?-?VENTA/,
      /(EL|LA) VENDEDOR.{0,400}(EL|LA) COMPRADOR/],
    ['TITULO_ANTECEDENTE', /ESCRITURA (PUBLICA )?(NUMERO|N[O0]\.?\s?\d)|PRIMER TESTIMONIO|TESTIMONIO DE (LA )?ESCRITURA/,
      /ANTE MI.{0,80}ESCRIBAN[OA] (PUBLIC|TITULAR|ADSCRIPT)/],
    ['ACTA_CONSTATACION', /ACTA DE CONSTATACION|CONSTATACION (DE|DEL) (INMUEBLE|LA OCUPACION|OCUPACION|DOMICILIO)|ACTA NOTARIAL/,
      /ME CONSTITUI.{0,160}(INMUEBLE|DOMICILIO).{0,300}CONSTAT/],
    ['SERVICIO', /FACTURA.{0,90}(ENERGIA|ELECTRIC|AGUA|GAS|TELEFON|SUMINISTRO|SERVICIO|CLOACA)|(ENERGIA ELECTRICA|AGUA POTABLE|GAS NATURAL|SERVICIO ELECTRICO).{0,80}FACTURA|COOPERATIVA (ELECTRICA|DE (OBRAS Y )?SERVICIOS|DE AGUA)|CERTIFICADO DE (SERVICIO|SUMINISTRO)|CONSTANCIA DE (SERVICIO|SUMINISTRO)|TITULAR DEL (SERVICIO|SUMINISTRO)/,
      /PERIODO FACTURADO|KWH|M3 CONSUMIDOS|LECTURA (ANTERIOR|ACTUAL)/],
    ['BOLETA_TRIBUTO', /IMPUESTO INMOBILIARIO|TASA (MUNICIPAL|POR SERVICIOS|DE SERVICIOS|RETRIBUTIVA)|CONTRIBUCION (QUE INCIDE )?SOBRE (LOS )?INMUEBLES|BOLETA DE (PAGO|DEUDA)|DIRECCION (GENERAL )?DE RENTAS|LIQUIDACION DE (DEUDA|TASA|IMPUESTO)|CEDULON/,
      /CONTRIBUYENTE.{0,200}(CUOTA|VENCIMIENTO|PERIODO FISCAL)|(CUOTA|PERIODO FISCAL).{0,120}CONTRIBUYENTE/],
    ['RECIBO', /\bRECIBO\b|\bRECIBI (DE|LA SUMA|CONFORME)/, /\bRECIBI (DE|LA SUMA)/],
    ['DDJJ_POSESION', /DECLARACION JURADA/, null],
    ['EDICTO_NOTIFICACION', /\bEDICTOS?\b|BOLETIN OFICIAL/, /CITA Y EMPLAZA/],
    ['OPOSICION_MEDIACION', /\bOPOSICION\b|\bMEDIACION\b/, /(FORMULA|DEDUCE|PLANTEA) OPOSICION|\bSE OPONE\b/],
    ['PLANO_CROQUIS', /PLANO DE MENSURA|\bPLANO\b|\bCROQUIS\b|\bMENSURA\b/, null],
    ['INFORME_CATASTRO', /INFORME (DE |DEL )?CATASTR|CERTIFICADO CATASTRAL|DIRECCION (GENERAL )?DE CATASTRO|INFORME DE DOMINIO|CERTIFICADO DE DOMINIO|FOLIO REAL/, null],
    ['PROVIDENCIA_ARCHIVO', /\bARCHIVESE\b|\bARCHIVENSE\b|PASE AL ARCHIVO/, /\b(ARCHIVESE|ARCHIVENSE)\b|ORDENA(SE)? EL ARCHIVO/],
    ['REQUERIMIENTO', /C ?E ?D ?U ?L ?A (DE )?NOT[I1L]F[I1L]CAC[I1L][O0]N|EMPLAZAMIENTO|INTIMACION|REQUERIMIENTO/,
      /\bSE HACE SABER A (UDS?|VDS?|USTED(ES)?)\b|\bSE (LE )?EMPLAZA\b|\bEMPLACESE\b|\bINTIMESE\b|\bSE (LE )?INTIMA\b|\bSE (LE|LES) NOT[I1L]F[I1L]CA\b|\bSE NOT[I1L]F[I1L]CA (A )?(UDS?|VDS?|USTED(ES)?|(AL? )?(LA |EL )?(SR|SRA|SENOR|SENORA))\b|\bHAG[O0]LES? SABER\b|\b(LE|LES) HAGO SABER\b|\bQUEDAN? (UDS?\.? |VD\.? |USTED(ES)? )?(DEBIDAMENTE )?NOT[I1L]F[I1L]CAD|\bOFICIAL NOT[I1L]F[I1L]CADOR|\bRECIB[I1L] (UNA )?COPIA\b|\bSE HA DICTADO LA SIGUIENTE\b/],
    ['TRAMITE_INTERNO', /CARATULA|FECHA DE INGRESO|FOLIATURA|CONSTANCIA DE DIGITALIZACION|NOTA DE ELEVACION|\bOFICIO\b|\bPROVIDENCIA\b|INFORME TECNICO|\bCONSTANCIA\b|\bDICTAMEN\b/,
      /CUMPLIDO,? VUELVA|PASE A LA (OFICINA|UNIDAD|ASESORIA|DIRECCION)|\bPASEN? (LAS )?(PRESENTES )?(ACTUACIONES )?A (LA |EL )?(OFICINA|UNIDAD|ASESORIA|DIRECCION|SUBDIRECCION|AREA|DEPARTAMENTO|SECCION|MESA DE ENTRADAS|DESPACHO|JEFATURA)\b|\b(REMITASE|REMITANSE|GIRESE|GIRENSE|ELEVESE|ELEVENSE)\b|\bTOMESE (CONOCIMIENTO|NOTA)\b/],
  ];
  const RE_MENCION = /(COPIA|COPIAS|ACOMPANA|ACOMPANO|ACOMPANAN|ADJUNTA|ADJUNTO|AGREGA|AGREGO|SEGUN|CONFORME|OBRA|OBRANTE|CITADO|CITADA|DICHO|DICHA|ESTE|ESTA|SU|EL|LA|DEL|DE LA)\s*$/;
  function clasificarPagina(texto, ddjjMarcada, emplazaMarcada) {
    if (emplazaMarcada) return { tipo: 'REQUERIMIENTO', titulo: true, confianza: 'alta' };
    const s = normal(texto), arriba = s.slice(0, TITULO_CARACTERES);
    let mejor = null;
    for (const [tipo, re] of REGLAS) {
      if (!re) continue;
      const m = re.exec(arriba);
      if (!m || RE_MENCION.test(arriba.slice(Math.max(0, m.index - 30), m.index).trim())) continue;
      if (!mejor || m.index < mejor.i) mejor = { tipo, i: m.index };
    }
    if (mejor) return { tipo: mejor.tipo, titulo: true, confianza: 'alta' };
    if (ddjjMarcada) return { tipo: 'DDJJ_POSESION', titulo: false, confianza: 'media' };
    for (const [tipo, , re] of REGLAS) if (re && re.test(s)) return { tipo, titulo: false, confianza: 'media' };
    return { tipo: 'NO_IDENTIFICADO', titulo: false, confianza: 'baja' };
  }

  const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
  const MESES3 = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  const ocr = palabra => palabra.split('').map(c => (c === 'O' ? '[O0]' : c === 'I' || c === 'L' ? '[IL1|]' : c === 'M' ? '(?:M|RN)' : c)).join('');
  const MES_RE = '(' + MESES.map(m => (m === 'SEPTIEMBRE' ? '(?:SEP|SET)T?' + ocr('IEMBRE') : ocr(m))).join('|') + ')';
  const MES3_RE = '(' + MESES3.concat(['SET']).join('|') + ')\\.?';
  const mesDe = s => {
    const t = String(s).replace(/0/g, 'O').replace(/[1|]/g, 'I').replace(/RN/g, 'M');
    const k = MESES.findIndex(m => t.startsWith(m.slice(0, 3)) || (m === 'SEPTIEMBRE' && /^SET/.test(t)));
    return k >= 0 ? k + 1 : null;
  };
  const UNIDADES = { UN: 1, UNO: 1, PRIMERO: 1, PRIMER: 1, DOS: 2, TRES: 3, CUATRO: 4, CINCO: 5, SEIS: 6, SIETE: 7, OCHO: 8, NUEVE: 9, DIEZ: 10,
    ONCE: 11, DOCE: 12, TRECE: 13, CATORCE: 14, QUINCE: 15, DIECISEIS: 16, DIECISIETE: 17, DIECIOCHO: 18, DIECINUEVE: 19, VEINTE: 20,
    VEINTIUN: 21, VEINTIUNO: 21, VEINTIDOS: 22, VEINTITRES: 23, VEINTICUATRO: 24, VEINTICINCO: 25, VEINTISEIS: 26, VEINTISIETE: 27,
    VEINTIOCHO: 28, VEINTINUEVE: 29, TREINTA: 30, CUARENTA: 40, CINCUENTA: 50, SESENTA: 60, SETENTA: 70, OCHENTA: 80, NOVENTA: 90,
    CIEN: 100, CIENTO: 100, DOSCIENTOS: 200, TRESCIENTOS: 300, CUATROCIENTOS: 400, QUINIENTOS: 500, SEISCIENTOS: 600, SETECIENTOS: 700,
    OCHOCIENTOS: 800, NOVECIENTOS: 900 };
  const PALABRA_NUMERO = '(?:' + Object.keys(UNIDADES).sort((a, b) => b.length - a.length).join('|') + ')';
  const ANIO_LETRAS = `(?:MIL|DOS MIL)(?: (?:Y )?${PALABRA_NUMERO}){0,4}`;
  const DIA_LETRAS = `${PALABRA_NUMERO}(?: Y ${PALABRA_NUMERO})?`;
  function numeroEnLetras(s) {
    let total = 0, cur = 0, alguno = false;
    for (const w of String(s).trim().split(/\s+/)) {
      if (w === 'Y') continue;
      if (w === 'MIL') { total += (cur || 1) * 1000; cur = 0; alguno = true; continue; }
      if (!(w in UNIDADES)) return null;
      cur += UNIDADES[w]; alguno = true;
    }
    return alguno ? total + cur : null;
  }
  const anioDe = s => (/^\d+$/.test(s) ? Number(s) : numeroEnLetras(s));
  const ANIO_MIN = 1900;
  const anioMax = () => new Date().getFullYear() + 1;
  const diasDelMes = (a, m) => new Date(Date.UTC(a, m, 0)).getUTCDate();
  const dos = n => String(n).padStart(2, '0');
  function iso(a, m, d) {
    if (!Number.isInteger(a) || a < ANIO_MIN || a > anioMax()) return null;
    if (m != null && !(m >= 1 && m <= 12)) return null;
    if (d != null && !(d >= 1 && d <= diasDelMes(a, m))) return null;
    return `${a}-${dos(m || 1)}-${dos(d || 1)}`;
  }
  function rolDe(s, i, fin, tipo, enLetras) {
    let antes = s.slice(Math.max(0, i - 90), i);
    const corte = [...antes.matchAll(/[A-Z0-9]{3,}[.;] /g)].filter(m => antes.length - (m.index + m[0].length) > 1).pop();
    if (corte) antes = antes.slice(corte.index + corte[0].length);
    const cerca = antes.slice(-45), despues = s.slice(fin, fin + 40);
    if (/NACI(MIENTO|DO|DA)|\bNAC\.?\s?:?\s*$|F\.? ?NAC/.test(cerca)) return null;
    if (/VENC|\bVTO\b|\bVTO\.|VENCE/.test(cerca)) return 'VENCIMIENTO';
    if (/PERIODO|\bCUOTA|BIMESTRE|ANTICIPO|FACTURAD|CONSUMO|LECTURA/.test(cerca) || (/\bDESDE\s*:?\s*$/.test(cerca) && /^\s*(AL|HASTA)\b/.test(despues))
      || /^\s*(AL|HASTA)\s*:?\s*\d/.test(despues) && /\bDESDE\b/.test(cerca)) return 'PERIODO';
    if (/CERTIFIC|AUTENTIC|LEGALIZ|ESCRIBAN|FIRMAS? (FUE|FUERON|HAN SIDO) PUESTAS?|ANTE MI\b/.test(antes)) return 'CERTIFICACION';
    if (/POSE[EO]R?\b|POSESION|POSEYENDO|OCUP[AO]\b|OCUPANDO|HABIT[AO]\b|RESID[EO]\b|\bVIV[EO]\b|DESDE HACE|DESDE (EL )?(ANO|DIA)?\s*$|DESDE EL\s*$/.test(cerca)) return 'DECLARADA_EN_DOC';
    if (/PAGAD|\bPAGO\b|ABONAD|COBRAD|PERCIBID|\bRECIBI\b/.test(cerca) || /^\s*-?\s*PAGAD/.test(despues)) return 'PAGO';
    if (enLetras || /A LOS\s*$|\bCELEBR|EN LA (CIUDAD|LOCALIDAD) DE [A-Z ]{0,40},?\s*(A )?(LOS )?$|SUSCRIB|CONVIENEN|DIAS DEL MES/.test(antes)) {
      if (['BOLETO_COMPRAVENTA', 'CESION_POSESORIA', 'DOC_SUCESORIO', 'TITULO_ANTECEDENTE', 'ACTA_CONSTATACION'].includes(tipo)) return 'ACTO';
      return 'EMISION';
    }
    if (i < 4 || /EMISION|EMITID|EXPEDID|EXTIEND|OTORGAD|\bFECHA( DE (INGRESO|EMISION|CONFECCION))?\s*:?\s*$|LUGAR Y FECHA\s*:?\s*[A-Z ]{0,40},?\s*$/.test(cerca)
      || /[A-Z]{3,}( [A-Z]{2,}){0,3},\s*(EL )?(DIA )?$/.test(cerca)) return 'EMISION';
    return 'SIN_ROL';
  }
  function fechasEnTexto(texto, tipo) {
    const s = normal(texto), out = [], usado = [];
    const libre = (i, f) => !usado.some(([a, b]) => i < b && f > a);
    const poner = (i, f, fecha, precision, enLetras) => {
      if (!fecha || !libre(i, f)) return;
      usado.push([i, f]);
      const rol = rolDe(s, i, f, tipo, enLetras);
      if (rol) out.push({ fecha, precision, rol, i });
    };
    let m;
    const reDias = new RegExp(`(?<![A-Z0-9])(?:A LOS )?(\\d{1,2}|${DIA_LETRAS})(?: \\(\\d{1,2}\\))? DIAS? DEL MES DE ${MES_RE} (?:DEL? )?(?:ANO )?(\\d{4}|${ANIO_LETRAS})(?![0-9A-Z])`, 'g');
    while ((m = reDias.exec(s))) poner(m.index, m.index + m[0].length, iso(anioDe(m[3]), mesDe(m[2]), anioDe(m[1])), 'DIA', true);
    const rePalabras = new RegExp(`(?<![A-Z0-9])(\\d{1,2}|${DIA_LETRAS})\\s?(?:DE )?${MES_RE}[ ,.\\/-]{1,3}(?:DEL? )?(?:ANO )?(\\d{4}|${ANIO_LETRAS})(?![0-9A-Z])`, 'g');
    while ((m = rePalabras.exec(s))) poner(m.index, m.index + m[0].length, iso(anioDe(m[3]), mesDe(m[2]), anioDe(m[1])), 'DIA');
    const reSello = new RegExp(`(?<![0-9])(\\d{1,2})[ \\/.-]?${MES3_RE}[ \\/.-]?(\\d{4}|\\d{2})(?![0-9A-Z])`, 'g');
    while ((m = reSello.exec(s))) {
      const a = m[3].length === 2 ? anioCorto(Number(m[3])) : Number(m[3]);
      poner(m.index, m.index + m[0].length, iso(a, MESES3.indexOf(m[2] === 'SET' ? 'SEP' : m[2]) + 1, Number(m[1])), 'DIA');
    }
    const reNum = /(?<![0-9.\/-])(\d{1,2})\s?([\/.-])\s?(\d{1,2})\s?\2\s?(\d{4}|\d{2})(?![0-9])(?![.\/-]\d)/g;
    while ((m = reNum.exec(s))) {
      if (m[4].length === 2 && m[2] === '.') continue;
      const a = m[4].length === 2 ? anioCorto(Number(m[4])) : Number(m[4]);
      poner(m.index, m.index + m[0].length, iso(a, Number(m[3]), Number(m[1])), 'DIA');
    }
    const reMes = new RegExp(`(?<![A-Z])${MES_RE}[ ,.\\/-]{1,3}(?:DEL? )?(?:ANO )?(\\d{4}|${ANIO_LETRAS})(?![0-9A-Z])`, 'g');
    while ((m = reMes.exec(s))) poner(m.index, m.index + m[0].length, iso(anioDe(m[2]), mesDe(m[1]), null), 'MES');
    const reMesNum = /(?<![0-9.\/-])(\d{1,2})\s?[\/-]\s?((?:19|20)\d{2})(?![0-9])(?![.\/-]\d)/g;
    while ((m = reMesNum.exec(s))) poner(m.index, m.index + m[0].length, iso(Number(m[2]), Number(m[1]), null), 'MES');
    const reAnio = new RegExp(`\\b(?:ANO|PERIODO FISCAL|PERIODO)\\s?:?\\s?(?:DE )?(\\d{4}|${ANIO_LETRAS})(?![0-9A-Z\\/-])(?!\\.\\d)`, 'g');
    while ((m = reAnio.exec(s))) {
      const i = m.index + m[0].length - m[1].length;
      poner(i, m.index + m[0].length, iso(anioDe(m[1]), null, null), 'ANIO');
    }
    out.sort((a, b) => a.i - b.i);
    const vistos = new Set(), res = [];
    for (const x of out) {
      const k = x.fecha + x.precision + x.rol;
      if (vistos.has(k)) continue;
      vistos.add(k);
      res.push({ fecha: x.fecha, precision: x.precision, rol: x.rol });
    }
    return res;
  }
  const anioCorto = n => (n <= 30 ? 2000 + n : 1900 + n);

  const PARTICULAS = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'Y', 'E', 'VDA', 'SRA', 'SR', 'SRES']);
  const GENERICAS = new Set(['CALLE', 'AVENIDA', 'AV', 'AVDA', 'PASAJE', 'PJE', 'BV', 'BOULEVARD', 'BULEVAR', 'RUTA', 'CAMINO', 'N', 'NRO', 'NO',
    'NUMERO', 'S', 'SN', 'BARRIO', 'B', 'BO', 'DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'ESQ', 'ESQUINA', 'LOTE', 'MZA', 'MANZANA', 'PISO', 'DPTO']);
  const soloDigitos = v => String(v == null ? '' : v).replace(/\D/g, '');
  function conocidoDe(fuentes) {
    const x = { dnis: new Set(), nombres: [], cuentas: new Set(), matriculas: new Set(), calles: [] };
    const nombresVistos = new Set(), callesVistas = new Set();
    for (const f of fuentes || []) {
      if (!f) continue;
      const dni = soloDigitos(f.dni).replace(/^0+/, '');
      if (dni.length >= 6 && dni.length <= 9) x.dnis.add(dni);
      const toks = palabrasDe(String(f.nombre || '').replace(/\(.*?\)/g, ' ')).split(' ').filter(w => w.length >= 3 && !PARTICULAS.has(w) && !/\d/.test(w));
      if (toks.length >= 2 && !nombresVistos.has(toks.join(' '))) { nombresVistos.add(toks.join(' ')); x.nombres.push(toks); }
      const cta = soloDigitos(f.cuenta);
      if (cta.length === 12) x.cuentas.add(cta);
      for (const mt of [].concat(f.matriculas || [], f.matricula != null ? [f.matricula] : [])) { const d = soloDigitos(mt).replace(/^0+/, ''); if (d.length >= 4) x.matriculas.add(d); }
      const dom = palabrasDe([f.calle, f.numero, f.domicilio].filter(Boolean).join(' '));
      if (dom) {
        const num = (dom.match(/\b(\d{1,5})\b/) || [])[1] || null;
        const pal = dom.split(' ').filter(w => w.length >= 3 && !GENERICAS.has(w) && !/\d/.test(w));
        if (pal.length && !callesVistas.has(pal.join(' ') + '|' + num)) { callesVistas.add(pal.join(' ') + '|' + num); x.calles.push({ palabras: pal, numero: num }); }
      }
    }
    return { dnis: [...x.dnis], nombres: x.nombres, cuentas: [...x.cuentas], matriculas: [...x.matriculas], calles: x.calles };
  }
  const hayConocido = c => !!(c && ((c.dnis || []).length || (c.nombres || []).length || (c.cuentas || []).length || (c.matriculas || []).length || (c.calles || []).length));
  function coincidencias(texto, conocido) {
    const out = { p: '?', c: '?', m: '?', d: '?' };
    if (!hayConocido(conocido)) return out;
    const s = normal(texto), pal = ' ' + palabrasDe(texto) + ' ';
    const dnisTexto = new Set([...s.matchAll(/(?<![0-9])(\d{1,2})[. ]?(\d{3})[. ]?(\d{3})(?![0-9])/g)].map(m => (m[1] + m[2] + m[3]).replace(/^0+/, '')));
    const conDni = /\bD\.?\s?N\.?\s?I\b|DOCUMENTO|\bL\.?\s?[EC]\.?\s/.test(s);
    if ((conocido.dnis || []).some(d => dnisTexto.has(d)) || (conocido.nombres || []).some(toks => toks.every(w => pal.includes(' ' + w + ' ')))) out.p = 's';
    else if (conDni && dnisTexto.size && (conocido.dnis || []).length) out.p = 'n';
    const cuentas = new Set([...s.matchAll(/(?<![0-9])(\d{2})[ .\-]?(\d{2})[ .\-]?(\d{7})[ .\/\-]?(\d)(?![0-9])/g)].map(m => m[1] + m[2] + m[3] + m[4]));
    if ((conocido.cuentas || []).some(c => cuentas.has(c))) out.c = 's';
    else if (cuentas.size && /CUENTA/.test(s) && (conocido.cuentas || []).length) out.c = 'n';
    const mats = new Set([...s.matchAll(/MATRICULA\s?(?:N[O0]?\.?\s?)?:?\s?([\d.]{4,11})/g)].map(m => soloDigitos(m[1]).replace(/^0+/, '')).filter(Boolean));
    if ((conocido.matriculas || []).some(x => mats.has(x))) out.m = 's';
    else if (mats.size && (conocido.matriculas || []).length) out.m = 'n';
    if ((conocido.calles || []).some(c => c.palabras.every(w => pal.includes(' ' + w + ' ')) && (!c.numero || pal.includes(' ' + c.numero + ' ')))) out.d = 's';
    return out;
  }

  const enBlanco = p => !((p.clase !== 'VACIA' || p.sinPerfil) && !p.enBlanco);
  const conTextoUtil = p => p.calidad === 2 && !p.error;
  const conAlgoDeTexto = p => p.calidad >= 1 && !p.error && !enBlanco(p);
  function planLectura(reg, paginas) {
    const necesarias = paginas.map((p, i) => (conAlgoDeTexto(p) ? i : -1)).filter(i => i >= 0);
    if (!reg.carpeta) return { necesarias, archivos: necesarias.length ? [{ k: 0, desde: 0, locales: necesarias }] : [], todos: false };
    const primeras = paginas.map((p, i) => (p.primera ? i : -1)).filter(i => i >= 0);
    if (!necesarias.length) return { necesarias, archivos: [], todos: false };
    if (reg.archivos_mal || primeras.length !== reg.archivos || primeras[0] !== 0) return { necesarias, archivos: null, todos: true };
    const archivos = [];
    for (let k = 0; k < primeras.length; k++) {
      const desde = primeras[k], hasta = k + 1 < primeras.length ? primeras[k + 1] : paginas.length;
      const locales = necesarias.filter(i => i >= desde && i < hasta).map(i => i - desde);
      if (locales.length) archivos.push({ k, desde, locales });
    }
    return { necesarias, archivos, todos: false };
  }
  function leerDocumentos(e, deps) {
    const T = deps.T, pags = e.paginas || [], n = pags.length;
    const todos = Array.from({ length: n }, (_, i) => (conAlgoDeTexto(pags[i]) ? String((e.textos || [])[i] || '') : ''));
    const textos = todos.map((t, i) => (conTextoUtil(pags[i]) ? t : ''));
    const corte = T.cortarTomo(textos, e.expediente || null, { modo: 'expediente' });
    const de = new Array(n).fill(null), rangos = [];
    const marcar = (desde, hasta, t, c) => { const r = { t, d: desde, h: hasta, c }; rangos.push(r); for (let i = desde; i <= hasta && i < n; i++) de[i] = r; };
    for (const u of corte.unidades || []) marcar(u.desde, u.hasta, 'RESOLUCION', u.dudosa ? 'm' : 'a');
    for (const u of corte.tramite || []) marcar(u.desde, u.hasta, 'RESOLUCION_TRAMITE', 'a');
    for (const u of corte.cedulas || []) marcar(u.desde, u.hasta, 'REQUERIMIENTO', 'a');
    const M = T.MARCAS || {};
    const docs = [];
    let cur = null, continuadas = 0;
    const cerrar = () => { if (cur) { docs.push(cur); cur = null; } };
    let sinTexto = 0, blancos = 0, conTexto = 0;
    for (let i = 0; i < n; i++) {
      const p = pags[i];
      if (de[i]) {
        if (!cur || cur.r !== de[i]) { cerrar(); cur = { t: de[i].t, d: de[i].d, h: i, c: de[i].c, n: 0, r: de[i], pg: [] }; }
        cur.h = i;
        if (!enBlanco(p)) { cur.n++; if (conAlgoDeTexto(p)) { cur.pg.push(i); conTexto++; } else sinTexto++; } else blancos++;
        continue;
      }
      if (enBlanco(p)) { blancos++; continue; }   // no es de ningún documento ni corta el que viene
      const corta = !conTextoUtil(p) && todos[i] ? clasificarPagina(todos[i], false) : null;
      if (!conTextoUtil(p) && !(corta && corta.tipo !== 'NO_IDENTIFICADO' && corta.titulo)) {
        sinTexto++;
        if (cur && cur.t === 'SIN_TEXTO') { cur.h = i; cur.n++; continue; }
        cerrar(); cur = { t: 'SIN_TEXTO', d: i, h: i, n: 1, pg: [] };
        continue;
      }
      conTexto++;
      const k = corta || clasificarPagina(todos[i], !!(M.DDJJ && (corte.marcas[i] & M.DDJJ)), !!(M.EMPLAZA && (corte.marcas[i] & M.EMPLAZA)));
      const sigue = cur && !cur.r && cur.t !== 'SIN_TEXTO' && !k.titulo
        && (k.tipo === cur.t || (CONTINUABLES.has(cur.t) && continuadas < CONTINUA_MAX && (k.tipo === 'NO_IDENTIFICADO' || TIPO[k.tipo].familia === 'tramite')));
      if (sigue) {
        if (k.tipo !== cur.t) { continuadas++; if (cur.c === 'a') cur.c = 'm'; }
        cur.h = i; cur.n++; cur.pg.push(i);
        continue;
      }
      if (cur && cur.t === 'NO_IDENTIFICADO' && k.tipo === 'NO_IDENTIFICADO') { cur.h = i; cur.n++; cur.pg.push(i); continue; }
      cerrar(); continuadas = 0;
      cur = { t: k.tipo, d: i, h: i, n: 1, c: k.confianza[0], pg: [i] };
    }
    cerrar();
    const salida = docs.map(x => {
      if (x.t === 'SIN_TEXTO') return { t: x.t, d: x.d, h: x.h, n: x.n };
      const texto = x.pg.map(i => todos[i]).join(' \n ');
      const fs = fechasEnTexto(texto, x.t);
      const doc = { t: x.t, d: x.d, h: x.h, n: x.n, c: x.c || 'b', f: recortarFechas(fs).map(y => [y.fecha, y.precision[0], y.rol]) };
      const co = coincidencias(texto, e.conocido);
      doc.p = co.p; doc.i = { c: co.c, m: co.m, d: co.d };
      return doc;
    });
    textos.length = 0; todos.length = 0;   // el texto no sale de acá
    return { docs: salida, sin_texto: sinTexto, en_blanco: blancos, con_texto: conTexto };
  }
  function recortarFechas(fs) {
    const orden = fs.slice().sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));
    if (orden.length <= MAX_FECHAS) return orden;
    return orden.slice(0, MAX_FECHAS - 1).concat(orden[orden.length - 1]);
  }

  const baseDe = reg => `${reg.v}|${reg.huella || ''}|${reg.paginas || 0}|${reg.firma || reg.tamano || ''}`;
  const yaLeido = (rd, reg) => !!(rd && reg && rd.base === baseDe(reg) && !['falla', 'lectura'].includes(rd.estado)
    && (rd.v === VERSION_DOCS || (Object.prototype.hasOwnProperty.call(SIGUEN_DOCS, rd.v) && SIGUEN_DOCS[rd.v](rd))));

  const nombreError = e => { const s = String((e && e.name) || 'Error'); return /^[A-Za-z]{1,40}$/.test(s) ? s : 'Error'; };
  async function leerExpediente(e, deps) {
    const reg = e.registro, D = deps.D, t0 = ahora();
    const pags = D.paginasDe(reg), plan = e.plan || planLectura(reg, pags);
    const ms = { leer: 0, texto: 0 };
    const textos = new Array(pags.length).fill('');
    const necesarias = new Set(plan.necesarias);
    let leidas = 0, archivosLeidos = 0, estado = 'ok', error = null;
    const abrir = async bytes => deps.pdfjsLib.getDocument(Object.assign({ data: bytes, isEvalSupported: false, verbosity: 0, stopAtErrors: false }, deps.opcionesPdfjs || {})).promise;
    const textoDe = async (doc, k) => {
      const pg = await doc.getPage(k + 1);
      try { return deps.T.textoDeItems((await pg.getTextContent()).items); } finally { pg.cleanup(); }
    };
    let offset = 0;
    for (const a of e.archivos || []) {
      let t = ahora();
      const l = await a.leer();
      ms.leer += ahora() - t; archivosLeidos++;
      t = ahora();
      let doc = null;
      try {
        const bytes = l.bytes instanceof Uint8Array ? l.bytes : new Uint8Array(l.bytes);
        if (bytes.length) doc = await abrir(bytes);
      } catch (err) { doc = null; if (!plan.todos) { estado = 'falla'; error = nombreError(err); } }
      try {
        if (plan.todos) {
          const np = doc ? doc.numPages : 0;
          for (let k = 0; k < np; k++) if (necesarias.has(offset + k)) { try { textos[offset + k] = await textoDe(doc, k); leidas++; } catch (x) { /* la página no se pudo leer: queda sin texto */ } }
          offset += np;
        } else if (doc) {
          for (const k of a.locales || []) { try { textos[a.desde + k] = await textoDe(doc, k); leidas++; } catch (x) { /* queda sin texto */ } }
        }
      } finally { if (doc) { try { await doc.destroy(); } catch (x) { /* ya cerrado */ } } }
      ms.texto += ahora() - t;
      if (deps.avisar) deps.avisar(archivosLeidos);
    }
    if (plan.todos && estado === 'ok' && offset !== pags.length) estado = 'desfasado';
    const base = { v: VERSION_DOCS, ruta: reg.ruta, expediente: reg.expediente || null, base: baseDe(reg), estado, paginas: pags.length,
      necesarias: plan.necesarias.length, leidas, archivos_leidos: archivosLeidos };
    if (error) base.error = error;
    if (estado !== 'ok') { base.ms = { total: Math.round(ahora() - t0), leer: Math.round(ms.leer), texto: Math.round(ms.texto) }; return base; }
    const t = ahora();
    const r = leerDocumentos({ textos, paginas: pags, expediente: reg.expediente, conocido: e.conocido }, deps);
    textos.length = 0;
    return Object.assign(base, r, { ms: { total: Math.round(ahora() - t0), leer: Math.round(ms.leer), texto: Math.round(ms.texto), reglas: Math.round(ahora() - t) } });
  }
  function sinAbrir(reg, deps) {
    const pags = deps.D.paginasDe(reg);
    const r = leerDocumentos({ textos: [], paginas: pags, expediente: reg.expediente }, deps);
    return Object.assign({ v: VERSION_DOCS, ruta: reg.ruta, expediente: reg.expediente || null, base: baseDe(reg), estado: 'ok', paginas: pags.length,
      necesarias: 0, leidas: 0, archivos_leidos: 0 }, r, { ms: { total: 0, leer: 0, texto: 0 } });
  }

  const anioDeFecha = f => Number(String(f).slice(0, 4));
  function fechaPropia(doc) {
    const fs = (doc.f || []).filter(x => DEL_DOCUMENTO(x[2]));
    return fs.length ? fs.reduce((a, b) => (b[0] < a[0] ? b : a)) : null;
  }
  function indiciosDe(documentos, o) {
    const op = o || {}, limite = op.limite || null;
    const docs = documentos || [];
    const conFecha = [];
    for (const d of docs) {
      if (!esAporte(d.t)) continue;
      const f = fechaPropia(d);
      if (f) conFecha.push({ doc: d, fecha: f[0], precision: f[1], rol: f[2] });
    }
    conFecha.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.doc.d - b.doc.d));
    const vinculo = d => d.p === 's' || !!(d.i && (d.i.c === 's' || d.i.m === 's' || d.i.d === 's'));
    const antes = limite ? conFecha.filter(x => x.fecha < limite) : [];
    const m = conFecha[0] || null;
    const anios = [...new Set(conFecha.map(x => anioDeFecha(x.fecha)))].sort((a, b) => a - b);
    let hueco = null;
    for (let k = 1; k < anios.length; k++) { const g = anios[k] - anios[k - 1]; if (g >= 2 && (!hueco || g > hueco.anios)) hueco = { desde: anios[k - 1], hasta: anios[k], anios: g }; }
    let ddjj = null;
    for (const d of docs) {
      if (d.t !== 'DDJJ_POSESION') continue;
      for (const f of d.f || []) if (f[2] === 'DECLARADA_EN_DOC' && (!ddjj || f[0] < ddjj.fecha)) ddjj = { fecha: f[0], precision: f[1], pagina: d.d };
    }
    const contrastes = [];
    if (m && ddjj) contrastes.push({ con: 'ddjj', anios: anioDeFecha(ddjj.fecha) - anioDeFecha(m.fecha), fecha: ddjj.fecha });
    if (m && op.posee) contrastes.push({ con: op.poseeDe || 'posee', anios: anioDeFecha(op.posee) - anioDeFecha(m.fecha), fecha: op.posee });
    const sinTexto = docs.filter(d => d.t === 'SIN_TEXTO').reduce((s, d) => s + (d.n || 0), 0);
    return {
      documentos: docs.filter(d => d.t !== 'SIN_TEXTO').length, conFecha: conFecha.length, antesDelCorte: antes.length, antesConVinculo: antes.filter(x => vinculo(x.doc)).length,
      masAntiguo: m ? { tipo: m.doc.t, fecha: m.fecha, precision: m.precision, rol: m.rol, desde: m.doc.d, hasta: m.doc.h, vinculo: vinculo(m.doc), antesDelCorte: !!(limite && m.fecha < limite) } : null,
      hueco, ddjj, contrastes, sinTexto, limite,
    };
  }

  function pedidoResto() {
    const tipos = TIPOS.filter(t => t.k !== 'SIN_TEXTO').map(t => `"${t.k}" (${t.nombre})`).join(' · ');
    const roles = Object.keys(ROLES).map(k => `"${k}" (${ROLES[k]})`).join(' · ');
    return {
      sistema: 'Leés páginas escaneadas sueltas de un expediente administrativo de la Provincia de Córdoba, de un trámite de regularización '
        + 'dominial: las que no tienen texto legible por computadora. De cada imagen decís qué documento es y qué fechas trae. Contestás '
        + 'solo con un objeto JSON, sin texto antes ni después: {"paginas": [{"n": número de imagen, "tipo": uno de los tipos, "fechas": '
        + '[{"fecha": "aaaa-mm-dd", "precision": "dia" o "mes" o "anio", "rol": uno de los roles}], "menciona_persona": "si" o "no" o "no_se", '
        + '"menciona_inmueble": "si" o "no" o "no_se"}]}. Tipos: ' + tipos + '. Si no sabés qué es, "NO_IDENTIFICADO". Roles de una fecha: '
        + roles + '. "menciona_persona": si la página nombra a una persona como titular, contribuyente, comprador, cedente o firmante. '
        + '"menciona_inmueble": si identifica un inmueble (dirección, lote, cuenta o matrícula). Con una fecha que solo tiene mes y año, '
        + 'el día va 01 y la precisión "mes"; con el año solo, aaaa-01-01 y "anio". No copies nombres, números de documento, de cuenta ni '
        + 'ningún otro texto de las páginas.',
      usuario: 'Contestá con el JSON pedido, una entrada por imagen.',
    };
  }

  const milesR = n => { const v = Math.round(Number(n) || 0), s = String(Math.abs(v)); return (v < 0 ? '−' : '') + s.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
  const pctR = (a, b) => (b ? (Math.round(1000 * a / b) / 10).toFixed(1).replace('.', ',') + ' %' : '—');
  const medianaR = l => { const v = l.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.ceil(v.length / 2) - 1] : null; };
  const TRAMOS_ANIO = [[0, 1979, 'antes de 1980'], [1980, 1989, 'de 1980 a 1989'], [1990, 1999, 'de 1990 a 1999'], [2000, 2005, 'de 2000 a 2005'],
    [2006, 2008, 'de 2006 a 2008'], [2009, 2015, 'de 2009 a 2015'], [2016, 9999, 'de 2016 en adelante']];
  function lineasResumen(registros, extra) {
    const E = extra || {}, L = [], regs = registros || [];
    const ok = regs.filter(r => r.estado === 'ok'), mal = regs.length - ok.length;
    const mirados = E.mirados || ok.length, total = E.totalExpedientes || mirados;
    const anioCorte = E.limite ? String(E.limite).slice(0, 4) : null;
    L.push(`- Expedientes leídos por texto: ${milesR(ok.length)} de ${milesR(mirados)} mirados${mal ? ` · no se pudieron leer: ${milesR(mal)}` : ''} · sin IA y sin costo`);
    const porTipo = new Map(), porRol = new Map();
    let docs = 0, conFecha = 0, sinTextoPag = 0, expSinTexto = 0, paginasLeidas = 0;
    const porExp = new Map();
    for (const r of ok) {
      const k = r.expediente || 'ruta:' + r.ruta;
      if (!porExp.has(k)) porExp.set(k, []);
      porExp.get(k).push(...(r.docs || []));
      paginasLeidas += r.leidas || 0;
      let st = 0;
      for (const d of r.docs || []) {
        if (d.t === 'SIN_TEXTO') { st += d.n || 0; continue; }
        docs++;
        porTipo.set(d.t, (porTipo.get(d.t) || 0) + 1);
        if ((d.f || []).length) conFecha++;
        for (const f of d.f || []) porRol.set(f[2], (porRol.get(f[2]) || 0) + 1);
      }
      sinTextoPag += st; if (st) expSinTexto++;
    }
    L.push(`- Documentos: ${milesR(docs)} · con alguna fecha: ${milesR(conFecha)} · páginas vueltas a abrir: ${milesR(paginasLeidas)}`);
    L.push(`- Por tipo (lista de trabajo del diseño, rotulada «referencia»: se valida en el piloto): ${TIPOS.filter(t => porTipo.get(t.k)).map(t => `${t.nombre} ${milesR(porTipo.get(t.k))}`).join(' · ') || 'ninguno'}`);
    L.push(`- Fechas por rol: ${Object.keys(ROLES).filter(k => porRol.get(k)).map(k => `${ROLES[k]} ${milesR(porRol.get(k))}`).join(' · ') || 'ninguna'}`);
    let antes = 0, antesVinc = 0, conAlguno = 0, ddjjAntes = 0, ddjjDespues = 0, ddjjIgual = 0, poseeAntes = 0, poseeDespues = 0, poseeIgual = 0;
    const tramos = TRAMOS_ANIO.map(t => [t[0], t[1], t[2], 0]);
    const tipoMasAntiguo = new Map();
    for (const [k, ds] of porExp) {
      const posee = E.posee && typeof E.posee.get === 'function' ? E.posee.get(k) : null;
      const x = indiciosDe(ds, { limite: E.limite, posee });
      if (!x.masAntiguo) continue;
      conAlguno++;
      if (x.antesDelCorte) antes++;
      if (x.antesConVinculo) antesVinc++;
      const a = anioDeFecha(x.masAntiguo.fecha), t = tramos.find(([d, h]) => a >= d && a <= h);
      if (t) t[3]++;
      tipoMasAntiguo.set(x.masAntiguo.tipo, (tipoMasAntiguo.get(x.masAntiguo.tipo) || 0) + 1);
      for (const c of x.contrastes) {
        if (c.con === 'ddjj') { if (c.anios > 0) ddjjAntes++; else if (c.anios < 0) ddjjDespues++; else ddjjIgual++; }
        else { if (c.anios > 0) poseeAntes++; else if (c.anios < 0) poseeDespues++; else poseeIgual++; }
      }
    }
    L.push(`- Expedientes con algún documento con fecha (boletos, cesiones, recibos, boletas, facturas…): ${milesR(conAlguno)} de ${milesR(porExp.size)}`);
    if (anioCorte) L.push(`- Con algún documento fechado antes del corte del criterio configurado (año ${anioCorte}): ${milesR(antes)} · de ellos, con la persona o el inmueble del expediente: ${milesR(antesVinc)} (es un indicio para revisar, no un resultado)`);
    L.push(`- Año del documento más antiguo de cada expediente: ${tramos.map(([, , t, n]) => `${t}: ${milesR(n)}`).join(' · ')}`);
    L.push(`- Tipo del documento más antiguo: ${TIPOS.filter(t => tipoMasAntiguo.get(t.k)).map(t => `${t.nombre} ${milesR(tipoMasAntiguo.get(t.k))}`).join(' · ') || 'ninguno'}`);
    if (ddjjAntes + ddjjDespues + ddjjIgual) L.push(`- Contra la declaración jurada (leída por texto): el documento más antiguo es anterior en ${milesR(ddjjAntes)}, del mismo año en ${milesR(ddjjIgual)}, posterior en ${milesR(ddjjDespues)} (sin umbral: cuántos años importan es una pregunta abierta)`);
    if (poseeAntes + poseeDespues + poseeIgual) L.push(`- Contra la estimación de la planilla (lo declarado al iniciar el trámite): anterior en ${milesR(poseeAntes)}, del mismo año en ${milesR(poseeIgual)}, posterior en ${milesR(poseeDespues)}`);
    const escala = ok.length ? total / ok.length : 1;
    L.push(`- Páginas sin texto útil (lo que iría a la IA si se autoriza; hoy no va nada): ${milesR(sinTextoPag)} en ${milesR(expSinTexto)} expedientes` + (escala > 1.0001 ? ` · proyectado a ${milesR(total)} expedientes: unas ${milesR(sinTextoPag * escala)}` : ''));
    if (E.precios && E.tokens && sinTextoPag) {
      const P = E.precios, T = E.tokens, pags = sinTextoPag * escala, pedidos = pags / 12;
      const usd = (sal, cache) => (pags * T.imagen * P.entrada + pags * sal * P.salida + pedidos * T.instrucciones * cache) / 1e6;
      L.push(`- Leerlas con ${P.nombre} costaría, como orden de magnitud: entre US$ ${(Math.round(usd(150, P.cache_lectura) * 100) / 100).toFixed(2).replace('.', ',')} y US$ ${(Math.round(usd(400, P.cache_escritura) * 100) / 100).toFixed(2).replace('.', ',')} (tope de imagen de cada página, de 150 a 400 de salida por página, en pedidos de unas 12 páginas)`);
    }
    const msE = ok.map(r => r.ms && r.ms.total).filter(x => x > 0);
    if (msE.length) {
      const med = medianaR(msE), prom = msE.reduce((a, b) => a + b, 0) / msE.length;
      L.push(`- Tiempo por expediente: mediana ${milesR(med)} ms · promedio ${milesR(prom)} ms · para ${milesR(total)} expedientes, con un proceso: unas ${(Math.round(prom * total / 36e5 * 10) / 10).toFixed(1).replace('.', ',')} h`);
    }
    return L;
  }

  return { leerExpediente, leerDocumentos, sinAbrir, planLectura, clasificarPagina, fechasEnTexto, coincidencias, conocidoDe, hayConocido,
    indiciosDe, fechaPropia, lineasResumen, yaLeido, baseDe, nombreTipo, esAporte, numeroEnLetras, normal, pedidoResto,
    VERSION_DOCS,
    TIPOS,
    TIPO,
    ROLES };
});
