/*
 * Relevamiento Ley Pierri — versión web
 * Ley 24.374 / Ley 8932 · Escribanía General de Gobierno de Córdoba
 * Diseño y desarrollo: Baltasar Corna Fantin, 2026.
 */
/**
 * pierri_web.js — hace en el navegador lo que en el kit hace pierri.js, para que el Tablero ande desde un link
 * (GitHub Pages) sin programa instalado. El Tablero le pide todo con api(ruta) como si fuera el servidor.
 *
 * Los datos viven en el mismo repositorio público, cifrados. Tres llaves:
 *   - la llave de los datos (DEK, AES-256-GCM) cifra el relevamiento;
 *   - cada usuario tiene un par de llaves (ECDH P-256). La privada va cifrada con una llave que sale de su usuario y su
 *     contraseña (PBKDF2-SHA256, 600.000 vueltas, con una sal del sitio). La DEK se le entrega cifrada con su pública;
 *   - la bóveda del administrador (AK) guarda la lista de usuarios y el registro de cambios. No guarda contraseñas,
 *     ni llaves que abran datos, ni el token de GitHub.
 *
 * Archivos de la rama principal (la que publica la página), todos en datos/:
 *   usuarios.json      { v, iteraciones, sal, usuarios: [ { priv, dek } ] } — una entrada por usuario activo, mezcladas,
 *                      sin nombres ni identificadores: al ingresar se prueba con cuál abre la contraseña.
 *   admin.enc          la bóveda, cifrada con AK; AK va cifrada con la pública del administrador.
 *   relevamiento.enc   el JSON que exporta el kit ("Guardar JSON"), comprimido y cifrado con la DEK.
 *   indice.json        la lista de las lecturas hechas en la web (sin datos: solo nombres de archivo).
 *   lecturas/NNNN.enc  lo leído en la web: { registros, archivos } — las resoluciones y, por cada PDF, dónde quedó
 *                      guardado y con qué llave se abre.
 *   revisiones.enc     las correcciones hechas en la web: { id de la resolución: revisión }. Van aparte para que subir
 *                      de nuevo el JSON del kit no las pise: se aplican encima, y si el kit tiene una más nueva, manda esa.
 *   padron.enc, inventario.enc, catastro.enc   el Padrón del Registro, el inventario de la UEST y las parcelas ya
 *                      consultadas en Catastro. Todo lo que sale de cruzarlos se calcula al mirar, no se guarda.
 *   sia.enc            la planilla de trámites de la UEST (SIA), solo las columnas que sirven (pierri_sia.js): con ella
 *                      se estima la posesión de los expedientes que todavía no tienen su resolución leída.
 *   criterio.enc       el criterio de antigüedad (regla, fecha de corte, margen del borde). Lo fija el administrador y vale
 *                      para todos; manda sobre el que traiga el JSON del kit.
 *   Todos los .enc van comprimidos y cifrados con la DEK.
 *
 * Rama "pdf" (no se publica en la página): los PDF originales, cifrados uno por uno con una llave propia y
 * agrupados en paquetes p/<azar>.bin. La llave y la posición de cada PDF están en las lecturas, que van cifradas con
 * la DEK: sin entrar al sistema, un paquete es ruido. Al cambiar la DEK no hace falta volver a cifrar los paquetes
 * (pesan gigas): alcanza con volver a cifrar las lecturas. Quien tuvo acceso antes pudo ver esos PDF, igual que antes.
 *
 * Reglas:
 *   - Hay un solo administrador y es el único que escribe, con un token de GitHub que queda solo en su computadora.
 *     Adivinar su contraseña da lectura, no escritura.
 *   - Cada escritura se arma leyendo el estado último del repositorio (no lo que tiene la pestaña) y va en un único
 *     commit sobre ese estado; si alguien escribió en el medio, se vuelve a armar.
 *   - Desactivar a alguien, cambiarle la contraseña o cambiar la del administrador cambia la DEK y vuelve a cifrar
 *     todo lo cifrado con ella: las contraseñas viejas no abren nada de lo que se guarde después. Lo anterior queda en
 *     el historial. La excepción es la llave del disco (LLD, ver «El disco»): no cambia, para que lo mirado en la
 *     computadora del disco se siga abriendo, así que la contraseña vieja del administrador, con su bóveda del historial,
 *     abre también lo que esa computadora guarde después del cambio.
 *
 * La sesión vive solo en la memoria de la página: no se guarda en el navegador. Al recargar o cerrar, hay que volver a
 * ingresar. La llave privada se importa como no extraíble. El token de GitHub se guarda en esta computadora pero
 * cifrado con una llave que sale de la contraseña del administrador: los demás sitios de la cuenta en github.io (que
 * comparten el almacenamiento del navegador) no pueden usarlo.
 */
(function () {
  'use strict';
  const ITER = 600000;
  const CLAVE_MINIMA = 12;
  const LARGO_CARGA = 512;   // todas las entregas de la DEK miden lo mismo: no se distingue al administrador
  const ROLES = { admin: 'Administración', editor: 'Revisión', veedor: 'Consulta' };
  // En la web solo el administrador escribe (es el único con permiso de GitHub). Los perfiles de los demás quedan
  // guardados para cuando haya más funciones.
  const PERMISOS = { ver: ['veedor', 'editor', 'admin'], revisar: ['admin'], cargar: ['admin'], administrar: ['admin'] };
  const RUTAS = { usuarios: 'datos/usuarios.json', datos: 'datos/relevamiento.enc', admin: 'datos/admin.enc', indice: 'datos/indice.json',
    revisiones: 'datos/revisiones.enc', padron: 'datos/padron.enc', inventario: 'datos/inventario.enc', catastro: 'datos/catastro.enc',
    instrucciones: 'datos/modelo.enc', completadas: 'datos/completadas.enc', sia: 'datos/sia.enc', criterio: 'datos/criterio.enc',
    controles: 'datos/controles.enc', discoRes: 'datos/disco_resultados.enc', discoDj: 'datos/disco_ddjj.enc' };
  const CLAVE_TOKEN = 'pierri_web_token';
  // La clave de API de Anthropic, como el token: solo en esta computadora y cifrada con la contraseña del administrador.
  const CLAVE_API = 'pierri_web_clave_api', CLAVE_MODELO = 'pierri_web_modelo';
  // Haiku 5.5 es el de la lectura con IA del disco (el piloto: MODELO_PILOTO de pierri_piloto.js; Sonnet 5.5, solo para
  // comparar en los de control, MODELO_COMPARA); el botón de los PDF
  // cargados sigue con el que se elige en Configuración (de fábrica, Haiku 4.5).
  const MODELOS = ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-sonnet-5-5'];
  const LOTE_MODELO = 15;   // resoluciones por cada guardado al completar con el modelo
  const REPO = window.PIERRI_WEB_REPO || repoDesdeDireccion();
  const RAMA_PDF = REPO.ramaPdf || 'pdf';
  const AVISO_DEMORA = 'Si te acaban de crear el usuario o cambiar la contraseña, esperá unos minutos: GitHub tarda en publicar los cambios.';
  const FECHA_CORTE = '2006-01-01';
  const PDF_MAXIMO = 60 * 1024 * 1024;       // un PDF cifrado tiene que entrar en un solo envío a GitHub (100 MB en base64)
  const PAQUETE = 30 * 1024 * 1024;          // los PDF se suben en paquetes de hasta 30 MB (40 MB en base64)
  // Se guarda en GitHub cada 60 MB de PDF leídos o cada 250 archivos, lo que llegue primero: lo leído no espera al final.
  // Cada tanda son 12 o 13 escrituras (2 o 3 paquetes); 7.000 PDF son unas 35 tandas, unas 450 de las 500 escrituras por
  // hora que permite GitHub si la carga entera dura menos de una hora. Si se pasa, GitHub pide una pausa y se espera.
  const TANDA_BYTES = 60 * 1024 * 1024;
  const TANDA_ARCHIVOS = 250;
  const LECTURA_MAXIMA = 1500 * 1024;        // una lectura cifrada que pasa este tamaño se cierra y se empieza otra
  const TIPOS = ['RESOLUCION_INSCRIPCION', 'RESOLUCION_RECTIFICA', 'RESOLUCION_DESESTIMA', 'RESOLUCION_CANCELA', 'RESOLUCION_TRAMITE', 'RESOLUCION_SUSPENDE', 'CEDULA_NOTIFICACION'];

  function repoDesdeDireccion() {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
    return { owner: m ? m[1] : '', repo: location.pathname.split('/').filter(Boolean)[0] || '', rama: 'main' };
  }
  const ahora = () => new Date().toISOString();
  const dormir = ms => new Promise(r => setTimeout(r, ms));
  const mb = n => (n / 1024 / 1024).toLocaleString('es-AR', { maximumFractionDigits: 1 }) + ' MB';
  /** Avisa al Tablero cómo va una tarea larga (leer, subir, esperar a GitHub). */
  let PROGRESO = '';   // lo último que se avisó: vuelve a mostrarse después de una espera
  function progreso(texto, deEspera) {
    if (!deEspera) PROGRESO = texto;
    try { window.dispatchEvent(new CustomEvent('pierri-web-progreso', { detail: texto })); } catch (e) { /* sin pantalla */ }
  }
  let OCUPADO = 0;
  async function ocupado(fn) { OCUPADO++; try { return await fn(); } finally { OCUPADO--; } }

  // ───────────── Cifrado ─────────────
  const te = new TextEncoder(), td = new TextDecoder();
  const S = crypto.subtle;
  const EC = { name: 'ECDH', namedCurve: 'P-256' };
  const azar = n => crypto.getRandomValues(new Uint8Array(n));
  const hex = u8 => Array.from(u8, b => b.toString(16).padStart(2, '0')).join('');
  function b64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  function desb64(s) { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; }
  async function derivar(usuario, clave, sal) {
    const base = await S.importKey('raw', te.encode(usuario + '\u0000' + String(clave).normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await S.deriveBits({ name: 'PBKDF2', salt: sal, iterations: ITER, hash: 'SHA-256' }, base, 256));
  }
  const llaveAES = raw => S.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  async function cifrar(raw, bytes, llave) {
    const iv = azar(12);
    return { iv: b64(iv), datos: b64(new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv }, llave || await llaveAES(raw), bytes))) };
  }
  async function descifrar(raw, sobre, llave) {
    return new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: desb64(sobre.iv) }, llave || await llaveAES(raw), desb64(sobre.datos)));
  }
  async function parNuevo() {
    const k = await S.generateKey(EC, true, ['deriveBits']);
    return { priv: new Uint8Array(await S.exportKey('pkcs8', k.privateKey)), pub: new Uint8Array(await S.exportKey('raw', k.publicKey)) };
  }
  async function llaveCompartida(privada, publica) {
    const bits = new Uint8Array(await S.deriveBits({ name: 'ECDH', public: publica }, privada, 256));
    const base = await S.importKey('raw', bits, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('relevamiento-pierri') }, base, 256));
  }
  /** Cifra para el dueño de una llave pública (ECDH con una llave efímera + HKDF + AES-GCM). */
  async function sellarPara(pubRaw, bytes) {
    const eph = await S.generateKey(EC, true, ['deriveBits']);
    const k = await llaveCompartida(eph.privateKey, await S.importKey('raw', pubRaw, EC, false, []));
    return Object.assign({ e: b64(new Uint8Array(await S.exportKey('raw', eph.publicKey))) }, await cifrar(k, bytes));
  }
  /** Abre lo sellado para una llave privada (CryptoKey no extraíble). */
  async function abrirCon(priv, sobre) {
    return descifrar(await llaveCompartida(priv, await S.importKey('raw', desb64(sobre.e), EC, false, [])), sobre);
  }
  const importarPriv = bytes => S.importKey('pkcs8', bytes, EC, false, ['deriveBits']);
  /** Llaves para guardar el token y la clave de API en esta computadora: salen de la llave de la contraseña del administrador. */
  async function llaveLocal(kek, uso) {
    const base = await S.importKey('raw', kek, 'HKDF', false, ['deriveKey']);
    return S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('relevamiento-pierri:' + uso) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  const llaveToken = kek => llaveLocal(kek, 'token');
  const llaveApi = kek => llaveLocal(kek, 'api');
  function rellenar(texto, n) {
    const b = te.encode(texto);
    if (b.length > n) throw new Error('El nombre es demasiado largo.');
    const u = new Uint8Array(n).fill(32); u.set(b); return u;
  }
  /** La huella de un PDF: la misma que usa el kit (SHA-1, 16 caracteres), para reconocer el mismo archivo en los dos. */
  async function huella(bytes) { return hex(new Uint8Array(await S.digest('SHA-1', bytes))).slice(0, 16); }
  const flujo = (bytes, t) => new Response(new Blob([bytes]).stream().pipeThrough(t));
  const comprimir = async texto => new Uint8Array(await flujo(te.encode(texto), new CompressionStream('gzip')).arrayBuffer());
  const descomprimir = bytes => flujo(bytes, new DecompressionStream('gzip')).text();
  /** Ningún texto de los datos puede formar etiquetas HTML: < y > se cambian por ‹ ›. Es una red de seguridad además del escape del Tablero. */
  function limpiar(v) {
    if (typeof v === 'string') return /[<>]/.test(v) ? v.replace(/</g, '‹').replace(/>/g, '›') : v;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = limpiar(v[i]); return v; }
    if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = limpiar(v[k]); return v; }
    return v;
  }
  function mezclar(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  const normUsuario = u => String(u || '').trim().toLowerCase();
  function validarUsuario(u) { if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw new Error('El usuario va en minúsculas, sin espacios, de 3 a 40 caracteres (letras, números, punto, guion).'); }
  function validarClave(c) {
    const n = [...String(c || '')].length;
    if (n < CLAVE_MINIMA) throw new Error(`La contraseña debe tener al menos ${CLAVE_MINIMA} caracteres.`);
    if (n > 128) throw new Error('La contraseña no puede superar los 128 caracteres.');
  }

  // ───────────── Repositorio ─────────────
  /** Hasta qué hora frenó GitHub los pedidos ("14:33"), según lo que avisa en la respuesta; null si no lo dice. */
  function hastaCuando(h) {
    if (!h || typeof h.get !== 'function') return null;
    const ra = Number(h.get('retry-after')), reset = Number(h.get('x-ratelimit-reset'));
    // x-ratelimit-reset dice cuándo se renueva el cupo por hora: solo vale si ese cupo se agotó. Con un límite secundario
    // (cupo libre y sin retry-after) no se sabe la hora, y el aviso dice "esperá unos minutos".
    const t = ra > 0 ? Date.now() + ra * 1000 : reset > 0 && h.get('x-ratelimit-remaining') === '0' ? reset * 1000 : null;
    return t ? new Date(t + 59999).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }) : null;   // redondeado al minuto siguiente
  }
  function errorGitHub(status, j, h) {
    if (status === 429 || /rate limit/i.test(String((j && j.message) || ''))) {
      const hora = hastaCuando(h);
      return hora ? `GitHub frenó los pedidos hasta las ${hora} (límite de uso). Probá después de esa hora: lo ya guardado no se pierde.`
        : 'GitHub frenó los pedidos por un rato (límite de uso). Esperá unos minutos y volvé a intentar: lo ya guardado no se pierde.';
    }
    if (status === 401) return 'GitHub no acepta el token: está vencido, revocado o mal copiado. Cargá uno nuevo en Configuración.';
    if (status === 403) return 'El token no tiene permiso de escritura sobre este repositorio (Contents: Read and write).';
    if (status === 404) return 'GitHub no encuentra el repositorio con ese token: revisá que el token incluya este repositorio.';
    if (status >= 500) return `GitHub tuvo una falla de su lado (${status}). No es el token ni tus datos: probá de nuevo en un rato; lo ya guardado no se pierde.`;
    return 'GitHub respondió ' + status + (j && j.message ? ` («${String(j.message).slice(0, 120)}»)` : '') + '.';
  }
  async function red(url, opciones) {
    try { return await fetch(url, opciones); }
    catch (e) { const x = new Error('No hay conexión con GitHub. Revisá internet y volvé a intentar.'); x.red = true; x.caido = true; throw x; }
  }
  /**
   * Cuánto esperar si GitHub pidió una pausa (límite de pedidos). null si no es eso, o si la espera es tan larga que
   * conviene avisar y cortar. GitHub pide no más de 80 escrituras por minuto y 500 por hora.
   */
  function esperaPedida(r, j) {
    const limite = r.status === 429 || (r.status === 403 && (r.headers.get('retry-after') || /rate limit/i.test(String((j && j.message) || ''))));
    if (!limite) return null;
    const ra = Number(r.headers.get('retry-after'));
    if (ra > 0) return ra > 900 ? null : ra * 1000;
    const reset = Number(r.headers.get('x-ratelimit-reset'));
    if (r.headers.get('x-ratelimit-remaining') === '0' && reset) { const ms = reset * 1000 - Date.now() + 1000; return ms > 15 * 60 * 1000 ? null : Math.max(ms, 1000); }
    return 60000;
  }
  // En las cargas grandes, GitHub pide dejar al menos un segundo entre escrituras.
  const RITMO = { ultimo: 0, minimo: 0 };
  /**
   * Una falla momentánea de GitHub (500 a 504) se reintenta sola hasta tres veces, a los 5, 15 y 30 segundos. No en el
   * avance de la rama (PATCH): si GitHub lo aplicó y contestó mal, repetirlo podría duplicar el cambio; ese lo resuelve
   * la transacción, que vuelve a leer el estado.
   */
  async function esperar5xx(r, fallas) {
    if (r.status < 500 || r.status > 504 || fallas >= 3) return false;
    const s = [5, 15, 30][fallas];
    progreso(`GitHub tuvo una falla momentánea: reintento en ${s} segundos…`, true);
    await dormir(s * 1000);
    progreso(PROGRESO, true);
    return true;
  }
  async function gh(token, metodo, ruta, cuerpo) {
    for (let intento = 0, fallas5xx = 0; ; intento++) {
      if (metodo !== 'GET' && RITMO.minimo) { const falta = RITMO.ultimo + RITMO.minimo - Date.now(); if (falta > 0) await dormir(falta); RITMO.ultimo = Date.now(); }
      const r = await red(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}${ruta}`, {
        method: metodo, cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      const espera = esperaPedida(r, j);
      if (espera != null && intento < 6) {
        progreso(`GitHub pidió una pausa: sigo solo en ${Math.ceil(espera / 1000)} segundos…`, true);
        await dormir(espera); progreso(PROGRESO, true); continue;
      }
      if (metodo !== 'PATCH' && await esperar5xx(r, fallas5xx)) { fallas5xx++; continue; }
      const e = new Error(errorGitHub(r.status, j, r.headers)); e.status = r.status; e.caido = r.status >= 500; throw e;
    }
  }
  /** Lee un archivo en un commit dado por la API (lo último de verdad). Devuelve null si no existe. */
  async function leerEn(token, ruta, ref) {
    let r;
    for (let fallas = 0; ; fallas++) {
      r = await red(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}/contents/${ruta}?ref=${encodeURIComponent(ref)}`,
        { headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' });
      if (!(await esperar5xx(r, fallas))) break;
    }
    if (r.status === 404) return null;
    if (!r.ok) { const e = new Error(errorGitHub(r.status, await r.json().catch(() => ({})), r.headers)); e.status = r.status; e.caido = r.status >= 500; throw e; }
    return r.text();
  }
  /** Lee un archivo de la página publicada. Lo nuevo puede tardar unos minutos en aparecer. */
  async function leerPublicado(ruta) {
    const r = await red(ruta + '?v=' + Date.now(), { cache: 'no-store' });
    if (r.status === 404) return null;
    // GitHub caído o desbordado: un mensaje en castellano llano, y marcado (caido) para que la pantalla ofrezca probar de nuevo.
    if (r.status >= 500 || r.status === 429 || r.status === 408) { const e = new Error('GitHub no está respondiendo: probá de nuevo en unos minutos.'); e.status = r.status; e.caido = true; throw e; }
    if (!r.ok) { const e = new Error('No se pudo leer ' + ruta + ' (respuesta ' + r.status + ').'); e.status = r.status; throw e; }
    return r.text();
  }
  /**
   * Una escritura: lee el estado del último commit, arma los archivos con construir(estado) y los guarda en un único
   * commit hijo de ese. Si en el medio alguien escribió, GitHub rechaza el avance de la rama y se vuelve a armar todo.
   */
  async function transaccion(construir, mensaje) {
    const token = tokenGuardado();
    if (!token) throw new Error('Falta el permiso de GitHub para guardar: cargalo en Configuración.');
    for (let intento = 0; intento < 4; intento++) {
      const head = await punta(token);
      const base = await gh(token, 'GET', `/git/commits/${head}`);
      const estado = { token, head, leer: ruta => leerEn(token, ruta, head) };
      const archivos = await construir(estado);
      const arbol = [];
      for (const [ruta, texto] of Object.entries(archivos)) {
        const blob = await gh(token, 'POST', '/git/blobs', { content: texto, encoding: 'utf-8' });
        arbol.push({ path: ruta, mode: '100644', type: 'blob', sha: blob.sha });
      }
      const t = await gh(token, 'POST', '/git/trees', { base_tree: base.tree.sha, tree: arbol });
      const c = await gh(token, 'POST', '/git/commits', { message: mensaje, tree: t.sha, parents: [head] });
      try { if (await avanzarRama(token, REPO.rama, head, c.sha)) return estado; }
      catch (e) {
        if (e.red) throw new Error('Se cortó la conexión justo al guardar y no se sabe si quedó. Volvé a intentar: guardar dos veces lo mismo no duplica nada.');
        throw e;
      }
    }
    throw new Error('GitHub no aceptó el cambio: alguien más estaba guardando al mismo tiempo, varias veces seguidas. Volvé a tocar en un rato: lo ya guardado no se pierde.');
  }
  /**
   * Mueve la rama al commit nuevo. GitHub contesta 422 tanto si otro guardó en el medio (hay que rearmar el commit
   * sobre lo nuevo) como si recibió demasiados cambios seguidos ("the endpoint has been spammed": hay que esperar).
   * Se distinguen mirando la rama. true: quedó guardado; false: otro guardó en el medio.
   */
  const PAUSAS_RAMA = [5, 15, 30, 60];
  async function avanzarRama(token, rama, head, sha) {
    for (let i = 0; ; i++) {
      try { await gh(token, 'PATCH', `/git/refs/heads/${encodeURIComponent(rama)}`, { sha, force: false }); return true; }
      catch (e) {
        if (e.red || (e.status !== 422 && e.status !== 409)) throw e;
        const ahora = await punta(token, rama);
        if (ahora === sha) return true;
        if (ahora !== head) return false;
        if (i >= PAUSAS_RAMA.length) throw new Error(`GitHub no aceptó el cambio ni después de esperar dos minutos: ${e.message} Esperá unos minutos y volvé a tocar: lo ya guardado no se pierde.`);
        progreso(`GitHub pidió ir más despacio: vuelvo a guardar en ${PAUSAS_RAMA[i]} segundos…`, true);
        await dormir(PAUSAS_RAMA[i] * 1000); progreso(PROGRESO, true);
      }
    }
  }
  /** El último commit de una rama (la principal si no se dice otra). */
  async function punta(token, rama) {
    const r = rama || REPO.rama;
    try { return (await gh(token, 'GET', `/git/ref/heads/${encodeURIComponent(r)}`)).object.sha; }
    catch (e) {
      if (e.status !== 404) throw e;
      if (r !== REPO.rama) { e.sinRama = true; throw e; }
      throw new Error(`No encuentro la rama "${r}" en el repositorio (o el token no incluye este repositorio).`);
    }
  }
  /**
   * Sube paquetes de PDF cifrados a la rama de los PDF, que no se publica en la página. La crea la primera vez.
   * Los paquetes se suben una sola vez; si otro guardado se cruza, solo se rearma el commit. Devuelve el commit.
   */
  async function subirPaquetes(token, paquetes) {
    const arbol = [];
    for (let i = 0; i < paquetes.length; i++) {
      const p = paquetes[i];
      progreso(`Subiendo los PDF cifrados a GitHub: paquete ${i + 1} de ${paquetes.length} (${p.n} archivo${p.n === 1 ? '' : 's'}, ${mb(p.bytes.length)})…`);
      const blob = await gh(token, 'POST', '/git/blobs', { content: b64(p.bytes), encoding: 'base64' });
      arbol.push({ path: p.ruta, mode: '100644', type: 'blob', sha: blob.sha });
    }
    for (let intento = 0; intento < 4; intento++) {
      let head = null, arbolBase = null;
      try { head = await punta(token, RAMA_PDF); arbolBase = (await gh(token, 'GET', `/git/commits/${head}`)).tree.sha; }
      catch (e) { if (!e.sinRama) throw e; }
      const t = await gh(token, 'POST', '/git/trees', arbolBase ? { base_tree: arbolBase, tree: arbol } : { tree: arbol });
      const c = await gh(token, 'POST', '/git/commits', { message: 'PDF cifrados', tree: t.sha, parents: head ? [head] : [] });
      try {
        if (head) { if (await avanzarRama(token, RAMA_PDF, head, c.sha)) return c.sha; continue; }
        await gh(token, 'POST', '/git/refs', { ref: `refs/heads/${RAMA_PDF}`, sha: c.sha });
        return c.sha;
      } catch (e) {
        if (e.red) throw new Error('Se cortó la conexión justo al guardar los PDF. Volvé a intentar: lo que ya estaba guardado no se pierde.');
        if (e.status === 422 || e.status === 409) continue;
        throw e;
      }
    }
    throw new Error('GitHub no aceptó los PDF: otra carga se cruzó varias veces. Volvé a intentar.');
  }
  /** Trae un PDF guardado: solo su tramo del paquete (pedido por rango), y lo descifra. */
  async function traerPDF(a) {
    const p = a.pdf;
    const url = `https://raw.githubusercontent.com/${REPO.owner}/${REPO.repo}/${p.commit}/${p.pack}`, rango = { Range: `bytes=${p.off}-${p.off + p.len - 1}` };
    // El paquete no cambia nunca (va por commit): se aprovecha lo guardado en el navegador. Pero si lo guardado es un
    // error (pedido antes de que GitHub lo tuviera), se vuelve a pedir sin usarlo.
    let r = await red(url, { headers: rango, cache: 'force-cache' });
    if (!r.ok) r = await red(url, { headers: rango, cache: 'reload' });
    for (let fallas = 0; await esperar5xx(r, fallas); fallas++) r = await red(url, { headers: rango, cache: 'reload' });
    if (!r.ok) throw new Error(`GitHub no devolvió el PDF (respuesta ${r.status}). Si recién lo cargaste, esperá unos cinco minutos y volvé a probar.`);
    let u = new Uint8Array(await r.arrayBuffer());
    if (r.status === 200 && u.length !== p.len) u = u.subarray(p.off, p.off + p.len);   // el servidor mandó el paquete entero
    return new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: desb64(p.iv) }, await llaveAES(desb64(p.k)), u));
  }

  // ───────────── Token y sesión (en memoria; con «Mantener la sesión abierta», también en IndexedDB hasta la medianoche) ─────────────
  let SESION = null;
  const sesion = () => SESION;
  function guardarSesion(s) { SESION = s; }
  const tokenGuardado = () => (SESION && SESION.token) || '';
  /** Guarda el token cifrado en esta computadora (y lo deja en la sesión). Con '' lo borra. */
  async function guardarToken(s, t) { s.token = t || ''; await guardarSecreto(CLAVE_TOKEN, s.token, s.llaveToken); }
  async function leerToken(llave) { return leerSecreto(CLAVE_TOKEN, llave); }
  async function guardarClaveApi(s, k) { s.claveApi = k || ''; await guardarSecreto(CLAVE_API, s.claveApi, s.llaveApi); }
  async function guardarSecreto(nombre, valor, llave) {
    try {
      if (!valor) { localStorage.removeItem(nombre); return; }
      localStorage.setItem(nombre, JSON.stringify(await cifrar(null, te.encode(valor), llave)));
    } catch (e) { /* sin almacenamiento: queda solo en la sesión */ }
  }
  async function leerSecreto(nombre, llave) {
    try { const t = localStorage.getItem(nombre); return t ? td.decode(await descifrar(null, JSON.parse(t), llave)) : ''; }
    catch (e) { return ''; }   // de otra contraseña u otro usuario: no sirve
  }
  /**
   * «Mantener la sesión abierta en esta computadora»: la sesión sobrevive a recargar y a cerrar la pestaña hasta las 23:59
   * del día en que se ingresó (la hora de esta computadora); al día siguiente pide la contraseña. Se guarda lo mínimo, en
   * IndexedDB (nunca en localStorage ni sessionStorage) y sin nada que se pueda sacar: la llave privada del usuario y, si es
   * el administrador, las dos llaves locales (la del token y la de la clave de API), todas CryptoKey NO extraíbles
   * (IndexedDB las guarda por clon estructurado y siguen sin poder exportarse); el usuario, su nombre y su perfil; el
   * vencimiento, y la huella (SHA-256) de la llave de los datos. Nunca la contraseña ni bytes de llaves. Al abrir, la llave
   * privada vuelve a abrir la lista de usuarios publicada, como al ingresar: si la contraseña cambió o el usuario se
   * desactivó, ya no abre nada; si la llave de los datos rotó, la huella no coincide. En los dos casos, y si venció, se
   * borra y se pide la contraseña. «Cerrar sesión» la borra en el acto. El token de GitHub sigue como siempre (cifrado).
   */
  const BD_SESION = 'pierri_sesion', ALMACEN_SESION = 'sesion', CLAVE_SESION = 'actual';
  /** Las 23:59:59 del día de t, en la hora de esta computadora. */
  function finDelDia(t) { const d = new Date(t); d.setHours(23, 59, 59, 999); return d.getTime(); }
  async function huellaDek(dekB64) { return hex(new Uint8Array(await S.digest('SHA-256', desb64(dekB64)))); }
  /** Una operación sobre la base de la sesión guardada. Solo guardar la crea: leer o borrar sin que exista no deja una base vacía. */
  function bdSesion(modo, fn) {
    return new Promise((ok, mal) => {
      const r = indexedDB.open(BD_SESION, 1);
      r.onupgradeneeded = () => { if (modo === 'readwrite' && fn.crea) r.result.createObjectStore(ALMACEN_SESION); else r.transaction.abort(); };
      r.onerror = () => mal(r.error);
      r.onsuccess = () => {
        const db = r.result, tx = db.transaction(ALMACEN_SESION, modo), q = fn(tx.objectStore(ALMACEN_SESION));
        tx.oncomplete = () => { db.close(); ok(q ? q.result : undefined); };
        tx.onerror = tx.onabort = () => { db.close(); mal(tx.error); };
      };
    });
  }
  /** Guarda la sesión para no pedir la contraseña hasta la medianoche. priv: la llave privada (CryptoKey no extraíble). */
  async function recordarSesion(s, priv) {
    const g = { v: 1, usuario: s.usuario, nombre: s.nombre, rol: s.rol, priv, vence: finDelDia(Date.now()), huella: await huellaDek(s.dek) };
    if (s.rol === 'admin') { g.llaveToken = s.llaveToken; g.llaveApi = s.llaveApi; }
    if (![g.priv, g.llaveToken, g.llaveApi].every(k => k === undefined || (k instanceof CryptoKey && !k.extractable))) throw new Error('llave extraíble');
    await bdSesion('readwrite', Object.assign(st => st.put(g, CLAVE_SESION), { crea: true }));
    s.vence = g.vence;
  }
  async function olvidarSesion() { try { await bdSesion('readwrite', st => st.delete(CLAVE_SESION)); } catch (e) { /* sin IndexedDB: no había nada guardado */ } }
  /**
   * Al abrir la página sin sesión: si hay una guardada y sigue valiendo, entra con ella. Si venció o ya no sirve (contraseña
   * cambiada, usuario desactivado, llave de los datos rotada, algo que no es lo que guardó esta página), la borra y devuelve
   * false: se muestra el ingreso normal. Sin red, devuelve false sin borrarla.
   */
  async function retomarSesion() {
    let g;
    try { g = await bdSesion('readonly', st => st.get(CLAVE_SESION)); } catch (e) { return false; }
    if (!g) return false;
    const ahoraMs = Date.now(), esLlave = k => k instanceof CryptoKey && !k.extractable;
    if (!(g.v === 1 && typeof g.usuario === 'string' && esLlave(g.priv) && typeof g.huella === 'string' && Number(g.vence) > ahoraMs && Number(g.vence) <= finDelDia(ahoraMs)
      && (g.rol !== 'admin' || (esLlave(g.llaveToken) && esLlave(g.llaveApi))))) { await olvidarSesion(); return false; }
    let txt;
    try { txt = await leerPublicado(RUTAS.usuarios); } catch (e) { return false; }
    if (!txt) { await olvidarSesion(); return false; }
    let carga = null;
    for (const e of JSON.parse(txt).usuarios || []) {
      try { const c = JSON.parse(td.decode(await abrirCon(g.priv, e.dek)).trim()); if (c.u === g.usuario) { carga = c; break; } } catch (err) { /* no es la suya */ }
    }
    if (!carga) { await olvidarSesion(); return false; }   // la contraseña cambió o el usuario ya no está activo
    const s = { usuario: g.usuario, nombre: carga.n, rol: carga.r, dek: carga.k, vence: Number(g.vence) };
    if (carga.r === 'admin') {
      if (g.rol !== 'admin') { await olvidarSesion(); return false; }
      Object.assign(s, { priv: g.priv, llaveToken: g.llaveToken, llaveApi: g.llaveApi });
      s.claveApi = await leerSecreto(CLAVE_API, s.llaveApi);
      s.token = await leerToken(s.llaveToken);
      if (s.token) {   // lo último de verdad, como al ingresar
        try { s.dek = b64((await abrirEstado(await estadoFresco(s.token), s)).dek); }
        catch (e) { if (/cambió en otra sesión/.test(e.message)) { await olvidarSesion(); return false; } }
      }
    }
    if (await huellaDek(s.dek) !== g.huella) { await olvidarSesion(); return false; }   // la llave de los datos rotó
    guardarSesion(s); CACHE = null; perderPendiente();
    return true;
  }
  /** La sesión guardada vence a la medianoche: pasada esa hora, la página pide la contraseña (aunque haya quedado abierta). */
  function vencida(s) { return !!(s && s.vence && Date.now() > s.vence); }
  const cortarVencida = () => cortarSesion('La sesión de ayer terminó: volvé a ingresar con tu contraseña.', 'La sesión guardada dura hasta la medianoche del día en que se ingresó. Volvé a ingresar con tu contraseña.');

  const puede = (s, p) => !!s && (PERMISOS[p] || []).includes(s.rol);
  function exigir(p) {
    const s = sesion();
    if (!s) throw new Error('Tenés que ingresar.');
    if (vencida(s)) throw cortarVencida();
    if (!puede(s, p)) throw new Error(`Tu perfil (${ROLES[s.rol] || s.rol}) no puede hacer esta operación en la versión web.`);
    return s;
  }
  function exigirToken() { if (!tokenGuardado()) throw new Error('Falta el permiso de GitHub para guardar: cargalo en Configuración.'); }
  /**
   * Corta la sesión y recarga la página a los 2,5 segundos. El motivo queda anotado para la pantalla de ingreso: sin él,
   * la persona ve la página recargada sin saber por qué.
   */
  function cortarSesion(texto, motivo) {
    guardarSesion(null); CACHE = null; perderPendiente(); olvidarSesion();
    try { sessionStorage.setItem('pierri_motivo', motivo || texto); } catch (e) { /* sin almacenamiento */ }
    setTimeout(() => location.reload(), 2500);
    return new Error(texto);
  }

  // ───────────── Estado guardado ─────────────
  /** Del estado de un commit: la lista pública, la DEK vigente y la bóveda, abiertas con la llave del administrador. */
  async function abrirEstado(estado, s) {
    const txtU = await estado.leer(RUTAS.usuarios), txtA = await estado.leer(RUTAS.admin);
    if (!txtU || !txtA) throw new Error('El repositorio no tiene el sistema armado.');
    const lista = JSON.parse(txtU), adm = JSON.parse(txtA), priv = s.priv;
    let carga = null;
    for (const e of lista.usuarios) {
      try { const c = JSON.parse(td.decode(await abrirCon(priv, e.dek)).trim()); if (c.u === s.usuario) { carga = c; break; } } catch (err) { /* no es la suya */ }
    }
    if (!carga) throw cortarSesion('Tu contraseña cambió en otra sesión. Volvé a ingresar.', 'La página se recargó sola porque tu contraseña cambió en otra sesión (o te la cambió el administrador). Volvé a ingresar con la contraseña nueva.');
    const ak = await abrirCon(priv, adm.ak);
    const plano = await descifrar(ak, adm);   // desde la v3 va comprimida, como los demás
    const boveda = JSON.parse(adm.v >= 3 ? await descomprimir(plano) : td.decode(plano));
    return { lista, dek: desb64(carga.k), ak, boveda };
  }
  /** El estado del último commit, leído por la API (lo usa el administrador para no depender de la demora de Pages). */
  async function estadoFresco(token) { const head = await punta(token); return { leer: r => leerEn(token, r, head) }; }
  async function cargaPara(info, u, dek) {
    return sellarPara(desb64(info.pub), rellenar(JSON.stringify({ k: b64(dek), u, n: info.nombre, r: info.rol }), LARGO_CARGA));
  }
  /** usuarios.json entero desde la bóveda: una entrada por usuario activo, en orden al azar. */
  async function armarLista(boveda, sal, dek) {
    const usuarios = [];
    for (const [u, info] of Object.entries(boveda.usuarios)) if (info.activo && info.priv) usuarios.push({ priv: info.priv, dek: await cargaPara(info, u, dek) });
    return JSON.stringify({ v: 2, iteraciones: ITER, sal, usuarios: mezclar(usuarios) }, null, 1);
  }
  async function sellarBoveda(boveda, ak, pubAdmin) {
    // Comprimida: se reescribe con cada cambio y cada versión queda en el historial, que así crece mucho menos.
    return JSON.stringify(Object.assign({ v: 3, ak: await sellarPara(pubAdmin, ak) }, await cifrar(ak, await comprimir(JSON.stringify(boveda)))));
  }
  const sellarBovedaDe = (ab, s) => sellarBoveda(ab.boveda, ab.ak, desb64(ab.boveda.usuarios[s.usuario].pub));
  async function sellarDatos(dek, contenido) { return JSON.stringify(Object.assign({ v: 2 }, await cifrar(dek, await comprimir(JSON.stringify(contenido))))); }
  /** Abre un archivo cifrado con la DEK. Sin archivo, devuelve null. */
  async function abrirJSON(dek, texto) { return texto ? JSON.parse(await descomprimir(await descifrar(dek, JSON.parse(texto)))) : null; }
  async function abrirDatosTexto(dek, texto) { return (await abrirJSON(dek, texto)) || { resultados: [], resumen: {}, config: {} }; }
  /** Cambia la DEK de un archivo sin abrir su contenido. */
  async function recifrar(vieja, nueva, texto) {
    const sobre = JSON.parse(texto);
    return JSON.stringify(Object.assign({ v: sobre.v || 2 }, await cifrar(nueva, await descifrar(vieja, sobre))));
  }
  /** El índice de las lecturas de la web. Solo acepta nombres con la forma esperada. */
  function leerIndice(texto) {
    let i = null;
    try { i = texto ? JSON.parse(texto) : null; } catch (e) { i = null; }
    const lecturas = (i && Array.isArray(i.lecturas) ? i.lecturas : []).filter(r => typeof r === 'string' && /^datos\/lecturas\/\d{4,6}\.enc$/.test(r));
    return { v: 1, lecturas };
  }
  /** Todo lo que está cifrado con la DEK en un commit: lo que hay que volver a cifrar al cambiarla. */
  async function rutasCifradas(estado) {
    return [RUTAS.datos, RUTAS.revisiones, RUTAS.padron, RUTAS.inventario, RUTAS.catastro, RUTAS.instrucciones, RUTAS.completadas, RUTAS.sia, RUTAS.criterio,
      RUTAS.controles, RUTAS.discoRes, RUTAS.discoDj].concat(leerIndice(await estado.leer(RUTAS.indice)).lecturas);
  }
  function anotar(boveda, s, accion, detalle) {
    boveda.cambios = boveda.cambios || [];
    boveda.cambios.push({ fecha: ahora(), usuario: s.usuario, accion, detalle: detalle || null });
    if (boveda.cambios.length > 2000) boveda.cambios = boveda.cambios.slice(-2000);
  }
  function listaUsuarios(boveda) {
    return Object.entries(boveda.usuarios).sort(([a], [b]) => a.localeCompare(b)).map(([u, i]) => ({
      usuario: u, nombre: i.nombre, rol: i.rol, activo: i.activo ? 1 : 0, debe_cambiar: 0, creado_en: i.creado || null, ultimo_acceso: null, bloqueado_hasta: null,
    }));
  }
  /** Llaves nuevas para un usuario a partir de la contraseña que le pone el administrador. */
  async function llavesPara(u, clave, sal) {
    const par = await parNuevo(), kek = await derivar(u, clave, sal);
    const r = { pub: b64(par.pub), priv: await cifrar(kek, par.priv), privKey: await importarPriv(par.priv), kek };
    par.priv.fill(0);
    return r;
  }

  /**
   * Arma los archivos de un cambio sobre usuarios. cambio(boveda, abiertos) modifica la bóveda y devuelve
   * { rotar, rotarAdmin, detalle }. Con rotar se cambia la DEK y se vuelve a cifrar todo lo cifrado con ella; con
   * rotarAdmin, además, la AK (cuando cambian las llaves del administrador).
   */
  async function cambiarUsuarios(s, cambio, mensaje) {
    let nuevaSesion = null;
    await transaccion(async estado => {
      const ab = await abrirEstado(estado, s);
      const r = await cambio(ab.boveda, ab);
      let dek = ab.dek, ak = ab.ak;
      const archivos = {};
      if (r.rotar || r.rotarAdmin) {
        dek = azar(32);
        for (const ruta of await rutasCifradas(estado)) { const t = await estado.leer(ruta); if (t) archivos[ruta] = await recifrar(ab.dek, dek, t); }
      }
      if (r.rotarAdmin) ak = azar(32);
      const yo = ab.boveda.usuarios[s.usuario];
      archivos[RUTAS.usuarios] = await armarLista(ab.boveda, ab.lista.sal, dek);
      archivos[RUTAS.admin] = await sellarBoveda(ab.boveda, ak, desb64(yo.pub));
      nuevaSesion = Object.assign({}, s, { dek: b64(dek) }, r.sesion || {});
      return archivos;
    }, mensaje);
    if (nuevaSesion.kekNueva) {   // cambió la contraseña del administrador: el token se vuelve a cifrar con la llave nueva
      nuevaSesion.llaveToken = await llaveToken(nuevaSesion.kekNueva); nuevaSesion.llaveApi = await llaveApi(nuevaSesion.kekNueva); delete nuevaSesion.kekNueva;
      await guardarToken(nuevaSesion, s.token);
      await guardarClaveApi(nuevaSesion, s.claveApi);
    }
    guardarSesion(nuevaSesion); CACHE = null;
  }

  // ───────────── Usuarios ─────────────
  async function inicial(c) {
    const u = normUsuario(c.usuario); validarUsuario(u); validarClave(c.clave);
    const token = String(c.token || '').trim();
    if (!token) throw new Error('Falta el permiso de GitHub (token): pegalo en su campo.');
    // Todavía no se puede entrar a Configuración: si el permiso no sirve, se corrige acá mismo.
    let repo;
    try { repo = await gh(token, 'GET', ''); }
    catch (e) {
      if (e.status === 401) throw new Error('GitHub no acepta ese permiso (token): está vencido, revocado o mal copiado. Pegalo de nuevo en el campo «Permiso de GitHub», acá arriba.');
      if (e.status === 404) throw new Error('GitHub no encuentra el repositorio con ese permiso (token): revisá que lo incluya y pegalo de nuevo en el campo «Permiso de GitHub», acá arriba.');
      throw e;
    }
    if (repo.permissions && repo.permissions.push === false) throw new Error('Con ese permiso (token) no se puede escribir en este repositorio: al crearlo, dale «Contents: Read and write».');
    let sesionNueva, kekAdmin;
    guardarSesion({ token });   // provisoria: solo para que la transacción tenga el token
    try {
      await transaccion(async estado => {
        if (await estado.leer(RUTAS.usuarios)) throw new Error('El sistema ya tiene administrador. Si lo acabás de crear, esperá unos minutos a que GitHub lo publique e ingresá con tu usuario.');
        const sal = azar(16), dek = azar(32), ak = azar(32), t = ahora();
        const ll = await llavesPara(u, c.clave, sal);
        const boveda = { v: 2, usuarios: { [u]: { nombre: String(c.nombre || u).trim(), rol: 'admin', pub: ll.pub, priv: ll.priv, activo: true, creado: t } }, cambios: [] };
        sesionNueva = { usuario: u, nombre: boveda.usuarios[u].nombre, rol: 'admin', dek: b64(dek), priv: ll.privKey, token }; kekAdmin = ll.kek;
        anotar(boveda, sesionNueva, 'inicio', 'se creó el administrador');
        return {
          [RUTAS.usuarios]: await armarLista(boveda, b64(sal), dek),
          [RUTAS.admin]: await sellarBoveda(boveda, ak, desb64(ll.pub)),
          [RUTAS.datos]: await sellarDatos(dek, { fecha: t, origen: null, resumen: {}, config: {}, resultados: [] }),
        };
      }, 'Puesta en marcha');
    } catch (e) { guardarSesion(null); throw e; }
    sesionNueva.llaveToken = await llaveToken(kekAdmin); sesionNueva.llaveApi = await llaveApi(kekAdmin);
    await guardarToken(sesionNueva, token);
    guardarSesion(sesionNueva);
    return { ok: true };
  }

  async function login(c) {
    const txt = await leerPublicado(RUTAS.usuarios);
    if (!txt) throw new Error('El sistema todavía no tiene usuarios. Si lo acabás de crear, esperá unos minutos a que GitHub lo publique.');
    const lista = JSON.parse(txt), u = normUsuario(c.usuario);
    const kek = await derivar(u, c.clave || '', desb64(lista.sal));
    let priv = null, privKey = null, carga = null;
    for (const e of lista.usuarios) {
      try { priv = await descifrar(kek, e.priv); } catch (err) { continue; }
      privKey = await importarPriv(priv);
      try { carga = JSON.parse(td.decode(await abrirCon(privKey, e.dek)).trim()); } catch (err) { carga = null; }
      break;
    }
    if (!carga || carga.u !== u) throw new Error('Usuario o contraseña incorrectos. ' + AVISO_DEMORA);
    const s = { usuario: u, nombre: carga.n, rol: carga.r, dek: carga.k };
    if (carga.r === 'admin') {
      s.priv = privKey;
      s.llaveToken = await llaveToken(kek); s.llaveApi = await llaveApi(kek);
      s.claveApi = await leerSecreto(CLAVE_API, s.llaveApi);
      s.token = await leerToken(s.llaveToken);
      if (s.token) {   // lo último de verdad, aunque Pages todavía no haya publicado el último cambio
        try { s.dek = b64((await abrirEstado(await estadoFresco(s.token), s)).dek); } catch (e) { if (/cambió en otra sesión/.test(e.message)) throw new Error('Usuario o contraseña incorrectos. ' + AVISO_DEMORA); }
      }
    }
    if (priv) priv.fill(0);
    guardarSesion(s); CACHE = null; perderPendiente();
    // «Mantener la sesión abierta»: si no se puede guardar (sin IndexedDB), queda como siempre, solo en esta página.
    if (c.recordar) { try { await recordarSesion(s, privKey); } catch (e) { delete s.vence; await olvidarSesion(); } }
    else await olvidarSesion();
    return { ok: true };
  }

  async function cambiarClavePropia(c) {
    const s = exigir('administrar');   // en la web solo el administrador escribe; a los demás se la cambia él
    validarClave(c.nueva);
    await cambiarUsuarios(s, async (boveda, ab) => {
      const yo = boveda.usuarios[s.usuario];
      try { await descifrar(await derivar(s.usuario, c.actual || '', desb64(ab.lista.sal)), yo.priv); }
      catch (e) { throw new Error('La contraseña actual no es correcta.'); }
      const ll = await llavesPara(s.usuario, c.nueva, desb64(ab.lista.sal));
      Object.assign(yo, { pub: ll.pub, priv: ll.priv, actualizado: ahora() });
      anotar(boveda, s, 'cambio_clave', s.usuario);
      return { rotar: true, rotarAdmin: true, sesion: { priv: ll.privKey, kekNueva: ll.kek } };
    }, 'Actualización de usuarios');
    return { ok: true };
  }

  async function verUsuarios(s) {
    const token = tokenGuardado();
    let estado;
    if (token) estado = await estadoFresco(token);
    else estado = { leer: leerPublicado };
    return (await abrirEstado(estado, s)).boveda;
  }

  async function usuarios(metodo, c) {
    const s = exigir('administrar');
    if (metodo === 'GET') return { roles: ROLES, usuarios: listaUsuarios(await verUsuarios(s)) };
    const u = normUsuario(c.usuario);
    let lista = null;
    await cambiarUsuarios(s, async (boveda, ab) => {
      const t = ahora(), sal = desb64(ab.lista.sal);
      let r = {};
      if (c.accion === 'crear') {
        validarUsuario(u); validarClave(c.clave);
        if (boveda.usuarios[u]) throw new Error('Ese usuario ya existe.');
        if (!ROLES[c.rol]) throw new Error('Perfil desconocido.');
        if (c.rol === 'admin') throw new Error('En la versión web hay un solo administrador.');
        const ll = await llavesPara(u, c.clave, sal);
        boveda.usuarios[u] = { nombre: String(c.nombre || u).trim(), rol: c.rol, pub: ll.pub, priv: ll.priv, activo: true, creado: t };
        anotar(boveda, s, 'usuario_alta', `${u} (${ROLES[c.rol]})`);
      } else {
        const info = boveda.usuarios[u];
        if (!info) throw new Error('Ese usuario no existe.');
        if (c.accion === 'rol') {
          if (!ROLES[c.rol]) throw new Error('Perfil desconocido.');
          if (u === s.usuario || c.rol === 'admin') throw new Error('En la versión web hay un solo administrador: ese perfil no se cambia.');
          info.rol = c.rol; info.actualizado = t;
          anotar(boveda, s, 'usuario_perfil', `${u} → ${ROLES[c.rol]}`);
        } else if (c.accion === 'activo') {
          if (u === s.usuario) throw new Error('No podés desactivar tu propia cuenta.');
          if (c.activo) {
            if (info.activo) throw new Error('Ese usuario ya está activo. Para cambiarle la contraseña usá "nueva contraseña".');
            // Volver a activar pide contraseña nueva: la vieja no vuelve a servir.
            validarClave(c.clave);
            const ll = await llavesPara(u, c.clave, sal);
            Object.assign(info, { activo: true, pub: ll.pub, priv: ll.priv, actualizado: t });
            anotar(boveda, s, 'usuario_activado', u);
          } else {
            Object.assign(info, { activo: false, priv: null, actualizado: t });
            anotar(boveda, s, 'usuario_desactivado', u);
            r = { rotar: true };
          }
        } else if (c.accion === 'reiniciar_clave') {
          if (!info.activo) throw new Error('Ese usuario está desactivado: para habilitarlo usá "activar", que pide la contraseña nueva.');
          validarClave(c.clave);
          const ll = await llavesPara(u, c.clave, sal);
          Object.assign(info, { pub: ll.pub, priv: ll.priv, actualizado: t });
          anotar(boveda, s, 'usuario_clave_reiniciada', u);
          // La contraseña vieja pudo filtrarse: se cambia la llave de los datos (y la de la bóveda, si es la del administrador).
          r = u === s.usuario ? { rotar: true, rotarAdmin: true, sesion: { priv: ll.privKey, kekNueva: ll.kek } } : { rotar: true };
        } else throw new Error('Acción desconocida.');
      }
      lista = listaUsuarios(boveda);
      return r;
    }, 'Actualización de usuarios');
    return { ok: true, usuarios: lista };
  }

  // ───────────── Lo guardado, en memoria ─────────────
  let CACHE = null;   // lo descifrado de esta pestaña: { dek, kit, indice, lecturas, revisiones, padron, inventario, catastro, sia, criterio, controles, … }
  /** Lee y descifra todo lo guardado. El administrador lo lee por la API (lo último); los demás, de la página publicada. */
  async function cargarTodo(s) {
    const token = s.rol === 'admin' ? tokenGuardado() : '';
    let leer = leerPublicado, aviso = null;
    if (token) {
      try {
        const estado = await estadoFresco(token);
        s.dek = b64((await abrirEstado(estado, s)).dek);
        // Si la lectura directa falla por la red (o GitHub la desvía), se usa lo publicado.
        leer = async ruta => { try { return await estado.leer(ruta); } catch (e) { if (!e.red) throw e; return leerPublicado(ruta); } };
      } catch (e) {
        // Con el token vencido o revocado no se puede guardar, pero lo publicado se puede ver, como lo ve cualquiera.
        if (!(e && (e.status === 401 || e.status === 403 || e.status === 404))) throw e;
        aviso = `Mostrando lo publicado (puede tener unos minutos de atraso). Para guardar cambios: ${e.message}`;
      }
    }
    const dek = desb64(s.dek);
    try {
      const [txtKit, txtIndice, ...extras] = await Promise.all([RUTAS.datos, RUTAS.indice, RUTAS.revisiones, RUTAS.padron, RUTAS.inventario, RUTAS.catastro,
        RUTAS.instrucciones, RUTAS.completadas, RUTAS.sia, RUTAS.criterio, RUTAS.controles, RUTAS.discoRes, RUTAS.discoDj].map(leer));
      const indice = leerIndice(txtIndice);
      const textos = await Promise.all(indice.lecturas.map(leer));
      pasoCarga('Descifrando los datos en esta computadora…');
      const lecturas = {};
      for (let i = 0; i < textos.length; i++) if (textos[i]) lecturas[indice.lecturas[i]] = limpiar(await abrirJSON(dek, textos[i]));
      const [revisiones, padron, inventario, catastro, instrucciones, completadas, sia, criterio, controles, discoRes, discoDj] = await Promise.all(extras.map(t => abrirJSON(dek, t)));
      // Las instrucciones del modelo van al modelo tal cual (no se muestran): no se les cambia nada.
      return { dek: s.dek, kit: limpiar(await abrirDatosTexto(dek, txtKit)), indice, lecturas, revisiones: limpiar(revisiones), padron: limpiar(padron),
        inventario: limpiar(inventario), catastro: limpiar(catastro), instrucciones, completadas: limpiar(completadas), sia: limpiar(sia), criterio: limpiar(criterio),
        controles: limpiar(controles), discoRes: limpiar(discoRes), discoDj: limpiar(discoDj), aviso };
    } catch (e) {
      if (e.name !== 'OperationError') throw e;
      // El administrador cambió la llave de los datos: hay que volver a ingresar para recibir la nueva.
      throw cortarSesion('Los datos se volvieron a cifrar. Volvé a ingresar con tu usuario.', 'La página se recargó sola porque los datos se volvieron a cifrar (pasa cuando el administrador desactiva a alguien o cambia una contraseña). Volvé a ingresar con tu usuario: lo que ya estaba guardado no se perdió.');
    }
  }
  // Mientras se traen y se descifran los datos, el Tablero dice en qué paso va (con la planilla son unos segundos).
  const pasoCarga = t => { try { window.dispatchEvent(new CustomEvent('pierri-web-cargando', { detail: t })); } catch (e) { /* sin pantalla */ } };
  async function cacheDatos(s) {
    if (!CACHE || CACHE.dek !== s.dek) { pasoCarga('Trayendo los datos cifrados de GitHub…'); CACHE = await cargarTodo(s); }
    return CACHE;
  }
  /**
   * Después de guardar: la sesión queda con la DEK con que se guardó y lo que se escribió pasa a la memoria sin volver
   * a bajar todo. Si mientras tanto cambió algo más (otra DEK, otra lectura que esta pestaña no tiene), se vuelve a leer.
   */
  function alGuardar(s, dek, cambios) {
    const d = b64(dek);
    if (SESION === s || (SESION && SESION.usuario === s.usuario)) SESION.dek = d;
    if (!CACHE || CACHE.dek !== d) { CACHE = null; return; }
    delete CACHE._ix;
    if (cambios.indice) {
      if (cambios.indice.lecturas.some(r => r !== cambios.ruta && !CACHE.lecturas[r])) { CACHE = null; return; }
      CACHE.indice = cambios.indice; CACHE.lecturas[cambios.ruta] = cambios.contenido;
    }
    for (const k of ['kit', 'revisiones', 'padron', 'inventario', 'catastro', 'instrucciones', 'completadas', 'sia', 'criterio', 'controles', 'discoRes', 'discoDj']) if (k in cambios) CACHE[k] = cambios[k];
  }
  /** Lo leído en la web: los archivos (con dónde está cada PDF) y los registros, sin repetir. */
  function lecturasWeb(c) {
    const archivos = {}, registros = [], vistos = new Set();
    for (const ruta of c.indice.lecturas) {
      const l = c.lecturas[ruta]; if (!l) continue;
      Object.assign(archivos, l.archivos || {});
      for (const r of l.registros || []) if (r && !vistos.has(r.hash)) { vistos.add(r.hash); registros.push(r); }
    }
    return { archivos, registros };
  }
  /** Para reconocer rápido un PDF que ya está: los archivos guardados en la web y los que leyó el kit. Se rehace al cambiar la memoria. */
  function indices(c) {
    if (!c._ix) {
      const kit = new Map();
      for (const r of c.kit.resultados || []) {
        if (!r) continue;
        // La huella del PDF está en hash_archivo y al principio del id; en un lote importado sin los PDF, solo en el id.
        for (const h of [r.hash_archivo, String(r.hash || '').split('#')[0]]) if (h && !kit.has(h)) kit.set(h, r);
      }
      c._ix = { archivos: lecturasWeb(c).archivos, kit };
    }
    return c._ix;
  }
  /**
   * Las parcelas consultadas para el inventario, con la forma de la tabla del kit. Como en el kit, las que se consultaron
   * para ubicar resoluciones no cuentan para el inventario (allá van a otra tabla); para ubicar resoluciones sirven todas.
   */
  function parcelasDe(cat) {
    const out = {};
    for (const [cta, v] of Object.entries(cat || {})) if (v.inv) out[cta] = window.PierriBase.parcelaDesdeCatastro(v.p || null, v.en || null);
    return out;
  }
  /** Suma consultas nuevas a las guardadas sin perder la marca de las que ya cuentan para el inventario. */
  function sumarParcelas(actual, nuevas) {
    const out = Object.assign({}, actual || {});
    for (const [cta, v] of Object.entries(nuevas)) out[cta] = (out[cta] && out[cta].inv && !v.inv) ? Object.assign({}, v, { inv: true }) : v;
    return out;
  }
  let LOCALIDADES;   // undefined: sin pedir; null: no está
  async function localidades() {
    if (LOCALIDADES === undefined) {
      try { const r = await fetch('localidades_cordoba.json', { cache: 'force-cache' }); LOCALIDADES = r.ok ? (await r.json()).localidades || null : null; }
      catch (e) { LOCALIDADES = null; }
    }
    return LOCALIDADES;
  }
  const tabla = () => window.TABLA_CODIGOS || null;
  /** El criterio de antigüedad: el que fijó el administrador para todos (criterio.enc); si no fijó ninguno, el del kit. */
  function cfgDe(c) {
    const fijo = (c && c.criterio) || null, cfg = Object.assign({ regla: 'CORTE_FIJO', fechaCorte: FECHA_CORTE, margenBordeMeses: 12 }, (c && c.kit && c.kit.config) || {});
    if (fijo) for (const k of ['regla', 'fechaCorte', 'margenBordeMeses']) if (fijo[k] != null) cfg[k] = fijo[k];
    if (cfg.regla !== 'PLAZO_MOVIL') cfg.regla = 'CORTE_FIJO';
    if (!fechaValida(cfg.fechaCorte)) cfg.fechaCorte = FECHA_CORTE;
    cfg.margenBordeMeses = Math.max(0, Number(cfg.margenBordeMeses) || 0);
    return cfg;
  }
  const fechaValida = f => /^\d{4}-\d{2}-\d{2}$/.test(String(f)) && !isNaN(Date.parse(f));
  /**
   * Fijar el criterio para todos: solo el administrador, y se guarda cifrado (criterio.enc). Lo que no sirve (una fecha
   * vacía o mal escrita, un margen que no es un número) deja el valor que había. Sin cambios, no se guarda nada.
   */
  async function fijarCriterio(c) {
    const s = exigir('administrar');
    const actual = cfgDe(await cacheDatos(s)), m = c.margenBordeMeses === '' || c.margenBordeMeses == null ? NaN : Number(c.margenBordeMeses);
    const nuevo = { regla: c.regla === 'PLAZO_MOVIL' ? 'PLAZO_MOVIL' : c.regla === 'CORTE_FIJO' ? 'CORTE_FIJO' : actual.regla,
      fechaCorte: fechaValida(String(c.fechaCorte || '').trim()) ? String(c.fechaCorte).trim() : actual.fechaCorte,
      margenBordeMeses: Number.isFinite(m) && m >= 0 ? Math.min(36, Math.round(m)) : actual.margenBordeMeses };
    if (nuevo.regla === actual.regla && nuevo.fechaCorte === actual.fechaCorte && nuevo.margenBordeMeses === actual.margenBordeMeses) return { ok: true, sin_cambios: true };
    exigirToken();
    const texto = (nuevo.regla === 'CORTE_FIJO' ? 'corte fijo: posesión anterior al ' + nuevo.fechaCorte.split('-').reverse().join('/') : 'plazo móvil de 10 años al día de hoy (proyecto PE-13/26, con media sanción)')
      + ` · borde ±${nuevo.margenBordeMeses} meses`;
    await guardarUno(s, 'criterio', () => Object.assign({}, nuevo, { en: ahora(), por: s.usuario }), 'cambio_de_criterio', texto);
    return { ok: true };
  }

  let VISTA = null;   // lo último que se calculó: los registros leídos, los archivos, el cruce con el Padrón y la planilla
  // La ubicación por localidad de la planilla: miles de expedientes repiten unos pocos cientos de localidades, y la tabla
  // de localidades no cambia mientras la página está abierta. Clave: localidad|departamento → [lat, lon, dep] o null.
  const UBIC_LOC = new Map();
  function ubicarPorLocalidadRapido(d, loc) {
    const P = window.PierriCore, g = d.geo, k = P.normLocalidad(g.localidad) + '|' + P.normLocalidad(g.dep_nombre);
    if (!UBIC_LOC.has(k)) { const x = { geo: { localidad: g.localidad, dep_nombre: g.dep_nombre } }; UBIC_LOC.set(k, P.ubicarPorLocalidad(x, loc) ? [x.geo.lat, x.geo.lon, x.geo.dep_nombre] : null); }
    const u = UBIC_LOC.get(k);
    if (!u) return false;
    g.lat = u[0]; g.lon = u[1]; g.ubicacion_aproximada = 'localidad'; if (!g.dep_nombre) g.dep_nombre = u[2];
    return true;
  }
  /**
   * Los expedientes de la planilla de trámites que todavía no tienen una resolución leída, con su posesión estimada,
   * ubicados por la parcela (si ya se consultó en Catastro) o por la localidad. Los que sí tienen la resolución leída no
   * se repiten: manda la lectura, y la planilla sirve para medir cuánto acierta.
   * El resultado del disco de SIPO (Balta, 17/12/2026): si el disco tiene la resolución del expediente leída entera por
   * texto, que fija la posesión, con la fecha guardada (lo publicado en disco_resultados.enc, igual para todos los
   * perfiles y todas las computadoras), el resultado sale de ahí y no de la estimación (PierriSIA.registroDelDisco): leído,
   * sin controlar, con su página. Qué manda: la resolución cargada como PDF (y lo controlado) > la del disco > la
   * estimación > sin fecha. El control a mano de esa lectura va en revisiones.enc, con la clave 'disco:<expediente>', y
   * vale mientras el disco diga la misma fecha (rev.base).
   */
  function planillaEnVista(todos, sia, cfg, T, cat, loc, discoRes, revs, discoDj) {
    const P = window.PierriCore, SIA = window.PierriSIA, B = window.PierriBase;
    const filas = sia.filas || [], meta = { archivo: sia.archivo || null, cargado_en: sia.cargado_en || null };
    const porExp = new Map(filas.map(f => [f.expediente, f]));
    const delDisco = (discoRes && discoRes.exp && typeof discoRes.exp === 'object') ? discoRes.exp : {};
    const deDdjj = (discoDj && discoDj.exp && typeof discoDj.exp === 'object') ? discoDj.exp : {};
    const leidas = new Set(), aparte = new Map(), uest = new Map();
    for (const r of todos) {
      if (!r.derivado || r.repetido_de || r.error) continue;
      const e = SIA.canonExpediente(r.derivado.expediente), f = e && porExp.get(e); if (!f) continue;
      // Lo que dice la planilla del trámite de una resolución leída, para su ficha ("Lo que se sabe de este expediente").
      r.en_planilla = { fecha_ingreso: f.fecha_ingreso || null, antiguedad: f.antiguedad == null ? null : f.antiguedad, estado: f.estado || null, etapa: f.etapa || null };
      // El tipo leído contra el estado del trámite (A08): a revisar, sin cambiar el resultado. Lo revisado a mano no vuelve.
      const tc = SIA.tipoContraEstado && SIA.tipoContraEstado(r.derivado.tipo_documento, f.estado);
      if (tc && !(r.derivado.revision && r.derivado.revision.revisado) && !(r.derivado.motivos_revision || []).includes(tc)) {
        r.derivado.motivos_revision = (r.derivado.motivos_revision || []).concat(tc); r.derivado.revisar = true;
      }
      // Manda la lectura si fija la posesión (con tipo, o sin tipo pero con fecha: si no, contaría dos veces). La que
      // desestima, cancela o suspende, una de trámite, una cédula o una sin leer del todo no dicen la posesión: queda la
      // estimación, que avisa que ese PDF ya está cargado, y la lectura no cuenta entre las evaluables. La que desestima,
      // cancela o suspende es además el estado del trámite en la UEST: contexto, no exclusión (PierriCore.estadoUEST).
      const t = r.derivado.tipo_documento, k = P.clasificar(r.derivado);
      if (k !== 'NO_APLICA' && (t || k !== 'REVISAR')) leidas.add(e);
      else {
        r.derivado.sigue_estimada = true; if (!aparte.has(e)) aparte.set(e, { hash: r.hash, tipo: t || null });
        const u = uest.get(e); if (P.UEST_DE_TIPO[t] && (!u || String(r.derivado.resolucion_fecha || '') > String(u.derivado.resolucion_fecha || ''))) uest.set(e, r);
      }
    }
    for (const r of todos) if (r.derivado && r.derivado.sigue_estimada && leidas.has(SIA.canonExpediente(r.derivado.expediente))) delete r.derivado.sigue_estimada;
    const registros = [], disco = [];
    let conDdjj = 0;
    for (const f of filas) {
      if (leidas.has(f.expediente)) continue;
      const x = Object.prototype.hasOwnProperty.call(delDisco, f.expediente) ? delDisco[f.expediente] : null;
      const rd = x ? SIA.registroDelDisco(f, x, cfg, T, meta) : null;
      // Sin resolución leída, la fecha declarada en la declaración jurada leída por texto (disco_ddjj.enc), antes que la estimación.
      const y = !rd && SIA.registroDeDdjj && Object.prototype.hasOwnProperty.call(deDdjj, f.expediente) ? deDdjj[f.expediente] : null;
      const rj = y ? SIA.registroDeDdjj(f, y, cfg, T, meta) : null;
      if (rj) conDdjj++;
      const r = rd || rj || SIA.registroDePlanilla(f, cfg, T, meta), g = r.derivado.geo, cta = g.cuenta_normalizada ? g.cuenta_normalizada.replace(/\D/g, '') : '';
      if (aparte.has(f.expediente)) r.leida_aparte = aparte.get(f.expediente);
      const u = uest.get(f.expediente); if (u) { r.derivado.uest_tipo = u.derivado.tipo_documento; r.derivado.uest_res = P.refResolucion(u); }
      if (rd) {
        // Como una lectura: el borde se mira contra el documento, y el control a mano (si el disco sigue diciendo esa fecha).
        const d = rd.derivado;
        // Controlada con IA y coincide (la doble lectura): el borde ya se miró contra el documento, como en «Controlar con IA».
        if (d.elegibilidad.borde && !(rd.control_ia && rd.control_ia.coincide)) { d.motivos_revision.push(`caso borde (posee desde ${d.posee_desde}, límite ${d.elegibilidad.fechaLimite})`); d.revisar = true; }
        const rw = revs && revs[rd.hash];
        if (rw && (!rw.base || rw.base === d.posee_desde)) { rd.revision = rw; B.aplicarRevision(rd, cfg); }
        disco.push(rd);
      }
      if (cta && cat[cta]) P.enriquecerConCatastro(r.derivado, cat[cta].p || null, T);
      if (loc && r.derivado.geo.lat == null) ubicarPorLocalidadRapido(r.derivado, loc);
      registros.push(r);
    }
    // El acierto de la planilla: contra las resoluciones cargadas y las leídas en el disco (deja planilla_estimaba en cada una).
    const validacion = SIA.compararConLeidas(todos.concat(disco), porExp, cfg, T);
    const conDisco = disco.length;
    return { registros, disco, resumen: { cargada: true, archivo: meta.archivo, cargado_en: meta.cargado_en, expedientes: filas.length, con_lectura: leidas.size + conDisco,
      con_disco: conDisco, con_ddjj: conDdjj, estimadas: registros.length - conDisco - conDdjj, validacion,
      ddjj_publicado: discoDj && discoDj.en ? { en: discoDj.en, expedientes: Object.keys(deDdjj).length } : null,
      disco_publicado: discoRes && discoRes.en ? { en: discoRes.en, expedientes: Object.keys(delDisco).length } : null } };
  }
  /**
   * Lo que ve el Tablero, calculado en el momento sobre una copia: lo del kit más lo leído en la web (si un PDF está en
   * los dos, manda la lectura del kit), las correcciones (la más nueva), Catastro, la localidad, los repetidos, el
   * inventario, la planilla de trámites, el Padrón y los grupos por domicilio o matrícula. El mismo orden que el kit.
   */
  function vista(c, s, loc) {
    const P = window.PierriCore, B = window.PierriBase, T = tabla();
    const cfg = cfgDe(c);
    const deKit = (c.kit.resultados || []).filter(Boolean);
    const enKit = new Set(deKit.map(r => r.hash));
    const web = lecturasWeb(c);
    // Lo completado después con el modelo reemplaza a la lectura por texto de esa misma resolución.
    const comp = c.completadas || {};
    const todos = structuredClone(deKit.concat(web.registros.filter(r => !enKit.has(r.hash))).map(r => comp[r.hash] || r));
    const revs = c.revisiones || {}, cat = c.catastro || {}, ctrls = c.controles || {};
    for (const r of todos) {
      if (!r.derivado) continue;
      const d = r.derivado, pd = d.posee_desde ? P.parseFecha(d.posee_desde) : null;
      d.elegibilidad = P.evaluarElegibilidad(pd, cfg);
      d.motivos_revision = (d.motivos_revision || []).filter(m => !m.startsWith('caso borde'));
      if (d.elegibilidad.borde) d.motivos_revision.push(`caso borde (posee desde ${d.posee_desde}, límite ${d.elegibilidad.fechaLimite})`);
      d.revisar = d.motivos_revision.length > 0;
      // Lo que dejó "Controlar con IA". Si difieren en algo que decide, queda con dudas (como la doble lectura del kit),
      // hasta que alguien elija en la ficha. Si la lectura por texto cambió después del control, el control ya no vale.
      const ci = ctrls[r.hash];
      delete r.control_ia;   // solo vale lo guardado en controles.enc (no lo que traiga una copia de respaldo importada)
      if (ci && ci.ia && !controlViejo(ci, d)) {
        r.control_ia = ci;
        if (!ci.coincide) { d.motivos_revision.push('texto e IA no coinciden en ' + decisivas(ci).map(x => x.campo).join(', ')); d.revisar = true; }
      }
      const rw = revs[r.hash];
      if (rw && (!r.revision || String(rw.en || '') >= String(r.revision.en || ''))) r.revision = rw;
      B.aplicarRevision(r, cfg);
      // Controlada con IA y coincide: el borde ya se miró contra el documento, salvo que una persona la marque con dudas.
      if (r.control_ia && r.control_ia.coincide && !(d.revision && (d.revision.revisado || d.revision.dudas))) {
        d.motivos_revision = d.motivos_revision.filter(m => !m.startsWith('caso borde')); d.revisar = d.motivos_revision.length > 0;
      }
      const g = d.geo, cta = g && g.cuenta_normalizada ? g.cuenta_normalizada.replace(/\D/g, '') : '';
      // Ubicada por la parcela: deja de ser la ubicación aproximada por localidad que pudo traer del kit.
      if (cta && !(g.catastro && g.catastro.encontrada) && cat[cta] && P.enriquecerConCatastro(d, cat[cta].p || null, T)) delete g.ubicacion_aproximada;
      if (loc) P.ubicarPorLocalidad(d, loc);
      // Dónde está su PDF (la clave para pedirlo), si se guardó en la web.
      const clave = [r.hash_archivo, String(r.hash || '').split('#')[0]].find(h => h && web.archivos[h] && web.archivos[h].pdf);
      r.pdf_web = clave || null;
    }
    B.marcarRepetidos(todos);
    // El cruce con el Padrón y el inventario se hace acá, con lo cargado en la web. Lo que traía el JSON del kit se saca:
    // mezclado con lo leído en la web daría resoluciones sin cruzar y conteos que no cierran.
    if (!c.padron) for (const r of todos) { delete r.inscripcion; if (r.derivado) delete r.derivado.inscripcion; }
    if (!c.inventario) for (const r of todos) delete r.inventario;
    let indiceInv = null;
    if (c.inventario) { indiceInv = B.indicePorExpediente(c.inventario.filas || []); B.anexarInventario(todos, indiceInv); }
    // La planilla suma sus estimaciones a lo leído: también se ubican, se cruzan con el inventario y con el Padrón.
    const sia = c.sia && window.PierriSIA ? planillaEnVista(todos, c.sia, cfg, T, cat, loc, c.discoRes, revs, c.discoDj) : null;
    const conPlanilla = sia ? todos.concat(sia.registros) : todos;
    // «Otro inmueble», cargado a mano (informe de titularidad registral): va en revisiones.enc con la clave 'inmueble:<expediente
    // canónico>', y vale para todo registro de ese expediente (el leído, la estimación de la planilla o el del disco).
    if (Object.keys(revs).some(k => k.startsWith('inmueble:'))) {
      const canon = window.PierriSIA && window.PierriSIA.canonExpediente;
      if (canon) for (const r of conPlanilla) {
        const e = r.derivado && canon(r.derivado.expediente), x = e && revs['inmueble:' + e];
        if (x && (x.estado === 'si' || x.estado === 'no')) r.derivado.otro_inmueble = { estado: x.estado, nota: x.nota || null, por: x.por || null, en: x.en || null };
      }
    }
    if (sia && indiceInv) B.anexarInventario(sia.registros, indiceInv);
    // El Padrón. Lo leído se cruza solo, igual que en el kit: la planilla no le cambia el resultado ni los conteos. La
    // planilla se cruza junto con lo leído (si su iniciador también tiene una resolución leída de otro expediente, queda
    // ambiguo), y después lo leído se vuelve a cruzar solo, que es lo que queda. Una lectura del mismo expediente que una
    // estimación (de trámite o sin leer, que no la reemplaza) no entra en ese cruce: si no, la estimación daría
    // "ambigua" por su propio expediente.
    let cruce = null;
    if (c.padron) {
      const filasP = c.padron.filas || [], inv = indiceInv || new Map();
      if (sia) {
        const canon = window.PierriSIA.canonExpediente, expEst = new Set(sia.registros.map(r => canon(r.derivado.expediente)).filter(Boolean));
        const otras = todos.filter(r => !r.derivado || !expEst.has(canon(r.derivado.expediente)));
        B.cruzarConPadron(otras.concat(sia.registros), filasP, inv); window.PierriSIA.controlarCruce(sia.registros);
      }
      cruce = B.cruzarConPadron(todos, filasP, inv);
    }
    P.detectarClusters(todos.filter(r => r.derivado && !r.repetido_de && !r.error).map(r => r.derivado));

    const validos = todos.filter(r => r.derivado && !r.repetido_de && !r.error);
    const kr = c.kit.resumen || {};
    const archivosKit = new Set(deKit.map(r => r.hash_archivo).filter(Boolean));
    const leidosWeb = Object.keys(web.archivos).filter(h => web.archivos[h].tipo !== 'kit' && !archivosKit.has(h)).length;
    // El JSON del kit trae solo las resoluciones válidas: sus repetidas y sus errores se suman de su resumen.
    const resumen = Object.assign({}, kr, {
      archivos: (Number(kr.archivos) || archivosKit.size) + leidosWeb,
      resoluciones: validos.length,
      repetidas: (Number(kr.repetidas) || 0) + todos.filter(r => r.repetido_de).length,
      errores: (Number(kr.errores) || 0) + todos.filter(r => r.error).length,
      incompletas: validos.filter(r => r.fuente === 'texto_incompleto').length,
      // Los tokens del kit (de su resumen) más los gastados en la web al completar con el modelo.
      // También los del control con IA (cada control y lo cobrado sin datos).
      tokens: (Number(kr.tokens) || deKit.reduce((a, r) => a + (Number(r.tokens) || 0), 0)) + Object.values(comp).reduce((a, r) => a + (Number(r.tokens) || 0), 0)
        + Object.values(ctrls).reduce((a, r) => a + (Number(r && r.tokens) || 0), 0),
      instrucciones_modelo: !!(c.instrucciones && c.instrucciones.prompt_sistema),
      cargado_web: c.kit.fecha || null, cargado_web_archivo: c.kit.origen || null,
      pdf_guardados: Object.values(web.archivos).filter(a => a.pdf).length,
    });
    resumen.padron = c.padron ? { archivo: c.padron.archivo || null, cargado_en: c.padron.cargado_en || null, filas: (c.padron.filas || []).length } : {};
    resumen.inventario = { cargado: false };
    if (c.inventario) resumen.inventario = B.resumenInventario(c.inventario.filas || [], parcelasDe(cat), todos, { archivo: c.inventario.archivo || null, cargado_en: c.inventario.cargado_en || null });
    resumen.planilla = sia ? sia.resumen : { cargada: false };
    const hechos = todos.filter(r => r.control_ia && !r.repetido_de);
    resumen.control_ia = { controladas: hechos.length, coinciden: hechos.filter(r => r.control_ia.coincide).length,
      con_diferencias: hechos.filter(r => !r.control_ia.coincide).length,
      // De las que difieren, las que todavía nadie eligió en su ficha cuál lectura vale.
      falta_elegir: hechos.filter(r => !r.control_ia.coincide && !(r.derivado && r.derivado.revision && r.derivado.revision.revisado)).length };
    resumen.aviso_datos = c.aviso || null;
    VISTA = { todos, disco: sia ? sia.disco : [], archivos: web.archivos, cruce, planilla: sia, controles: ctrls };
    const clave = s.claveApi || '';
    const fijado = c.criterio && c.criterio.en ? { en: c.criterio.en, por: c.criterio.por || null } : null;
    return { config: Object.assign({}, cfg, { key: clave ? '••••' + clave.slice(-4) : '', modelo: modeloElegido(), fijado }), resumen, registros: conPlanilla.filter(r => r.derivado) };
  }
  async function datos() {
    const s = exigir('ver');
    const nueva = !CACHE || CACHE.dek !== s.dek;
    const c = await cacheDatos(s);
    // Armar las cifras de 50.000 expedientes lleva un momento: se avisa y se deja que la pantalla lo muestre antes.
    if (nueva) { pasoCarga('Armando las cifras…'); await dormir(30); }
    return vista(c, s, await localidades());
  }

  // ───────────── El JSON del kit ─────────────
  async function importar(cuerpo, nombre) {
    const s = exigir('cargar');
    const texto = typeof cuerpo === 'string' ? cuerpo : await cuerpo.text();
    let d;
    try { d = JSON.parse(texto.replace(/^﻿/, '')); } catch (e) { throw new Error('el archivo está dañado o no es una copia de respaldo del relevamiento (.json).'); }
    if (!d || !Array.isArray(d.resultados)) throw new Error('ese archivo no es una copia de respaldo del relevamiento: no trae resoluciones.');
    // Un JSON bajado de la web trae también las estimaciones de la planilla: no son lecturas y la planilla ya está guardada aparte.
    // (Lo mismo el resultado del disco de SIPO: se publica aparte, en disco_resultados.enc.)
    d.resultados = d.resultados.filter(r => !r || (r.fuente !== 'planilla' && r.fuente !== 'disco'));
    const validas = d.resultados.filter(r => r && r.derivado && !r.repetido_de).length;
    const contenido = limpiar({ fecha: ahora(), origen: nombre || 'relevamiento', fecha_kit: d.fecha || null, resumen: d.resumen || {}, config: d.config || {}, resultados: d.resultados });
    let dekUsada = null;
    await ocupado(() => transaccion(async estado => {
      const ab = await abrirEstado(estado, s);
      const sellado = await sellarDatos(ab.dek, contenido);
      if (sellado.length > 95 * 1024 * 1024) throw new Error('El relevamiento cifrado supera lo que GitHub acepta por archivo (100 MB).');
      anotar(ab.boveda, s, 'carga_relevamiento', `${nombre || 'JSON'}: ${validas} resoluciones`);
      dekUsada = ab.dek;
      return { [RUTAS.datos]: sellado, [RUTAS.admin]: await sellarBovedaDe(ab, s) };
    }, 'Actualización del relevamiento'));
    alGuardar(s, dekUsada, { kit: contenido });
    return { ok: true, resoluciones: validas };
  }

  // ───────────── Leer PDF en el navegador ─────────────
  let PDFJS = null;
  /** pdf.js, servido desde el propio sitio. Se carga recién cuando hace falta. */
  async function pdfjs() {
    if (!PDFJS) {
      const lib = await import(new URL('vendor/pdfjs/pdf.min.js', location.href).href);
      lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', location.href).href;
      PDFJS = lib;
    }
    return PDFJS;
  }
  /** Por qué pdf.js no pudo abrir un PDF, en castellano (contesta en inglés: "No password given", "Invalid PDF structure."). */
  function motivoPDF(e) {
    const m = String((e && e.message) || e || ''), n = String((e && e.name) || '');
    if (n === 'PasswordException' || /password/i.test(m)) return 'El PDF tiene contraseña: pedí una copia sin clave.';
    if (n === 'InvalidPDFException' || /Invalid PDF|PDF structure|bad XRef|Unexpected end/i.test(m)) return 'El PDF está dañado o incompleto (¿se cortó la descarga?): volvé a bajarlo.';
    return 'No se pudo abrir el PDF: ' + m;
  }
  /** La capa de texto de cada página, igual que el kit. pdf.js se queda con el buffer: se le pasa una copia. */
  async function textoPorPagina(bytes) {
    const lib = await pdfjs();
    const doc = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 }).promise;
    const paginas = [];
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const tc = await (await doc.getPage(i)).getTextContent();
        paginas.push(window.PierriTomos.textoDeItems(tc.items));
      }
    } finally { await doc.destroy(); }
    return paginas;
  }

  /** Lo leído y todavía no guardado en GitHub. Se guarda solo cada tanto y al terminar la carga. */
  function pendienteNuevo() { return { registros: [], archivos: {}, pdfs: [], bytes: 0, resoluciones: 0, fallo: null }; }
  let PEND = pendienteNuevo();
  const hayPendientePDF = () => PEND.pdfs.length > 0 || Object.keys(PEND.archivos).length > 0;
  const hayPendiente = () => hayPendientePDF() || Object.keys(PEND_MODELO.registros).length > 0 || PEND_MODELO.tokens > 0
    || Object.keys(PEND_CONTROL.registros).length > 0 || PEND_CONTROL.tokens > 0;
  const cuantosPendientes = () => Object.keys(PEND.archivos).length;
  /** Lo que estaba esperando, delante de lo que llegó después (si un guardado falló y hay que reintentar). */
  function juntarPendientes(a, b) {
    return { registros: a.registros.concat(b.registros), archivos: Object.assign({}, a.archivos, b.archivos), pdfs: a.pdfs.concat(b.pdfs),
      bytes: a.bytes + b.bytes, resoluciones: a.resoluciones + b.resoluciones, fallo: b.fallo || a.fallo };
  }
  /**
   * Si la sesión se corta con lectura sin guardar, se pierde (los PDF siguen en la computadora). Queda anotado cuántos
   * eran, para avisarlo al volver a ingresar.
   */
  function perderPendiente() {
    const n = cuantosPendientes();
    if (n) { try { sessionStorage.setItem('pierri_pendientes', String(n)); } catch (e) { /* sin almacenamiento */ } }
    PEND = pendienteNuevo();
    PEND_MODELO = { registros: {}, tokens: 0, noLeidas: 0 };
    PEND_CONTROL = { registros: {}, tokens: 0, noLeidas: 0 };
    PEND_CATASTRO = {};
  }
  // Si Catastro no contestó, por diez minutos no se lo vuelve a esperar en cada tanda; después se prueba de nuevo.
  let CATASTRO_CAIDO = 0;
  const catastroCaido = () => !!CATASTRO_CAIDO && Date.now() - CATASTRO_CAIDO < 10 * 60000;
  // Una sola cosa por vez con lo leído sin guardar, como la cola `procesando` del kit: leer un PDF, guardar una tanda.
  let COLA = Promise.resolve();
  function enCola(fn) { const p = COLA.then(fn, fn); COLA = p.then(() => {}, () => {}); return p; }

  /** Un PDF que llega desde el Tablero: se lee por texto (como el kit sin clave) y queda esperando para guardarse. */
  function recibirPDF(cuerpo, nombreCrudo) {
    const s = exigir('cargar'); exigirToken();
    return enCola(() => ocupado(() => recibirPDFAhora(s, cuerpo, nombreCrudo)));
  }
  async function recibirPDFAhora(s, cuerpo, nombreCrudo) {
    const nombre = limpiar(String(nombreCrudo || 'archivo.pdf')).slice(0, 200);
    // Si un guardado falló, no se sigue juntando en memoria sin límite: primero hay que guardar lo pendiente.
    if (PEND.fallo && PEND.bytes >= TANDA_BYTES) return { estado: 'error', error: 'Hay PDF leídos que todavía no se guardaron en GitHub. Tocá "Guardar lo pendiente" y después seguí.', sin_guardar: PEND.fallo };
    const bytes = new Uint8Array(await cuerpo.arrayBuffer());
    if (!bytes.length) return { estado: 'error', error: 'archivo vacío' };
    if (bytes.length > PDF_MAXIMO) return { estado: 'error', error: `El archivo pesa ${mb(bytes.length)}: en la web entran PDF de hasta ${mb(PDF_MAXIMO)}.` };
    if (td.decode(bytes.subarray(0, 5)) !== '%PDF-') return { estado: 'error', error: 'El archivo no es un PDF.' };
    const h = await huella(bytes);
    const c = await cacheDatos(s), ix = indices(c);
    const previo = (ix.archivos[h] && ix.archivos[h].pdf) ? ix.archivos[h] : PEND.archivos[h];
    if (previo) return { estado: 'ya_cargado', hash: h, nombre_previo: previo.nombre };
    const t = ahora();
    // Leído antes por el kit: no se vuelve a leer (manda la lectura del kit); solo se guarda el PDF para poder verlo.
    const delKit = ix.kit.get(h);
    if (delKit) {
      PEND.archivos[h] = { nombre, tipo: 'kit', paginas: null, unidades: null, cargado_en: t };
      PEND.pdfs.push({ h, bytes }); PEND.bytes += bytes.length;
      return Object.assign({ estado: 'ya_cargado', hash: h, nombre_previo: (delKit.tomo && delKit.tomo.archivo) || delKit.archivo || nombre, pdf_guardado: true }, await guardarSiHaceFalta());
    }
    progreso(`Leyendo ${nombre}…`);
    const T = window.PierriTomos, X = window.PierriTexto, P = window.PierriCore;
    let pags;
    try { pags = await textoPorPagina(bytes); }
    catch (e) { return { estado: 'error', error: motivoPDF(e) }; }
    const a = T.unidadesDe(pags, nombre, h);
    const cfg = cfgDe(c), vistos = new Set(), registros = [];
    for (const u of a.unidades) {
      const base = T.registroBase(u, h);
      try {
        const lect = X.extraerDeTexto(u.texto, u.nombreControl);
        registros.push(lect.suficiente ? T.registroPorTexto(base, u, lect, cfg, tabla(), vistos)
          : T.registroIncompleto(base, u, lect, cfg, tabla(), vistos, ' (se lee solo por texto: falta leerla con IA)', null));
      } catch (err) { registros.push(Object.assign(base, { error: String(err.message || err) })); }
    }
    // La ubicación (Catastro y, si no hay parcela, la localidad) se calcula al mirar, en el mismo orden que el kit.
    for (const r of registros) { r.cargado_en = t; r.origen = 'web'; }
    limpiar(registros);
    PEND.registros.push(...registros);
    PEND.archivos[h] = { nombre, tipo: a.tipo, paginas: pags.length, unidades: registros.length, sueltas: a.sueltas.map(p => p + 1), cargado_en: t };
    PEND.pdfs.push({ h, bytes }); PEND.bytes += bytes.length; PEND.resoluciones += registros.filter(r => r.derivado).length;
    const resp = { estado: 'procesado', hash: h, tipo: a.tipo, paginas: pags.length, unidades: registros.length, sueltas: a.sueltas.map(p => p + 1),
      paginas_cuerpo: a.paginasCuerpo || 0, bloques_descartados: a.bloquesDescartados || 0, resoluciones_tramite: a.resolucionesTramite || 0,
      por_texto: registros.filter(r => r.fuente === 'texto').length, por_modelo: 0,
      incompletas: registros.filter(r => r.fuente === 'texto_incompleto').length, errores: registros.filter(r => r.error).length,
      errores_detalle: registros.filter(r => r.error).map(r => r.error).slice(0, 2), falla_modelo: null, tokens: 0,
      expedientes: registros.filter(r => r.derivado).map(r => ({ expediente: r.derivado.expediente, clasificacion: P.clasificar(r.derivado), rogante: r.derivado.rogante_principal })) };
    return Object.assign(resp, await guardarSiHaceFalta());
  }
  /**
   * Guarda la tanda si ya llegó al tope. El archivo ya se leyó: si el guardado falla, no se informa como error del
   * archivo sino como "sin guardar", y no se reintenta solo con cada archivo (hasta que se toque "Guardar lo pendiente").
   */
  async function guardarSiHaceFalta() {
    if (PEND.fallo || (PEND.bytes < TANDA_BYTES && cuantosPendientes() < TANDA_ARCHIVOS)) return {};
    try { await guardarAhora(); return {}; }
    catch (e) { return { sin_guardar: e.message }; }
  }
  /** Cifra cada PDF con su propia llave y los junta en paquetes. Devuelve los paquetes y dónde quedó cada PDF. */
  async function armarPaquetes(pdfs) {
    const paquetes = [], ubic = new Map(); let actual = null;
    for (const p of pdfs) {
      const k = azar(32), iv = azar(12);
      const ct = new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv }, await llaveAES(k), p.bytes));
      if (!actual || (actual.largo + ct.length > PAQUETE && actual.partes.length)) { actual = { ruta: `p/${hex(azar(12))}.bin`, partes: [], largo: 0, n: 0 }; paquetes.push(actual); }
      ubic.set(p.h, { pack: actual.ruta, off: actual.largo, len: ct.length, iv: b64(iv), k: b64(k) });
      actual.partes.push(ct); actual.largo += ct.length; actual.n++;
    }
    for (const q of paquetes) { const u = new Uint8Array(q.largo); let o = 0; for (const c of q.partes) { u.set(c, o); o += c.length; } q.bytes = u; delete q.partes; }
    return { paquetes, ubic };
  }
  /** "Guardar lo pendiente" y el final de una carga: en la cola, después de lo que se esté leyendo. */
  function guardarPendiente() {
    const s = exigir('cargar'); exigirToken();
    return enCola(async () => {
      PEND.fallo = null;
      const r = await guardarAhora();
      if (Object.keys(PEND_MODELO.registros).length || PEND_MODELO.tokens) {
        const p = PEND_MODELO;
        await ocupado(() => guardarModelo(s, p.registros, p.tokens, modeloElegido(), p.noLeidas || 0, p.id));
      }
      if (Object.keys(PEND_CONTROL.registros).length || PEND_CONTROL.tokens) {
        const p = PEND_CONTROL;
        await ocupado(() => guardarControles(s, p.registros, p.tokens, p.modelo || modeloElegido(), p.noLeidas || 0, p.id));
      }
      return r;
    });
  }
  /**
   * Guarda en GitHub lo leído: primero los PDF cifrados (en su rama), después las resoluciones y dónde quedó cada PDF
   * (en la principal), en un solo commit. Trabaja sobre la tanda que había al empezar; si se corta en el medio, la tanda
   * vuelve a quedar esperando (con los PDF que ya subió anotados) y se reintenta.
   */
  async function guardarAhora() {
    const s = exigir('cargar'); exigirToken();
    if (!hayPendientePDF()) return { ok: true, archivos: 0, resoluciones: 0 };
    const lote = PEND; PEND = pendienteNuevo();
    return ocupado(async () => {
      RITMO.minimo = 1000;
      try {
        if (lote.pdfs.length) {
          const { paquetes, ubic } = await armarPaquetes(lote.pdfs);
          const commit = await subirPaquetes(tokenGuardado(), paquetes);
          for (const p of lote.pdfs) lote.archivos[p.h].pdf = Object.assign({ commit }, ubic.get(p.h));
          lote.pdfs = []; lote.bytes = 0;   // ya están en GitHub: se libera la memoria
        }
        // Catastro de lo nuevo, si responde. Si no, queda para el botón "Catastro".
        let parcelas = null;
        const cuentas = [...new Set(lote.registros.map(r => r.derivado && r.derivado.geo && r.derivado.geo.cuenta_normalizada).filter(Boolean).map(x => x.replace(/\D/g, '')))]
          .filter(x => x.length === 12 && !(CACHE && CACHE.catastro && CACHE.catastro[x]));
        // Si Catastro no respondió una vez en esta carga, no se lo vuelve a esperar en cada tanda: queda para el botón.
        if (cuentas.length && !catastroCaido()) {
          try { progreso('Consultando Catastro…'); parcelas = await consultarParcelas(cuentas); } catch (e) { parcelas = null; CATASTRO_CAIDO = Date.now(); }
        }
        progreso('Guardando las resoluciones leídas…');
        const n = Object.keys(lote.archivos).length, m = lote.resoluciones;
        let escrito = null;
        await transaccion(async estado => {
          const ab = await abrirEstado(estado, s);
          const indice = leerIndice(await estado.leer(RUTAS.indice));
          let ruta = null, previo = null;
          const ultima = indice.lecturas[indice.lecturas.length - 1];
          if (ultima) { const t = await estado.leer(ultima); if (t && t.length < LECTURA_MAXIMA) { previo = await abrirJSON(ab.dek, t); ruta = ultima; } }
          if (!ruta) {
            let k = indice.lecturas.length + 1;
            do { ruta = `datos/lecturas/${String(k++).padStart(4, '0')}.enc`; } while (indice.lecturas.includes(ruta));
            indice.lecturas = indice.lecturas.concat([ruta]);
          }
          const antes = previo ? previo.registros || [] : [], ya = new Set(antes.map(r => r.hash));
          const contenido = { v: 1, registros: antes.concat(lote.registros.filter(r => !ya.has(r.hash))), archivos: Object.assign({}, previo ? previo.archivos : {}, lote.archivos) };
          const archivos = { [ruta]: await sellarDatos(ab.dek, contenido), [RUTAS.indice]: JSON.stringify(indice, null, 1) };
          escrito = { dek: ab.dek, ruta, contenido, indice };
          if (parcelas && Object.keys(parcelas).length) {
            const cat = sumarParcelas(await abrirJSON(ab.dek, await estado.leer(RUTAS.catastro)), parcelas);
            archivos[RUTAS.catastro] = await sellarDatos(ab.dek, cat);
            escrito.catastro = cat;
          }
          anotar(ab.boveda, s, 'carga_pdf', `${n} ${n === 1 ? 'archivo' : 'archivos'}, ${m} ${m === 1 ? 'resolución' : 'resoluciones'}`);
          archivos[RUTAS.admin] = await sellarBovedaDe(ab, s);
          return archivos;
        }, 'Actualización del relevamiento');
        const cambios = { indice: escrito.indice, ruta: escrito.ruta, contenido: limpiar(escrito.contenido) };
        if (escrito.catastro) cambios.catastro = escrito.catastro;
        alGuardar(s, escrito.dek, cambios);
        return { ok: true, archivos: n, resoluciones: m };
      } catch (e) {
        // Si la sesión se cortó en el medio (otra contraseña), lo leído se da por perdido; si no, vuelve a esperar.
        if (SESION) { PEND = juntarPendientes(lote, PEND); PEND.fallo = e.message; }
        else { PEND = lote; perderPendiente(); }
        throw e;
      } finally { RITMO.minimo = 0; progreso(''); }
    });
  }

  // ───────────── Lectura con el modelo (solo con el botón) ─────────────
  // La web nunca llama al modelo sola: solo cuando el administrador toca "Leer con IA las que quedaron sin leer".
  // Lee nada más las resoluciones que el texto no resolvió y que tienen su PDF guardado.
  const ENCABEZADOS_API = k => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' });
  function modeloElegido() {
    let m = null; try { m = localStorage.getItem(CLAVE_MODELO); } catch (e) { m = null; }
    return MODELOS.includes(m) ? m : window.PierriTomos.MODELO_POR_DEFECTO;
  }
  /** Comprueba la clave con un pedido que no cuesta nada (la lista de modelos). No dice si la cuenta tiene crédito. */
  async function verificarClave(k) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/models', { headers: ENCABEZADOS_API(k), cache: 'no-store' });
      return r.ok ? { ok: true, texto: 'La clave es válida.' } : { ok: false, texto: window.PierriTomos.motivoModelo(new Error('la API respondió ' + r.status)).texto };
    } catch (e) { return { ok: false, texto: 'no se pudo verificar la clave: no hay conexión a internet' }; }
  }
  async function configModelo(c) {
    const s = exigir('administrar');
    let verificacion = null;
    if (typeof c.key === 'string' && !c.key.startsWith('••••')) {
      const k = c.key.trim();
      if (k) verificacion = await verificarClave(k);
      await guardarClaveApi(s, k);
    }
    if (c.modelo && MODELOS.includes(c.modelo)) { try { localStorage.setItem(CLAVE_MODELO, c.modelo); } catch (e) { /* queda el de siempre */ } }
    return { ok: true, verificacion };
  }
  /**
   * Las instrucciones del modelo citan resoluciones reales como ejemplo: no pueden ir en el código publicado. Se cargan
   * una vez desde un archivo y quedan cifradas con la DEK, como los datos.
   */
  async function cargarInstrucciones(cuerpo) {
    const s = exigir('administrar'); exigirToken();
    let d;
    try { d = JSON.parse((typeof cuerpo === 'string' ? cuerpo : await cuerpo.text()).replace(/^\ufeff/, '')); } catch (e) { throw new Error('el archivo de instrucciones está dañado: no se puede leer.'); }
    if (!d || typeof d.prompt_sistema !== 'string' || d.prompt_sistema.length < 500 || typeof d.prompt_usuario !== 'string' || !d.prompt_usuario)
      throw new Error('Ese archivo no tiene las instrucciones de la IA (instrucciones_modelo.json).');
    const inst = { prompt_sistema: d.prompt_sistema, prompt_usuario: d.prompt_usuario, version: String(d.version || ''), cargado_en: ahora() };
    let escrito = null;
    await ocupado(() => transaccion(async estado => {
      const ab = await abrirEstado(estado, s);
      anotar(ab.boveda, s, 'carga_instrucciones', 'instrucciones de la IA' + (inst.version ? ' ' + inst.version : ''));
      escrito = ab.dek;
      return { [RUTAS.instrucciones]: await sellarDatos(ab.dek, inst), [RUTAS.admin]: await sellarBovedaDe(ab, s) };
    }, 'Actualización del relevamiento'));
    alGuardar(s, escrito, { instrucciones: inst });
    return { ok: true };
  }
  let PDFLIB = null;
  function cargarScript(src) {
    return new Promise((ok, mal) => { const e = document.createElement('script'); e.src = src; e.onload = ok; e.onerror = () => mal(new Error('No se pudo cargar ' + src + '.')); document.head.appendChild(e); });
  }
  /** Las páginas de una resolución dentro de un tomo, como hace el kit antes de mandarla al modelo (pdf-lib). */
  async function recortarPaginas(bytes, desde, hasta) {
    if (!PDFLIB) { if (!window.PDFLib) await cargarScript('vendor/pdflib/pdf-lib.min.js'); PDFLIB = window.PDFLib; }
    const src = await PDFLIB.PDFDocument.load(bytes, { ignoreEncryption: true });
    const out = await PDFLIB.PDFDocument.create();
    const idx = []; for (let p = desde; p <= hasta; p++) idx.push(p);
    (await out.copyPages(src, idx)).forEach(pg => out.addPage(pg));
    return new Uint8Array(await out.save());
  }
  /**
   * El mismo pedido y los mismos reintentos que el kit (pierri_lector.js), desde el navegador. Si el modelo contesta
   * sin los datos, se reintenta una sola vez; lo que cobraron esas respuestas viaja en el error (err.tokens).
   */
  async function leerConModelo(bytes, k, modelo, inst) {
    const T = window.PierriTomos, cuerpo = T.cuerpoModelo(b64(bytes), modelo, inst.prompt_sistema, inst.prompt_usuario);
    let ultimo = 'sin respuesta', sinDatos = 0, cobrados = 0;
    for (let intento = 0; intento < 5; intento++) {
      let resp;
      try {
        resp = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST',
          headers: Object.assign({ 'content-type': 'application/json' }, ENCABEZADOS_API(k)), body: JSON.stringify(cuerpo) });
      } catch (err) { ultimo = 'error de red: ' + err.message; await dormir(1500 * 2 ** intento); continue; }
      if (resp.status === 429 || resp.status >= 500) {
        // Con el cuerpo: un 429 puede ser el tope de gasto de la cuenta, que no se arregla esperando (motivoModelo).
        ultimo = 'la API respondió ' + resp.status + ': ' + (await resp.text().catch(() => '')).slice(0, 300);
        if (resp.status === 429 && T.motivoModelo(new Error(ultimo)).grave) { const e = new Error(ultimo); e.tokens = cobrados; throw e; }
        await dormir(1500 * 2 ** intento); continue;
      }
      if (!resp.ok) { const e = new Error('la API respondió ' + resp.status + ': ' + (await resp.text()).slice(0, 300)); e.tokens = cobrados; throw e; }
      const data = await resp.json(), leido = T.respuestaModelo(data);
      if (!leido) { cobrados += T.tokensDe(data); ultimo = 'el modelo no devolvió JSON válido'; if (++sinDatos >= 2) break; continue; }
      leido.tokens += cobrados;
      return leido;
    }
    const e = new Error(ultimo); e.tokens = cobrados; throw e;
  }
  // Las que no se pudieron leer por algo de ese documento (el modelo contestó sin datos, la API rechazó el PDF, el PDF
  // guardado no abre) no se vuelven a pagar en cada vuelta: se saltean hasta volver a ingresar. Las que GitHub todavía no
  // publicó, solo por cinco minutos. hash → hasta cuándo se saltea.
  const FALLIDAS_MODELO = new Map();
  const salteada = h => (FALLIDAS_MODELO.get(h) || 0) > Date.now();
  // Lo leído con el modelo (y lo cobrado sin datos) que GitHub no guardó: se guarda en la vuelta siguiente, con "Guardar
  // lo pendiente" o al cerrar la sesión, sin volver a pagarlo.
  let PEND_MODELO = { registros: {}, tokens: 0, noLeidas: 0 };
  /** "Leer con IA las que quedaron sin leer": hasta LOTE_MODELO por vez, en la cola con las cargas. */
  function completar() {
    const s = exigir('cargar'); exigirToken();
    return enCola(() => ocupado(() => completarAhora(s)));
  }
  async function completarAhora(s) {
    if (!s.claveApi) return { completadas: 0, pendientes: 0, motivo: 'sin clave' };
    await datos();
    const c = CACHE, T = window.PierriTomos, P = window.PierriCore;
    if (!c.instrucciones || !c.instrucciones.prompt_sistema) throw new Error('Faltan las instrucciones de la IA: cargalas una vez en Configuración.');
    // Primero se guarda lo que ya se pagó y GitHub no guardó; si GitHub sigue fallando, no se lee (ni se cobra) nada nuevo.
    const antes = PEND_MODELO, guardadasAntes = Object.keys(antes.registros).length;
    if (guardadasAntes || antes.tokens) { await guardarModelo(s, antes.registros, antes.tokens, modeloElegido(), antes.noLeidas || 0, antes.id); await datos(); }
    const incompletas = VISTA.todos.filter(r => r.derivado && r.fuente === 'texto_incompleto' && !r.error);
    const conPdf = incompletas.filter(r => r.pdf_web);
    const nuevas = {};
    const porProbar = conPdf.filter(r => !salteada(r.hash) && !nuevas[r.hash]);
    const lote = porProbar.slice(0, LOTE_MODELO), ix = indices(c), modelo = modeloElegido(), cfg = cfgDe(c);
    // El registro tal como se guardó (sin lo que se calcula al mirar), del kit o de lo leído en la web.
    const original = new Map();
    for (const r of (c.kit.resultados || []).concat(lecturasWeb(c).registros)) if (r && !original.has(r.hash)) original.set(r.hash, r);
    const fallas = [];
    let n = 0, tokens = 0, noLeidas = 0, corte = null;
    for (let i = 0; i < lote.length; i++) {
      const r = lote[i];
      progreso(`Leyendo con IA ${i + 1} de ${lote.length}: ${(r.derivado && r.derivado.expediente) || r.archivo}…`);
      try {
        let bytes;
        // Si el PDF guardado no se puede traer o abrir, es un problema de ese documento (salvo que falte la conexión).
        try { bytes = await traerPDF(ix.archivos[r.pdf_web]); if (r.tomo) bytes = await recortarPaginas(bytes, r.tomo.desde, r.tomo.hasta); }
        catch (e) { if (!e.red && !/GitHub no devolvió el PDF \(respuesta 5/.test(String(e.message))) e.documento = true; throw e; }
        const leido = await leerConModelo(bytes, s.claveApi, modelo, c.instrucciones);
        const reg = structuredClone(original.get(r.hash) || r);
        const fusion = T.fusionar(reg.extraido, leido.extraido);
        reg.extraido = fusion; reg.derivado = P.procesarRegistro(fusion, cfg, tabla(), new Set(), { nombreArchivo: T.nombreControlDe(reg) });
        reg.fuente = 'modelo'; reg.tokens = leido.tokens; reg.lectura = { fuente: 'modelo', completada_despues: true, modelo, en: ahora() };
        delete reg.falla_modelo; delete reg.error_modelo;
        nuevas[r.hash] = limpiar(reg); n++; tokens += leido.tokens;
      } catch (err) {
        const m = T.motivoModelo(err), deDocumento = m.documento || (err && err.documento);
        fallas.push(deDocumento && !m.documento ? 'no se pudo abrir el PDF guardado de esa resolución' : m.texto);
        tokens += Number(err && err.tokens) || 0;
        // Un problema de la cuenta o de la conexión (clave, crédito, demasiados pedidos, Anthropic caído, sin internet)
        // corta, dice por qué, y la próxima vez se vuelve a intentar. Un problema de este documento lo saltea y sigue.
        if (!deDocumento) { corte = m.texto; break; }
        FALLIDAS_MODELO.set(r.hash, /GitHub no devolvió el PDF/.test(String(err.message)) ? Date.now() + 5 * 60000 : Infinity); noLeidas++;
      }
    }
    // Se guarda también si no salió ninguna: lo cobrado queda en la cuenta de tokens y en la auditoría.
    const motivos = [...new Set(fallas)];
    if (n || tokens) {
      try { await guardarModelo(s, nuevas, tokens, modelo, noLeidas); }
      catch (e) { if (noLeidas) e.message += ` Además, ${noLeidas === 1 ? 'una no se pudo leer' : noLeidas + ' no se pudieron leer'}: ${motivos.join('; ')}.`; throw e; }
    }
    progreso('');
    return { completadas: guardadasAntes + n, no_leidas: noLeidas, pendientes: conPdf.length - n, por_probar: corte ? 0 : porProbar.length - lote.length,
      sin_pdf: incompletas.length - conPdf.length, tokens: (antes.tokens || 0) + tokens, corte, fallas: motivos.slice(0, 4) };
  }
  /**
   * Guarda lo leído con el modelo (y lo cobrado sin datos). Si GitHub no lo guarda, queda en PEND_MODELO: lo guarda la
   * vuelta siguiente, "Guardar lo pendiente" o el cierre de sesión, sin volver a pagarlo.
   */
  async function guardarModelo(s, nuevas, tokens, modelo, noLeidas, idPrevio) {
      // Cada guardado lleva una marca: si GitHub lo aplicó pero contestó con error, el reintento lo reconoce y no vuelve
      // a sumar los tokens ni a anotarlo en la auditoría.
      const id = idPrevio || (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
      const c = CACHE || {}, n = Object.keys(nuevas).length;
      let parcelas = null;
      const cuentas = [...new Set(Object.values(nuevas).map(r => r.derivado.geo && r.derivado.geo.cuenta_normalizada).filter(Boolean).map(x => x.replace(/\D/g, '')))]
        .filter(x => x.length === 12 && !(c.catastro && c.catastro[x]));
      if (cuentas.length && !catastroCaido()) { try { parcelas = await consultarParcelas(cuentas); } catch (e) { CATASTRO_CAIDO = Date.now(); } }
      progreso('Guardando lo leído con IA…');
      let escrito = null;
      await transaccion(async estado => {
        const ab = await abrirEstado(estado, s);
        const previo = (await abrirJSON(ab.dek, await estado.leer(RUTAS.completadas))) || {};
        if ((previo._guardados || []).includes(id)) { escrito = { dek: ab.dek, completadas: previo }; throw Object.assign(new Error('ya guardado'), { yaGuardado: true }); }
        const comp = Object.assign(previo, nuevas);
        comp._guardados = (previo._guardados || []).concat(id).slice(-50);
        // Lo cobrado por respuestas que no trajeron los datos: no es de ninguna resolución, pero se suma a los tokens.
        const sinDatos = tokens - Object.values(nuevas).reduce((a, r) => a + (Number(r.tokens) || 0), 0);
        if (sinDatos > 0) comp._sin_lectura = { tokens: ((comp._sin_lectura && comp._sin_lectura.tokens) || 0) + sinDatos };
        const archivos = { [RUTAS.completadas]: await sellarDatos(ab.dek, comp) };
        escrito = { dek: ab.dek, completadas: comp };
        if (parcelas && Object.keys(parcelas).length) {
          const cat = sumarParcelas(await abrirJSON(ab.dek, await estado.leer(RUTAS.catastro)), parcelas);
          archivos[RUTAS.catastro] = await sellarDatos(ab.dek, cat); escrito.catastro = cat;
        }
        anotar(ab.boveda, s, 'completar_con_modelo', `${n} ${n === 1 ? 'resolución leída' : 'resoluciones leídas'}${noLeidas ? `, ${noLeidas} que no pudo leer` : ''}, ${tokens} tokens (${modelo})`);
        archivos[RUTAS.admin] = await sellarBovedaDe(ab, s);
        return archivos;
      }, 'Actualización del relevamiento').catch(e => {
        if (e && e.yaGuardado) return;
        PEND_MODELO = { registros: nuevas, tokens, noLeidas, id };
        progreso('');
        throw new Error(`GitHub no guardó lo leído con IA (${e.message}). Quedó en esta pestaña: tocá de nuevo "Leer con IA las que quedaron sin leer" y se guarda sin volver a cobrarlo.`);
      });
      PEND_MODELO = { registros: {}, tokens: 0, noLeidas: 0 };
      const cambios = { completadas: escrito.completadas };
      if (escrito.catastro) cambios.catastro = escrito.catastro;
      alGuardar(s, escrito.dek, cambios);
      progreso('');
  }

  // ───────────── Controlar con IA (solo con el botón) ─────────────
  // La IA vuelve a leer una resolución ya leída por texto y se comparan las dos lecturas campo por campo, como la doble
  // lectura del kit (procesar_lote.js). Si coinciden en lo que decide el resultado, queda controlada con IA; si no, queda
  // con dudas, con las dos lecturas, para que alguien elija en la ficha. Se guarda cifrado en datos/controles.enc:
  // { [hash]: { en, por, modelo, tokens, coincide, diferencias, texto, ia }, _guardados, _sin_lectura }.
  const DECISIVOS = ['posee_desde', 'cuenta', 'expediente', 'clasificacion'];
  const decisivas = ci => (ci.diferencias || []).filter(x => DECISIVOS.includes(x.campo));
  /** Lo que se guarda de cada lectura para mostrar las dos en la ficha. */
  function resumenLectura(d) {
    const g = d.geo || {};
    return { expediente: d.expediente || null, posee_desde: d.posee_desde || null, precision: d.posee_desde_precision || null, criterio: d.posesion_criterio || null,
      cuenta: g.cuenta_normalizada || null, tipo_documento: d.tipo_documento || null, clasificacion: window.PierriCore.clasificar(d),
      rogante: d.rogante_principal || null, dni: d.dni_principal || null, matriculas: (d.matriculas || []).slice(0, 6) };
  }
  /** ¿La lectura por texto cambió desde que se controló (se volvió a cargar distinta)? Entonces el control ya no vale. */
  function controlViejo(ci, d) {
    const t = ci.texto || {}, dig = x => String(x || '').replace(/\D/g, '');
    return (t.expediente || '') !== (d.expediente || '') || String(t.posee_desde || '').slice(0, 7) !== String(d.posee_desde || '').slice(0, 7)
      || dig(t.cuenta) !== dig(d.geo && d.geo.cuenta_normalizada);
  }
  /**
   * Las que se pueden controlar con IA: leídas por texto, válidas, que ordenan algo y tienen fecha, sin un control a mano
   * (ni "con dudas" de una persona) y sin un control con IA guardado. Para no pagar dos veces lo mismo.
   */
  function controlables() {
    // Sobre lo último que se calculó (VISTA), que guarda también los controles con que se calculó: la memoria (CACHE) se
    // vacía, por ejemplo, al crear un usuario, y el Tablero pregunta cuántas hay sin volver a traer todo.
    if (!VISTA) return [];
    const P = window.PierriCore, hechos = VISTA.controles || {};
    // Un control guardado vale mientras la lectura por texto siga siendo la misma (si cambió, se puede volver a controlar).
    return VISTA.todos.filter(r => r.derivado && !r.error && !r.repetido_de && r.fuente === 'texto' && !r.control_ia && !r.derivado.revision
      && !(hechos[r.hash] && hechos[r.hash].ia && !controlViejo(hechos[r.hash], r.derivado))
      && !['NO_APLICA', 'SIN_DATO', 'REVISAR'].includes(P.clasificar(r.derivado)));
  }
  // Las que la IA no pudo leer por algo de ese documento no se vuelven a pagar en cada vuelta (como FALLIDAS_MODELO).
  const FALLIDAS_CONTROL = new Map();
  const controlSalteada = h => (FALLIDAS_CONTROL.get(h) || 0) > Date.now();
  // Lo controlado (y lo cobrado sin datos) que GitHub no guardó: se guarda en la vuelta siguiente, sin volver a pagarlo.
  let PEND_CONTROL = { registros: {}, tokens: 0, noLeidas: 0 };
  /** Para el Tablero, antes de preguntar: cuántas hay para controlar y cuántas ya se pagaron y esperan guardarse. */
  function paraControlar() {
    const lista = controlables(), conPdf = lista.filter(r => r.pdf_web), sinGuardar = Object.keys(PEND_CONTROL.registros).length;
    const salteadas = conPdf.filter(r => controlSalteada(r.hash)).length;
    return { con_pdf: conPdf.length - salteadas - conPdf.filter(r => PEND_CONTROL.registros[r.hash]).length, sin_pdf: lista.length - conPdf.length,
      salteadas, sin_guardar: sinGuardar, tokens_sin_guardar: PEND_CONTROL.tokens };
  }
  /** "Controlar con IA": hasta LOTE_MODELO por vez, en la cola con las cargas. */
  function controlar() {
    const s = exigir('cargar'); exigirToken();
    return enCola(() => ocupado(() => controlarAhora(s)));
  }
  async function controlarAhora(s) {
    if (!s.claveApi) return { controladas: 0, motivo: 'sin clave' };
    await datos();
    const T = window.PierriTomos, P = window.PierriCore;
    if (!CACHE.instrucciones || !CACHE.instrucciones.prompt_sistema) throw new Error('Faltan las instrucciones de la IA: cargalas una vez en Configuración.');
    // Primero lo que ya se pagó y GitHub no guardó; si GitHub sigue fallando, no se lee (ni se cobra) nada nuevo.
    const antes = PEND_CONTROL, previas = Object.values(antes.registros);
    if (previas.length || antes.tokens) { await guardarControles(s, antes.registros, antes.tokens, antes.modelo || modeloElegido(), antes.noLeidas || 0, antes.id); await datos(); }
    const c = CACHE, lista = controlables(), conPdf = lista.filter(r => r.pdf_web);
    const porProbar = conPdf.filter(r => !controlSalteada(r.hash));
    const lote = porProbar.slice(0, LOTE_MODELO), ix = indices(c), modelo = modeloElegido(), cfg = cfgDe(c);
    const nuevas = {}, fallas = [];
    let n = 0, tokens = 0, noLeidas = 0, corte = null;
    for (let i = 0; i < lote.length; i++) {
      const r = lote[i];
      progreso(`Controlando con IA ${i + 1} de ${lote.length}: ${r.derivado.expediente || r.archivo}…`);
      try {
        let bytes;
        try { bytes = await traerPDF(ix.archivos[r.pdf_web]); if (r.tomo) bytes = await recortarPaginas(bytes, r.tomo.desde, r.tomo.hasta); }
        catch (e) { if (!e.red && !/GitHub no devolvió el PDF \(respuesta 5/.test(String(e.message))) e.documento = true; throw e; }
        const leido = await leerConModelo(bytes, s.claveApi, modelo, c.instrucciones);
        const dIA = P.procesarRegistro(leido.extraido, cfg, tabla(), new Set(), { nombreArchivo: T.nombreControlDe(r) });
        const cmp = P.compararLecturas(r.derivado, dIA);
        const ci = { en: ahora(), por: s.usuario, modelo, tokens: leido.tokens, diferencias: cmp.diferencias, texto: resumenLectura(r.derivado), ia: resumenLectura(dIA) };
        ci.coincide = decisivas(ci).length === 0;
        nuevas[r.hash] = limpiar(ci); n++; tokens += leido.tokens;
      } catch (err) {
        const m = T.motivoModelo(err), deDocumento = m.documento || (err && err.documento);
        fallas.push(deDocumento && !m.documento ? 'no se pudo abrir el PDF guardado de esa resolución' : m.texto);
        tokens += Number(err && err.tokens) || 0;
        // Un problema de la cuenta o de la conexión corta y dice por qué; uno de este documento lo saltea y sigue.
        if (!deDocumento) { corte = m.texto; break; }
        FALLIDAS_CONTROL.set(r.hash, /GitHub no devolvió el PDF/.test(String(err.message)) ? Date.now() + 5 * 60000 : Infinity); noLeidas++;
      }
    }
    const motivos = [...new Set(fallas)];
    if (n || tokens) {
      try { await guardarControles(s, nuevas, tokens, modelo, noLeidas); }
      catch (e) { if (noLeidas) e.message += ` Además, ${noLeidas === 1 ? 'una no se pudo leer' : noLeidas + ' no se pudieron leer'}: ${motivos.join('; ')}.`; throw e; }
    }
    progreso('');
    const hechas = previas.concat(Object.values(nuevas));
    return { controladas: hechas.length, coinciden: hechas.filter(x => x.coincide).length, con_diferencias: hechas.filter(x => !x.coincide).length,
      no_leidas: noLeidas, por_probar: corte ? 0 : porProbar.length - lote.length, sin_pdf: lista.length - conPdf.length,
      tokens: (antes.tokens || 0) + tokens, corte, fallas: motivos.slice(0, 4) };
  }
  /**
   * Guarda lo controlado con IA (y lo cobrado sin datos). Si GitHub no lo guarda, queda en PEND_CONTROL: lo guarda la
   * vuelta siguiente, "Guardar lo pendiente" o el cierre de sesión, sin volver a pagarlo. Cada guardado lleva una marca
   * (_guardados): si GitHub lo aplicó pero contestó con error, el reintento lo reconoce y no suma dos veces.
   */
  async function guardarControles(s, nuevas, tokens, modelo, noLeidas, idPrevio) {
    const id = idPrevio || (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
    const lista = Object.values(nuevas), n = lista.length, iguales = lista.filter(x => x.coincide).length;
    progreso('Guardando lo controlado con IA…');
    let escrito = null;
    await transaccion(async estado => {
      const ab = await abrirEstado(estado, s);
      const previo = (await abrirJSON(ab.dek, await estado.leer(RUTAS.controles))) || {};
      if ((previo._guardados || []).includes(id)) { escrito = { dek: ab.dek, controles: previo }; throw Object.assign(new Error('ya guardado'), { yaGuardado: true }); }
      const ctl = Object.assign(previo, nuevas);
      ctl._guardados = (previo._guardados || []).concat(id).slice(-50);
      const sinDatos = tokens - lista.reduce((a, r) => a + (Number(r.tokens) || 0), 0);
      if (sinDatos > 0) ctl._sin_lectura = { tokens: ((ctl._sin_lectura && ctl._sin_lectura.tokens) || 0) + sinDatos };
      escrito = { dek: ab.dek, controles: ctl };
      anotar(ab.boveda, s, 'control_con_ia', `${n} ${n === 1 ? 'resolución' : 'resoluciones'} (${iguales} ${iguales === 1 ? 'coincide' : 'coinciden'}, ${n - iguales} con diferencias)${noLeidas ? `, ${noLeidas} que no pudo leer` : ''}, ${tokens} tokens (${modelo})`);
      return { [RUTAS.controles]: await sellarDatos(ab.dek, ctl), [RUTAS.admin]: await sellarBovedaDe(ab, s) };
    }, 'Actualización del relevamiento').catch(e => {
      if (e && e.yaGuardado) return;
      PEND_CONTROL = { registros: nuevas, tokens, noLeidas, id, modelo };
      progreso('');
      throw new Error(`GitHub no guardó lo controlado con IA (${e.message}). Quedó en esta pestaña: tocá de nuevo "Controlar con IA" y se guarda sin volver a cobrarlo.`);
    });
    PEND_CONTROL = { registros: {}, tokens: 0, noLeidas: 0 };
    alGuardar(s, escrito.dek, { controles: limpiar(escrito.controles) });
    progreso('');
  }

  // ───────────── Ver un PDF guardado ─────────────
  async function verPDF(h) {
    const s = exigir('ver');
    const c = await cacheDatos(s);
    const a = indices(c).archivos[String(h || '')];
    if (!a || !a.pdf) throw new Error('Este PDF todavía no está guardado en la web. Subilo en "Cargar resoluciones", en el menú: si ya estaba leído, se guarda sin volver a leerlo.');
    return { nombre: a.nombre, bytes: await traerPDF(a) };
  }

  // ───────────── Correcciones ─────────────
  /** La fecha que leyó el disco (sin la corrección a mano): lo publicado de ese expediente. */
  const leidaDelDisco = reg => { const x = CACHE && CACHE.discoRes && CACHE.discoRes.exp && CACHE.discoRes.exp[String(reg.hash).slice(6)]; return (x && x.f) || reg.derivado.posee_desde; };
  async function revisar(c) {
    const s = exigir('revisar'); exigirToken();
    const id = String(c.id || '');
    const fecha = String(c.posee_desde || '').trim();
    if (fecha && (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || isNaN(Date.parse(fecha)))) throw new Error('La fecha corregida debe ser una fecha válida (día, mes y año).');
    const tipo = TIPOS.includes(String(c.tipo_documento)) ? String(c.tipo_documento) : null;
    // Firma quien ingresó: no se escribe a mano. "Con dudas" queda sin controlar, con la observación.
    // Después de "Controlar con IA", si las lecturas difieren: cuál vale (la del texto o la de la IA), elegida mirando el PDF.
    const vale = c.revisado && (c.vale === 'texto' || c.vale === 'ia') ? c.vale : null;
    const rev = limpiar({ revisado: !!c.revisado, dudas: !c.revisado && !!c.dudas || null, revisor: String(s.nombre || s.usuario || '').trim().slice(0, 80) || null,
      nota: String(c.nota || '').trim().slice(0, 500) || null, posee_desde: fecha || null, tipo_documento: tipo, vale, en: ahora() });
    // La resolución se busca en lo último que se calculó (VISTA): volver a calcular todo solo para encontrarla trababa la
    // página. El Tablero vuelve a traer los datos después de guardar, y ahí se calcula una sola vez.
    if (!VISTA) await datos();
    const reg = VISTA.todos.find(r => r.hash === id && r.derivado) || (VISTA.disco || []).find(r => r.hash === id);
    if (!reg) throw new Error('No encuentro esa resolución.');
    // La resolución leída en el disco de SIPO: el control vale para la fecha que se controló (si el disco lee otra, ya no).
    if (reg.fuente === 'disco') rev.base = leidaDelDisco(reg);
    let escrito = null;
    await ocupado(() => transaccion(async estado => {
      const ab = await abrirEstado(estado, s);
      const revs = (await abrirJSON(ab.dek, await estado.leer(RUTAS.revisiones))) || {};
      revs[id] = rev;
      anotar(ab.boveda, s, 'revision', [reg.derivado.expediente || reg.archivo, rev.vale === 'ia' ? 'vale la lectura de la IA' : rev.vale === 'texto' ? 'vale la lectura por texto' : rev.revisado ? 'controlada a mano' : rev.dudas ? 'con dudas' : 'sin controlar', rev.posee_desde ? 'posesión desde ' + rev.posee_desde.split('-').reverse().join('/') : '', rev.tipo_documento ? 'tipo corregido: ' + rev.tipo_documento : ''].filter(Boolean).join(' · '));
      escrito = { dek: ab.dek, revisiones: limpiar(revs) };
      return { [RUTAS.revisiones]: await sellarDatos(ab.dek, revs), [RUTAS.admin]: await sellarBovedaDe(ab, s) };
    }, 'Actualización del relevamiento'));
    alGuardar(s, escrito.dek, { revisiones: escrito.revisiones });
    return { ok: true, revision: rev, clasificacion: null };   // la clasificación nueva la trae el próximo /api/datos
  }

  /**
   * «Otro inmueble» de un expediente, cargado a mano según el informe de titularidad registral: 'si', 'no' o '' (sin dato:
   * borra lo cargado), con una nota corta. Se guarda en revisiones.enc con la clave 'inmueble:<expediente canónico>', con
   * quién y cuándo, y queda en la auditoría. Es un dato con su fuente: no concluye nada.
   */
  async function otroInmueble(c) {
    const s = exigir('revisar'); exigirToken();
    const canon = window.PierriSIA && window.PierriSIA.canonExpediente, exp = canon ? canon(c.expediente) : null;
    if (!exp) throw new Error('El número de expediente no es válido.');
    const estado = c.estado === 'si' || c.estado === 'no' ? c.estado : '';
    const nota = String(c.nota || '').trim().slice(0, 300) || null;
    const x = estado ? { estado, nota, por: String(s.nombre || s.usuario || '').trim().slice(0, 80) || null, en: ahora() } : null;
    let escrito = null;
    await ocupado(() => transaccion(async estadoGH => {
      const ab = await abrirEstado(estadoGH, s);
      const revs = (await abrirJSON(ab.dek, await estadoGH.leer(RUTAS.revisiones))) || {};
      if (x) revs['inmueble:' + exp] = x; else delete revs['inmueble:' + exp];
      anotar(ab.boveda, s, 'otro_inmueble', [exp, estado === 'si' ? 'tiene otro inmueble' : estado === 'no' ? 'no tiene otro inmueble' : 'sin dato (borrado)', estado ? 'informe de titularidad registral (a mano)' : '', nota ? 'nota: ' + nota : ''].filter(Boolean).join(' · '));
      escrito = { dek: ab.dek, revisiones: limpiar(revs) };
      return { [RUTAS.revisiones]: await sellarDatos(ab.dek, revs), [RUTAS.admin]: await sellarBovedaDe(ab, s) };
    }, 'Actualización del relevamiento'));
    alGuardar(s, escrito.dek, { revisiones: escrito.revisiones });
    return { ok: true, expediente: exp, otro_inmueble: x };
  }

  // ───────────── Padrón, inventario y Catastro ─────────────
  /**
   * Lee la planilla del Padrón en un proceso aparte (leer_planilla.js, con SheetJS): si el archivo viniera armado para
   * atacar la librería, no alcanza la página, que es donde están las llaves y el token. Vuelven solo las filas.
   */
  // La dirección del lector: armar_web.js le agrega la huella de su versión (?v=...).
  const LECTOR_PLANILLAS = 'leer_planilla.js?v=ooepeiccobdg';
  const VERSION_LECTOR = 2;
  /** Devuelve { v, hoja, hojas, filas } tal como lo manda el lector. */
  function leerPlanilla(bytes, modo) {
    return new Promise((ok, mal) => {
      const w = new Worker(LECTOR_PLANILLAS);
      const fin = (f, x) => { clearTimeout(t); w.terminate(); f(x); };
      const t = setTimeout(() => fin(mal, new Error('tardó demasiado en leerse')), modo ? 300000 : 120000);
      w.onmessage = e => {
        const r = e.data || {};
        if (r.v !== VERSION_LECTOR) return fin(ok, { viejo: true, filas: modo ? [] : (r.filas || []) });
        if (r.error) return fin(mal, new Error('el archivo no se pudo leer como planilla de Excel (' + r.error + ')'));
        fin(ok, r);
      };
      w.onerror = e => { e.preventDefault(); fin(mal, new Error(e.message || 'no se pudo leer (¿la computadora se quedó sin memoria?)')); };
      if (modo) w.postMessage({ bytes: bytes.buffer, modo }, [bytes.buffer]);
      else w.postMessage(bytes.buffer, [bytes.buffer]);
    });
  }
  /**
   * Lee el archivo con el lector de esta versión. Si el navegador tenía guardado uno anterior (GitHub Pages deja guardar
   * diez minutos), lo vuelve a pedir al servidor y prueba otra vez: Ctrl+F5 no alcanza, porque el lector se abre
   * después de cargada la página y la recarga forzada no lo alcanza.
   */
  async function leerConLector(cuerpo, modo) {
    for (let intento = 0; intento < 2; intento++) {
      const r = await leerPlanilla(new Uint8Array(await cuerpo.arrayBuffer()), modo);
      if (!r.viejo || (!modo && r.filas.length)) return r;   // el Padrón lo lee igual un lector anterior
      await fetch(LECTOR_PLANILLAS, { cache: 'reload' }).catch(() => {});
    }
    throw new Error('al navegador le sigue llegando la versión anterior del lector de planillas: el sitio se está actualizando. Esperá diez minutos y volvé a probar');
  }
  /** Guarda un archivo cifrado con la DEK, leyendo el último estado. cambiar(actual) devuelve el contenido nuevo. */
  async function guardarUno(s, clave, cambiar, accion, detalle) {
    let escrito = null;
    await ocupado(() => transaccion(async estado => {
      const ab = await abrirEstado(estado, s);
      const nuevo = await cambiar(await abrirJSON(ab.dek, await estado.leer(RUTAS[clave])));
      escrito = { dek: ab.dek, valor: limpiar(nuevo) };
      const archivos = { [RUTAS[clave]]: await sellarDatos(ab.dek, nuevo) };
      if (accion) { anotar(ab.boveda, s, accion, detalle); archivos[RUTAS.admin] = await sellarBovedaDe(ab, s); }
      return archivos;
    }, 'Actualización del relevamiento'));
    alGuardar(s, escrito.dek, { [clave]: escrito.valor });
    return escrito.valor;
  }
  async function cargarPadron(cuerpo, nombreCrudo) {
    const s = exigir('cargar'); exigirToken();
    const nombre = limpiar(String(nombreCrudo || 'padron.xls')).slice(0, 200);
    let filasHoja;
    filasHoja = (await leerConLector(cuerpo)).filas;   // el Tablero ya antepone "No se pudo cargar el Padrón:"
    if (!filasHoja.length) throw new Error('el archivo no tiene filas');
    const filas = window.PierriBase.filasPadron(filasHoja);
    await guardarUno(s, 'padron', () => ({ archivo: nombre, cargado_en: ahora(), filas }), 'carga_padron', `${nombre}: ${filas.length.toLocaleString('es-AR')} ${filas.length === 1 ? 'fila' : 'filas'}`);
    await datos();
    return { filas: filas.length, cruce: VISTA.cruce || { cruzados: 0, ambiguos: 0, no_figuran: 0, sin_nombre: 0 } };
  }
  async function cargarInventario(cuerpo, nombreCrudo) {
    const s = exigir('cargar'); exigirToken();
    const nombre = limpiar(String(nombreCrudo || 'inventario.csv')).slice(0, 200);
    const nuevo = window.PierriBase.filasInventario(await cuerpo.text(), nombre);
    await guardarUno(s, 'inventario', actual => {
      const a = actual || { archivo: '', filas: [] }, previo = a.archivo || '';
      return { archivo: previo && !previo.includes(nombre) ? previo + ' + ' + nombre : nombre, cargado_en: ahora(), filas: window.PierriBase.fusionarInventario(a.filas || [], nuevo) };
    }, 'carga_inventario', `${nombre}: ${nuevo.filas.length.toLocaleString('es-AR')} expedientes (${({ digitalizados: 'CSV de expedientes digitalizados', suac: 'CSV del SUAC' })[nuevo.formato] || nuevo.formato})`);
    const d = await datos();
    return { formato: nuevo.formato, origen: nuevo.origen, filas: nuevo.filas.length, descartadas: nuevo.descartadas, inventario: d.resumen.inventario };
  }
  /** Consulta cuentas en Catastro. Devuelve lo que hay que guardar: { cuenta: { p: parcela o null, en } }. */
  async function consultarParcelas(cuentas) {
    let enc;
    // Cada pedido tiene 20 segundos: si Catastro acepta la conexión y no contesta, no puede trabar una carga.
    try { enc = await window.PierriCore.consultarCatastro(cuentas, u => fetch(u, { signal: AbortSignal.timeout(20000) })); }
    catch (e) {
      // fetch falla sin respuesta si no hay internet, si Catastro no acepta consultas desde otra página (CORS) o si tardó.
      if (e instanceof TypeError || (e && (e.name === 'TimeoutError' || e.name === 'AbortError'))) throw new Error('Catastro no respondió desde el navegador (sin conexión, tardó demasiado, o el servidor de Catastro no acepta consultas desde esta página). Mientras tanto, lo que no tiene parcela se ubica por localidad.');
      throw e;
    }
    const t = ahora(), out = {};
    for (const c of cuentas) out[c] = { p: enc[c] || null, en: t };
    return limpiar(out);
  }
  async function ubicarInventario(maximo) {
    const s = exigir('cargar'); exigirToken();
    const c = await cacheDatos(s);
    const cuentas = window.PierriBase.cuentasSinParcela(c.inventario ? c.inventario.filas || [] : [], parcelasDe(c.catastro), Math.min(Number(maximo) || 500, 500));
    if (!cuentas.length) { const d = await datos(); return { consultadas: 0, encontradas: 0, pendientes: 0, inventario: d.resumen.inventario }; }
    // Mientras consulta cuenta como trabajo en curso, como la ubicación de la planilla.
    const nuevas = await ocupado(async () => {
      const n = await consultarParcelas(cuentas);
      for (const v of Object.values(n)) v.inv = true;
      await guardarUno(s, 'catastro', actual => sumarParcelas(actual, n));
      return n;
    });
    const d = await datos(), inv = d.resumen.inventario || {};
    return { consultadas: cuentas.length, encontradas: Object.values(nuevas).filter(v => v.p).length, pendientes: inv.pendientes_catastro || 0, inventario: inv };
  }
  /**
   * Consulta en Catastro las cuentas que todavía no se consultaron (de las resoluciones y de la planilla), de a una tanda
   * de hasta `maximo` y guardando cada tanda: con la planilla son decenas de miles, y si se corta, sigue donde quedó.
   * Devuelve cuántas se consultaron y se encontraron en esta tanda, y cuántas faltan.
   */
  // Lo consultado en Catastro que no se pudo guardar: se guarda primero en el próximo toque, sin volver a consultarlo.
  let PEND_CATASTRO = {};
  async function catastro(maximo) {
    const s = exigir('cargar'); exigirToken();
    const d = await datos(), consultadas = (CACHE && CACHE.catastro) || {};
    // Una cuenta que Catastro no encontró se vuelve a consultar pasado un mes (pudo haberse dado de alta la parcela).
    const haceUnMes = new Date(Date.now() - 30 * 86400000).toISOString();
    const yaConsultada = x => PEND_CATASTRO[x] || (consultadas[x] && (consultadas[x].p || String(consultadas[x].en || '') > haceUnMes));
    const todas = [...new Set(d.registros.map(r => r.derivado.geo).filter(g => g && g.cuenta_normalizada && !(g.catastro && g.catastro.encontrada))
      .map(g => g.cuenta_normalizada.replace(/\D/g, '')).filter(x => x.length === 12 && !yaConsultada(x)))];
    const previas = Object.keys(PEND_CATASTRO).length;
    if (!todas.length && !previas) {
      // Nada para consultar: se dice cuántas no encontró Catastro y desde cuándo se vuelve a probar la primera.
      const sin = [...new Set(d.registros.map(r => r.derivado.geo).filter(g => g && g.cuenta_normalizada && !(g.catastro && g.catastro.encontrada))
        .map(g => g.cuenta_normalizada.replace(/\D/g, '')).filter(x => consultadas[x] && !consultadas[x].p))];
      const primera = sin.map(x => String(consultadas[x].en || '')).filter(Boolean).sort()[0];
      return { ubicadas: 0, consultadas: 0, pendientes: 0, no_encontradas: sin.length,
        reintento: primera && !isNaN(Date.parse(primera)) ? new Date(Date.parse(primera) + 30 * 86400000).toISOString() : null };
    }
    // Cada tanda guarda una sola vez: hasta un minuto de consultas o las cuentas pedidas. Guardar muy seguido hace que
    // GitHub pida ir más despacio.
    const cuentas = todas.slice(0, Math.min(Number(maximo) || 20000, 20000)), hasta = Date.now() + 60000;
    progreso(`Consultando Catastro: faltan ${todas.length.toLocaleString('es-AR')} cuentas…`);
    // Mientras consulta cuenta como trabajo en curso: el navegador avisa antes de cerrar y la sesión no se vence.
    return ocupado(async () => {
      try {
        // De a 50 cuentas por pedido: si uno falla, se guarda lo que sí contestó. Tres fallas seguidas cortan la tanda.
        const nuevas = Object.assign({}, PEND_CATASTRO);
        let fallas = 0, seguidas = 0, error = null, i = 0;
        for (; i < cuentas.length && Date.now() < hasta; i += 50) {
          const lote = cuentas.slice(i, i + 50);
          try { Object.assign(nuevas, await consultarParcelas(lote)); seguidas = 0; }
          catch (e) { fallas += lote.length; error = e; if (++seguidas >= 3) { i += 50; break; } }
          if (i % 500 === 0) progreso(`Consultando Catastro: ${Math.min(i + 50, cuentas.length).toLocaleString('es-AR')} cuentas en esta tanda (faltan ${todas.length.toLocaleString('es-AR')})…`);
        }
        const n = Object.keys(nuevas).length;
        if (!n) throw error || new Error('Catastro no respondió');
        progreso('Guardando las parcelas encontradas…');
        try { await guardarUno(s, 'catastro', actual => sumarParcelas(actual, nuevas)); }
        catch (e) { PEND_CATASTRO = nuevas; e.consultadas = n - previas; throw e; }
        PEND_CATASTRO = {};
        return { ubicadas: Object.values(nuevas).filter(v => v.p).length, consultadas: n - previas, pendientes: todas.length - (n - previas),
          fallas: fallas ? `${fallas} cuentas no se pudieron consultar: ${(error && error.message) || 'error'}` : null };
      } finally { progreso(''); }
    });
  }
  /**
   * Carga la planilla de trámites de la UEST (.xlsx del SIA). Reemplaza a la anterior: es la exportación completa.
   * Se lee en el proceso aparte, como el Padrón, y se guarda solo lo que sirve (pierri_sia.js).
   */
  async function cargarSIA(cuerpo, nombreCrudo) {
    const s = exigir('cargar'); exigirToken();
    const nombre = limpiar(String(nombreCrudo || 'planilla.xlsx')).slice(0, 200);
    let leida;
    progreso(`Leyendo ${nombre} (una planilla grande tarda un minuto)…`);
    await ocupado(async () => {
      try {
        const hojas = await leerConLector(cuerpo, 'matriz');
        const cuales = hojas.hojas && hojas.hojas.length > 1 ? ` (el archivo tiene las hojas ${hojas.hojas.map(h => '«' + h + '»').join(', ')}${hojas.hoja ? '; se leyó «' + hojas.hoja + '»' : ''})` : '';
        if (!hojas.filas.length) throw new Error('el archivo no tiene filas' + cuales);
        try { leida = window.PierriSIA.filasSIA(hojas.filas, { fecha1904: hojas.fecha1904 }); }
        catch (e) { throw new Error(String(e.message || e) + cuales); }
        if (!leida.filas.length) throw new Error('no tiene ningún expediente con número válido');
        progreso(`Guardando ${leida.filas.length.toLocaleString('es-AR')} expedientes cifrados…`);
        await guardarUno(s, 'sia', () => ({ archivo: nombre, cargado_en: ahora(), filas: leida.filas }), 'carga_planilla_sia', `${nombre}: ${leida.filas.length.toLocaleString('es-AR')} expedientes`);
      } finally { progreso(''); }
    });
    const d = await datos();
    return { expedientes: leida.filas.length, descartadas: leida.descartadas, planilla: d.resumen.planilla };
  }
  async function inventarioLocalidades() {
    const d = await datos(), c = CACHE;
    if (!c || !c.inventario) return { localidades: [], inventario: d.resumen.inventario || { cargado: false } };
    return { localidades: window.PierriBase.inventarioPorLocalidad(c.inventario.filas || [], parcelasDe(c.catastro)), inventario: d.resumen.inventario };
  }
  async function archivos() {
    await datos();
    const lista = new Map();
    for (const r of VISTA.todos) if (r.hash_archivo && !lista.has(r.hash_archivo)) lista.set(r.hash_archivo, { hash: r.hash_archivo, nombre: (r.tomo && r.tomo.archivo) || r.archivo, tipo: r.tomo ? 'tomo' : 'suelta', paginas: null, unidades: null, cargado_en: r.cargado_en || null });
    for (const [h, a] of Object.entries(VISTA.archivos)) if (a.tipo !== 'kit') lista.set(h, { hash: h, nombre: a.nombre, tipo: a.tipo, paginas: a.paginas, unidades: a.unidades, cargado_en: a.cargado_en });
    const orden = [...lista.values()].sort((a, b) => String(a.cargado_en || '').localeCompare(String(b.cargado_en || '')) || String(a.nombre).localeCompare(String(b.nombre)));
    return { archivos: window.PierriBase.archivosDesde(VISTA.todos, orden) };
  }

  async function auditoria() {
    const s = exigir('administrar');
    const boveda = await verUsuarios(s);
    return { registros: (boveda.cambios || []).slice().reverse().map((c, i) => ({ id: i, fecha: c.fecha, usuario: c.usuario, rol: 'admin', accion: c.accion, detalle: c.detalle, ip: 'web' })) };
  }

  async function token(metodo, c) {
    const s = exigir('administrar');
    if (metodo === 'DELETE') { await guardarToken(s, ''); return { ok: true, token: false }; }
    const t = String(c.token || '').trim();
    if (!t) throw new Error('Pegá el permiso de GitHub (token).');
    let repo;
    try { repo = await gh(t, 'GET', ''); }
    catch (e) { if (e.status === 401) throw new Error('GitHub no acepta ese permiso (token): está vencido, revocado o mal copiado. Pegalo de nuevo en este campo.'); throw e; }
    if (repo.permissions && repo.permissions.push === false) throw new Error('Con ese permiso (token) no se puede escribir en este repositorio: al crearlo, dale «Contents: Read and write».');
    await guardarToken(s, t);
    CACHE = null;
    // Con lo del disco abierto y sin el permiso hasta ahora: lo pendiente se sube y lo del sistema se trae ya.
    if (DISCO.db && !discoTrabajando()) sincronizar();
    return { ok: true, token: true };
  }

  // ───────────── El disco: el diagnóstico gratis (docs/DISENO_embudo_disco.md §6) ─────────────
  /*
   * Solo el administrador, y en la computadora del disco. Recorre los PDF de una carpeta de esta computadora con pdf.js y
   * pdf-lib, en procesos aparte (pierri_disco_worker.js), sin IA, sin subir ningún PDF ni su texto y sin escribir nada en
   * el disco. En GitHub escribe la llave del disco (LLD), una vez, adentro de la bóveda del administrador, y lo mirado,
   * cifrado con esa llave, en la rama «disco» (ver «En el sistema», más abajo).
   *
   * Lo que se mira es el expediente: una carpeta con un PDF por cara de hoja (la entrega de SIPO, §6.2) se mira entera,
   * como un solo PDF, y deja un solo registro; cualquier otro PDF es un expediente solo (unidadesDe, pierri_disco.js). Lo
   * listado guarda los archivos sueltos con su tamaño y, de cada carpeta de páginas, la ruta, cuántos archivos y la firma
   * de sus nombres: el millón y medio de archivos de la entrega no se mide uno por uno al listar, ni tiene un registro cada uno.
   *
   * Lo que mira de cada expediente queda en IndexedDB («pierri_disco»), cifrado con la LLD (y se sube al sistema, también
   * cifrado con ella, para verlo desde otra computadora de administración): todos los sitios de GitHub Pages
   * de la cuenta comparten el almacenamiento del navegador (§2). No se cifra con la DEK porque la DEK cambia al desactivar
   * a alguien o cambiar una contraseña, y lo guardado no se podría abrir más; la LLD viaja en la bóveda, que se vuelve a
   * sellar entera en cada cambio. La clave de cada archivo en IndexedDB no es su ruta sino una huella HMAC de la ruta: las
   * rutas no quedan a la vista. La referencia a la carpeta (el permiso de Chrome) no se puede cifrar y va aparte.
   *
   * El avance no depende de temporizadores, que la pestaña oculta frena (§2): lo mueve el fin de cada archivo. El único
   * temporizador es uno suelto por archivo, que corta al proceso si pdf.js se traba.
   */
  // La dirección del proceso del disco: armar_web.js le agrega la huella de su versión (?v=...).
  const TRABAJADOR_DISCO = 'pierri_disco_worker.js?v=coifioicaaff';
  const BASE_DISCO = 'pierri_disco';
  const MUESTRA_DISCO = 200;            // «Muestra rápida»: expedientes
  const TESTIGOS_DISCO = 5;             // archivos fijos (ruta y tamaño) para reconocer la misma carpeta
  const SEGUIDOS_DESCONEXION = 3;       // errores de lectura seguidos: se desconectó el disco
  const PROCESOS_MAXIMOS = 8;           // «Rápido»: núcleos menos uno, hasta 8 (cada proceso usa 200 a 280 MB [C])
  const MEDIR_A_LA_VEZ = 16;            // al listar, cuántos archivos se miden (tamaño y fecha) a la vez
  const MOSTRAR_PROBLEMAS = 300;        // la lista de problemas en pantalla
  const LECTURA_MAXIMA_MS = 5 * 60 * 1000;   // leer un archivo del disco, antes de que empiece a contar el minuto de pdf.js
  const INTENTOS_SUBCARPETA = 3;       // una subcarpeta que no contesta en el plazo se vuelve a pedir, hasta 3 veces en total
  const PLAZO_LISTAR_MS = 180000;      // la primera entrada al recorrer una carpeta: Chrome la lee entera antes de contestar
  const PLAZO_DISCO_MS = 20000;         // pedirle un archivo a Chrome (getFile), o sondear el disco: un disco cortado puede no contestar nunca
  const ERRORES_LECTURA = ['NotFoundError', 'NotReadableError'];
  const ERRORES_PERMISO = ['NotAllowedError', 'SecurityError'];
  // Carpetas del sistema que Windows pone en la raíz de un disco y que no se pueden leer: ni se intenta.
  const CARPETAS_DEL_SISTEMA = /^(\$RECYCLE\.BIN|System Volume Information|\$Recycle\.Bin|RECYCLER|Config\.Msi)$/i;
  const OTRA_LLAVE = 'Lo guardado en esta computadora no se puede abrir. Tocá «Borrar el diagnóstico» (en «Más opciones») y elegí «Solo en esta computadora»: lo guardado en el sistema se vuelve a traer, y lo que falte se vuelve a mirar, gratis.';
  const PROBLEMAS_DISCO = {
    danado: 'está dañado o incompleto: no se pudo abrir',
    con_contrasena: 'tiene contraseña: no se puede abrir sin ella',
    vacio: 'está vacío',
    no_pdf: 'no es un PDF, aunque el nombre termine en .pdf',
    lento: 'tardó más de un minuto y se dejó de mirar',
    caida: 'hizo caer la página dos veces al mirarlo (¿demasiado grande para la memoria?): se dejó de mirar',
    falla: 'no se pudo mirar: se vuelve a probar cuando toques «Seguir»',
    lectura: 'no se pudo leer del disco: se vuelve a probar cuando toques «Seguir»',
    pendiente: 'no se pudo leer del disco: se vuelve a probar al final',
  };
  const ordenRutas = new Intl.Collator('es', { numeric: true, sensitivity: 'base' }).compare;   // el de pierri_disco.js
  const esPdf = x => /\.pdf$/i.test(x.ruta);
  const nombreDeError = e => { const n = String((e && e.name) || 'Error'); return /^[A-Za-z]{1,40}$/.test(n) ? n : 'Error'; };
  /**
   * Con plazo: si el disco no contesta en PLAZO_DISCO_MS, es un NotReadableError (como un archivo que no se deja leer),
   * con e.plazo para distinguirlo de un error que el disco sí contestó.
   */
  function conPlazoDisco(promesa, largo) {
    let t;
    // Las pruebas lo achican (__plazoDiscoPrueba); el sitio no lo define nunca. «largo»: la primera entrada de una carpeta,
    // que Chrome contesta recién después de leer la carpeta entera (35.007 subcarpetas en un disco externo pasan de 20 s).
    const ms = window.__plazoDiscoPrueba > 0 ? window.__plazoDiscoPrueba : largo ? PLAZO_LISTAR_MS : PLAZO_DISCO_MS;
    const vencido = new Promise((ok, mal) => { t = setTimeout(() => { const e = new Error('el disco no contestó'); e.name = 'NotReadableError'; e.plazo = true; e.largo = !!largo; mal(e); }, ms); });
    return Promise.race([promesa, vencido]).finally(() => clearTimeout(t));
  }

  const DISCO = {
    estado: 'cerrado',   // cerrado · abriendo · sin_llave · otra_llave · listo · listando · trabajando · pausando
    usuario: null, llaves: null, db: null, abriendo: null,
    registros: new Map(),   // ruta del expediente (la carpeta o el archivo) → registro de diagnosticarPdf o diagnosticarCarpeta
    ajustes: {},            // carpeta, archivos, carpetas, listado, resumen, preferencias (todo cifrado en el almacén «ajustes»)
    handle: null,           // la carpeta guardada (FileSystemDirectoryHandle), para «Seguir» en otra visita
    fuente: null,           // la carpeta de esta visita: { tipo: 'carpeta' | 'lista', nombre, handle?, archivos? }
    listando: null,         // la carpeta que esta pestaña está listando ahora (comprobada al empezar: ver fuenteParaVer)
    lista: null,            // los archivos sueltos listados en esta visita: [{ ruta, tamano, fechaMod, obtener }]
    carpetasVisita: null,   // las carpetas de páginas listadas en esta visita: ruta → { ruta, nombres, firma, archivos() }
    corrida: null, avance: null, mensaje: '', error: '', alternativa: false, arrancando: false,
    wake: null, wakeOk: null, persistente: null, ultimoAviso: 0, muestra: null,
    sello: null,            // el último sello que esta pestaña leyó o escribió (ver nuevoSello)
    pendientes: new Set(),  // rutas de los expedientes mirados acá que todavía no se guardaron en el sistema (GitHub)
    // Los documentos de cada expediente, leídos por texto (pierri_documentos.js): su propia base y lo que falta subir.
    docs: new Map(),        // ruta del expediente → registro de documentos
    pendDocs: new Set(),    // rutas cuyos documentos todavía no se guardaron en el sistema
    dbDocs: null,           // la base «pierri_disco_docs»
    cambios: 0,             // sube con cada cosa guardada: lo que se calcula sobre todo lo mirado se recalcula solo si cambió
  };
  /**
   * Lo calculado sobre todo lo mirado (35.007 expedientes), una vez por cambio: el panel se dibuja hasta cuatro veces por
   * segundo. Durante una corrida cada expediente guardado es un cambio: para dibujar el panel (fotoDisco, DISCO.enFoto), si
   * la cuenta tarda (más de FOTO_LENTA_MS: con el disco entero, cientos), vale la hecha hace menos de FOTO_VIVA_MS; lo demás
   * (el resumen, la revisión, la corrida misma) se calcula siempre al día. Sin esto, con el disco entero, recorrer todo lo
   * mirado varias veces por cada expediente guardado trababa la página.
   */
  const FOTO_VIVA_MS = 2000, FOTO_LENTA_MS = 15;
  function memoDisco(nombre, fn) {
    const a = DISCO.ajustes, m = DISCO._memo || (DISCO._memo = {}), x = m[nombre];
    if (x && x.a === a.archivos && x.c === a.carpetas && x.p === a.preferencias && x.r === DISCO.registros && x.d === DISCO.docs
      && (x.k === DISCO.cambios || (DISCO.enFoto && DISCO.corrida && x.ms > FOTO_LENTA_MS && performance.now() - x.t < FOTO_VIVA_MS))) return x.v;
    const t = performance.now(), v = fn(), ms = performance.now() - t;
    m[nombre] = { k: DISCO.cambios, a: a.archivos, c: a.carpetas, p: a.preferencias, r: DISCO.registros, d: DISCO.docs, t, ms, v };
    return v;
  }
  // También mientras lee el piloto con IA (PIL.corrida, ver «El piloto») o las resoluciones (IAD.corrida): una sola cosa a la vez con el disco.
  const discoTrabajando = () => !!DISCO.corrida || DISCO.estado === 'listando' || !!PIL.corrida || !!IAD.corrida;
  // La revisión a ojo (ver «Revisar a ojo», más abajo): la muestra armada, la carpeta para ver páginas y lo contado.
  const REV = { firma: null, muestra: null, armando: null, fuente: null, cuentas: new Map(), fechas: new Map() };
  const respuestasRevision = () => { const r = DISCO.ajustes.revision; return r && typeof r === 'object' ? r : {}; };

  /** Le cuenta al Tablero cómo va. Durante la corrida, como mucho cuatro veces por segundo; los cambios de estado, siempre. */
  function avisarDisco(forzar) {
    const t = performance.now();
    if (!forzar && t - DISCO.ultimoAviso < 250) return;
    DISCO.ultimoAviso = t;
    try { window.dispatchEvent(new CustomEvent('pierri-disco', { detail: fotoDisco() })); } catch (e) { /* sin pantalla */ }
  }
  /** La muestra rápida de lo listado: 200 expedientes (se calcula una vez por listado). */
  function muestraDe(unidades) {
    if (!DISCO.muestra || DISCO.muestra.de !== unidades) DISCO.muestra = { de: unidades, rutas: new Set(window.PierriDisco.elegirMuestra(unidades.map(x => x.ruta), MUESTRA_DISCO)) };
    return DISCO.muestra.rutas;
  }
  /**
   * Los expedientes listados, en el orden del recorrido: cada PDF suelto ({ ruta, tamano, fechaMod }, la misma entrada de
   * ajustes.archivos) y cada carpeta de páginas ({ ruta, firma, n, carpeta: true }). Se calcula una vez por listado.
   */
  function unidadesListadas() {
    const a = DISCO.ajustes.archivos, c = DISCO.ajustes.carpetas;
    if (!a) return null;
    if (!DISCO._uni || DISCO._uni.a !== a || DISCO._uni.c !== c) {
      const u = a.filter(esPdf).concat(c && c.unidades ? c.unidades.map(x => ({ ruta: x.ruta, firma: x.firma, n: x.n, carpeta: true })) : []);
      u.sort((x, y) => ordenRutas(x.ruta, y.ruta));
      DISCO._uni = { a, c, u, mapa: new Map(u.map(x => [x.ruta, x])) };
    }
    return DISCO._uni.u;
  }
  /** La entrada de lo listado de un expediente: su tamaño y su fecha (o la firma de la carpeta) son contra lo que se compara al retomar. */
  function entradaListada(ruta) {
    if (!unidadesListadas()) return null;
    return DISCO._uni.mapa.get(ruta) || null;
  }
  /** Los expedientes del modo elegido, en el orden del recorrido. */
  function objetivoDisco(modo) {
    const u = unidadesListadas();
    if (!u) return null;
    if (modo !== 'muestra') return u;
    const m = muestraDe(u);
    return u.filter(x => m.has(x.ruta));
  }
  /** Cuántos archivos y cuántos PDF hay en lo listado: los sueltos y los de las carpetas de páginas. */
  function cuentaListada() {
    const a = DISCO.ajustes.archivos, c = DISCO.ajustes.carpetas;
    if (!a) return null;
    const enCarpetas = c && c.paginas ? c.paginas.archivos : 0;
    return { archivos: a.length + enCarpetas, pdfs: a.filter(esPdf).length + enCarpetas };
  }
  /** Si el archivo ya se intentó con estas reglas: mirado, o anotado como que no se pudo mirar. */
  const intentadoDisco = x => window.PierriDisco.intentado(DISCO.registros.get(x.ruta), x);
  const procesosRapido = () => Math.max(1, Math.min((Number(navigator.hardwareConcurrency) || 2) - 1, PROCESOS_MAXIMOS));
  /** Lo que el Tablero necesita para dibujar el panel. Las rutas van solo en la lista de problemas. */
  function fotoDisco() {
    DISCO.enFoto = true;
    try { return fotoDiscoAhora(); } finally { DISCO.enFoto = false; }
  }
  /** Lo que sale de recorrer todo lo mirado: una vez por cambio (y en una corrida, como mucho cada FOTO_VIVA_MS). */
  function cuentasFoto(objetivo, pdfs) {
    return memoDisco('cuentasFoto', () => {
      let hechos = 0, dominioFaltan = 0, ddjjFaltan = 0;
      // Lo mirado con reglas anteriores con la resolución leída entera y sin el dominio (disco-8): «Seguir» vuelve a abrir
      // solo las páginas de la resolución. Los del modo elegido.
      if (objetivo) for (const x of objetivo) { const r = DISCO.registros.get(x.ruta); if (window.PierriDisco.yaMirado(r, x)) { hechos++; if (window.PierriDisco.faltaDominio(r)) dominioFaltan++; if (window.PierriDisco.faltaDdjj(r)) ddjjFaltan++; } }
      const lista = [];
      let problemas = 0, paginas = 0, reglasViejas = 0;
      const medidos = [];
      for (const r of DISCO.registros.values()) {
        if (r.estado === 'ok') {
          paginas += r.paginas || 0;
          // Mirado con reglas anteriores que lo cambian (PierriDisco.vigente): «Seguir» lo vuelve a mirar.
          if (!window.PierriDisco.vigente(r)) reglasViejas++;
          if (r.ms && r.ms.total > 0) medidos.push(r);
          // Una carpeta de páginas con algún archivo que no se pudo abrir: se miró sin esas páginas, y se avisa.
          if (r.archivos_mal) {
            const n = Object.values(r.archivos_mal).reduce((a, b) => a + b, 0);
            problemas++;
            if (lista.length < MOSTRAR_PROBLEMAS) lista.push({ ruta: r.ruta, que: `${n === 1 ? 'un archivo no se pudo abrir' : `${miles(n)} archivos no se pudieron abrir`} (dañado, vacío o con contraseña): se miró sin esas páginas` });
          }
          continue;
        }
        problemas++;
        if (lista.length < MOSTRAR_PROBLEMAS) lista.push({ ruta: r.ruta, que: PROBLEMAS_DISCO[r.estado === 'falla' && r.lectura ? 'lectura' : r.estado] || PROBLEMAS_DISCO.falla });
      }
      // Lo que tarda cada archivo, con los procesos con que se midió (con «Rápido», cada uno tarda más pero van varios a la vez).
      // Con la muestra rápida mirada entera, con ella sola: es al azar. Si no, con lo mirado, que en el orden de las carpetas
      // no es una muestra (alAzar false): el panel lo dice, como el resumen.
      let tp = null, alAzar = false;
      if (pdfs && pdfs.length) {
        const m = muestraDe(pdfs), enMuestra = pdfs.filter(x => m.has(x.ruta));
        if (enMuestra.length && enMuestra.every(intentadoDisco)) {
          const t = window.PierriDisco.tiempoPorArchivo(medidos.filter(r => m.has(r.ruta)), 1);
          if (t.cuantos >= 20) { tp = t; alAzar = true; }
        }
      }
      if (!tp) tp = window.PierriDisco.tiempoPorArchivo(medidos, 1);
      return { hechos, dominioFaltan, ddjjFaltan, lista, problemas, paginas, reglasViejas, tp, alAzar };
    });
  }
  function fotoDiscoAhora() {
    const a = DISCO.ajustes, c = DISCO.corrida, pref = a.preferencias || {}, modo = pref.modo === 'todo' ? 'todo' : 'muestra';
    const objetivo = objetivoDisco(modo), pdfs = unidadesListadas(), cuenta = cuentaListada();
    const k = cuentasFoto(objetivo, pdfs), { hechos, dominioFaltan, ddjjFaltan, paginas, reglasViejas, tp, alAzar } = k, lista = k.lista.slice();
    let problemas = k.problemas;
    if (c && !c.docs) for (const it of c.reintentos.concat(c.leerAlFinal)) {
      if (it.lectura) { problemas++; if (lista.length < MOSTRAR_PROBLEMAS) lista.push({ ruta: it.ruta, que: PROBLEMAS_DISCO.pendiente }); }
    }
    lista.sort((x, y) => ordenRutas(x.ruta, y.ruta));
    let faltaMs = null;
    // Lo que falta, a la velocidad de esta corrida (con todos sus procesos): desde el tercer archivo.
    if (c && !c.docs && c.hechos >= 3 && objetivo) faltaMs = (performance.now() - c.inicio) / c.hechos * Math.max(0, objetivo.length - hechos + dominioFaltan + ddjjFaltan);
    return {
      estado: DISCO.estado, mensaje: DISCO.mensaje, error: DISCO.error, alternativa: DISCO.alternativa,
      carpeta: a.carpeta ? { nombre: a.carpeta.nombre || '', tipo: a.carpeta.tipo } : null,
      enEstaVisita: !!DISCO.fuente, guardada: !!DISCO.handle,
      modo, velocidad: pref.velocidad === 'rapido' ? 'rapido' : 'despacio', procesosRapido: procesosRapido(),
      // archivos y pdfs: lo listado (también lo de las carpetas de páginas); expedientes: lo que se mira.
      archivos: cuenta ? cuenta.archivos : null, pdfs: cuenta ? cuenta.pdfs : null, expedientes: pdfs ? pdfs.length : null,
      enCarpetas: a.carpetas && a.carpetas.unidades ? a.carpetas.unidades.length : 0,
      total: objetivo ? objetivo.length : null, hechos, faltaMs, mirados: DISCO.registros.size, paginas, reglasViejas, dominioFaltan, ddjjFaltan,
      cambios: DISCO.cambios,   // sube con cada cosa guardada: la lista vuelve a pedir lo que tiene cada expediente
      // Lo que lleva en promedio cada expediente ya mirado, con los procesos con que se midió (procesosMedidos): con eso el
      // panel dice cuánto lleva todo el disco.
      msArchivo: tp.cuantos >= 20 ? tp.ms / tp.procesos : null, procesosMedidos: tp.procesos, alAzar,
      problemas, listaProblemas: lista, avance: DISCO.avance,
      procesos: c ? c.procesos.length : 0, conPlanilla: c ? c.conPlanilla : hayPlanilla(),
      listado: a.listado ? { filas: a.listado.filas.length, total: a.listado.total, sin_expediente: a.listado.sin_expediente } : null,
      resumen: a.resumen || null, firma: firmaDisco(), persistente: DISCO.persistente, revisadas: Object.keys(respuestasRevision()).length,
      // Lo mirado vino del sistema y la carpeta no se eligió en esta computadora: el disco está en otra.
      sinDiscoAca: !DISCO.fuente && !DISCO.handle && !!(a.carpeta && a.carpeta.tipo === 'carpeta'),
      sistema: fotoSistema(),
      // El resultado del disco, publicado para todos (datos/disco_resultados.enc).
      resultados: fotoResultados(),
      // La declaración jurada leída por texto, publicada para todos (datos/disco_ddjj.enc).
      ddjj: fotoDdjj(),
      // La corrida en marcha: el diagnóstico o la lectura de los documentos (las dos usan el mismo candado y los mismos procesos).
      que: c ? (c.docs ? 'docs' : 'diag') : null,
      documentos: fotoDocs(),
      // El piloto de la lectura con IA (ver «El piloto»): solo cifras.
      piloto: fotoPiloto(),
      // La lectura con IA de las resoluciones encontradas: solo cifras.
      iaDisco: fotoIAD(),
    };
  }
  const hayPlanilla = () => !!(CACHE && CACHE.sia && (CACHE.sia.filas || []).length);

  // ── La llave del disco (LLD), en la bóveda del administrador ──
  /**
   * La LLD: 32 bytes al azar, guardados en la bóveda (boveda.lld) la primera vez que se usa el panel. Se crea en una
   * transacción, como los cambios de usuarios, y queda anotada. Si otra pestaña la creó en el medio, vale esa.
   * Sin crear, devuelve null si todavía no existe.
   */
  async function llaveDelDisco(s, crear) {
    if (s.lld) return s.lld;
    let lld = (await verUsuarios(s)).lld || null;
    if (!lld && crear) {
      exigirToken();
      const YA = { ya: true };
      try {
        await ocupado(() => transaccion(async estado => {
          const ab = await abrirEstado(estado, s);
          if (ab.boveda.lld) { lld = ab.boveda.lld; throw YA; }
          lld = { k: b64(azar(32)), creada: ahora() };
          ab.boveda.lld = lld;
          anotar(ab.boveda, s, 'llave_disco', 'se creó la llave del disco');
          return { [RUTAS.admin]: await sellarBovedaDe(ab, s) };
        }, 'Llave del disco'));
      } catch (e) { if (e !== YA) throw e; }
    }
    if (lld) s.lld = lld;
    return lld;
  }
  /**
   * De la LLD salen tres llaves no extraíbles: una para cifrar en esta computadora (AES-GCM), otra para la clave de cada
   * archivo (HMAC) y otra para cifrar lo que se guarda en el sistema (GitHub).
   */
  async function llavesDelDisco(lld) {
    const base = await S.importKey('raw', desb64(lld.k), 'HKDF', false, ['deriveKey']);
    const hk = info => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('relevamiento-pierri:disco:' + info) });
    return { aes: await S.deriveKey(hk('datos'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
      hmac: await S.deriveKey(hk('claves'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
      sistema: await S.deriveKey(hk('sistema'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) };
  }
  // El almacén y la clave van como datos adicionales: un sobre no se puede pasar a otra clave sin que se note.
  const aadDisco = (almacen, clave) => te.encode(almacen + '/' + clave);
  async function sellarDisco(almacen, clave, valor) {
    const iv = azar(12);
    return { iv, datos: new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv, additionalData: aadDisco(almacen, clave) }, DISCO.llaves.aes, te.encode(JSON.stringify(valor)))) };
  }
  async function abrirSobreDisco(almacen, clave, sobre) {
    return JSON.parse(td.decode(await S.decrypt({ name: 'AES-GCM', iv: sobre.iv, additionalData: aadDisco(almacen, clave) }, DISCO.llaves.aes, sobre.datos)));
  }
  const claveDeRuta = async ruta => hex(new Uint8Array(await S.sign('HMAC', DISCO.llaves.hmac, te.encode(ruta))));

  // ── IndexedDB ──
  function abrirBaseDisco() {
    return new Promise((ok, mal) => {
      // Versión 2: suma «subir», las claves (HMAC) de lo mirado que todavía no se guardó en el sistema.
      const r = indexedDB.open(BASE_DISCO, 2);
      r.onupgradeneeded = () => { for (const n of ['archivos', 'ajustes', 'carpeta', 'subir']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
      r.onsuccess = () => {
        const db = r.result;
        // Otra pestaña borra el diagnóstico: esta suelta la base para no trabarla.
        db.onversionchange = () => { db.close(); if (DISCO.db === db) { DISCO.db = null; DISCO.estado = 'cerrado'; DISCO.registros = new Map(); DISCO.ajustes = {}; avisarDisco(true); } };
        ok(db);
      };
      r.onerror = () => mal(r.error);
      r.onblocked = () => mal(new Error('Hay otra pestaña de la web con el disco abierto: cerrala y volvé a tocar.'));
    });
  }
  /** Una transacción: hacer(almacen) devuelve un pedido (o nada); al completarse, su resultado. */
  function txDisco(almacen, modo, hacer) {
    return new Promise((ok, mal) => {
      const t = DISCO.db.transaction(almacen, modo);
      let res;
      const p = hacer(t.objectStore(almacen));
      if (p) p.onsuccess = () => { res = p.result; };
      t.oncomplete = () => ok(res);
      t.onerror = () => mal(t.error);
      t.onabort = () => mal(t.error || new Error('el navegador no lo guardó'));
    });
  }
  /** Una transacción de escritura sobre varios almacenes a la vez (todo o nada). */
  function txVarios(almacenes, hacer) {
    return new Promise((ok, mal) => {
      const t = DISCO.db.transaction(almacenes, 'readwrite');
      hacer(t);
      t.oncomplete = () => ok();
      t.onerror = () => mal(t.error);
      t.onabort = () => mal(t.error || new Error('el navegador no lo guardó'));
    });
  }
  function leerAlmacen(almacen) {
    return new Promise((ok, mal) => {
      const t = DISCO.db.transaction(almacen, 'readonly'), st = t.objectStore(almacen), k = st.getAllKeys(), v = st.getAll();
      t.oncomplete = () => ok([k.result, v.result]);
      t.onerror = () => mal(t.error);
    });
  }
  // ── La base de los documentos ──
  // «pierri_disco_docs», aparte de «pierri_disco»: sumarle almacenes a esa obligaría a cambiar su versión, y una pestaña
  // con la versión anterior del sitio que está mirando el disco (puede ser toda la noche) se quedaría sin su base en el
  // medio. Misma llave (la LLD), mismo cifrado (el almacén y la clave como datos adicionales), misma clave HMAC por ruta.
  const BASE_DOCS = 'pierri_disco_docs';
  function abrirBaseDocs() {
    return new Promise((ok, mal) => {
      const r = indexedDB.open(BASE_DOCS, 1);
      r.onupgradeneeded = () => { for (const n of ['documentos', 'subir']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => { db.close(); if (DISCO.dbDocs === db) { DISCO.dbDocs = null; DISCO.docs = new Map(); DISCO.pendDocs = new Set(); avisarDisco(true); } };
        ok(db);
      };
      r.onerror = () => mal(r.error);
      r.onblocked = () => mal(new Error('Hay otra pestaña de la web con el disco abierto: cerrala y volvé a tocar.'));
    });
  }
  /** Una transacción en la base de los documentos, sobre uno o más almacenes (todo o nada). */
  function txDocs(almacenes, modo, hacer) {
    return new Promise((ok, mal) => {
      const t = DISCO.dbDocs.transaction(almacenes, modo);
      let res;
      const p = hacer(t);
      if (p) p.onsuccess = () => { res = p.result; };
      t.oncomplete = () => ok(res);
      t.onerror = () => mal(t.error);
      t.onabort = () => mal(t.error || new Error('el navegador no lo guardó'));
    });
  }
  function leerAlmacenDocs(almacen) {
    return new Promise((ok, mal) => {
      const t = DISCO.dbDocs.transaction(almacen, 'readonly'), st = t.objectStore(almacen), k = st.getAllKeys(), v = st.getAll();
      t.oncomplete = () => ok([k.result, v.result]);
      t.onerror = () => mal(t.error);
    });
  }
  /** Trae a la memoria los documentos guardados en esta computadora (y cuáles faltan subir). */
  async function cargarDocs() {
    if (!DISCO.dbDocs) DISCO.dbDocs = await abrirBaseDocs();
    const [claves, sobres] = await leerAlmacenDocs('documentos');
    const docs = new Map(), rutaDe = new Map();
    for (let i = 0; i < sobres.length; i += 500) {
      const parte = await Promise.all(sobres.slice(i, i + 500).map((sobre, j) => abrirSobreDisco('documentos', claves[i + j], sobre).catch(() => null)));
      parte.forEach((r, j) => { if (r && r.ruta) { docs.set(r.ruta, r); rutaDe.set(claves[i + j], r.ruta); } });
    }
    const [marcas] = await leerAlmacenDocs('subir');
    DISCO.pendDocs = new Set(marcas.map(k => rutaDe.get(k)).filter(Boolean));
    DISCO.docs = docs;
    DISCO.cambios++;
  }
  /** Los documentos de un expediente: cifrados, con la hora y la marca de que falta subirlos, en una transacción. */
  async function guardarDocs(reg) {
    reg = Object.assign({}, reg, { en: ahora() });
    const k = await claveDeRuta(reg.ruta), sobre = await sellarDisco('documentos', k, reg);
    await txDocs(['documentos', 'subir'], 'readwrite', t => { t.objectStore('documentos').put(sobre, k); t.objectStore('subir').put(1, k); });
    DISCO.docs.set(reg.ruta, reg);
    DISCO.pendDocs.add(reg.ruta);
    DISCO.cambios++;
    miradoParaElSistema();
  }
  /**
   * Guarda un ajuste, cifrado. Los que van al sistema (SIS_CHICOS y SIS_GRANDES) quedan anotados con su hora y como
   * pendientes de subir, salvo que vengan del sistema (o.pend === false, con la hora de allá en o.en).
   */
  async function guardarAjuste(nombre, valor, o) {
    const sobre = await sellarDisco('ajustes', nombre, valor);
    await txDisco('ajustes', 'readwrite', st => st.put(sobre, nombre));
    DISCO.ajustes[nombre] = valor;
    if (SIS_CHICOS.includes(nombre) || SIS_GRANDES.includes(nombre)) {
      const sl = sisLocal(), pend = !(o && o.pend === false);
      sl.en[nombre] = (o && o.en) || ahora();
      sl.pend = sl.pend.filter(x => x !== nombre);
      if (pend) sl.pend.push(nombre);
      await guardarSisLocal();
      if (pend) cambioParaElSistema(nombre);
    }
  }
  /**
   * Un expediente mirado: su registro, con la hora (en, para juntar con lo de otras computadoras), y la marca de que falta
   * subirlo al sistema, en la misma transacción. La subida no se espera: la corrida sigue.
   */
  async function guardarRegistro(reg) {
    reg = Object.assign({}, reg, { en: ahora() });
    const k = await claveDeRuta(reg.ruta), sobre = await sellarDisco('archivos', k, reg);
    await txVarios(['archivos', 'subir'], t => { t.objectStore('archivos').put(sobre, k); t.objectStore('subir').put(1, k); });   // cada archivo, en su propia transacción
    DISCO.registros.set(reg.ruta, reg);
    DISCO.pendientes.add(reg.ruta);
    DISCO.cambios++;
    miradoParaElSistema();
  }
  /**
   * Abre la base con la LLD y trae a la memoria lo guardado. Un control conocido, cifrado con la LLD, dice si lo
   * guardado es de esta llave; si no lo es, solo queda borrarlo.
   */
  async function prepararBaseDisco(s, lld) {
    DISCO.estado = 'abriendo'; DISCO.error = ''; DISCO.avance = null; avisarDisco(true);
    DISCO.llaves = await llavesDelDisco(lld);
    DISCO.db = await abrirBaseDisco();
    DISCO.usuario = s.usuario; DISCO.registros = new Map(); DISCO.ajustes = {};
    const [nombres, sobres] = await leerAlmacen('ajustes');
    const ix = nombres.indexOf('control');
    let control = null;
    if (ix >= 0) { try { control = await abrirSobreDisco('ajustes', 'control', sobres[ix]); } catch (e) { control = null; } }
    if (!control || control.k !== 'relevamiento-pierri:disco') {
      const hay = nombres.length > 0 || (await txDisco('archivos', 'readonly', st => st.count())) > 0;
      if (hay) { DISCO.estado = 'otra_llave'; DISCO.error = OTRA_LLAVE; avisarDisco(true); return; }
      await guardarAjuste('control', { k: 'relevamiento-pierri:disco', creado: ahora() });
    }
    await cargarDeLaBase(nombres, sobres);
    if (!DISCO.ajustes.sistema) await primeraVezConElSistema();
    DISCO.avance = null; DISCO.estado = 'listo'; avisarDisco(true);
  }
  /** Trae a la memoria los ajustes, los registros y la carpeta guardados (al abrir, y al retomar si otra pestaña cambió algo). */
  async function cargarDeLaBase(nombres, sobres) {
    if (!nombres) [nombres, sobres] = await leerAlmacen('ajustes');
    const ajustes = {}, registros = new Map();
    for (let i = 0; i < nombres.length; i++) {
      if (nombres[i] === 'control') continue;
      try { ajustes[nombres[i]] = await abrirSobreDisco('ajustes', nombres[i], sobres[i]); } catch (e) { /* uno roto no traba el resto */ }
    }
    const [claves, regs] = await leerAlmacen('archivos');
    const rutaDe = new Map();
    for (let i = 0; i < regs.length; i += 500) {
      const parte = await Promise.all(regs.slice(i, i + 500).map((sobre, j) => abrirSobreDisco('archivos', claves[i + j], sobre).catch(() => null)));
      parte.forEach((r, j) => { if (r && r.ruta) { registros.set(r.ruta, r); rutaDe.set(claves[i + j], r.ruta); } });
      DISCO.avance = { que: 'abriendo', n: Math.min(i + 500, regs.length), de: regs.length }; avisarDisco();
    }
    const [marcas] = await leerAlmacen('subir');
    DISCO.pendientes = new Set(marcas.map(k => rutaDe.get(k)).filter(Boolean));
    DISCO.ajustes = ajustes; DISCO.registros = registros;
    DISCO.handle = (await txDisco('carpeta', 'readonly', st => st.get('carpeta'))) || null;
    const sello = (await txDisco('carpeta', 'readonly', st => st.get('sello'))) || null;
    // Una corrida que quedó a medias en otra pestaña (se cerró o se cayó): lo guardado puede seguir cambiando, así que
    // al retomar se vuelve a leer siempre.
    DISCO.sello = sello && !/^en_curso/.test(sello) ? sello : null;
    await cargarDocs();
    DISCO.avance = null;
  }
  // ── El sello: si otra pestaña cambió lo guardado ──
  // Cada vez que una pestaña termina de escribir (listar, una corrida, el listado, el resumen) deja un sello nuevo, sin
  // cifrar (es un número al azar), junto a la carpeta. Al tomar el candado, una pestaña con otro sello vuelve a leer todo:
  // si no, «Seguir» volvería a mirar lo que miró la otra, y «Armar el resumen» pisaría el bueno con uno viejo.
  async function nuevoSello(enCurso) {
    const v = (enCurso ? 'en_curso:' : '') + hex(azar(8));
    await txDisco('carpeta', 'readwrite', st => st.put(v, 'sello'));
    DISCO.sello = enCurso ? null : v;
  }
  async function alDiaDisco() {
    const sello = (await txDisco('carpeta', 'readonly', st => st.get('sello'))) || null;
    if (sello && sello === DISCO.sello) return;
    const antes = DISCO.estado;
    DISCO.estado = 'abriendo'; avisarDisco(true);
    try { await cargarDeLaBase(); } finally { DISCO.estado = antes; avisarDisco(true); }
  }
  /** La base abierta para este administrador. Con crear, hace la LLD si todavía no existe. false: falta la LLD. */
  async function asegurarBaseDisco(s, crear) {
    // Mientras se abre (descifrar 35.007 registros lleva segundos), quien pregunta espera a que termine: DISCO.db ya está
    // puesto pero DISCO.registros todavía vacío, y la lista se quedaba sin los íconos de lo que tiene cada expediente.
    // Dos que preguntan a la vez esperan la misma apertura: la base no se abre dos veces.
    while (DISCO.preparando) { try { await DISCO.preparando; } catch (e) { /* lo dice el que la abría; se vuelve a mirar abajo */ } }
    if (DISCO.db && DISCO.llaves && DISCO.usuario === s.usuario && DISCO.estado !== 'otra_llave') return true;
    if (DISCO.estado === 'otra_llave') throw new Error(OTRA_LLAVE);
    if (!DISCO.preparando) {
      DISCO.preparando = (async () => {
        const lld = await llaveDelDisco(s, crear);
        if (!lld) { DISCO.estado = 'sin_llave'; avisarDisco(true); return false; }
        await prepararBaseDisco(s, lld);
        return true;
      })();
    }
    let abierta;
    try { abierta = await DISCO.preparando; } finally { DISCO.preparando = null; }
    if (!abierta) return false;
    if (DISCO.estado === 'otra_llave') throw new Error(OTRA_LLAVE);
    // Recién abierta: se trae lo guardado en el sistema (lo mirado en otra computadora) y se sube lo pendiente. No se espera.
    SISTEMA.desde = Date.now();
    sincronizar();
    return true;
  }
  /** Al entrar a «Cargar y cruzar»: abre lo guardado, sin crear la llave (eso es al elegir la carpeta o cargar el listado). */
  async function abrirPanelDisco() {
    const s = exigir('administrar');
    if (DISCO.db && DISCO.usuario === s.usuario) { if (!discoTrabajando()) sincronizar(); return fotoDisco(); }   // cada vez que se entra, lo nuevo del sistema
    if (!DISCO.abriendo) {
      DISCO.abriendo = asegurarBaseDisco(s, false)
        .catch(e => { if (DISCO.estado !== 'otra_llave') { DISCO.estado = 'cerrado'; DISCO.error = 'No se pudo abrir el diagnóstico guardado: ' + e.message; } })
        .then(() => { DISCO.abriendo = null; avisarDisco(true); return fotoDisco(); });
    }
    return DISCO.abriendo;
  }

  // ── La carpeta ──
  /** El candado entre pestañas: una sola trabaja con el disco. Devuelve la función que lo suelta. */
  async function tomarCandado() {
    // Si esta misma pestaña está trayendo lo guardado en el sistema (tiene el candado unos segundos), se espera.
    while (SISTEMA.trayendo) await SISTEMA.trayendo.catch(() => {});
    return candadoDisco();
  }
  function candadoDisco() {
    if (!navigator.locks) return Promise.resolve(() => {});
    return new Promise((ok, mal) => {
      navigator.locks.request('pierri_disco', { ifAvailable: true }, lock => {
        if (!lock) { mal(new Error('Ya hay otra pestaña trabajando con el disco: pausala o cerrala, y volvé a tocar acá.')); return null; }
        return new Promise(soltar => ok(soltar));
      }).catch(mal);
    });
  }
  /**
   * Una carpeta de páginas de lo listado: la ruta, sus nombres en el orden de las páginas, la firma y cómo pedirle a
   * Chrome sus archivos (archivos(), con plazo, de a varios a la vez). desde: la carpeta (FileSystemDirectoryHandle) o la
   * lista de File de la otra manera.
   */
  function carpetaDePaginas(ruta, desde, nombres) {
    const orden = window.PierriDisco.ordenarPaginas(nombres);
    return {
      ruta, nombres: orden, firma: window.PierriDisco.firmaCarpeta(orden),
      /** El primer archivo solo: para ver si el disco contesta, sin pedirle a Chrome toda la carpeta. */
      async primero() {
        if (Array.isArray(desde)) return desde.find(f => f.name === orden[0]);
        return conPlazoDisco((await conPlazoDisco(desde.getFileHandle(orden[0]))).getFile());
      },
      async archivos() {
        let porNombre;
        if (Array.isArray(desde)) porNombre = new Map(desde.map(f => [f.name, f]));
        else {
          // Los archivos, recorriendo la carpeta una vez (no uno por uno por el nombre). Uno que ya no está: NotFoundError.
          const hs = new Map(), it = desde.values();
          for (;;) { const r = await conPlazoDisco(it.next()); if (r.done) break; if (r.value.kind === 'file') hs.set(r.value.name, r.value); }
          porNombre = hs;
        }
        const out = new Array(orden.length);
        let i = 0;
        await Promise.all(Array.from({ length: Math.min(MEDIR_A_LA_VEZ, orden.length) }, async () => {
          while (i < orden.length) {
            const k = i++, x = porNombre.get(orden[k]);
            if (!x) { const e = new Error('no está'); e.name = 'NotFoundError'; throw e; }
            out[k] = Array.isArray(desde) ? x : await conPlazoDisco(x.getFile());
          }
        }));
        return out;
      },
    };
  }
  /**
   * La carpeta elegida con el cuadro de Windows: se recorre entera; cada archivo, con su ruta relativa (con «/»). Los PDF
   * de las carpetas de páginas (esArchivoDeCarpeta) se juntan por carpeta y no se miden: se miden al mirarlos. Los demás
   * archivos, uno por uno, como siempre (lo que no es PDF solo se cuenta: no se abre nunca).
   */
  function fuenteDeCarpeta(handle) {
    return {
      tipo: 'carpeta', nombre: handle.name || '', handle,
      async listar(avance) {
        const entradas = [], carpetas = new Map();
        let salteadas = 0, listados = 0;
        // Una subcarpeta que no se deja leer (la de sistema de la raíz de un disco, una con permisos de otro usuario) se
        // saltea y se cuenta; la que se elige, no: si esa falla, falla el listado. Cada paso tiene plazo: una carpeta que
        // no contesta en 20 segundos es un disco que se cortó, y corta el listado (no se saltea: serían 20 s por carpeta).
        const recorrer = async (dir, prefijo) => {
          try {
            const it = dir.values();
            for (let primera = true; ; primera = false) {
              const r = await conPlazoDisco(it.next(), primera && !prefijo);
              if (r.done) break;
              const h = r.value;
              if (h.kind === 'directory') {
                if (CARPETAS_DEL_SISTEMA.test(h.name)) continue;
                // Una subcarpeta que no contesta a tiempo se vuelve a pedir desde cero (dos veces más): un disco externo
                // ocupado (el antivirus, otra tarea) o que se está despertando tarda, y no por eso está cortado. Lo que
                // alcanzó a listar el intento fallido se descarta, para no contar dos veces.
                const sub = prefijo + h.name + '/';
                for (let intento = 1; ; intento++) {
                  const nE = entradas.length, claves = new Set(carpetas.keys());
                  try { await recorrer(h, sub); break; }
                  catch (e) {
                    entradas.length = nE;
                    for (const k of [...carpetas.keys()]) if (!claves.has(k)) carpetas.delete(k);
                    // Tres plazos seguidos en la misma carpeta: el disco se colgó (e.colgado), no tardó una vez.
                    if (e.plazo && intento >= INTENTOS_SUBCARPETA) e.colgado = true;
                    if (!e.plazo || intento >= INTENTOS_SUBCARPETA) throw e;
                  }
                }
                continue;
              }
              if (window.PierriDisco.esArchivoDeCarpeta(h.name)) {
                const c = prefijo.replace(/\/$/, '') || '.';
                if (!carpetas.has(c)) carpetas.set(c, { dir, nombres: [] });
                carpetas.get(c).nombres.push(h.name);
              } else entradas.push({ ruta: prefijo + h.name, h });
              avance('listando', ++listados);
            }
          } catch (e) { if (!prefijo || e.plazo) throw e; salteadas++; }
        };
        await recorrer(handle, '');
        // El tamaño y la fecha, de a varios a la vez: con eso se reconoce al retomar lo que ya se miró. Uno suelto que no
        // se puede medir queda sin tamaño (se vuelve a probar al mirarlo); si fallan casi todos, se cortó el disco. Si uno
        // no contesta en 20 segundos, se sondea el disco con uno ya medido: si tampoco contesta, se corta enseguida, sin
        // esperar el plazo de cada uno de los 35.007.
        const out = new Array(entradas.length);
        let i = 0, n = 0, sinMedir = 0, sinMedirPlazo = 0, ultimoMedido = null, sondeo = null, cortado = null, cortar;
        const corte = new Promise((ok, mal) => { cortar = mal; });
        const responde = () => sondeo || (sondeo = (ultimoMedido ? conPlazoDisco(ultimoMedido.getFile()).then(() => true, () => false) : Promise.resolve(false))
          .then(v => { sondeo = null; return v; }));
        const medir = Promise.all(Array.from({ length: Math.min(MEDIR_A_LA_VEZ, entradas.length) }, async () => {
          while (i < entradas.length && !cortado) {
            const k = i++, e = entradas[k];
            let f = null;
            try { f = await conPlazoDisco(e.h.getFile()); ultimoMedido = e.h; }
            catch (err) {
              sinMedir++; if (err.plazo) sinMedirPlazo++;
              // Tampoco contesta uno ya medido: el disco se colgó (e.colgado), no tardó una vez.
              if (err.plazo && !cortado && !(await responde())) { err.colgado = true; cortado = err; cortar(err); return; }
            }
            if (cortado) return;
            out[k] = { ruta: e.ruta, tamano: f ? f.size : null, fechaMod: f ? f.lastModified : null, obtener: () => e.h.getFile() };
            avance('midiendo', ++n, entradas.length);
          }
        }));
        await Promise.race([medir, corte]);
        // Si todos los que no se midieron fueron por el plazo (y el disco contestó cada vez), tardó: no se cortó.
        if (sinMedir >= 3 && sinMedir > entradas.length / 2) { const e = new Error('casi ningún archivo se pudo medir'); e.name = 'NotReadableError'; e.plazo = sinMedirPlazo === sinMedir; throw e; }
        out.salteadas = salteadas;
        out.carpetas = [...carpetas].map(([ruta, c]) => carpetaDePaginas(ruta, c.dir, c.nombres));
        return out;
      },
    };
  }
  /** La carpeta elegida de la otra manera (<input webkitdirectory>): Chrome da los archivos y no se guarda nada. */
  function fuenteDeLista(archivos) {
    const lista = Array.from(archivos);
    const nombre = lista.length ? String(lista[0].webkitRelativePath || '').split('/')[0] : '';
    return {
      tipo: 'lista', nombre,
      async listar(avance) {
        const out = [], carpetas = new Map();
        lista.forEach((f, i) => {
          const partes = String(f.webkitRelativePath || f.name).split('/');
          const ruta = partes.length > 1 ? partes.slice(1).join('/') : partes[0];
          avance('midiendo', i + 1, lista.length);
          if (window.PierriDisco.esArchivoDeCarpeta(f.name)) {
            const c = ruta.split('/').slice(0, -1).join('/') || '.';
            if (!carpetas.has(c)) carpetas.set(c, []);
            carpetas.get(c).push(f);
          } else out.push({ ruta, tamano: f.size, fechaMod: f.lastModified, obtener: async () => f });
        });
        out.carpetas = [...carpetas].map(([ruta, fs]) => carpetaDePaginas(ruta, fs, fs.map(f => f.name)));
        return out;
      },
    };
  }
  async function archivoEnCarpeta(dir, ruta) {
    const partes = ruta.split('/');
    let d = dir;
    for (let i = 0; i < partes.length - 1; i++) d = await d.getDirectoryHandle(partes[i]);
    return (await d.getFileHandle(partes[partes.length - 1])).getFile();
  }
  // Los testigos que sirven: los que se midieron bien al elegir la carpeta (uno sin tamaño no dice nada).
  const testigosDe = c => (c && c.testigo || []).filter(t => t.tamano != null);
  const conTestigo = () => (DISCO.registros.size && DISCO.ajustes.carpeta && testigosDe(DISCO.ajustes.carpeta).length ? DISCO.ajustes.carpeta : null);
  const otraCarpeta = (c, f) => (f && f.nombre && c.nombre && f.nombre === c.nombre
    // Con el mismo nombre no se manda a borrar: lo más probable es otro disco conectado, y lo mirado sirve para el de antes.
    ? `La carpeta «${c.nombre}» no tiene los mismos archivos que cuando se empezó a mirar: ¿conectaste otro disco? Conectá el de antes y volvé a tocar.`
    : `Elegiste otra carpeta: tiene que ser «${c.nombre || 'la del disco'}». Si de verdad es otro disco, tocá primero «Borrar el diagnóstico de esta computadora».`);
  // El plazo vencido (e.plazo) no es «no está»: el disco está conectado pero no contestó a tiempo, casi siempre porque
  // está ocupado (otra tarea que lo recorre, acá o en otra pestaña) o dormido. Volver a tocar al rato alcanza.
  const DISCO_TARDO = 'El disco tardó en contestar: puede estar ocupado con otra tarea (por ejemplo, «Mirar lo que cambió», en esta pestaña o en otra) o dormido. Esperá a que termine, o tocá «Pausar» si está mirando, y volvé a tocar.';
  const DISCO_TARDO_LISTA = 'El disco tardó en contestar al leer la carpeta: puede estar ocupado (otra tarea, el antivirus, otra pestaña) o dormido. Esperá un minuto y volvé a tocar.';
  const NO_PUDE_COMPROBAR = 'No pude leer algunos archivos de la carpeta para reconocerla: ¿está bien conectado el disco? Volvé a tocar «Seguir».';
  /**
   * El testigo: con más de la mitad que coincide (ruta y tamaño), es la misma carpeta; con más de la mitad que no está o
   * tiene otro tamaño, es otra. Si no, no se pudo comprobar (un archivo trabado por el antivirus no es «otra carpeta»).
   * @param {Array<'igual'|'distinto'|'ilegible'>} res
   */
  function veredictoTestigo(res) {
    const k = x => res.filter(r => r === x).length;
    return k('igual') > res.length / 2 ? 'igual' : k('distinto') > res.length / 2 ? 'distinto' : 'ilegible';
  }
  /**
   * Antes de hacer nada con una carpeta: que esté (el disco conectado) y, si ya hay algo mirado, que sea la misma (el
   * testigo: ruta y tamaño de 5 archivos fijos). El nombre de la raíz de una unidad puede no servir: manda el testigo.
   */
  async function comprobarCarpeta(f) {
    // Sondear la carpeta pidiendo su primera entrada obliga a Chrome a leer la carpeta entera: con 35.007 carpetas de
    // expedientes en un disco externo eso puede pasar del plazo aunque el disco esté bien. Con testigo, se va derecho a
    // sus archivos (cada uno se pide por su nombre, sin listar nada); el sondeo queda para cuando no hay testigo o
    // ninguno aparece (¿el disco no está, o es otra carpeta?).
    const sondear = async () => {
      try { await conPlazoDisco(f.handle.values().next(), true); }
      catch (e) {
        if (ERRORES_PERMISO.includes(e.name)) throw new Error('Chrome no da permiso para leer la carpeta: tocá «Seguir» y elegí «Permitir».');
        if (e.plazo) throw Object.assign(new Error(DISCO_TARDO), { plazo: true });
        throw new Error(`No encuentro la carpeta «${f.nombre || 'del disco'}»: conectá el disco y volvé a tocar. Si está conectado pero con otra letra, tocá «Elegir la carpeta otra vez» y elegila.`);
      }
    };
    const c = conTestigo();
    if (!c) { await sondear(); f.comprobada = true; return; }
    const res = [];
    for (const t of testigosDe(c)) {
      try { res.push((await conPlazoDisco(archivoEnCarpeta(f.handle, t.ruta))).size === t.tamano ? 'igual' : 'distinto'); }
      catch (e) {
        if (ERRORES_PERMISO.includes(e.name)) throw new Error('Chrome no da permiso para leer la carpeta: tocá «Seguir» y elegí «Permitir».');
        // Ocupado o dormido: no se sigue esperando con los otros testigos (serían 20 s por cada uno).
        if (e.plazo) throw Object.assign(new Error(DISCO_TARDO), { plazo: true });
        // No está (NotFoundError, o es una carpeta: TypeMismatchError): cuenta como otra carpeta. Lo demás, como ilegible.
        res.push(e.name === 'NotFoundError' || e.name === 'TypeMismatchError' ? 'distinto' : 'ilegible');
      }
    }
    // Ninguno está: puede ser que el disco no esté (el sondeo lo dice) o que sea otra carpeta.
    if (res.length && res.every(r => r === 'distinto')) await sondear();
    const v = veredictoTestigo(res);
    if (v === 'distinto') throw new Error(otraCarpeta(c, f));
    if (v === 'ilegible') throw new Error(NO_PUDE_COMPROBAR);
    f.comprobada = true;
  }
  async function permisoDeLectura(handle) {
    if (typeof handle.queryPermission !== 'function') return true;
    const o = { mode: 'read' };
    if ((await handle.queryPermission(o)) === 'granted') return true;
    return (await handle.requestPermission(o)) === 'granted';
  }
  /**
   * Sin volver a listar: la carpeta de esta visita sale de lo listado y guardado (rutas, tamaños, la firma de cada carpeta
   * de páginas), y cada expediente se le pide a Chrome por su ruta cuando toca mirarlo. Solo con la carpeta elegida con
   * el cuadro de Windows (la otra manera no guarda la carpeta) y ya comprobada con el testigo. Si no hay lo listado, no.
   */
  function usarListadoGuardado(f) {
    const a = DISCO.ajustes.archivos, c = DISCO.ajustes.carpetas;
    if (f.tipo !== 'carpeta' || !f.comprobada || !a || !c || !c.unidades || !c.unidades.length) return false;
    const dirDe = async ruta => { let d = f.handle; if (ruta !== '.') for (const p of ruta.split('/')) d = await conPlazoDisco(d.getDirectoryHandle(p)); return d; };
    const perezosa = u => {
      let real = null;
      const cargar = async () => {
        if (real) return real;
        const d = await dirDe(u.ruta), ns = [], it = d.values();
        for (;;) { const r = await conPlazoDisco(it.next()); if (r.done) break; if (r.value.kind === 'file' && window.PierriDisco.esArchivoDeCarpeta(r.value.name)) ns.push(r.value.name); }
        real = carpetaDePaginas(u.ruta, d, ns);
        cp.nombres = real.nombres;
        return real;
      };
      const cp = { ruta: u.ruta, firma: u.firma, nombres: null, n: u.n || 0, archivos: async () => (await cargar()).archivos(), primero: async () => (await cargar()).primero() };
      return cp;
    };
    DISCO.lista = a.map(x => ({ ruta: x.ruta, tamano: x.tamano, fechaMod: x.fechaMod, obtener: () => conPlazoDisco(archivoEnCarpeta(f.handle, x.ruta)) }));
    DISCO.carpetasVisita = new Map(c.unidades.map(u => [u.ruta, perezosa(u)]));
    DISCO.fuente = f; REV.fuente = null;
    return true;
  }
  /** Lista la carpeta y, si es la misma (el testigo), la deja como la de esta visita y guarda lo listado. */
  async function listarCarpeta(f) {
    DISCO.estado = 'listando'; DISCO.error = ''; DISCO.mensaje = ''; DISCO.avance = { que: 'listando', n: 0 }; avisarDisco(true);
    DISCO.listando = f;
    try {
      let lista;
      try { lista = await f.listar((que, n, de) => { DISCO.avance = { que, n, de }; avisarDisco(); }); }
      catch (e) {
        if (ERRORES_PERMISO.includes(e.name)) throw new Error('Chrome no da permiso para leer la carpeta: tocá «Seguir» y elegí «Permitir».');
        if (e.plazo && e.largo) throw Object.assign(new Error('El disco tardó demasiado en contestar al leer la lista de carpetas: puede estar ocupado (otra tarea, el antivirus, otra pestaña) o dormido. Esperá un minuto y volvé a tocar «Seguir».'), { plazo: true });
        // Un plazo vencido suelto es el disco ocupado o dormido, no cortado; colgado del todo (e.colgado), sí se avisa que se cortó.
        if (e.plazo && !e.colgado) throw Object.assign(new Error(DISCO_TARDO_LISTA), { plazo: true });
        if (ERRORES_LECTURA.includes(e.name)) throw new Error('Se cortó la lectura de la carpeta: ¿se desconectó el disco? Conectalo y volvé a tocar.');
        throw e;
      }
      lista.sort((a, b) => ordenRutas(a.ruta, b.ruta));
      const carpetas = (lista.carpetas || []).sort((a, b) => ordenRutas(a.ruta, b.ruta));
      const rutaEn = (cp, nombre) => (cp.ruta === '.' ? nombre : cp.ruta + '/' + nombre);
      const c = conTestigo();
      if (c && f.tipo === 'lista') {
        const por = new Map(lista.map(x => [x.ruta, x.tamano]));
        for (const cp of carpetas) for (const a of await cp.archivos()) por.set(rutaEn(cp, a.name), a.size);
        const v = veredictoTestigo(testigosDe(c).map(t => (!por.has(t.ruta) ? 'distinto' : por.get(t.ruta) == null ? 'ilegible' : por.get(t.ruta) === t.tamano ? 'igual' : 'distinto')));
        if (v === 'distinto') throw new Error(otraCarpeta(c, f));
        if (v === 'ilegible') throw new Error(NO_PUDE_COMPROBAR);
      }
      // Los testigos, entre los PDF: los sueltos que se pudieron medir y el primero de cada carpeta de páginas, que se mide
      // acá (solo los elegidos).
      const pdfs = lista.filter(esPdf), medidos = pdfs.filter(x => x.tamano != null);
      const deCarpetas = new Map(carpetas.map(cp => [rutaEn(cp, cp.nombres[0]), cp]));
      let testigo = c ? c.testigo : null;
      if (!testigo) {
        testigo = [];
        for (const r of window.PierriDisco.elegirMuestra(medidos.map(x => x.ruta).concat([...deCarpetas.keys()]), TESTIGOS_DISCO)) {
          const m = medidos.find(x => x.ruta === r);
          let tamano = m ? m.tamano : null;
          if (!m) {
            try { tamano = f.tipo === 'carpeta' ? (await conPlazoDisco(archivoEnCarpeta(f.handle, r))).size : (await deCarpetas.get(r).primero()).size; }
            catch (e) { tamano = null; }
          }
          testigo.push({ ruta: r, tamano });
        }
      }
      // De las carpetas de páginas: lo que hace falta para el resumen (cuántos archivos, máscaras y caras), sin abrir nada.
      let paginas = null;
      for (const cp of carpetas) paginas = window.PierriDisco.infoPaginas(cp.nombres.map(nm => rutaEn(cp, nm)), paginas);
      DISCO.fuente = f; DISCO.lista = lista; DISCO.carpetasVisita = new Map(carpetas.map(cp => [cp.ruta, cp])); REV.fuente = null;
      await guardarAjuste('archivos', lista.map(x => ({ ruta: x.ruta, tamano: x.tamano, fechaMod: x.fechaMod })));
      await guardarAjuste('carpetas', { unidades: carpetas.map(cp => ({ ruta: cp.ruta, n: cp.nombres.length, firma: cp.firma })), paginas });
      // El testigo es el de la primera vez: con lo ya mirado, la carpeta es esa.
      await guardarAjuste('carpeta', { nombre: f.nombre, tipo: f.tipo, testigo, elegida: ahora(), salteadas: lista.salteadas || 0 });
      if (f.tipo === 'carpeta') { await txDisco('carpeta', 'readwrite', st => st.put(f.handle, 'carpeta')); DISCO.handle = f.handle; }
      else { await txDisco('carpeta', 'readwrite', st => st.delete('carpeta')); DISCO.handle = null; }
      await nuevoSello();
      const nCarpetas = paginas ? paginas.archivos : 0;
      DISCO.mensaje = `${miles(lista.length + nCarpetas)} archivos en la carpeta, ${miles(pdfs.length + nCarpetas)} PDF`
        + (carpetas.length ? `: ${miles(pdfs.length + carpetas.length)} expedientes, ${miles(carpetas.length)} en carpetas de páginas.` : '.')
        + (lista.salteadas ? ` ${miles(lista.salteadas)} ${lista.salteadas === 1 ? 'subcarpeta no se dejó leer y se salteó' : 'subcarpetas no se dejaron leer y se saltearon'}.` : '');
    } finally { DISCO.estado = 'listo'; DISCO.avance = null; DISCO.listando = null; avisarDisco(true); }
  }
  const miles = n => Number(n || 0).toLocaleString('es-AR');
  /**
   * «Elegir la carpeta»: el cuadro de Windows en solo lectura. Si el navegador no lo tiene, o Chrome no deja elegir esa
   * carpeta, queda la otra manera (<input webkitdirectory>), que el panel explica antes de abrirla.
   */
  async function elegirCarpetaDisco() {
    const s = exigir('administrar');
    if (discoTrabajando()) throw new Error('Pausá antes de elegir la carpeta.');
    let handle;
    try {
      // En las pruebas, una carpeta del almacenamiento privado del navegador en lugar del cuadro de Windows.
      const prueba = window.__discoCarpetaDePrueba;
      if (prueba) handle = typeof prueba === 'function' ? await prueba() : prueba;
      else if (typeof window.showDirectoryPicker !== 'function') { DISCO.alternativa = true; avisarDisco(true); return fotoDisco(); }
      else handle = await window.showDirectoryPicker({ id: 'pierri-disco', mode: 'read' });
    } catch (e) {
      if (e && e.name === 'AbortError') return fotoDisco();   // cerró el cuadro sin elegir
      DISCO.alternativa = true; avisarDisco(true); return fotoDisco();
    }
    DISCO.alternativa = false;
    await asegurarBaseDisco(s, true);
    const soltar = await tomarCandado();
    try {
      await alDiaDisco();
      const f = fuenteDeCarpeta(handle);
      await comprobarCarpeta(f);
      await listarCarpeta(f);
    } finally { soltar(); }
    return fotoDisco();
  }
  /** La carpeta elegida con <input webkitdirectory>. Hay que volver a elegirla en cada visita y después de cada desconexión. */
  async function carpetaDeListaDisco(archivos) {
    const s = exigir('administrar');
    if (discoTrabajando()) throw new Error('Pausá antes de elegir la carpeta.');
    if (!archivos || !archivos.length) return fotoDisco();
    await asegurarBaseDisco(s, true);
    const soltar = await tomarCandado();
    try { await alDiaDisco(); await listarCarpeta(fuenteDeLista(archivos)); }
    finally { soltar(); }
    return fotoDisco();
  }
  async function preferirDisco(o) {
    const s = exigir('administrar');
    if (DISCO.corrida) throw new Error('Pausá antes de cambiar el modo o la velocidad.');
    const p = Object.assign({}, DISCO.ajustes.preferencias || {});
    if (o.modo) p.modo = o.modo === 'todo' ? 'todo' : 'muestra';
    if (o.velocidad) p.velocidad = o.velocidad === 'rapido' ? 'rapido' : 'despacio';
    if (o.modoDocs) p.modoDocs = o.modoDocs === 'todo' ? 'todo' : 'muestra';
    if (DISCO.db && DISCO.usuario === s.usuario) await guardarAjuste('preferencias', p); else DISCO.ajustes.preferencias = p;
    avisarDisco(true);
    return fotoDisco();
  }

  // ── La planilla y el listado ──
  /**
   * La planilla de trámites, para el cruce: expediente → { grupo, borde, sin_fecha, numero_res, fecha_res }. Las mismas
   * cuentas que el Tablero (sinResolucionPlanilla, cerrado) y el borde con el criterio fijado (margenBordeMeses). Va la
   * planilla entera, también lo que ya tiene la resolución leída: el diagnóstico mide el disco, no lo pendiente.
   * Sin planilla, null: se sigue sin el cruce.
   */
  async function planillaDisco(s) {
    const c = await cacheDatos(s);
    const filas = (c.sia && c.sia.filas) || [];
    if (!filas.length) return null;
    const cfg = cfgDe(c), clave = JSON.stringify(cfg);
    if (DISCO._planilla && DISCO._planilla.de === c.sia && DISCO._planilla.clave === clave) return DISCO._planilla.mapa;
    const SIA = window.PierriSIA, T = tabla(), mapa = new Map();
    for (const f of filas) {
      const d = SIA.registroDePlanilla(f, cfg, T).derivado;
      mapa.set(f.expediente, {
        grupo: d.tramite_cerrado ? 'cerrado' : (d.resolucion_fecha || d.resolucion_numero) ? 'con_resolucion' : 'sin_resolucion',
        borde: !!(d.elegibilidad && d.elegibilidad.borde), sin_fecha: !d.posee_desde,
        numero_res: d.resolucion_numero || null, fecha_res: d.resolucion_fecha || null, posee: d.posee_desde || null });
    }
    DISCO._planilla = { de: c.sia, clave, mapa };
    return mapa;
  }
  /** Un pedido suelto al proceso del disco (el listado de SIPO, el resumen): se abre, contesta y se cierra. */
  function enProcesoDisco(m, transferir) {
    return new Promise((ok, mal) => {
      const w = new Worker(TRABAJADOR_DISCO), id = 1;
      const fin = (f, x) => { clearTimeout(t); w.terminate(); f(x); };
      const t = setTimeout(() => fin(mal, new Error('tardó demasiado')), 10 * 60 * 1000);
      w.onmessage = e => {
        const r = e.data || {};
        if (r.de !== 'disco' || r.id !== id) return;
        if (r.tipo === 'error') fin(mal, new Error('no se pudo (' + r.error + ')'));
        else fin(ok, r);
      };
      w.onerror = e => { e.preventDefault(); fin(mal, new Error('no se pudo (¿la computadora se quedó sin memoria?)')); };
      mandarDePartes(w, id, m, transferir).catch(e => fin(mal, e));
    });
  }
  /**
   * Copiar 35.007 registros (y sus documentos) al proceso de una sola vez traba la página unos segundos (es en este hilo):
   * las listas largas van de a 2.000, con una pausa entre una y otra, y el proceso las junta antes de empezar.
   */
  const parteProceso = () => (window.__parteProcesoPrueba > 0 ? window.__parteProcesoPrueba : 2000);   // las pruebas la achican
  async function mandarDePartes(w, id, m, transferir) {
    const PARTE_PROCESO = parteProceso(), largas = [['registros', m.registros], ['documentos', m.extra && m.extra.documentos]].filter(([, l]) => Array.isArray(l) && l.length > PARTE_PROCESO);
    if (!largas.length) { w.postMessage(Object.assign({ de: 'pagina', id }, m), transferir || []); return; }
    for (const [campo, lista] of largas) {
      for (let i = 0; i < lista.length; i += PARTE_PROCESO) {
        w.postMessage({ de: 'pagina', id, tipo: 'parte', campo, lista: lista.slice(i, i + PARTE_PROCESO) });
        await new Promise(ok => setTimeout(ok, 0));
      }
    }
    const sin = Object.assign({}, m, { partes: largas.map(([c]) => c) });
    if (sin.partes.includes('registros')) sin.registros = null;
    if (sin.partes.includes('documentos')) sin.extra = Object.assign({}, sin.extra, { documentos: null });
    w.postMessage(Object.assign({ de: 'pagina', id }, sin), transferir || []);
  }
  /**
   * «Cargar el listado de SIPO (opcional)»: el Excel se lee en esta computadora, en el proceso del disco (como las
   * planillas), y queda solo lo que devuelve leerListadoSipo, cifrado con la LLD. Se cruza al armar el resumen, también
   * con lo ya mirado.
   */
  async function cargarListadoDisco(archivo) {
    const s = exigir('administrar');
    if (!archivo) return fotoDisco();
    if (discoTrabajando()) throw new Error('Pausá antes de cargar el listado.');
    if (archivo.size > 60 * 1024 * 1024) throw new Error('El listado pesa más de 60 MB: ¿es el Excel del listado?');
    await asegurarBaseDisco(s, true);
    const bytes = new Uint8Array(await archivo.arrayBuffer());
    let r;
    try { r = await enProcesoDisco({ tipo: 'listado', bytes: bytes.buffer }, [bytes.buffer]); }
    catch (e) { throw new Error('El listado no se pudo leer como planilla de Excel: ' + e.message + '.'); }
    const listado = r.listado;
    if (!listado || !Array.isArray(listado.filas) || !listado.filas.length) throw new Error('El listado no tiene ningún número de expediente que se pueda leer.');
    const soltar = await tomarCandado();
    try { await alDiaDisco(); await guardarAjuste('listado', listado); await nuevoSello(); }
    finally { soltar(); }
    DISCO.mensaje = `Listado de SIPO: ${miles(listado.filas.length)} expedientes` + (listado.sin_expediente ? ` (${miles(listado.sin_expediente)} filas sin un expediente que se pueda leer)` : '') + '.';
    avisarDisco(true);
    return fotoDisco();
  }

  // ── La corrida ──
  /**
   * «Empezar» o «Seguir»: mira los expedientes del modo elegido que todavía no tienen su registro (mismo tamaño, misma
   * fecha y misma versión de reglas; de una carpeta de páginas, los mismos nombres), en el orden de las rutas. Vuelve
   * apenas arranca; lo demás se ve en el panel.
   */
  async function correrDisco(o) {
    const s = exigir('administrar');
    if (discoTrabajando()) throw new Error('Ya está mirando el disco.');
    // El permiso primero: Chrome solo lo pide con el clic recién hecho.
    const handle = DISCO.fuente ? DISCO.fuente.handle : DISCO.handle;
    if (handle && !(await permisoDeLectura(handle))) throw new Error('Chrome no dio permiso para leer la carpeta. Tocá «Seguir» de nuevo y elegí «Permitir».');
    if (!(await asegurarBaseDisco(s, false))) throw new Error('Primero elegí la carpeta del disco.');
    if (o && (o.modo || o.velocidad)) await preferirDisco(o);
    const pref = DISCO.ajustes.preferencias || {}, modo = pref.modo === 'todo' ? 'todo' : 'muestra', rapido = pref.velocidad === 'rapido';
    if (!DISCO.fuente) {
      if (!DISCO.handle) {
        if (DISCO.ajustes.carpeta && DISCO.ajustes.carpeta.tipo === 'lista') { DISCO.alternativa = true; avisarDisco(true); throw new Error('Elegida de la otra manera, la carpeta hay que elegirla de nuevo en cada visita: tocá «Elegir la carpeta de esta otra manera» y elegí la misma.'); }
        if (DISCO.ajustes.carpeta) throw new Error(SIN_DISCO_ACA + ' Para mirar desde esta, enchufalo acá y elegí la carpeta (paso 1).');
        throw new Error('Primero elegí la carpeta del disco.');
      }
    }
    const soltar = await tomarCandado();
    let arrancada = false;
    try {
      await alDiaDisco();
      if (!DISCO.fuente || DISCO.fuente.tipo === 'carpeta') {
        const f = DISCO.fuente || fuenteDeCarpeta(DISCO.handle);
        await comprobarCarpeta(f);
        // Sin lo listado en esta visita, o con todo mirado («Mirar lo que cambió»): se lista de nuevo.
        // Con algo por mirar y lo listado guardado, no se vuelve a recorrer el disco entero (35.007 carpetas en un disco
        // externo: minutos, y si una tarda se corta): cada expediente se pide por su ruta. «Mirar lo que cambió» (todo
        // mirado) sí lista de nuevo, que es para eso.
        if (completoDisco(modo) || (!DISCO.fuente && !usarListadoGuardado(f))) await listarCarpeta(f);
      }
      await recuperarCaidos();
      const cola = [], alFinal = [], caidos = [], dominios = [], declaraciones = [];
      const sueltos = new Map(DISCO.lista.map(x => [x.ruta, x])), unidades = unidadesListadas(), muestra = muestraDe(unidades);
      for (const x of unidades) {
        if (modo === 'muestra' && !muestra.has(x.ruta)) continue;
        const reg = DISCO.registros.get(x.ruta);
        if (window.PierriDisco.yaMirado(reg, x)) {
          // Mirado con reglas anteriores, con la resolución leída entera y sin el dominio (disco-8): solo sus páginas.
          if (window.PierriDisco.faltaDominio(reg)) dominios.push({ ruta: x.ruta, reg, dominio: true, carpeta: !!reg.carpeta, intento: 0 });
          // La declaración jurada, leída por texto: solo su página y la siguiente (después de los dominios).
          if (window.PierriDisco.faltaDdjj(reg)) declaraciones.push({ ruta: x.ruta, reg, ddjj: true, carpeta: !!reg.carpeta, intento: 0 });
          continue;
        }
        const it = itemDiagnostico(x, reg, sueltos);
        if (!it) continue;
        // Lo que no se pudo leer del disco, o estaba abierto cuando se cayó la página, va al final: no traba a lo demás.
        // Lo de la caída, último y de a uno (ver siguienteArchivo).
        (it.caida ? caidos : reg && reg.estado === 'falla' && reg.lectura ? alFinal : cola).push(it);
      }
      // El dominio primero: son pocas páginas por expediente.
      cola.unshift(...dominios, ...declaraciones);
      cola.push(...alFinal, ...caidos);
      if (!cola.length) {
        DISCO.mensaje = modo === 'muestra' ? 'La muestra rápida ya está mirada entera.' : 'Todo el disco ya está mirado.';
        avisarDisco(true);
        if (!DISCO.ajustes.resumen || DISCO.ajustes.resumen.firma !== firmaDisco()) {
          try { await armarResumen(s); } catch (e) { DISCO.error = 'No se pudo armar el resumen: ' + e.message; avisarDisco(true); }
        }
        return fotoDisco();
      }
      // Sin la planilla se sigue igual, sin el cruce (el panel y el resumen lo dicen).
      let planilla = null;
      try { planilla = await planillaDisco(s); } catch (e) { planilla = null; }
      if (navigator.storage && navigator.storage.persist && DISCO.persistente == null) {
        try { DISCO.persistente = await navigator.storage.persist(); } catch (e) { DISCO.persistente = false; }
      }
      const n = rapido ? procesosRapido() : 1;
      await guardarAjuste('ultima', { procesos: n, modo, en: ahora() });
      await nuevoSello(true);   // las otras pestañas, al retomar, vuelven a leer lo guardado
      const c = { modo, cola, reintentos: [], leerAlFinal: [], enReintento: false, procesos: [], id: 0, hechos: 0, seguidos: 0,
        fallasArranque: 0, inicio: performance.now(), parar: false, motivo: '', terminada: false, conPlanilla: !!planilla, planilla, soltar,
        sesion: s, guardando: 0, enCurso: new Set(), cadena: Promise.resolve(), ultimoBien: null, sondeo: null };
      DISCO.corrida = c; DISCO.estado = 'trabajando'; DISCO.mensaje = ''; DISCO.error = '';
      arrancada = true;
      pedirWakeLock();
      for (let i = 0; i < n; i++) c.procesos.push(abrirProceso(c));
      avisarDisco(true);
      return fotoDisco();
    } finally { if (!arrancada) soltar(); }
  }
  /**
   * Lo que se le pasa a un proceso para mirar un expediente entero: x, su entrada en lo listado; reg, su registro (si lo
   * hay); sueltos, lo listado por ruta (si no, se busca). null si no está en lo listado en esta visita.
   */
  function itemDiagnostico(x, reg, sueltos) {
    const caida = !!(reg && reg.estado === 'falla' && reg.caida);
    if (x.carpeta) {
      const cp = DISCO.carpetasVisita && DISCO.carpetasVisita.get(x.ruta);
      if (!cp) return null;   // no está en lo listado en esta visita (no pasa: se lista antes)
      // obtener: el primer archivo, para ver si el disco contesta (discoResponde).
      return { ruta: x.ruta, carpeta: true, firma: cp.firma, n: cp.nombres ? cp.nombres.length : cp.n, archivos: () => cp.archivos(), obtener: () => cp.primero(), intento: 0, caida };
    }
    const l = sueltos ? sueltos.get(x.ruta) : (DISCO.lista || []).find(a => a.ruta === x.ruta);
    return l ? { ruta: x.ruta, obtener: l.obtener, intento: 0, caida } : null;
  }
  /** ¿Está mirado todo lo del modo elegido (también el dominio de lo mirado con reglas anteriores)? */
  function completoDisco(modo) {
    const objetivo = objetivoDisco(modo), PD = window.PierriDisco;
    return !!(objetivo && objetivo.length && objetivo.every(x => { const r = DISCO.registros.get(x.ruta); return PD.yaMirado(r, x) && !PD.faltaDominio(r) && !PD.faltaDdjj(r); }));
  }
  /**
   * Los archivos que estaban abiertos cuando la página se cayó (o se cerró) en medio de una corrida. Un PDF que hace caer
   * la página la haría caer de nuevo al tocar «Seguir», siempre en el mismo: la primera vez se vuelve a probar al final;
   * la segunda, queda «caída» y no se mira más (hasta que cambie el archivo o las reglas).
   */
  async function recuperarCaidos() {
    const quedaron = DISCO.ajustes.en_curso || [];
    if (!quedaron.length) return;
    for (const ruta of quedaron) {
      const x = entradaListada(ruta), ant = DISCO.registros.get(ruta);
      if (!x || window.PierriDisco.yaMirado(ant, x)) continue;
      const caidas = ((ant && ant.caida) || 0) + 1;
      await guardarRegistro(registroMinimo({ ruta, tamano: x.tamano, fechaMod: x.fechaMod, carpeta: x.carpeta, firma: x.firma, n: x.n }, caidas >= 2 ? 'caida' : 'falla', 0, { caida: caidas, error: 'Caida' }));
    }
    await guardarAjuste('en_curso', []);
  }
  /** Lo que está abierto ahora, guardado (cifrado) antes de pasárselo a un proceso. De a una escritura, en orden. */
  function anotarEnCurso(c) {
    c.cadena = c.cadena.catch(() => {}).then(() => guardarAjuste('en_curso', [...c.enCurso]));
    return c.cadena;
  }
  /**
   * ¿El disco contesta? La carpeta se deja recorrer y un archivo que ya se leyó en esta corrida se vuelve a leer (un
   * pedazo). Tres archivos seguidos que no se leen pueden ser tres archivos trabados (el antivirus, un sector dañado) y no
   * un disco desconectado. Un disco que se cortó puede no contestar nunca: a los 20 segundos, cuenta como desconectado.
   */
  function discoResponde(c) {
    if (!c.sondeo) {
      const probar = async () => {
        const f = c.fuente || DISCO.fuente;   // la pasada de los documentos puede usar la carpeta guardada, sin listarla
        if (f && f.tipo === 'carpeta') await f.handle.values().next();
        // Sin nada leído en esta corrida, con la carpeta elegida de la otra manera: un archivo que ya se miró bien. Y en la
        // primera corrida, sin nada mirado bien todavía: los próximos de la cola (no son los que acaban de fallar); con
        // que uno se lea, el disco contesta.
        const okDe = x => { const r = DISCO.registros.get(x.ruta); return r && r.estado === 'ok'; };
        let bien = c.ultimoBien || (f && f.tipo === 'lista' ? (DISCO.lista || []).find(okDe) : null);
        if (!bien && f && f.tipo === 'lista') { const cp = [...(DISCO.carpetasVisita || new Map()).values()].find(okDe); if (cp) bien = { obtener: () => cp.primero() }; }
        if (bien) { const a = await bien.obtener(); await a.slice(0, 1024).arrayBuffer(); return true; }
        if (f && f.tipo === 'lista') {
          for (const x of c.cola.slice(0, 3)) {
            try { const a = await x.obtener(); await a.slice(0, 1024).arrayBuffer(); return true; } catch (e) { /* el siguiente */ }
          }
          return false;
        }
        return !!(f && f.tipo === 'carpeta');
      };
      c.sondeo = Promise.race([probar().catch(() => false), new Promise(ok => setTimeout(() => ok(false), PLAZO_DISCO_MS))])
        .then(v => { c.sondeo = null; return v; });
    }
    return c.sondeo;
  }
  /** Un proceso del disco, preparado con la planilla y el listado. Avisa «listo» y desde ahí pide archivos. */
  function abrirProceso(c) {
    const p = { w: new Worker(TRABAJADOR_DISCO), listo: false, item: null, id: 0, timer: null, desde: 0 };
    p.w.onmessage = e => recibirDeProceso(c, p, e.data);
    p.w.onerror = e => { e.preventDefault(); procesoCaido(c, p); };
    p.w.postMessage({ de: 'pagina', tipo: 'preparar', planilla: c.planilla, listado: c.docs ? null : DISCO.ajustes.listado || null, limiteMs: window.PierriDisco.LIMITE_MS });
    return p;
  }
  function cambiarProceso(c, p) {
    clearTimeout(p.timer); p.w.terminate();
    const i = c.procesos.indexOf(p);
    if (i >= 0 && !c.terminada) { c.procesos[i] = abrirProceso(c); }
  }
  async function recibirDeProceso(c, p, m) {
    if (!m || m.de !== 'disco' || c.terminada || !c.procesos.includes(p)) return;
    if (m.tipo === 'listo') { p.listo = true; c.fallasArranque = 0; return siguienteArchivo(c, p); }
    // No pudo prepararse (no bajó pdf.js): es un arranque fallido, como si se hubiera caído.
    if (m.tipo === 'error' && m.id === 'preparar' && !p.listo) return procesoCaido(c, p);
    if (m.id !== p.id || !p.item) return;
    const it = p.item;
    // Leído del disco: desde acá corre el minuto de pdf.js (más el margen). Y el disco contesta. En una carpeta de páginas
    // llega uno por archivo: el plazo vuelve a empezar con cada uno y suma lo que puede tardar leer el siguiente.
    if (m.tipo === 'leido') {
      clearTimeout(p.timer);
      p.timer = setTimeout(() => archivoTrabado(c, p, it), window.PierriDisco.LIMITE_MS + 15000 + (it.carpeta ? LECTURA_MAXIMA_MS : 0));
      c.ultimoBien = it; return;
    }
    const ms = performance.now() - p.desde;
    clearTimeout(p.timer); p.item = null;
    c.enCurso.delete(it.ruta);
    // Mientras se guarda, la corrida no termina: si no, el resumen saldría sin este archivo.
    c.guardando++;
    try {
      if (m.tipo === 'registro' || (m.tipo === 'documentos' && c.docs)) {
        c.seguidos = 0; c.ultimoBien = it;
        let reg = m.registro;
        // El dominio y la declaración tocan cada uno lo suyo del mismo registro: si el otro se guardó en el medio, se junta.
        if (it.dominio || it.ddjj) reg = juntarLeido(it, reg);
        // Los que miraban a la vez: el tiempo de cada uno los cuenta (pierri_disco.js). El dominio no vuelve a medir nada.
        if (!it.dominio && !it.ddjj) reg.procesos = c.procesos.length;
        if (reg.estado === 'falla' && it.intento === 0) c.reintentos.push(Object.assign({}, it, { intento: 1 }));
        await (c.docs ? guardarDocs(reg) : guardarRegistro(reg));
        c.hechos++;
      } else if (m.tipo === 'lectura') {
        if (!(await errorDeLectura(c, it, m.error))) return;
      } else {   // un error del proceso fuera del PDF: como una falla, se vuelve a probar al final
        if (it.intento === 0) c.reintentos.push(Object.assign({}, it, { intento: 1 }));
        await anotarFalla(c, it, 'falla', Math.round(ms), { error: m.error || 'Error' });
        c.hechos++;
      }
    } catch (e) { return pararPorError(c, e); }
    finally { c.guardando--; }
    avisarDisco();
    siguienteArchivo(c, p);
  }
  /** Un expediente que no se pudo mirar (o leer, en la pasada de los documentos): se anota con lo mínimo. */
  function anotarFalla(c, it, estado, ms, extra) {
    if (it.ddjj) {
      // La declaración: como el dominio, lo mirado queda; lo que no se pudo leer del disco, o la primera falla, se reintenta.
      const reg = DISCO.registros.get(it.ruta) || it.reg;
      if (!reg || !window.PierriDisco.faltaDdjj(reg) || (extra && extra.lectura) || (estado !== 'lento' && it.intento === 0)) return Promise.resolve();
      return guardarRegistro(window.PierriDisco.sinDdjj(reg, estado));
    }
    if (it.dominio) {
      // El dominio (disco-8): lo mirado queda como estaba. Lo que no se pudo leer del disco, o falló la primera vez (se
      // vuelve a probar al final), no se anota: «Seguir» lo vuelve a intentar. Lento, o fallado dos veces: dominio null.
      const reg = DISCO.registros.get(it.ruta) || it.reg;
      if (!reg || !window.PierriDisco.faltaDominio(reg) || (extra && extra.lectura) || (estado !== 'lento' && it.intento === 0)) return Promise.resolve();
      return guardarRegistro(window.PierriDisco.sinDominio(reg, estado));
    }
    return c.docs ? guardarDocs(docsMinimo(it, estado, ms, extra)) : guardarRegistro(registroMinimo(it, estado, ms, extra));
  }
  /** El registro de un expediente que no llegó a mirarse entero (lento, o una falla del proceso). */
  function registroMinimo(it, estado, ms, extra) {
    const x = entradaListada(it.ruta) || {};
    const base = { v: window.PierriDisco.VERSION_REGLAS, ruta: it.ruta, nombre: it.ruta.split('/').pop(), tamano: it.tamano != null ? it.tamano : x.tamano,
      fechaMod: it.fechaMod != null ? it.fechaMod : x.fechaMod, huella: null, estado, ms: { total: ms }, expediente: null, exp_de: null };
    // Una carpeta de páginas: con su firma, para que al retomar se sepa que es esta.
    if (it.carpeta || x.carpeta) Object.assign(base, { tamano: null, fechaMod: null, carpeta: true, firma: it.firma || x.firma, archivos: it.n != null ? it.n : x.n });
    return Object.assign(base, extra || {});
  }
  /**
   * Un error al leer el archivo del disco. Uno suelto se vuelve a probar al final. Tres seguidos: si el disco no contesta,
   * se desconectó; se pausa y esos archivos no se marcan. Si contesta, son archivos que no se dejan leer: se sigue. Sin
   * permiso, se pausa. Devuelve false si la corrida se paró.
   */
  async function errorDeLectura(c, it, nombre) {
    if (ERRORES_PERMISO.includes(nombre)) { pararYa(c, 'Chrome dejó de dar permiso para leer la carpeta: tocá «Seguir» y elegí «Permitir».'); return false; }
    c.seguidos++;
    if (c.seguidos >= SEGUIDOS_DESCONEXION && (await discoResponde(c))) c.seguidos = 0;
    if (c.terminada) return false;
    if (c.seguidos >= SEGUIDOS_DESCONEXION) {
      // Elegida de la otra manera, la carpeta no vuelve sola: hay que elegirla de nuevo.
      if (DISCO.fuente && DISCO.fuente.tipo === 'lista') { DISCO.fuente = null; DISCO.lista = null; DISCO.carpetasVisita = null; DISCO.alternativa = true; pararYa(c, 'Se desconectó el disco: conectalo, elegí la carpeta otra vez (de la otra manera) y tocá «Seguir».'); }
      else pararYa(c, 'Se desconectó el disco: conectalo y tocá «Seguir».');
      return false;
    }
    if (it.intento === 0) c.reintentos.push(Object.assign({}, it, { intento: 1, lectura: true }));
    else c.leerAlFinal.push(Object.assign({}, it, { error: nombre }));
    return true;
  }
  async function siguienteArchivo(c, p) {
    if (c.docs) return siguienteDocs(c, p);
    if (c.terminada) return;
    if (c.parar || !c.cola.length) return revisarFin(c);
    // Un archivo que estaba abierto cuando se cayó la página se vuelve a probar solo, sin otro abierto: si la caída fue por
    // memoria, juntos la repetirían; y si se cae otra vez, la segunda caída es de ese. Este proceso espera; el que termina
    // el último lo toma.
    if ((c.cola[0].caida && c.procesos.some(x => x !== p && x.item)) || c.procesos.some(x => x !== p && x.item && x.item.caida)) return;
    const it = c.cola.shift();
    p.item = it; p.id = ++c.id; p.desde = performance.now();
    if (it.dominio) return siguienteDominio(c, p, it);
    if (it.ddjj) return siguienteDdjj(c, p, it);
    let f;
    // Una carpeta de páginas: todos sus archivos (Chrome da cada uno como File, sin leerlo), en el orden de las páginas.
    try { f = it.carpeta ? await it.archivos() : await conPlazoDisco(it.obtener()); }
    catch (e) {
      p.item = null;
      c.guardando++;
      let sigue;
      try { sigue = await errorDeLectura(c, it, nombreDeError(e)); } finally { c.guardando--; }
      if (!sigue) return;
      avisarDisco();
      return siguienteArchivo(c, p);
    }
    if (c.terminada) return;
    if (!it.carpeta) {
      it.tamano = f.size; it.fechaMod = f.lastModified;
      // Si el archivo cambió desde que se listó, vale lo de ahora (y lo listado se corrige al terminar).
      const a = entradaListada(it.ruta);
      if (a && (a.tamano !== f.size || a.fechaMod !== f.lastModified)) { a.tamano = f.size; a.fechaMod = f.lastModified; c.listaCambio = true; }
    }
    // Queda anotado que está abierto antes de pasárselo al proceso: si la página se cae con este archivo, al retomar se sabe.
    c.enCurso.add(it.ruta);
    try { await anotarEnCurso(c); } catch (e) { p.item = null; return pararPorError(c, e); }
    if (c.terminada || p.item !== it) return;
    // Si pdf.js se traba y el proceso no contesta, se lo corta: el archivo queda «lento» y se abre otro proceso. Hasta que
    // el proceso avisa que lo leyó del disco, el plazo suma lo que puede tardar leer uno grande de un disco lento.
    p.desde = performance.now();
    p.timer = setTimeout(() => archivoTrabado(c, p, it), window.PierriDisco.LIMITE_MS + 15000 + LECTURA_MAXIMA_MS);
    if (it.carpeta) {
      const cp = DISCO.carpetasVisita.get(it.ruta);
      p.w.postMessage({ de: 'pagina', tipo: 'carpeta', id: p.id, ruta: it.ruta, firma: it.firma, archivos: f.map((a, k) => ({ nombre: cp.nombres[k], archivo: a })) });
    } else p.w.postMessage({ de: 'pagina', tipo: 'archivo', id: p.id, archivo: f, ruta: it.ruta, tamano: f.size, fechaMod: f.lastModified });
  }
  /**
   * El dominio de la resolución (disco-8) de un expediente mirado con reglas anteriores: se le piden a Chrome solo los
   * archivos con las páginas de la resolución (planDominio) y se le pasan al proceso, que devuelve el mismo registro con
   * resolucion.dominio. Si los archivos cambiaron desde que se miró, se mira entero, como cualquiera que cambió.
   */
  async function siguienteDominio(c, p, it) {
    const PD = window.PierriDisco, reg = DISCO.registros.get(it.ruta) || it.reg;
    // Mientras tanto se volvió a mirar, o lo trajo otra computadora del sistema: nada que hacer.
    if (!PD.faltaDominio(reg)) { p.item = null; return siguienteArchivo(c, p); }
    it.reg = reg; it.carpeta = !!reg.carpeta;
    const plan = PD.planDominio(reg), mirarEntero = () => {
      const x = entradaListada(it.ruta), ni = x ? itemDiagnostico(x, reg) : null;
      p.item = null;
      if (ni) c.cola.unshift(ni);
      return siguienteArchivo(c, p);
    };
    let archivos;
    try {
      const A = await archivosParaVer(DISCO.fuente, reg);
      const idx = plan.todos ? A.nombres.map((_, i) => i) : plan.archivos.map(a => a.k);
      const files = await Promise.all(idx.map(i => A.archivo(i)));
      if (!reg.carpeta && files[0] && (files[0].size !== reg.tamano || (reg.fechaMod != null && files[0].lastModified !== reg.fechaMod))) return mirarEntero();
      archivos = idx.map((i, j) => Object.assign({ nombre: A.nombres[i], archivo: files[j] }, plan.todos ? {} : { k: plan.archivos[j].k, desde: plan.archivos[j].desde, locales: plan.archivos[j].locales }));
      it.obtener = () => A.archivo(idx[0]);
    } catch (e) {
      if (e && e.codigo === 'cambio') return mirarEntero();
      p.item = null;
      c.guardando++;
      let sigue;
      try { sigue = await errorDeLectura(c, it, e && e.codigo === 'no_esta' ? 'NotFoundError' : nombreDeError(e)); } finally { c.guardando--; }
      if (!sigue) return;
      avisarDisco();
      return siguienteArchivo(c, p);
    }
    if (c.terminada || p.item !== it) return;
    // Si pdf.js se traba y el proceso no contesta, se lo corta (como al mirar): el dominio queda sin leer.
    p.desde = performance.now();
    p.timer = setTimeout(() => archivoTrabado(c, p, it), PD.LIMITE_MS + 15000 + LECTURA_MAXIMA_MS);
    p.w.postMessage({ de: 'pagina', tipo: 'dominio', id: p.id, ruta: reg.ruta, registro: reg, plan, archivos });
  }
  /** Lo que vuelve del proceso con el dominio o la declaración, junto con lo que se haya guardado del otro en el medio. */
  function juntarLeido(it, reg) {
    const cur = DISCO.registros.get(it.ruta);
    if (!cur || cur.v !== reg.v || cur.firma !== reg.firma || cur.tamano !== reg.tamano) return reg;
    return it.ddjj ? Object.assign({}, cur, { ddjj_leida: reg.ddjj_leida }) : Object.assign({}, reg, cur.ddjj_leida ? { ddjj_leida: cur.ddjj_leida } : {});
  }
  /**
   * La declaración jurada de un expediente mirado, leída por texto: se le piden a Chrome solo los archivos con su página y
   * la siguiente (planDdjj) y se le pasan al proceso, que devuelve el mismo registro con ddjj_leida. Como el dominio: si los
   * archivos cambiaron desde que se miró, se mira entero.
   */
  async function siguienteDdjj(c, p, it) {
    const PD = window.PierriDisco, reg = DISCO.registros.get(it.ruta) || it.reg;
    if (!PD.faltaDdjj(reg)) { p.item = null; return siguienteArchivo(c, p); }
    it.reg = reg; it.carpeta = !!reg.carpeta;
    const plan = PD.planDdjj(reg), mirarEntero = () => {
      const x = entradaListada(it.ruta), ni = x ? itemDiagnostico(x, reg) : null;
      p.item = null;
      if (ni) c.cola.unshift(ni);
      return siguienteArchivo(c, p);
    };
    let archivos;
    try {
      const A = await archivosParaVer(DISCO.fuente, reg);
      const idx = plan.todos ? A.nombres.map((_, i) => i) : plan.archivos.map(a => a.k);
      const files = await Promise.all(idx.map(i => A.archivo(i)));
      if (!reg.carpeta && files[0] && (files[0].size !== reg.tamano || (reg.fechaMod != null && files[0].lastModified !== reg.fechaMod))) return mirarEntero();
      archivos = idx.map((i, j) => Object.assign({ nombre: A.nombres[i], archivo: files[j] }, plan.todos ? {} : { k: plan.archivos[j].k, desde: plan.archivos[j].desde, locales: plan.archivos[j].locales }));
      it.obtener = () => A.archivo(idx[0]);
    } catch (e) {
      if (e && e.codigo === 'cambio') return mirarEntero();
      p.item = null;
      c.guardando++;
      let sigue;
      try { sigue = await errorDeLectura(c, it, e && e.codigo === 'no_esta' ? 'NotFoundError' : nombreDeError(e)); } finally { c.guardando--; }
      if (!sigue) return;
      avisarDisco();
      return siguienteArchivo(c, p);
    }
    if (c.terminada || p.item !== it) return;
    p.desde = performance.now();
    p.timer = setTimeout(() => archivoTrabado(c, p, it), PD.LIMITE_MS + 15000 + LECTURA_MAXIMA_MS);
    p.w.postMessage({ de: 'pagina', tipo: 'ddjj', id: p.id, ruta: reg.ruta, registro: reg, plan, archivos });
  }
  async function archivoTrabado(c, p, it) {
    if (c.terminada || p.item !== it) return;
    const ms = Math.round(performance.now() - p.desde);
    p.item = null;
    c.enCurso.delete(it.ruta);
    cambiarProceso(c, p);
    c.guardando++;
    try { await anotarFalla(c, it, 'lento', ms); c.hechos++; c.seguidos = 0; }
    catch (e) { return pararPorError(c, e); }
    finally { c.guardando--; }
    avisarDisco();
    // El proceso nuevo pide archivo al avisar «listo». Si había que parar, se revisa acá.
    revisarFin(c);
  }
  /** El proceso se cayó: lo que tenía queda como falla (se vuelve a probar al final). Tres al arrancar: se pausa. */
  async function procesoCaido(c, p) {
    if (c.terminada || !c.procesos.includes(p)) return;
    const it = p.item;
    p.item = null;
    if (!p.listo && ++c.fallasArranque >= 3) {
      // Con otro proceso andando, se sigue con uno menos: los que ya arrancaron no necesitan internet.
      if (c.procesos.some(x => x !== p && x.listo)) {
        clearTimeout(p.timer); p.w.terminate(); c.procesos.splice(c.procesos.indexOf(p), 1); c.fallasArranque = 0;
        avisarDisco(true);
        return revisarFin(c);
      }
      return pararYa(c, 'No arrancó el proceso que mira los PDF: ¿se cortó internet, o el sitio se está actualizando? Cuando vuelva la conexión, recargá la página con Ctrl+F5 y tocá «Seguir».');
    }
    cambiarProceso(c, p);
    if (it) {
      c.enCurso.delete(it.ruta);
      if (it.intento === 0) c.reintentos.push(Object.assign({}, it, { intento: 1 }));
      c.guardando++;
      try { await anotarFalla(c, it, 'falla', Math.round(performance.now() - p.desde), { error: 'Error' }); c.hechos++; }
      catch (e) { return pararPorError(c, e); }
      finally { c.guardando--; }
    }
    avisarDisco();
    revisarFin(c);
  }
  /** Al terminar la cola: lo que falló se prueba una vez más; después, el fin. */
  function revisarFin(c) {
    // Con algo guardándose, quien lo guarda vuelve a pasar por acá al terminar.
    if (c.terminada || c.guardando > 0 || c.procesos.some(p => p.item)) return;
    if (!c.parar && c.cola.length) { for (const p of c.procesos) if (p.listo && !p.item) siguienteArchivo(c, p); return; }
    if (!c.parar && !c.enReintento && c.reintentos.length) {
      c.enReintento = true; c.cola = c.reintentos; c.reintentos = []; c.seguidos = 0;
      for (const p of c.procesos) if (p.listo && !p.item) siguienteArchivo(c, p);
      return;
    }
    terminarCorrida(c);
  }
  function pararYa(c, motivo) {
    if (c.terminada) return;
    c.parar = true; c.motivo = motivo; c.desconexion = true;
    for (const p of c.procesos) { clearTimeout(p.timer); p.item = null; }   // lo que estaba en curso no se marca
    terminarCorrida(c);
  }
  function pararPorError(c, e) {
    const lugar = e && e.name === 'QuotaExceededError' ? 'El navegador no tiene más lugar para guardar el diagnóstico: liberá espacio en el disco de la computadora y tocá «Seguir».'
      : 'No se pudo guardar lo mirado en el navegador (' + nombreDeError(e) + '). Tocá «Seguir».';
    pararYa(c, lugar);
  }
  /** «Pausar»: termina los archivos abiertos (como mucho uno por proceso) y para. */
  function pausarDisco() {
    exigir('administrar');
    const c = DISCO.corrida;
    if (!c || c.parar) return fotoDisco();
    c.parar = true; c.motivo = 'En pausa: tocá «Seguir» para retomar. Lo mirado no se pierde.';
    DISCO.estado = 'pausando'; avisarDisco(true);
    revisarFin(c);
    return fotoDisco();
  }
  async function terminarCorrida(c) {
    if (c.terminada) return;
    c.terminada = true;
    for (const p of c.procesos) { clearTimeout(p.timer); p.w.terminate(); }
    // Lo que se estaba guardando termina antes: si no, el resumen saldría sin los últimos.
    while (c.guardando > 0) await new Promise(ok => setTimeout(ok, 20));
    // Lo que no se pudo leer ni la segunda vez: queda como falla de lectura y se vuelve a probar en la próxima corrida.
    if (!c.parar) {
      for (const it of c.leerAlFinal) {
        try { await anotarFalla(c, it, 'falla', 0, { error: it.error, lectura: true }); } catch (e) { /* se vuelve a mirar igual */ }
      }
    }
    if (!c.docs) {
      if (c.listaCambio) { try { await guardarAjuste('archivos', DISCO.ajustes.archivos); } catch (e) { /* se corrige al volver a listar */ } }
      // Nada quedó abierto: lo que estaba a medias al pausar no tiene registro y se vuelve a mirar.
      try { await c.cadena.catch(() => {}); await guardarAjuste('en_curso', []); } catch (e) { /* al retomar cuenta como una caída: se vuelve a probar al final */ }
      // El equipo con que se miró (navegador, núcleos, Wake Lock, procesos): el resumen lo dice igual aunque se arme en
      // otra computadora, con lo guardado en el sistema.
      try { await guardarAjuste('ultima', Object.assign({}, DISCO.ajustes.ultima || {}, { equipo: equipoDisco() })); } catch (e) { /* el resumen usa el de esta computadora */ }
    }
    try { await nuevoSello(); } catch (e) { /* las otras pestañas vuelven a leer igual: el sello quedó «en curso» */ }
    DISCO.corrida = null; DISCO.estado = 'listo';
    soltarWakeLock();
    if (c.parar) { if (c.desconexion) DISCO.error = c.motivo; else DISCO.mensaje = c.motivo; }
    else DISCO.mensaje = c.docs ? (c.modo === 'muestra' ? 'Terminó de leer los documentos de la muestra.' : 'Terminó de leer los documentos de todo lo mirado.') + ' El resumen de abajo los suma (punto 15).'
      : (c.modo === 'muestra' ? 'Terminó la muestra rápida.' : 'Terminó de mirar el disco.') + ' El resumen está abajo.';
    avisarDisco(true);
    // El resumen, con el candado todavía tomado: ninguna otra pestaña escribe en el medio.
    if (!c.parar) { try { await armarResumen(c.sesion); } catch (e) { DISCO.error = 'No se pudo armar el resumen: ' + e.message; } }
    try { c.soltar(); } catch (e) { /* ya estaba suelto */ }
    avisarDisco(true);
    sincronizar();   // al pausar o terminar, lo que falta se guarda en el sistema enseguida
  }
  // Wake Lock: que la pantalla no se apague mientras corre. Chrome lo suelta cuando la página deja de verse: se vuelve a pedir.
  async function pedirWakeLock() {
    if (!navigator.wakeLock || DISCO.wake || document.visibilityState !== 'visible') { if (!navigator.wakeLock) DISCO.wakeOk = false; return; }
    try {
      const w = await navigator.wakeLock.request('screen');
      DISCO.wake = w; DISCO.wakeOk = true;
      w.addEventListener('release', () => { if (DISCO.wake === w) DISCO.wake = null; });
      if (!DISCO.corrida) soltarWakeLock();
    } catch (e) { if (DISCO.wakeOk == null) DISCO.wakeOk = false; }
  }
  function soltarWakeLock() { const w = DISCO.wake; DISCO.wake = null; if (w) w.release().catch(() => {}); }
  document.addEventListener('visibilitychange', () => { if (DISCO.corrida && document.visibilityState === 'visible') pedirWakeLock(); });

  // ── Los documentos de cada expediente, leídos por texto (pierri_documentos.js; docs/DISENO_embudo_disco.md §6.7) ──
  /*
   * Una pasada aparte del diagnóstico, con su propia versión de reglas (VERSION_DOCS): se apoya en lo ya mirado (sabe qué
   * páginas tienen texto y de qué archivo son) y vuelve a abrir solo esas, en los mismos procesos y con el mismo candado,
   * pausa, reintentos y aviso de desconexión que el diagnóstico. No cambia las reglas del diagnóstico ni lo obliga a volver a
   * mirar nada. El texto se usa en el proceso y se tira: vuelven el tipo, las fechas, las páginas y las coincidencias (sí,
   * no, no se sabe) con lo que ya se sabe del expediente. Sin IA.
   */
  const yaLeidoDocs = reg => window.PierriDocumentos.yaLeido(DISCO.docs.get(reg.ruta), reg);
  /** Los expedientes que lee esta pasada: los mirados bien (con páginas), de lo listado, en el orden de las rutas. */
  function baseDocs() {
    // Lo listado ya va en el orden de las rutas (unidadesListadas): se ordena solo si no hay nada listado.
    return memoDisco('baseDocs', () => { const b = registrosDelDisco().filter(r => r.estado === 'ok' && r.paginas > 0); return (unidadesListadas() || []).length ? b : b.sort((a, b2) => ordenRutas(a.ruta, b2.ruta)); });
  }
  /** Los de la muestra (200, siempre los mismos para lo mismo mirado) o todos. */
  function objetivoDocs(modo) {
    const base = baseDocs();
    if (modo !== 'muestra') return base;
    const clave = base.length + ':' + (base.length ? base[0].ruta + '|' + base[base.length - 1].ruta : '');
    if (!DISCO._muestraDocs || DISCO._muestraDocs.clave !== clave) DISCO._muestraDocs = { clave, rutas: new Set(window.PierriDisco.elegirMuestra(base.map(r => r.ruta), MUESTRA_DISCO)) };
    return base.filter(r => DISCO._muestraDocs.rutas.has(r.ruta));
  }
  /** Los registros de documentos al día (de lo mirado hoy, con estas reglas): los que van al resumen y a la revisión. */
  function documentosAlDia() {
    return memoDisco('documentosAlDia', () => {
      const out = [];
      for (const r of registrosDelDisco()) { const d = DISCO.docs.get(r.ruta); if (d && window.PierriDocumentos.yaLeido(d, r)) out.push(d); }
      return out;
    });
  }
  /** El corte (o la fecha límite) del criterio configurado, como 'AAAA-MM-DD': contra eso se comparan las fechas. */
  function limiteDelCriterio(c) {
    return window.PierriCore.evaluarElegibilidad(null, cfgDe(c)).fechaLimite;
  }
  /** Para el panel: cómo va la pasada de los documentos. */
  function fotoDocs() {
    const pref = DISCO.ajustes.preferencias || {}, modo = pref.modoDocs === 'todo' ? 'todo' : 'muestra';
    const Dc = window.PierriDocumentos;
    if (!Dc) return null;
    const base = baseDocs(), obj = objetivoDocs(modo), c = DISCO.corrida && DISCO.corrida.docs ? DISCO.corrida : null;
    const { hechos, leidos, docs, sinTexto, problemas, ms } = memoDisco('fotoDocs', () => {
      const x = { hechos: 0, leidos: 0, docs: 0, sinTexto: 0, problemas: 0, ms: [] };
      for (const r of base) {
        const d = DISCO.docs.get(r.ruta);
        if (!Dc.yaLeido(d, r)) continue;
        x.leidos++;
        if (d.estado !== 'ok') { x.problemas++; continue; }
        x.docs += (d.docs || []).filter(y => y.t !== 'SIN_TEXTO').length; x.sinTexto += d.sin_texto || 0;
        if (d.ms && d.ms.total > 0) x.ms.push(d.ms.total / Math.max(1, d.procesos || 1));
      }
      for (const r of obj) if (yaLeidoDocs(r)) x.hechos++;
      return x;
    });
    let faltaMs = null;
    if (c && c.hechos >= 3) faltaMs = (performance.now() - c.inicio) / c.hechos * Math.max(0, obj.length - hechos);
    // Cuánto llevaría leer todo lo mirado, con lo que tardó cada expediente (con los procesos con que se midió).
    const prom = ms.length >= 20 ? ms.reduce((a, b) => a + b, 0) / ms.length : null;
    return { modo, total: obj.length, hechos, base: base.length, leidos, docs, sinTexto, problemas, corriendo: !!c, pausando: !!(c && c.parar),
      faltaMs, msExpediente: prom, faltaTodoMs: prom != null ? prom * Math.max(0, base.length - leidos) : null };
  }
  /**
   * Lo que ya se sabe de cada expediente, para que el proceso diga si cada documento lo menciona: de la planilla (quien
   * inició el trámite, su documento, la cuenta, el domicilio de la parcela) y de las resoluciones leídas (los rogantes, la
   * cuenta, la matrícula, la calle del inmueble). Vive en la memoria: no se guarda.
   */
  async function conocidoDisco(s) {
    const c = await cacheDatos(s);
    if (DISCO._conocido && DISCO._conocido.de === c) return DISCO._conocido.mapa;
    const SIA = window.PierriSIA, fuentes = new Map();
    const sumar = (e, f) => { const k = SIA.canonExpediente(e); if (!k) return; if (!fuentes.has(k)) fuentes.set(k, []); fuentes.get(k).push(f); };
    for (const f of (c.sia && c.sia.filas) || []) {
      sumar(f.expediente, { nombre: f.iniciador, dni: f.dni, cuenta: f.cuenta, domicilio: f.domicilio });
      if (f.iniciador_resolucion && f.iniciador_resolucion !== f.iniciador) sumar(f.expediente, { nombre: f.iniciador_resolucion });
    }
    for (const r of lecturasWeb(c).registros.concat((c.kit && c.kit.resultados) || [])) {
      const d = r && r.derivado;
      if (!d || !d.expediente) continue;
      const ex = r.extraido || {}, inm = ex.inmueble || {};
      sumar(d.expediente, { nombre: d.rogante_principal, dni: d.dni_principal, cuenta: d.geo && d.geo.cuenta_normalizada, matriculas: d.matriculas, calle: inm.calle, numero: inm.numero });
      for (const ro of ex.rogantes || []) sumar(d.expediente, { nombre: ro.apellido_nombre, dni: ro.dni });
    }
    const mapa = new Map();
    for (const [k, fs] of fuentes) mapa.set(k, window.PierriDocumentos.conocidoDe(fs));
    DISCO._conocido = { de: c, mapa };
    return mapa;
  }
  const depsDocs = () => ({ T: window.PierriTomos, X: window.PierriTexto, S: window.PierriSIA, D: window.PierriDisco });
  /** Un expediente que no se pudo leer: el registro de documentos con lo mínimo (se vuelve a probar si es falla o lectura). */
  function docsMinimo(it, estado, ms, extra) {
    const reg = it.reg || DISCO.registros.get(it.ruta) || {};
    return Object.assign({ v: window.PierriDocumentos.VERSION_DOCS, ruta: it.ruta, expediente: reg.expediente || null, base: window.PierriDocumentos.baseDe(reg),
      estado, paginas: reg.paginas || 0, ms: { total: ms } }, extra || {});
  }
  /**
   * «Leer los documentos»: Empezar o Seguir. Lee los expedientes del modo elegido (la muestra de 200 o todo lo mirado) que
   * todavía no tienen sus documentos al día. Necesita el disco en esta computadora (la carpeta de esta visita, o la
   * guardada con el permiso de Chrome y el testigo). Vuelve apenas arranca; lo demás se ve en el panel.
   */
  async function correrDocumentos(o) {
    const s = exigir('administrar');
    if (discoTrabajando()) throw new Error('Ya hay una corrida en marcha: pausala antes.');
    // El permiso primero: Chrome solo lo pide con el clic recién hecho.
    const handle = DISCO.fuente ? DISCO.fuente.handle : DISCO.handle;
    if (handle && !(await permisoDeLectura(handle))) throw new Error('Chrome no dio permiso para leer la carpeta. Tocá «Leer los documentos» de nuevo y elegí «Permitir».');
    if (!(await asegurarBaseDisco(s, false))) throw new Error('Primero elegí la carpeta del disco y miralo (los pasos 1 a 3).');
    if (o && o.modo) await preferirDisco({ modoDocs: o.modo });
    const pref = DISCO.ajustes.preferencias || {}, modo = pref.modoDocs === 'todo' ? 'todo' : 'muestra', rapido = pref.velocidad === 'rapido';
    const soltar = await tomarCandado();
    let arrancada = false;
    try {
      await alDiaDisco();
      let fuente;
      try { fuente = await fuenteParaVer(); }
      catch (e) { throw new Error(String(e.message).replace(/«Ver la página»/g, '«Leer los documentos»')); }
      const cola = [], alFinal = [];
      for (const reg of objetivoDocs(modo)) {
        if (yaLeidoDocs(reg)) continue;
        const ant = DISCO.docs.get(reg.ruta);
        (ant && ant.estado === 'falla' && ant.lectura ? alFinal : cola).push({ ruta: reg.ruta, reg, docs: true, carpeta: !!reg.carpeta, intento: 0 });
      }
      cola.push(...alFinal);
      if (!cola.length) {
        DISCO.mensaje = modo === 'muestra' ? 'Los documentos de la muestra ya están leídos.' : 'Los documentos de todo lo mirado ya están leídos.';
        avisarDisco(true);
        return fotoDisco();
      }
      const conocido = await conocidoDisco(s);
      if (navigator.storage && navigator.storage.persist && DISCO.persistente == null) {
        try { DISCO.persistente = await navigator.storage.persist(); } catch (e) { DISCO.persistente = false; }
      }
      const n = rapido ? procesosRapido() : 1;
      await nuevoSello(true);
      const c = { docs: true, modo, cola, reintentos: [], leerAlFinal: [], enReintento: false, procesos: [], id: 0, hechos: 0, seguidos: 0,
        fallasArranque: 0, inicio: performance.now(), parar: false, motivo: '', terminada: false, conPlanilla: hayPlanilla(), planilla: null, soltar,
        sesion: s, guardando: 0, enCurso: new Set(), cadena: Promise.resolve(), ultimoBien: null, sondeo: null, fuente, conocido };
      DISCO.corrida = c; DISCO.estado = 'trabajando'; DISCO.mensaje = ''; DISCO.error = '';
      arrancada = true;
      pedirWakeLock();
      for (let i = 0; i < n; i++) c.procesos.push(abrirProceso(c));
      avisarDisco(true);
      return fotoDisco();
    } finally { if (!arrancada) soltar(); }
  }
  /**
   * El siguiente expediente de la pasada de los documentos: si no tiene ninguna página con algo de texto, se anota sin
   * abrir nada; si no, se le piden a Chrome solo los archivos que hacen falta y se le pasan al proceso.
   */
  async function siguienteDocs(c, p) {
    if (c.terminada) return;
    if (c.parar || !c.cola.length) return revisarFin(c);
    const it = c.cola.shift(), Dc = window.PierriDocumentos, reg = it.reg;
    p.item = it; p.id = ++c.id; p.desde = performance.now();
    const plan = Dc.planLectura(reg, window.PierriDisco.paginasDe(reg));
    const anotar = async rd => {
      p.item = null; c.guardando++;
      try { rd.procesos = c.procesos.length; await guardarDocs(rd); c.hechos++; }
      finally { c.guardando--; }
      avisarDisco();
    };
    if (!plan.necesarias.length) {
      try { await anotar(Dc.sinAbrir(reg, depsDocs())); } catch (e) { return pararPorError(c, e); }
      return siguienteDocs(c, p);
    }
    let archivos;
    try {
      const A = await archivosParaVer(c.fuente, reg);
      const idx = plan.todos ? A.nombres.map((_, i) => i) : plan.archivos.map(a => a.k);
      const files = await Promise.all(idx.map(i => A.archivo(i)));
      archivos = idx.map((i, j) => Object.assign({ nombre: A.nombres[i], archivo: files[j] }, plan.todos ? {} : { k: plan.archivos[j].k, desde: plan.archivos[j].desde, locales: plan.archivos[j].locales }));
      it.obtener = () => A.archivo(idx[0]);
    } catch (e) {
      // Los archivos cambiaron desde que se miró: queda anotado; se lee cuando el diagnóstico lo vuelva a mirar.
      if (e && e.codigo === 'cambio') { try { await anotar(docsMinimo(it, 'cambio', 0)); } catch (x) { return pararPorError(c, x); } return siguienteDocs(c, p); }
      p.item = null;
      c.guardando++;
      let sigue;
      try { sigue = await errorDeLectura(c, it, e && e.codigo === 'no_esta' ? 'NotFoundError' : nombreDeError(e)); } finally { c.guardando--; }
      if (!sigue) return;
      avisarDisco();
      return siguienteDocs(c, p);
    }
    if (c.terminada || p.item !== it) return;
    // Si pdf.js se traba y el proceso no contesta, se lo corta (como en el diagnóstico): el expediente queda «lento».
    p.desde = performance.now();
    p.timer = setTimeout(() => archivoTrabado(c, p, it), window.PierriDisco.LIMITE_MS + 15000 + LECTURA_MAXIMA_MS);
    const conocido = reg.expediente ? c.conocido.get(reg.expediente) || null : null;
    p.w.postMessage({ de: 'pagina', tipo: 'documentos', id: p.id, ruta: reg.ruta, registro: reg, conocido, plan, archivos });
  }
  /**
   * Para la ficha del Tablero (el índice del expediente): de cada registro del disco del expediente, en el orden de las
   * rutas y con la página en que empieza, los documentos leídos por texto y lo que ya dijo el diagnóstico, sin volver a
   * mirar nada: la resolución elegida (páginas y tipo), las cédulas, la declaración jurada (ddjjDe) y, de cada página, si
   * está en blanco (b), tiene texto útil (t) o contenido sin texto útil (s). Nada del texto de los PDF. Sin el disco
   * abierto en esta computadora, lo guardado en el sistema. null si todavía no hay llave del disco.
   */
  async function documentosDe(expediente) {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return null;
    const canon = window.PierriSIA.canonExpediente(expediente);
    if (!canon) return { mirado: false, partes: [], total: 0 };
    const regs = [...DISCO.registros.values()].filter(r => r.estado === 'ok' && r.expediente === canon).sort((a, b) => ordenRutas(a.ruta, b.ruta));
    const partes = [];
    let desde = 0;
    for (const r of regs) {
      const d = DISCO.docs.get(r.ruta), al = !!(d && window.PierriDocumentos.yaLeido(d, r));
      const PD = window.PierriDisco, pp = PD.paginasDe(r), dj = PD.ddjjDe(r), res = r.resolucion;
      partes.push({ ruta: r.ruta, paginas: r.paginas || 0, desde, estado: d ? (al ? d.estado : 'viejo') : null, docs: al && d.estado === 'ok' ? d.docs : null,
        sin_texto: al ? d.sin_texto || 0 : null,
        res: res ? { desde: res.desde, hasta: res.hasta, tipo: res.tipo || null, ordena: !!res.ordena } : null,
        cedulas: (r.cedulas || []).map(c => [c[0], c[1]]), ddjj: dj ? dj.pagina : null,
        pags: pp.map(x => (x.clase === 'VACIA' && !x.sinPerfil) || x.enBlanco ? 'b' : x.calidad === 2 ? 't' : 's').join('') });
      desde += r.paginas || 0;
    }
    const a = DISCO.ajustes.carpeta;
    // El emplazamiento sin respuesta (el último acto del expediente), con su página en el expediente entero.
    const emp = window.PierriDisco.emplazadoEn([...DISCO.registros.values()].filter(r => r.expediente === canon));
    const pe = emp && partes.find(p => p.ruta === emp.ruta);
    return { mirado: regs.length > 0, partes, total: desde, conDisco: !!(DISCO.fuente || DISCO.handle), ia: iaDeExpediente(canon),
      emplazado: pe ? pe.desde + emp.pagina : null,
      sinDiscoAca: !DISCO.fuente && !DISCO.handle && !!(a && a.tipo === 'carpeta'), carpetaLista: !!(a && a.tipo === 'lista' && !DISCO.fuente) };
  }
  /**
   * Para la lista del Tablero: de cada expediente pedido, lo que tiene según el disco, sin volver a mirar nada: si se
   * encontró la resolución, la declaración jurada (ddjjDe o un documento leído de ese tipo), cuántas cédulas, cuántos
   * recibos, boletas o facturas y cuántos boletos o cesiones (de la pasada de los documentos). {} sin llave del disco.
   */
  async function tienenDe(expedientes) {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return {};
    const quiero = new Map();
    for (const e of expedientes || []) { const c = window.PierriSIA.canonExpediente(e); if (c) quiero.set(c, e); }
    const RECIBOS = new Set(['RECIBO', 'BOLETA_TRIBUTO', 'SERVICIO']), BOLETOS = new Set(['BOLETO_COMPRAVENTA', 'CESION_POSESORIA']), out = {};
    if (!quiero.size) return out;
    for (const r of DISCO.registros.values()) {
      if (r.estado !== 'ok' || !quiero.has(r.expediente)) continue;
      const e = quiero.get(r.expediente), t = out[e] || (out[e] = { res: false, ddjj: false, cedulas: 0, recibos: 0, boletos: 0 });
      if (r.resolucion) t.res = true;
      t.cedulas += (r.cedulas || []).length;
      if (!t.ddjj && window.PierriDisco.ddjjDe(r)) t.ddjj = true;
      const d = DISCO.docs.get(r.ruta);
      if (d && d.estado === 'ok' && window.PierriDocumentos.yaLeido(d, r)) for (const y of d.docs || []) {
        if (RECIBOS.has(y.t)) t.recibos++; else if (BOLETOS.has(y.t)) t.boletos++; else if (y.t === 'DDJJ_POSESION') t.ddjj = true;
      }
    }
    return out;
  }
  /**
   * Para la lista del Tablero (los siete cuadraditos de Requisitos y su filtro): de cada expediente pedido, lo del disco
   * que usa la pestaña Requisitos para decidir el estado de cada requisito, sin volver a mirar nada ni armar el índice:
   * { mirado, partes: [{ desde, docs }], ia }. Sale de lo mismo que documentosDe (los registros bien, en el orden de las
   * rutas, los documentos al día y lo leído con IA en el piloto): la pestaña y la lista no pueden decir cosas distintas.
   * Es el mismo objeto mientras lo del expediente no cambie (el Tablero recuerda los estados por ese objeto), así que la
   * segunda vez con 35.007 expedientes solo se compara. null si no está entre lo mirado; {} sin llave del disco.
   */
  const REQ = { indice: null, k: -1, t: 0, r: null, porExp: new Map() };
  function indiceRequisitos() {
    // Uno por cambio de lo mirado; durante una corrida (cada expediente guardado es un cambio), vale el de hace menos de 2 s.
    if (REQ.indice && REQ.r === DISCO.registros && (REQ.k === DISCO.cambios || (DISCO.corrida && performance.now() - REQ.t < 2000))) return REQ.indice;
    const m = new Map();
    for (const r of DISCO.registros.values()) if (r && r.estado === 'ok' && r.expediente) { const l = m.get(r.expediente); if (l) l.push(r); else m.set(r.expediente, [r]); }
    for (const l of m.values()) if (l.length > 1) l.sort((a, b) => ordenRutas(a.ruta, b.ruta));
    Object.assign(REQ, { indice: m, k: DISCO.cambios, t: performance.now(), r: DISCO.registros });
    return m;
  }
  async function requisitosDe(expedientes) {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return {};
    const ind = indiceRequisitos(), D = window.PierriDocumentos, out = {};
    // Lo respondido en el piloto, por expediente (son decenas de pedidos): cambia la firma, se vuelve a armar.
    const iaF = new Map();
    for (const [id, x] of Object.entries(pedidosPiloto())) if (x && x.expediente && x.estado === 'respondido') iaF.set(x.expediente, (iaF.get(x.expediente) || '') + id + ';');
    // Con muchos que cambiaron (lo vuelto a mirar con «Seguir»), una pausa cada tanto: la página no se traba.
    let t = performance.now();
    for (const e of expedientes || []) {
      if (performance.now() - t > 15) { await new Promise(ok => setTimeout(ok, 0)); t = performance.now(); }
      const canon = window.PierriSIA.canonExpediente(e);
      const regs = (canon && ind.get(canon)) || [], fi = (canon && iaF.get(canon)) || '';
      if (!regs.length && !fi) { out[e] = null; continue; }
      const docs = regs.map(r => DISCO.docs.get(r.ruta) || null), m = REQ.porExp.get(canon);
      if (m && m.fi === fi && m.regs.length === regs.length && m.regs.every((r, i) => r === regs[i] && m.docs[i] === docs[i])) { out[e] = m.x; continue; }
      const partes = [];
      let desde = 0;
      for (let i = 0; i < regs.length; i++) {
        const r = regs[i], d = docs[i], al = !!(d && D.yaLeido(d, r));
        partes.push({ desde, docs: al && d.estado === 'ok' ? d.docs : null });
        desde += r.paginas || 0;
      }
      const x = { mirado: regs.length > 0, partes, ia: fi ? iaDeExpediente(canon) : [] };
      REQ.porExp.set(canon, { regs, docs, fi, x });
      out[e] = x;
    }
    return out;
  }
  /**
   * Para el Tablero («Lo que sigue» de la ficha y «Pedir los PDF» de la Planilla): los expedientes que están en el disco de
   * SIPO, por lo listado o por lo mirado, sin volver a mirar nada. canon → { mirado, res }: res, la página de la resolución
   * encontrada en el expediente entero (desde 1; la primera, en el orden de las rutas), o null. Se arma una vez por cambio
   * de lo mirado o de lo listado. null sin la llave del disco.
   */
  async function enDiscoDe() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return null;
    return memoDisco('enDisco', () => {
      const S = window.PierriSIA, PD = window.PierriDisco, out = new Map(), porExp = new Map();
      for (const u of unidadesListadas() || []) {
        const ruta = String(u.ruta || '').replace(/\\/g, '/');
        const e = u.carpeta ? PD.expedienteDeRuta(S, ruta + '/x') : (PD.expedienteDeNombre(S, ruta.split('/').pop()) || PD.expedienteDeRuta(S, ruta));
        if (e && !out.has(e)) out.set(e, { mirado: false, res: null });
      }
      for (const r of DISCO.registros.values()) if (r && r.estado === 'ok' && r.expediente) { const l = porExp.get(r.expediente); if (l) l.push(r); else porExp.set(r.expediente, [r]); }
      for (const [e, regs] of porExp) {
        regs.sort((a, b) => ordenRutas(a.ruta, b.ruta));
        let desde = 0, res = null;
        for (const r of regs) { if (res == null && r.resolucion && Number.isInteger(r.resolucion.desde)) res = desde + r.resolucion.desde + 1; desde += r.paginas || 0; }
        out.set(e, { mirado: true, res });
      }
      return out;
    });
  }
  /**
   * Para el Tablero: los expedientes de lo mirado cuyo último acto con contenido es un emplazamiento bajo apercibimiento de
   * archivo, sin nada después (PierriDisco.emplazadosDe, de lo guardado: no vuelve a mirar el disco). [{ expediente, ruta,
   * pagina, global }]; [] sin nada mirado; null sin la llave del disco. La cuenta se guarda mientras lo mirado no cambie.
   */
  const EMPLAZADOS = { firma: null, lista: null, recuerdo: new Map(), calculando: null };
  // (Lo vuelto a mirar con las reglas nuevas no cambia la firma de la base: se cuentan las de cada versión.)
  const firmaEmplazados = () => firmaBaseDisco() + ':' + memoDisco('reglasNuevas', () => { let n = 0; for (const r of DISCO.registros.values()) if (r.v === window.PierriDisco.VERSION_REGLAS) n++; return n; });
  /**
   * La cuenta, de a partes de 2.000 expedientes con una pausa entre una y otra: la primera vez, con 35.007, son segundos y
   * la página no se traba. Lo decidido de cada expediente queda en el recuerdo: después solo se decide lo que cambió, y la
   * lista final (en el orden de siempre) sale de una pasada sobre todo, con todo ya decidido.
   */
  async function calcularEmplazados() {
    const PD = window.PierriDisco, firma = firmaEmplazados(), porExp = new Map();
    for (const r of DISCO.registros.values()) if (r && r.expediente) { const l = porExp.get(r.expediente); if (l) l.push(r); else porExp.set(r.expediente, [r]); }
    let parte = [], n = 0;
    for (const l of porExp.values()) {
      for (const r of l) parte.push(r);
      if (++n % 2000 === 0) { PD.emplazadosDe(parte, EMPLAZADOS.recuerdo); parte = []; await new Promise(ok => setTimeout(ok, 0)); }
    }
    Object.assign(EMPLAZADOS, { firma, lista: PD.emplazadosDe([...DISCO.registros.values()], EMPLAZADOS.recuerdo) });
  }
  async function emplazadosDe() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return null;
    // Si lo mirado cambió mientras se contaba, se cuenta de nuevo (con el recuerdo, solo lo nuevo).
    for (let k = 0; k < 3 && EMPLAZADOS.firma !== firmaEmplazados(); k++) {
      if (!EMPLAZADOS.calculando) EMPLAZADOS.calculando = calcularEmplazados().finally(() => { EMPLAZADOS.calculando = null; });
      await EMPLAZADOS.calculando;
    }
    return structuredClone(EMPLAZADOS.lista);
  }
  /**
   * Para la ficha del Tablero: de cada expediente de lo mirado, el dominio de su resolución leída entera por texto
   * (disco-8; PierriDisco.dominiosDe, de lo guardado: no vuelve a mirar el disco): las matrículas, las cuentas, el titular
   * registral y la afectación, con la página. [] sin nada; null sin la llave del disco. Lleva el titular registral: el
   * Tablero lo tiene solo en la memoria de la página (nunca en el respaldo).
   */
  const DOMINIOS = { firma: null, lista: null };
  async function dominiosDe() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return null;
    const firma = firmaBaseDisco() + ':' + cuantosConDominio();
    if (DOMINIOS.firma !== firma) Object.assign(DOMINIOS, { firma, lista: window.PierriDisco.dominiosDe([...DISCO.registros.values()]) });
    return structuredClone(DOMINIOS.lista);
  }
  /** Cuántos registros tienen el dominio leído (disco-8, o completado después): cambia el punto 18 y lo que ve la ficha. */
  function cuantosConDominio() {
    let n = 0;
    for (const r of DISCO.registros.values()) if (r.resolucion && r.resolucion.dominio !== undefined) n++;
    return n;
  }
  /** «Ver la página» desde la ficha: la página n (desde 0) del registro del disco con esa ruta. */
  async function paginaDocumento(ruta, n, o) {
    exigir('administrar');
    const reg = DISCO.registros.get(ruta);
    if (!reg) throw new Error(NO_ESTA_EXP);
    n = Number(n);
    if (!Number.isInteger(n) || n < 0 || n >= (reg.paginas || 0)) throw new Error(`Ese archivo tiene ${miles(reg.paginas || 0)} páginas.`);
    try { return Object.assign(await leerPagina(reg, n, o), { pagina: n + 1, total: reg.paginas }); }
    catch (e) {
      if (ERRORES_PERMISO.includes(e.name)) throw new Error('Chrome no da permiso para leer la carpeta: tocá «Ver la página» de nuevo y elegí «Permitir».');
      if (e.plazo) throw Object.assign(new Error(DISCO_TARDO), { plazo: true });
      if (ERRORES_LECTURA.includes(e.name)) throw new Error('No se pudo leer del disco: ¿está conectado? Conectalo y volvé a tocar «Ver la página».');
      throw e;
    }
  }

  // ── El piloto de la lectura con IA (pierri_piloto.js; docs/DISENO_embudo_disco.md §7) ──
  /*
   * Unos 50 expedientes, fijos, para medir el costo real y el acierto antes de largar la corrida entera. Solo las tres
   * clases de páginas que autorizaron por escrito la UEST y la EGG (informado el 14/12/2026): la resolución (sus páginas
   * o la ventana final), la declaración jurada (las primeras 6 páginas con contenido, del borde y de los sin fecha) y las
   * páginas sin texto útil del resto del expediente (hasta 12). Cada página se lee del disco en esta computadora, se dibuja
   * con pdf.js y va como JPEG, al tope de tokens del diseño; nada más sale de acá.
   *
   * No pagar dos veces: antes de mandar, el pedido se anota «enviado» (cifrado con la LLD, en el ajuste «piloto» de
   * «pierri_disco»); al volver, lo leído se anota antes que cualquier otra cosa. Lo enviado sin respuesta se manda una sola
   * vez más. Del ajuste, al sistema (rama «disco», en el índice), juntado pedido por pedido. Se guarda solo lo que sirve
   * para medir: las fechas, la página y el tipo, los tokens y lo que cobró la API (usage); nunca un nombre, un documento
   * ni texto de las páginas. No cambia ningún resultado.
   *
   * Dos topes que no se pasan aunque algo falle: en dólares (lo cobrado más lo más que puede costar el pedido que sigue) y
   * en pedidos cobrados. 429 y 529: se espera y se vuelve a probar, sin anotar otro envío. Sin crédito, sin límite de
   * gasto o con la clave mala: se pausa y se dice por qué.
   */
  const PIL = { corrida: null, mensaje: '', error: '', plan: null, planFirma: null, calculando: null, cadena: Promise.resolve() };
  const API_MENSAJES = 'https://api.anthropic.com/v1/messages';
  const SIN_CLAVE_PILOTO = 'Falta la clave de API de Anthropic: cargala en Configuración («Clave de API de Anthropic»).';
  const pilotoPrueba = () => window.__pilotoPrueba || {};   // las pruebas achican el tope y las esperas; el sitio no lo define
  const topePiloto = () => (pilotoPrueba().tope > 0 ? pilotoPrueba().tope : window.PierriPiloto.TOPE_USD);
  const depsPiloto = () => ({ D: window.PierriDisco, Dc: window.PierriDocumentos, P: window.PierriCore });
  const pedidosPiloto = () => { const x = DISCO.ajustes.piloto; return x && x.pedidos && typeof x.pedidos === 'object' ? x.pedidos : {}; };
  const usdTexto = n => 'US$ ' + (Number(n) || 0).toFixed(n > 0 && n < 0.1 ? 4 : 2).replace('.', ',');   // con Haiku 5.5, centavos de centavo
  const RANGO_PEDIDO = { pendiente: 0, enviado: 1, falla: 2, respondido: 3 };
  /** Los pedidos de dos lados: de cada uno, el más avanzado (respondido le gana a enviado) y, si empatan, el más reciente. */
  function juntarPiloto(a, b) {
    const out = { v: 1, pedidos: Object.assign({}, (a && a.pedidos) || {}) };
    for (const [id, x] of Object.entries((b && b.pedidos) || {})) {
      if (!x || typeof x !== 'object') continue;
      const y = out.pedidos[id], rx = RANGO_PEDIDO[x.estado] || 0, ry = y ? RANGO_PEDIDO[y.estado] || 0 : -1;
      if (!y || rx > ry || (rx === ry && masNuevo(x.en, y.en))) out.pedidos[id] = x;
    }
    return out;
  }
  const firmaPedidos = o => { const p = (o && o.pedidos) || {}; return JSON.stringify(Object.keys(p).sort().map(k => [k, p[k].estado, p[k].en])); };
  /** Lo que cambia la muestra de la revisión y el resumen: los pedidos y su estado. Vacío sin piloto (no cambia lo de antes). */
  function firmaPiloto() {
    const p = pedidosPiloto(), ks = Object.keys(p);
    return ks.length ? ':ia' + window.PierriDisco.fnv1a(firmaPedidos({ pedidos: p })).toString(36) : '';
  }
  const gastadoPiloto = () => Object.values(pedidosPiloto()).reduce((a, x) => a + (Number(x.usd) || 0), 0);
  const cobradosPiloto = () => Object.values(pedidosPiloto()).filter(x => x.uso).length;
  /** Una vez por pestaña, de a uno: anota un pedido sobre lo último guardado (por si otra pestaña o el sistema cambió algo). */
  function guardarPedido(id, x) {
    const p = PIL.cadena.then(async () => {
      let actual = DISCO.ajustes.piloto;
      try { const sobre = await txDisco('ajustes', 'readonly', st => st.get('piloto')); if (sobre) actual = await abrirSobreDisco('ajustes', 'piloto', sobre); }
      catch (e) { /* se suma a lo que hay en la memoria */ }
      const limpio = JSON.parse(JSON.stringify(Object.assign({ id, en: ahora() }, x)));
      await guardarAjuste('piloto', { v: 1, pedidos: Object.assign({}, (actual && actual.pedidos) || {}, { [id]: limpio }) });
    });
    PIL.cadena = p.catch(() => {});
    return p;
  }
  /** Lo que miden las instrucciones de cada clase, en tokens (aproximado: para estimar y para el tope). */
  function tokensInstrucciones(c) {
    const T = window.PierriTomos, i = (c && c.instrucciones) || {}, r = window.PierriDocumentos.pedidoResto();
    const t = x => Math.ceil(String(x || '').length / 2.5) + 20;   // con el tokenizador de Haiku 5.5, que cuenta más
    const ind = t(window.PierriPiloto.PEDIDO_INDICIOS), res = t(i.prompt_sistema) + t(i.prompt_usuario) + t(T.AGREGADO_VENTANA) + ind;
    return { res, control: res, ddjj: t(T.PEDIDO_DDJJ.sistema) + t(T.PEDIDO_DDJJ.usuario) + ind, resto: t(r.sistema) + t(r.usuario) + ind };
  }
  /** La muestra del piloto sobre lo mirado (la misma mientras no cambie lo mirado ni lo pagado). */
  async function muestraPilotoAhora(s) {
    const pagados = Object.entries(pedidosPiloto()).filter(([, x]) => x.estado !== 'pendiente').map(([id]) => id);
    const firma = firmaPlanPiloto(pagados);
    if (PIL.plan && PIL.planFirma === firma) return PIL.plan;
    let planilla = null;
    try { planilla = await planillaDisco(s); } catch (e) { planilla = null; }
    const m = window.PierriPiloto.muestraPiloto(registrosDelDisco(), { planilla, listado: DISCO.ajustes.listado || null, documentos: documentosAlDia(), cupos: pilotoPrueba().cupos },
      pagados, depsPiloto());
    PIL.plan = m; PIL.planFirma = firma; PIL.planBase = firmaBaseDisco() + (hayPlanilla() ? ':pl' : '');
    return m;
  }
  /**
   * Lo que cambia la muestra: lo mirado, la planilla y lo pagado que todavía no está en ella (lo pagado va primero; si ya
   * está, la muestra es la misma). Así, mientras se lee, no se vuelve a armar con cada pedido.
   */
  function firmaPlanPiloto(pagados) {
    const base = firmaBaseDisco() + (hayPlanilla() ? ':pl' : '');
    const en = PIL.plan && PIL.planBase === base ? new Set(PIL.plan.items.map(it => it.id)) : null;
    const fuera = (pagados || Object.entries(pedidosPiloto()).filter(([, x]) => x.estado !== 'pendiente').map(([id]) => id)).filter(id => !en || !en.has(id)).sort();
    if (!fuera.length && en) return PIL.planFirma;
    return base + ':' + window.PierriDisco.fnv1a(fuera.join('|')).toString(36);
  }
  /** El informe del piloto, con el criterio configurado (para comparar el resultado en las de control). */
  function informePilotoAhora(m) {
    const P = window.PierriCore, cfg = cfgDe(CACHE || {});
    const ladoDe = f => { const e = P.evaluarElegibilidad(P.parseFecha(f), cfg).estado; return e === 'SIN_DATO' ? null : e; };
    const total = (unidadesListadas() || []).length;
    return window.PierriPiloto.informePiloto(m.items, pedidosPiloto(), { modelo: window.PierriPiloto.MODELO_PILOTO, ladoDe, elegibles: m.elegibles, paginasResto: m.paginasResto,
      escala: total > m.expedientes ? total / Math.max(1, m.expedientes) : 1 });
  }
  /** Los casos del grupo J de «Revisar a ojo» (vacío sin nada leído con IA). */
  async function casosPiloto(s) {
    if (!Object.keys(pedidosPiloto()).length) return [];
    const m = await muestraPilotoAhora(s);
    return window.PierriPiloto.casosJ(m.items, pedidosPiloto(), depsPiloto(), respuestasRevision());
  }
  /** Los renglones del punto 17 del resumen (vacío sin nada mandado). */
  async function lineasPiloto(s) {
    const p = pedidosPiloto();
    if (!Object.values(p).some(x => x.estado !== 'pendiente')) return [];
    const m = await muestraPilotoAhora(s);
    const revisadas = Object.keys(respuestasRevision()).some(k => k.startsWith('J|'));
    return window.PierriPiloto.lineasInforme(informePilotoAhora(m), { revisadas });
  }
  /** Para el panel: cuánto del piloto se leyó, lo gastado, el tope y el informe (solo cifras). */
  function fotoPiloto() {
    const PP = window.PierriPiloto;
    if (!PP || !SESION) return null;
    // La muestra se calcula aparte (lee lo mirado entero): con la base quieta o leyendo el piloto, no mientras se mira.
    const firma = firmaPlanPiloto();
    if (PIL.planFirma !== firma && !PIL.calculando && DISCO.db && DISCO.registros.size && !(DISCO.corrida || DISCO.estado === 'listando')
      && CACHE && CACHE.dek === SESION.dek && puede(SESION, 'administrar')) {
      PIL.calculando = muestraPilotoAhora(SESION).catch(() => null).finally(() => { PIL.calculando = null; avisarDisco(true); });
    }
    const m = PIL.plan, P = pedidosPiloto(), k = PIL.corrida, hecho = x => !!x && (x.estado === 'respondido' || x.estado === 'falla');
    let hechos = 0, pedHechos = 0, pedTotal = 0;
    const por = {};
    // Un expediente está leído cuando lo están todos sus pedidos (los de control, también con Sonnet 5.5).
    if (m) for (const it of m.items) {
      const c = por[it.clase] || (por[it.clase] = { expedientes: 0, paginas: 0, hechos: 0 });
      c.expedientes++; c.paginas += it.enviar.length;
      const ids = [it.id].concat(it.clase === 'control' ? [it.id + PP.SUFIJO_COMPARA] : []);
      pedTotal += ids.length; pedHechos += ids.filter(id => hecho(P[id])).length;
      if (ids.every(id => hecho(P[id]))) { hechos++; c.hechos++; }
    }
    const mandado = Object.values(P).some(x => x.estado !== 'pendiente');
    return { listo: !!m, expedientes: m ? m.items.length : null, paginas: m ? m.items.reduce((a, it) => a + it.enviar.length, 0) : null, hechos, por,
      pedidos: { hechos: pedHechos, total: pedTotal },
      gastado: gastadoPiloto(), tope: topePiloto(), corriendo: !!k, pausando: !!(k && k.parar), mensaje: PIL.mensaje, error: PIL.error,
      conClave: !!SESION.claveApi, informe: m && mandado ? PP.lineasInforme(informePilotoAhora(m)).map(l => l.replace(/^- /, '')) : null };
  }
  /** Lo que el Tablero muestra en el diálogo antes de mandar: expedientes, páginas por clase, el costo estimado y el tope. */
  async function planPiloto() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false)) || !DISCO.registros.size) throw new Error('Primero mirá el disco (los pasos 1 a 3).');
    const c = await cacheDatos(s), m = await muestraPilotoAhora(s), modelo = window.PierriPiloto.MODELO_PILOTO;
    const e = window.PierriPiloto.estimarPiloto(m.items, modelo, tokensInstrucciones(c), pedidosPiloto());
    return Object.assign(e, { conClave: !!s.claveApi, conInstrucciones: !!(c.instrucciones && c.instrucciones.prompt_sistema), gastado: gastadoPiloto(),
      tope: topePiloto(), elegibles: m.elegibles, nombres: window.PierriPiloto.NOMBRE_CLASE });
  }
  /**
   * «Leer el piloto»: lee lo que falta de la muestra, de a un pedido. Necesita la clave de API, las instrucciones de la IA y
   * el disco en esta computadora. Vuelve apenas arranca; lo demás se ve en el panel.
   */
  async function correrPiloto() {
    const s = exigir('administrar');
    if (PIL.corrida) throw new Error('El piloto ya está leyendo.');
    if (discoTrabajando()) throw new Error('Hay una corrida del disco en marcha: pausala antes.');
    if (!s.claveApi) throw new Error(SIN_CLAVE_PILOTO);
    // El permiso primero: Chrome solo lo pide con el clic recién hecho.
    const handle = DISCO.fuente ? DISCO.fuente.handle : DISCO.handle;
    if (handle && !(await permisoDeLectura(handle))) throw new Error('Chrome no dio permiso para leer la carpeta. Tocá «Leer» de nuevo y elegí «Permitir».');
    if (!(await asegurarBaseDisco(s, false)) || !DISCO.registros.size) throw new Error('Primero mirá el disco (los pasos 1 a 3).');
    const c = await cacheDatos(s);
    if (!c.instrucciones || !c.instrucciones.prompt_sistema) throw new Error('Faltan las instrucciones de la IA: cargalas una vez en Configuración.');
    const modelo = window.PierriPiloto.MODELO_PILOTO;
    if (!window.PierriPiloto.precioDe(modelo) || !window.PierriPiloto.precioDe(window.PierriPiloto.MODELO_COMPARA)) throw new Error('El modelo elegido no tiene precio en el sistema: sin poder calcular el gasto, el piloto no arranca.');
    const soltar = await tomarCandado();
    let arrancada = false;
    try {
      await alDiaDisco();
      try { await fuenteParaVer(); }
      catch (e) { throw new Error(String(e.message).replace(/«Ver la página»/g, '«Leer el piloto»')); }
      const m = await muestraPilotoAhora(s), P = pedidosPiloto();
      // Lo enviado dos veces sin respuesta no se vuelve a mandar: queda como falla (sin respuesta).
      // Los pedidos: cada expediente con Haiku 5.5 y, los de control, enseguida también con Sonnet 5.5 (pedidosDe).
      const todos = window.PierriPiloto.pedidosDe(m.items, modelo);
      for (const it of todos) { const x = P[it.id]; if (x && x.estado === 'enviado' && (x.intentos || 0) >= 2) await guardarPedido(it.id, Object.assign({}, x, { estado: 'falla', falla: 'sin_respuesta' })); }
      const P2 = pedidosPiloto();
      const cola = todos.filter(it => { const x = P2[it.id]; return !x || x.estado === 'pendiente' || x.estado === 'enviado'; });
      if (!cola.length) { PIL.mensaje = 'El piloto ya está leído entero: el informe está abajo.'; PIL.error = ''; avisarDisco(true); return fotoDisco(); }
      const k = { cola, parar: false, soltar, s, c, modelo, inst: tokensInstrucciones(c) };
      PIL.corrida = k; PIL.mensaje = ''; PIL.error = '';
      arrancada = true;
      pedirWakeLock();
      k.promesa = buclePiloto(k);
      avisarDisco(true);
      return fotoDisco();
    } finally { if (!arrancada) soltar(); }
  }
  function pausarPiloto() {
    if (PIL.corrida) { PIL.corrida.parar = true; PIL.mensaje = 'Pausando: termina el pedido que está en curso.'; }
    avisarDisco(true);
    return fotoDisco();
  }
  async function buclePiloto(k) {
    const PP = window.PierriPiloto;
    let terminado = true;
    try {
      for (const it of k.cola) {
        if (k.parar) { terminado = false; PIL.mensaje = 'En pausa: tocá «Seguir» para leer lo que falta.'; break; }
        const previo = pedidosPiloto()[it.id];
        if (previo && (previo.estado === 'respondido' || previo.estado === 'falla')) continue;
        // Los topes, antes de mandar: lo cobrado más lo más que puede costar este pedido.
        const gastado = gastadoPiloto(), max = PP.costoMaximo(it, it.modelo, k.inst);
        if (gastado + max > topePiloto()) { terminado = false; PIL.error = `Se llegó al tope del piloto (${usdTexto(topePiloto())}; gastado: ${usdTexto(gastado)}): no se manda nada más.`; break; }
        if (cobradosPiloto() >= PP.TOPE_PEDIDOS) { terminado = false; PIL.error = `Se llegó al tope de pedidos del piloto (${miles(PP.TOPE_PEDIDOS)}): no se manda nada más.`; break; }
        let imagenes;
        // El mismo expediente con el otro modelo, enseguida: las mismas imágenes, sin volver a leer el disco.
        try { imagenes = k.ultimas && k.ultimas.clave === it.clave && k.ultimas.enviar === it.enviar.join() ? k.ultimas.imagenes : await imagenesPiloto(it); }
        catch (e) { terminado = false; PIL.error = 'Se pausó: ' + String(e.message).replace(/«Ver la página»/g, '«Seguir»'); break; }
        // Antes de mandar se anota: si se corta, se sabe que pudo haberse cobrado (se manda una sola vez más).
        const intentos = ((previo && previo.intentos) || 0) + 1, t0 = performance.now();
        k.ultimas = { clave: it.clave, enviar: it.enviar.join(), imagenes };
        const base = { clase: it.clase, expediente: it.expediente, clave: it.clave, paginas: it.enviar, modelo: it.modelo, intentos, v: PP.VERSION_PILOTO, compara: !!it.compara,
          esfuerzo: PP.ESFUERZO_PILOTO, pensamiento: PP.pensamientoDe(it) };
        await guardarPedido(it.id, Object.assign({ estado: 'enviado' }, base));
        let data;
        try { data = await llamarPiloto(cuerpoPiloto(it, imagenes, k), k); }
        catch (e) {
          imagenes = null;
          // El rechazo de esas páginas no se cobra y no tiene arreglo: queda como falla. Lo demás (clave, crédito, límite de
          // gasto, Anthropic saturado) tampoco se cobró: el pedido vuelve a quedar sin mandar, y se pausa con el motivo.
          if (e.documento) { await guardarPedido(it.id, Object.assign({ estado: 'falla', falla: 'rechazada', usd: 0 }, base)); avisarDisco(true); continue; }
          if (e.noCobrado) await guardarPedido(it.id, Object.assign({ estado: 'pendiente' }, base, { intentos: intentos - 1 }));
          terminado = false; PIL.error = e.texto || e.message;
          break;
        }
        imagenes = null;
        const x = PP.interpretar(it.clase, data, it, depsPiloto()), u = data.usage || {};
        const uso = { input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0, cache_read_input_tokens: u.cache_read_input_tokens || 0, cache_creation_input_tokens: u.cache_creation_input_tokens || 0 };
        await guardarPedido(it.id, Object.assign({}, base, { estado: x.falla ? 'falla' : 'respondido', falla: x.falla || undefined, lectura: x.lectura || null, util: !!x.util,
          uso, usd: PP.costoDeUso(uso, data.model && PP.precioDe(data.model) ? data.model : it.modelo), stop: data.stop_reason || null, ms: Math.round(performance.now() - t0) }));
        avisarDisco(true);
      }
      if (terminado && !k.parar) PIL.mensaje = 'Terminó el piloto: el informe está abajo y en el resumen para el chat (punto 17).';
      else if (k.parar && !PIL.error) PIL.mensaje = 'En pausa: tocá «Seguir» para leer lo que falta.';
    } catch (e) { PIL.error = 'El piloto se detuvo: ' + e.message; }
    finally {
      PIL.corrida = null;
      try { await PIL.cadena; } catch (e) { /* ya avisado */ }
      k.soltar(); soltarWakeLock();
      sincronizar();
      avisarDisco(true);
    }
  }
  /** El pedido de cada clase: las imágenes, las instrucciones que le tocan y el máximo de la respuesta. */
  function cuerpoPiloto(it, imagenes, k) {
    const T = window.PierriTomos, PP = window.PierriPiloto, max = PP.MAX_TOKENS[it.clase];
    // En las tres clases, al final, los indicios por requisito (PEDIDO_INDICIOS): sin decidir nada.
    const op = { esfuerzo: PP.ESFUERZO_PILOTO, pensamiento: PP.pensamientoDe(it) }, ind = '\n\n' + PP.PEDIDO_INDICIOS;
    if (it.clase === 'res' || it.clase === 'control') {
      const i = k.c.instrucciones;
      return T.cuerpoImagenes(imagenes, it.modelo, i.prompt_sistema, i.prompt_usuario + '\n\n' + T.AGREGADO_VENTANA + ind, max, op);
    }
    if (it.clase === 'ddjj') return T.cuerpoImagenes(imagenes, it.modelo, T.PEDIDO_DDJJ.sistema, T.PEDIDO_DDJJ.usuario + ind, max, op);
    const r = window.PierriDocumentos.pedidoResto();
    return T.cuerpoImagenes(imagenes, it.modelo, r.sistema, r.usuario + ind, max, op);
  }
  /**
   * Las páginas del item, leídas del disco en esta computadora y dibujadas con pdf.js como JPEG, al tope de tokens del
   * diseño (escalaImagen). Solo las de `enviar`: nada más del expediente.
   */
  async function imagenesPiloto(it) {
    const lib = await pdfjs(), PP = window.PierriPiloto, out = [];
    let doc = null, clave = null;
    try {
      for (const n of it.enviar) {
        let k = 0, j = n;
        while (k < it.rutas.length - 1 && j >= it.paginas[k]) { j -= it.paginas[k]; k++; }
        const reg = DISCO.registros.get(it.rutas[k]);
        if (!reg) throw new Error(NO_ESTA_EXP);
        const r = await leerPagina(reg, j, { tengo: clave });
        if (r.bytes) {
          if (doc) { try { await doc.destroy(); } catch (e) { /* ya cerrado */ } doc = null; }
          doc = await lib.getDocument({ data: r.bytes, isEvalSupported: false, verbosity: 0 }).promise; clave = r.clave;
        }
        const pg = await doc.getPage(r.enArchivo);
        try {
          const v1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: PP.escalaImagen(v1.width, v1.height) });
          const cv = document.createElement('canvas'); cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
          await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
          const blob = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', PP.CALIDAD_JPEG));
          out.push(b64(new Uint8Array(await blob.arrayBuffer())));
          cv.width = 0; cv.height = 0;
        } finally { pg.cleanup(); }
      }
    } finally { if (doc) { try { await doc.destroy(); } catch (e) { /* ya cerrado */ } } }
    return out;
  }
  /**
   * El pedido a la API, con las esperas de 429 y 529 (respetando retry-after si la API lo deja leer) sin anotar otro envío.
   * Devuelve la respuesta; si no, tira con { texto, documento?, noCobrado? }.
   */
  async function llamarPiloto(cuerpo, k) {
    const T = window.PierriTomos, esperas = pilotoPrueba().esperas || [2000, 5000, 10000, 20000, 40000, 60000];
    for (let i = 0; ; i++) {
      let resp;
      try { resp = await fetch(API_MENSAJES, { method: 'POST', headers: Object.assign({ 'content-type': 'application/json' }, ENCABEZADOS_API(k.s.claveApi)), body: JSON.stringify(cuerpo) }); }
      catch (e) { throw Object.assign(new Error('no hay conexión a internet'), { texto: 'Se pausó: no hay conexión a internet. Tocá «Seguir» cuando vuelva (lo que quedó a medio mandar se manda una sola vez más).' }); }
      if (resp.ok) {
        try { return await resp.json(); }
        catch (e) { return { content: [], stop_reason: null, usage: null }; }   // contestó sin un JSON: cuenta como respuesta inválida
      }
      const m = T.motivoModelo(new Error('la API respondió ' + resp.status + ': ' + (await resp.text().catch(() => '')).slice(0, 400)));
      if (m.grave) throw Object.assign(new Error(m.texto), { noCobrado: true, texto: `Se pausó: ${m.texto}. Revisalo en la consola de Anthropic (o la clave, en Configuración) y tocá «Seguir».` });
      const saturada = resp.status === 429 || resp.status === 529 || resp.status >= 500;
      if (saturada && i < esperas.length && !k.parar) {
        const ra = Number(resp.headers.get('retry-after')), ms = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : esperas[i];
        const E = k.estado || PIL;   // el piloto o la lectura de las resoluciones: el mensaje va a su caja
        E.mensaje = `${m.texto.replace(/; .*$/, '')}: se espera ${Math.max(1, Math.round(ms / 1000))} s y se vuelve a probar (sin pagar dos veces).`; avisarDisco(true);
        await dormir(ms);
        E.mensaje = '';
        continue;
      }
      if (saturada) throw Object.assign(new Error(m.texto), { noCobrado: true, texto: `Se pausó: ${m.texto.replace(/; .*$/, '')}. Tocá «Seguir» en unos minutos.` });
      if (m.documento) throw Object.assign(new Error(m.texto), { documento: true, texto: 'la API rechazó esas páginas' });
      throw Object.assign(new Error(m.texto), { noCobrado: true, texto: 'Se pausó: ' + m.texto + '.' });
    }
  }
  /** Para la ficha (pestaña Índice): lo leído con IA en el piloto de un expediente, con su página. Sin controlar. */
  function iaDeExpediente(canon) {
    const D = window.PierriDocumentos, PP = window.PierriPiloto, out = [];
    for (const x of Object.values(pedidosPiloto())) {
      if (!x || x.expediente !== canon || x.estado !== 'respondido' || !x.lectura) continue;
      const L = x.lectura, primera = (x.paginas || [])[0], de = x.compara ? ' (Sonnet 5.5, para comparar)' : '';
      // Los indicios por requisito de cada página (sin decidir nada), uno por renglón de página.
      const porPagina = new Map();
      for (const y of L.indicios || []) { if (!porPagina.has(y.pagina)) porPagina.set(y.pagina, []); porPagina.get(y.pagina).push(y); }
      // indicios: lo mismo, como dato (la pestaña Requisitos); compara: la lectura de Sonnet, que es solo para comparar.
      for (const [pagina, ys] of porPagina) out.push({ clase: x.clase, pagina, indicio: true, compara: !!x.compara,
        indicios: ys.map(y => Object.assign({ requisito: y.requisito, sentido: y.sentido }, y.fecha ? { fecha: y.fecha } : {})),
        texto: `Indicios${de}: ` + ys.map(y => `${(PP.REQUISITO[y.requisito] || {}).nombre || y.requisito} (${PP.SENTIDOS[y.sentido] || y.sentido}${y.fecha ? ', ' + String(y.fecha).split('-').reverse().join('/') : ''})`).join(' · ') });
      if (!x.util) continue;
      if (x.clase === 'res' || x.clase === 'control') out.push({ clase: x.clase, pagina: L.pagina != null ? L.pagina : primera, texto: `Resolución${de}: posesión desde ${L.mostrar}` });
      else if (x.clase === 'ddjj') out.push({ clase: x.clase, pagina: L.pagina != null ? L.pagina : primera, texto: `Declaración jurada: dice poseer desde ${L.mostrar}` });
      else for (const y of (L.paginas || []).slice(0, 12)) {
        if (y.t === 'NO_IDENTIFICADO' && !y.f.length) continue;
        const f = y.f[0], fe = f ? (f[1] === 'A' ? f[0].slice(0, 4) : f[1] === 'M' ? f[0].slice(5, 7) + '/' + f[0].slice(0, 4) : f[0].split('-').reverse().join('/')) : '';
        out.push({ clase: x.clase, pagina: y.pagina, texto: D.nombreTipo(y.t) + (fe ? ', ' + fe + (D.ROLES[f[2]] ? ' (' + D.ROLES[f[2]] + ')' : '') : '') });
      }
    }
    return out.sort((a, b) => a.pagina - b.pagina);
  }

  // ── La lectura con IA de las resoluciones encontradas en el disco (pierri_piloto.js, «La lectura con IA de las resoluciones») ──
  /*
   * Balta, 21/12/2026. Dos colas sobre lo mirado: «lee», las resoluciones ubicadas que el texto no leyó enteras (las que fijan
   * la posesión o cuyo tipo no se sabe), y «ctl», la doble lectura de las leídas enteras por texto con la fecha. Solo las
   * páginas de la resolución ubicada (clase 1 de la autorización), leídas del disco en esta computadora y dibujadas como
   * JPEG al tope de tokens, como el piloto. Haiku 5.5, esfuerzo bajo, sin pensamiento, las instrucciones de datos/modelo.enc
   * con AGREGADO_UBICADA.
   *
   * Como el piloto: cada pedido se anota «enviado» antes de mandarlo y lo leído antes que nada (el ajuste «iadisco» de
   * «pierri_disco», cifrado con la LLD, y en el índice de la rama «disco», juntado pedido por pedido); lo enviado sin respuesta
   * se manda una sola vez más; lo respondido no se vuelve a pagar. Tope duro de US$ 15 (lo cobrado, más lo más que pueden
   * costar los pedidos en vuelo y el que sigue). Pocos pedidos a la vez (PARALELO_IAD). 429 y 529 esperan; sin crédito,
   * límite de gasto o clave mala, pausa con el motivo.
   *
   * Lo leído da el resultado para todos: va en datos/disco_resultados.enc (resultadosParaPublicar), con «ia: 1» lo leído con
   * IA y «c» el control de la doble lectura.
   */
  const IAD = { corrida: null, mensaje: '', error: '', cadena: Promise.resolve(), proxima: null, pub: null, firmaDe: undefined, firmaV: '' };
  const iadPrueba = () => window.__iaDiscoPrueba || {};   // las pruebas achican el tope y lo que va a la vez; el sitio no lo define
  const topeIAD = () => (iadPrueba().tope > 0 ? iadPrueba().tope : window.PierriPiloto.TOPE_USD_IAD);
  const pedidosIAD = () => { const x = DISCO.ajustes.iadisco; return x && x.pedidos && typeof x.pedidos === 'object' ? x.pedidos : {}; };
  const gastadoIAD = () => Object.values(pedidosIAD()).reduce((a, x) => a + (Number(x.usd) || 0), 0);
  const hechoIAD = x => !!x && (x.estado === 'respondido' || x.estado === 'falla');
  /** Lo que cambia el resumen: los pedidos y su estado (vacío sin nada). Una vez por cambio del ajuste (son miles). */
  function firmaIAD() {
    const a = DISCO.ajustes.iadisco;
    if (IAD.firmaDe !== a) {
      const p = pedidosIAD();
      IAD.firmaDe = a; IAD.firmaV = Object.keys(p).length ? ':iad' + window.PierriDisco.fnv1a(firmaPedidos({ pedidos: p })).toString(36) : '';
    }
    return IAD.firmaV;
  }
  /** Las dos colas sobre todo lo mirado (las mismas resoluciones que resultadosLeidos). Una vez por cambio de lo mirado. */
  const colaIAD = () => memoDisco('colaIAD', () => window.PierriPiloto.colaIADisco([...DISCO.registros.values()], depsPiloto()));
  /**
   * Anota un pedido: en la memoria enseguida, y en IndexedDB (cifrado) en la escritura que sigue. Con varios pedidos a la
   * vez, las anotaciones que llegan mientras se escribe van juntas en la próxima escritura. Devuelve cuando quedó escrito.
   */
  function guardarPedidoIAD(id, x) {
    const limpio = JSON.parse(JSON.stringify(Object.assign({ en: ahora() }, x)));
    DISCO.ajustes.iadisco = { v: 1, pedidos: Object.assign({}, pedidosIAD(), { [id]: limpio }) };
    if (!IAD.proxima) {
      IAD.proxima = IAD.cadena.then(() => { IAD.proxima = null; return guardarAjuste('iadisco', DISCO.ajustes.iadisco); });
      IAD.cadena = IAD.proxima.catch(() => {});
    }
    return IAD.proxima;
  }
  /** El lado del corte de una fecha con el criterio configurado (para la doble lectura), o null. */
  function ladoCriterio() {
    const P = window.PierriCore, cfg = cfgDe(CACHE || {});
    return f => { const e = P.evaluarElegibilidad(P.parseFecha(f), cfg).estado; return e === 'SIN_DATO' ? null : e; };
  }
  /** De lo que ve el Tablero (la última vista): cuántos dan el resultado con lo leído con IA y cuántos cambiaron de lado. */
  function cifrasIADVista() {
    if (!VISTA || !Array.isArray(VISTA.disco)) return { pasaron: null, cambian: null };
    let pasaron = 0, cambian = 0;
    for (const r of VISTA.disco) if (r.disco && r.disco.ia) { pasaron++; if (r.planilla_estimaba && r.planilla_estimaba.coincide === false) cambian++; }
    return { pasaron, cambian };
  }
  function informeIADAhora() {
    return window.PierriPiloto.informeIADisco(colaIAD(), pedidosIAD(), Object.assign({ ladoDe: ladoCriterio(), modelo: window.PierriPiloto.MODELO_PILOTO }, cifrasIADVista()));
  }
  /** Los renglones del punto 19 del resumen (vacío sin nada mandado). */
  function lineasIAD() {
    if (!Object.values(pedidosIAD()).some(x => x.estado !== 'pendiente')) return [];
    return window.PierriPiloto.lineasIADisco(informeIADAhora());
  }
  /** Para el panel: cuánto se leyó de cada cola, lo gastado contra el tope, los desacuerdos y el informe (solo cifras). */
  function fotoIAD() {
    const PP = window.PierriPiloto;
    if (!PP || !SESION || !DISCO.registros.size || DISCO.corrida || DISCO.estado === 'listando') return PP && SESION ? { listo: false } : null;
    const items = colaIAD(), P = pedidosIAD(), k = IAD.corrida, ladoDe = ladoCriterio();
    const c = { lee: { total: 0, hechos: 0 }, ctl: { total: 0, hechos: 0 } };
    let desacuerdos = 0, conFecha = 0;
    for (const it of items) {
      const x = P[it.id], z = c[it.tipo]; z.total++;
      if (!hechoIAD(x)) continue;
      z.hechos++;
      const f = x.estado === 'respondido' && x.lectura ? x.lectura.f : null;
      if (it.tipo === 'lee' && f) conFecha++;
      if (it.tipo === 'ctl' && f && !PP.coincideIAD(it.textoFecha, f, ladoDe)) desacuerdos++;
    }
    const total = c.lee.total + c.ctl.total, hechos = c.lee.hechos + c.ctl.hechos, mandado = Object.values(P).some(x => x.estado !== 'pendiente');
    return { listo: true, lee: c.lee, ctl: c.ctl, total, hechos, conFecha, desacuerdos, gastado: gastadoIAD(), tope: topeIAD(), corriendo: !!k, pausando: !!(k && k.parar),
      mensaje: IAD.mensaje, error: IAD.error, conClave: !!SESION.claveApi, informe: mandado ? PP.lineasIADisco(informeIADAhora()).map(l => l.replace(/^- /, '')) : null };
  }
  /** Lo que mide cada pedido de instrucciones, en tokens (aproximado: para estimar y para el tope). */
  function tokensInstruccionesIAD(c) {
    const i = (c && c.instrucciones) || {}, t = x => Math.ceil(String(x || '').length / 2.5) + 20;
    return t(i.prompt_sistema) + t(i.prompt_usuario) + t(window.PierriTomos.AGREGADO_UBICADA);
  }
  /** Lo que el Tablero muestra en el diálogo antes de mandar. */
  async function planIAD() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false)) || !DISCO.registros.size) throw new Error('Primero mirá el disco (los pasos 1 a 3).');
    const c = await cacheDatos(s), PP = window.PierriPiloto;
    const e = PP.estimarIADisco(colaIAD(), PP.MODELO_PILOTO, tokensInstruccionesIAD(c), pedidosIAD());
    return Object.assign(e, { conClave: !!s.claveApi, conInstrucciones: !!(c.instrucciones && c.instrucciones.prompt_sistema), gastado: gastadoIAD(), tope: topeIAD(), nombres: PP.NOMBRE_IAD });
  }
  async function correrIAD() {
    const s = exigir('administrar'), PP = window.PierriPiloto;
    if (IAD.corrida) throw new Error('Ya está leyendo.');
    if (discoTrabajando()) throw new Error('Hay otra corrida del disco en marcha: pausala antes.');
    if (!s.claveApi) throw new Error(SIN_CLAVE_PILOTO);
    const handle = DISCO.fuente ? DISCO.fuente.handle : DISCO.handle;
    if (handle && !(await permisoDeLectura(handle))) throw new Error('Chrome no dio permiso para leer la carpeta. Tocá «Leer» de nuevo y elegí «Permitir».');
    if (!(await asegurarBaseDisco(s, false)) || !DISCO.registros.size) throw new Error('Primero mirá el disco (los pasos 1 a 3).');
    const c = await cacheDatos(s);
    if (!c.instrucciones || !c.instrucciones.prompt_sistema) throw new Error('Faltan las instrucciones de la IA: cargalas una vez en Configuración.');
    if (!PP.precioDe(PP.MODELO_PILOTO)) throw new Error('El modelo no tiene precio en el sistema: sin poder calcular el gasto, no arranca.');
    const soltar = await tomarCandado();
    let arrancada = false;
    try {
      await alDiaDisco();
      try { await fuenteParaVer(); }
      catch (e) { throw new Error(String(e.message).replace(/«Ver la página»/g, '«Leer con IA»')); }
      const items = colaIAD(), P = pedidosIAD();
      // Lo enviado dos veces sin respuesta no se vuelve a mandar: queda como falla (sin respuesta).
      for (const it of items) { const x = P[it.id]; if (x && x.estado === 'enviado' && (x.intentos || 0) >= 2) guardarPedidoIAD(it.id, Object.assign({}, x, { estado: 'falla', falla: 'sin_respuesta' })); }
      await IAD.cadena;
      const P2 = pedidosIAD();
      const cola = items.filter(it => !hechoIAD(P2[it.id]));
      if (!cola.length) { IAD.mensaje = 'Ya está todo leído: el informe está abajo.'; IAD.error = ''; avisarDisco(true); return fotoDisco(); }
      const k = { cola, i: 0, parar: false, soltar, s, c, modelo: PP.MODELO_PILOTO, inst: tokensInstruccionesIAD(c), reservado: 0, estado: IAD };
      IAD.corrida = k; IAD.mensaje = ''; IAD.error = '';
      arrancada = true;
      pedirWakeLock();
      k.promesa = bucleIAD(k);
      avisarDisco(true);
      return fotoDisco();
    } finally { if (!arrancada) soltar(); }
  }
  function pausarIAD() {
    if (IAD.corrida) { IAD.corrida.parar = true; IAD.mensaje = 'Pausando: terminan los pedidos que están en curso.'; }
    avisarDisco(true);
    return fotoDisco();
  }
  /** Varios a la vez (PARALELO_IAD): cada uno toma el que sigue de la cola. Un motivo para parar detiene a todos. */
  async function bucleIAD(k) {
    const PP = window.PierriPiloto, n = Math.max(1, iadPrueba().paralelo || PP.PARALELO_IAD);
    let terminado = true;
    const parar = (msg) => { if (!k.parar) { k.parar = true; terminado = false; if (msg) IAD.error = msg; } };
    async function uno() {
      while (!k.parar && k.i < k.cola.length) {
        const it = k.cola[k.i++], previo = pedidosIAD()[it.id];
        if (hechoIAD(previo)) continue;
        // El tope, antes de mandar: lo cobrado, más lo más que pueden costar los que están en vuelo y este.
        const max = PP.costoMaximoIAD(it, k.modelo, k.inst), gastado = gastadoIAD();
        if (gastado + k.reservado + max > topeIAD()) { k.i--; parar(`Se llegó al tope (${usdTexto(topeIAD())}; gastado: ${usdTexto(gastado)}): no se manda nada más.`); break; }
        k.reservado += max;
        try {
          let imagenes;
          try { imagenes = await imagenesPiloto(it); }
          catch (e) { parar('Se pausó: ' + String(e.message).replace(/«Ver la página»/g, '«Seguir»')); break; }
          const intentos = ((previo && previo.intentos) || 0) + 1, t0 = performance.now();
          const base = { tipo: it.tipo, expediente: it.expediente, intentos, v: PP.VERSION_IAD };
          await guardarPedidoIAD(it.id, Object.assign({ estado: 'enviado' }, base));
          let data;
          try {
            const i = k.c.instrucciones, T = window.PierriTomos;
            data = await llamarPiloto(T.cuerpoImagenes(imagenes, k.modelo, i.prompt_sistema, i.prompt_usuario + '\n\n' + T.AGREGADO_UBICADA, PP.MAX_TOKENS_IAD,
              { esfuerzo: PP.ESFUERZO_PILOTO, pensamiento: PP.PENSAMIENTO_IAD }), k);
          } catch (e) {
            if (e.documento) { await guardarPedidoIAD(it.id, Object.assign({}, base, { estado: 'falla', falla: 'rechazada', usd: 0 })); avisarDisco(true); continue; }
            if (e.noCobrado) await guardarPedidoIAD(it.id, Object.assign({}, base, { estado: 'pendiente', intentos: intentos - 1 }));
            parar(e.texto || e.message);
            break;
          }
          imagenes = null;
          const x = PP.interpretarIADisco(data, it, depsPiloto()), u = data.usage || {};
          const uso = [u.input_tokens || 0, u.output_tokens || 0, u.cache_read_input_tokens || 0, u.cache_creation_input_tokens || 0];
          const usd = PP.costoDeUso({ input_tokens: uso[0], output_tokens: uso[1], cache_read_input_tokens: uso[2], cache_creation_input_tokens: uso[3] }, data.model && PP.precioDe(data.model) ? data.model : k.modelo);
          await guardarPedidoIAD(it.id, Object.assign({}, base, { estado: x.falla ? 'falla' : 'respondido', falla: x.falla || undefined, lectura: x.lectura || null, util: !!x.util,
            u: uso, usd, ms: Math.round(performance.now() - t0) }));
          avisarDisco();
        } finally { k.reservado -= max; }
      }
    }
    try {
      await Promise.all(Array.from({ length: n }, uno));
      if (k.parar && terminado) terminado = false;
      if (terminado) IAD.mensaje = 'Terminó: lo leído ya cuenta en el resultado, para todos; el informe, abajo.';
      else if (!IAD.error) IAD.mensaje = 'En pausa: tocá «Seguir» para leer lo que falta.';
      else IAD.mensaje = '';
    } catch (e) { IAD.error = 'Se detuvo: ' + e.message; }
    finally {
      IAD.corrida = null;
      try { await IAD.cadena; } catch (e) { /* ya avisado */ }
      k.soltar(); soltarWakeLock();
      sincronizar();
      avisarDisco(true);
    }
  }
  /**
   * Lo leído con IA, sumado a lo que se publica para todos: de «lee», la fecha de la IA (si el texto no da ya el resultado de
   * ese expediente), con «ia: 1»; de «ctl», el control («c»: la fecha de la IA, su precisión, su página y cuándo), solo si
   * la IA leyó una fecha (sin fecha no confirma ni contradice: queda como estaba, y el punto 19 la cuenta).
   */
  function conLoDeIA(base) {
    const ia = DISCO.ajustes.iadisco;
    if (!ia || !ia.pedidos || !Object.keys(ia.pedidos).length) return base;
    if (IAD.pub && IAD.pub.base === base && IAD.pub.ia === ia) return IAD.pub.v;
    const S = window.PierriSIA, exp = Object.assign({}, base.exp);
    for (const it of colaIAD()) {
      const x = ia.pedidos[it.id];
      if (!x || x.estado !== 'respondido' || !x.lectura || !x.lectura.f) continue;
      const e = S.canonExpediente(it.expediente), L = x.lectura; if (!e) continue;
      if (it.tipo === 'ctl') { if (exp[e]) exp[e] = Object.assign({}, exp[e], { c: { f: L.f, p: L.p || null, g: Number.isInteger(L.g) ? L.g : null, e: x.en || null } }); continue; }
      // Una fecha imposible (antes de 1900 o futura) es un error de lectura: no se publica (registroDelDisco tampoco la tomaría).
      if (exp[e] || L.f < '1900' || L.f > ahora().slice(0, 10)) continue;
      const r = Array.isArray(L.r) && L.r.length === 2 ? L.r : it.res, o = { f: L.f, p: L.p || 'fecha', o: L.o || 'fecha_inicio_declarada', ia: 1 };
      const t = L.t || it.tipoTexto; if (t) o.t = t;
      o.g = Number.isInteger(L.g) ? L.g : r[0]; o.d = r[0]; o.h = r[1]; o.v = window.PierriPiloto.VERSION_IAD;
      exp[e] = o;
    }
    const v = { exp, firma: firmaResultados(exp), n: Object.keys(exp).length };
    IAD.pub = { base, ia, v };
    return v;
  }

  // ── El resumen y borrar ──
  /** El equipo, para el punto 1 del resumen: navegador y versión, núcleos, memoria, raíz, Wake Lock y procesos. */
  function equipoDisco() {
    const marcas = (navigator.userAgentData && navigator.userAgentData.brands) || [];
    const m = marcas.find(b => /Chrome|Edge|Opera/i.test(b.brand)) || marcas.find(b => /Chromium/i.test(b.brand));
    let navegador = m ? m.brand : null, version = m ? m.version : null;
    if (!navegador) {
      const ua = navigator.userAgent || '', x = ua.match(/Edg\/(\d+)/) || ua.match(/Chrome\/(\d+)/) || ua.match(/Firefox\/(\d+)/);
      if (x) { navegador = /Edg\//.test(x[0]) ? 'Microsoft Edge' : /Chrome/.test(x[0]) ? 'Chrome' : 'Firefox'; version = x[1]; }
    }
    const nombre = (DISCO.ajustes.carpeta && DISCO.ajustes.carpeta.nombre) || '';
    return { navegador, version, nucleos: navigator.hardwareConcurrency || null, memoriaGB: navigator.deviceMemory || null,
      // La raíz de una unidad: Chrome la nombra con la letra, o sin nombre [C].
      raiz: DISCO.ajustes.carpeta ? (/^[A-Za-z]:[\\/]?$/.test(nombre) || nombre === '' || nombre === '/') : null,
      wakeLock: DISCO.wakeOk, procesos: (DISCO.ajustes.ultima && DISCO.ajustes.ultima.procesos) || 1 };
  }
  /**
   * El resumen del §6.4, armado en el proceso del disco, con el control antes de mostrarlo: si aparece algo con forma de
   * dato personal, no se muestra ni se guarda el texto, solo en qué renglón y qué (sin el renglón). Se guarda cifrado en
   * esta computadora, no en GitHub.
   */
  async function armarResumenDisco() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) throw new Error('Todavía no se miró nada.');
    if (discoTrabajando()) throw new Error('Pausá antes de armar el resumen.');
    const soltar = await tomarCandado();
    try { await alDiaDisco(); return await armarResumen(s); }
    finally { soltar(); }
  }
  // ── La planilla contra el disco ──
  /*
   * Cuánto acierta la planilla contra la resolución leída por texto en el disco (sin IA, sin costo, sin controlar): de cada
   * expediente mirado, la resolución leída entera que evalúa la posesión, con la fecha que guardan las reglas disco-6
   * (PierriDisco.posesionesLeidas), contra la estimación de la planilla con el criterio fijado (PierriSIA.compararConDisco).
   * Va al punto 16 del resumen y a la pestaña Planilla de trámites (solo el administrador). No cambia ningún resultado.
   */
  const PVD = { firma: null, x: null };
  /** La cuenta, sobre los registros dados (los del resumen, o lo mirado). null sin la planilla. Se guarda la última. */
  function contraPlanilla(c, regs) {
    const filas = (c && c.sia && c.sia.filas) || [];
    if (!filas.length) return null;
    const pl = window.PierriDisco.posesionesLeidas(regs), cfg = cfgDe(c);
    const firma = [firmaBaseDisco(), regs.length, pl.lecturas.length, pl.sinGuardar, JSON.stringify(cfg)].join('|');
    if (PVD.x && PVD.firma === firma && PVD.de === c.sia) return PVD.x;
    const porExp = new Map(filas.map(f => [f.expediente, f]));
    const x = Object.assign(window.PierriSIA.compararConDisco(pl.lecturas, porExp, cfg, tabla()), { sinGuardar: pl.sinGuardar });
    Object.assign(PVD, { firma, de: c.sia, x });
    return x;
  }
  /** Para el proceso del resumen: solo las cifras, sin la lista de los que cambian. */
  const cifrasContraPlanilla = x => (x ? Object.assign({}, x, { cambian: undefined }) : null);
  /**
   * Para la pestaña Planilla de trámites: las cifras y los que cambian de lado del corte (para el filtro de Expedientes;
   * nunca van a la dirección). null si no hay con qué: sin la llave del disco, sin nada mirado o sin la planilla.
   */
  async function planillaContraDisco() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) return null;
    if (!DISCO.registros.size) return null;
    const x = contraPlanilla(await cacheDatos(s), registrosDelDisco());
    return x ? structuredClone(x) : null;
  }
  /** Lo que cambia el resumen: lo mirado, lo listado, el listado de SIPO y la planilla. Si cambió, el guardado es de antes. */
  function firmaBaseDisco() {
    const ok = memoDisco('registrosOk', () => { let n = 0; for (const r of DISCO.registros.values()) if (r.estado === 'ok') n++; return n; });
    const a = DISCO.ajustes, plan = CACHE && CACHE.sia && CACHE.sia.filas ? CACHE.sia.filas.length : 0;
    const docs = documentosAlDia().length;
    const dom = cuantosConDominio();
    const dj = memoDisco('cuantasDdjj', () => { let n = 0; for (const r of DISCO.registros.values()) if (r.ddjj_leida) n++; return n; });
    return [DISCO.registros.size, ok, a.archivos ? a.archivos.length : 0, a.carpetas ? a.carpetas.unidades.length : 0, a.listado ? a.listado.filas.length : 0, plan].join(':')
      + (docs ? ':d' + docs : '')   // sin documentos leídos, la firma es la de antes (un resumen ya armado no queda «de antes»)
      + (dom ? ':m' + dom : '')     // lo mismo con el dominio de la resolución (disco-8, el punto 18)
      + (dj ? ':j' + dj : '');      // y con la declaración jurada leída por texto (el punto 20)
  }
  /** La firma, más las respuestas de la revisión a ojo si hay alguna (cambian el punto 14 del resumen). */
  function firmaDisco() {
    const r = respuestasRevision(), n = Object.keys(r).length;
    return firmaBaseDisco() + (n ? ':r' + n + '.' + window.PierriDisco.fnv1a(JSON.stringify(Object.keys(r).sort().map(k => [k, r[k].r, r[k].p || 0]))).toString(36) : '') + firmaPiloto() + firmaIAD();
  }
  /** Los registros que van al resumen y a la revisión a ojo: los de lo listado (o todos, si no hay nada listado). */
  function registrosDelDisco() {
    return memoDisco('registrosDelDisco', () => {
      const unidades = unidadesListadas() || [];
      return unidades.length ? unidades.map(x => DISCO.registros.get(x.ruta)).filter(Boolean) : [...DISCO.registros.values()];
    });
  }
  /** El resumen, con el candado ya tomado (el botón, el fin de una corrida). */
  async function armarResumen(s) {
    const arch = DISCO.ajustes.archivos || [], unidades = unidadesListadas() || [];
    const regs = registrosDelDisco();
    if (!regs.length) throw new Error('Todavía no se miró ningún PDF.');
    // Todo el disco: cada expediente tiene su registro, también los que no se pudieron leer (eso no es una muestra), y
    // también lo mirado con reglas anteriores que hay que volver a mirar: está mirado, y el encabezado dice cuántos son
    // (porVolver). Si no, 'muestra' solo si se intentó la muestra rápida entera y nada más; lo cortado a mitad de camino
    // (lo que falta mirar por primera vez) es 'parcial'.
    const listados = unidades;
    const m = listados.length ? muestraDe(listados) : null;
    const { modo, porVolver } = window.PierriDisco.modoDelResumen(listados, ruta => DISCO.registros.get(ruta), m);
    // Lo cortado de «Todo el disco» con la muestra rápida intentada entera (la misma condición que fotoDisco: alAzar):
    // las horas y el costo se proyectan con la muestra, que es al azar, como en el panel.
    const deMuestra = m ? listados.filter(x => m.has(x.ruta)) : [];
    const muestra = modo === 'parcial' && deMuestra.length && deMuestra.every(intentadoDisco) ? deMuestra.map(x => x.ruta) : null;
    let planilla = null;
    try { planilla = await planillaDisco(s); } catch (e) { planilla = null; }
    const extra = { modo, muestra, porVolver, totalExpedientes: unidades.length || regs.length, archivos: arch.map(x => ({ ruta: x.ruta, tamano: x.tamano })),
      carpetas: DISCO.ajustes.carpetas && DISCO.ajustes.carpetas.unidades.length ? DISCO.ajustes.carpetas : null,
      equipo: (DISCO.ajustes.ultima && DISCO.ajustes.ultima.equipo) || equipoDisco(), planilla, listado: DISCO.ajustes.listado || null, salteadas: (DISCO.ajustes.carpeta && DISCO.ajustes.carpeta.salteadas) || 0,
      revision: respuestasRevision(), documentos: documentosAlDia(), limite: limiteDelCriterio(await cacheDatos(s)),
      // El punto 17 y el grupo J: lo leído con IA en el piloto (los renglones, solo cifras; los casos, con su página).
      piloto: await casosPiloto(s), lineasPiloto: await lineasPiloto(s),
      // El punto 19: la lectura con IA de las resoluciones encontradas (solo cifras).
      lineasIADisco: lineasIAD(),
      // El punto 16: la cuenta se hace acá, que tiene la planilla y el criterio; al proceso van solo las cifras.
      contraPlanilla: cifrasContraPlanilla(contraPlanilla(await cacheDatos(s), regs)),
      // El punto 20: la declaración jurada leída por texto, contra la planilla y la resolución (solo cifras).
      contraDdjj: contraDdjj(await cacheDatos(s), regs) };
    DISCO.avance = { que: 'resumen' }; avisarDisco(true);
    let texto;
    try { texto = (await enProcesoDisco({ tipo: 'resumen', registros: regs, extra })).texto; }
    finally { DISCO.avance = null; }
    // El control frena también cualquier titular registral guardado (disco-8), escrito de cualquier manera.
    const control = window.PierriDisco.controlResumen(texto, window.PierriDisco.titularesDe(regs));
    const base = { en: ahora(), modo: extra.modo, conMuestra: !!muestra, archivos: regs.length, conPlanilla: !!planilla, conListado: !!extra.listado, firma: firmaDisco() };
    // Del problema queda «renglón N: qué»: el renglón, aun con los dígitos tapados, no se muestra.
    const resumen = control.ok ? Object.assign({ ok: true, texto }, base) : Object.assign({ ok: false, problemas: control.problemas.map(p => String(p).replace(/\s*\(.*$/, '')) }, base);
    await guardarAjuste('resumen', resumen);
    await nuevoSello();
    avisarDisco(true);
    return fotoDisco();
  }
  // ── Revisar a ojo ──
  /*
   * La revisión a ojo (docs/DISENO_embudo_disco.md §6.6): antes de gastar en IA, el administrador mira en esta pantalla
   * unas páginas que el texto marcó (la resolución, la declaración jurada) y dice si son. La muestra la arma el proceso
   * del disco (muestraRevision, sobre lo mismo que el resumen); cada página se lee del disco en esta computadora, con el
   * acceso a la carpeta que ya tiene el panel, y no se sube a ningún lado. Las respuestas quedan en el ajuste «revision»,
   * cifradas con la LLD como lo demás; al resumen va solo el recuento (punto 14). En H (la fecha de posesión de una
   * resolución leída entera por texto), la fecha se lee del disco al abrir el caso (fechaRevision) y va con la respuesta.
   */
  function fotoRevision() {
    const m = REV.muestra, resp = respuestasRevision(), PD = window.PierriDisco;
    return { grupos: m.grupos, casos: m.casos.map(c => Object.assign({}, c, { respuesta: PD.respuestaDe(resp, c) })), recuento: PD.recuentoRevision(m, resp),
      respuestas: Object.keys(resp).length, anteriores: m.anteriores || null, anterioresH: m.anterioresH || null };
  }
  /** La muestra de la revisión (la misma mientras no cambie lo mirado, la planilla o el listado), con las respuestas. */
  async function revisionDisco() {
    const s = exigir('administrar');
    if (!(await asegurarBaseDisco(s, false))) throw new Error('Todavía no se miró nada.');
    if (DISCO.estado === 'otra_llave') throw new Error(OTRA_LLAVE);
    if (REV.muestra && REV.firma === firmaBaseDisco() + firmaPiloto()) return fotoRevision();
    if (!REV.armando) {
      REV.armando = (async () => {
        const firma = firmaBaseDisco() + firmaPiloto(), regs = registrosDelDisco();
        if (!regs.length) throw new Error('Todavía no se miró ningún expediente.');
        let planilla = null;
        try { planilla = await planillaDisco(s); } catch (e) { planilla = null; }
        const r = await enProcesoDisco({ tipo: 'revision', registros: regs, extra: { planilla, listado: DISCO.ajustes.listado || null, documentos: documentosAlDia(), piloto: await casosPiloto(s) }, respuestas: respuestasRevision() });
        REV.muestra = r.muestra; REV.firma = firma;
      })().finally(() => { REV.armando = null; });
    }
    await REV.armando;
    return fotoRevision();
  }
  const casoRevision = id => { const c = REV.muestra && REV.muestra.casos.find(x => x.id === id); if (!c) throw new Error('Ese caso ya no está en la revisión: cerrala y volvé a abrirla.'); return c; };
  /**
   * Guarda una respuesta: { r: 'si' | 'no' | 'nose', p } (p: la página del expediente, desde 1, solo en «Sí, está en la
   * página …»). Antes se lee lo guardado, por si otra pestaña respondió otro caso.
   */
  async function responderRevision(id, respuesta) {
    exigir('administrar');
    if (DISCO.estado === 'otra_llave') throw new Error(OTRA_LLAVE);
    const c = casoRevision(id), r = respuesta && respuesta.r;
    if (!['si', 'no', 'nose'].includes(r)) throw new Error('La respuesta tiene que ser sí, no o no sé.');
    const x = { r, en: ahora() };
    // H: la respuesta es sobre la fecha que se mostró, y va con ella (solo la fecha; del texto, nada más).
    // J: la respuesta va con lo que leyó la IA (la fecha o el tipo), por si después cambia la lectura.
    if (c.g === 'J' && c.leido) x.f = String(c.leido).slice(0, 40);
    if (c.g === 'H') {
      const f = REV.fechas.get(id);
      if (!f) throw new Error('Primero tocá «Ver la página»: la fecha se lee del disco.');
      x.f = f.fecha;
    }
    if (r === 'si' && c.tipo === 'expediente' && respuesta.p != null && String(respuesta.p).trim() !== '') {
      const p = Number(String(respuesta.p).trim());
      if (!Number.isInteger(p) || p < 1 || p > c.total) throw new Error(`La página tiene que ser un número del 1 al ${miles(c.total)}, o quedar vacía.`);
      x.p = p;
    }
    let actual = respuestasRevision();
    try { const sobre = await txDisco('ajustes', 'readonly', st => st.get('revision')); if (sobre) actual = await abrirSobreDisco('ajustes', 'revision', sobre); }
    catch (e) { /* se suma a lo que hay en la memoria */ }
    await guardarAjuste('revision', Object.assign({}, actual, { [id]: x }));
    avisarDisco(true);
    return fotoRevision();
  }
  /** La carpeta para leer las páginas: la de esta visita o la guardada, con el permiso de Chrome y el testigo (§6.5). */
  async function fuenteParaVer() {
    if (DISCO.fuente) return DISCO.fuente;
    if (REV.fuente) return REV.fuente;
    // Mientras esta pestaña lista la carpeta (en otra visita, «Mirar lo que cambió» o «Seguir» empiezan por ahí), el disco
    // está ocupado con eso, y la carpeta ya se comprobó al empezar (el testigo): sondearla de nuevo solo haría fila detrás
    // del listado, hasta vencer el plazo. Se usa la misma. (Mirando, DISCO.fuente ya está puesta.)
    if (DISCO.estado === 'listando' && DISCO.listando && DISCO.listando.tipo === 'carpeta' && DISCO.listando.comprobada) return DISCO.listando;
    if (!DISCO.handle) {
      if (DISCO.ajustes.carpeta && DISCO.ajustes.carpeta.tipo === 'lista') {
        DISCO.alternativa = true; avisarDisco(true);
        throw new Error('Elegida de la otra manera, la carpeta hay que elegirla de nuevo en cada visita: tocá «Elegir la carpeta de esta otra manera», elegí la misma y volvé a tocar «Ver la página».');
      }
      // Lo mirado vino del sistema: el disco está (o estuvo) enchufado en otra computadora.
      if (DISCO.ajustes.carpeta) throw new Error(SIN_DISCO_ACA + ' Para ver la página, enchufalo en esta, elegí la carpeta (paso 1) y volvé a tocar «Ver la página».');
      throw new Error('No encuentro la carpeta del disco: elegila otra vez, en «Más opciones».');
    }
    if (!(await permisoDeLectura(DISCO.handle))) throw new Error('Chrome no dio permiso para leer la carpeta. Tocá «Ver la página» de nuevo y elegí «Permitir».');
    const f = fuenteDeCarpeta(DISCO.handle);
    await comprobarCarpeta(f);
    REV.fuente = f;
    return f;
  }
  const NO_ESTA_EXP = 'No encuentro este expediente en la carpeta del disco: ¿es la misma carpeta? Elegila otra vez y volvé a tocar «Ver la página».';
  // Con código, para que la lectura de los documentos sepa qué pasó sin mirar el texto del aviso.
  const errorNoEsta = () => Object.assign(new Error(NO_ESTA_EXP), { codigo: 'no_esta' });
  /** Los archivos de un expediente: sus nombres en el orden de las páginas y cómo pedirle a Chrome cada uno. */
  async function archivosParaVer(f, reg) {
    const ruta = reg.ruta, cp = DISCO.carpetasVisita && DISCO.carpetasVisita.get(ruta);
    if (!reg.carpeta) {
      if (f.tipo === 'lista') { const x = (DISCO.lista || []).find(a => a.ruta === ruta); if (!x) throw errorNoEsta(); return { nombres: [nombreDe(ruta)], archivo: () => x.obtener() }; }
      return { nombres: [nombreDe(ruta)], archivo: () => conPlazoDisco(archivoEnCarpeta(f.handle, ruta)) };
    }
    let nombres, dir = null;
    if (f.tipo === 'lista') { if (!cp) throw errorNoEsta(); nombres = cp.nombres; }
    else {
      dir = f.handle;
      try {
        if (ruta !== '.') for (const p of ruta.split('/')) dir = await conPlazoDisco(dir.getDirectoryHandle(p));
        if (cp && cp.nombres) nombres = cp.nombres;
        else {
          const ns = [], it = dir.values();
          for (;;) { const r = await conPlazoDisco(it.next()); if (r.done) break; if (r.value.kind === 'file' && window.PierriDisco.esArchivoDeCarpeta(r.value.name)) ns.push(r.value.name); }
          nombres = window.PierriDisco.ordenarPaginas(ns);
        }
      } catch (e) {
        if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') throw errorNoEsta();
        throw e;
      }
    }
    if (reg.firma && window.PierriDisco.firmaCarpeta(nombres) !== reg.firma) throw Object.assign(new Error('Los archivos de este expediente cambiaron desde que se miró: tocá «Mirar lo que cambió» y después volvé a revisarlo.'), { codigo: 'cambio' });
    return { nombres, archivo: async i => (f.tipo === 'lista' ? (await cp.archivos())[i] : conPlazoDisco((await conPlazoDisco(dir.getFileHandle(nombres[i]))).getFile())) };
  }
  const nombreDe = ruta => String(ruta || '').split('/').pop();
  /**
   * Cuántas páginas aporta cada archivo de una carpeta, como al mirarla: el vacío, el que no es PDF y el que pdf.js no abre
   * (dañado, con contraseña) no aportan ninguna. Solo hace falta si algún archivo no se pudo abrir (o con reglas viejas).
   */
  async function cuentasDePaginas(reg, A) {
    const k = reg.ruta + '|' + reg.firma;
    if (REV.cuentas.has(k)) return REV.cuentas.get(k);
    const lib = await pdfjs(), cuentas = [];
    for (let i = 0; i < A.nombres.length; i++) {
      let n = 0;
      try {
        const b = new Uint8Array(await (await A.archivo(i)).arrayBuffer());
        if (b.length && /%PDF-/.test(String.fromCharCode.apply(null, b.subarray(0, 1024)))) {
          const doc = await lib.getDocument({ data: b, isEvalSupported: false, verbosity: 0 }).promise;
          n = doc.numPages; await doc.destroy();
        }
      } catch (e) { if (ERRORES_LECTURA.includes(e.name) || ERRORES_PERMISO.includes(e.name)) throw e; n = 0; }
      cuentas.push(n);
    }
    REV.cuentas.set(k, cuentas);
    return cuentas;
  }
  /**
   * Una página de un caso, leída del disco: n es la página del expediente, desde 0. Devuelve los bytes de su archivo (la
   * página los dibuja con pdf.js), qué página es dentro del archivo y de cuál archivo se trata. No guarda ni sube nada.
   */
  async function paginaRevision(id, n, o) {
    exigir('administrar');
    const c = casoRevision(id);
    n = Number(n);
    if (!Number.isInteger(n) || n < 0 || n >= c.total) throw new Error(`El expediente tiene ${miles(c.total)} páginas.`);
    let k = 0, j = n;
    while (k < c.rutas.length - 1 && j >= c.paginas[k]) { j -= c.paginas[k]; k++; }
    const reg = DISCO.registros.get(c.rutas[k]);
    if (!reg) throw new Error(NO_ESTA_EXP);
    return Object.assign(await leerPagina(reg, j, o), { pagina: n + 1, total: c.total });
  }
  /**
   * Del grupo H: la fecha de posesión que leen las reglas en las páginas de la resolución, y la página donde aparece (si no
   * se la encuentra, la primera de la resolución). Mirado con disco-6, el registro la guarda (c.posesion, c.paginaFecha) y
   * no hace falta el disco; si no, se leen otra vez del disco en esta computadora. El texto se usa acá y se tira; la fecha
   * queda en la memoria de la página hasta que se contesta, y entonces va cifrada con la respuesta. Devuelve { fecha
   * (aaaa-mm-dd) | null, mostrar, pagina (del expediente, desde 0), ubicada, guardada }.
   */
  async function fechaRevision(id) {
    exigir('administrar');
    const c = casoRevision(id);
    if (c.g !== 'H') throw new Error('Ese caso no pregunta por una fecha.');
    if (REV.fechas.has(id)) return REV.fechas.get(id);
    const g = c.posesion ? window.PierriDisco.fechaDeLectura(c.posesion, window.PierriCore) : null;
    if (g) {
      const out = { fecha: g.fecha, mostrar: g.mostrar, pagina: c.paginaFecha != null ? c.paginaFecha : c.desde, ubicada: c.paginaFecha != null, guardada: true };
      REV.fechas.set(id, out);
      return out;
    }
    const lib = await pdfjs(), textos = [];
    let doc = null, clave = null;
    try {
      for (let n = c.desde; n <= c.hasta; n++) {
        let k = 0, j = n;
        while (k < c.rutas.length - 1 && j >= c.paginas[k]) { j -= c.paginas[k]; k++; }
        const reg = DISCO.registros.get(c.rutas[k]);
        if (!reg) throw new Error(NO_ESTA_EXP);
        const r = await leerPagina(reg, j, { tengo: clave });
        if (r.bytes) {
          if (doc) { try { await doc.destroy(); } catch (e) { /* ya cerrado */ } doc = null; }
          doc = await lib.getDocument({ data: r.bytes, isEvalSupported: false, verbosity: 0 }).promise; clave = r.clave;
        }
        const pg = await doc.getPage(r.enArchivo);
        try { textos.push(window.PierriTomos.textoDeItems((await pg.getTextContent()).items)); } finally { pg.cleanup(); }
      }
    } finally { if (doc) { try { await doc.destroy(); } catch (e) { /* ya cerrado */ } } }
    const f = window.PierriDisco.fechaPosesion(textos, { X: window.PierriTexto, P: window.PierriCore });
    textos.length = 0;   // el texto no sale de acá
    const out = f ? { fecha: f.fecha, mostrar: f.mostrar, pagina: c.desde + (f.pagina != null ? f.pagina : 0), ubicada: f.pagina != null }
      : { fecha: null, mostrar: null, pagina: c.desde, ubicada: false };
    REV.fechas.set(id, out);
    return out;
  }
  /**
   * La página j (desde 0) de un expediente mirado (su registro), leída del disco: los bytes de su archivo (la pantalla la
   * dibuja con pdf.js), qué página es dentro del archivo y de cuál archivo se trata. No guarda ni sube nada. o.tengo: la
   * clave del archivo que la pantalla ya tiene abierto (no se vuelve a leer).
   */
  async function leerPagina(reg, j, o) {
    let A;
    try { A = await archivosParaVer(await fuenteParaVer(), reg); }
    catch (e) {
      if (ERRORES_PERMISO.includes(e.name)) throw new Error('Chrome no da permiso para leer la carpeta: tocá «Ver la página» de nuevo y elegí «Permitir».');
      if (e.plazo) throw Object.assign(new Error(DISCO_TARDO), { plazo: true });
      if (ERRORES_LECTURA.includes(e.name)) throw new Error('No se pudo leer del disco: ¿está conectado? Conectalo y volvé a tocar «Ver la página».');
      throw e;
    }
    const pags = window.PierriDisco.paginasDe(reg), info = pags[j] || {};
    let i = 0, enArchivo = j;
    if (reg.carpeta) {
      const primeras = [];
      pags.forEach((p, x) => { if (p.primera) primeras.push(x); });
      if (!reg.archivos_mal && primeras.length === A.nombres.length && primeras[0] === 0) {
        i = primeras.filter(x => x <= j).length - 1; enArchivo = j - primeras[i];
      } else {
        let cuentas;
        try { cuentas = await cuentasDePaginas(reg, A); }
        catch (e) {
          if (e.plazo) throw Object.assign(new Error(DISCO_TARDO), { plazo: true });
          if (ERRORES_LECTURA.includes(e.name)) throw new Error('No se pudo leer del disco: ¿está conectado? Conectalo y volvé a tocar «Ver la página».');
          throw e;
        }
        let acum = 0; i = -1;
        for (let x = 0; x < cuentas.length; x++) { if (j < acum + cuentas[x]) { i = x; enArchivo = j - acum; break; } acum += cuentas[x]; }
        if (i < 0) throw new Error('No encuentro esa página en los archivos del expediente: tocá «Mirar lo que cambió» y volvé a revisarlo.');
      }
    }
    // Si la pantalla ya tiene abierto ese archivo (o.tengo, su clave), no se vuelve a leer.
    const clave = reg.ruta + '|' + A.nombres[i];
    let bytes = null;
    if (!(o && o.tengo === clave)) try { bytes = new Uint8Array(await (await A.archivo(i)).arrayBuffer()); }
    catch (e) {
      if (e.plazo) throw Object.assign(new Error(DISCO_TARDO), { plazo: true });
      if (ERRORES_LECTURA.includes(e.name)) throw new Error('No se pudo leer del disco: ¿está conectado? Conectalo y volvé a tocar «Ver la página».');
      throw e;
    }
    return { bytes, clave, nombre: A.nombres[i], enArchivo: enArchivo + 1, archivo: i + 1, archivos: A.nombres.length,
      enBlanco: !!info.enBlanco, lado: info.lado || null };
  }

  /**
   * «Borrar el diagnóstico». Siempre el de esta computadora: la base entera (lo mirado, la carpeta, el listado, el resumen,
   * las respuestas). Con o.sistema, también lo guardado en GitHub: el índice pasa a una generación nueva, vacía, y la vieja
   * queda anotada como borrada, para que las otras computadoras de administración borren su copia cuando abran el panel.
   * Sin o.sistema, lo guardado en el sistema queda y se vuelve a traer. La LLD queda siempre.
   */
  async function borrarDisco(o) {
    const s = exigir('administrar');
    if (discoTrabajando()) throw new Error('Pausá antes de borrar.');
    const enSistema = !!(o && o.sistema);
    if (enSistema) {
      exigirToken();
      // La llave del sistema sale de la LLD: con lo de acá cerrado (o de otra llave), igual se abre.
      if (!DISCO.llaves) { try { await asegurarBaseDisco(s, false); } catch (e) { /* otra llave: las llaves quedan igual */ } }
    }
    SISTEMA.pausa = true;   // nada se sube ni se trae mientras se borra
    try {
      while (SISTEMA.corriendo) await SISTEMA.corriendo.catch(() => {});
      if (enSistema) {
        if (!DISCO.llaves) throw new Error('Primero abrí el diagnóstico.');
        await ocupado(() => transaccionRama(RAMA_DISCO, async estado => {
          let idx = null;
          try { idx = await abrirDelSistema(SIS_INDICE, await estado.leer(SIS_INDICE)); } catch (e) { idx = null; }   // ilegible: se pisa igual
          const archivos = {};
          if (idx) {
            for (const p of idx.partes || []) archivos[SIS_DIR + p.nombre] = null;
            for (const p of idx.docs || []) archivos[SIS_DOCS + p.nombre] = null;
            for (const n of Object.keys(idx.grandes || {})) if (SIS_GRANDES.includes(n)) archivos[SIS_DIR + n + '.enc'] = null;
          }
          const borrados = [...new Set([].concat((idx && idx.borrados) || [], idx && idx.gen ? [idx.gen] : [], sisLocal().gen ? [sisLocal().gen] : []))];
          archivos[SIS_INDICE] = await sellarSistema(SIS_INDICE, indiceVacio({ borrados, borrado: ahora() }));
          return archivos;
        }, 'Diagnóstico del disco: borrado'));
      }
      await borrarLocal();
    } finally { SISTEMA.pausa = false; }
    DISCO.mensaje = enSistema ? 'Se borró el diagnóstico de esta computadora y del sistema.' : 'Se borró el diagnóstico de esta computadora. Lo guardado en el sistema se vuelve a traer.';
    await abrirPanelDisco();
    DISCO.mensaje = enSistema ? 'Se borró el diagnóstico de esta computadora y del sistema.' : 'Se borró el diagnóstico de esta computadora. Lo guardado en el sistema se vuelve a traer.';
    avisarDisco(true);
    return fotoDisco();
  }
  /** Borra la base del disco de esta computadora y deja el panel cerrado (después se vuelve a abrir). */
  async function borrarLocal() {
    PIL.plan = null; PIL.planFirma = null; PIL.planBase = null; PIL.mensaje = ''; PIL.error = '';
    IAD.mensaje = ''; IAD.error = ''; IAD.pub = null;
    const soltar = await tomarCandado();
    try {
      if (DISCO.db) { DISCO.db.close(); DISCO.db = null; }
      if (DISCO.dbDocs) { DISCO.dbDocs.close(); DISCO.dbDocs = null; }
      for (const base of [BASE_DISCO].concat(BASE_DOCS)) {   // (así, y no en una lista: el barrido de armar_web.js)
        await new Promise((ok, mal) => {
          const r = indexedDB.deleteDatabase(base);
          r.onsuccess = () => ok(); r.onerror = () => mal(r.error);
          r.onblocked = () => mal(new Error('Hay otra pestaña de la web con el disco abierto: cerrala y volvé a tocar.'));
        });
      }
    } finally { soltar(); }
    clearTimeout(SISTEMA.timer);
    Object.assign(SISTEMA, { estado: 'nada', error: '', timer: null, intento: 0, avance: null, nuevos: 0 });
    ULTIMO_INDICE = null;
    Object.assign(REV, { firma: null, muestra: null, fuente: null, cuentas: new Map(), fechas: new Map() });
    Object.assign(DISCO, { estado: 'cerrado', usuario: null, llaves: null, registros: new Map(), ajustes: {}, handle: null, fuente: null, lista: null,
      carpetasVisita: null, mensaje: '', error: '', alternativa: false, avance: null, muestra: null, _uni: null, sello: null, pendientes: new Set(),
      docs: new Map(), pendDocs: new Set(), _conocido: null, _muestraDocs: null });
  }

  // ── En el sistema: lo mirado, cifrado con la LLD, en GitHub ──
  /*
   * Lo mirado de cada expediente (con el detalle por página) y los ajustes que hacen falta para que el panel, la muestra
   * de la revisión, las respuestas y el resumen salgan iguales en otra computadora de administración se guardan en GitHub,
   * en la rama «disco», que no se publica en la página. Todo va comprimido y cifrado con una llave que sale de la LLD (que
   * está en la bóveda): solo lo abre un administrador. Los PDF y su texto no suben nunca; en los nombres de los archivos y
   * en los mensajes de los commits no va ningún expediente ni ninguna ruta.
   *
   *   datos/disco/indice.enc     la generación, la lista de partes, los ajustes chicos (la carpeta y su testigo, las
   *                              preferencias, la última corrida con su equipo, el resumen y las respuestas de la revisión)
   *                              y la hora de los grandes
   *   datos/disco/000001.enc …   las partes: registros de expedientes. Solo se agregan: cada guardado sube una parte con lo
   *                              mirado desde el anterior, y quien lee se queda, de cada expediente, con lo mirado con las
   *                              reglas más nuevas y, a igual reglas, con lo más reciente. Cuando hay muchas (o más
   *                              repetidos que vivos), una computadora que tiene todo las vuelve a armar y borra las viejas
   *   datos/disco/archivos.enc, carpetas.enc, listado.enc   lo listado de la carpeta y el listado de SIPO: se reescriben
   *                              solo cuando cambian
   *
   * No son trozos fijos repartidos por una huella del expediente: con 1.000 expedientes mirados entre guardado y guardado,
   * una huella al azar toca casi todos los trozos, cada guardado los reescribiría casi enteros (el historial del
   * repositorio crecería cientos de MB por pasada) y serían cien escrituras por guardado contra las 500 por hora que deja
   * GitHub. Con partes que se agregan, cada guardado son cinco o seis escrituras y el historial crece como los datos (la
   * decisión del §3.11 del diseño).
   *
   * Dos computadoras a la vez no se pisan: cada guardado lee el índice del último commit, agrega su parte y junta los
   * ajustes (gana el más nuevo; las respuestas de la revisión, la más nueva de cada caso); si otra guardó en el medio,
   * GitHub rechaza el avance de la rama y se vuelve a armar sobre lo nuevo. Si GitHub no responde, lo pendiente queda
   * marcado en esta computadora (el almacén «subir» y el ajuste «sistema») y se reintenta solo, cada vez más espaciado.
   */
  const RAMA_DISCO = REPO.ramaDisco || 'disco';
  const SIS_DIR = 'datos/disco/';
  const SIS_INDICE = SIS_DIR + 'indice.enc';
  const SIS_CHICOS = ['carpeta', 'preferencias', 'ultima', 'resumen', 'revision', 'piloto', 'iadisco'];   // van adentro del índice
  const SIS_GRANDES = ['archivos', 'carpetas', 'listado'];                             // cada uno en su archivo
  // Los documentos leídos por texto: partes que solo se agregan, como las de lo mirado, en su carpeta y con su lista en el
  // índice (idx.docs). Una versión anterior del sitio que guarde en el medio conserva esa lista: no la conoce, pero
  // reescribe el índice que leyó, con todo lo que traía.
  const SIS_DOCS = SIS_DIR + 'documentos/';
  const SUBIDA = Object.assign({
    // Mirando todo el disco (unos 500 expedientes por minuto con «Despacio» y 850 con «Rápido», §6.2), cada 1.000 son
    // 30 a 50 guardados por hora: 150 a 300 escrituras, por debajo de las 500 por hora que deja GitHub. Con 300 se pasaría.
    cadaExpedientes: 1000,            // se guarda en el sistema cada 1.000 expedientes mirados…
    cadaMs: 5 * 60 * 1000,            // …o cada 5 minutos, lo que llegue primero; y al pausar o terminar
    respuestasMs: 8000,               // 8 segundos después de la última respuesta de la revisión: 20 seguidas, un solo guardado
    pilotoMs: 30000,
    iaDiscoMs: 5 * 60 * 1000,         // lo leído con IA de las resoluciones: cada 5 minutos mientras lee                  // lo leído con IA: 30 segundos después del último pedido (y al pausar o terminar el piloto)
    ajustesMs: 3000,                  // después de elegir la carpeta, cargar el listado o armar el resumen
    reintentosMs: [30000, 60000, 120000, 300000],   // GitHub no responde: se vuelve a probar, cada vez más espaciado
    parteCruda: 3 * 1024 * 1024,      // una parte: hasta 3 MB de JSON sin comprimir (unos 0,3 a 1 MB cifrada)
    juntarPartes: 60,                 // con 60 partes o más, se vuelven a armar
    trayendoALaVez: 4,                // partes que se bajan a la vez al traer
  }, window.__discoSistemaPrueba || {});   // las pruebas achican los tiempos
  const SIN_DISCO_ACA = 'El disco está enchufado en otra computadora: acá se ve lo guardado en el sistema.';
  const SISTEMA = { estado: 'nada', error: '', timer: null, cuando: 0, intento: 0, corriendo: null, otraVez: false, trayendo: null, desde: Date.now(),
    nuevos: 0, avance: null, pausa: false };
  /** Lo que esta computadora sabe del sistema (ajuste «sistema», cifrado, no se sube): generación, partes ya traídas, horas y pendientes. */
  function sisLocal() {
    const a = DISCO.ajustes;
    if (!a.sistema || typeof a.sistema !== 'object') a.sistema = { gen: null, traidas: [], en: {}, pend: [], ok: null };
    const x = a.sistema;
    if (!Array.isArray(x.traidas)) x.traidas = [];
    if (!Array.isArray(x.traidasDocs)) x.traidasDocs = [];
    if (!x.en || typeof x.en !== 'object') x.en = {};
    if (!Array.isArray(x.pend)) x.pend = [];
    return x;
  }
  async function guardarSisLocal() {
    const sobre = await sellarDisco('ajustes', 'sistema', sisLocal());
    await txDisco('ajustes', 'readwrite', st => st.put(sobre, 'sistema'));
  }
  /** La primera vez con esta versión: lo ya mirado en esta computadora (y sus ajustes) queda para subir. */
  async function primeraVezConElSistema() {
    const sl = sisLocal();
    sl.pend = SIS_CHICOS.concat(SIS_GRANDES).filter(n => DISCO.ajustes[n] != null);
    for (const n of sl.pend) sl.en[n] = sl.en[n] || ahora();
    const regs = [...DISCO.registros.values()];
    for (let i = 0; i < regs.length; i += 500) {
      const ks = await Promise.all(regs.slice(i, i + 500).map(r => claveDeRuta(r.ruta)));
      await txVarios(['subir'], t => { for (const k of ks) t.objectStore('subir').put(1, k); });
    }
    for (const r of regs) DISCO.pendientes.add(r.ruta);
    await guardarSisLocal();
  }
  const nReglas = v => { const m = String(v || '').match(/(\d+)\s*$/); return m ? Number(m[1]) : 0; };
  /** ¿El registro r (del sistema) le gana al de esta computadora l? Las reglas más nuevas y, a igual reglas, lo más reciente. */
  function ganaRemoto(r, l) {
    if (!l) return true;
    const a = nReglas(r.v), b = nReglas(l.v);
    if (a !== b) return a > b;
    return String(r.en || '') > String(l.en || '');
  }
  const masNuevo = (a, b) => !!a && (!b || String(a) > String(b));
  /** ¿Los documentos del sistema r le ganan a los de acá l? Las reglas más nuevas y, a igual reglas, lo más reciente. */
  const ganaDocs = ganaRemoto;
  /** Las respuestas de la revisión de dos lados: de cada caso, la más reciente. */
  function juntarRevision(a, b) {
    const out = Object.assign({}, a && typeof a === 'object' ? a : {});
    for (const [id, x] of Object.entries(b && typeof b === 'object' ? b : {})) if (x && (!out[id] || masNuevo(x.en, out[id].en))) out[id] = x;
    return out;
  }
  /** Las respuestas, para comparar sin que importe el orden. */
  const firmaRev = o => JSON.stringify(Object.keys(o && typeof o === 'object' ? o : {}).sort().map(k => [k, o[k]]));
  // Lo que se junta caso por caso al traer y al subir: las respuestas de la revisión y lo leído con IA en el piloto.
  const JUNTAR = { revision: juntarRevision, piloto: (a, b) => juntarPiloto(a, b), iadisco: (a, b) => juntarPiloto(a, b) };
  const FIRMA_JUNTAR = { revision: firmaRev, piloto: o => firmaPedidos(o), iadisco: o => firmaPedidos(o) };
  const indiceVacio = extra => Object.assign({ v: 1, gen: hex(azar(8)), borrados: [], partes: [], ajustes: {}, grandes: {}, en: ahora() }, extra || {});
  /** Cifra para el sistema: JSON, gzip y AES-GCM con la llave del sistema (de la LLD); la ruta va como dato adicional. */
  async function sellarSistema(ruta, valor) {
    const iv = azar(12);
    const datos = new Uint8Array(await S.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode('sistema/' + ruta) }, DISCO.llaves.sistema, await comprimir(JSON.stringify(valor))));
    return JSON.stringify({ v: 1, iv: b64(iv), datos: b64(datos) });
  }
  async function abrirDelSistema(ruta, texto) {
    if (!texto) return null;
    let plano;
    try {
      const sobre = JSON.parse(texto);
      plano = await S.decrypt({ name: 'AES-GCM', iv: desb64(sobre.iv), additionalData: te.encode('sistema/' + ruta) }, DISCO.llaves.sistema, desb64(sobre.datos));
    } catch (e) { throw new Error('Lo guardado en el sistema no se puede abrir con la llave del disco.'); }
    return JSON.parse(await descomprimir(new Uint8Array(plano)));
  }
  /** Reparte los registros en partes de hasta SUBIDA.parteCruda bytes de JSON. */
  function enPartes(regs) {
    const out = [];
    let cur = [], n = 0;
    for (const r of regs) {
      const t = JSON.stringify(r).length;
      if (cur.length && n + t > SUBIDA.parteCruda) { out.push(cur); cur = []; n = 0; }
      cur.push(r); n += t;
    }
    if (cur.length) out.push(cur);
    return out;
  }
  /**
   * Una escritura en otra rama (la del disco): como transaccion, pero si la rama no existe la crea, sin padre. Lo que
   * construir devuelve en null se borra.
   */
  async function transaccionRama(rama, construir, mensaje) {
    const token = tokenGuardado();
    if (!token) throw new Error('Falta el permiso de GitHub para guardar: cargalo en Configuración.');
    for (let intento = 0; intento < 4; intento++) {
      let head = null, arbolBase = null;
      try { head = await punta(token, rama); arbolBase = (await gh(token, 'GET', `/git/commits/${head}`)).tree.sha; }
      catch (e) { if (!e.sinRama) throw e; }
      const estado = { token, head, leer: ruta => (head ? leerEn(token, ruta, head) : Promise.resolve(null)) };
      const archivos = await construir(estado);
      const arbol = [];
      for (const [ruta, texto] of Object.entries(archivos)) {
        if (texto == null) { if (head) arbol.push({ path: ruta, mode: '100644', type: 'blob', sha: null }); continue; }
        const blob = await gh(token, 'POST', '/git/blobs', { content: texto, encoding: 'utf-8' });
        arbol.push({ path: ruta, mode: '100644', type: 'blob', sha: blob.sha });
      }
      const t = await gh(token, 'POST', '/git/trees', arbolBase ? { base_tree: arbolBase, tree: arbol } : { tree: arbol });
      const c = await gh(token, 'POST', '/git/commits', { message: mensaje, tree: t.sha, parents: head ? [head] : [] });
      try {
        if (head) { if (await avanzarRama(token, rama, head, c.sha)) return estado; continue; }
        await gh(token, 'POST', '/git/refs', { ref: `refs/heads/${rama}`, sha: c.sha });
        return estado;
      } catch (e) {
        if (e.red) { const x = new Error('Se cortó la conexión justo al guardar en el sistema: se vuelve a probar (guardar dos veces lo mismo no duplica nada).'); x.red = true; x.caido = true; throw x; }
        if (e.status === 422 || e.status === 409) continue;
        throw e;
      }
    }
    throw new Error('GitHub no aceptó el cambio: otra computadora estaba guardando al mismo tiempo, varias veces seguidas. Se vuelve a probar.');
  }
  /** ¿Se puede hablar con el sistema? La base abierta con la LLD, sin otra llave, con un administrador. */
  const sistemaPosible = () => !!(DISCO.db && DISCO.llaves && SESION && puede(SESION, 'administrar') && !SISTEMA.pausa
    && !['cerrado', 'abriendo', 'otra_llave', 'sin_llave'].includes(DISCO.estado));
  const hayParaSubir = () => DISCO.pendientes.size > 0 || DISCO.pendDocs.size > 0 || sisLocal().pend.length > 0;
  /** Vuelve a probar dentro de ms (con debounce: corre la hora aunque ya hubiera una más cercana). */
  function programarSistema(ms, debounce) {
    const cuando = Date.now() + ms;
    if (SISTEMA.timer && !debounce && SISTEMA.cuando <= cuando) return;
    clearTimeout(SISTEMA.timer);
    SISTEMA.cuando = cuando;
    SISTEMA.timer = setTimeout(() => { SISTEMA.timer = null; sincronizar(); }, Math.max(0, ms));
  }
  /** Un expediente mirado: se sube cada SUBIDA.cadaExpedientes o cada SUBIDA.cadaMs, lo que llegue primero. */
  function miradoParaElSistema() {
    SISTEMA.nuevos++;
    if (SISTEMA.nuevos >= SUBIDA.cadaExpedientes || Date.now() - SISTEMA.desde >= SUBIDA.cadaMs) sincronizar();
    else if (!SISTEMA.timer) programarSistema(SISTEMA.desde + SUBIDA.cadaMs - Date.now());
  }
  /** Un ajuste que va al sistema cambió: las respuestas, con espera corta (debounce); lo demás, enseguida. */
  function cambioParaElSistema(nombre) {
    if (nombre === 'revision') programarSistema(SUBIDA.respuestasMs, true);
    else if (nombre === 'piloto') programarSistema(SUBIDA.pilotoMs, true);
    // La lectura con IA de las resoluciones (horas): se guarda cada 5 minutos mientras lee (sin correr la hora), y al pausar o terminar.
    else if (nombre === 'iadisco') programarSistema(SUBIDA.iaDiscoMs);
    else if (!discoTrabajando()) programarSistema(SUBIDA.ajustesMs);
  }
  /** Trae y sube, de a una vez por pestaña. Nunca tira: los errores quedan en SISTEMA y se reintenta solo. */
  function sincronizar() {
    if (SISTEMA.corriendo) { SISTEMA.otraVez = true; return SISTEMA.corriendo; }
    clearTimeout(SISTEMA.timer); SISTEMA.timer = null;
    SISTEMA.corriendo = (async () => {
      try { do { SISTEMA.otraVez = false; await unaSincronizacion(); } while (SISTEMA.otraVez && SISTEMA.estado !== 'error' && sistemaPosible()); }
      finally { SISTEMA.corriendo = null; }
    })();
    return SISTEMA.corriendo;
  }
  const BORRADO = 'borrado-en-el-sistema';
  async function unaSincronizacion() {
    if (!sistemaPosible()) return;
    if (!tokenGuardado()) { SISTEMA.estado = 'sin_token'; avisarDisco(true); return; }
    SISTEMA.nuevos = 0; SISTEMA.desde = Date.now();
    try {
      // Traer: con la base quieta (sin corrida en ninguna pestaña). Mirando, solo se sube.
      const idx = DISCO.estado === 'listo' && !discoTrabajando() ? await traerDelSistema() : null;
      if (hayParaSubir() || debeJuntar() || debeJuntarDocs()) await subirAlSistema();
      else if (idx && sistemaPosible()) { sisLocal().ok = ahora(); await guardarSisLocal(); }   // al día con el sistema
      SISTEMA.intento = 0; SISTEMA.error = ''; SISTEMA.estado = 'listo';
      // Al día con el sistema y sin corrida: el resultado del disco, para todos (si cambió). Si falla, se dice en su línea
      // y se reintenta con la próxima sincronización: no es una falla del guardado en el sistema.
      try { await publicarResultados(); } catch (e) { RES.estado = 'error'; RES.error = (e && e.message) || 'no se pudo'; }
      // Lo mismo la declaración jurada leída por texto (datos/disco_ddjj.enc).
      try { await publicarDdjj(); } catch (e) { RES_DJ.estado = 'error'; RES_DJ.error = (e && e.message) || 'no se pudo'; }
    } catch (e) {
      SISTEMA.avance = null;
      if (e && e.message === BORRADO) {
        // Borrado en el sistema desde otra computadora: se borra también acá (lo mirado acá ya estaba en el sistema).
        if (discoTrabajando()) {   // se borra al terminar la corrida (lo mirado en el medio no se sube)
          SISTEMA.estado = 'error'; SISTEMA.error = 'se borró en el sistema desde otra computadora';
          programarSistema(SUBIDA.reintentosMs[0]); avisarDisco(true); return;
        }
        try {
          await borrarLocal();
          await abrirPanelDisco();
          DISCO.mensaje = 'Se borró el diagnóstico guardado en el sistema desde otra computadora: también se borró de esta.';
        } catch (x) { SISTEMA.estado = 'error'; SISTEMA.error = x.message; }
        avisarDisco(true);
        return;
      }
      SISTEMA.estado = 'error'; SISTEMA.error = (e && e.message) || 'no se pudo';
      programarSistema(SUBIDA.reintentosMs[Math.min(SISTEMA.intento, SUBIDA.reintentosMs.length - 1)], true);
      SISTEMA.intento++;
    }
    avisarDisco(true);
  }
  // Juntar las partes: sin corrida, con todo lo del sistema ya traído, y con muchas partes o muchos repetidos.
  let ULTIMO_INDICE = null;
  function debeJuntar(idx) {
    const x = idx || ULTIMO_INDICE;
    if (!x || discoTrabajando() || !x.partes.length) return false;
    const traidas = new Set(sisLocal().traidas);
    if (!x.partes.every(p => traidas.has(p.nombre))) return false;
    const suma = x.partes.reduce((a, p) => a + (p.n || 0), 0);
    return x.partes.length >= SUBIDA.juntarPartes || suma > 2 * DISCO.registros.size + 1000;
  }
  /** Lo mismo para las partes de los documentos. */
  function debeJuntarDocs(idx) {
    const x = idx || ULTIMO_INDICE, partes = (x && x.docs) || [];
    if (!x || discoTrabajando() || !partes.length) return false;
    const traidas = new Set(sisLocal().traidasDocs);
    if (!partes.every(p => traidas.has(p.nombre))) return false;
    const suma = partes.reduce((a, p) => a + (p.n || 0), 0);
    return partes.length >= SUBIDA.juntarPartes || suma > 2 * DISCO.docs.size + 1000;
  }
  /** Los documentos que vinieron del sistema y ganaron: a esta computadora, en tandas, y ya no pendientes de subir. */
  async function escribirDocsDelSistema(regs) {
    for (let i = 0; i < regs.length; i += 500) {
      const parte = regs.slice(i, i + 500);
      const ks = await Promise.all(parte.map(r => claveDeRuta(r.ruta)));
      const sobres = await Promise.all(parte.map((r, j) => sellarDisco('documentos', ks[j], r)));
      await txDocs(['documentos', 'subir'], 'readwrite', t => { parte.forEach((r, j) => { t.objectStore('documentos').put(sobres[j], ks[j]); t.objectStore('subir').delete(ks[j]); }); });
      for (const r of parte) { DISCO.docs.set(r.ruta, r); DISCO.pendDocs.delete(r.ruta); }
      DISCO.cambios++;
    }
  }
  /** Guarda en esta computadora lo que vino del sistema y ganó, en tandas; lo que estaba pendiente de subir ya no lo está. */
  async function escribirDelSistema(regs) {
    for (let i = 0; i < regs.length; i += 500) {
      const parte = regs.slice(i, i + 500);
      const ks = await Promise.all(parte.map(r => claveDeRuta(r.ruta)));
      const sobres = await Promise.all(parte.map((r, j) => sellarDisco('archivos', ks[j], r)));
      await txVarios(['archivos', 'subir'], t => { parte.forEach((r, j) => { t.objectStore('archivos').put(sobres[j], ks[j]); t.objectStore('subir').delete(ks[j]); }); });
      for (const r of parte) { DISCO.registros.set(r.ruta, r); DISCO.pendientes.delete(r.ruta); }
      DISCO.cambios++;
    }
  }
  /**
   * Los ajustes del índice que son más nuevos que los de acá (las respuestas: juntadas caso por caso). Devuelve si cambió
   * algo. Con una corrida en marcha, solo las respuestas.
   */
  async function aplicarAjustes(idx) {
    const sl = sisLocal();
    let cambio = false;
    for (const n of SIS_CHICOS) {
      const r = idx.ajustes && idx.ajustes[n];
      if (!r) continue;
      if (JUNTAR[n]) {
        // Las respuestas y lo leído con IA se juntan caso por caso (pedido por pedido). Mientras el piloto lee, lo suyo se
        // deja para después: escribiría encima de lo que el piloto está anotando.
        if ((n === 'piloto' && PIL.corrida) || (n === 'iadisco' && IAD.corrida)) continue;
        const local = DISCO.ajustes[n] || {}, junto = JUNTAR[n](local, r.valor);
        if (FIRMA_JUNTAR[n](junto) === FIRMA_JUNTAR[n](local)) continue;
        // Si acá había algo que allá no está, sigue pendiente de subir.
        const igualAlla = FIRMA_JUNTAR[n](junto) === FIRMA_JUNTAR[n](r.valor);
        await guardarAjuste(n, junto, { pend: !igualAlla, en: masNuevo(r.en, sl.en[n]) ? r.en : sl.en[n] });
        cambio = true;
        continue;
      }
      if (discoTrabajando() || !masNuevo(r.en, sl.en[n])) continue;
      await guardarAjuste(n, r.valor, { pend: false, en: r.en });
      cambio = true;
    }
    return cambio;
  }
  /**
   * Trae lo guardado en el sistema: las partes que esta computadora no tiene, los ajustes más nuevos y los grandes que
   * cambiaron. Con el candado del disco: si otra pestaña está trabajando, queda para después.
   */
  async function traerDelSistema() {
    const token = tokenGuardado();
    let head;
    try { head = await punta(token, RAMA_DISCO); } catch (e) { if (e.sinRama) return null; throw e; }
    const leer = ruta => leerEn(token, ruta, head);
    const idx = await abrirDelSistema(SIS_INDICE, await leer(SIS_INDICE));
    if (!idx) return null;
    ULTIMO_INDICE = idx;
    const borrada = () => { const g = sisLocal().gen; return !!g && idx.gen !== g && (idx.borrados || []).includes(g); };
    if (borrada()) throw new Error(BORRADO);
    // Sin nada nuevo allá, no hace falta el candado (no se traba a quien toca «Empezar» en ese momento).
    const sl0 = sisLocal(), traidas0 = new Set(sl0.traidas), traidasD0 = new Set(sl0.traidasDocs);
    const hayNuevo = idx.partes.some(p => !traidas0.has(p.nombre)) || (idx.docs || []).some(p => !traidasD0.has(p.nombre)) || sl0.gen !== idx.gen
      || SIS_GRANDES.some(n => idx.grandes && idx.grandes[n] && masNuevo(idx.grandes[n].en, sl0.en[n]))
      || SIS_CHICOS.some(n => { const r = idx.ajustes && idx.ajustes[n]; return r && (JUNTAR[n] ? FIRMA_JUNTAR[n](JUNTAR[n](DISCO.ajustes[n], r.valor)) !== FIRMA_JUNTAR[n](DISCO.ajustes[n]) : masNuevo(r.en, sl0.en[n])); });
    if (!hayNuevo) return idx;
    let listo;
    SISTEMA.trayendo = new Promise(ok => { listo = ok; });
    let soltar = null;
    try {
      try { soltar = await candadoDisco(); } catch (e) { return idx; }   // otra pestaña trabaja con el disco: después
      if (DISCO.corrida) return idx;
      await alDiaDisco();   // si otra pestaña cambió lo guardado, primero eso (cambia DISCO.ajustes: sl se toma después)
      if (borrada()) throw new Error(BORRADO);
      const sl = sisLocal();
      let cambio = false;
      const traidas = new Set(sl.traidas.filter(n => idx.partes.some(p => p.nombre === n)));
      const faltan = idx.partes.filter(p => !traidas.has(p.nombre));
      if (faltan.length || SIS_GRANDES.some(n => idx.grandes && idx.grandes[n] && masNuevo(idx.grandes[n].en, sl.en[n]))) { SISTEMA.estado = 'trayendo'; avisarDisco(true); }
      for (let i = 0; i < faltan.length; i += SUBIDA.trayendoALaVez) {
        SISTEMA.avance = { n: i, de: faltan.length }; avisarDisco();
        const tanda = faltan.slice(i, i + SUBIDA.trayendoALaVez);
        const contenidos = await Promise.all(tanda.map(async p => abrirDelSistema(SIS_DIR + p.nombre, await leer(SIS_DIR + p.nombre))));
        const ganan = new Map();
        for (const c of contenidos) for (const r of (c && c.registros) || []) {
          if (!r || typeof r.ruta !== 'string') continue;
          if (ganaRemoto(r, ganan.get(r.ruta) || DISCO.registros.get(r.ruta))) ganan.set(r.ruta, r);
        }
        if (ganan.size) { await escribirDelSistema([...ganan.values()]); cambio = true; }
        for (const p of tanda) traidas.add(p.nombre);
        sl.traidas = [...traidas]; await guardarSisLocal();   // por si se corta: lo traído no se vuelve a bajar
      }
      // Los documentos leídos por texto, de la misma manera.
      const traidasD = new Set(sl.traidasDocs.filter(n => (idx.docs || []).some(p => p.nombre === n)));
      const faltanD = (idx.docs || []).filter(p => !traidasD.has(p.nombre));
      for (let i = 0; i < faltanD.length; i += SUBIDA.trayendoALaVez) {
        SISTEMA.avance = { n: i, de: faltanD.length }; avisarDisco();
        const tanda = faltanD.slice(i, i + SUBIDA.trayendoALaVez);
        const contenidos = await Promise.all(tanda.map(async p => abrirDelSistema(SIS_DOCS + p.nombre, await leer(SIS_DOCS + p.nombre))));
        const ganan = new Map();
        for (const c of contenidos) for (const r of (c && c.documentos) || []) {
          if (!r || typeof r.ruta !== 'string') continue;
          if (ganaDocs(r, ganan.get(r.ruta) || DISCO.docs.get(r.ruta))) ganan.set(r.ruta, r);
        }
        if (ganan.size) { await escribirDocsDelSistema([...ganan.values()]); cambio = true; }
        for (const p of tanda) traidasD.add(p.nombre);
        sl.traidasDocs = [...traidasD]; await guardarSisLocal();
      }
      SISTEMA.avance = null;
      for (const n of SIS_GRANDES) {
        const g = idx.grandes && idx.grandes[n];
        if (!g || !masNuevo(g.en, sisLocal().en[n])) continue;
        const v = await abrirDelSistema(SIS_DIR + n + '.enc', await leer(SIS_DIR + n + '.enc'));
        if (v) { await guardarAjuste(n, v.valor, { pend: false, en: g.en }); cambio = true; }
      }
      if (await aplicarAjustes(idx)) cambio = true;
      if (sl.gen !== idx.gen) {
        // Una generación que no es la de acá ni está borrada (no debería pasar): lo de acá se sube entero, por las dudas.
        if (sl.gen) await primeraVezConElSistema();
        sisLocal().gen = idx.gen;
      }
      sisLocal().traidas = [...traidas];
      sisLocal().traidasDocs = [...traidasD];
      await guardarSisLocal();
      if (cambio) { DISCO._uni = null; await nuevoSello(); }
      return idx;
    } finally {
      SISTEMA.avance = null;
      if (soltar) soltar();
      SISTEMA.trayendo = null; listo();
      avisarDisco(true);
    }
  }
  /**
   * Sube lo pendiente: una parte nueva con los expedientes mirados desde el último guardado (o todas armadas de nuevo,
   * si toca juntar), los ajustes que cambiaron y el índice. Lo que se mira mientras tanto queda para el próximo.
   */
  async function subirAlSistema() {
    const sl0 = sisLocal();
    const rutas = [...DISCO.pendientes];
    const regs = rutas.map(r => DISCO.registros.get(r)).filter(Boolean);
    const ens = new Map(regs.map(r => [r.ruta, r.en]));
    const rutasD = [...DISCO.pendDocs];
    const regsD = rutasD.map(r => DISCO.docs.get(r)).filter(Boolean);
    const ensD = new Map(regsD.map(r => [r.ruta, r.en]));
    const pendAj = sl0.pend.slice(), ajEn = Object.assign({}, sl0.en), gen0 = sl0.gen, valores = {};
    for (const n of pendAj) valores[n] = DISCO.ajustes[n];
    SISTEMA.estado = 'subiendo'; avisarDisco(true);
    const hecho = {};
    await transaccionRama(RAMA_DISCO, async estado => {
      const archivos = {};
      const idx = (await abrirDelSistema(SIS_INDICE, await estado.leer(SIS_INDICE))) || indiceVacio({ gen: gen0 || hex(azar(8)) });
      for (const k of ['partes', 'borrados']) if (!Array.isArray(idx[k])) idx[k] = [];
      for (const k of ['ajustes', 'grandes']) if (!idx[k] || typeof idx[k] !== 'object') idx[k] = {};
      if (gen0 && idx.gen !== gen0 && idx.borrados.includes(gen0)) throw new Error(BORRADO);
      const juntar = debeJuntar(idx);
      const aEscribir = juntar ? [...DISCO.registros.values()] : regs;
      let num = idx.partes.reduce((m, p) => Math.max(m, parseInt(p.nombre, 10) || 0), 0);
      const nuevas = [];
      for (const grupo of enPartes(aEscribir)) {
        const nombre = String(++num).padStart(6, '0') + '.enc';
        archivos[SIS_DIR + nombre] = await sellarSistema(SIS_DIR + nombre, { registros: grupo });
        nuevas.push({ nombre, n: grupo.length });
      }
      if (juntar) for (const p of idx.partes) archivos[SIS_DIR + p.nombre] = null;
      idx.partes = (juntar ? [] : idx.partes).concat(nuevas);
      // Los documentos: sus propias partes, que se juntan igual.
      if (!Array.isArray(idx.docs)) idx.docs = [];
      const juntarD = debeJuntarDocs(idx);
      let numD = idx.docs.reduce((m, p) => Math.max(m, parseInt(p.nombre, 10) || 0), 0);
      const nuevasD = [];
      for (const grupo of enPartes(juntarD ? [...DISCO.docs.values()] : regsD)) {
        const nombre = String(++numD).padStart(6, '0') + '.enc';
        archivos[SIS_DOCS + nombre] = await sellarSistema(SIS_DOCS + nombre, { documentos: grupo });
        nuevasD.push({ nombre, n: grupo.length });
      }
      if (juntarD) for (const p of idx.docs) archivos[SIS_DOCS + p.nombre] = null;
      idx.docs = (juntarD ? [] : idx.docs).concat(nuevasD);
      for (const n of pendAj) {
        if (valores[n] === undefined) continue;
        if (SIS_CHICOS.includes(n)) {
          const r = idx.ajustes[n];
          if (JUNTAR[n]) idx.ajustes[n] = { en: r && masNuevo(r.en, ajEn[n]) ? r.en : ajEn[n], valor: JUNTAR[n](r && r.valor, valores[n]) };
          else if (!r || masNuevo(ajEn[n], r.en)) idx.ajustes[n] = { en: ajEn[n], valor: valores[n] };
        } else if (!idx.grandes[n] || masNuevo(ajEn[n], idx.grandes[n].en)) {
          archivos[SIS_DIR + n + '.enc'] = await sellarSistema(SIS_DIR + n + '.enc', { valor: valores[n] });
          idx.grandes[n] = { en: ajEn[n] };
        }
      }
      idx.en = ahora();
      archivos[SIS_INDICE] = await sellarSistema(SIS_INDICE, idx);
      Object.assign(hecho, { idx, nuevas, juntar, nuevasD, juntarD });
      return archivos;
    }, 'Diagnóstico del disco');
    // Guardado: lo que no cambió mientras subía deja de estar pendiente.
    const listos = rutas.filter(r => { const x = DISCO.registros.get(r); return x && x.en === ens.get(r); });
    const ks = await Promise.all(listos.map(claveDeRuta));
    if (ks.length) await txVarios(['subir'], t => { for (const k of ks) t.objectStore('subir').delete(k); });
    for (const r of listos) DISCO.pendientes.delete(r);
    const listosD = rutasD.filter(r => { const x = DISCO.docs.get(r); return x && x.en === ensD.get(r); });
    const ksD = await Promise.all(listosD.map(claveDeRuta));
    if (ksD.length) await txDocs(['subir'], 'readwrite', t => { for (const k of ksD) t.objectStore('subir').delete(k); });
    for (const r of listosD) DISCO.pendDocs.delete(r);
    ULTIMO_INDICE = hecho.idx;
    const sl = sisLocal();   // de nuevo: mientras subía, otra acción pudo volver a leer los ajustes
    const traidasAntes = hecho.juntar ? [] : sl.traidas;
    // Las partes de otras computadoras que todavía no se trajeron siguen sin traer; las propias ya están acá.
    sl.traidas = [...new Set(traidasAntes.filter(n => hecho.idx.partes.some(p => p.nombre === n)).concat(hecho.nuevas.map(p => p.nombre)))];
    sl.traidasDocs = [...new Set((hecho.juntarD ? [] : sl.traidasDocs).filter(n => hecho.idx.docs.some(p => p.nombre === n)).concat(hecho.nuevasD.map(p => p.nombre)))];
    sl.gen = hecho.idx.gen;
    sl.pend = sl.pend.filter(n => !(pendAj.includes(n) && sl.en[n] === ajEn[n]));
    sl.ok = ahora();
    await guardarSisLocal();
    // Lo más nuevo de allá (las respuestas de otra computadora, un resumen) se trae ya; las partes, en el próximo traer.
    if (await aplicarAjustes(hecho.idx)) { try { await nuevoSello(); } catch (e) { /* las otras pestañas lo leen igual al traer */ } }
    if (!discoTrabajando() && (hecho.idx.partes.some(p => !sl.traidas.includes(p.nombre)) || hecho.idx.docs.some(p => !sl.traidasDocs.includes(p.nombre)))) SISTEMA.otraVez = true;
  }
  // ── El resultado del disco, para todos (Balta, 17/12/2026) ──
  /*
   * La resolución leída del disco de SIPO da el resultado en lugar de la estimación de la planilla (planillaEnVista). Para
   * que todos vean las mismas cifras (Consulta, otra computadora sin el disco, cualquier perfil), una computadora de
   * administración con lo mirado al día con el sistema escribe datos/disco_resultados.enc, cifrado con la DEK como el resto
   * de datos/: de cada expediente, la fecha de posesión que leyeron las reglas, su precisión y su origen, el tipo corto, la
   * página de la fecha y las de la resolución, y las reglas con que se miró. Nunca un nombre, una ruta ni texto. Todos lo
   * leen al traer los datos (cargarTodo).
   * Se escribe solo cuando cambia, al terminar una sincronización con el sistema sin corrida en marcha, sin nada por
   * subir y con todas las partes del sistema traídas (después de una corrida, al abrir la caja, al traer lo de otra
   * computadora). Nunca pisa uno armado con lo del sistema más nuevo (sistema: la fecha del índice de la rama «disco» que
   * se usó). Después de escribirlo, el Tablero vuelve a pedir los datos (evento «pierri-resultados-disco»).
   */
  const RES = { estado: null, error: '', firmaPub: null, dePub: undefined, calc: null };
  function resultadosParaPublicar() {
    return memoDisco('resultadosDisco', () => {
      const S = window.PierriSIA, exp = {};
      for (const x of window.PierriDisco.resultadosLeidos([...DISCO.registros.values()], window.PierriCore)) {
        const e = S.canonExpediente(x.expediente); if (!e || exp[e]) continue;
        const o = { f: x.fecha, p: x.precision, o: x.origen };
        if (x.tipo) o.t = x.tipo; if (x.global != null) o.g = x.global; if (x.desde != null) o.d = x.desde; if (x.hasta != null) o.h = x.hasta; if (x.v) o.v = x.v; if (x.ref_posterior) o.r = 1;
        exp[e] = o;
      }
      return { exp, firma: firmaResultados(exp), n: Object.keys(exp).length };
    });
  }
  function firmaResultados(exp) {
    let h = 0x811c9dc5, n = 0;
    const f = window.PierriDisco.fnv1a;
    for (const k of Object.keys(exp || {}).sort()) { h = (h ^ f(k + JSON.stringify(exp[k]))) >>> 0; h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0; n++; }
    return n + ':' + h.toString(16);
  }
  /** La firma de lo publicado que tiene esta pestaña (lo trae cargarTodo o lo deja guardarUno). */
  function firmaPublicada() {
    const pub = CACHE && CACHE.discoRes;
    if (RES.dePub !== pub) { RES.dePub = pub; RES.firmaPub = pub ? firmaResultados(pub.exp) : null; }
    return RES.firmaPub;
  }
  const MAS_NUEVO = 'hay uno más nuevo';
  async function publicarResultados() {
    const s = SESION;
    if (!s || !puede(s, 'administrar') || !tokenGuardado() || !CACHE || CACHE.dek !== s.dek) return;
    if (DISCO.estado !== 'listo' || discoTrabajando() || hayParaSubir()) return;
    const idx = ULTIMO_INDICE, traidas = new Set(sisLocal().traidas);
    if (!idx || !Array.isArray(idx.partes) || !idx.partes.every(p => traidas.has(p.nombre))) return;
    const x = conLoDeIA(resultadosParaPublicar()), pub = CACHE.discoRes;
    if (firmaPublicada() === x.firma) { RES.estado = 'listo'; RES.error = ''; return; }
    if (pub && pub.sistema && idx.en && String(pub.sistema) > String(idx.en)) return;   // otra computadora publicó con lo más nuevo
    if (!pub && !x.n) { RES.estado = 'listo'; return; }   // nada que publicar
    RES.estado = 'publicando'; RES.error = ''; avisarDisco(true);
    try {
      await guardarUno(s, 'discoRes', viejo => {
        if (viejo && viejo.sistema && idx.en && String(viejo.sistema) > String(idx.en)) throw new Error(MAS_NUEVO);
        return { v: 1, en: ahora(), por: s.usuario, sistema: idx.en || null, reglas: window.PierriDisco.VERSION_REGLAS, n: x.n, exp: x.exp };
      }, 'resultados_disco', `el resultado de lo leído en el disco: ${miles(x.n)} ${x.n === 1 ? 'expediente' : 'expedientes'}`);
      RES.estado = 'listo';
      try { window.dispatchEvent(new CustomEvent('pierri-resultados-disco', { detail: { n: x.n } })); } catch (e) { /* sin pantalla */ }
    } catch (e) {
      // Otra computadora publicó con lo más nuevo del sistema: se vuelve a traer todo (y el Tablero, los datos).
      if (e && e.message === MAS_NUEVO) { RES.estado = 'listo'; CACHE = null; try { window.dispatchEvent(new CustomEvent('pierri-resultados-disco', { detail: {} })); } catch (x) { /* sin pantalla */ } return; }
      RES.estado = 'error'; RES.error = (e && e.message) || 'no se pudo';
      programarSistema(SUBIDA.reintentosMs[0], true);
    } finally { avisarDisco(true); }
  }
  /** Para el panel: lo publicado (cuántos, cuándo) y si lo de esta computadora ya está publicado. */
  function fotoResultados() {
    const pub = CACHE && CACHE.discoRes;
    let alDia = null;
    try { if (DISCO.db && DISCO.estado === 'listo' && !discoTrabajando()) alDia = firmaPublicada() === conLoDeIA(resultadosParaPublicar()).firma; } catch (e) { alDia = null; }
    return { estado: RES.estado, error: RES.error, en: pub ? pub.en || null : null, n: pub ? Number(pub.n) || Object.keys(pub.exp || {}).length : 0, alDia, conToken: !!tokenGuardado() };
  }
  // ── La declaración jurada leída por texto, para todos (Balta, 21/12/2026) ──
  /*
   * Lo mismo que el resultado del disco, en un archivo hermano: datos/disco_ddjj.enc, cifrado con la DEK. De cada
   * expediente, la fecha que DECLARA quien inicia el trámite en la declaración jurada, leída por texto (ddjjLeidas): f, p,
   * o, la página de la frase (g) y la de la declaración (j), la regla (k) y la versión (v). Nunca un nombre, una ruta ni
   * texto. Lo usa planillaEnVista (PierriSIA.registroDeDdjj) cuando no hay resolución leída. Se escribe solo si cambió, en
   * las mismas condiciones que disco_resultados.enc, y avisa con el mismo evento.
   */
  const RES_DJ = { estado: null, error: '', firmaPub: null, dePub: undefined };
  function ddjjParaPublicar() {
    return memoDisco('ddjjPublicar', () => {
      const S = window.PierriSIA, exp = {};
      for (const x of window.PierriDisco.ddjjLeidas([...DISCO.registros.values()])) {
        const e = S.canonExpediente(x.expediente); if (!e || exp[e]) continue;
        const o = { f: x.f, p: x.p, o: x.o, v: window.PierriDisco.VERSION_DDJJ };
        if (x.global != null) o.g = x.global; if (x.dj != null) o.j = x.dj; if (x.regla) o.k = x.regla;
        exp[e] = o;
      }
      return { exp, firma: firmaResultados(exp), n: Object.keys(exp).length };
    });
  }
  function firmaDdjjPublicada() {
    const pub = CACHE && CACHE.discoDj;
    if (RES_DJ.dePub !== pub) { RES_DJ.dePub = pub; RES_DJ.firmaPub = pub ? firmaResultados(pub.exp) : null; }
    return RES_DJ.firmaPub;
  }
  async function publicarDdjj() {
    const s = SESION;
    if (!s || !puede(s, 'administrar') || !tokenGuardado() || !CACHE || CACHE.dek !== s.dek) return;
    if (DISCO.estado !== 'listo' || discoTrabajando() || hayParaSubir()) return;
    const idx = ULTIMO_INDICE, traidas = new Set(sisLocal().traidas);
    if (!idx || !Array.isArray(idx.partes) || !idx.partes.every(p => traidas.has(p.nombre))) return;
    const x = ddjjParaPublicar(), pub = CACHE.discoDj;
    if (firmaDdjjPublicada() === x.firma) { RES_DJ.estado = 'listo'; RES_DJ.error = ''; return; }
    if (pub && pub.sistema && idx.en && String(pub.sistema) > String(idx.en)) return;
    if (!pub && !x.n) { RES_DJ.estado = 'listo'; return; }
    RES_DJ.estado = 'publicando'; RES_DJ.error = ''; avisarDisco(true);
    try {
      await guardarUno(s, 'discoDj', viejo => {
        if (viejo && viejo.sistema && idx.en && String(viejo.sistema) > String(idx.en)) throw new Error(MAS_NUEVO);
        return { v: 1, en: ahora(), por: s.usuario, sistema: idx.en || null, reglas: window.PierriDisco.VERSION_DDJJ, n: x.n, exp: x.exp };
      }, 'ddjj_disco', `la declaración jurada leída por texto en el disco: ${miles(x.n)} ${x.n === 1 ? 'expediente' : 'expedientes'}`);
      RES_DJ.estado = 'listo';
      try { window.dispatchEvent(new CustomEvent('pierri-resultados-disco', { detail: { n: x.n } })); } catch (e) { /* sin pantalla */ }
    } catch (e) {
      if (e && e.message === MAS_NUEVO) { RES_DJ.estado = 'listo'; CACHE = null; try { window.dispatchEvent(new CustomEvent('pierri-resultados-disco', { detail: {} })); } catch (x) { /* sin pantalla */ } return; }
      RES_DJ.estado = 'error'; RES_DJ.error = (e && e.message) || 'no se pudo';
      programarSistema(SUBIDA.reintentosMs[0], true);
    } finally { avisarDisco(true); }
  }
  /** Para el panel: lo publicado de la declaración (cuántos, cuándo), si está al día y cuántas faltan leer. */
  function fotoDdjj() {
    const pub = CACHE && CACHE.discoDj;
    let alDia = null;
    try { if (DISCO.db && DISCO.estado === 'listo' && !discoTrabajando()) alDia = firmaDdjjPublicada() === ddjjParaPublicar().firma; } catch (e) { alDia = null; }
    return { estado: RES_DJ.estado, error: RES_DJ.error, en: pub ? pub.en || null : null, n: pub ? Number(pub.n) || Object.keys(pub.exp || {}).length : 0, alDia, conToken: !!tokenGuardado() };
  }
  /**
   * El punto 20 del resumen: la declaración leída contra la estimación de la planilla (compararConDisco, la misma cuenta que
   * el punto 16) y contra la resolución leída por texto donde están las dos, con el criterio configurado. Solo cifras.
   */
  function contraDdjj(c, regs) {
    const PD = window.PierriDisco, S = window.PierriSIA, P = window.PierriCore, cfg = cfgDe(c);
    const leidas = PD.ddjjLeidas(regs);
    if (!leidas.length) return null;
    const filas = (c && c.sia && c.sia.filas) || [];
    // compararConDisco calcula la fecha con calcularPoseeDesde: se le pasa la fecha ya calculada, como fecha de inicio.
    const lect = leidas.map(x => ({ expediente: x.expediente, tipo: 'INSCRIPCION', posesion: { fecha_inicio_declarada: x.f } }));
    const planilla = filas.length ? cifrasContraPlanilla(S.compararConDisco(lect, new Map(filas.map(f => [f.expediente, f])), cfg, tabla())) : null;
    const res = new Map(PD.posesionesLeidas(regs).lecturas.map(l => [S.canonExpediente(l.expediente), l]));
    const rs = { comparadas: 0, coinciden: 0, mediana: null }, difs = [];
    for (const x of leidas) {
      const l = res.get(S.canonExpediente(x.expediente)); if (!l) continue;
      const pd = P.calcularPoseeDesde(l.posesion); if (!pd || !pd.fecha) continue;
      const a = P.evaluarElegibilidad(pd.fecha, cfg), b = P.evaluarElegibilidad(P.parseFecha(x.f), cfg);
      rs.comparadas++; if (a.estado === b.estado) rs.coinciden++;
      difs.push(Number(x.f.slice(0, 4)) - pd.fecha.getUTCFullYear());
    }
    if (difs.length) { difs.sort((a, b) => a - b); rs.mediana = difs[Math.floor(difs.length / 2)]; }
    return { planilla, resolucion: rs.comparadas ? rs : null };
  }
  /** Para el panel: cómo está el guardado en el sistema. */
  function fotoSistema() {
    const sl = DISCO.ajustes.sistema || {}, pend = Array.isArray(sl.pend) ? sl.pend : [];
    return { estado: SISTEMA.estado, ok: sl.ok || null, error: SISTEMA.error, avance: SISTEMA.avance, expedientes: DISCO.pendientes.size, documentos: DISCO.pendDocs.size,
      respuestas: pend.includes('revision'), otros: pend.filter(n => n !== 'revision'), conToken: !!tokenGuardado() };
  }
  /**
   * Una acción del panel a la vez en esta pestaña. Un segundo toque mientras arranca la primera (el permiso, los testigos,
   * la planilla) pediría el candado que ya tiene esta misma pestaña, y el aviso diría «otra pestaña».
   */
  function unaPorVez(fn) {
    return async (...a) => {
      if (DISCO.arrancando) throw new Error('Esperá un momento: todavía está arrancando lo que tocaste antes.');
      DISCO.arrancando = true;
      try { return await fn(...a); } finally { DISCO.arrancando = false; }
    };
  }
  const disco = { sincronizar: () => sincronizar().then(fotoDisco), abrir: abrirPanelDisco, foto: fotoDisco, elegirCarpeta: unaPorVez(elegirCarpetaDisco), carpetaDeLista: unaPorVez(carpetaDeListaDisco),
    preferir: preferirDisco, correr: unaPorVez(correrDisco), pausar: pausarDisco, cargarListado: unaPorVez(cargarListadoDisco),
    armarResumen: unaPorVez(armarResumenDisco), borrar: unaPorVez(borrarDisco), trabajando: discoTrabajando, procesosRapido,
    revision: revisionDisco, responder: responderRevision, pagina: paginaRevision, fecha: fechaRevision, planilla: planillaContraDisco,
    correrDocumentos: unaPorVez(correrDocumentos), documentos: documentosDe, tienen: tienenDe, requisitos: requisitosDe, enDisco: enDiscoDe, paginaDocumento, emplazados: emplazadosDe, dominios: dominiosDe,
    pilotoPlan: planPiloto, pilotoCorrer: unaPorVez(correrPiloto), pilotoPausar: pausarPiloto,
    iaDiscoPlan: planIAD, iaDiscoCorrer: unaPorVez(correrIAD), iaDiscoPausar: pausarIAD,
    iaDiscoCola: () => { exigir('administrar'); return structuredClone(colaIAD()); },
    pilotoMuestra: async () => structuredClone((await muestraPilotoAhora(exigir('administrar'))).items) };

  // Cerrar la pestaña con PDF leídos sin guardar, mientras se lee o se sube una tanda, o mientras se mira el disco: el navegador pregunta antes.
  window.addEventListener('beforeunload', e => { if (SESION && (hayPendiente() || OCUPADO > 0 || discoTrabajando())) { e.preventDefault(); e.returnValue = ''; } });

  // ───────────── Rutas que pide el Tablero ─────────────
  async function api(ruta, opciones) {
    const o = opciones || {}, metodo = (o.method || 'GET').toUpperCase();
    const url = new URL(ruta, location.href), p = url.pathname.replace(/^.*\/api\//, '/api/');
    const cuerpoJSON = () => { try { return JSON.parse(typeof o.body === 'string' ? o.body : '{}'); } catch (e) { return {}; } };
    switch (p) {
      case '/api/yo': {
        let s = sesion();
        if (!s && await retomarSesion()) s = sesion();   // la sesión guardada en esta computadora, si sigue valiendo
        if (!s) {
          if (!(await leerPublicado(RUTAS.usuarios))) return { sin_usuarios: true };
          throw new Error('Tenés que ingresar.');
        }
        if (vencida(s)) throw cortarVencida();
        return { usuario: s.usuario, nombre: s.nombre, rol: s.rol, rol_nombre: ROLES[s.rol] || s.rol, debe_cambiar: false, vence: s.vence || undefined,
          web_token: s.rol === 'admin' ? !!tokenGuardado() : undefined,
          permisos: Object.fromEntries(Object.keys(PERMISOS).map(k => [k, puede(s, k)])) };
      }
      case '/api/login': return login(cuerpoJSON());
      case '/api/logout': guardarSesion(null); CACHE = null; perderPendiente(); await olvidarSesion(); return { ok: true };
      case '/api/clave': return cambiarClavePropia(cuerpoJSON());
      case '/api/usuarios': return usuarios(metodo, cuerpoJSON());
      case '/api/datos': return datos();
      case '/api/web/recargar': exigir('ver'); CACHE = null; return datos();   // volver a traer lo guardado (lo que cargaron otros)
      case '/api/config': {
        const c = cuerpoJSON();
        return ('key' in c || 'modelo' in c) ? configModelo(c) : fijarCriterio(c);
      }
      case '/api/auditoria': return auditoria();
      case '/api/pdf': return recibirPDF(o.body, url.searchParams.get('nombre'));
      case '/api/revision': return revisar(cuerpoJSON());
      case '/api/inmueble': return otroInmueble(cuerpoJSON());
      case '/api/padron': return cargarPadron(o.body, url.searchParams.get('nombre'));
      case '/api/inventario': return cargarInventario(o.body, url.searchParams.get('nombre'));
      case '/api/inventario/ubicar': return ubicarInventario(url.searchParams.get('maximo'));
      case '/api/inventario/localidades': return inventarioLocalidades();
      case '/api/catastro': return catastro(url.searchParams.get('maximo'));
      case '/api/web/sia': return cargarSIA(o.body, url.searchParams.get('nombre'));
      case '/api/archivos': return archivos();
      case '/api/web/inicial': return inicial(cuerpoJSON());
      case '/api/web/importar': return importar(o.body, url.searchParams.get('nombre'));
      case '/api/web/guardar': return guardarPendiente();
      case '/api/web/pdf': return verPDF(url.searchParams.get('h'));
      case '/api/web/instrucciones': return cargarInstrucciones(o.body);
      case '/api/completar': return completar();
      case '/api/web/controlar': return controlar();
      case '/api/web/token': return token(metodo, cuerpoJSON());
      default:
        throw new Error('Esto todavía no está en la versión web.');
    }
  }

  window.PIERRI_WEB = { api, repo: REPO, version: 3, pdfjs, ocupado: () => OCUPADO > 0, pendientes: hayPendiente, cuantosPendientes, catastroCaido,
    modeloSalteada: salteada, modeloSinGuardar: () => ({ resoluciones: Object.keys(PEND_MODELO.registros).length, tokens: PEND_MODELO.tokens }),
    paraControlar, disco };
})();
