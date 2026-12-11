// =========================================================
// UbaDomi — servidor (sin dependencias)
//   - Sirve la página (index.html) y el panel del operador (operador.html)
//   - API de chat cliente <-> equipo UbaDomi con eventos en tiempo real (SSE)
//   - Guarda conversaciones y pedidos en datos/conversaciones.json
// Uso:  npm start   ->  http://localhost:8080   (panel: /operador.html)
// =========================================================
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const vm = require("vm");
const crearWhatsApp = require("./whatsapp");
const crearBot = require("./bot");
let wa = null, bot = null; // se crean más abajo, cuando todo lo que usan ya existe

const PUERTO = Number(process.env.PORT) || 8080;
const RAIZ = __dirname;
const PRODUCCION = process.env.NODE_ENV === "production";
// En el hosting los datos y las fotos subidas van en un disco persistente (UBADOMI_DISCO=/var/data),
// porque la carpeta del código se reemplaza en cada despliegue. En el computador quedan junto al código.
const DISCO = process.env.UBADOMI_DISCO ? path.resolve(process.env.UBADOMI_DISCO) : null;
const DIR_DATOS = DISCO ? path.join(DISCO, "datos") : path.join(RAIZ, "datos");
const ARCH_CONV = path.join(DIR_DATOS, "conversaciones.json");
const ARCH_CLAVE = path.join(DIR_DATOS, "clave-operador.txt");
const DIR_FOTOS = DISCO ? path.join(DISCO, "fotos") : path.join(RAIZ, "fotos"); // fotos de aliados y productos (públicas)
fs.mkdirSync(DIR_FOTOS, { recursive: true });

// una foto válida: subida al servidor (fotos/xxx.webp) o una URL https
const limpiarFoto = (v) => {
  const s = String(v || "").trim();
  if (/^fotos\/[\w-]{6,40}\.(webp|jpg|png)$/.test(s)) return s;
  if (/^https:\/\/[^\s"'<>]{8,500}$/.test(s)) return s;
  return "";
};
// tipo real del archivo por sus primeros bytes (no se confía en lo que dice el navegador)
function tipoImagen(buf) {
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length > 8 && buf.toString("hex", 0, 8) === "89504e470d0a1a0a") return "png";
  return null;
}
// lee el cuerpo binario; si se pasa del máximo deja de guardarlo pero lo termina de leer,
// para poder responder un error claro en vez de cortar la conexión
function leerBinario(req, max) {
  return new Promise((resolve, reject) => {
    const partes = []; let total = 0;
    req.on("data", (c) => { total += c.length; if (total <= max) partes.push(c); });
    req.on("end", () => (total > max ? reject(Object.assign(new Error(`La imagen pesa más de ${Math.round(max / 1048576)} MB.`), { status: 413 })) : resolve(Buffer.concat(partes))));
    req.on("error", reject);
  });
}
const ESTADOS = ["Creado", "Aceptado", "En preparación", "Listo", "Asignado", "En camino", "Entregado"];

const TIPOS = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8", ".txt": "text/plain; charset=utf-8"
};
// archivos que nunca se sirven por la web
const PRIVADOS = new Set(["servidor.js", "bot.js", "whatsapp.js", "actualizar-osm.js", "package.json", "package-lock.json", "README.md", "skills-lock.json", "render.yaml", "Procfile"]);

/* ---------------- Configuración compartida con el navegador ---------------- */
// config.js y restaurantes.js son archivos del navegador; el servidor los lee con los mismos
// datos para no confiar en los precios ni en los comercios que mande el cliente
function leerArchivoNavegador(archivo) {
  const caja = { window: {} };
  try { vm.runInNewContext(fs.readFileSync(path.join(RAIZ, archivo), "utf8"), caja, { timeout: 1000 }); }
  catch (e) { console.error(`No se pudo leer ${archivo}:`, e.message); }
  return caja.window;
}
const CFG = leerArchivoNavegador("config.js").CONFIG || {};
const DATOS_NAVEGADOR = leerArchivoNavegador("restaurantes.js");
const ALIADOS_INICIALES = DATOS_NAVEGADOR.RESTAURANTES_MANUALES || [];
const BARRIOS = DATOS_NAVEGADOR.BARRIOS_UBATE || {};
// restaurantes del municipio sin menú (copia de OpenStreetMap), para que el asistente los conozca
let OTROS_RESTAURANTES = [];
try {
  const osm = JSON.parse(fs.readFileSync(path.join(RAIZ, "restaurantes-osm.json"), "utf8"));
  const TIPOS_OSM = { restaurant: "restaurante", fast_food: "comida rápida", cafe: "café", bakery: "panadería", ice_cream: "heladería", pub: "bar" };
  OTROS_RESTAURANTES = (osm.elements || []).filter((e) => e.tags && e.tags.name).map((e) => ({
    nombre: String(e.tags.name), tipo: [TIPOS_OSM[e.tags.amenity] || TIPOS_OSM[e.tags.shop] || "restaurante", e.tags.cuisine].filter(Boolean).join(", ")
  }));
} catch (e) { /* sin copia de OpenStreetMap */ }
// + los negocios de la lista de UbaDomi (restaurantes-locales.json) que no estén ya
try {
  const locales = JSON.parse(fs.readFileSync(path.join(RAIZ, "restaurantes-locales.json"), "utf8"));
  const TIPOS_LOC = { restaurante: "restaurante", rapida: "comida rápida", pizza: "pizzería", pollo: "asadero / carnes", cafe: "café", panaderia: "panadería", helados: "heladería", tienda: "tienda" };
  const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const ya = new Set(OTROS_RESTAURANTES.map((o) => norm(o.nombre)));
  for (const r of locales.lista || []) {
    if (!r || !r.nombre || ya.has(norm(r.nombre))) continue;
    OTROS_RESTAURANTES.push({ nombre: String(r.nombre), tipo: [TIPOS_LOC[r.categoria] || "restaurante", r.cocina].filter(Boolean).join(", ") });
  }
} catch (e) { /* sin lista local */ }
const ENVIO_DEFECTO = Number.isFinite(CFG.COSTO_ENVIO_DEFECTO) ? CFG.COSTO_ENVIO_DEFECTO : 2000;
// Modo demostración: botón de pedido de prueba, controles para avanzar el pedido y comercios ficticios.
// Se decide en config.js (MODO_DEMO) y se puede forzar con la variable UBADOMI_DEMO=0 / 1.
const ENV_DEMO = (process.env.UBADOMI_DEMO || "").trim();
const MODO_DEMO = ENV_DEMO ? !/^(0|false|no)$/i.test(ENV_DEMO) : CFG.MODO_DEMO !== false;

// Detrás del proxy del hosting (Render, Railway…) la IP real del visitante llega en X-Forwarded-For.
// UBADOMI_PROXY = cuántos proxies de confianza hay delante (normalmente 1). Sin la variable se usa la IP directa.
const SALTOS_PROXY = Math.max(0, Math.min(5, Number(process.env.UBADOMI_PROXY) || 0));
function ipDe(req) {
  if (SALTOS_PROXY) {
    const lista = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    // se cuenta desde la derecha: esas entradas las agregó el proxy y el visitante no las puede falsificar
    if (lista.length >= SALTOS_PROXY) return lista[lista.length - SALTOS_PROXY];
  }
  return req.socket.remoteAddress || "?";
}

/* ---------------- Datos ---------------- */
fs.mkdirSync(DIR_DATOS, { recursive: true });

let CLAVE = (process.env.UBADOMI_CLAVE || "").trim();
if (CLAVE && CLAVE.length < 12) {
  console.error("\n  ⚠️  UBADOMI_CLAVE es muy corta: usa al menos 12 caracteres (letras, números y símbolos).\n");
  if (PRODUCCION) process.exit(1);
}
if (!CLAVE && PRODUCCION) {
  console.error("\n  ⚠️  En producción define la variable UBADOMI_CLAVE con la clave del operador.\n");
  process.exit(1);
}
if (!CLAVE) {
  if (fs.existsSync(ARCH_CLAVE)) CLAVE = fs.readFileSync(ARCH_CLAVE, "utf8").trim();
  if (!CLAVE) { CLAVE = crypto.randomBytes(6).toString("base64url"); fs.writeFileSync(ARCH_CLAVE, CLAVE); }
}

let convs = {};
try { convs = JSON.parse(fs.readFileSync(ARCH_CONV, "utf8")); } catch (e) { convs = {}; }

let timerGuardar = null;
function guardar() {
  clearTimeout(timerGuardar);
  timerGuardar = setTimeout(() => {
    const tmp = ARCH_CONV + ".tmp";
    fs.writeFile(tmp, JSON.stringify(convs, null, 1), (err) => {
      if (err) return console.error("No se pudo guardar:", err.message);
      fs.rename(tmp, ARCH_CONV, (e) => e && console.error("No se pudo guardar:", e.message));
    });
  }, 300);
}

/* ---------------- Utilidades ---------------- */
const id = (n = 9) => crypto.randomBytes(n).toString("base64url");
const txt = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
const num = (v, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null; };
const coord = (lat, lng) => {
  // null o vacío = sin ubicación (Number(null) daría 0, un punto en el océano)
  if (lat == null || lng == null || lat === "" || lng === "") return null;
  const a = num(lat, -90, 90), b = num(lng, -180, 180);
  return a != null && b != null ? [a, b] : null;
};
function iguales(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function json(res, code, datos) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(datos));
}
function leerCuerpo(req) {
  // solo JSON: obliga al navegador a pedir permiso (CORS) antes de enviar desde otra página
  if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) {
    req.resume();
    return Promise.reject(Object.assign(new Error("Se esperaba JSON."), { status: 415 }));
  }
  return new Promise((resolve, reject) => {
    let datos = "";
    req.on("data", (c) => { datos += c; if (datos.length > 64 * 1024) { reject(Object.assign(new Error("Cuerpo muy grande"), { status: 413 })); req.destroy(); } });
    req.on("end", () => { try { resolve(datos ? JSON.parse(datos) : {}); } catch (e) { reject(new Error("JSON inválido")); } });
    req.on("error", reject);
  });
}

function limpiarComercio(c) {
  if (!c || typeof c !== "object") return null;
  const nombre = txt(c.nombre, 120);
  if (!nombre) return null;
  return { id: txt(c.id, 80), nombre, telefono: txt(c.telefono, 40), direccion: txt(c.direccion, 160), pos: coord(c.lat, c.lng) };
}
function limpiarDireccion(d) {
  if (!d || typeof d !== "object") return null;
  const detalle = txt(d.detalle, 200);
  if (!detalle) return null;
  return { barrio: txt(d.barrio, 60), detalle, pos: coord(d.lat, d.lng) };
}
function limpiarItems(items) {
  return (Array.isArray(items) ? items : []).slice(0, 40).map((i) => ({
    nombre: txt(i && i.nombre, 120),
    // sin cantidad o sin precio queda null (Number(null) sería 0 y saldría «$0» al cliente)
    qty: i && i.qty != null && i.qty !== "" ? num(i.qty, 1, 99) : null,
    precio: i && i.precio != null && i.precio !== "" ? num(i.precio, 0, 10_000_000) : null
  })).filter((i) => i.nombre);
}

/* ---------------- Vistas de una conversación ---------------- */
const pedidoActivo = (p) => !!(p && p.estadoIdx < 6 && !p.cancelado);
const nombreEstado = (p) => (p.cancelado ? "Cancelado" : ESTADOS[p.estadoIdx]);

function vistaCliente(c) {
  return {
    id: c.id, cliente: c.cliente, direccion: c.direccion, pedido: c.pedido,
    historial: (c.historial || []).slice(-20),
    mensajes: c.mensajes, noLeidos: c.noLeidosCliente
  };
}
function resumen(c) {
  const ult = c.mensajes[c.mensajes.length - 1];
  return {
    id: c.id, cliente: c.cliente, actualizado: c.actualizado, noLeidos: c.noLeidosOperador,
    ultimo: ult ? { de: ult.de, texto: ult.texto.slice(0, 90), t: ult.t, bot: !!ult.bot } : null,
    comercio: c.pedido ? c.pedido.comercio.nombre : c.comercioInteres ? c.comercioInteres.nombre : null,
    estado: c.pedido ? nombreEstado(c.pedido) : null,
    activo: pedidoActivo(c.pedido),
    canal: c.canal || "web",
    bot: bot && bot.activo ? (c.bot && c.bot.pausado ? "pausado" : "activo") : null,
    alerta: c.alerta ? c.alerta.texto.slice(0, 140) : null,
    escribiendo: !!c.escribiendo
  };
}
// guarda el pedido actual en el historial antes de reemplazarlo
function archivarPedido(c) {
  if (!c.pedido) return;
  c.historial = c.historial || [];
  c.historial.push(c.pedido);
  if (c.historial.length > 50) c.historial.splice(0, c.historial.length - 50);
  c.pedido = null;
}

/* ---------------- Comercios aliados (editables desde el panel) ---------------- */
const ARCH_COM = path.join(DIR_DATOS, "comercios.json");
let comercios = null; // null = la página usa restaurantes.js
try { comercios = JSON.parse(fs.readFileSync(ARCH_COM, "utf8")); } catch (e) { comercios = null; }
const CATEGORIAS = ["restaurante", "rapida", "pizza", "pollo", "cafe", "panaderia", "helados", "tienda"];

// Los aliados que la página muestra, con los mismos ids que les da app.js (cargarAliados)
function aliadosVigentes() {
  return (comercios || ALIADOS_INICIALES)
    .filter((r) => r && r.nombre && isFinite(r.lat) && isFinite(r.lng) && r.activo !== false)
    .map((r, i) => Object.assign({}, r, { id: r.id || "a-" + i }))
    .filter((r) => MODO_DEMO || !r.demo);
}

function limpiarAliado(r) {
  if (!r || typeof r !== "object") return null;
  const nombre = txt(r.nombre, 120);
  const pos = coord(r.lat, r.lng);
  if (!nombre || !pos) return null;
  const color = txt(r.color, 160);
  return {
    id: /^[\w-]{1,40}$/.test(String(r.id || "")) ? String(r.id) : "a-" + id(5),
    nombre,
    categoria: CATEGORIAS.includes(r.categoria) ? r.categoria : "restaurante",
    barrio: txt(r.barrio, 60), cocina: txt(r.cocina, 120), descripcion: txt(r.descripcion, 300),
    direccion: txt(r.direccion, 160), telefono: txt(r.telefono, 40), horario: txt(r.horario, 120),
    tiempo: txt(r.tiempo, 30), costoEnvio: num(r.costoEnvio, 0, 50000) || 0,
    lat: pos[0], lng: pos[1],
    color: /^[#(),.%\w\s-]+$/.test(color) ? color : "",
    icono: txt(r.icono, 8), demo: r.demo === true, activo: r.activo !== false, foto: limpiarFoto(r.foto),
    productos: (Array.isArray(r.productos) ? r.productos : []).slice(0, 80).map((p) => ({
      nombre: txt(p && p.nombre, 120), desc: txt(p && p.desc, 300),
      precio: num(p && p.precio, 0, 10_000_000) || 0, emoji: txt(p && p.emoji, 8), foto: limpiarFoto(p && p.foto),
      disponible: !(p && p.disponible === false)
    })).filter((p) => p.nombre)
  };
}

/* ---------------- Resumen para el operador ---------------- */
function calcularResumen() {
  const pedidos = [];
  Object.values(convs).forEach((c) => {
    if (c.pedido) pedidos.push(c.pedido);
    (c.historial || []).forEach((p) => pedidos.push(p));
  });
  const ahora = new Date();
  const inicioHoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate()).getTime();
  const entregado = (p) => p.estadoIdx === 6 && !p.cancelado;
  const bloque = (l) => {
    const ent = l.filter(entregado);
    const ventas = ent.reduce((a, p) => a + (p.total || 0), 0);
    return {
      pedidos: l.length, entregados: ent.length, cancelados: l.filter((p) => p.cancelado).length,
      activos: l.filter(pedidoActivo).length, ventas, ticket: ent.length ? Math.round(ventas / ent.length) : 0,
      domicilios: ent.reduce((a, p) => a + (p.envio || 0), 0)
    };
  };
  const porCom = {};
  pedidos.forEach((p) => {
    const k = p.comercio.nombre;
    porCom[k] = porCom[k] || { nombre: k, pedidos: 0, entregados: 0, ventas: 0 };
    porCom[k].pedidos++;
    if (entregado(p)) { porCom[k].entregados++; porCom[k].ventas += p.total || 0; }
  });
  const dias = [];
  for (let i = 6; i >= 0; i--) {
    const d0 = inicioHoy - i * 864e5, d1 = d0 + 864e5;
    const l = pedidos.filter((p) => p.creado >= d0 && p.creado < d1);
    dias.push({ dia: new Date(d0).toLocaleDateString("es-CO", { weekday: "short", day: "numeric" }), pedidos: l.length, ventas: l.filter(entregado).reduce((a, p) => a + (p.total || 0), 0) });
  }
  const cal = pedidos.filter((p) => p.calificacion);
  return {
    hoy: bloque(pedidos.filter((p) => p.creado >= inicioHoy)),
    total: bloque(pedidos),
    calificacion: { n: cal.length, promedio: cal.length ? +(cal.reduce((a, p) => a + p.calificacion.estrellas, 0) / cal.length).toFixed(1) : null,
      ultimas: cal.sort((a, b) => b.calificacion.t - a.calificacion.t).slice(0, 5).map((p) => ({ comercio: p.comercio.nombre, ...p.calificacion })) },
    porComercio: Object.values(porCom).sort((a, b) => b.pedidos - a.pedidos),
    dias,
    clientes: Object.keys(convs).length
  };
}

function agregarMensaje(c, de, texto, extra) {
  const m = Object.assign({ id: id(6), de, texto, t: Date.now() }, extra || {});
  c.mensajes.push(m);
  if (c.mensajes.length > 600) c.mensajes.splice(0, c.mensajes.length - 600);
  c.actualizado = m.t;
  if (de === "cliente") c.noLeidosOperador++;
  else c.noLeidosCliente++;
  // si el cliente llegó por WhatsApp, todo lo que le escribimos (equipo, asistente o sistema) le llega allá
  if (de !== "cliente" && c.canal === "whatsapp" && wa && wa.activo) {
    wa.texto(c.wa, texto).catch((e) => anotar(c, "No se pudo enviar por WhatsApp" + (e.codigo === 131047 ? " (pasaron más de 24 h desde el último mensaje del cliente)" : "") + ": " + e.message));
  }
  return m;
}
// nota interna (solo la ve el equipo)
function anotar(c, texto) {
  c.notas = c.notas || [];
  c.notas.push({ texto: String(texto).slice(0, 1000), t: Date.now(), auto: true });
  avisar(c);
}
// algo que el equipo debe atender: resalta la conversación en el panel y suena
function alertaOperador(c, texto) {
  c.alerta = { texto: String(texto).slice(0, 1000), t: Date.now() };
  anotar(c, texto);
}
// «escribiendo…» del asistente, en la página del cliente y en el panel
function escribiendo(c, activo) {
  c.escribiendo = !!activo;
  const set = sseClientes.get(c.id);
  if (set) set.forEach((r) => enviarSSE(r, { tipo: "escribiendo", activo: !!activo }));
  sseOperadores.forEach((r) => enviarSSE(r, { tipo: "actualizar", conv: resumen(c) }));
}

function textoPedido(p) {
  const lineas = p.items.map((i) => `• ${i.qty ? i.qty + "x " : ""}${i.nombre}${i.precio != null && i.qty ? " — $" + (i.precio * i.qty).toLocaleString("es-CO") : ""}`);
  return `Pedido #${p.id} en ${p.comercio.nombre}\n${lineas.join("\n")}\nDomicilio: $${p.envio.toLocaleString("es-CO")}\nTotal: $${p.total.toLocaleString("es-CO")} (efectivo)`;
}

/* ---------------- Reglas del pedido (las usan la página, el asistente y el restaurante) ---------------- */
// Pedido a un aliado: comercio, precios y domicilio salen del menú del servidor, nunca de quien lo pide
function crearPedidoAliado(c, { comercioId, items: itemsCrudos, direccion: dirCruda, notas, origen }) {
  const items = limpiarItems(itemsCrudos);
  const direccion = limpiarDireccion(dirCruda) || c.direccion;
  if (!comercioId || !items.length || !direccion) return { status: 400, error: "El pedido necesita comercio, productos y dirección." };
  const aliado = aliadosVigentes().find((a) => String(a.id) === String(comercioId));
  if (!aliado) return { status: 400, error: "Este comercio ya no recibe pedidos en línea. Escríbenos por el chat y te ayudamos." };
  const menu = new Map((Array.isArray(aliado.productos) ? aliado.productos : []).map((x) => [txt(x && x.nombre, 120), x]));
  for (const i of items) {
    const prod = menu.get(i.nombre);
    if (!prod || prod.disponible === false) return { status: 409, error: `«${i.nombre}» ya no está disponible. Actualiza la página y revisa tu carrito.` };
    i.precio = num(prod.precio, 0, 10_000_000) || 0;
    i.qty = i.qty || 1;
  }
  if (pedidoActivo(c.pedido)) return { status: 409, error: `Ya tienes el pedido #${c.pedido.id} en curso. Escríbenos por el chat si quieres agregar algo.` };
  const comercio = { id: String(aliado.id), nombre: txt(aliado.nombre, 120), telefono: txt(aliado.telefono, 40), direccion: txt(aliado.direccion, 160), pos: coord(aliado.lat, aliado.lng) };
  archivarPedido(c);
  const subtotal = items.reduce((a, i) => a + i.precio * i.qty, 0);
  const envio = num(Number.isFinite(aliado.costoEnvio) ? aliado.costoEnvio : ENVIO_DEFECTO, 0, 50000) || 0;
  c.direccion = direccion;
  c.pedido = {
    id: "UB-" + (1000 + Math.floor(Math.random() * 9000)),
    comercio, items, subtotal, envio, total: subtotal + envio,
    notas: txt(notas, 300), direccion, origen: origen || "web",
    estadoIdx: 0, domiciliario: null, creado: Date.now(), cambios: [{ estadoIdx: 0, t: Date.now() }]
  };
  // el resumen del pedido queda en el chat como enviado por el cliente (auto: el asistente no lo lee como mensaje nuevo)
  agregarMensaje(c, "cliente", textoPedido(c.pedido) + (c.pedido.notas ? `\nNotas: ${c.pedido.notas}` : ""), { pedidoId: c.pedido.id, auto: true });
  if (origen !== "bot") agregarMensaje(c, "sistema", "Recibimos tu pedido. Ya lo estamos confirmando con el restaurante; te avisamos aquí apenas lo acepten.");
  avisar(c);
  notificarRestaurante(c, false);
  return { status: 201 };
}
function cancelarPorCliente(c, motivo) {
  const p = c.pedido;
  if (!pedidoActivo(p)) return { status: 400, error: "No tienes un pedido activo." };
  if (p.estadoIdx > 0) return { status: 409, error: "El restaurante ya aceptó tu pedido; escríbenos por el chat para ver si aún se puede cancelar." };
  p.cancelado = { t: Date.now(), por: "cliente", motivo: txt(motivo, 200) };
  agregarMensaje(c, "cliente", `Cancelé el pedido #${p.id}.${p.cancelado.motivo ? " Motivo: " + p.cancelado.motivo : ""}`, { auto: true });
  agregarMensaje(c, "sistema", `Pedido #${p.id} cancelado. Si quieres, puedes hacer otro cuando gustes.`);
  avisar(c);
  return { status: 200 };
}
const FRASES_ESTADO = [
  () => "Tu pedido quedó registrado.",
  () => "¡El restaurante aceptó tu pedido! 🎉",
  () => "El restaurante está preparando tu pedido 👩‍🍳",
  () => "Tu pedido está listo y empacado.",
  (p) => `Asignamos a ${p.domiciliario ? p.domiciliario.nombre : "un domiciliario"} para llevar tu pedido.`,
  () => "¡Tu pedido va en camino! 🛵 Ten listo el efectivo.",
  () => "¡Pedido entregado! Gracias por pedir con UbaDomi 💚"
];
function cambiarEstado(c, e) {
  const p = c.pedido;
  if (!p || p.cancelado || e === p.estadoIdx) return false;
  p.estadoIdx = e;
  p.cambios.push({ estadoIdx: e, t: Date.now() });
  agregarMensaje(c, "sistema", `Estado: ${ESTADOS[e]} — ${FRASES_ESTADO[e](p)}`);
  // pedido listo: buscar domiciliario · pedido entregado: su domiciliario queda libre
  if (e === 3 || e === 6) programarReparto();
  return true;
}

/* ---------------- El restaurante por WhatsApp (botones Aceptar / No disponible / Pedido listo) ---------------- */
function mensajeParaRestaurante(c) {
  const p = c.pedido, d = p.direccion || c.direccion || {};
  const lineas = p.items.map((i) => `• ${i.qty ? i.qty + "x " : ""}${i.nombre}`);
  return [
    `🛵 Pedido UbaDomi #${p.id}`,
    ...lineas,
    p.notas ? `Notas: ${p.notas}` : "",
    `Entregar en: ${d.barrio ? "Barrio " + d.barrio + " · " : ""}${d.detalle || "(por confirmar)"}`,
    p.subtotal ? `Valor de los productos: $${p.subtotal.toLocaleString("es-CO")} (el cliente paga en efectivo)` : "",
    "¿Lo pueden preparar?"
  ].filter(Boolean).join("\n");
}
async function notificarRestaurante(c, manual) {
  const p = c.pedido;
  if (!wa || !wa.activo || !pedidoActivo(p) || p.estadoIdx > 0) return { status: 400, error: "No hay un pedido nuevo para enviar o WhatsApp no está configurado." };
  const to = wa.telWa(p.comercio.telefono);
  if (!to) {
    if (manual) return { status: 400, error: "El restaurante no tiene un número de WhatsApp registrado." };
    return { status: 200 };
  }
  try {
    await wa.botones(to, mensajeParaRestaurante(c), [
      { id: `ub|${c.id}|${p.id}|aceptar`, title: "✅ Aceptar pedido" },
      { id: `ub|${c.id}|${p.id}|rechazar`, title: "❌ No disponible" }
    ]);
    p.restaurante = { estado: "enviado", t: Date.now() };
    anotar(c, `Pedido #${p.id} enviado a ${p.comercio.nombre} por WhatsApp (${to}).`);
    return { status: 200 };
  } catch (e) {
    p.restaurante = { estado: "error", t: Date.now() };
    alertaOperador(c, e.codigo === 131047
      ? `No se pudo enviar el pedido a ${p.comercio.nombre}: el restaurante debe escribir primero al WhatsApp de UbaDomi (ventana de 24 h). Llámalo o escríbele a mano.`
      : `No se pudo enviar el pedido a ${p.comercio.nombre} por WhatsApp: ${e.message}`);
    return { status: 502, error: "WhatsApp no aceptó el mensaje: " + e.message };
  }
}
// conversación del pedido activo que el restaurante (por su número) está atendiendo
function conversacionDeRestaurante(numero) {
  let mejor = null;
  for (const c of Object.values(convs)) {
    const p = c.pedido;
    if (pedidoActivo(p) && p.restaurante && wa.telWa(p.comercio.telefono) === numero && (!mejor || p.creado > mejor.pedido.creado)) mejor = c;
  }
  return mejor;
}
async function respuestaRestaurante(m) {
  const [, convId, pedidoId, accion] = m.boton.id.split("|");
  const c = convs[convId];
  const p = c && c.pedido;
  // solo el número del restaurante del pedido puede responder por él
  if (!p || p.id !== pedidoId || wa.telWa(p.comercio.telefono) !== m.from) return;
  if (!pedidoActivo(p)) return wa.texto(m.from, `El pedido #${pedidoId} ya no está activo (${nombreEstado(p)}).`).catch(() => {});
  if (accion === "aceptar") {
    if (p.estadoIdx !== 0) return wa.texto(m.from, `El pedido #${p.id} ya estaba aceptado.`).catch(() => {});
    cambiarEstado(c, 1);
    cambiarEstado(c, 2);
    p.restaurante = { estado: "aceptado", t: Date.now() };
    anotar(c, `${p.comercio.nombre} aceptó el pedido por WhatsApp.`);
    wa.botones(m.from, `¡Gracias! Pedido #${p.id} en preparación. Cuando esté empacado, toca el botón y enviamos al domiciliario.`, [{ id: `ub|${c.id}|${p.id}|listo`, title: "📦 Pedido listo" }]).catch(() => {});
  } else if (accion === "rechazar") {
    if (p.estadoIdx !== 0) return wa.texto(m.from, `El pedido #${p.id} ya fue aceptado. Si hay un problema, escríbelo aquí y el equipo lo revisa.`).catch(() => {});
    p.cancelado = { t: Date.now(), por: "restaurante", motivo: "El restaurante no tiene disponible el pedido" };
    p.restaurante = { estado: "rechazado", t: Date.now() };
    agregarMensaje(c, "sistema", `Lo sentimos: ${p.comercio.nombre} no puede atender tu pedido #${p.id} en este momento. Escríbenos y te ayudamos a pedir en otro lugar.`);
    alertaOperador(c, `${p.comercio.nombre} rechazó el pedido #${p.id} (no disponible).`);
    wa.texto(m.from, "Entendido, le avisamos al cliente. ¡Gracias!").catch(() => {});
  } else if (accion === "listo") {
    if (p.estadoIdx < 1 || p.estadoIdx >= 3) return;
    cambiarEstado(c, 3); // el reparto automático busca domiciliario (o avisa al equipo si no hay)
    p.restaurante = { estado: "listo", t: Date.now() };
    anotar(c, `${p.comercio.nombre} avisó que el pedido #${p.id} está listo.`);
    wa.texto(m.from, "¡Gracias! Un domiciliario de UbaDomi pasa a recogerlo.").catch(() => {});
  }
  avisar(c);
}

/* ---------------- Domiciliarios: asignación automática ---------------- */
// Cuando un pedido queda «Listo» se asigna solo al domiciliario en turno que lleva más tiempo libre.
// Si todos están ocupados, el pedido espera y se asigna apenas uno se libere (pedido entregado o cancelado).
const ARCH_DOM = path.join(DIR_DATOS, "domiciliarios.json");
let domiciliarios = [];
try { domiciliarios = JSON.parse(fs.readFileSync(ARCH_DOM, "utf8")); if (!Array.isArray(domiciliarios)) domiciliarios = []; } catch (e) { domiciliarios = []; }
function guardarDomiciliarios() {
  fs.writeFile(ARCH_DOM, JSON.stringify(domiciliarios, null, 1), (e) => e && console.error("No se pudo guardar domiciliarios:", e.message));
}
function limpiarDomiciliario(d, previo) {
  if (!d || typeof d !== "object") return null;
  const nombre = txt(d.nombre, 60);
  if (!nombre) return null;
  return {
    id: txt(d.id, 40) || "d-" + id(6), nombre,
    telefono: txt(d.telefono, 20).replace(/[^\d+ ]/g, ""), vehiculo: txt(d.vehiculo, 80),
    enTurno: d.enTurno === true,
    ultimo: previo && previo.ultimo ? previo.ultimo : 0 // última vez que se le asignó un pedido (para rotar)
  };
}
const normNombre = (s) => sinTildesSrv(s).replace(/[^a-z0-9]/g, "");
function sinTildesSrv(s) { return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }
// el domiciliario de la lista que corresponde a lo que escribió el operador (por nombre o celular)
function domiciliarioDeLista(d) {
  if (!d) return null;
  if (d.id) { const x = domiciliarios.find((r) => r.id === d.id); if (x) return x; }
  const tel = String(d.telefono || "").replace(/\D/g, "").slice(-10);
  return domiciliarios.find((r) => (tel && String(r.telefono).replace(/\D/g, "").slice(-10) === tel) || normNombre(r.nombre) === normNombre(d.nombre)) || null;
}
// id del domiciliario -> conversación del pedido que está llevando
function ocupados() {
  const m = new Map();
  for (const c of Object.values(convs)) {
    const p = c.pedido;
    if (pedidoActivo(p) && p.domiciliario && p.estadoIdx >= 3) {
      const d = domiciliarioDeLista(p.domiciliario);
      if (d) m.set(d.id, c);
    }
  }
  return m;
}
function estadoDomiciliarios() {
  const oc = ocupados();
  return domiciliarios.map((d) => {
    const c = oc.get(d.id);
    return Object.assign({}, d, {
      estado: c ? "ocupado" : d.enTurno ? "libre" : "fuera",
      pedido: c ? { id: c.pedido.id, conv: c.id, cliente: c.cliente.nombre, estado: nombreEstado(c.pedido) } : null
    });
  });
}
function mensajeParaDomiciliario(c) {
  const p = c.pedido, d = p.direccion || c.direccion || {};
  const pos = Array.isArray(d.pos) ? d.pos : null;
  return [
    `🛵 Pedido UbaDomi #${p.id} para ti`,
    `Recoger en: ${p.comercio.nombre}${p.comercio.direccion ? " — " + p.comercio.direccion : ""}`,
    ...p.items.map((i) => `• ${i.qty ? i.qty + "x " : ""}${i.nombre}`),
    `Entregar a: ${c.cliente.nombre}${c.cliente.telefono ? " · " + c.cliente.telefono : ""}`,
    `Dirección: ${d.barrio ? "Barrio " + d.barrio + " · " : ""}${d.detalle || "(por confirmar)"}`,
    pos ? `Mapa: https://maps.google.com/?q=${pos[0]},${pos[1]}` : "",
    p.notas ? `Notas: ${p.notas}` : "",
    p.total ? `Cobrar en efectivo: $${p.total.toLocaleString("es-CO")}` : "Cobrar: el equipo te confirma el valor"
  ].filter(Boolean).join("\n");
}
async function notificarDomiciliario(c) {
  const p = c.pedido, to = wa && wa.activo && p.domiciliario && wa.telWa(p.domiciliario.telefono);
  if (!to) return;
  try {
    await wa.botones(to, mensajeParaDomiciliario(c), [
      { id: `dm|${c.id}|${p.id}|recogido`, title: "🛵 Ya lo recogí" },
      { id: `dm|${c.id}|${p.id}|entregado`, title: "✅ Entregado" }
    ]);
    anotar(c, `Pedido #${p.id} enviado por WhatsApp a ${p.domiciliario.nombre}.`);
  } catch (e) {
    alertaOperador(c, e.codigo === 131047
      ? `Se asignó a ${p.domiciliario.nombre}, pero no se le pudo escribir: debe escribir primero al WhatsApp de UbaDomi (ventana de 24 h). Llámalo.`
      : `Se asignó a ${p.domiciliario.nombre}, pero WhatsApp no aceptó el mensaje: ${e.message}. Llámalo.`);
  }
}
function asignarDomiciliario(c, d) {
  const p = c.pedido;
  p.domiciliario = { id: d.id, nombre: d.nombre, vehiculo: d.vehiculo, telefono: d.telefono, auto: true };
  p.esperaDomiciliario = null;
  d.ultimo = Date.now();
  guardarDomiciliarios();
  cambiarEstado(c, 4);
  // la alerta de «no hay domiciliarios libres» ya no aplica
  if (c.alerta && c.alerta.domiciliario) c.alerta = null;
  anotar(c, `Domiciliario asignado automáticamente: ${d.nombre}${d.telefono ? " (" + d.telefono + ")" : ""}.`);
  notificarDomiciliario(c);
}
// reparte los pedidos listos que esperan domiciliario, del más antiguo al más nuevo
function repartir() {
  const oc = ocupados();
  const libres = domiciliarios.filter((d) => d.enTurno && !oc.has(d.id)).sort((a, b) => (a.ultimo || 0) - (b.ultimo || 0));
  const hayEnTurno = domiciliarios.some((d) => d.enTurno);
  const esperando = Object.values(convs)
    .filter((c) => pedidoActivo(c.pedido) && c.pedido.estadoIdx === 3 && !c.pedido.domiciliario)
    .sort((a, b) => (a.pedido.esperaDomiciliario || Infinity) - (b.pedido.esperaDomiciliario || Infinity) || a.pedido.creado - b.pedido.creado);
  for (const c of esperando) {
    const d = libres.shift();
    if (d) { asignarDomiciliario(c, d); continue; }
    if (!c.pedido.esperaDomiciliario) {
      c.pedido.esperaDomiciliario = Date.now();
      alertaOperador(c, hayEnTurno
        ? `Pedido #${c.pedido.id} listo, pero todos los domiciliarios están ocupados: se asignará solo apenas uno quede libre (o asígnalo a mano).`
        : `Pedido #${c.pedido.id} listo: no hay domiciliarios en turno. Actívalos en la pestaña Domiciliarios o asígnalo a mano.`);
      c.alerta.domiciliario = true;
      avisar(c);
    }
  }
}
let timerReparto = null;
function programarReparto() { clearTimeout(timerReparto); timerReparto = setTimeout(repartir, 300); }
setInterval(repartir, 60000).unref(); // por si algún cambio no avisó

// botones del domiciliario por WhatsApp: «Ya lo recogí» y «Entregado»
async function respuestaDomiciliario(m) {
  const [, convId, pedidoId, accion] = m.boton.id.split("|");
  const c = convs[convId];
  const p = c && c.pedido;
  // solo el domiciliario asignado puede responder por el pedido
  if (!p || p.id !== pedidoId || !p.domiciliario || wa.telWa(p.domiciliario.telefono) !== m.from) return;
  if (!pedidoActivo(p)) return wa.texto(m.from, `El pedido #${pedidoId} ya no está activo (${nombreEstado(p)}).`).catch(() => {});
  if (accion === "recogido") {
    if (p.estadoIdx >= 5) return;
    cambiarEstado(c, 5);
    anotar(c, `${p.domiciliario.nombre} recogió el pedido.`);
    wa.botones(m.from, `¡Listo! Pedido #${p.id} en camino. Cuando lo entregues, toca el botón.`, [{ id: `dm|${c.id}|${p.id}|entregado`, title: "✅ Entregado" }]).catch(() => {});
  } else if (accion === "entregado") {
    cambiarEstado(c, 6);
    anotar(c, `${p.domiciliario.nombre} entregó el pedido.`);
    wa.texto(m.from, "¡Gracias! Quedas libre para el siguiente pedido. 💚").catch(() => {});
  }
  avisar(c);
}
// domiciliario de la lista que escribe a mano
function domiciliarioPorNumero(numero) {
  return domiciliarios.find((d) => wa.telWa(d.telefono) === numero) || null;
}

/* ---------------- El cliente por WhatsApp ---------------- */
const pendientesWa = new Map(); // número -> { texto, t }: primer mensaje mientras autoriza datos (solo en memoria)
const buscarConvWa = (numero) => Object.values(convs).find((c) => c.canal === "whatsapp" && c.wa === numero) || null;
function barrioCercano(lat, lng) {
  let mejor = "", dist = Infinity;
  for (const [b, pos] of Object.entries(BARRIOS)) { const d = (pos[0] - lat) ** 2 + (pos[1] - lng) ** 2; if (d < dist) { dist = d; mejor = b; } }
  return mejor;
}
async function entranteWhatsApp(m) {
  wa.leido(m.id);
  if (m.boton && m.boton.id.startsWith("ub|")) return respuestaRestaurante(m);
  if (m.boton && m.boton.id.startsWith("dm|")) return respuestaDomiciliario(m);
  // un domiciliario de la lista que escribe a mano (no es cliente): se le pasa al equipo
  const dom = !buscarConvWa(m.from) && domiciliarioPorNumero(m.from);
  if (dom) {
    const cDom = ocupados().get(dom.id);
    if (cDom && m.texto) alertaOperador(cDom, `Mensaje de ${dom.nombre} (domiciliario, pedido #${cDom.pedido.id}): ${m.texto.slice(0, 600)}`);
    wa.texto(m.from, cDom
      ? "Recibido, se lo pasamos al equipo UbaDomi. Para el pedido usa los botones. 🙏"
      : `Hola ${dom.nombre.split(" ")[0]} 👋 ${dom.enTurno ? "Estás en turno: te escribimos aquí cuando tengas un pedido." : "Aún no estás en turno; el equipo te activa en el panel."}`).catch(() => {});
    return;
  }
  // un restaurante con un pedido abierto que escribe a mano: se le pasa al equipo
  const cRest = !buscarConvWa(m.from) && conversacionDeRestaurante(m.from);
  if (cRest) {
    if (m.texto) {
      alertaOperador(cRest, `Mensaje de ${cRest.pedido.comercio.nombre} (pedido #${cRest.pedido.id}): ${m.texto.slice(0, 600)}`);
      wa.texto(m.from, "Recibido, se lo pasamos al equipo UbaDomi. Para el pedido usa los botones. 🙏").catch(() => {});
    }
    return;
  }
  const clave = "wa|" + m.from;
  let c = buscarConvWa(m.from);
  if (!c) return primerContactoWa(m);
  if (m.boton && m.boton.id.startsWith("ley1581|")) return;
  let texto = txt(m.texto || (m.boton && m.boton.titulo), 1000);
  if (m.ubicacion && Number.isFinite(m.ubicacion.lat) && Number.isFinite(m.ubicacion.lng)) {
    const pos = coord(m.ubicacion.lat, m.ubicacion.lng);
    c.direccion = { barrio: barrioCercano(pos[0], pos[1]), detalle: (c.direccion && c.direccion.detalle) || "Ubicación compartida por WhatsApp", pos };
    texto = "[Compartí mi ubicación por WhatsApp]";
  }
  if (!texto) return wa.texto(m.from, "Por ahora solo puedo leer mensajes de texto y ubicaciones. 🙏").catch(() => {});
  if (demasiadasClave(clave, 20)) return;
  agregarMensaje(c, "cliente", texto);
  avisar(c);
  if (bot && bot.activo) bot.atender(c);
}
function primerContactoWa(m) {
  const respuesta = m.boton && m.boton.id;
  if (respuesta === "ley1581|no") {
    pendientesWa.delete(m.from);
    return wa.texto(m.from, "Entendido: no guardamos tus datos. Si cambias de opinión, escríbenos de nuevo.").catch(() => {});
  }
  if (respuesta !== "ley1581|si") {
    // todavía no autoriza: el mensaje queda solo en memoria hasta 15 minutos
    if (m.texto) pendientesWa.set(m.from, { texto: txt(m.texto, 1000), t: Date.now() });
    const politica = process.env.UBADOMI_URL_PUBLICA ? `\nPolítica de datos: ${process.env.UBADOMI_URL_PUBLICA.replace(/\/+$/, "")}/privacidad.html` : "";
    return wa.botones(m.from,
      `¡Hola${m.nombre ? " " + m.nombre.split(" ")[0] : ""}! 👋 Soy el asistente de UbaDomi, domicilios en Ubaté.\nPara atender tu pedido necesitamos tratar tu nombre, celular y dirección según la Ley 1581 de 2012 (solo para gestionar tus domicilios).${politica}\n¿Nos autorizas?`,
      [{ id: "ley1581|si", title: "Sí, autorizo" }, { id: "ley1581|no", title: "No autorizo" }]).catch((e) => console.error("WhatsApp:", e.message));
  }
  if (Object.keys(convs).length > 5000) return wa.texto(m.from, "En este momento no podemos atender nuevos clientes. Intenta más tarde.").catch(() => {});
  const c = {
    id: id(), token: id(18), creado: Date.now(), actualizado: Date.now(),
    canal: "whatsapp", wa: m.from,
    cliente: { nombre: txt(m.nombre, 80) || "Cliente WhatsApp", telefono: wa.local(m.from) },
    consentimiento: { aceptado: true, t: Date.now(), canal: "whatsapp" },
    direccion: null, comercioInteres: null, mensajes: [], notas: [], pedido: null, historial: [],
    noLeidosCliente: 0, noLeidosOperador: 0, bot: { pausado: false, visto: 0 }
  };
  convs[c.id] = c;
  const pendiente = pendientesWa.get(m.from);
  pendientesWa.delete(m.from);
  if (pendiente && Date.now() - pendiente.t < 15 * 60000) {
    agregarMensaje(c, "cliente", pendiente.texto);
    avisar(c);
    if (bot && bot.activo) bot.atender(c);
    else agregarMensaje(c, "sistema", "¡Gracias! Una persona del equipo UbaDomi te responde en un momento.");
  } else {
    agregarMensaje(c, "sistema", "¡Gracias! Cuéntanos qué quieres pedir y de qué restaurante.");
  }
  avisar(c);
}

/* ---------------- Tiempo real (SSE) ---------------- */
const sseClientes = new Map(); // convId -> Set(res)
const sseOperadores = new Set();

function abrirSSE(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write("retry: 3000\n\n");
  const latido = setInterval(() => res.write(": latido\n\n"), 25000);
  req.on("close", () => clearInterval(latido));
}
function enviarSSE(res, datos) { res.write(`data: ${JSON.stringify(datos)}\n\n`); }
function avisar(c) {
  const set = sseClientes.get(c.id);
  if (set) set.forEach((r) => enviarSSE(r, { tipo: "actualizar", noLeidos: c.noLeidosCliente }));
  sseOperadores.forEach((r) => enviarSSE(r, { tipo: "actualizar", conv: resumen(c) }));
  guardar();
}

/* ---------------- Sesiones del operador ---------------- */
const sesiones = new Map(); // token -> vence
function sesionValida(token) {
  const v = token && sesiones.get(token);
  if (!v) return false;
  if (v < Date.now()) { sesiones.delete(token); return false; }
  sesiones.set(token, Date.now() + 12 * 3600e3);
  return true;
}
function tokenOperador(req, url) {
  const h = req.headers.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7) : url.searchParams.get("token");
}

/* ---------------- Límite simple de abuso ---------------- */
const contador = new Map(); // "tipo|ip" -> {n, desde}
function demasiadas(req, max, tipo = "api", ventana = 60000) {
  return demasiadasClave(tipo + "|" + ipDe(req), max, ventana);
}
function demasiadasClave(k, max, ventana = 60000) {
  const ahora = Date.now();
  const r = contador.get(k) || { n: 0, desde: ahora };
  if (ahora - r.desde > ventana) { r.n = 0; r.desde = ahora; }
  r.n++;
  contador.set(k, r);
  return r.n > max;
}
// intentos fallidos de clave: 8 cada 15 minutos por IP
const fallosLogin = new Map(); // ip -> {n, desde}
const VENTANA_LOGIN = 15 * 60000;
function loginBloqueado(req) {
  const r = fallosLogin.get(ipDe(req));
  return !!(r && Date.now() - r.desde < VENTANA_LOGIN && r.n >= 8);
}
function anotarFalloLogin(req) {
  const ip = ipDe(req), ahora = Date.now();
  const r = fallosLogin.get(ip);
  if (!r || ahora - r.desde >= VENTANA_LOGIN) fallosLogin.set(ip, { n: 1, desde: ahora });
  else r.n++;
}
// limpieza periódica para que la memoria no crezca sin límite
setInterval(() => {
  const ahora = Date.now();
  contador.forEach((r, k) => { if (ahora - r.desde > VENTANA_LOGIN) contador.delete(k); });
  pendientesWa.forEach((p, k) => { if (ahora - p.t > 15 * 60000) pendientesWa.delete(k); });
  vistosWa.forEach((t, k) => { if (ahora - t > 24 * 3600e3) vistosWa.delete(k); });
  fallosLogin.forEach((r, k) => { if (ahora - r.desde > VENTANA_LOGIN) fallosLogin.delete(k); });
  sesiones.forEach((v, t) => { if (v < ahora) sesiones.delete(t); });
}, 10 * 60000).unref();
const MAX_SSE_POR_CHAT = 6, MAX_SSE_OPERADOR = 30;

/* ---------------- API del cliente ---------------- */
async function apiCliente(req, res, url, partes) {
  // POST /api/chat  -> crea conversación
  if (partes.length === 2 && req.method === "POST") {
    if (demasiadas(req, 10, "crear")) return json(res, 429, { error: "Demasiadas solicitudes, intenta en un minuto." });
    const b = await leerCuerpo(req);
    const nombre = txt(b.nombre, 80), telefono = txt(b.telefono, 20).replace(/\D/g, "");
    if (!nombre || !/^3\d{9}$/.test(telefono)) return json(res, 400, { error: "Nombre y celular (10 dígitos) son obligatorios." });
    if (b.consentimiento !== true) return json(res, 400, { error: "Debes autorizar el tratamiento de datos (Ley 1581 de 2012)." });
    if (Object.keys(convs).length > 5000) return json(res, 503, { error: "Capacidad llena." });
    const c = {
      id: id(), token: id(18), creado: Date.now(), actualizado: Date.now(),
      cliente: { nombre, telefono }, consentimiento: { aceptado: true, t: Date.now() },
      direccion: limpiarDireccion(b.direccion), comercioInteres: null,
      mensajes: [], notas: [], pedido: null, historial: [],
      noLeidosCliente: 0, noLeidosOperador: 0, canal: "web", bot: { pausado: false, visto: 0 }
    };
    agregarMensaje(c, "sistema", `¡Hola ${nombre.split(" ")[0]}! Bienvenido a UbaDomi. Cuéntanos qué quieres pedir y de qué restaurante; nosotros hablamos con el restaurante y te mantenemos al tanto aquí.`);
    c.noLeidosCliente = 0;
    convs[c.id] = c;
    avisar(c);
    return json(res, 201, { id: c.id, token: c.token, conv: vistaCliente(c) });
  }

  const c = convs[partes[2]];
  const token = req.headers["x-token"] || url.searchParams.get("token");
  if (!c || !token || !iguales(token, c.token)) return json(res, 404, { error: "Conversación no encontrada." });
  const accion = partes[3] || "";

  if (req.method === "GET" && accion === "") return json(res, 200, vistaCliente(c));

  if (req.method === "GET" && accion === "eventos") {
    if (!sseClientes.has(c.id)) sseClientes.set(c.id, new Set());
    if (sseClientes.get(c.id).size >= MAX_SSE_POR_CHAT) return json(res, 429, { error: "Tienes el chat abierto en demasiadas pestañas." });
    abrirSSE(req, res);
    sseClientes.get(c.id).add(res);
    req.on("close", () => sseClientes.get(c.id) && sseClientes.get(c.id).delete(res));
    return;
  }

  // Derecho de supresión (Ley 1581): el cliente borra su conversación y sus datos
  if (req.method === "DELETE" && accion === "") {
    if (pedidoActivo(c.pedido) && c.pedido.estadoIdx > 0) return json(res, 409, { error: "Tienes un pedido en curso. Podrás borrar tus datos cuando termine." });
    delete convs[c.id];
    (sseClientes.get(c.id) || new Set()).forEach((r) => r.end());
    sseClientes.delete(c.id);
    sseOperadores.forEach((r) => enviarSSE(r, { tipo: "eliminada", id: c.id }));
    guardar();
    return json(res, 200, { ok: true });
  }

  if (req.method !== "POST") return json(res, 405, { error: "Método no permitido" });
  if (demasiadas(req, 40)) return json(res, 429, { error: "Vas muy rápido, espera un momento." });
  const b = await leerCuerpo(req);

  if (accion === "mensajes") {
    const texto = txt(b.texto, 1000);
    if (!texto) return json(res, 400, { error: "Mensaje vacío." });
    const com = limpiarComercio(b.comercio);
    if (com) c.comercioInteres = com;
    const m = agregarMensaje(c, "cliente", texto, com ? { comercio: com.nombre } : null);
    avisar(c);
    if (bot && bot.activo) bot.atender(c);
    return json(res, 201, m);
  }
  if (accion === "perfil") {
    const d = limpiarDireccion(b.direccion);
    if (d) c.direccion = d;
    avisar(c);
    return json(res, 200, { ok: true });
  }
  if (accion === "leido") {
    c.noLeidosCliente = 0;
    guardar();
    return json(res, 200, { ok: true });
  }
  if (accion === "pedido") {
    const p = b.pedido || {};
    const r = crearPedidoAliado(c, { comercioId: p.comercio && p.comercio.id, items: p.items, direccion: p.direccion, notas: p.notas, origen: "web" });
    if (r.error) return json(res, r.status, { error: r.error });
    return json(res, 201, vistaCliente(c));
  }
  if (accion === "cancelar") {
    const r = cancelarPorCliente(c, b.motivo);
    if (r.error) return json(res, r.status, { error: r.error });
    return json(res, 200, vistaCliente(c));
  }
  if (accion === "calificar") {
    const p = c.pedido;
    const estrellas = num(b.estrellas, 1, 5);
    if (!p || p.estadoIdx !== 6 || p.cancelado) return json(res, 400, { error: "Solo puedes calificar un pedido entregado." });
    if (p.calificacion) return json(res, 409, { error: "Ya calificaste este pedido." });
    if (!estrellas) return json(res, 400, { error: "Elige de 1 a 5 estrellas." });
    p.calificacion = { estrellas: Math.round(estrellas), comentario: txt(b.comentario, 400), t: Date.now() };
    agregarMensaje(c, "cliente", `Califiqué el pedido #${p.id}: ${"★".repeat(p.calificacion.estrellas)}${"☆".repeat(5 - p.calificacion.estrellas)}${p.calificacion.comentario ? "\n«" + p.calificacion.comentario + "»" : ""}`);
    agregarMensaje(c, "sistema", "¡Gracias por tu calificación! Nos ayuda a mejorar 💚");
    avisar(c);
    return json(res, 200, vistaCliente(c));
  }
  return json(res, 404, { error: "Ruta no encontrada" });
}

/* ---------------- API del operador ---------------- */
async function apiOperador(req, res, url, partes) {
  if (partes[2] === "login" && req.method === "POST") {
    if (loginBloqueado(req)) { req.resume(); return json(res, 429, { error: "Demasiados intentos fallidos. Espera 15 minutos." }); }
    const b = await leerCuerpo(req);
    if (!iguales(txt(b.clave, 100), CLAVE)) {
      anotarFalloLogin(req);
      await new Promise((r) => setTimeout(r, 800));
      return json(res, 401, { error: "Clave incorrecta." });
    }
    fallosLogin.delete(ipDe(req));
    const t = id(24);
    sesiones.set(t, Date.now() + 12 * 3600e3);
    return json(res, 200, { token: t });
  }
  if (!sesionValida(tokenOperador(req, url))) return json(res, 401, { error: "Sesión vencida. Vuelve a ingresar." });

  if (partes[2] === "eventos") {
    if (sseOperadores.size >= MAX_SSE_OPERADOR) return json(res, 429, { error: "Demasiados paneles abiertos." });
    abrirSSE(req, res);
    sseOperadores.add(res);
    req.on("close", () => sseOperadores.delete(res));
    return;
  }
  if (partes[2] === "conversaciones" && partes.length === 3 && req.method === "GET") {
    return json(res, 200, Object.values(convs).sort((a, b) => b.actualizado - a.actualizado).map(resumen));
  }
  if (partes[2] === "resumen" && req.method === "GET") return json(res, 200, calcularResumen());
  // para comprobar en el hosting que la IP del visitante se lee bien (UBADOMI_PROXY)
  if (partes[2] === "diagnostico" && req.method === "GET") {
    return json(res, 200, { ipDetectada: ipDe(req), xForwardedFor: req.headers["x-forwarded-for"] || null, socket: req.socket.remoteAddress, proxy: SALTOS_PROXY, modoDemo: MODO_DEMO, discoPersistente: !!DISCO,
      bot: { activo: !!(bot && bot.activo), modelo: bot && bot.activo ? bot.modelo : null, esfuerzo: bot && bot.activo ? bot.esfuerzo : null },
      whatsapp: { activo: !!(wa && wa.activo), version: wa ? wa.version : null } });
  }
  // Subir una foto (el panel ya la reduce y la convierte a WebP antes de enviarla)
  if (partes[2] === "fotos" && req.method === "POST") {
    const MAX = 3 * 1024 * 1024;
    if (Number(req.headers["content-length"]) > MAX) { req.resume(); return json(res, 413, { error: "La imagen pesa más de 3 MB." }); }
    let buf;
    try { buf = await leerBinario(req, MAX); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
    const tipo = tipoImagen(buf);
    if (!tipo) return json(res, 400, { error: "El archivo no es una imagen WebP, JPG o PNG." });
    const nombre = id(9) + "." + tipo;
    await fs.promises.writeFile(path.join(DIR_FOTOS, nombre), buf);
    return json(res, 201, { url: "fotos/" + nombre, bytes: buf.length });
  }
  if (partes[2] === "comercios") {
    if (req.method === "GET") return json(res, 200, { comercios });
    if (req.method === "PUT") {
      const b = await leerCuerpo(req);
      if (!Array.isArray(b.comercios)) return json(res, 400, { error: "Lista de comercios inválida." });
      const lista = b.comercios.slice(0, 200).map(limpiarAliado);
      const malos = lista.map((x, i) => (x ? null : i + 1)).filter(Boolean);
      if (malos.length) return json(res, 400, { error: `Revisa el comercio #${malos.join(", #")}: necesita nombre y coordenadas válidas.` });
      comercios = lista;
      fs.writeFile(ARCH_COM, JSON.stringify(comercios, null, 1), (e) => e && console.error("No se pudo guardar comercios:", e.message));
      return json(res, 200, { ok: true, total: comercios.length });
    }
  }

  if (partes[2] === "domiciliarios") {
    if (req.method === "GET") return json(res, 200, { domiciliarios: estadoDomiciliarios() });
    if (req.method === "PUT") {
      const b = await leerCuerpo(req);
      if (!Array.isArray(b.domiciliarios)) return json(res, 400, { error: "Lista de domiciliarios inválida." });
      const previos = new Map(domiciliarios.map((d) => [d.id, d]));
      const lista = b.domiciliarios.slice(0, 100).map((d) => limpiarDomiciliario(d, d && previos.get(String(d.id))));
      const malos = lista.map((x, i) => (x ? null : i + 1)).filter(Boolean);
      if (malos.length) return json(res, 400, { error: `El domiciliario #${malos.join(", #")} necesita nombre.` });
      domiciliarios = lista;
      guardarDomiciliarios();
      repartir(); // alguien pudo entrar en turno
      return json(res, 200, { domiciliarios: estadoDomiciliarios() });
    }
  }

  const c = partes[2] === "conversaciones" && convs[partes[3]];
  if (!c) return json(res, 404, { error: "Conversación no encontrada." });
  const accion = partes[4] || "";

  if (req.method === "GET" && accion === "") {
    // sin el token del cliente ni el hilo interno de la IA
    const { token, ia, ...vista } = c;
    vista.botEstado = bot && bot.activo ? (c.bot && c.bot.pausado ? "pausado" : "activo") : null;
    vista.whatsappActivo = !!(wa && wa.activo);
    return json(res, 200, vista);
  }
  // Ley 1581: borrar los datos de un cliente que lo pidió por WhatsApp, correo o llamada
  if (req.method === "DELETE" && accion === "") {
    if (pedidoActivo(c.pedido) && c.pedido.estadoIdx > 0) return json(res, 409, { error: "El cliente tiene un pedido en curso. Bórralo cuando termine." });
    delete convs[c.id];
    (sseClientes.get(c.id) || new Set()).forEach((r) => r.end());
    sseClientes.delete(c.id);
    sseOperadores.forEach((r) => enviarSSE(r, { tipo: "eliminada", id: c.id }));
    guardar();
    return json(res, 200, { ok: true });
  }
  if (req.method !== "POST") return json(res, 405, { error: "Método no permitido" });
  const b = await leerCuerpo(req);

  if (accion === "mensajes") {
    const texto = txt(b.texto, 1500);
    if (!texto) return json(res, 400, { error: "Mensaje vacío." });
    // si una persona escribe, el asistente deja de responder en esta conversación hasta que se lo devuelvan
    if (c.bot) c.bot.pausado = true;
    c.alerta = null;
    agregarMensaje(c, "operador", texto, { autor: txt(b.autor, 40) || "UbaDomi" });
    avisar(c);
    return json(res, 201, { ok: true });
  }
  if (accion === "leido") {
    c.noLeidosOperador = 0;
    // la alerta se queda hasta que alguien la marque como atendida (abrir el chat no basta)
    if (b.alerta === true) c.alerta = null;
    avisar(c);
    return json(res, 200, { ok: true });
  }
  // tomar la conversación (pausar el asistente) o devolvérsela
  if (accion === "bot") {
    if (!bot || !bot.activo) return json(res, 400, { error: "El asistente con IA no está configurado (falta ANTHROPIC_API_KEY)." });
    c.bot = c.bot || { pausado: false, visto: 0 };
    c.bot.pausado = b.activo !== true;
    anotar(c, c.bot.pausado ? "El equipo tomó la conversación: el asistente no responde." : "Conversación devuelta al asistente: responde desde el próximo mensaje del cliente.");
    return json(res, 200, { ok: true, bot: c.bot.pausado ? "pausado" : "activo" });
  }
  // (re)enviar el pedido nuevo al restaurante por WhatsApp
  if (accion === "restaurante") {
    const r = await notificarRestaurante(c, true);
    avisar(c);
    if (r.error) return json(res, r.status, { error: r.error });
    return json(res, 200, { ok: true });
  }
  if (accion === "nota") {
    const texto = txt(b.texto, 1000);
    if (!texto) return json(res, 400, { error: "Nota vacía." });
    c.notas.push({ texto, t: Date.now() });
    guardar();
    return json(res, 201, { ok: true });
  }
  if (accion === "pedido") {
    // el operador crea o corrige el pedido (pedidos hechos por chat)
    const comercio = limpiarComercio(b.comercio);
    let items = limpiarItems(b.items);
    if (!items.length && b.itemsTexto) items = txt(b.itemsTexto, 2000).split("\n").map((l) => ({ nombre: txt(l, 120), qty: null, precio: null })).filter((i) => i.nombre);
    const direccion = limpiarDireccion(b.direccion) || c.direccion;
    if (!comercio || !items.length || !direccion) return json(res, 400, { error: "Falta comercio, productos o dirección del cliente." });
    const subtotal = num(b.subtotal, 0, 10_000_000);
    const envio = num(b.envio, 0, 50000) || 0;
    const sub = subtotal != null ? subtotal : items.reduce((a, i) => a + (i.precio || 0) * (i.qty || 1), 0);
    const editar = pedidoActivo(c.pedido) && b.editar === true;
    if (!editar) archivarPedido(c);
    const base = editar ? c.pedido : { id: "UB-" + (1000 + Math.floor(Math.random() * 9000)), estadoIdx: 0, domiciliario: null, creado: Date.now(), cambios: [{ estadoIdx: 0, t: Date.now() }] };
    c.pedido = Object.assign(base, { comercio, items, subtotal: sub, envio, total: sub + envio, notas: txt(b.notas, 300), direccion });
    c.direccion = direccion;
    agregarMensaje(c, "sistema", (editar ? "Actualizamos tu pedido:\n" : "Creamos tu pedido:\n") + textoPedido(c.pedido) + "\nPuedes seguirlo en «Seguir pedido».", { pedidoId: c.pedido.id });
    avisar(c);
    return json(res, 200, { ok: true });
  }
  if (accion === "cancelar") {
    if (!pedidoActivo(c.pedido)) return json(res, 400, { error: "No hay un pedido activo para cancelar." });
    const motivo = txt(b.motivo, 200);
    c.pedido.cancelado = { t: Date.now(), por: "operador", motivo };
    agregarMensaje(c, "sistema", `Pedido #${c.pedido.id} cancelado${motivo ? ": " + motivo : "."} Si quieres, te ayudamos con otro pedido.`);
    const dom = c.pedido.domiciliario && wa && wa.activo && wa.telWa(c.pedido.domiciliario.telefono);
    if (dom) wa.texto(dom, `El pedido #${c.pedido.id} fue cancelado. No tienes que llevarlo.`).catch(() => {});
    programarReparto(); // su domiciliario queda libre
    avisar(c);
    return json(res, 200, { ok: true });
  }
  if (accion === "estado") {
    if (!c.pedido) return json(res, 400, { error: "Esta conversación no tiene pedido." });
    if (c.pedido.cancelado) return json(res, 400, { error: "El pedido está cancelado." });
    const e = num(b.estadoIdx, 0, 6);
    if (e == null) return json(res, 400, { error: "Estado inválido." });
    if (b.domiciliario && txt(b.domiciliario.nombre, 60)) {
      const d = { nombre: txt(b.domiciliario.nombre, 60), vehiculo: txt(b.domiciliario.vehiculo, 80), telefono: txt(b.domiciliario.telefono, 20) };
      const deLista = domiciliarioDeLista(d);
      const antes = c.pedido.domiciliario;
      c.pedido.domiciliario = deLista ? Object.assign({ id: deLista.id }, d) : d;
      c.pedido.esperaDomiciliario = null;
      // si lo cambió por otro de la lista, al nuevo le llega el pedido por WhatsApp
      if (deLista && (!antes || antes.id !== deLista.id)) { deLista.ultimo = Date.now(); guardarDomiciliarios(); if (e >= 3) notificarDomiciliario(c); }
    }
    cambiarEstado(c, e);
    c.alerta = null;
    programarReparto(); // el domiciliario anterior pudo quedar libre
    avisar(c);
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: "Ruta no encontrada" });
}

/* ---------------- Webhook de WhatsApp (Meta) ---------------- */
const vistosWa = new Map(); // id del mensaje -> hora: Meta puede reenviar el mismo aviso
async function webhookWhatsApp(req, res, url) {
  if (!wa || !wa.activo) return json(res, 404, { error: "WhatsApp no está configurado." });
  if (req.method === "GET") {
    const reto = wa.verificar(url.searchParams);
    if (reto == null) return json(res, 403, { error: "Token de verificación incorrecto." });
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end(String(reto).slice(0, 200));
  }
  if (req.method !== "POST") return json(res, 405, { error: "Método no permitido" });
  const MAX = 1024 * 1024;
  if (Number(req.headers["content-length"]) > MAX) { req.resume(); return json(res, 413, { error: "Aviso demasiado grande." }); }
  let crudo;
  try { crudo = await leerBinario(req, MAX); } catch (e) { return json(res, 413, { error: "Aviso demasiado grande." }); }
  // solo se procesa lo que viene firmado por Meta con el secreto de la app
  if (!wa.firmaValida(crudo, String(req.headers["x-hub-signature-256"] || ""))) return json(res, 401, { error: "Firma inválida." });
  let aviso;
  try { aviso = JSON.parse(crudo.toString("utf8")); } catch (e) { return json(res, 400, { error: "JSON inválido." }); }
  // Meta espera un 200 rápido; los mensajes se atienden después
  json(res, 200, { ok: true });
  for (const m of wa.extraer(aviso)) {
    if (m.id && vistosWa.has(m.id)) continue;
    if (m.id) vistosWa.set(m.id, Date.now());
    try { await entranteWhatsApp(m); } catch (e) { console.error("WhatsApp entrante:", e.message); }
  }
}

/* ---------------- Archivos estáticos ---------------- */
function estatico(req, res, url) {
  let ruta = decodeURIComponent(url.pathname);
  if (ruta === "/") ruta = "/index.html";
  let archivo = path.normalize(path.join(RAIZ, ruta));
  const rel = path.relative(RAIZ, archivo);
  const partesRel = rel.split(path.sep);
  const primera = partesRel[0];
  if (rel.startsWith("..") || path.isAbsolute(rel) || partesRel.some((p) => p.startsWith(".")) ||
      primera === "datos" || primera === "node_modules" || PRIVADOS.has(rel)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("Prohibido");
    return;
  }
  // fotos subidas desde el panel: viven en el disco persistente (las de referencia vienen con el código)
  if (DISCO && primera === "fotos" && partesRel.length === 2) archivo = path.join(DIR_FOTOS, partesRel[1]);
  fs.readFile(archivo, (err, datos) => {
    // config.js lleva el modo demostración que decidió el servidor (variable UBADOMI_DEMO)
    if (!err && rel === "config.js") datos = Buffer.concat([datos, Buffer.from(`\nwindow.CONFIG.MODO_DEMO = ${MODO_DEMO};\n`)]);
    if (err) {
      fs.readFile(path.join(RAIZ, "404.html"), (e2, pag) => {
        res.writeHead(404, { "Content-Type": e2 ? "text/plain; charset=utf-8" : "text/html; charset=utf-8" });
        res.end(e2 ? "No encontrado" : pag);
      });
      return;
    }
    // las fotos subidas tienen nombre único: se pueden guardar en caché mucho tiempo
    const cache = primera === "fotos" && /\.(webp|jpg|png)$/i.test(archivo) ? "public, max-age=31536000, immutable" : "no-cache";
    res.writeHead(200, { "Content-Type": TIPOS[path.extname(archivo).toLowerCase()] || "application/octet-stream", "Cache-Control": cache, "X-Content-Type-Options": "nosniff" });
    res.end(datos);
  });
}

/* ---------------- Servidor ---------------- */
const CABECERAS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), payment=(), geolocation=(self)"
};

const servidor = http.createServer(async (req, res) => {
  for (const k in CABECERAS) res.setHeader(k, CABECERAS[k]);
  // en el hosting: siempre HTTPS (la ubicación del navegador y la app instalable lo exigen)
  if (SALTOS_PROXY) {
    const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    if (proto === "http" && req.headers.host) { res.writeHead(301, { Location: "https://" + req.headers.host + req.url }); return res.end(); }
    if (proto === "https") res.setHeader("Strict-Transport-Security", "max-age=15552000");
  }
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch (e) { return json(res, 400, { error: "Dirección inválida" }); }
  const partes = url.pathname.split("/").filter(Boolean);
  try {
    if (partes[0] === "api" && partes[1] === "whatsapp" && partes[2] === "webhook" && partes.length === 3) return await webhookWhatsApp(req, res, url);
    if (partes[0] === "api" && partes[1] === "chat") return await apiCliente(req, res, url, partes);
    if (partes[0] === "api" && partes[1] === "op") return await apiOperador(req, res, url, partes);
    if (partes[0] === "api" && partes[1] === "comercios" && req.method === "GET") {
      return json(res, 200, { comercios: comercios ? comercios.filter((x) => x.activo !== false && (MODO_DEMO || !x.demo)) : null });
    }
    if (partes[0] === "api") return json(res, 404, { error: "Ruta no encontrada" });
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Método no permitido" });
    estatico(req, res, url);
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 400, { error: e.message || "Solicitud inválida" });
  }
});
// conexiones lentas o colgadas no ocupan el servidor para siempre (las de tiempo real se mantienen con latidos)
servidor.headersTimeout = 20000;
servidor.requestTimeout = 60000;

wa = crearWhatsApp();
bot = crearBot({
  convs, agregarMensaje, avisar, aliadosVigentes, otrosRestaurantes: () => OTROS_RESTAURANTES,
  crearPedidoAliado, cancelarPorCliente, nombreEstado, alertaOperador, escribiendo, BARRIOS, CFG, ENVIO_DEFECTO
});

servidor.listen(PUERTO, () => {
  console.log(`\n  UbaDomi listo en      http://localhost:${PUERTO}`);
  console.log(`  Panel del operador:   http://localhost:${PUERTO}/operador.html`);
  console.log(`  Clave del operador:   ${process.env.UBADOMI_CLAVE ? "(variable UBADOMI_CLAVE)" : CLAVE + "   (guardada en datos/clave-operador.txt)"}`);
  console.log(`  Modo demostración:    ${MODO_DEMO ? "activado" : "desactivado"}${SALTOS_PROXY ? `   · detrás de ${SALTOS_PROXY} proxy` : ""}`);
  console.log(`  Asistente con IA:     ${bot.activo ? `activado (${bot.modelo}, esfuerzo ${bot.esfuerzo})` : "apagado (falta ANTHROPIC_API_KEY)"}`);
  console.log(`  WhatsApp:             ${wa.activo ? `activado (webhook en /api/whatsapp/webhook, API ${wa.version})` : "apagado (faltan las variables WHATSAPP_*)"}`);
  console.log("  Ctrl+C para detener\n");
});
