/*
 * Relevamiento Ley Pierri — versión web
 * Ley 24.374 / Ley 8932 · Escribanía General de Gobierno de Córdoba
 * Diseño y desarrollo: Baltasar Corna Fantin, 2026.
 */
/**
 * pierri_disco_worker.js — el diagnóstico del disco (pierri_disco.js), y la lectura de los documentos por texto
 * (pierri_documentos.js), en un proceso aparte de la página: un PDF por vez,
 * con pdf.js y pdf-lib, sin mandar nada a ningún lado. La página abre uno o varios (Despacio: uno; Rápido: núcleos menos
 * uno) y le pasa cada archivo del disco como File; el proceso lo lee, lo mide y devuelve el registro, sin el texto.
 * Corre aparte por tres razones: la página sigue respondiendo, la pestaña oculta frena menos a un proceso así, y si un PDF
 * traba a pdf.js, la página termina el proceso y abre otro.
 *
 * Mensajes de la página (todos con de: 'pagina'). Las respuestas van con de: 'disco': pdf.js, que acá corre con su
 * «worker falso», le manda a la página un mensaje propio («ready») que no es nuestro y hay que ignorar.
 *   { tipo: 'preparar', planilla, listado, limiteMs }   planilla: Map expediente → {grupo, borde, sin_fecha, numero_res,
 *                                                        fecha_res} o null (sin planilla cargada); listado: lo que
 *                                                        devolvió leerListadoSipo, o null
 *   { tipo: 'archivo', id, archivo, ruta, tamano, fechaMod }
 *        → { tipo: 'leido', id } al terminar de leerlo del disco, y después
 *          { tipo: 'registro', id, registro }  o  { tipo: 'lectura', id, error }   (error: solo el nombre: NotFoundError…)
 *   { tipo: 'carpeta', id, ruta, firma, archivos: [{ nombre, archivo }] }   un expediente en carpeta de páginas, con sus
 *        archivos (File) en el orden de las páginas: se leen de a uno, y cada uno avisa { tipo: 'leido', id } al leerlo;
 *        al final, { tipo: 'registro', id, registro } (uno solo, del expediente) o { tipo: 'lectura', id, error }
 *   { tipo: 'documentos', id, ruta, registro, conocido, plan, archivos: [{ nombre, archivo, k?, desde?, locales? }] }
 *        la lectura de los documentos por texto (pierri_documentos.js) de un expediente ya mirado: registro es el del
 *        diagnóstico; archivos, solo los que tienen páginas con texto (plan.archivos) o, con plan.todos, todos los de la
 *        carpeta en el orden de las páginas. Cada archivo avisa { tipo: 'leido', id } al leerlo; al final,
 *        { tipo: 'documentos', id, registro } (sin el texto) o { tipo: 'lectura', id, error }. conocido: lo que se sabe del
 *        expediente (la planilla, la resolución leída), solo para comparar: no vuelve ni se guarda
 *   { tipo: 'dominio', id, ruta, registro, plan, archivos: [{ nombre, archivo, k?, desde?, locales? }] }
 *        el dominio de la resolución (disco-8) de un expediente mirado con reglas anteriores: se abren solo los archivos con
 *        las páginas de la resolución (plan de planDominio) y de cada uno solo esas páginas. Cada archivo avisa
 *        { tipo: 'leido', id }; al final, { tipo: 'registro', id, registro } (el mismo, con resolucion.dominio) o
 *        { tipo: 'lectura', id, error }
 *   { tipo: 'ddjj', id, ruta, registro, plan, archivos: [{ nombre, archivo, k?, desde?, locales? }] }
 *        la declaración jurada leída por texto: se abren solo su página y la siguiente (plan de planDdjj); al final,
 *        { tipo: 'registro', id, registro } (el mismo, con ddjj_leida) o { tipo: 'lectura', id, error }
 *   { tipo: 'listado', id, bytes }       → { tipo: 'listado', id, listado }       el listado de SIPO, leído acá y no en la
 *                                                                                  página (como las planillas de Excel)
 *   { tipo: 'parte', id, campo, lista }  una parte de una lista larga (campo: 'registros' o 'documentos') del pedido id que
 *        sigue, que llega con partes: [campo, …] y esa lista en null: se juntan en el orden en que llegan
 *   { tipo: 'resumen', id, registros, extra } → { tipo: 'resumen', id, texto }
 *   { tipo: 'revision', id, registros, extra, respuestas } → { tipo: 'revision', id, muestra }   la muestra de la revisión
 *                                                        a ojo (muestraRevision): los casos, con las rutas y las páginas
 *   Si algo falla fuera del PDF: { tipo: 'error', id, error }. Si falla 'preparar' (no se pudo bajar pdf.js), con
 *   id: 'preparar': la página lo trata como un proceso que no arrancó.
 */
'use strict';
// pierri_sia.js toma PierriCore al cargarse (en la página vive adentro del Tablero). El diagnóstico usa de pierri_sia.js
// solo canonExpediente y enMuestra, que no lo necesitan.
self.PierriCore = self.PierriCore || {};
// armar_web.js les agrega la huella de su versión (?v=...): el navegador no puede mezclar un proceso nuevo con reglas viejas.
const MODULOS_DISCO = ["pierri_texto.js?v=ofakblalljli","pierri_tomos.js?v=lbjcldjnbelj","pierri_sia.js?v=gfkgldeackam","pierri_disco.js?v=ikaoeolniaph","pierri_documentos.js?v=lnbfakdpjpoi"];
importScripts('vendor/pdflib/pdf-lib.min.js', ...MODULOS_DISCO);

let PDFJS = null, PLANILLA = null, LISTADO = null, LIMITE = null;
/** pdf.js es un módulo: se carga con import(), la primera vez que hace falta. */
async function pdfjs() {
  if (!PDFJS) {
    const lib = await import(new URL('vendor/pdfjs/pdf.min.js', self.location.href).href);
    lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', self.location.href).href;
    PDFJS = lib;
  }
  return PDFJS;
}
const nombreError = e => { const n = String((e && e.name) || 'Error'); return /^[A-Za-z]{1,40}$/.test(n) ? n : 'Error'; };
const responder = m => self.postMessage(Object.assign({ de: 'disco' }, m));

async function diagnosticar(m) {
  const t = performance.now();
  let bytes;
  // Un error al leer el archivo es del disco (desconectado, sin permiso), no del PDF: la página decide qué hacer.
  try { bytes = new Uint8Array(await m.archivo.arrayBuffer()); }
  catch (e) { return responder({ tipo: 'lectura', id: m.id, error: nombreError(e) }); }
  const msLeer = performance.now() - t;
  // Leído: desde acá corre el minuto de pdf.js. Leer uno grande de un disco lento puede tardar más que eso, y no es «lento».
  responder({ tipo: 'leido', id: m.id });
  const deps = { pdfjsLib: await pdfjs(), PDFLib: self.PDFLib, T: self.PierriTomos, X: self.PierriTexto, S: self.PierriSIA };
  // Sin la planilla cargada, la función no va: el registro queda sin cruce (y el resumen lo dice).
  if (PLANILLA) deps.planilla = e => PLANILLA.get(e) || null;
  if (LISTADO) deps.listado = self.PierriDisco.buscadorListado(LISTADO);
  if (LIMITE) deps.limiteMs = LIMITE;
  // leerDesde, en la hora de todos los procesos (timeOrigin): el resumen mira qué lecturas se pisaron.
  const registro = await self.PierriDisco.diagnosticarPdf({ bytes, ruta: m.ruta, tamano: m.tamano, fechaMod: m.fechaMod, msLeer, leerDesde: performance.timeOrigin + t }, deps);
  responder({ tipo: 'registro', id: m.id, registro });
}

/** Un expediente en carpeta de páginas: los archivos se leen de a uno, cuando hace falta, y se miran como un solo PDF. */
async function diagnosticarCarpeta(m) {
  const deps = { pdfjsLib: await pdfjs(), PDFLib: self.PDFLib, T: self.PierriTomos, X: self.PierriTexto, S: self.PierriSIA };
  if (PLANILLA) deps.planilla = e => PLANILLA.get(e) || null;
  if (LISTADO) deps.listado = self.PierriDisco.buscadorListado(LISTADO);
  if (LIMITE) deps.limiteMs = LIMITE;
  const archivos = (m.archivos || []).map(a => ({ nombre: a.nombre, ruta: m.ruta === '.' ? a.nombre : m.ruta + '/' + a.nombre,
    tamano: a.archivo.size, fechaMod: a.archivo.lastModified,
    async leer() {
      const t = performance.now();
      const bytes = new Uint8Array(await a.archivo.arrayBuffer());
      responder({ tipo: 'leido', id: m.id });
      return { bytes, msLeer: performance.now() - t, leerDesde: performance.timeOrigin + t };
    } }));
  let registro;
  // Un error al leer un archivo es del disco (desconectado, sin permiso), no del PDF: la página decide qué hacer.
  try { registro = await self.PierriDisco.diagnosticarCarpeta({ ruta: m.ruta, firma: m.firma, archivos }, deps); }
  catch (e) { return responder({ tipo: 'lectura', id: m.id, error: nombreError(e) }); }
  responder({ tipo: 'registro', id: m.id, registro });
}

/**
 * Los documentos de un expediente ya mirado: se vuelven a abrir solo los archivos con páginas de texto, y de cada uno solo
 * esas páginas. El texto se usa acá y se tira: vuelve el registro de documentos (tipos, fechas, páginas, coincidencias).
 */
async function leerDocumentos(m) {
  const deps = { pdfjsLib: await pdfjs(), T: self.PierriTomos, X: self.PierriTexto, S: self.PierriSIA, D: self.PierriDisco };
  const archivos = (m.archivos || []).map(a => Object.assign({}, a, { archivo: undefined, async leer() {
    const bytes = new Uint8Array(await a.archivo.arrayBuffer());
    responder({ tipo: 'leido', id: m.id });
    return { bytes };
  } }));
  let registro;
  // Un error al leer un archivo es del disco (desconectado, sin permiso), no del PDF: la página decide qué hacer.
  try { registro = await self.PierriDocumentos.leerExpediente({ registro: m.registro, archivos, conocido: m.conocido || null, plan: m.plan }, deps); }
  catch (e) { return responder({ tipo: 'lectura', id: m.id, error: nombreError(e) }); }
  responder({ tipo: 'documentos', id: m.id, registro });
}

/**
 * El dominio de la resolución de un expediente ya mirado (disco-8): se vuelven a abrir solo las páginas de la resolución. El
 * texto se usa acá y se tira: vuelve el mismo registro con la matrícula, la cuenta, el titular registral y la afectación.
 */
async function leerDominio(m) {
  const deps = { pdfjsLib: await pdfjs(), T: self.PierriTomos, X: self.PierriTexto, S: self.PierriSIA };
  const archivos = (m.archivos || []).map(a => Object.assign({}, a, { archivo: undefined, async leer() {
    const bytes = new Uint8Array(await a.archivo.arrayBuffer());
    responder({ tipo: 'leido', id: m.id });
    return { bytes };
  } }));
  let registro;
  // Un error al leer un archivo es del disco (desconectado, sin permiso), no del PDF: la página decide qué hacer.
  try { registro = await self.PierriDisco.completarDominio({ registro: m.registro, archivos, plan: m.plan }, deps); }
  catch (e) { return responder({ tipo: 'lectura', id: m.id, error: nombreError(e) }); }
  responder({ tipo: 'registro', id: m.id, registro });
}

/**
 * La declaración jurada de un expediente ya mirado, leída por texto: se vuelven a abrir solo su página y la siguiente. El
 * texto se usa acá y se tira: vuelve el mismo registro con ddjj_leida (la fecha declarada y su página, o por qué no).
 */
async function leerDdjj(m) {
  const deps = { pdfjsLib: await pdfjs(), T: self.PierriTomos, X: self.PierriTexto, S: self.PierriSIA };
  const archivos = (m.archivos || []).map(a => Object.assign({}, a, { archivo: undefined, async leer() {
    const bytes = new Uint8Array(await a.archivo.arrayBuffer());
    responder({ tipo: 'leido', id: m.id });
    return { bytes };
  } }));
  let registro;
  try { registro = await self.PierriDisco.completarDdjj({ registro: m.registro, archivos, plan: m.plan }, deps); }
  catch (e) { return responder({ tipo: 'lectura', id: m.id, error: nombreError(e) }); }
  responder({ tipo: 'registro', id: m.id, registro });
}

// Las listas largas (registros, documentos) llegan de a partes antes del pedido: se juntan acá, en el orden en que llegan.
const PARTES = new Map();
function juntarPartes(m) {
  if (!Array.isArray(m.partes)) return;
  const p = PARTES.get(m.id) || {};
  PARTES.delete(m.id);
  if (m.partes.includes('registros')) m.registros = p.registros || [];
  if (m.partes.includes('documentos')) m.extra = Object.assign({}, m.extra, { documentos: p.documentos || [] });
}

self.addEventListener('message', async e => {
  const m = e.data;
  if (!m || m.de !== 'pagina') return;
  if (m.tipo === 'parte') {
    const p = PARTES.get(m.id) || {};
    if (!PARTES.has(m.id)) PARTES.set(m.id, p);
    const l = p[m.campo] || (p[m.campo] = []);
    for (const x of m.lista || []) l.push(x);
    return;
  }
  juntarPartes(m);
  try {
    if (m.tipo === 'preparar') {
      PLANILLA = m.planilla instanceof Map ? m.planilla : null;
      LISTADO = m.listado && Array.isArray(m.listado.filas) ? m.listado : null;
      LIMITE = Number(m.limiteMs) || null;
      // También el worker de pdf.js, que pdf.js cargaría al abrir el primer PDF: si esa descarga falla una vez, pdf.js se
      // la guarda y todo lo que mire este proceso saldría «dañado». Cargado acá, un corte de red es un arranque fallido.
      const lib = await pdfjs();
      if (!self.pdfjsWorker) self.pdfjsWorker = await import(lib.GlobalWorkerOptions.workerSrc);
      responder({ tipo: 'listo' });
    } else if (m.tipo === 'archivo') await diagnosticar(m);
    else if (m.tipo === 'carpeta') await diagnosticarCarpeta(m);
    else if (m.tipo === 'documentos') await leerDocumentos(m);
    else if (m.tipo === 'dominio') await leerDominio(m);
    else if (m.tipo === 'ddjj') await leerDdjj(m);
    else if (m.tipo === 'listado') {
      if (!self.XLSX) importScripts('vendor/xlsx/xlsx.full.min.js');
      responder({ tipo: 'listado', id: m.id, listado: self.PierriDisco.leerListadoSipo(m.bytes, self.XLSX) });
    } else if (m.tipo === 'resumen') {
      responder({ tipo: 'resumen', id: m.id, texto: self.PierriDisco.resumenDiagnostico(m.registros, Object.assign({}, m.extra, { Docs: self.PierriDocumentos })) });
    } else if (m.tipo === 'revision') {
      responder({ tipo: 'revision', id: m.id, muestra: self.PierriDisco.muestraRevision(m.registros, Object.assign({}, m.extra, { Docs: self.PierriDocumentos }), m.respuestas) });
    }
  } catch (err) {
    // Solo el nombre del error: el mensaje podría traer un pedazo del archivo.
    responder({ tipo: 'error', id: m.tipo === 'preparar' ? 'preparar' : m.id, error: nombreError(err) });
  }
});
