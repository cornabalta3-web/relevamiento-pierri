(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PierriDisco = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION_REGLAS = 'disco-9';
  const SIGUEN_VALIENDO = Object.freeze({
    'disco-8': () => true,
    'disco-7': () => true,
    'disco-6': reg => !puedeSerEmplazado(reg) && !(reg.resolucion && !reg.resolucion.ordena),
    'disco-5': reg => !reg.resolucion && !puedeSerEmplazado(reg),
    'disco-4': reg => !reg.resolucion && !puedeSerEmplazado(reg),
  });
  const VIGENTE = typeof WeakMap === 'function' ? new WeakMap() : null;
  const vigente = reg => {
    if (!reg) return false;
    if (reg.v === VERSION_REGLAS) return true;
    if (!Object.prototype.hasOwnProperty.call(SIGUEN_VALIENDO, reg.v)) return false;
    const x = VIGENTE && typeof reg === 'object' ? VIGENTE.get(reg) : null;
    if (x && x.v === reg.v && x.pp === reg.pp && x.res === reg.resolucion && x.estado === reg.estado) return x.ok;
    const ok = !!SIGUEN_VALIENDO[reg.v](reg);
    if (VIGENTE && typeof reg === 'object') VIGENTE.set(reg, { v: reg.v, pp: reg.pp, res: reg.resolucion, estado: reg.estado, ok });
    return ok;
  };
  const EN_BLANCO_PROPORCION = 0.3;      // una página sin texto útil cuya imagen pesa menos que esto × la mediana del archivo
  const EN_BLANCO_MIN_PAGINAS = 4;       // con menos páginas con imagen, la mediana no dice nada
  const CON_TEXTO_PROPORCION = 0.9;      // CON_TEXTO: el 90 % o más de las páginas no vacías con texto útil
  const LIMITE_MS = 60000;               // un archivo que tarda más que esto queda «lento»
  const MINIMO_PARA_MOSTRAR = 50;        // máscaras de nombres y familias de programas: solo con 50 archivos o más

  const ahora = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const redondo = x => Math.round(x * 10) / 10;

  function aU8(b) {
    if (b == null) return new Uint8Array(0);
    if (b instanceof Uint8Array) return b;
    if (b instanceof ArrayBuffer) return new Uint8Array(b);
    if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    throw new Error('los bytes del archivo tienen que venir como Uint8Array o ArrayBuffer');
  }
  const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
  function aBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function deBase64(s) {
    const b = atob(s || ''), u8 = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u8[i] = b.charCodeAt(i);
    return u8;
  }
  async function huellaDe(bytes, digest) {
    const d = digest ? await digest(bytes) : await crypto.subtle.digest('SHA-1', bytes);
    return hex(d instanceof Uint8Array ? d : new Uint8Array(d)).slice(0, 16);
  }
  function versionPdf(u8) {
    const n = Math.min(u8.length, 1024);
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(u8[i]);
    const m = s.match(/%PDF-(\d\.\d)/);
    return m ? m[1] : (s.includes('%PDF-') ? '?' : null);
  }

  const FILTROS = [null, 'DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'FlateDecode', 'otro', 'sin filtro'];
  const COLORES = [null, 'gris', 'color'];
  const BPC = [null, 1, 2, 4, 8, 16];
  const FAMILIAS = [['ABBYY', /ABBYY|FineReader/i], ['Kofax', /Kofax|Kodak\s*Capture|Ascent\s*Capture/i],
    ['iText', /\biText/i], ['Adobe', /Adobe|Acrobat|Distiller/i]];
  function familiaDe(productor, creador) {
    for (const s of [productor, creador]) {
      if (!s || !String(s).trim()) continue;
      for (const [f, re] of FAMILIAS) if (re.test(s)) return f;
    }
    return (productor && String(productor).trim()) || (creador && String(creador).trim()) ? 'otro' : 'ninguno';
  }
  const conTexto = v => v != null && String(v).replace(/\0/g, '').trim() !== '';

  function filtroDe(L, f) {
    const nombres = (f instanceof L.PDFArray ? f.asArray() : [f]).filter(x => x instanceof L.PDFName).map(x => x.asString().replace(/^\//, ''));
    if (!nombres.length) return 7;
    for (let i = nombres.length - 1; i >= 0; i--) { const k = FILTROS.indexOf(nombres[i]); if (k >= 1 && k <= 4) return k; }
    return nombres.includes('FlateDecode') ? 5 : 6;
  }
  function colorDe(L, ctx, cs, prof) {
    if (prof > 4 || !cs) return 0;
    if (cs instanceof L.PDFRef) cs = ctx.lookup(cs);
    if (cs instanceof L.PDFName) {
      const n = cs.asString().replace(/^\//, '');
      return /^(DeviceGray|CalGray|G)$/.test(n) ? 1 : /^(DeviceRGB|DeviceCMYK|CalRGB|Lab|RGB|CMYK)$/.test(n) ? 2 : 0;
    }
    if (cs instanceof L.PDFArray && cs.size()) {
      const tipo = cs.get(0) instanceof L.PDFName ? cs.get(0).asString().replace(/^\//, '') : '';
      if (tipo === 'ICCBased') {
        const s = ctx.lookup(cs.get(1)), N = s && s.dict ? s.dict.lookup(L.PDFName.of('N')) : null;
        const n = N && N.asNumber ? N.asNumber() : 0;
        return n === 1 ? 1 : n >= 3 ? 2 : 0;
      }
      if (tipo === 'Indexed' || tipo === 'I') return colorDe(L, ctx, cs.get(1), prof + 1);
      if (tipo === 'Separation') return 1;   // una sola tinta
      return colorDe(L, ctx, cs.get(0), prof + 1);
    }
    return 0;
  }
  function datosImagen(L, ctx, obj) {
    const d = obj.dict, num = k => { const v = d.lookup(L.PDFName.of(k)); return v && typeof v.asNumber === 'function' ? v.asNumber() : null; };
    const mascara = d.lookup(L.PDFName.of('ImageMask'));
    const esMascara = !!(mascara && typeof mascara.asBoolean === 'function' && mascara.asBoolean());
    const filtro = filtroDe(L, d.lookup(L.PDFName.of('Filter')));
    let bpc = esMascara ? 1 : num('BitsPerComponent');
    if (bpc == null && (filtro === 3 || filtro === 4)) bpc = 1;   // JBIG2 y CCITT son siempre de un bit
    const color = esMascara || filtro === 3 || filtro === 4 ? 1 : colorDe(L, ctx, d.lookup(L.PDFName.of('ColorSpace')), 0);
    const bytes = typeof obj.getContentsSize === 'function' ? obj.getContentsSize() : (obj.contents ? obj.contents.length : (num('Length') || 0));
    return { ancho: num('Width') || 0, alto: num('Height') || 0, filtro, color, bpc, bytes };
  }
  function imagenesDe(L, ctx, recursos, vistos, prof, out) {
    if (!(recursos instanceof L.PDFDict) || prof > 3) return;
    let xo = recursos.lookup(L.PDFName.of('XObject'));
    if (!(xo instanceof L.PDFDict)) return;
    for (const [, valor] of xo.entries()) {
      if (valor instanceof L.PDFRef) { const k = valor.toString(); if (vistos.has(k)) continue; vistos.add(k); }
      const obj = valor instanceof L.PDFRef ? ctx.lookup(valor) : valor;
      if (!obj || !obj.dict) continue;
      const sub = obj.dict.lookup(L.PDFName.of('Subtype'));
      if (sub === L.PDFName.of('Image')) out.push(datosImagen(L, ctx, obj));
      else if (sub === L.PDFName.of('Form')) imagenesDe(L, ctx, obj.dict.lookup(L.PDFName.of('Resources')), vistos, prof + 1, out);
    }
  }
  async function perfilarPdf(bytes, deps) {
    const L = deps && deps.PDFLib;
    if (!L || !L.PDFDocument) throw new Error('perfilarPdf necesita pdf-lib (deps.PDFLib)');
    const u8 = aU8(bytes);
    const doc = await L.PDFDocument.load(u8, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false,
      parseSpeed: L.ParseSpeeds ? L.ParseSpeeds.Fastest : undefined });
    const ctx = doc.context, paginas = [];
    for (const pg of doc.getPages()) {
      let ancho = 0, alto = 0, rot = 0;
      try { const t = pg.getSize(); ancho = Math.abs(t.width); alto = Math.abs(t.height); } catch (e) { /* sin MediaBox */ }
      try { rot = ((Math.round((pg.getRotation().angle || 0) / 90) % 4) + 4) % 4; } catch (e) { rot = 0; }
      const imgs = [];
      try { imagenesDe(L, ctx, pg.node.Resources(), new Set(), 0, imgs); } catch (e) { /* recursos rotos: sin imágenes */ }
      let mayor = null;
      for (const im of imgs) if (!mayor || im.ancho * im.alto > mayor.ancho * mayor.alto || (im.ancho * im.alto === mayor.ancho * mayor.alto && im.bytes > mayor.bytes)) mayor = im;
      const ppp = mayor && ancho && alto && mayor.ancho && mayor.alto ? Math.round(72 * Math.sqrt((mayor.ancho * mayor.alto) / (ancho * alto))) : 0;
      paginas.push({ ancho: Math.round(ancho), alto: Math.round(alto), rotacion: rot * 90, imagenes: imgs.length,
        filtro: mayor ? FILTROS[mayor.filtro] : null, imgAncho: mayor ? mayor.ancho : 0, imgAlto: mayor ? mayor.alto : 0,
        imgBytes: mayor ? mayor.bytes : 0, ppp, color: mayor ? COLORES[mayor.color] : null, bpc: mayor ? mayor.bpc : null });
    }
    let productor = null, creador = null, con = { Title: false, Author: false, Subject: false };
    try {
      const info = ctx.lookup(ctx.trailerInfo.Info);
      if (info instanceof L.PDFDict) {
        const leer = k => { const v = info.lookup(L.PDFName.of(k)); return v && typeof v.decodeText === 'function' ? v.decodeText() : null; };
        productor = leer('Producer'); creador = leer('Creator');
        for (const k of Object.keys(con)) con[k] = conTexto(leer(k));
      }
    } catch (e) { /* metadatos rotos: como si no estuvieran */ }
    return { paginas, familia: familiaDe(productor, creador), con_titulo: con.Title, con_autor: con.Author, con_asunto: con.Subject,
      cifrado: !!doc.isEncrypted, version: versionPdf(u8) };
  }

  const BYTES_POR_PAGINA = 21;
  const CLASES = ['VACIA', 'TEXTO', 'IMAGEN', 'IMAGEN_OCR'];
  const LADOS = [null, 'frente', 'dorso'];
  const tope = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  function empaquetarPaginas(pags) {
    const u8 = new Uint8Array(pags.length * BYTES_POR_PAGINA), dv = new DataView(u8.buffer);
    pags.forEach((p, i) => {
      const o = i * BYTES_POR_PAGINA;
      dv.setUint16(o, tope(p.ancho, 65535), true); dv.setUint16(o + 2, tope(p.alto, 65535), true);
      u8[o + 4] = (tope(p.rotacion / 90, 3)) | (tope(p.calidad, 3) << 2) | (Math.max(0, CLASES.indexOf(p.clase)) << 4) | (p.enBlanco ? 64 : 0) | (p.sinPerfil ? 128 : 0);
      dv.setUint16(o + 5, tope(p.caracteres, 65535), true);
      u8[o + 7] = tope(p.imagenes, 255);
      const f = Math.max(0, FILTROS.indexOf(p.filtro)), c = Math.max(0, COLORES.indexOf(p.color)), b = Math.max(0, BPC.indexOf(p.bpc));
      u8[o + 8] = f | (c << 3) | (b << 5);
      dv.setUint16(o + 9, tope(p.imgAncho, 65535), true); dv.setUint16(o + 11, tope(p.imgAlto, 65535), true);
      dv.setUint32(o + 13, tope(p.imgBytes, 4294967295), true);
      dv.setUint16(o + 17, tope(p.ppp, 65535), true);
      const mk = tope(p.marcas, 255);
      u8[o + 19] = (mk & 127) | (p.error ? 128 : 0);
      u8[o + 20] = Math.max(0, LADOS.indexOf(p.lado || null)) | (p.primera ? 4 : 0) | (mk & MK.EMPLAZA ? 8 : 0);
    });
    return u8;
  }
  function desempaquetarPaginas(u8, bpp) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = [], paso = bpp || BYTES_POR_PAGINA;
    for (let o = 0; o + paso <= u8.length; o += paso) {
      const b4 = u8[o + 4], b8 = u8[o + 8];
      out.push({ ancho: dv.getUint16(o, true), alto: dv.getUint16(o + 2, true), rotacion: (b4 & 3) * 90, calidad: (b4 >> 2) & 3,
        clase: CLASES[(b4 >> 4) & 3], enBlanco: !!(b4 & 64), sinPerfil: !!(b4 & 128), caracteres: dv.getUint16(o + 5, true),
        imagenes: u8[o + 7], filtro: FILTROS[b8 & 7] || null, color: COLORES[(b8 >> 3) & 3] || null, bpc: BPC[(b8 >> 5) & 7] || null,
        imgAncho: dv.getUint16(o + 9, true), imgAlto: dv.getUint16(o + 11, true), imgBytes: dv.getUint32(o + 13, true),
        ppp: dv.getUint16(o + 17, true), marcas: (u8[o + 19] & 127) | (paso > 20 && u8[o + 20] & 8 ? MK.EMPLAZA : 0), error: !!(u8[o + 19] & 128),
        lado: paso > 20 ? LADOS[u8[o + 20] & 3] || null : null, primera: paso > 20 ? !!(u8[o + 20] & 4) : false });
    }
    return out;
  }
  const paginasDe = reg => (reg && reg.pp ? desempaquetarPaginas(deBase64(reg.pp), /^disco-[123]$/.test(String(reg.v)) ? 20 : BYTES_POR_PAGINA) : []);
  const yaMirado = (reg, archivo) => !!(reg && archivo && vigente(reg) && reg.estado !== 'falla'
    && (archivo.firma != null ? reg.firma === archivo.firma
      : reg.tamano === archivo.tamano && (reg.fechaMod == null ? archivo.fechaMod == null : reg.fechaMod === archivo.fechaMod)));
  const conContenido = p => (p.clase !== 'VACIA' || p.sinPerfil) && !p.enBlanco;

  const MK = Object.freeze({ INICIO: 1, DISPOSITIVA: 2, FIN: 4, ORDENA: 8, CEDULA: 16, DDJJ: 32, EMPLAZA: 128 });
  const NO_ES_DDJJ = MK.INICIO | MK.DISPOSITIVA | MK.ORDENA | MK.CEDULA;
  const BLOQUE_MAX_PAGINAS = 10;
  function paginaDdjj(marcas, rangos) {
    const n = marcas.length, fuera = new Uint8Array(n);
    const tapar = (a, b) => { for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) fuera[i] = 1; };
    for (const [a, b] of rangos || []) tapar(a, b);
    for (let p = 0; p < n; p++) {
      if (!(marcas[p] & MK.INICIO)) continue;
      for (let q = p; q < n && q - p < BLOQUE_MAX_PAGINAS; q++) {
        if (q > p && (marcas[q] & (MK.INICIO | MK.CEDULA))) break;
        if (marcas[q] & (MK.DISPOSITIVA | MK.FIN)) { tapar(p, q); break; }
      }
    }
    for (let p = 0; p < n / 3; p++) if ((marcas[p] & MK.DDJJ) && !(marcas[p] & NO_ES_DDJJ) && !fuera[p]) return p;
    return -1;
  }
  const rangosDe = reg => (reg && reg.resolucion ? [[reg.resolucion.desde, reg.resolucion.hasta]] : []).concat(((reg && reg.cedulas) || []).map(c => [c[0], c[1]]));
  function ddjjEnPaginas(pags, rangos) {
    const pd = paginaDdjj(pags.map(p => p.marcas || 0), rangos);
    if (pd < 0) return null;
    let k = 0;
    for (let i = 0; i <= pd; i++) if (conContenido(pags[i])) k++;
    return { pagina: pd, k };
  }
  const ddjjDe = reg => (reg && reg.estado === 'ok' ? ddjjEnPaginas(paginasDe(reg), rangosDe(reg)) : null);
  const PRIMERAS_MAX = 12;

  const RE_EXP_TEXTO = /Exp(?:ediente|te)\.?\s*(?:N\s*[°ºo*“"'”:.]*)?\s*(\d{3,4})\s*-\s*(\d{4,7})\s*\/\s*(\d{4})/i;
  const RE_EXP_GUION_BAJO = /(?<!\d)(\d{3,4})_(\d{5,7})_((?:19|20)\d{2})(?!\d)/;
  const RE_EXP_NOMBRE = /(?<!\d)(\d{3,4})\s*-+\s*(\d{4,7})\s*[-/*]+\s*((?:19|20)\d{2})(?!\d)/;
  const RE_EXP_DIGITAL = /\b[A-Za-z]{2,5}\d{2}-\d{9}-\d{3}\b/;
  function expedienteDeNombre(S, nombre) {
    const s = String(nombre || ''), canon = S && S.canonExpediente ? S.canonExpediente : canonListado;
    const m = s.match(RE_EXP_NOMBRE) || s.match(RE_EXP_GUION_BAJO);
    if (m) return canon(`${m[1]}-${m[2]}/${m[3]}`);
    const dig = s.match(RE_EXP_DIGITAL);
    return dig ? canon(dig[0]) : null;
  }
  function expedienteDeRuta(S, ruta) {
    const carpetas = String(ruta || '').replace(/\\/g, '/').split('/').slice(0, -1).reverse();
    for (const c of carpetas) { const e = expedienteDeNombre(S, c); if (e) return e; }
    return null;
  }

  const RE_PREFIJO = /^(\d{1,5})_(?!\d+_)/;
  const RE_CARA = /(?:^|[_\s-])(Frente|Dorso)[A-Za-z]*?(?:\s*-\s*(\d+))?(?:\s*-\s*(\d+))?[\s\d-]*\.pdf$/i;
  const nombreDe = ruta => String(ruta || '').replace(/\\/g, '/').split('/').pop();
  const carpetaDe = ruta => { const p = String(ruta || '').replace(/\\/g, '/').split('/'); p.pop(); return p.join('/'); };
  function caraDe(nombre) {
    const m = nombreDe(nombre).match(RE_CARA);
    if (!m) return { lado: null, hoja: null, segundo: null };
    return { lado: /^f/i.test(m[1]) ? 'frente' : 'dorso', hoja: m[2] != null ? Number(m[2]) : null, segundo: m[3] != null ? Number(m[3]) : null };
  }
  function esArchivoDeCarpeta(nombre) {
    const n = nombreDe(nombre);
    return /\.pdf$/i.test(n) && (RE_PREFIJO.test(n) || /^(Frente|Dorso)/i.test(n));
  }
  function clavePagina(nombre) {
    const n = nombreDe(nombre), p = n.match(RE_PREFIJO);
    if (p) return [0, Number(p[1]), 0, 0];
    const c = caraDe(n);
    if (c.lado) return [1, c.hoja == null ? -1 : c.hoja, c.lado === 'frente' ? 0 : 1, c.segundo == null ? -1 : c.segundo];
    return [2, 0, 0, 0];
  }
  function compararPaginas(a, b) {
    const x = clavePagina(a), y = clavePagina(b);
    for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return compararRutas(nombreDe(a), nombreDe(b));
  }
  const ordenarPaginas = nombres => (nombres || []).slice().sort(compararPaginas);
  const firmaCarpeta = nombres => `${(nombres || []).length}:${fnv1a(ordenarPaginas(nombres).join('\n')).toString(36)}`;
  function unidadesDe(archivos) {
    const carpetas = new Map(), sueltos = [], otros = [];
    for (const a of archivos || []) {
      const ruta = String(a.ruta).replace(/\\/g, '/');
      if (!/\.pdf$/i.test(ruta)) { otros.push(a); continue; }
      if (!esArchivoDeCarpeta(ruta)) { sueltos.push({ ruta: a.ruta, carpeta: false, archivos: [a] }); continue; }
      const c = carpetaDe(ruta) || '.';
      if (!carpetas.has(c)) carpetas.set(c, []);
      carpetas.get(c).push(a);
    }
    const unidades = sueltos;
    for (const [ruta, lista] of carpetas) unidades.push({ ruta, carpeta: true, archivos: lista.slice().sort((x, y) => compararPaginas(x.ruta, y.ruta)) });
    unidades.sort((a, b) => compararRutas(a.ruta, b.ruta));
    return { unidades, otros };
  }

  function infoPaginas(rutas, sumarA) {
    const x = sumarA || { archivos: 0, mascaras: [], frentes: 0, dorsos: 0, sin_cara: 0, con_prefijo: 0 };
    const mascaras = new Map(x.mascaras);
    for (const r of rutas || []) {
      const m = mascaraNombre(r);
      mascaras.set(m, (mascaras.get(m) || 0) + 1);
      const c = caraDe(r).lado;
      if (c === 'frente') x.frentes++; else if (c === 'dorso') x.dorsos++; else x.sin_cara++;
      if (RE_PREFIJO.test(nombreDe(r))) x.con_prefijo++;
      x.archivos++;
    }
    x.mascaras = [...mascaras];
    return x;
  }

  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const MESES3 = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
  function partesFecha(f) {
    const s = String(f || '').trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return [Number(m[3]), Number(m[2]), Number(m[1])];
    m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }
  function fechaEnTexto(texto, fecha) {
    const p = partesFecha(fecha); if (!p) return false;
    const [d, m, a] = p, dd = `0?${d}`, mm = `0?${m}`;
    const mes = MESES[m - 1], mes3 = MESES3[m - 1];
    if (!mes) return false;
    const res = [new RegExp(`(?<!\\d)${dd}\\s*[\\/\\-.]\\s*${mm}\\s*[\\/\\-.]\\s*${a}(?!\\d)`),
      new RegExp(`(?<!\\d)${dd}\\s*(?:de\\s+)?${mes3}[A-ZÁÉÍÓÚa-záéíóú]*\\.?\\s*(?:de\\s+|del\\s+)?(?:a[nñ]o\\s+)?${a}(?!\\d)`, 'i'),
      new RegExp(`(?<!\\d)${dd}\\s+de\\s+${mes}\\s+(?:de|del)\\s+(?:a[nñ]o\\s+)?${a}(?!\\d)`, 'i')];
    return res.some(re => re.test(texto));
  }
  const numeroRes = v => { const m = String(v == null ? '' : v).match(/\d+/); return m ? m[0].replace(/^0+(?=\d)/, '') : null; };
  function numeroEnTexto(texto, numero, leido) {
    const n = numeroRes(numero); if (!n) return false;
    if (numeroRes(leido) === n) return true;
    return new RegExp(`RESOLUCI[OÓ]N[^\\d]{0,20}?0*${n}(?!\\d)`, 'i').test(texto);
  }

  function diagnosticarPdf(entrada, deps) {
    return diagnosticar({ carpeta: false, ruta: entrada.ruta || entrada.nombre, nombre: entrada.nombre, archivos: [entrada] }, deps);
  }
  function diagnosticarCarpeta(entrada, deps) {
    return diagnosticar({ carpeta: true, ruta: entrada.ruta, firma: entrada.firma, archivos: entrada.archivos || [] }, deps);
  }
  class ErrorDeLectura extends Error {}

  async function mirarArchivo(bytes, d, t0, limite) {
    const T = d.T, x = { estado: null, ms: {} };
    if (!bytes.length) { x.estado = 'vacio'; return x; }
    x.version_pdf = versionPdf(bytes);
    if (!x.version_pdf) { x.estado = 'no_pdf'; return x; }
    let t = ahora();
    let perfil = null;
    try { perfil = d.PDFLib ? await perfilarPdf(bytes, d) : null; } catch (e) { x.perfil_error = nombreError(e); }
    x.ms.imagenes = Math.round(ahora() - t);
    t = ahora();
    let doc;
    try {
      doc = await d.pdfjsLib.getDocument(Object.assign({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0,
        stopAtErrors: false }, d.opcionesPdfjs || {})).promise;
    } catch (e) {
      x.ms.abrir = Math.round(ahora() - t);
      x.error = nombreError(e);
      if (perfil) x.paginas = perfil.paginas.length;
      x.estado = e && e.name === 'PasswordException' ? 'con_contrasena' : e && e.name === 'Error' ? 'falla' : 'danado';
      return x;
    }
    x.ms.abrir = Math.round(ahora() - t);
    try {
      const n = doc.numPages;
      x.paginas = n;
      if (!n) { x.estado = 'vacio'; return x; }
      if (perfil && !perfil.cifrado) x.meta = { productor: perfil.familia, con_titulo: perfil.con_titulo, con_autor: perfil.con_autor, con_asunto: perfil.con_asunto };
      else {
        try {
          const info = ((await doc.getMetadata()) || {}).info || {};
          x.meta = { productor: familiaDe(info.Producer, info.Creator), con_titulo: conTexto(info.Title), con_autor: conTexto(info.Author), con_asunto: conTexto(info.Subject) };
        } catch (e) { x.meta = { productor: 'ninguno' }; }
      }
      const usarPerfil = perfil && perfil.paginas.length === n;
      if (perfil && !usarPerfil) x.perfil_error = 'otra_cantidad_de_paginas';
      t = ahora();
      const pags = [], paginas = [];
      let errores = 0;
      for (let i = 0; i < n; i++) {
        let texto = '', vista = null, error = false;
        try {
          const pg = await doc.getPage(i + 1);
          vista = { ancho: Math.abs(pg.view[2] - pg.view[0]), alto: Math.abs(pg.view[3] - pg.view[1]), rotacion: ((pg.rotate % 360) + 360) % 360 };
          texto = T.textoDeItems((await pg.getTextContent()).items);
          pg.cleanup();
        } catch (e) { error = true; errores++; }
        pags.push(texto);
        const pf = usarPerfil ? perfil.paginas[i] : null;
        const calidad = T.calidadTexto(texto);
        const base = pf || Object.assign({ imagenes: 0, filtro: null, imgAncho: 0, imgAlto: 0, imgBytes: 0, ppp: 0, color: null, bpc: null }, vista || {});
        const conImagen = base.imagenes > 0;
        paginas.push(Object.assign({}, base, { calidad, caracteres: texto.length, error, sinPerfil: !pf,
          clase: conImagen ? (calidad ? 'IMAGEN_OCR' : 'IMAGEN') : (calidad ? 'TEXTO' : 'VACIA'), enBlanco: false, marcas: 0 }));
        if (ahora() - t0 > limite) { x.ms.texto = Math.round(ahora() - t); x.paginas_leidas = i + 1; x.estado = 'lento'; return x; }
      }
      x.ms.texto = Math.round(ahora() - t);
      if (errores) x.paginas_error = errores;
      if (errores === n) { x.estado = 'danado'; return x; }
      x.estado = 'ok'; x.textos = pags; x.objs = paginas;
      return x;
    } finally {
      try { await doc.destroy(); } catch (e) { /* ya estaba cerrado */ }
    }
  }

  const ESTADOS_ARCHIVO = ['danado', 'con_contrasena', 'vacio', 'no_pdf'];
  async function diagnosticar(u, deps) {
    const d = deps || {}, T = d.T, X = d.X, S = d.S;
    if (!T || !X || !S || !d.pdfjsLib) throw new Error('diagnosticarPdf necesita pdf.js (pdfjsLib) y las reglas (T, X y S)');
    const t0 = ahora(), limite = d.limiteMs != null ? d.limiteMs : LIMITE_MS, ms = {};
    const carpeta = u.carpeta, lista = u.archivos, uno = lista[0] || {};
    const ruta = String(u.ruta || '').replace(/\\/g, '/');
    const nombre = carpeta ? nombreDe(ruta) : (u.nombre || nombreDe(ruta));
    const suma = (k, v) => { if (v != null) ms[k] = (ms[k] || 0) + v; };
    const reg = { v: VERSION_REGLAS, ruta, nombre, tamano: carpeta ? 0 : null, fechaMod: null, huella: null, estado: null, ms,
      expediente: null, exp_de: null };
    if (carpeta) Object.assign(reg, { carpeta: true, firma: u.firma != null ? u.firma : firmaCarpeta(lista.map(a => a.nombre || nombreDe(a.ruta))), archivos: lista.length });
    else { reg.tamano = uno.tamano != null ? uno.tamano : null; reg.fechaMod = uno.fechaMod != null ? uno.fechaMod : null; }
    if (!carpeta && uno.msLeer != null) ms.leer = Math.round(uno.msLeer);
    if (!carpeta && uno.msLeer != null && Number.isFinite(uno.leerDesde)) ms.desde = Math.round(uno.leerDesde);
    const fin = estado => {
      reg.estado = estado;
      for (const k of Object.keys(ms)) ms[k] = Math.round(ms[k]);
      ms.total = Math.round(ahora() - t0 + (carpeta ? 0 : ms.leer || 0));
      return reg;
    };
    try {
      const nUno = uno.nombre || nombreDe(uno.ruta || ruta);
      let deNombre, deRuta;
      if (carpeta) { deRuta = expedienteDeRuta(S, ruta + '/x'); deNombre = deRuta ? null : expedienteDeNombre(S, nUno); }
      else { deNombre = expedienteDeNombre(S, nombre); deRuta = deNombre ? null : expedienteDeRuta(S, ruta); }
      let deListado = null;
      if (!deNombre && !deRuta && typeof d.listado === 'function') {
        deListado = S.canonExpediente(d.listado(nombre, ruta)) || (carpeta ? S.canonExpediente(d.listado(nUno, uno.ruta || ruta + '/' + nUno)) : null);
      }
      if (deNombre) { reg.expediente = deNombre; reg.exp_de = 'nombre'; }
      else if (deRuta) { reg.expediente = deRuta; reg.exp_de = 'ruta'; }
      else if (deListado) { reg.expediente = deListado; reg.exp_de = 'listado'; }

      const textos = [], objs = [], huellas = [], mal = {};
      let primero = null, errores = 0, perfilError = null, xUno = null;
      for (const a of lista) {
        const tf = ahora();
        let bytes, msLeer = a.msLeer, desde = a.leerDesde;
        if (a.bytes != null) { bytes = aU8(a.bytes); if (!carpeta && reg.tamano == null) reg.tamano = bytes.length; }
        else {
          let l;
          try { l = await a.leer(); } catch (e) { throw Object.assign(new ErrorDeLectura('lectura'), { causa: e }); }
          bytes = aU8(l.bytes); msLeer = l.msLeer; desde = l.leerDesde;
          if (l.tamano != null) a.tamano = l.tamano;
          if (l.fechaMod != null) a.fechaMod = l.fechaMod;
        }
        if (carpeta) {
          reg.tamano += a.tamano != null ? a.tamano : bytes.length;
          if (a.fechaMod != null && (reg.fechaMod == null || a.fechaMod > reg.fechaMod)) reg.fechaMod = a.fechaMod;
          suma('leer', msLeer);
          if (ms.desde == null && msLeer != null && Number.isFinite(desde)) ms.desde = Math.round(desde);
        }
        let t = ahora();
        const h = await huellaDe(bytes, d.digest);
        suma('huella', ahora() - t);
        if (bytes.length) huellas.push(h);
        const x = await mirarArchivo(bytes, d, carpeta ? tf : t0, limite);
        bytes = null;
        for (const k of ['imagenes', 'abrir', 'texto']) suma(k, x.ms[k]);
        if (!carpeta) {
          xUno = x; reg.huella = h;
          if (x.estado === 'ok') for (let i = 0; i < x.textos.length; i++) { textos.push(x.textos[i]); objs.push(Object.assign(x.objs[i], { lado: null, primera: i === 0 })); }
          break;
        }
        if (x.estado === 'ok' && x.perfil_error && !perfilError) perfilError = x.perfil_error;
        if (x.estado === 'lento' || x.estado === 'falla') {
          if (x.error) reg.error = x.error;
          if (x.estado === 'lento') reg.paginas_leidas = objs.length + (x.paginas_leidas || 0);
          reg.paginas = objs.length;
          completar(reg, d, S);
          return fin(x.estado);
        }
        if (x.estado !== 'ok') { mal[x.estado] = (mal[x.estado] || 0) + 1; continue; }
        if (!primero) primero = x;
        const cara = caraDe(a.nombre || a.ruta);
        x.objs.forEach((p, i) => { p.lado = cara.lado; p.primera = i === 0; });
        for (let i = 0; i < x.textos.length; i++) { textos.push(x.textos[i]); objs.push(x.objs[i]); }
        if (x.paginas_error) errores += x.paginas_error;
      }

      if (!carpeta) {
        const x = xUno;
        if (x.version_pdf !== undefined) reg.version_pdf = x.version_pdf;
        if (x.perfil_error) reg.perfil_error = x.perfil_error;
        if (x.estado !== 'ok') {
          if (x.error) reg.error = x.error;
          if (x.paginas != null) reg.paginas = x.paginas;
          if (x.meta) Object.assign(reg, x.meta);
          if (x.paginas_leidas != null) reg.paginas_leidas = x.paginas_leidas;
          if (x.paginas_error) reg.paginas_error = x.paginas_error;
          completar(reg, d, S);
          return fin(x.estado);
        }
        reg.paginas = x.paginas;
        Object.assign(reg, x.meta);
        if (x.paginas_error) reg.paginas_error = x.paginas_error;
      } else {
        const malas = Object.keys(mal);
        if (malas.length) reg.archivos_mal = mal;
        if (perfilError) reg.perfil_error = perfilError;
        if (errores) reg.paginas_error = errores;
        reg.huella = huellas.length ? await huellaDe(new TextEncoder().encode(huellas.join('\n')), d.digest) : null;
        if (!primero) {
          reg.paginas = 0;
          completar(reg, d, S);
          return fin(!lista.length ? 'vacio' : malas.length === 1 ? malas[0] : 'danado');
        }
        reg.version_pdf = primero.version_pdf;
        Object.assign(reg, primero.meta);
        reg.paginas = objs.length;
        if (errores === objs.length) { completar(reg, d, S); return fin('danado'); }
      }
      marcarEnBlanco(objs);
      const pTexto = textos.slice(0, 3).findIndex(x => T.calidadTexto(x) > 0);
      const mTexto = pTexto >= 0 ? textos[pTexto].match(RE_EXP_TEXTO) : null;
      const deTexto = mTexto ? S.canonExpediente(`${mTexto[1]}-${mTexto[2]}/${mTexto[3]}`) : null;
      if (!reg.expediente && deTexto) { reg.expediente = deTexto; reg.exp_de = 'texto'; }
      else if (reg.expediente && deTexto && deTexto !== reg.expediente) reg.exp_texto_distinto = true;
      completar(reg, d, S);
      ubicar(reg, textos, objs, d);
      ddjjAlMirar(reg, textos, objs, X);   // la declaración jurada, leída por texto (lo declarado)
      textos.length = 0;   // el texto no sale de acá
      reg.clase = claseArchivo(objs);
      reg.pp = aBase64(empaquetarPaginas(objs));
      return fin('ok');
    } catch (e) {
      if (e instanceof ErrorDeLectura) throw e.causa;
      reg.error = nombreError(e);
      return fin('falla');
    }
  }
  const nombreError = e => { const n = String((e && e.name) || 'Error'); return /^[A-Za-z]{1,40}$/.test(n) ? n : 'Error'; };
  function completar(reg, d, S) {
    if (typeof d.planilla === 'function') {
      const f = reg.expediente ? d.planilla(reg.expediente) : null;
      reg.planilla = f ? { grupo: f.grupo || null, borde: !!f.borde, sin_fecha: !!f.sin_fecha } : null;
    }
    if (typeof d.listado === 'function') reg.en_listado = reg.exp_de === 'listado' || !!(reg.expediente && d.listado.tiene && d.listado.tiene(reg.expediente));
    reg.en_muestra = reg.expediente ? S.enMuestra(reg.expediente) : false;
    return true;
  }
  function marcarEnBlanco(paginas) {
    const medibles = paginas.filter(p => p.imagenes && !p.sinPerfil), frentes = medibles.filter(p => p.lado === 'frente');
    const pesos = (frentes.length >= EN_BLANCO_MIN_PAGINAS ? frentes : medibles).map(p => p.imgBytes).sort((a, b) => a - b);
    if (pesos.length < EN_BLANCO_MIN_PAGINAS) return;
    const mediana = pesos[Math.floor(pesos.length / 2)];
    for (const p of paginas) if (p.imagenes && !p.sinPerfil && p.calidad < 2 && p.imgBytes < EN_BLANCO_PROPORCION * mediana) p.enBlanco = true;
  }
  function claseArchivo(paginas) {
    const llenas = paginas.filter(conContenido), utiles = llenas.filter(p => p.calidad === 2).length;
    if (!llenas.length || !utiles) return 'SIN_TEXTO';
    return utiles / llenas.length >= CON_TEXTO_PROPORCION ? 'CON_TEXTO' : 'PARCIAL';
  }
  function ubicar(reg, pags, paginas, d) {
    const T = d.T, X = d.X, S = d.S, M = T.MARCAS, n = pags.length;
    if (!paginas.some(p => p.calidad === 2)) return;
    const corte = T.cortarTomo(pags, reg.expediente, { modo: 'expediente' });
    corte.marcas.forEach((m, i) => { paginas[i].marcas = m; });
    const llenas = paginas.map(conContenido);
    const contar = (desde, hasta) => { let c = 0; for (let i = desde; i < hasta; i++) if (llenas[i]) c++; return c; };
    let u = null;
    for (const x of corte.unidades) if (!u || (x.ordena && !u.ordena) || (x.ordena === u.ordena && x.desde > u.desde)) u = x;
    if (u) {
      const texto = pags.slice(u.desde, u.hasta + 1).join(' ');
      const lect = X.extraerDeTexto(texto, null);
      const r = leerResolucion({ desde: u.desde, hasta: u.hasta, ordena: !!u.ordena, fin: contar(u.hasta + 1, n), k: contar(u.desde, n) }, lect, pags, reg, X, S);
      if (corte.unidades.length > 1) r.candidatas = corte.unidades.length;
      if (u.dudosa) r.dudosa = true;
      const f = typeof d.planilla === 'function' && reg.expediente ? d.planilla(reg.expediente) : null;
      if (f && (f.numero_res || f.fecha_res)) {
        r.coincide_numero = f.numero_res ? numeroEnTexto(texto, f.numero_res, lect.extraido.resolucion && lect.extraido.resolucion.numero) : null;
        const leida = sinCeros(lect.extraido.resolucion && lect.extraido.resolucion.fecha);
        r.coincide_fecha = f.fecha_res ? fechaEnTexto(texto, f.fecha_res) || (!!leida && leida === sinCeros(f.fecha_res)) : null;
        r.coincide = !!(r.coincide_numero || r.coincide_fecha);
      }
      reg.resolucion = r;
    }
    if (corte.tramite.length) reg.tramite = corte.tramite.length;
    if (corte.cedulas.length) reg.cedulas = corte.cedulas.map(c => [c.desde, c.hasta, c.transcribe ? 1 : 0]);
    const docs = corte.marcas.filter(m => m & M.DOC_FECHA).length;
    if (docs) reg.doc_fecha = docs;
  }
  function leerResolucion(r, lect, pags, reg, X, S) {
    const expLeido = lect.extraido.expediente && S ? S.canonExpediente(lect.extraido.expediente) : null;
    for (const k of ['posesion', 'dominio', 'exp_distinto', 'ref_posterior', 'dominio_falla']) delete r[k];
    r.lectura = lect.suficiente && !(expLeido && reg.expediente && expLeido !== reg.expediente) ? 'completa' : 'incompleta';
    r.tipo = tipoCorto(lect.extraido.tipo_documento); r.con_fecha = fechaLeida(lect.extraido.posesion);
    if (hEvaluable(r)) {
      r.posesion = posesionLeida(lect.extraido.posesion, pags, r.desde, r.hasta, X);
      const fr = lect.extraido.resolucion && lect.extraido.resolucion.fecha, ref = lect.extraido.posesion && lect.extraido.posesion.fecha_referencia;
      if (fechaValida(fr) && fechaValida(ref) && ref > fr) r.ref_posterior = true;
    }
    if (r.lectura === 'completa') r.dominio = dominioLeido(lect.extraido.dominio, pags, r.desde, r.hasta);
    if (expLeido && reg.expediente && expLeido !== reg.expediente) r.exp_distinto = true;
    r.releida = VERSION_REGLAS;
    return r;
  }
  const tipoCorto = t => (t ? String(t).replace(/^RESOLUCION_/, '').replace(/^CEDULA_NOTIFICACION$/, 'CEDULA') : null);
  const fechaValida = f => /^\d{4}-\d{2}-\d{2}$/.test(String(f || '')) && !Number.isNaN(Date.parse(f));
  const fechaLeida = pos => !!pos && (fechaValida(pos.fecha_inicio_declarada) || (fechaValida(pos.fecha_referencia) && Number(pos.antiguedad_anios) > 0));
  const CAMPOS_POSESION = ['fecha_inicio_declarada', 'fecha_referencia', 'antiguedad_anios', 'antiguedad_meses'];
  const datosPosesion = pos => { const o = {}; for (const k of CAMPOS_POSESION) if (pos && pos[k] != null && pos[k] !== '') o[k] = pos[k]; return o; };
  const clavePosesion = o => CAMPOS_POSESION.map(k => (o[k] == null ? '' : String(o[k]))).join('|');
  function posesionLeida(pos, pags, desde, hasta, X) {
    const o = datosPosesion(pos), clave = clavePosesion(o);
    for (let i = hasta; i >= desde; i--) if (clavePosesion(datosPosesion(X.extraerDeTexto(pags[i], null).extraido.posesion)) === clave) { o.pagina = i; break; }
    return o;
  }
  const unicos = a => Array.from(new Set(a));
  const cuentaLinda = c => { const d = String(c || '').replace(/\D/g, ''); return d.length === 12 ? `${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4, 11)}/${d.slice(11)}` : d || null; };
  const AFECTACIONES = ['total', 'parcial'];
  function dominioLeido(dom, pags, desde, hasta) {
    const af = ((dom && dom.afectados) || []).filter(a => a && (a.matricula || a.cuenta));
    const matriculas = unicos(af.map(a => String(a.matricula || '').replace(/\D/g, '')).filter(Boolean));
    const cuentas = unicos(af.map(a => cuentaLinda(a.cuenta)).filter(Boolean));
    const titulares = unicos(af.map(a => String(a.titular_registral || '').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean));
    const afectacion = af.length && AFECTACIONES.includes(af[0].afectacion) ? af[0].afectacion : null;
    if (!matriculas.length && !cuentas.length && !titulares.length && !afectacion) return null;
    const buscar = matriculas.length ? new RegExp(`(?<!\\d)${matriculas[0]}(?!\\d)`) : null, cta = !buscar && cuentas.length ? cuentas[0].replace(/\D/g, '') : null;
    let pagina = null;
    for (let i = desde; i <= hasta && pagina == null; i++) {
      const t = String(pags[i] || '');
      if (buscar ? buscar.test(t) : cta && t.replace(/\D/g, '').includes(cta)) pagina = i;
    }
    return { matriculas, cuentas, titulares, afectacion, pagina };
  }
  const faltaDominio = reg => !!(reg && reg.estado === 'ok' && reg.v !== VERSION_REGLAS && vigente(reg) && reg.resolucion
    && reg.resolucion.releida !== VERSION_REGLAS);
  function planDominio(reg) {
    const r = reg && reg.resolucion, paginas = paginasDe(reg);
    if (!r) return { necesarias: [], archivos: [], todos: false };
    const necesarias = [];
    for (let i = r.desde; i <= r.hasta && i < paginas.length; i++) necesarias.push(i);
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
  async function completarDominio(e, deps) {
    const reg = e.registro, r = reg.resolucion, t0 = ahora(), X = deps.X;
    const plan = e.plan || planDominio(reg), necesarias = new Set(plan.necesarias), textos = [];
    let falla = null, offset = 0;
    for (const a of e.archivos || []) {
      const l = await a.leer();
      let doc = null;
      try {
        const bytes = l.bytes instanceof Uint8Array ? l.bytes : new Uint8Array(l.bytes);
        if (bytes.length) doc = await deps.pdfjsLib.getDocument(Object.assign({ data: bytes, isEvalSupported: false, verbosity: 0, stopAtErrors: false }, deps.opcionesPdfjs || {})).promise;
      } catch (err) { doc = null; if (!plan.todos) falla = 'abrir'; }
      try {
        const leer = async (k, i) => { try { const pg = await doc.getPage(k + 1); try { textos[i] = deps.T.textoDeItems((await pg.getTextContent()).items); } finally { pg.cleanup(); } } catch (x) { textos[i] = ''; } };
        if (plan.todos) { const np = doc ? doc.numPages : 0; for (let k = 0; k < np; k++) if (necesarias.has(offset + k)) await leer(k, offset + k); offset += np; }
        else if (doc) for (const k of a.locales || []) await leer(k, a.desde + k);
      } finally { if (doc) { try { await doc.destroy(); } catch (x) { /* ya cerrado */ } } }
    }
    if (!falla && plan.todos && offset !== (reg.paginas || 0)) falla = 'distinto';
    let res = null;
    if (!falla) {
      const texto = textos.slice(r.desde, r.hasta + 1).join(' ');
      const lect = X.extraerDeTexto(texto, null), exp = lect.extraido.expediente && deps.S ? deps.S.canonExpediente(lect.extraido.expediente) : null;
      if ((exp && reg.expediente && exp !== reg.expediente) || (r.lectura === 'completa' && !lect.suficiente && (!lect.extraido.tipo_documento || tipoCorto(lect.extraido.tipo_documento) === r.tipo))) falla = 'distinto';
      else {
        res = leerResolucion(Object.assign({}, r), lect, textos, reg, X, deps.S);
        if (deps.X.ordenaInscripcion) res.ordena = !!r.ordena || deps.X.ordenaInscripcion(texto);
      }
    }
    textos.length = 0;   // el texto no sale de acá
    if (!res) res = Object.assign({}, r, { dominio: r.dominio === undefined ? null : r.dominio, dominio_falla: falla, releida: VERSION_REGLAS });
    return Object.assign({}, reg, { resolucion: res, ms: Object.assign({}, reg.ms, { dominio: Math.round(ahora() - t0) }) });
  }
  const sinDominio = (reg, falla) => Object.assign({}, reg, { resolucion: Object.assign({}, reg.resolucion,
    { dominio: reg.resolucion.dominio === undefined ? null : reg.resolucion.dominio, dominio_falla: falla },
    falla === 'lectura' ? {} : { releida: VERSION_REGLAS }) });
  function dominiosDe(registros) {
    const mapa = new Map();
    for (const r of registros || []) {
      if (!r || r.estado !== 'ok' || !r.expediente) continue;
      if (!mapa.has(r.expediente)) mapa.set(r.expediente, []);
      mapa.get(r.expediente).push(r);
    }
    const out = [];
    for (const [expediente, lista] of mapa) {
      const ok = lista.slice().sort((a, b) => compararRutas(a.ruta, b.ruta)), i = elegirResolucion(ok);
      const res = i >= 0 ? ok[i].resolucion : null, dom = res && res.dominio;
      if (!dom) continue;
      const antes = ok.slice(0, i).reduce((s, r) => s + (r.paginas || 0), 0);
      out.push({ expediente, ruta: ok[i].ruta, matriculas: dom.matriculas || [], cuentas: dom.cuentas || [], titulares: dom.titulares || [],
        afectacion: dom.afectacion || null, pagina: dom.pagina != null ? dom.pagina : null, global: dom.pagina != null ? antes + dom.pagina : null,
        desde: antes + res.desde, hasta: antes + res.hasta });
    }
    return out;
  }
  function lineasDominio(grupos) {
    const leidas = grupos.filter(g => g.resolucion && g.resolucion.lectura === 'completa');
    const con = leidas.filter(g => g.resolucion.dominio !== undefined && !(g.resolucion.dominio === null && g.resolucion.dominio_falla));
    const doms = con.map(g => g.resolucion.dominio).filter(Boolean), cuantas = f => doms.filter(f).length;
    const falta = leidas.filter(g => g.resolucion.dominio === undefined).length, fallas = leidas.filter(g => g.resolucion.dominio === null && g.resolucion.dominio_falla).length;
    const out = [`- Resoluciones leídas enteras por texto: ${miles(leidas.length)} · con el dominio leído: ${miles(con.length)}`
      + (falta ? ` · todavía sin leer (miradas con las reglas anteriores: «Seguir» vuelve a abrir solo las páginas de la resolución): ${miles(falta)}` : '')
      + (fallas ? ` · no se pudieron volver a abrir: ${miles(fallas)}` : '')];
    out.push(`- Con matrícula: ${miles(cuantas(d => d.matriculas.length))} (con más de una: ${miles(cuantas(d => d.matriculas.length > 1))}) · con cuenta: ${miles(cuantas(d => d.cuentas.length))}`
      + ` · con titular registral: ${miles(cuantas(d => d.titulares.length))} · sin ninguno de los tres: ${miles(con.length - doms.length)}`);
    out.push(`- Afectación: total ${miles(cuantas(d => d.afectacion === 'total'))} · parcial ${miles(cuantas(d => d.afectacion === 'parcial'))} · sin decir ${miles(con.length - cuantas(d => !!d.afectacion))}`);
    return out;
  }
  const sinCeros = f => { const p = partesFecha(f); return p ? `${p[2]}-${p[1]}-${p[0]}` : null; };

  const compararRutas = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true, sensitivity: 'base' });
  function porExpediente(registros) {
    const mapa = new Map();
    for (const r of registros || []) {
      const clave = r.expediente || 'archivo:' + r.ruta;
      if (!mapa.has(clave)) mapa.set(clave, []);
      mapa.get(clave).push(r);
    }
    const out = [];
    for (const [clave, lista] of mapa) {
      const archivos = lista.slice().sort((a, b) => compararRutas(a.ruta, b.ruta));
      const ok = archivos.filter(r => r.estado === 'ok');
      const pags = ok.map(paginasDe);
      const llenas = pags.map(ps => ps.filter(conContenido).length);
      const g = { clave, expediente: archivos[0].expediente || null, archivos, ok: ok.length,
        paginas: ok.reduce((s, r) => s + (r.paginas || 0), 0), paginas_llenas: llenas.reduce((a, b) => a + b, 0), planilla: archivos.find(r => r.planilla !== undefined) ? (archivos.find(r => r.planilla) || {}).planilla || null : undefined,
        en_muestra: !!archivos[0].en_muestra, resolucion: null, ddjj: null, ddjj_anterior: null, doc_fecha: 0, cedula_transcribe: false, primeras: [],
        paginas_sin_texto: pags.some(ps => ps.some(p => conContenido(p) && p.calidad < 2)),
        con_texto_util: pags.some(ps => ps.some(p => p.calidad === 2)) };
      const elegido = elegirResolucion(ok);
      ok.forEach((r, i) => {
        if (r.cedulas && r.cedulas.some(c => c[2])) g.cedula_transcribe = true;
        g.doc_fecha += r.doc_fecha || 0;
        const antes = llenas.slice(0, i).reduce((a, b) => a + b, 0);
        if (!g.ddjj) { const dj = ddjjEnPaginas(pags[i], rangosDe(r)); if (dj) g.ddjj = { archivo: i, pagina: dj.pagina, k: dj.k + antes, leida: r.ddjj_leida && r.ddjj_leida.dj === dj.pagina ? r.ddjj_leida : null }; }
        if (!g.ddjj_anterior && r.ddjj && Number.isInteger(r.ddjj.pagina)) g.ddjj_anterior = { archivo: i, pagina: r.ddjj.pagina };
        for (const p of pags[i]) if (g.primeras.length < PRIMERAS_MAX && conContenido(p)) g.primeras.push(p.calidad === 2 ? 1 : 0);
      });
      if (elegido >= 0) {
        const despues = llenas.slice(elegido + 1).reduce((a, b) => a + b, 0), r = ok[elegido].resolucion;
        g.resolucion = Object.assign({}, r, { archivo: elegido, fin: r.fin + despues, k: r.k + despues });
      }
      g.situacion = situacion(g);
      g.emplazado = ok.length === archivos.length ? emplazadoEn(ok) : null;
      out.push(g);
    }
    return out.sort((a, b) => compararRutas(a.archivos[0].ruta, b.archivos[0].ruta));
  }
  function elegirResolucion(ok) {
    let elegido = -1;
    ok.forEach((r, i) => {
      if (r.resolucion && (elegido < 0 || (r.resolucion.ordena && !ok[elegido].resolucion.ordena) || r.resolucion.ordena === ok[elegido].resolucion.ordena)) elegido = i;
    });
    return elegido;
  }
  function posesionesLeidas(registros) {
    const mapa = new Map();
    for (const r of registros || []) {
      if (!r || r.estado !== 'ok' || !r.expediente) continue;
      if (!mapa.has(r.expediente)) mapa.set(r.expediente, []);
      mapa.get(r.expediente).push(r);
    }
    const lecturas = [];
    let sinGuardar = 0;
    for (const [expediente, lista] of mapa) {
      const ok = lista.slice().sort((a, b) => compararRutas(a.ruta, b.ruta)), i = elegirResolucion(ok);
      const res = i >= 0 ? ok[i].resolucion : null;
      if (!hEvaluable(res)) continue;
      if (res.posesion) lecturas.push({ expediente, tipo: res.tipo || null, posesion: datosPosesion(res.posesion) });
      else sinGuardar++;
    }
    return { lecturas, sinGuardar };
  }
  function resultadosLeidos(registros, P) {
    const mapa = new Map();
    for (const r of registros || []) {
      if (!r || r.estado !== 'ok' || !r.expediente) continue;
      if (!mapa.has(r.expediente)) mapa.set(r.expediente, []);
      mapa.get(r.expediente).push(r);
    }
    const out = [];
    for (const [expediente, lista] of mapa) {
      const ok = lista.length > 1 ? lista.slice().sort((a, b) => compararRutas(a.ruta, b.ruta)) : lista, i = elegirResolucion(ok);
      const res = i >= 0 ? ok[i].resolucion : null;
      if (!hEvaluable(res) || !res.posesion) continue;
      const f = fechaDeLectura(res.posesion, P); if (!f) continue;
      let antes = 0; for (let k = 0; k < i; k++) antes += ok[k].paginas || 0;
      const pagina = Number.isInteger(res.posesion.pagina) ? res.posesion.pagina : null;
      out.push({ expediente, fecha: f.fecha, precision: f.precision, origen: f.origen, tipo: res.tipo || null, ref_posterior: !!res.ref_posterior, global: pagina != null ? antes + pagina : null,
        desde: Number.isInteger(res.desde) ? antes + res.desde : null, hasta: Number.isInteger(res.hasta) ? antes + res.hasta : null, v: ok[i].v || null, ruta: ok[i].ruta, pagina });
    }
    return out;
  }
  const VERSION_DDJJ = 'ddjj-1';
  const RE_OTRO_DOCUMENTO = /BOLETO|RECIBO|RESOLUCI[OÓ]N|C[EÉ]DULA|CESI[OÓ]N|CONTRATO|FACTURA|BOLETA|DECLARACI[OÓ]N\s+JURADA|INFORME|OFICIO|PROVIDENCIA|CONSTANCIA|PLANO|CAR[AÁ]TULA/i;
  const SIGUIENTE_CARACTERES = 400;
  function faltaDdjj(reg) {
    if (!reg || reg.estado !== 'ok' || !vigente(reg)) return false;
    const l = reg.ddjj_leida;
    if (l && l.v === VERSION_DDJJ) { const dj = ddjjDe(reg); return !!dj && dj.pagina !== l.dj; }
    return !!ddjjDe(reg);
  }
  function planDdjj(reg) {
    const dj = ddjjDe(reg), paginas = paginasDe(reg);
    if (!dj) return { necesarias: [], archivos: [], todos: false };
    const necesarias = [dj.pagina];
    if (dj.pagina + 1 < paginas.length) necesarias.push(dj.pagina + 1);
    if (!reg.carpeta) return { necesarias, archivos: [{ k: 0, desde: 0, locales: necesarias }], todos: false };
    const primeras = paginas.map((p, i) => (p.primera ? i : -1)).filter(i => i >= 0);
    if (reg.archivos_mal || primeras.length !== reg.archivos || primeras[0] !== 0) return { necesarias, archivos: null, todos: true };
    const archivos = [];
    for (let k = 0; k < primeras.length; k++) {
      const desde = primeras[k], hasta = k + 1 < primeras.length ? primeras[k + 1] : paginas.length;
      const locales = necesarias.filter(i => i >= desde && i < hasta).map(i => i - desde);
      if (locales.length) archivos.push({ k, desde, locales });
    }
    return { necesarias, archivos, todos: false };
  }
  async function completarDdjj(e, deps) {
    const reg = e.registro, t0 = ahora(), dj = ddjjDe(reg);
    const plan = e.plan || planDdjj(reg), necesarias = new Set(plan.necesarias), textos = [];
    let falla = null, offset = 0;
    if (!dj) return Object.assign({}, reg, { ddjj_leida: { v: VERSION_DDJJ, dj: null, falla: 'sin_declaracion' } });
    for (const a of e.archivos || []) {
      const l = await a.leer();
      let doc = null;
      try {
        const bytes = l.bytes instanceof Uint8Array ? l.bytes : new Uint8Array(l.bytes);
        if (bytes.length) doc = await deps.pdfjsLib.getDocument(Object.assign({ data: bytes, isEvalSupported: false, verbosity: 0, stopAtErrors: false }, deps.opcionesPdfjs || {})).promise;
      } catch (err) { doc = null; if (!plan.todos) falla = 'abrir'; }
      try {
        const leer = async (k, i) => { try { const pg = await doc.getPage(k + 1); try { textos[i] = deps.T.textoDeItems((await pg.getTextContent()).items); } finally { pg.cleanup(); } } catch (x) { textos[i] = ''; } };
        if (plan.todos) { const np = doc ? doc.numPages : 0; for (let k = 0; k < np; k++) if (necesarias.has(offset + k)) await leer(k, offset + k); offset += np; }
        else if (doc) for (const k of a.locales || []) await leer(k, a.desde + k);
      } finally { if (doc) { try { await doc.destroy(); } catch (x) { /* ya cerrado */ } } }
    }
    if (!falla && plan.todos && offset !== (reg.paginas || 0)) falla = 'distinto';
    let leida = null;
    if (!falla) {
      const propia = textos[dj.pagina] || '', m = propia.match(RE_EXP_TEXTO), exp = m && deps.S ? deps.S.canonExpediente(`${m[1]}-${m[2]}/${m[3]}`) : null;
      if (exp && reg.expediente && exp !== reg.expediente) falla = 'distinto';
      else leida = ddjjDeTextos(dj.pagina, textos, paginasDe(reg).map(p => p.marcas || 0), deps.X, deps.hoy);
    }
    textos.length = 0;   // el texto no sale de acá
    if (!leida) leida = { v: VERSION_DDJJ, dj: dj.pagina, falla };
    return Object.assign({}, reg, { ddjj_leida: leida, ms: Object.assign({}, reg.ms, { ddjj: Math.round(ahora() - t0) }) });
  }
  function ddjjDeTextos(dj, textos, marcas, X, hoy) {
    const sig = textos[dj + 1] || '', otra = (marcas[dj + 1] || 0) & (MK.INICIO | MK.CEDULA | MK.DDJJ);
    const partes = [textos[dj] || ''];
    if (sig && !otra && !RE_OTRO_DOCUMENTO.test(sig.slice(0, 200))) partes.push(sig.slice(0, SIGUIENTE_CARACTERES));
    const x = X.posesionDeclarada(partes, hoy ? { hoy } : undefined);
    return x.falla ? { v: VERSION_DDJJ, dj, falla: x.falla } : { v: VERSION_DDJJ, dj, f: x.f, p: x.p, o: x.o, regla: x.regla, pagina: dj + x.pagina, pos: x.pos };
  }
  function ddjjAlMirar(reg, textos, paginas, X) {
    if (!X || !X.posesionDeclarada) return;
    const dj = ddjjEnPaginas(paginas, rangosDe(reg));
    if (dj) reg.ddjj_leida = ddjjDeTextos(dj.pagina, textos, paginas.map(p => p.marcas || 0), X);
  }
  const sinDdjj = (reg, falla) => { const dj = ddjjDe(reg); return Object.assign({}, reg, { ddjj_leida: { v: VERSION_DDJJ, dj: dj ? dj.pagina : null, falla } }); };
  function ddjjLeidas(registros) {
    const mapa = new Map();
    for (const r of registros || []) {
      if (!r || r.estado !== 'ok' || !r.expediente) continue;
      if (!mapa.has(r.expediente)) mapa.set(r.expediente, []);
      mapa.get(r.expediente).push(r);
    }
    const out = [];
    for (const [expediente, lista] of mapa) {
      const ok = lista.length > 1 ? lista.slice().sort((a, b) => compararRutas(a.ruta, b.ruta)) : lista;
      let antes = 0;
      for (const r of ok) {
        const dj = ddjjDe(r);
        if (dj) {
          const l = r.ddjj_leida;
          if (l && l.f && l.dj === dj.pagina && fechaValida(l.f)) out.push({ expediente, f: l.f, p: l.p, o: l.o, regla: l.regla, global: Number.isInteger(l.pagina) ? antes + l.pagina : null, dj: antes + dj.pagina, ruta: r.ruta, pagina: l.pagina, pos: l.pos || null });
          break;
        }
        antes += r.paginas || 0;
      }
    }
    return out;
  }
  const NOMBRE_FALLA_DDJJ = { sin_frase: 'sin una frase de posesión con fecha', sin_referencia: 'con años de posesión y sin la fecha a la que se cuentan', distintas: 'con fechas que no coinciden entre sí',
    imposible: 'con una fecha imposible (antes de 1900, futura o posterior a la declaración)', abrir: 'no se pudieron volver a abrir', distinto: 'el texto no era el de lo mirado', lento: 'tardaron demasiado', falla: 'falló el proceso' };
  const NOMBRE_REGLA_DDJJ = { desde_fecha: 'desde una fecha', desde_mes: 'desde un mes', desde_anio: 'desde un año', hace_anios: 'años de posesión a una fecha' };
  function lineasDdjj(grupos, x) {
    const con = grupos.filter(g => g.ddjj), leidas = con.filter(g => g.ddjj.leida && g.ddjj.leida.f);
    const fallas = {}, reglas = {};
    let falta = 0;
    for (const g of con) {
      const l = g.ddjj.leida;
      if (!l) { falta++; continue; }
      if (l.f) reglas[l.regla] = (reglas[l.regla] || 0) + 1; else fallas[l.falla || 'falla'] = (fallas[l.falla || 'falla'] || 0) + 1;
    }
    const lista = (o, nombres) => Object.keys(o).sort().map(k => `${nombres[k] || k}: ${miles(o[k])}`).join(' · ');
    const out = [`- Declaraciones juradas ubicadas: ${miles(con.length)} · leídas con fecha: ${miles(leidas.length)}`
      + (falta ? ` · todavía sin leer («Seguir» abre solo su página y la siguiente): ${miles(falta)}` : '')];
    if (leidas.length) out.push(`- Por la frase: ${lista(reglas, NOMBRE_REGLA_DDJJ)}`);
    const nf = Object.values(fallas).reduce((a, b) => a + b, 0);
    if (nf) out.push(`- Sin fecha leída: ${miles(nf)} (${lista(fallas, NOMBRE_FALLA_DDJJ)}). Quedan con la estimación; son las que irían a la IA si se amplía la autorización (hoy no va ninguna).`);
    const pc = (a, b) => (b ? ` (${dec(a / b * 100, 0)} %)` : '');
    const signo = n => (n == null ? 'sin dato' : n > 0 ? '+' + miles(n) : n < 0 ? '−' + miles(-n) : '0');
    const pl = x && x.planilla;
    if (!pl) out.push('- Sin la planilla de trámites: no hay con qué comparar.');
    else {
      const mu = pl.muestra, to = pl.todo;
      out.push(`- Contra la estimación de la planilla: comparadas ${miles(to.comparadas)} · la planilla no trae con qué estimar: ${miles(pl.sin_estimar)} · no están en la planilla: ${miles(pl.sin_planilla)}`);
      out.push(`- Coincide el resultado: en la muestra al azar ${miles(mu.coinciden)} de ${miles(mu.comparadas)}${pc(mu.coinciden, mu.comparadas)} · en todo lo leído ${miles(to.coinciden)} de ${miles(to.comparadas)}${pc(to.coinciden, to.comparadas)}`);
      out.push(`- Cambian de lado del corte: la planilla decía elegible y la declaración no: muestra ${miles(mu.cambia.planilla_elegible)} · todo ${miles(to.cambia.planilla_elegible)}`
        + ` · la planilla decía no elegible y la declaración sí: muestra ${miles(mu.cambia.planilla_no_elegible)} · todo ${miles(to.cambia.planilla_no_elegible)}`);
      out.push(`- Diferencia en años (la planilla menos la declaración), mediana: muestra ${signo(mu.mediana)} · todo ${signo(to.mediana)}`);
    }
    const rs = x && x.resolucion;
    if (rs) out.push(`- Contra la resolución leída por texto, donde están las dos: comparadas ${miles(rs.comparadas)} · coincide el resultado en ${miles(rs.coinciden)}${pc(rs.coinciden, rs.comparadas)}`
      + ` · diferencia en años (la declaración menos la resolución), mediana: ${signo(rs.mediana)}`);
    return out;
  }

  function puedeSerEmplazado(reg) {
    if (!reg || reg.estado !== 'ok' || (reg.resolucion && reg.resolucion.ordena)) return false;
    const pags = paginasDe(reg);
    for (let i = pags.length - 1; i >= 0; i--) if (conContenido(pags[i])) return pags[i].calidad === 2 && !pags[i].error;
    return false;
  }
  function conEmplaza(reg) {
    if (!reg || !reg.pp || /^disco-[123]$/.test(String(reg.v))) return false;   // hasta disco-3, 20 bytes: sin la marca
    const u8 = deBase64(reg.pp);
    for (let o = 20; o < u8.length; o += BYTES_POR_PAGINA) if (u8[o] & 8) return true;
    return false;
  }
  function emplazadoEn(registros) {
    const lista = (registros || []).slice().sort((a, b) => compararRutas(a.ruta, b.ruta));
    if (!lista.length || lista.some(r => r.estado !== 'ok' || r.archivos_mal)) return null;
    if (lista.some(r => r.resolucion && r.resolucion.ordena)) return null;
    if (!lista.some(conEmplaza)) return null;
    const todas = [];
    lista.forEach((r, k) => paginasDe(r).forEach((p, i) => todas.push({ k, i, p })));
    let ultima = -1, e = -1;
    for (let j = todas.length - 1; j >= 0 && ultima < 0; j--) if (conContenido(todas[j].p)) ultima = j;
    for (let j = ultima; j >= 0 && e < 0; j--) if (todas[j].p.marcas & MK.EMPLAZA) e = j;
    if (e < 0) return null;
    for (let j = e + 1; j <= ultima; j++) {
      const p = todas[j].p;
      if (!conContenido(p)) continue;
      if (p.calidad !== 2 || p.error || !(p.marcas & MK.CEDULA) || (p.marcas & (MK.INICIO | MK.DISPOSITIVA | MK.ORDENA))) return null;
    }
    const x = todas[e];
    return { ruta: lista[x.k].ruta, archivo: x.k, pagina: x.i, global: e };
  }
  function emplazadosDe(registros, recuerdo) {
    const mapa = new Map();
    for (const r of registros || []) {
      if (!r || !r.expediente) continue;
      if (!mapa.has(r.expediente)) mapa.set(r.expediente, []);
      mapa.get(r.expediente).push(r);
    }
    const out = [], nuevo = recuerdo ? new Map() : null;   // (los expedientes que ya no están quedan en el recuerdo: no cambian nada)
    for (const [expediente, lista] of mapa) {
      const c = recuerdo && recuerdo.get(expediente);
      const e = c && c.lista.length === lista.length && c.lista.every((r, i) => r === lista[i]) ? c.e : emplazadoEn(lista);
      if (nuevo) nuevo.set(expediente, { lista, e });
      if (e) out.push({ expediente, ruta: e.ruta, pagina: e.pagina, global: e.global });
    }
    if (recuerdo) for (const [k, v] of nuevo) recuerdo.set(k, v);   // se suma: quien lo llama de a partes no pierde lo de las otras
    return out.sort((a, b) => compararRutas(a.expediente, b.expediente));
  }
  function situacion(g) {
    if (!g.ok) return 'no_abre';
    if (g.resolucion) return g.resolucion.lectura === 'completa' ? 'leida' : 'incompleta';
    if (!g.con_texto_util) return 'sin_texto';
    if (g.cedula_transcribe) return 'solo_transcripcion';
    return g.paginas_sin_texto ? 'no_aparece_con_paginas_sin_texto' : 'no_aparece_todo_con_texto';
  }

  function fnv1a(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0; }
    return h;
  }
  function elegirMuestra(rutas, n) {
    const lista = (rutas || []).map(r => ({ r, h: fnv1a(String(r).replace(/\\/g, '/')) }));
    lista.sort((a, b) => a.h - b.h || (a.r < b.r ? -1 : a.r > b.r ? 1 : 0));
    return lista.slice(0, Math.max(0, n | 0)).map(x => x.r).sort(compararRutas);
  }
  function mascaraNombre(ruta) {
    return String(ruta || '').replace(/\\/g, '/').replace(/[0-9A-Fa-f]{12,}|\d|\p{L}/gu, m => {
      if (m.length > 1) return /\d/.test(m) && /[A-Fa-f]/.test(m) ? `[hex ${m.length}]` : m.replace(/\d/g, '#').replace(/\p{L}/gu, 'a');
      return /\d/.test(m) ? '#' : 'a';
    });
  }

  const norm = v => String(v == null ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const COLUMNAS_LISTADO = {
    expediente: /\b(EXPEDIENTE|EXPTE|EXP|SUAC)\b/,
    archivo: /\b(ARCHIVO|ARCHIVOS|FILE|FILENAME|RUTA|PATH|PDF)\b/,
    paginas: /\b(PAGINAS|PAGINA|PAGS|PAG|FOJAS|FOJA|HOJAS|FOLIOS|IMAGENES)\b/,
    resolucion: /\b(RESOLUCION|RESOLUC|RESOL|FALLO|FALLOS)\b/,
  };
  const conDato = v => v != null && String(v).trim() !== '';
  function leerListadoSipo(bytes, XLSX) {
    const libro = XLSX.read(aU8(bytes), { type: 'array', cellDates: false, cellHTML: false, cellText: false });
    let hoja = null, matriz = [];
    for (const h of libro.SheetNames) {
      const m = XLSX.utils.sheet_to_json(libro.Sheets[h], { header: 1, raw: true, defval: null, blankrows: false });
      if (m.length > matriz.length) { matriz = m; hoja = h; }
    }
    let cab = -1, mejor = 0;
    for (let i = 0; i < Math.min(matriz.length, 20); i++) {
      const f = matriz[i] || [];
      if (!pareceTitulos(f) || !f.some(v => COLUMNAS_LISTADO.expediente.test(norm(v)))) continue;
      const k = f.filter(v => Object.values(COLUMNAS_LISTADO).some(re => re.test(norm(v)))).length;
      if (k > mejor) { mejor = k; cab = i; }
    }
    if (cab < 0) {
      const primera = matriz.slice(0, 21).findIndex(f => (f || []).some(v => canonListado(v)));
      for (let i = primera - 1; i >= 0 && cab < 0; i--) if (pareceTitulos(matriz[i] || [])) cab = i;
    }
    const titulos = cab >= 0 ? (matriz[cab] || []).map(v => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())) : [];
    const datos = matriz.slice(cab + 1).filter(f => f && f.some(conDato));
    const ancho = Math.max(titulos.length, ...datos.map(f => f.length), 0);
    const columna = (re, salvo) => {
      const cands = [];
      for (let j = 0; j < ancho; j++) if (!salvo.includes(j) && re.test(norm(titulos[j]))) cands.push(j);
      return cands;
    };
    const valeExp = j => datos.reduce((s, f) => s + (canonListado(f[j]) ? 1 : 0), 0);
    let jExp = columna(COLUMNAS_LISTADO.expediente, []).sort((a, b) => valeExp(b) - valeExp(a))[0];
    if (jExp == null || !valeExp(jExp)) {
      let mejor = -1, cuantos = 0;
      for (let j = 0; j < ancho; j++) { const c = valeExp(j); if (c > cuantos) { mejor = j; cuantos = c; } }
      jExp = mejor >= 0 ? mejor : null;
    }
    const usadas0 = jExp == null ? [] : [jExp];
    const mitad = (j, re) => { const v = datos.map(f => f[j]).filter(conDato); return v.length > 0 && v.filter(x => re.test(String(x).trim())).length >= v.length / 2; };
    const pareceArchivo = { test: x => /\.(pdf|tiff?)$|[\/\\]/i.test(x) || (!/\s/.test(x) && !!canonListado(x)) };
    const jArch = columna(COLUMNAS_LISTADO.archivo, usadas0).filter(j => mitad(j, pareceArchivo))[0];
    const jPag = columna(COLUMNAS_LISTADO.paginas, usadas0.concat(jArch == null ? [] : [jArch])).filter(j => mitad(j, /^\d{1,3}(\.?\d{3})*$/))[0];
    const jRes = columna(COLUMNAS_LISTADO.resolucion, usadas0)[0];
    const filas = [];
    let sinExp = 0, conRes = 0;
    for (const f of datos) {
      const expediente = jExp == null ? null : canonListado(f[jExp]);
      if (!expediente) { sinExp++; continue; }
      const fila = { expediente, archivo: jArch == null || !conDato(f[jArch]) ? null : String(f[jArch]).trim().slice(0, 260), paginas: null };
      if (jPag != null) { const p = Number(String(f[jPag] == null ? '' : f[jPag]).replace(/\./g, '').trim()); if (Number.isInteger(p) && p > 0) fila.paginas = p; }
      if (jRes != null) { fila.con_resolucion = conDato(f[jRes]); if (fila.con_resolucion) conRes++; }
      filas.push(fila);
    }
    const tipos = { [jExp]: 'expediente', [jArch]: 'archivo', [jPag]: 'paginas', [jRes]: 'resolucion' };
    const columnas = [];
    for (let j = 0; j < ancho; j++) columnas.push({ nombre: (titulos[j] || `(columna ${j + 1} sin título)`).slice(0, 60), tipo: tipos[j] || null, con_dato: datos.reduce((s, f) => s + (conDato(f[j]) ? 1 : 0), 0) });
    const nombreDe = j => (j == null ? null : columnas[j].nombre);
    return { filas, columnas, total: datos.length, sin_expediente: sinExp, hoja,
      usadas: { expediente: nombreDe(jExp), archivo: nombreDe(jArch), paginas: nombreDe(jPag), resolucion: nombreDe(jRes) },
      con_resolucion: jRes == null ? null : conRes };
  }
  function pareceTitulos(f) {
    const v = (f || []).filter(conDato).map(x => String(x).trim());
    return v.length >= 2 && v.every(x => !canonListado(x) && !/\d{3}|\d[.\/-]\d/.test(x) && !/\p{L},\s*\p{L}/u.test(x) && x.split(/\s+/).length <= 6);
  }
  function canonListado(e) {
    const s = String(e == null ? '' : e);
    const m = s.match(/(\d{3,4})\s*-*\s*(\d{4,7})\s*[-/*]+\s*(\d{4})(?!\d)/);
    if (m) return `${m[1].padStart(4, '0')}-${m[2].padStart(6, '0')}/${m[3]}`;
    const dig = s.toUpperCase().match(/\b([A-Z]{2,5}\d{2}-\d{9}-\d{3})\b/);
    return dig ? dig[1] : null;
  }
  const claveArchivo = a => String(a || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop().toLowerCase().replace(/\.(pdf|tiff?)$/, '');
  const partesArchivo = a => String(a || '').replace(/\\/g, '/').toLowerCase().replace(/\.(pdf|tiff?)$/, '').split('/').filter(Boolean);
  function buscadorListado(listado) {
    const porFinal = new Map(), exps = new Set();
    for (const f of (listado && listado.filas) || []) {
      exps.add(f.expediente);
      if (!f.archivo) continue;
      const p = partesArchivo(f.archivo);
      for (let i = 0; i < p.length; i++) {
        const k = p.slice(i).join('/');
        if (!porFinal.has(k)) porFinal.set(k, []);
        porFinal.get(k).push({ exp: f.expediente, entera: i === 0 });   // entera: la fila no trae nada arriba de k
      }
    }
    const buscar = (nombre, ruta) => {
      const p = partesArchivo(ruta || nombre);
      let otra = false;
      for (let i = 0; i < p.length; i++) {
        const filas = porFinal.get(p.slice(i).join('/'));
        if (!filas) continue;
        const sirven = i === 0 ? filas : filas.filter(f => f.entera);
        if (sirven.length) return { exps: new Set(sirven.map(f => f.exp)), otra: false };
        otra = true;
      }
      return { exps: null, otra };
    };
    const fn = (nombre, ruta) => { const e = buscar(nombre, ruta).exps; return e && e.size === 1 ? [...e][0] : null; };
    fn.ambiguo = (nombre, ruta) => { const e = buscar(nombre, ruta).exps; return !!e && e.size > 1; };
    fn.otraCarpeta = (nombre, ruta) => { const b = buscar(nombre, ruta); return !b.exps && b.otra; };
    fn.tiene = e => exps.has(e);
    return fn;
  }

  function miles(n) {
    const v = Math.round(Number(n) || 0), s = String(Math.abs(v));
    return (v < 0 ? '−' : '') + s.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }
  function dec(x, d) {
    if (x == null || !Number.isFinite(x)) return '—';
    const k = d == null ? 1 : d, f = Math.pow(10, k), v = Math.round(x * f) / f;
    const [e, fr] = Math.abs(v).toFixed(k).split('.');
    return (v < 0 ? '−' : '') + miles(Number(e)) + (k ? ',' + fr : '');
  }
  const pct = (a, b) => (b ? dec(100 * a / b, 1) + ' %' : '—');
  function percentil(lista, p) {
    const v = lista.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return null;
    return v[Math.min(v.length - 1, Math.max(0, Math.ceil(p / 100 * v.length) - 1))];
  }
  const mediana = l => percentil(l, 50);
  const contarPor = (lista, f) => { const m = new Map(); for (const x of lista) { const k = f(x); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const GRUPOS = [['con_resolucion', 'con resolución'], ['sin_resolucion', 'sin resolución'], ['cerrado', 'anulados o archivados']];
  const grupoDe = pl => (pl === undefined ? 'sin_planilla' : pl === null ? 'no_esta' : pl.grupo || 'no_esta');
  const NOMBRE_GRUPO = { con_resolucion: 'con resolución', sin_resolucion: 'sin resolución', cerrado: 'anulados o archivados',
    no_esta: 'no están en la planilla', sin_planilla: 'todos (sin planilla cargada)' };
  const NOMBRE_COLUMNA = { expediente: 'expediente', archivo: 'archivo', paginas: 'páginas', resolucion: 'resolución o fallo' };
  function cruzarAlArmar(R, E) {
    const pl = E.planilla && typeof E.planilla.get === 'function' ? E.planilla : null;
    const ls = E.listado && Array.isArray(E.listado.filas) ? buscadorListado(E.listado) : null;
    return R.map(r => {
      const x = Object.assign({}, r);
      if (!x.expediente) {
        const nombre = x.nombre || String(x.ruta || '').replace(/\\/g, '/').split('/').pop();
        const deNombre = expedienteDeNombre(null, nombre), deRuta = deNombre ? null : expedienteDeRuta(null, x.ruta);
        if (deNombre) { x.expediente = deNombre; x.exp_de = 'nombre'; }
        else if (deRuta) { x.expediente = deRuta; x.exp_de = 'ruta'; }
      }
      if (ls && !x.expediente) { const e = ls(x.nombre, x.ruta); if (e) { x.expediente = e; x.exp_de = 'listado'; } }
      if (pl) { const f = x.expediente ? pl.get(x.expediente) : null; x.planilla = f ? { grupo: f.grupo || null, borde: !!f.borde, sin_fecha: !!f.sin_fecha } : null; }
      return x;
    });
  }
  const EXTENSIONES = ['pdf', 'tif', 'tiff', 'jpg', 'jpeg', 'png', 'txt', 'csv', 'xlsx', 'xls', 'zip', 'md5', 'sha1', 'sha256', 'json',
    'xml', 'html', 'htm', 'doc', 'docx', 'ini', 'db', 'log', 'bat', 'ps1', 'exe', 'lnk', 'tmp'];

  const PRECIOS = { modelo: 'claude-haiku-5-5', nombre: 'Haiku 5.5', entrada: 0.10, salida: 0.50, cache_lectura: 0.01, cache_escritura: 0.125 };
  const TOKENS = { imagen: 1568, texto_min: 1500, texto_max: 3900, instrucciones: 3000, salida_res: [500, 1500], salida_ddjj: [300, 800],
    paginas_bloque: 3, ventana_final: 8, ventana_principio: 6, falla_ventana: 0.1, paginas_resto: 34.6, salida_resto: 1000 };

  function tiempoPorArchivo(medidos, porDefecto) {
    const pr = r => r.procesos || porDefecto || 1;
    let procesos = porDefecto || 1, max = 0;
    for (const [p, c] of contarPor(medidos || [], pr)) if (c > max || (c === max && p < procesos)) { procesos = p; max = c; }
    const de = (medidos || []).filter(r => pr(r) === procesos);
    return { procesos, ms: de.length ? de.reduce((s, r) => s + r.ms.total, 0) / de.length : null, cuantos: de.length };
  }
  function lecturasDisco(regs) {
    const L = (regs || []).filter(r => r && r.ms && r.ms.leer > 0 && r.tamano > 0);
    const conHora = L.filter(r => Number.isFinite(r.ms.desde));
    const ev = [];
    for (const r of conHora) { ev.push([r.ms.desde, 1]); ev.push([r.ms.desde + r.ms.leer, -1]); }
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const A = new Map();
    let enCurso = 0, acum = 0, antes = ev.length ? ev[0][0] : 0;
    for (const [t, d] of ev) { acum += enCurso * (t - antes); antes = t; enCurso += d; A.set(t, acum); }
    return L.map(r => {
      const mbps = r.tamano / 1e6 / (r.ms.leer / 1000);
      if (!Number.isFinite(r.ms.desde)) return mbps;
      const juntas = (A.get(r.ms.desde + r.ms.leer) - A.get(r.ms.desde)) / r.ms.leer;
      return mbps * Math.max(1, juntas || 1);
    });
  }

  function modoResumen(rutas, intentado, rutasMuestra) {
    const m = rutasMuestra instanceof Set ? rutasMuestra : new Set(rutasMuestra || []);
    let todo = (rutas || []).length > 0, soloMuestra = true, muestraEntera = true;
    for (const r of rutas || []) {
      if (!intentado(r)) { todo = false; if (m.has(r)) muestraEntera = false; }
      else if (!m.has(r)) soloMuestra = false;
    }
    return todo ? 'todo' : soloMuestra && muestraEntera ? 'muestra' : 'parcial';
  }
  const intentado = (reg, archivo) => yaMirado(reg, archivo) || !!(reg && reg.estado === 'falla' && reg.v === VERSION_REGLAS);
  function modoDelResumen(unidades, registroDe, rutasMuestra) {
    const l = unidades || [];
    const modo = modoResumen(l.map(x => x.ruta), ruta => !!registroDe(ruta), rutasMuestra);
    let porVolver = 0;
    for (const x of l) { const r = registroDe(x.ruta); if (r && !intentado(r, x)) porVolver++; }
    return { modo, porVolver };
  }
  function resumenDiagnostico(registros, extra) {
    const E = extra || {}, L = [];
    const R = cruzarAlArmar(registros || [], E);
    const linea = s => L.push(s), titulo = s => { L.push(''); L.push(s); };
    const ok = R.filter(r => r.estado === 'ok');
    const grupos = porExpediente(R);
    const K = E.ventanaFinal || TOKENS.ventana_final, KP = E.ventanaPrincipio || TOKENS.ventana_principio;
    const total = E.totalExpedientes || E.totalArchivos || R.length;
    const nArch = l => l.reduce((s, r) => s + (r.carpeta ? r.archivos || 0 : 1), 0);
    const exps = (n, l) => `${miles(n)} expedientes` + (l && nArch(l) !== n ? ` (${miles(nArch(l))} archivos PDF)` : '');
    linea('RESUMEN DEL DIAGNÓSTICO DEL DISCO (solo cifras, sin datos de nadie)');
    const parcial = E.modo === 'parcial';
    const enMuestra = parcial && E.muestra ? new Set(E.muestra) : null;
    const RM = enMuestra ? R.filter(r => enMuestra.has(r.ruta)) : null;
    const conMuestra = !!(RM && RM.length);
    const sinProyectar = parcial && !conMuestra;
    const RP = conMuestra ? RM : R;   // con qué se proyecta
    linea(`Reglas: ${VERSION_REGLAS} · ` + (E.modo === 'muestra' ? `muestra rápida: ${exps(R.length, R)} de ${miles(total)}`
      : parcial ? `una parte del disco, en el orden de las carpetas (no es una muestra al azar): ${exps(R.length, R)} de ${miles(total)}`
        + (conMuestra ? ` · las proyecciones salen de la muestra rápida, mirada entera: ${miles(RM.length)} expedientes al azar` : '')
        : `todo el disco: ${exps(R.length, R)}`)
      + (E.porVolver > 0 ? ` · ${miles(E.porVolver)} por volver a mirar con las reglas nuevas` : ''));

    titulo('1. Equipo');
    const eq = E.equipo || {};
    const nav = eq.navegador ? `${String(eq.navegador).replace(/[^\p{L} ]/gu, '').slice(0, 20)} ${String(eq.version || '').match(/^\d+/) || ''}`.trim() : 'sin dato';
    linea(`- ${nav} · núcleos: ${eq.nucleos ? miles(eq.nucleos) : 'sin dato'} · memoria: ${eq.memoriaGB ? dec(eq.memoriaGB, 0) + ' GB' : 'sin dato'}`
      + (eq.raiz != null ? ` · raíz del disco elegida: ${eq.raiz ? 'sí' : 'no'}` : '') + (eq.wakeLock != null ? ` · Wake Lock: ${eq.wakeLock ? 'sí' : 'no'}` : ''));
    const tp = tiempoPorArchivo(R.filter(r => r.estado !== 'no_pdf' && r.ms && r.ms.total != null), eq.procesos || 1);
    const mbps = E.mbps && E.mbps.length ? E.mbps : lecturasDisco(ok);
    const mbMed = mediana(mbps);
    linea(`- Lectura del disco: mediana ${mbMed != null ? dec(mbMed, 1) + ' MB/s' : 'sin medir'} · percentil 10: ${mbps.length ? dec(percentil(mbps, 10), 1) + ' MB/s' : 'sin medir'}`);
    const tiempos = R.filter(r => r.estado !== 'no_pdf' && r.ms && r.ms.total != null).map(r => r.ms.total);
    const msMed = mediana(tiempos), procesos = tp.procesos;
    const conPags = R.filter(r => r.estado === 'ok' && r.paginas > 0 && r.ms && r.ms.total != null);
    const msPag = conPags.length ? conPags.reduce((s, r) => s + r.ms.total, 0) / conPags.reduce((s, r) => s + r.paginas, 0) : null;
    linea(`- Por expediente: mediana ${msMed != null ? miles(msMed) + ' ms' : 'sin medir'} · percentil 90: ${tiempos.length ? miles(percentil(tiempos, 90)) + ' ms' : 'sin medir'}`
      + ` · promedio: ${tiempos.length ? miles(tiempos.reduce((a, b) => a + b, 0) / tiempos.length) + ' ms' : 'sin medir'}`
      + ` · por página: ${msPag != null ? dec(msPag, 1) + ' ms' : 'sin medir'} · procesos a la vez: ${miles(procesos)}`);
    const tpP = conMuestra ? tiempoPorArchivo(RM.filter(r => r.estado !== 'no_pdf' && r.ms && r.ms.total != null), eq.procesos || 1) : tp;
    const mbP = conMuestra ? mediana(lecturasDisco(RM.filter(r => r.estado === 'ok'))) : mbMed;
    if (tpP.ms != null) {
      const cuantos = sinProyectar ? R.length : total;
      const bytesProm = RP.reduce((s, r) => s + (r.tamano || 0), 0) / Math.max(1, RP.length);
      const hProceso = cuantos * tpP.ms / tpP.procesos / 3.6e6, hLectura = mbP ? cuantos * bytesProm / (mbP * 1e6) / 3600 : 0;
      linea(`- ${sinProyectar ? `Horas de lo mirado, ${miles(cuantos)} expedientes (sin proyectar al disco entero: no es una muestra al azar)`
        : `Horas proyectadas para ${miles(cuantos)} expedientes` + (conMuestra ? ' (con la muestra rápida)' : '')}: `
        + `${dec(Math.max(hProceso, hLectura), 1)} h (procesar: ${dec(hProceso, 1)} h; leer el disco: ${mbP ? dec(hLectura, 1) + ' h' : 'sin medir'})`);
    }

    titulo('2. Archivos');
    let todos = E.archivos && E.archivos.length ? E.archivos : R.filter(r => !r.carpeta).map(r => ({ ruta: r.ruta, tamano: r.tamano }));
    let CP = E.carpetas || null;
    if (!CP && E.archivos && E.archivos.length) {
      const u = unidadesDe(E.archivos), cs = u.unidades.filter(x => x.carpeta);
      if (cs.length) {
        const enCarpeta = new Set(cs.flatMap(x => x.archivos.map(a => a.ruta)));
        todos = E.archivos.filter(a => !enCarpeta.has(a.ruta));
        CP = { unidades: cs.map(x => ({ ruta: x.ruta, n: x.archivos.length, tamano: x.archivos.reduce((t, a) => t + (a.tamano || 0), 0) })),
          paginas: infoPaginas(cs.flatMap(x => x.archivos.map(a => a.ruta))) };
      }
    }
    if (!CP && R.some(r => r.carpeta)) CP = { unidades: R.filter(r => r.carpeta).map(r => ({ ruta: r.ruta, n: r.archivos || 0, tamano: r.tamano })), paginas: null };
    const unidadesCP = CP ? CP.unidades : [];
    const tamCarpeta = new Map(R.filter(r => r.carpeta && r.tamano).map(r => [r.ruta, r.tamano]));
    const ext = r => { const m = String(r.ruta).toLowerCase().match(/\.([a-z0-9]{1,6})$/); return m ? m[1] : ''; };
    const porExt = contarPor(todos.filter(a => ext(a) !== 'pdf'), a => EXTENSIONES.includes(ext(a)) ? ext(a) : (ext(a) ? 'otra' : 'sin extensión'));
    const carpetas = new Set(), prof = (p, ruta, extra) => {
      const partes = String(ruta).replace(/\\/g, '/').split('/');
      for (let i = 1; i < partes.length + extra; i++) carpetas.add(partes.slice(0, i).join('/'));
      return Math.max(p, partes.length - 1 + extra);
    };
    let profMax = todos.reduce((p, a) => prof(p, a.ruta, 0), 0);
    for (const c of unidadesCP) if (c.ruta !== '.') profMax = prof(profMax, c.ruta, 1);
    const archCP = unidadesCP.reduce((t, c) => t + (c.n || 0), 0);
    let sinMedirCP = 0;
    const bytesCP = unidadesCP.reduce((t, c) => { const b = c.tamano || tamCarpeta.get(c.ruta); if (!b) sinMedirCP++; return t + (b || 0); }, 0);
    const gb = (todos.reduce((t, a) => t + (a.tamano || 0), 0) + bytesCP) / 1e9;
    linea(`- Total: ${miles(todos.length + archCP)} · PDF: ${miles(todos.filter(a => ext(a) === 'pdf').length + archCP)} · otros: ` +
      ([...porExt].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${miles(n)}`).join(', ') || 'ninguno'));
    linea(`- Carpetas: ${miles(carpetas.size)} · profundidad máxima: ${miles(profMax)} · tamaño: ${dec(gb, 1)} GB`
      + (sinMedirCP ? ` (sin las ${miles(sinMedirCP)} carpetas de páginas que todavía no se miraron: se miden al mirarlas)` : '')
      + (E.salteadas ? ` · subcarpetas que no se dejaron leer (se saltearon): ${miles(E.salteadas)}` : ''));
    if (unidadesCP.length) {
      const sueltos = todos.filter(a => ext(a) === 'pdf').length, porExpN = unidadesCP.map(c => c.n || 0);
      const enUno = sueltos + porExpN.filter(n => n === 1).length, enPaginas = porExpN.filter(n => n > 1);
      linea(`- Expedientes: ${miles(sueltos + unidadesCP.length)} · en un solo PDF: ${miles(enUno)} · en carpeta de páginas: ${miles(enPaginas.length)}`
        + (enPaginas.length ? ` (archivos por expediente: mediana ${miles(mediana(enPaginas))} · percentil 90: ${miles(percentil(enPaginas, 90))} · máximo ${miles(Math.max(...enPaginas))})` : ''));
      const P = CP.paginas;
      if (P) linea(`- Caras, por el nombre del archivo: frentes ${miles(P.frentes)} · dorsos ${miles(P.dorsos)} · sin cara ${miles(P.sin_cara)}`
        + ` · con el número de orden adelante: ${miles(P.con_prefijo)} de ${miles(P.archivos)}`);
    }

    titulo('3. Nombres (dígitos → #, letras → a)');
    const mascaras = [...contarPor(R, r => mascaraNombre(r.ruta))].sort((a, b) => b[1] - a[1]);
    let otros = 0;
    for (const [m, c] of mascaras) { if (c >= MINIMO_PARA_MOSTRAR) linea(`- ${m}: ${miles(c)}`); else otros += c; }
    if (otros) linea(`- otros (${miles(otros)})`);
    if (CP && CP.paginas && CP.paginas.mascaras.length) {
      let otrosP = 0;
      const ms = CP.paginas.mascaras.slice().sort((a, b) => b[1] - a[1]), ls = [];
      for (const [m, c] of ms) { if (c >= MINIMO_PARA_MOSTRAR) ls.push(`${m}: ${miles(c)}`); else otrosP += c; }
      if (otrosP) ls.push(`otros (${miles(otrosP)})`);
      linea(`- Archivos de las carpetas de páginas (todo lo listado): ${ls.join(' · ')}`);
    }
    const porExp = new Map();
    for (const r of R) if (r.expediente) porExp.set(r.expediente, (porExp.get(r.expediente) || 0) + (r.carpeta ? r.archivos || 0 : 1));
    const conN = k => [...porExp.values()].filter(c => (k === 3 ? c >= 3 : c === k)).length;
    linea(`- Expedientes con 1 archivo: ${miles(conN(1))} · con 2: ${miles(conN(2))} · con 3 o más: ${miles(conN(3))}`);
    const deDonde = contarPor(R, r => r.exp_de || 'ninguno');
    linea(`- Archivos sin expediente en el nombre: ${miles(R.length - (deDonde.get('nombre') || 0))} · el expediente salió de la ruta: ${miles(deDonde.get('ruta') || 0)}`
      + `, del listado: ${miles(deDonde.get('listado') || 0)}, de la carátula: ${miles(deDonde.get('texto') || 0)}, de ningún lado: ${miles(deDonde.get('ninguno') || 0)}`);
    const distinto = R.filter(r => r.exp_texto_distinto).length;
    if (distinto) linea(`- El número de la carátula no es el del nombre: ${miles(distinto)}`);

    titulo('4. Apertura');
    const est = contarPor(R, r => r.estado);
    linea(`- Abren bien: ${miles(est.get('ok') || 0)} · dañados: ${miles(est.get('danado') || 0)} · con contraseña: ${miles(est.get('con_contrasena') || 0)}`
      + ` · vacíos: ${miles(est.get('vacio') || 0)} · lentos: ${miles(est.get('lento') || 0)} · no son PDF: ${miles(est.get('no_pdf') || 0)}`);
    const pagErr = ok.filter(r => r.paginas_error).length, sinPerfil = ok.filter(r => r.perfil_error).length;
    if (pagErr || sinPerfil || est.get('falla') || est.get('caida')) linea(`- Con páginas que no se leen: ${miles(pagErr)} · sin medir las imágenes: ${miles(sinPerfil)} · con una falla del diagnóstico: ${miles(est.get('falla') || 0)}`
      + (est.get('caida') ? ` · hicieron caer la página dos veces (se dejaron de mirar): ${miles(est.get('caida'))}` : ''));

    titulo('5. Páginas');
    const pe = grupos.filter(g => g.ok).map(g => g.paginas);
    const totalPags = ok.reduce((s, r) => s + (r.paginas || 0), 0);
    linea(`- Total: ${miles(totalPags)} en ${miles(pe.length)} expedientes`);
    if (pe.length) {
      linea(`- Por expediente: mínimo ${miles(Math.min(...pe))} · mediana ${miles(mediana(pe))} · percentil 90: ${miles(percentil(pe, 90))} · percentil 99: ${miles(percentil(pe, 99))} · máximo ${miles(Math.max(...pe))}`);
      linea(`- Más de 36 páginas: ${miles(pe.filter(x => x > 36).length)} · más de 100: ${miles(pe.filter(x => x > 100).length)} · más de 600: ${miles(pe.filter(x => x > 600).length)}`);
    }

    titulo('6. Texto (OCR)');
    const claves = E.planilla || R.some(r => r.planilla !== undefined) ? ['con_resolucion', 'sin_resolucion', 'cerrado', 'no_esta'] : ['sin_planilla'];
    for (const k of claves) {
      const lista = ok.filter(r => grupoDe(r.planilla) === k);
      if (!lista.length && k !== 'sin_planilla') continue;
      const c = contarPor(lista, r => r.clase);
      linea(`- ${NOMBRE_GRUPO[k]}: con texto ${miles(c.get('CON_TEXTO') || 0)} · parcial ${miles(c.get('PARCIAL') || 0)} · sin texto ${miles(c.get('SIN_TEXTO') || 0)}`);
    }
    const todasPags = [];
    for (const r of ok) for (const p of paginasDe(r)) todasPags.push(p);
    const porClase = contarPor(todasPags, p => p.clase), porCal = contarPor(todasPags, p => p.calidad);
    const sinMedir = todasPags.filter(p => p.clase === 'VACIA' && p.sinPerfil).length;
    linea(`- Páginas: imagen con OCR ${miles(porClase.get('IMAGEN_OCR') || 0)} · imagen sola ${miles(porClase.get('IMAGEN') || 0)} · solo texto ${miles(porClase.get('TEXTO') || 0)} · vacías ${miles((porClase.get('VACIA') || 0) - sinMedir)}`
      + (sinMedir ? ` · sin texto y sin medir las imágenes (pueden ser imágenes sin OCR) ${miles(sinMedir)}` : ''));
    linea(`- Calidad del texto: bueno ${miles(porCal.get(2) || 0)} (${pct(porCal.get(2) || 0, todasPags.length)}) · dudoso ${miles(porCal.get(1) || 0)} · ninguno ${miles(porCal.get(0) || 0)}`);
    const car = todasPags.filter(p => p.calidad > 0).map(p => p.caracteres);
    linea(`- Caracteres por página con texto: mediana ${car.length ? miles(mediana(car)) : '—'} · percentil 10: ${car.length ? miles(percentil(car, 10)) : '—'}`);

    titulo('7. Imágenes');
    const conImg = todasPags.filter(p => p.imagenes && !p.sinPerfil);
    const filtros = [...contarPor(conImg, p => p.filtro || 'otro')].sort((a, b) => b[1] - a[1]);
    linea(`- Filtro de la imagen mayor: ${filtros.map(([f, n]) => `${f} ${pct(n, conImg.length)}`).join(' · ') || 'sin imágenes'}`);
    const tramos = [[0, 99, 'menos de 100'], [100, 199, '100 a 199'], [200, 299, '200 a 299'], [300, 399, '300 a 399'], [400, Infinity, '400 o más']];
    linea(`- Puntos por pulgada: ${tramos.map(([a, b, t]) => `${t}: ${miles(conImg.filter(p => p.ppp >= a && p.ppp <= b).length)}`).join(' · ')}`);
    const kb = ok.filter(r => r.paginas).map(r => r.tamano / 1024 / r.paginas);
    linea(`- KB por página (tamaño del archivo / páginas): mediana ${kb.length ? dec(mediana(kb), 1) : '—'} · percentil 90: ${kb.length ? dec(percentil(kb, 90), 1) : '—'}`);
    const col = contarPor(conImg, p => p.color || 'sin dato');
    linea(`- Grises: ${miles(col.get('gris') || 0)} · color: ${miles(col.get('color') || 0)} · sin dato: ${miles(col.get('sin dato') || 0)} · páginas en blanco probables: ${miles(todasPags.filter(p => p.enBlanco).length)}`);
    const dorsos = todasPags.filter(p => p.lado === 'dorso'), frentesM = todasPags.filter(p => p.lado === 'frente');
    if (dorsos.length || frentesM.length) {
      const kbCara = l => l.filter(p => p.imagenes && !p.sinPerfil).map(p => p.imgBytes / 1024);
      const kf = kbCara(frentesM), kd = kbCara(dorsos);
      linea(`- Caras miradas: frentes ${miles(frentesM.length)} (en blanco probables: ${miles(frentesM.filter(p => p.enBlanco).length)}) · dorsos ${miles(dorsos.length)}`
        + ` (en blanco probables: ${miles(dorsos.filter(p => p.enBlanco).length)}, ${pct(dorsos.filter(p => p.enBlanco).length, dorsos.length)})`
        + ` · KB de la imagen: frentes mediana ${kf.length ? dec(mediana(kf), 0) : '—'}, dorsos mediana ${kd.length ? dec(mediana(kd), 0) : '—'}`);
    }

    const muestra = E.modo === 'muestra' || parcial;
    titulo('8. Cruce' + (muestra ? ' (solo lo mirado: es una parte del disco, lo que no se miró no cuenta)' : ''));
    const enDisco = new Set(grupos.filter(g => g.expediente).map(g => g.expediente));
    if (E.planilla && typeof E.planilla.forEach === 'function') {
      const pl = E.planilla, gr = v => (v && v.grupo) || v || 'sin grupo';
      if (muestra) {
        const porGrupo = contarPor([...enDisco].filter(e => pl.has(e)), e => gr(pl.get(e)));
        linea(`- De los expedientes mirados, en la planilla: ${GRUPOS.map(([k, t]) => `${t} ${miles(porGrupo.get(k) || 0)}`).join(' · ')}`);
      } else {
        for (const [k, t] of GRUPOS) {
          let ambos = 0, soloPl = 0;
          pl.forEach((v, e) => { if (gr(v) !== k) return; if (enDisco.has(e)) ambos++; else soloPl++; });
          linea(`- Planilla, ${t}: en el disco ${miles(ambos)} · no están en el disco ${miles(soloPl)}`);
        }
      }
      linea(`- ${muestra ? 'Mirados' : 'En el disco'} y no en la planilla: ${miles([...enDisco].filter(e => !pl.has(e)).length)} expedientes · archivos sin expediente: ${miles(grupos.filter(g => !g.expediente).length)}`);
    } else linea('- Planilla: no se cruzó');
    if (E.listado) {
      const LS = E.listado, enListado = new Set(LS.filas.map(f => f.expediente));
      linea(`- Listado de SIPO: ${miles(LS.total)} filas · con expediente ${miles(LS.filas.length)} (${miles(enListado.size)} distintos) · `
        + (muestra ? `de los expedientes mirados, en el listado ${miles([...enDisco].filter(e => enListado.has(e)).length)} · no en el listado ${miles([...enDisco].filter(e => !enListado.has(e)).length)}`
          : `en el disco ${miles([...enListado].filter(e => enDisco.has(e)).length)} · no están en el disco ${miles([...enListado].filter(e => !enDisco.has(e)).length)} · en el disco y no en el listado ${miles([...enDisco].filter(e => !enListado.has(e)).length)}`));
      const nombres = new Set(R.map(r => claveArchivo(r.nombre)));
      const conArch = LS.filas.filter(f => f.archivo);
      if (conArch.length && !muestra) linea(`- Nombres de archivo del listado que están en el disco: ${miles(conArch.filter(f => nombres.has(claveArchivo(f.archivo))).length)} de ${miles(conArch.length)}`);
      if (conArch.length && muestra) linea(`- Archivos mirados cuyo nombre está en el listado: ${miles(R.filter(r => LS.filas.some(f => f.archivo && claveArchivo(f.archivo) === claveArchivo(r.nombre))).length)} de ${miles(R.length)}`);
      const BL = buscadorListado(LS);
      const sinNombre = R.filter(r => r.exp_de !== 'nombre' && r.exp_de !== 'ruta');
      const ambiguos = sinNombre.filter(r => BL.ambiguo(r.nombre, r.ruta)).length;
      if (ambiguos) linea(`- Archivos cuyo nombre el listado repite con expedientes distintos (no se usó el listado): ${miles(ambiguos)}`);
      const otraCarpeta = sinNombre.filter(r => BL.otraCarpeta(r.nombre, r.ruta)).length;
      if (otraCarpeta) linea(`- Archivos cuyo nombre está en el listado, pero en otra carpeta (no se usó el listado): ${miles(otraCarpeta)}`);
      const pagsListado = new Map();
      for (const f of LS.filas) if (f.paginas) pagsListado.set(f.expediente, (pagsListado.get(f.expediente) || 0) + f.paginas);
      if (pagsListado.size) {
        const comp = grupos.filter(g => g.expediente && g.ok && pagsListado.has(g.expediente));
        linea(`- Páginas iguales a las del listado: ${miles(comp.filter(g => g.paginas === pagsListado.get(g.expediente)).length)} de ${miles(comp.length)} expedientes`);
      }
      const cols = LS.columnas || [], deTipo = k => cols.find(c => c.tipo === k);
      const otras = cols.filter(c => !c.tipo);
      linea(`- Columnas del listado: ${miles(cols.length)} · ` + Object.entries(NOMBRE_COLUMNA).map(([k, t]) => { const c = deTipo(k); return c ? `${t}: sí (${miles(c.con_dato)} con dato)` : `${t}: no`; }).join(' · ')
        + (otras.length ? ` · otras ${miles(otras.length)}, con dato: ${otras.map(c => miles(c.con_dato)).join(', ')}` : ''));
      if (LS.con_resolucion != null) {
        const conDatoRes = LS.filas.filter(f => f.con_resolucion);
        const coinc = E.planilla ? conDatoRes.filter(f => { const v = E.planilla.get(f.expediente); return v && (v.grupo || v) === 'con_resolucion'; }).length : null;
        linea(`- Columna de resolución o fallo: con dato ${miles(conDatoRes.length)}` + (coinc != null ? ` · de esos, con resolución según la planilla: ${miles(coinc)}` : ''));
      }
    } else linea('- Listado de SIPO: no se cargó');

    titulo('9. Resolución por texto');
    const sit = contarPor(grupos, g => g.situacion);
    const buscadas = grupos.filter(g => !['no_abre', 'sin_texto'].includes(g.situacion));
    const encontradas = grupos.filter(g => g.resolucion);
    linea(`- Buscadas (con algo de texto útil): ${miles(buscadas.length)} · encontradas: ${miles(encontradas.length)} · solo una cédula que la transcribe: ${miles(sit.get('solo_transcripcion') || 0)}`);
    const tipoDe = t => encontradas.filter(g => g.resolucion.tipo === t).length;
    const sinTipo = encontradas.filter(g => g.resolucion.tipo === undefined).length;
    linea(`- De las encontradas, por el tipo que leyó el texto: suspenden ${miles(tipoDe('SUSPENDE'))} · desestiman ${miles(tipoDe('DESESTIMA'))}`
      + ` · cancelan ${miles(tipoDe('CANCELA'))} · aprueban o emplazan ${miles(tipoDe('TRAMITE'))}`
      + (sinTipo ? ` · sin el tipo (miradas con las reglas anteriores): ${miles(sinTipo)}` : ''));
    const conPl = encontradas.filter(g => g.resolucion.coincide != null);
    const filaPl = g => (g.expediente && E.planilla && typeof E.planilla.get === 'function' ? E.planilla.get(g.expediente) : null) || {};
    const sinComparar = encontradas.filter(g => g.resolucion.coincide == null && (filaPl(g).numero_res || filaPl(g).fecha_res)).length;
    if (conPl.length || sinComparar) linea(`- Con el número o la fecha de la planilla adentro: ${miles(conPl.filter(g => g.resolucion.coincide).length)} de ${miles(conPl.length)} (las demás quedan con dudas)`
      + (sinComparar ? ` · sin comparar, porque se miraron antes de cargar la planilla: ${miles(sinComparar)}` : ''));
    if (E.planilla || R.some(r => r.planilla !== undefined)) {
      const pc = grupos.filter(g => grupoDe(g.planilla) === 'con_resolucion');
      linea(`- La planilla la registra y no aparece: con páginas sin texto ${miles(pc.filter(g => g.situacion === 'no_aparece_con_paginas_sin_texto').length)}`
        + ` · todo con texto ${miles(pc.filter(g => g.situacion === 'no_aparece_todo_con_texto').length)} · solo la cédula ${miles(pc.filter(g => g.situacion === 'solo_transcripcion').length)}`
        + ` · sin ningún texto ${miles(pc.filter(g => g.situacion === 'sin_texto').length)}`);
      linea(`- La planilla no la registra y aparece: ${miles(encontradas.filter(g => grupoDe(g.planilla) !== 'con_resolucion').length)}`
        + ` (no están en la planilla: ${miles(encontradas.filter(g => grupoDe(g.planilla) === 'no_esta').length)})`);
    }
    linea(`- Lectura por reglas: completa ${miles(sit.get('leida') || 0)} · incompleta ${miles(sit.get('incompleta') || 0)} · ordena la inscripción: ${miles(encontradas.filter(g => g.resolucion.ordena).length)}`);
    const emp = grupos.filter(g => g.emplazado);
    linea(`- Emplazados sin respuesta (el último acto con contenido es un emplazamiento bajo apercibimiento de archivo, sin nada después; contexto, se evalúan igual): ${miles(emp.length)}`
      + (E.planilla || R.some(r => r.planilla !== undefined) ? ` · de ellos, con resolución según la planilla: ${miles(emp.filter(g => grupoDe(g.planilla) === 'con_resolucion').length)}` : ''));
    const fines = encontradas.map(g => g.resolucion.fin);
    const tramosFin = [[0, 2, '0 a 2'], [3, 5, '3 a 5'], [6, 8, '6 a 8'], [9, 15, '9 a 15'], [16, Infinity, '16 o más']];
    const enMedio = encontradas.filter(g => g.resolucion.k > g.paginas_llenas / 2).length;
    linea(`- Páginas después de la resolución (sin contar las vacías): ${tramosFin.map(([a, b, t]) => `${t}: ${miles(fines.filter(f => f >= a && f <= b).length)}`).join(' · ')}`
      + ` (en la primera mitad del expediente: ${miles(enMedio)})`);
    linea(`- Entera dentro de la ventana final de ${miles(K)} páginas: ${miles(encontradas.filter(g => g.resolucion.k <= K).length)} de ${miles(encontradas.length)}`);

    titulo('10. Declaración jurada por texto');
    const dj = grupos.filter(g => g.ddjj);
    const tramosDj = [[1, 2, '1 a 2'], [3, 4, '3 a 4'], [5, 6, '5 a 6'], [7, 10, '7 a 10'], [11, Infinity, '11 o más']];
    linea(`- Encontradas (fuera de la resolución y de las cédulas, que también la nombran): ${miles(dj.length)} de ${miles(buscadas.length)} buscadas · dentro de las primeras ${miles(KP)} páginas: ${miles(dj.filter(g => g.ddjj.k <= KP).length)}`);
    linea(`- Página desde el principio (sin contar las vacías): ${tramosDj.map(([a, b, t]) => `${t}: ${miles(dj.filter(g => g.ddjj.k >= a && g.ddjj.k <= b).length)}`).join(' · ')}`);
    const posDj = x => (x ? x.archivo * 1e6 + x.pagina : null);
    const cambiadas = grupos.filter(g => g.ddjj_anterior && posDj(g.ddjj_anterior) !== posDj(g.ddjj));
    if (cambiadas.length) linea(`- Corregidas sin volver a mirar (la regla anterior tomaba una página de la resolución o de una cédula): ${miles(cambiadas.length)} · ahora en otra página: ${miles(cambiadas.filter(g => g.ddjj).length)} · ahora sin declaración encontrada: ${miles(cambiadas.filter(g => !g.ddjj).length)}`);

    titulo('11. Documentos con fecha (boletos, cesiones, recibos, boletas, facturas)');
    linea(`- Expedientes con alguno: ${miles(grupos.filter(g => g.doc_fecha).length)} · páginas: ${miles(grupos.reduce((s, g) => s + g.doc_fecha, 0))}`);

    titulo('12. Programa que generó el PDF');
    const fam = [...contarPor(ok, r => r.productor || 'ninguno')].sort((a, b) => b[1] - a[1]);
    let famOtros = 0;
    const famLineas = [];
    for (const [f, c] of fam) { if (c >= MINIMO_PARA_MOSTRAR) famLineas.push(`${f} ${miles(c)}`); else famOtros += c; }
    if (famOtros) famLineas.push(`otros (${miles(famOtros)})`);
    linea(`- ${famLineas.join(' · ') || 'sin datos'}`);
    linea(`- Con título: ${miles(ok.filter(r => r.con_titulo).length)} · con autor: ${miles(ok.filter(r => r.con_autor).length)} · con asunto: ${miles(ok.filter(r => r.con_asunto).length)}`);

    titulo('13. Costo y subida proyectados');
    if (sinProyectar) linea('- Sin proyectar al disco entero: lo mirado es una parte en el orden de las carpetas, no una muestra al azar. Las cifras son solo de lo mirado.');
    if (conMuestra) linea(`- Proyectado con la muestra rápida (${miles(RM.length)} archivos al azar), no con lo mirado en el orden de las carpetas.`);
    const kbP = conMuestra ? RM.filter(r => r.estado === 'ok' && r.paginas).map(r => r.tamano / 1024 / r.paginas) : kb;
    for (const l of proyeccion(conMuestra ? porExpediente(RM) : grupos, E, K, KP, sinProyectar ? 1 : total / Math.max(1, RP.length), kbP.length ? mediana(kbP) : 172.9)) linea(l);

    const resp = E.revision && typeof E.revision === 'object' ? E.revision : null;
    if (resp && Object.values(resp).some(respuestaValida)) {
      titulo('14. Revisión a ojo (las páginas se miraron solo en la computadora del disco; acá van las respuestas contadas)');
      const mr = muestraDeGrupos(grupos, resp, E.documentos, E.Docs, E.piloto);
      for (const l of lineasRevision(recuentoRevision(mr, resp), mr.anteriores, mr.anterioresH)) linea(l);
    }

    const Dc = E.Docs || (typeof self !== 'undefined' && self.PierriDocumentos) || null;
    if (Dc && (E.documentos || []).length) {
      titulo('15. Documentos leídos por texto (gratis, sin IA: tipo, fechas y página; es una propuesta para revisar, no cambia ningún resultado)');
      const posee = new Map();
      if (E.planilla && typeof E.planilla.forEach === 'function') E.planilla.forEach((f, e) => { if (f && f.posee) posee.set(e, f.posee); });
      for (const l of Dc.lineasResumen(E.documentos, { limite: E.limite, mirados: ok.length, totalExpedientes: total, posee, precios: PRECIOS, tokens: TOKENS })) linea(l);
    }

    const pl = posesionesLeidas(R);
    if (E.contraPlanilla || pl.lecturas.length || pl.sinGuardar) {
      titulo('16. La planilla contra la resolución leída por texto (sin controlar; el resultado, con el criterio configurado; no cambia ningún resultado)');
      for (const l of lineasContraPlanilla(E.contraPlanilla || null, pl)) linea(l);
    }

    if (Array.isArray(E.lineasPiloto) && E.lineasPiloto.length) {
      titulo('17. Lectura con IA: el piloto (autorizado; sin controlar; no cambia ningún resultado)');
      for (const l of E.lineasPiloto) linea(String(l));
    }

    if (grupos.some(g => g.resolucion && g.resolucion.lectura === 'completa')) {
      titulo('18. Dominio en la resolución leída por texto (matrícula, cuenta, titular registral y afectación; sin controlar; no cambia ningún resultado)');
      for (const l of lineasDominio(grupos)) linea(l);
    }

    if (Array.isArray(E.lineasIADisco) && E.lineasIADisco.length) {
      titulo('19. Lectura con IA de las resoluciones encontradas (autorizada, clase 1; lo leído da el resultado, sin controlar)');
      for (const l of E.lineasIADisco) linea(String(l));
    }
    if (grupos.some(g => g.ddjj && g.ddjj.leida)) {
      titulo('20. Declaración jurada leída por texto (lo declarado por quien inicia el trámite; sin IA; sin controlar)');
      for (const l of lineasDdjj(grupos, E.contraDdjj || null)) linea(l);
    }
    return L.join('\n');
  }
  function lineasContraPlanilla(x, pl) {
    const out = [], p = pl || { lecturas: [], sinGuardar: 0 };
    out.push(`- Resoluciones leídas enteras por texto que evalúan la posesión, con la fecha leída: ${miles(p.lecturas.length + p.sinGuardar)}`
      + (p.sinGuardar ? ` · todavía sin la fecha guardada (miradas con las reglas anteriores: «Seguir» las vuelve a mirar una vez): ${miles(p.sinGuardar)}` : ''));
    if (!x) { out.push('- Sin la planilla de trámites: no hay con qué comparar.'); return out; }
    out.push(`- Comparadas con la estimación de la planilla: ${miles(x.todo.comparadas)} · la planilla no trae con qué estimar: ${miles(x.sin_estimar)} · no están en la planilla: ${miles(x.sin_planilla)}`);
    const pct = (a, b) => (b ? ` (${dec(a / b * 100, 0)} %)` : '');
    const coincide = M => (M.comparadas ? `coincide el resultado en ${miles(M.coinciden)} de ${miles(M.comparadas)}${pct(M.coinciden, M.comparadas)}` : 'ninguna comparada todavía');
    const mu = x.muestra, to = x.todo;
    out.push(`- En la muestra al azar (1 de cada 200 por el número de expediente; ${miles(mu.expedientes)} de la planilla, ${miles(mu.leidas)} con la resolución leída en el disco): ${coincide(mu)}`);
    out.push(`- En todo lo leído por texto (no es al azar): ${coincide(to)}`);
    if (x.margen > 0) out.push(`- En el borde (a ${miles(x.margen)} meses del corte o menos, por cualquiera de las dos): muestra ${miles(mu.borde.coinciden)} de ${miles(mu.borde.comparadas)}`
      + ` · todo ${miles(to.borde.coinciden)} de ${miles(to.borde.comparadas)}`);
    out.push(`- Cambian de lado del corte: la planilla decía elegible y la resolución no: muestra ${miles(mu.cambia.planilla_elegible)} · todo ${miles(to.cambia.planilla_elegible)}`
      + ` · la planilla decía no elegible y la resolución sí: muestra ${miles(mu.cambia.planilla_no_elegible)} · todo ${miles(to.cambia.planilla_no_elegible)}`);
    const signo = n => (n == null ? 'sin dato' : n > 0 ? '+' + miles(n) : n < 0 ? '−' + miles(-n) : '0');
    out.push(`- Diferencia en años (la planilla menos la resolución), mediana: muestra ${signo(mu.mediana)} · todo ${signo(to.mediana)}`);
    const tramos = M => {
      const de = lado => M.tramos.filter(t => t.lado === lado).map(t => `${t.t}: ${miles(t.n)}`).join(' · ');
      return `la planilla más vieja, ${de('vieja')} · ${M.tramos.filter(t => t.lado === 'igual').map(t => `${t.t}: ${miles(t.n)}`).join('')} · la planilla más nueva, ${de('nueva')}`;
    };
    out.push(`- La diferencia en años, en todo lo leído: ${tramos(to)}`);
    if (mu.comparadas) out.push(`- La diferencia en años, en la muestra al azar: ${tramos(mu)}`);
    return out;
  }

  function proyeccion(grupos, E, K, KP, escala, kbPagina) {
    const out = [], P = PRECIOS, T = TOKENS;
    const conPlanilla = grupos.some(g => g.planilla !== undefined);
    let res = 0, conTxt = 0, sinTxt = 0, ventanas = 0, ddjj = 0, ddjjMas = 0, leidas = 0, noEsta = 0;
    for (const g of grupos) {
      if (!g.ok) continue;
      const gr = grupoDe(g.planilla);
      const pideRes = conPlanilla ? gr === 'con_resolucion' : true;
      if (pideRes) {
        if (g.situacion === 'leida') leidas++;
        else if (g.situacion === 'incompleta') { res++; conTxt += g.resolucion.hasta - g.resolucion.desde + 1; }
        else if (g.situacion === 'no_aparece_todo_con_texto') noEsta++;
        else { res++; ventanas++; sinTxt += K; }
      } else if (conPlanilla && gr === 'sin_resolucion' && !g.resolucion && g.planilla && (g.planilla.borde || g.planilla.sin_fecha || g.en_muestra)) {
        ddjj++;
        const prim = (g.primeras || []).slice(0, KP), con = prim.filter(Boolean).length;
        conTxt += con; sinTxt += prim.length - con;
        if (g.ddjj && g.ddjj.k > KP) { ddjjMas++; conTxt++; }
      }
    }
    const pedidos = res + ddjj, fallas = ventanas * T.falla_ventana;
    const tokMin = conTxt * (T.imagen + T.texto_min) + sinTxt * T.imagen;
    const tokMax = conTxt * (T.imagen + T.texto_max) + sinTxt * T.imagen + fallas * T.paginas_resto * T.imagen;
    const salMin = res * T.salida_res[0] + ddjj * T.salida_ddjj[0];
    const salMax = res * T.salida_res[1] + ddjj * T.salida_ddjj[1] + fallas * T.salida_resto;
    const usd = (tok, sal, cache) => (tok * P.entrada + sal * P.salida + (pedidos + fallas) * T.instrucciones * cache) / 1e6;
    const min = usd(tokMin, salMin, P.cache_lectura) * escala, max = usd(tokMax, salMax, P.cache_escritura) * escala;
    const paginas = conTxt + sinTxt, gbSubida = (paginas + fallas * T.paginas_resto) * kbPagina * 1024 * 4 / 3 / 1e9 * escala;
    out.push(`- Con ${P.nombre}, ${conPlanilla ? 'según la planilla' : 'sin la planilla (techo: todo lo que el texto no leyó)'}` + (escala > 1.0001 ? `, proyectado a ${miles(Math.round(grupos.length * escala))} expedientes` : ''));
    out.push(`- Resolución leída gratis por texto: ${miles(leidas * escala)} · a la IA: ${miles(res * escala)} (ventana final de ${miles(K)} páginas: ${miles(ventanas * escala)}) · no está en el expediente del disco: ${miles(noEsta * escala)}`);
    if (conPlanilla) out.push(`- Declaraciones juradas (borde, sin fecha o muestra): ${miles(ddjj * escala)} · a la IA van las primeras ${miles(KP)} páginas con contenido de cada expediente (sin contar las vacías ni las en blanco), y además la que marcó el texto si está más adelante: ${miles(ddjjMas * escala)}`);
    out.push(`- Páginas a la IA: ${miles(paginas * escala)} (con texto ${miles(conTxt * escala)}, sin texto ${miles(sinTxt * escala)}), más un ${dec(T.falla_ventana * 100, 0)} % de ventanas que fallan en el techo`);
    out.push(`- Costo de la IA: entre US$ ${dec(min, 2)} y US$ ${dec(max, 2)} (sin contar el control con IA del Paso 4)`);
    out.push(`- Subida: ${dec(gbSubida, 2)} GB · ${dec(gbSubida * 8000 / 10 / 3600, 1)} h con 10 Mbps · ${dec(gbSubida * 8000 / 50 / 3600, 1)} h con 50 Mbps`);
    return out;
  }

  const CUPOS_REVISION = { A: 15, B: 15, C: 5, D: 15, E: 10, F: 5, G: 10, H: 15, I: 10, J: 10, K: 10, L: 15 };
  const GRUPOS_REVISION = [
    { g: 'A', tema: 'resolucion', tipo: 'pagina', titulo: 'Resolución encontrada, y la planilla no la registra' },
    { g: 'B', tema: 'resolucion', tipo: 'pagina', titulo: 'Resolución encontrada, y no tiene el número ni la fecha que trae la planilla' },
    { g: 'C', tema: 'resolucion', tipo: 'pagina', titulo: 'Resolución encontrada, con el número o la fecha de la planilla (de control)' },
    { g: 'D', tema: 'ddjj', tipo: 'pagina', titulo: 'Declaración jurada encontrada' },
    { g: 'E', tema: 'ddjj', tipo: 'expediente', titulo: 'Con texto, y sin declaración jurada encontrada' },
    { g: 'F', tema: 'resolucion', tipo: 'expediente', titulo: 'La planilla registra la resolución y no apareció, con todo el expediente con texto' },
    { g: 'G', tema: 'documento', tipo: 'pagina', titulo: 'Documento leído por texto: ¿el tipo y la fecha están bien?' },
    { g: 'H', tema: 'fecha', tipo: 'pagina', titulo: 'La fecha de posesión que leyó el texto, en la resolución leída entera' },
    { g: 'I', tema: 'suspension', tipo: 'pagina', titulo: 'Resolución de suspensión, según el texto' },
    { g: 'J', tema: 'ia', tipo: 'pagina', titulo: 'Lectura con IA del piloto: ¿es la que dice la página?' },
    { g: 'K', tema: 'emplazamiento', tipo: 'pagina', titulo: 'Emplazado, sin respuesta: el último acto es un emplazamiento bajo apercibimiento de archivo' },
    { g: 'L', tema: 'ddjj_fecha', tipo: 'pagina', titulo: 'La fecha de posesión declarada que leyó el texto, en la declaración jurada' },
  ];
  const TIPOS_SIN_POSESION = ['SUSPENDE', 'DESESTIMA', 'CANCELA', 'TRAMITE', 'CEDULA'];
  const hEvaluable = r => !!r && r.lectura === 'completa'
    && (r.tipo !== undefined ? !!r.tipo && !TIPOS_SIN_POSESION.includes(r.tipo) && !!r.con_fecha : !!r.ordena);
  const RESPUESTAS_REVISION = ['si', 'no', 'nose'];
  const TRAMOS_PRINCIPIO = [[1, 6, '1 a 6'], [7, 12, '7 a 12'], [13, 36, '13 a 36'], [37, Infinity, '37 o más']];
  const TRAMOS_FINAL = [[0, 2, '0 a 2'], [3, 5, '3 a 5'], [6, 8, '6 a 8'], [9, 15, '9 a 15'], [16, Infinity, '16 o más']];
  function gruposDeRevision(g) {
    const out = [], r = g.resolucion, gr = grupoDe(g.planilla);
    if (r && gr !== 'con_resolucion') out.push('A');
    if (r && r.coincide === false) out.push('B');
    if (r && r.coincide === true) out.push('C');
    if (g.ddjj) out.push('D');
    if (g.ok && g.con_texto_util && !g.ddjj) out.push('E');
    if (gr === 'con_resolucion' && g.situacion === 'no_aparece_todo_con_texto') out.push('F');
    if (hEvaluable(r)) out.push('H');
    if (r && r.tipo === 'SUSPENDE') out.push('I');
    if (g.emplazado) out.push('K');
    if (g.ddjj && g.ddjj.leida && g.ddjj.leida.f) out.push('L');
    return out;
  }
  const respuestaValida = x => !!(x && RESPUESTAS_REVISION.includes(x.r));
  const respuestaDe = (resp, c) => { const r = resp || {}; return respuestaValida(r[c.id]) ? r[c.id] : c.alias && respuestaValida(r[c.alias]) ? r[c.alias] : null; };
  const mostrarDdjj = l => { const [a, m, d] = String(l.f).split('-'); return l.p === 'anio' ? a : l.p === 'mes' ? `${m}/${a}` : `${d}/${m}/${a}`; };
  function muestraDeGrupos(grupos, respuestas, documentos, Docs, piloto) {
    const resp = respuestas || {}, por = new Map(GRUPOS_REVISION.map(x => [x.g, []]));
    const casosIA = new Map();
    for (const c of Array.isArray(piloto) ? piloto : []) if (c && c.clave && Number.isInteger(c.pagina)) { if (!casosIA.has(c.clave)) casosIA.set(c.clave, []); casosIA.get(c.clave).push(c); }
    const Dc = Docs || (typeof self !== 'undefined' && self.PierriDocumentos) || null;
    const docsDe = new Map(Dc ? (documentos || []).filter(d => d && d.estado === 'ok').map(d => [d.ruta, d]) : []);
    const anteriores = { si: 0, no: 0, nose: 0 }, anterioresH = { si: 0, no: 0, nose: 0 };
    for (const g of grupos || []) {
      if (!g.ok) continue;
      const lista = gruposDeRevision(g);
      const clave = g.expediente || g.clave, orden = fnv1a('revision|' + clave);
      const ok = g.archivos.filter(r => r.estado === 'ok');
      const paginas = ok.map(r => r.paginas || 0), antes = paginas.map((_, i) => paginas.slice(0, i).reduce((a, b) => a + b, 0));
      const total = paginas.reduce((a, b) => a + b, 0);
      if (docsDe.size) {
        let elegido = null;
        ok.forEach((r, k) => {
          const rd = docsDe.get(r.ruta);
          for (const d of (rd && rd.docs) || []) {
            const f = Dc.esAporte(d.t) ? Dc.fechaPropia(d) : null;
            if (!f) continue;
            const desde = antes[k] + d.d, o = fnv1a('revision|G|' + clave + '|' + desde);
            if (!elegido || o < elegido.o) elegido = { o, desde, hasta: antes[k] + d.h, d, f };
          }
        });
        if (elegido) {
          const e = elegido;
          por.get('G').push({ id: 'G|' + clave + '|' + e.desde, g: 'G', expediente: g.expediente || null, rutas: ok.map(r => r.ruta), paginas, total, desde: e.desde, hasta: e.hasta, orden,
            doc: { tipo: e.d.t, nombre: Dc.nombreTipo(e.d.t), art: (Dc.TIPO[e.d.t] || {}).art || '', fecha: e.f[0], precision: e.f[1], rol: e.f[2], rolNombre: Dc.ROLES[e.f[2]] || '' } });
        }
      }
      const idViejo = 'D|' + clave, viejo = respuestaValida(resp[idViejo]) ? resp[idViejo] : null;
      const pViejo = viejo && g.ddjj_anterior ? antes[g.ddjj_anterior.archivo] + g.ddjj_anterior.pagina : null;
      let aliasUsado = false;
      for (const k of lista) {
        const c = { id: k + '|' + clave, g: k, expediente: g.expediente || null, rutas: ok.map(r => r.ruta), paginas, total, desde: null, hasta: null, orden };
        const r = g.resolucion;
        if ('ABCHI'.includes(k)) { c.desde = antes[r.archivo] + r.desde; c.hasta = antes[r.archivo] + r.hasta; }
        if (k === 'K') c.desde = c.hasta = antes[g.emplazado.archivo] + g.emplazado.pagina;
        if (k === 'L') { const l = g.ddjj.leida; c.desde = c.hasta = antes[g.ddjj.archivo] + (Number.isInteger(l.pagina) ? l.pagina : g.ddjj.pagina); c.fechaDdjj = mostrarDdjj(l); c.id = k + '|' + clave + '|' + l.f; }
        if (k === 'H' && r.posesion) { c.posesion = datosPosesion(r.posesion); c.paginaFecha = Number.isInteger(r.posesion.pagina) ? antes[r.archivo] + r.posesion.pagina : null; }
        if (k === 'D') {
          c.desde = c.hasta = antes[g.ddjj.archivo] + g.ddjj.pagina;
          c.id = idViejo + '|' + c.desde;
          if (viejo && pViejo === c.desde) { c.alias = idViejo; aliasUsado = true; }
        }
        por.get(k).push(c);
      }
      if (viejo && !aliasUsado) anteriores[viejo.r]++;
      const viejoH = respuestaValida(resp['H|' + clave]) ? resp['H|' + clave] : null;
      if (viejoH && !lista.includes('H')) anterioresH[viejoH.r]++;
      for (const x of casosIA.get(clave) || []) {
        if (x.pagina < 0 || x.pagina >= total) continue;
        por.get('J').push({ id: x.id, g: 'J', expediente: g.expediente || null, rutas: ok.map(r => r.ruta), paginas, total, desde: x.pagina, hasta: x.pagina,
          orden: fnv1a('revision|J|' + clave), preguntaIA: x.pregunta, leido: x.leido, clase: x.clase });
      }
    }
    const casos = [], salida = [];
    for (const def of GRUPOS_REVISION) {
      const lista = por.get(def.g), cupo = Math.max(0, CUPOS_REVISION[def.g] | 0);
      const conResp = lista.filter(c => respuestaDe(resp, c)), sin = lista.filter(c => !respuestaDe(resp, c));
      sin.sort((a, b) => a.orden - b.orden || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const elegidos = conResp.concat(sin.slice(0, Math.max(0, cupo - conResp.length)));
      elegidos.sort((a, b) => compararRutas(a.expediente || a.rutas[0], b.expediente || b.rutas[0]));
      for (const c of elegidos) {
        delete c.orden;
        c.tema = def.tema; c.tipo = def.tipo;
        c.pregunta = def.tipo === 'expediente' ? (def.tema === 'ddjj' ? '¿Hay una declaración jurada en el expediente?' : '¿Está la resolución en el expediente?')
          : def.tema === 'documento' ? preguntaDocumento(c.doc)
          : def.tema === 'ia' ? c.preguntaIA || '¿La lectura con IA es la que dice la página?'
          : def.tema === 'fecha' ? preguntaFecha(null)
          : def.tema === 'suspension' ? (c.hasta > c.desde ? '¿Estas páginas son una resolución que suspende el trámite?' : '¿Esta página es una resolución que suspende el trámite?')
          : def.tema === 'emplazamiento' ? '¿El último acto es un emplazamiento sin respuesta?'
          : def.tema === 'ddjj_fecha' ? `¿La fecha desde la que declara poseer, según el texto, ${c.fechaDdjj}, es la que dice la página?`
          : def.tema === 'ddjj' ? '¿Esta página es la declaración jurada?' : c.hasta > c.desde ? '¿Estas páginas son la resolución?' : '¿Esta página es la resolución?';
        casos.push(c);
      }
      salida.push(Object.assign({}, def, { cupo, elegibles: lista.length, casos: elegidos.length }));
    }
    return { casos, grupos: salida, anteriores, anterioresH };
  }
  const preguntaFecha = mostrar => (mostrar ? `¿La fecha de posesión que leyó, ${mostrar}, es la que dice la resolución?` : '¿La fecha de posesión que leyó es la que dice la resolución?');
  function fechaPosesion(textos, deps) {
    const X = deps.X, P = deps.P;
    const leer = t => fechaDeLectura(X.extraerDeTexto(t, null).extraido.posesion, P);
    const todo = leer((textos || []).join(' '));
    if (!todo) return null;
    let pagina = null;
    for (let i = textos.length - 1; i >= 0 && pagina == null; i--) { const x = leer(textos[i]); if (x && x.fecha === todo.fecha) pagina = i; }
    return { fecha: todo.fecha, precision: todo.precision, mostrar: todo.mostrar, pagina };
  }
  function fechaDeLectura(pos, P) {
    const pd = pos ? P.calcularPoseeDesde(pos) : null;
    if (!pd || !pd.fecha) return null;
    const fecha = P.fmtFecha(pd.fecha), [a, m, d] = fecha.split('-');
    return { fecha, precision: pd.precision, origen: pd.origen, mostrar: pd.origen === 'fecha_inicio_declarada' && pd.precision === 'anio' ? a : `${d}/${m}/${a}` };
  }
  function fechaDeRegistro(res, P) {
    if (!res || !res.posesion) return null;
    const f = fechaDeLectura(res.posesion, P);
    return f ? { fecha: f.fecha, precision: f.precision, mostrar: f.mostrar, pagina: Number.isInteger(res.posesion.pagina) ? res.posesion.pagina : null } : null;
  }
  function preguntaDocumento(doc) {
    if (!doc) return '¿El tipo y la fecha están bien?';
    const [a, m, d] = String(doc.fecha).split('-');
    const fecha = doc.precision === 'A' ? a : doc.precision === 'M' ? `${m}/${a}` : `${d}/${m}/${a}`;
    const nombre = String(doc.nombre || '').replace(/^./, x => x.toLowerCase());
    return `¿Es ${doc.art ? doc.art + ' ' : ''}${nombre}, de ${fecha}${doc.rolNombre ? ' (' + doc.rolNombre + ')' : ''}?`;
  }
  function muestraRevision(registros, extra, respuestas) {
    const E = extra || {};
    return muestraDeGrupos(porExpediente(cruzarAlArmar(registros || [], E)), respuestas, E.documentos, E.Docs, E.piloto);
  }
  function recuentoRevision(muestra, respuestas) {
    const resp = respuestas || {};
    return muestra.grupos.filter(x => x.casos).map(def => {
      const cs = muestra.casos.filter(c => c.g === def.g);
      const x = { g: def.g, titulo: def.titulo, tipo: def.tipo, tema: def.tema, elegibles: def.elegibles, casos: cs.length, si: 0, no: 0, nose: 0, falta: 0, tramos: null, sin_pagina: 0, primer_tercio: 0 };
      if (def.tipo === 'expediente') x.tramos = (def.tema === 'ddjj' ? TRAMOS_PRINCIPIO : TRAMOS_FINAL).map(([a, b, t]) => [a, b, t, 0]);
      for (const c of cs) {
        const r = respuestaDe(resp, c);
        if (!r) { x.falta++; continue; }
        x[r.r]++;
        if (r.r !== 'si' || !x.tramos) continue;
        const p = Number(r.p);
        if (!Number.isInteger(p) || p < 1 || p > c.total) { x.sin_pagina++; continue; }
        const v = def.tema === 'ddjj' ? p : c.total - p;
        const t = x.tramos.find(([a, b]) => v >= a && v <= b);
        if (t) t[3]++;
        if (p - 1 < c.total / 3) x.primer_tercio++;
      }
      return x;
    });
  }
  function lineasRevision(recuento, anteriores, anterioresH) {
    const out = recuento.map(x => {
      const si = x.tipo === 'expediente' ? 'sí, está' : 'sí', no = x.tipo === 'expediente' ? 'no está' : 'no';
      let l = `- ${x.g}. ${x.titulo}: ${miles(x.casos)} ${x.casos === 1 ? 'caso' : 'casos'} (de ${miles(x.elegibles)}) · ${si} ${miles(x.si)} · ${no} ${miles(x.no)} · no sé ${miles(x.nose)} · sin responder ${miles(x.falta)}`;
      if (x.tramos && x.si) {
        l += ` · dónde estaba, ${x.tema === 'ddjj' ? 'contando desde el principio' : 'páginas que siguen hasta el final'}: ${x.tramos.map(([, , t, n]) => `${t}: ${miles(n)}`).join(' · ')}`
          + (x.sin_pagina ? ` · sin decir dónde: ${miles(x.sin_pagina)}` : '')
          + (x.tema === 'ddjj' ? ` · en el primer tercio del expediente: ${miles(x.primer_tercio)}` : '');
      }
      return l;
    });
    const a = anteriores || {}, na = (a.si || 0) + (a.no || 0) + (a.nose || 0);
    if (na) out.push(`- D, contestadas con la regla anterior (que tomaba también la resolución por la declaración) sobre una página que ya no es la marcada: ${miles(na)} · sí ${miles(a.si || 0)} · no ${miles(a.no || 0)} · no sé ${miles(a.nose || 0)}`);
    const h = anterioresH || {}, nh = (h.si || 0) + (h.no || 0) + (h.nose || 0);
    if (nh) out.push(`- H, contestadas con la regla anterior (que tomaba también las resoluciones que no evalúan la posesión, como la de suspensión) en expedientes que ya no son de H: ${miles(nh)} · sí ${miles(h.si || 0)} · no ${miles(h.no || 0)} · no sé ${miles(h.nose || 0)}`);
    return out;
  }

  const MESES_RE = '(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)';
  const CONTROLES = [
    [/\d{3,4}-\d{4,7}/g, 'algo con forma de expediente'],
    [/\d{7,}/g, 'un número de 7 cifras o más'],
    [/(?<!\d)\d{1,2}\s*[\/-]\s*\d{1,2}(?!\d)/g, 'una fecha con día y mes'],
    [/(?<![\d.])\d{1,2}\.\d{1,2}\.\d{2,4}(?![\d.])/g, 'una fecha con día y mes'],
    [/(?<!\d)\d{4}-\d{1,2}-\d{1,2}(?!\d)/g, 'una fecha con día y mes'],
    [new RegExp(`(?<!\\d)\\d{1,2}\\s*(?:de\\s+)?${MESES_RE}\\b`, 'gi'), 'una fecha con día y mes'],
  ];
  const CONTROLES_REVISION = [
    [/\bp(?:[áa]g(?:ina)?s?)?\.?\s*(?:n[°º.]*\s*)?\d/gi, 'la página de un caso'],
  ];
  const RE_APELLIDO_NOMBRE = /(?<![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])[A-ZÁÉÍÓÚÜÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÜÑ]{2,})*\s*,\s*[A-ZÁÉÍÓÚÜÑ]{2,}(?![A-Za-zÁÉÍÓÚÜÑáéíóúüñ])/;
  const normalNombre = t => String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  function controlResumen(texto, nombres) {
    const problemas = [], lineas = String(texto == null ? '' : texto).split('\n');
    const buscados = [];
    for (const n of nombres || []) { const k = normalNombre(n); if (k.length >= 5 && k.split(' ').filter(w => w.length >= 2).length >= 2) buscados.push(' ' + k + ' '); }
    let enRevision = false;
    lineas.forEach((l, i) => {
      if (/^\d+\.\s/.test(l)) enRevision = /^\d+\.\s+Revisión a ojo/i.test(l);
      for (const [re, que] of enRevision ? CONTROLES.concat(CONTROLES_REVISION) : CONTROLES) {
        re.lastIndex = 0;
        if (re.test(l)) problemas.push(`renglón ${i + 1}: ${que} (${l.slice(0, 80).replace(/\d/g, '#')})`);
      }
      if (RE_APELLIDO_NOMBRE.test(l)) problemas.push(`renglón ${i + 1}: algo con forma de apellido y nombre`);
      if (buscados.length) { const ln = ' ' + normalNombre(l) + ' '; if (buscados.some(k => ln.includes(k))) problemas.push(`renglón ${i + 1}: un nombre de lo leído (un titular registral)`); }
    });
    return { ok: problemas.length === 0, problemas };
  }
  function titularesDe(registros) {
    const out = new Set();
    for (const r of registros || []) { const d = r && r.resolucion && r.resolucion.dominio; if (d && Array.isArray(d.titulares)) for (const t of d.titulares) out.add(t); }
    return [...out];
  }

  return { perfilarPdf, diagnosticarPdf, diagnosticarCarpeta, paginasDe, unidadesDe, infoPaginas, ordenarPaginas, compararPaginas,
    caraDe, esArchivoDeCarpeta, firmaCarpeta, empaquetarPaginas, desempaquetarPaginas, porExpediente, situacion,
    resumenDiagnostico, controlResumen, leerListadoSipo, buscadorListado, elegirMuestra, mascaraNombre, fnv1a, familiaDe,
    modoResumen, modoDelResumen, intentado, tiempoPorArchivo, lecturasDisco, expedienteDeNombre, expedienteDeRuta, cruzarAlArmar,
    muestraRevision, muestraDeGrupos, recuentoRevision, lineasRevision, gruposDeRevision, preguntaDocumento, preguntaFecha, respuestaDe,
    ddjjDe, paginaDdjj, fechaPosesion, fechaDeLectura, fechaDeRegistro, posesionesLeidas, resultadosLeidos, lineasContraPlanilla, elegirResolucion,
    emplazadoEn, emplazadosDe, puedeSerEmplazado,
    faltaDominio, planDominio, completarDominio, sinDominio, dominiosDe, dominioLeido, lineasDominio, titularesDe,
    faltaDdjj, planDdjj, completarDdjj, sinDdjj, ddjjLeidas, lineasDdjj, mostrarDdjj,
    fechaEnTexto, miles, dec, huellaDe, yaMirado, vigente, hEvaluable,
    VERSION_REGLAS,
    VERSION_DDJJ,
    EN_BLANCO_PROPORCION,
    CON_TEXTO_PROPORCION,
    LIMITE_MS,
    MINIMO_PARA_MOSTRAR,
    BYTES_POR_PAGINA,
    CLASES,
    FILTROS,
    PRECIOS,
    TOKENS,
    CUPOS_REVISION,
    GRUPOS_REVISION,
    MARCAS_DDJJ: MK };
});
