// Prueba del asistente con IA y WhatsApp contra servidores simulados (no gasta dinero ni manda mensajes reales)
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { copiaProyecto, OUT } from "./_comun.mjs";
const RAIZ = copiaProyecto();
const DISCO = path.join(OUT, "disco-bot");
const MODELO = process.env.MODELO_PRUEBA || "claude-opus-5-5", HAIKU = /haiku/.test(MODELO);
const P_APP = 8301, P_IA = 8302, P_WA = 8303;
const SECRETO = "secreto-app", VERIFY = "verif-123", PHONE_ID = "111222";
const REST = "573001112233", CLI_WA = "573109998877";

let ok = 0, mal = 0;
const prueba = (nombre, cond, extra) => { if (cond) { ok++; console.log("  ✓", nombre); } else { mal++; console.log("  ✗", nombre, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ""); } };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(fn, ms = 6000) { const fin = Date.now() + ms; while (Date.now() < fin) { const v = await fn(); if (v) return v; await espera(80); } return null; }

/* ---------- datos: un aliado con WhatsApp ---------- */
fs.rmSync(DISCO, { recursive: true, force: true });
fs.mkdirSync(path.join(DISCO, "datos"), { recursive: true });
fs.writeFileSync(path.join(DISCO, "datos", "comercios.json"), JSON.stringify([{
  id: "a-prueba", nombre: "Hamburguesas La Prueba", categoria: "rapida", cocina: "hamburguesas", barrio: "Centro",
  telefono: "3001112233", costoEnvio: 3000, lat: 5.3095, lng: -73.8155, activo: true,
  productos: [{ nombre: "Hamburguesa sencilla", precio: 12000 }, { nombre: "Gaseosa", precio: 3000 }, { nombre: "Malteada", precio: 8000, disponible: false }]
}]));

/* ---------- Anthropic simulado ---------- */
const pedidosIA = [];
const respuesta = (content, stop_reason) => ({ id: "msg_" + crypto.randomBytes(4).toString("hex"), type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } });
const pensar = { type: "thinking", thinking: "razonando", signature: "firma-" + Math.random() };
const usar = (name, input) => respuesta([pensar, { type: "tool_use", id: "toolu_" + crypto.randomBytes(4).toString("hex"), name, input }], "tool_use");
const decir = (text) => respuesta([pensar, { type: "text", text }], "end_turn");
const ia = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const cuerpo = JSON.parse(b);
    pedidosIA.push({ url: req.url, headers: req.headers, cuerpo });
    const msgs = cuerpo.messages, ult = msgs[msgs.length - 1];
    let r;
    if (ult.role === "user" && Array.isArray(ult.content) && ult.content[0].type === "tool_result") {
      const tu = msgs[msgs.length - 2].content.find((x) => x.type === "tool_use");
      const res2 = JSON.parse(ult.content[0].content);
      if (tu.name === "buscar_restaurantes") r = usar("ver_menu", { comercio_id: res2.aliados[0].id });
      else if (tu.name === "ver_menu") r = decir(`En ${res2.nombre}: 1 ${res2.productos[0].nombre} $${res2.productos[0].precio} + domicilio $${res2.domicilio}. ¿Confirmas?`);
      else if (tu.name === "crear_pedido") r = decir(res2.ok ? `¡Listo! Tu pedido ${res2.pedido.id} va al restaurante. Total ${res2.pedido.total}.` : "No pude: " + res2.error);
      else if (tu.name === "pasar_a_operador") r = decir("Te comunico con una persona.");
      else r = decir("ok");
    } else {
      const texto = [...msgs].reverse().find((m) => m.role === "user" && typeof m.content === "string").content.toLowerCase();
      if (texto.includes("error500")) { res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "falla simulada" } })); }
      if (texto.includes("hamburguesa")) r = usar("buscar_restaurantes", { texto: "hamburguesa" });
      else if (/(^|\s)s[ií]([\s,.!]|$)/.test(texto)) r = usar("crear_pedido", { comercio_id: "a-prueba", productos: [{ nombre: "Hamburguesa sencilla", cantidad: 2 }], barrio: "Otro", direccion: "Calle 5 # 6-7, casa azul", notas: "" });
      else if (texto.includes("persona")) r = usar("pasar_a_operador", { motivo: "quiere hablar con alguien", resumen: "cliente pide humano" });
      else r = decir("¡Hola! ¿Qué se te antoja?");
    }
    res.writeHead(200, { "content-type": "application/json", "request-id": "req_x" });
    res.end(JSON.stringify(r));
  });
});

/* ---------- Graph API (WhatsApp) simulada ---------- */
const enviadosWa = [];
let falla131047 = false;
const graph = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const cuerpo = JSON.parse(b || "{}");
    enviadosWa.push({ url: req.url, auth: req.headers.authorization, cuerpo });
    if (falla131047 && cuerpo.to === REST) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { code: 131047, message: "Re-engagement message" } })); }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid." + crypto.randomBytes(4).toString("hex") }] }));
  });
});

await new Promise((r) => ia.listen(P_IA, "127.0.0.1", r));
await new Promise((r) => graph.listen(P_WA, "127.0.0.1", r));

const srv = spawn(process.execPath, ["servidor.js"], {
  cwd: RAIZ, stdio: ["ignore", "pipe", "pipe"],
  env: Object.assign({}, process.env, {
    PORT: String(P_APP), UBADOMI_DISCO: DISCO, UBADOMI_DEMO: "0", UBADOMI_CLAVE: "clave-de-prueba-123",
    ANTHROPIC_API_KEY: "sk-prueba", ANTHROPIC_BASE_URL: `http://127.0.0.1:${P_IA}`,
    WHATSAPP_TOKEN: "tok-prueba", WHATSAPP_PHONE_ID: PHONE_ID, WHATSAPP_VERIFY_TOKEN: VERIFY, WHATSAPP_APP_SECRET: SECRETO,
    WHATSAPP_API_BASE: `http://127.0.0.1:${P_WA}`, UBADOMI_MODELO_IA: MODELO, UBADOMI_URL_PUBLICA: "https://ubadomi.onrender.com", NODE_ENV: ""
  })
});
let log = ""; srv.stdout.on("data", (d) => (log += d)); srv.stderr.on("data", (d) => (log += d));
const B = `http://127.0.0.1:${P_APP}`;
await hasta(async () => fetch(B + "/").then(() => true).catch(() => false));

const api = async (ruta, { metodo = "GET", cuerpo, token, crudo, cab = {} } = {}) => {
  const r = await fetch(B + ruta, { method: metodo, headers: Object.assign(cuerpo ? { "Content-Type": "application/json" } : {}, token ? { Authorization: "Bearer " + token } : {}, cab), body: crudo !== undefined ? crudo : cuerpo ? JSON.stringify(cuerpo) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j };
};
const firmar = (s) => "sha256=" + crypto.createHmac("sha256", SECRETO).update(s).digest("hex");
const avisoWa = (from, mensaje, nombre = "Ana") => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "x", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID }, contacts: [{ wa_id: from, profile: { name: nombre } }], messages: [Object.assign({ from, id: "wamid.in" + crypto.randomBytes(5).toString("hex"), timestamp: "1" }, mensaje)] } }] }] });
const webhook = (cuerpo, firma = firmar(cuerpo)) => api("/api/whatsapp/webhook", { metodo: "POST", crudo: cuerpo, cab: { "Content-Type": "application/json", "X-Hub-Signature-256": firma } });

try {
  console.log("Arranque");
  prueba("log muestra IA y WhatsApp activados", /Asistente con IA:\s+activado/.test(log) && /WhatsApp:\s+activado/.test(log), log);
  const login = await api("/api/op/login", { metodo: "POST", cuerpo: { clave: "clave-de-prueba-123" } });
  const OP = login.j.token;
  const diag = await api("/api/op/diagnostico", { token: OP });
  prueba("diagnóstico informa bot y WhatsApp", diag.j.bot.activo === true && diag.j.bot.modelo === MODELO && diag.j.bot.esfuerzo === "low" && diag.j.whatsapp.activo === true, diag.j);
  prueba("bot.js y whatsapp.js no se sirven al público", (await api("/bot.js")).s === 403 && (await api("/whatsapp.js")).s === 403);

  console.log("Webhook: verificación y firma");
  let r = await fetch(`${B}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=12345`);
  prueba("GET con token correcto devuelve el reto", r.status === 200 && (await r.text()) === "12345");
  r = await fetch(`${B}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=12345`);
  prueba("GET con token incorrecto → 403", r.status === 403);
  const cuerpoX = avisoWa(CLI_WA, { type: "text", text: { body: "hola" } });
  prueba("POST sin firma → 401", (await api("/api/whatsapp/webhook", { metodo: "POST", crudo: cuerpoX, cab: { "Content-Type": "application/json" } })).s === 401);
  prueba("POST con firma falsa → 401", (await webhook(cuerpoX, "sha256=" + "0".repeat(64))).s === 401);
  prueba("POST firmado con otro secreto → 401", (await webhook(cuerpoX, "sha256=" + crypto.createHmac("sha256", "otro").update(cuerpoX).digest("hex"))).s === 401);
  prueba("POST con cuerpo alterado → 401", (await webhook(cuerpoX.replace("hola", "hola!"), firmar(cuerpoX))).s === 401);
  prueba("ningún mensaje se procesó con firmas malas", enviadosWa.length === 0 && Object.keys((await api("/api/op/conversaciones", { token: OP })).j).length === 0);

  console.log("Cliente web con el asistente");
  const nueva = await api("/api/chat", { metodo: "POST", cuerpo: { nombre: "Pedro Web", telefono: "3201234567", consentimiento: true } });
  const CID = nueva.j.id, TOK = nueva.j.token;
  const sse = await fetch(`${B}/api/chat/${CID}/eventos?token=${TOK}`);
  const lector = sse.body.getReader(); let sseTexto = "";
  (async () => { const dec = new TextDecoder(); for (;;) { const { value, done } = await lector.read(); if (done) break; sseTexto += dec.decode(value); } })().catch(() => {});
  await api(`/api/chat/${CID}/mensajes`, { metodo: "POST", cuerpo: { texto: "quiero una hamburguesa" }, cab: { "X-Token": TOK } });
  let conv = await hasta(async () => { const v = (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j; return v.mensajes.some((m) => m.bot) ? v : null; });
  const resp1 = conv && conv.mensajes.filter((m) => m.bot).pop();
  prueba("el asistente responde con el menú real (precio del servidor)", resp1 && resp1.texto.includes("Hamburguesa sencilla") && resp1.texto.includes("12000") && resp1.autor === "Asistente UbaDomi", conv && conv.mensajes);
  prueba("la página recibió «escribiendo» por tiempo real", sseTexto.includes('"tipo":"escribiendo","activo":true') && sseTexto.includes('"activo":false'), sseTexto.slice(0, 300));
  prueba("la vista del cliente no expone el hilo de la IA", conv && !("ia" in conv) && !JSON.stringify(conv).includes("signature"));
  const llam1 = pedidosIA.length;
  const p0 = pedidosIA[0];
  prueba(`llamada usa ${MODELO}, effort low, ${HAIKU ? "sin" : "con"} fallbacks y caché`, p0.cuerpo.model === MODELO && p0.cuerpo.output_config.effort === "low" && (HAIKU ? !("fallbacks" in p0.cuerpo) : p0.cuerpo.fallbacks === "default") && p0.cuerpo.cache_control.type === "ephemeral", p0.cuerpo);
  prueba("cabecera beta de fallback según el modelo", String(p0.headers["anthropic-beta"] || "").includes("server-side-fallback-2026-07-01") !== HAIKU, p0.headers["anthropic-beta"]);
  prueba("herramientas estrictas", p0.cuerpo.tools.every((t) => t.strict === true), p0.cuerpo.tools.map((t) => t.name));
  prueba("mensaje system de contexto tras el del usuario", p0.cuerpo.messages[0].role === "user" && p0.cuerpo.messages[1].role === "system", p0.cuerpo.messages.slice(0, 2));

  await api(`/api/chat/${CID}/mensajes`, { metodo: "POST", cuerpo: { texto: "sí, a la calle 5" }, cab: { "X-Token": TOK } });
  conv = await hasta(async () => { const v = (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j; return v.pedido ? v : null; });
  const ped = conv && conv.pedido;
  prueba("el asistente creó el pedido con precios del servidor", ped && ped.subtotal === 24000 && ped.envio === 3000 && ped.total === 27000 && ped.origen === "bot", ped);
  await hasta(async () => (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j.mensajes.filter((m) => m.bot).length >= 2);
  conv = (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j;
  prueba("no aparece «Recibimos tu pedido» duplicado cuando lo crea el asistente", !conv.mensajes.some((m) => m.texto.startsWith("Recibimos tu pedido")));
  prueba("el resumen del pedido queda marcado auto (el asistente no lo relee)", conv.mensajes.some((m) => m.pedidoId && m.auto));

  // historial solo crece al final y el sistema/herramientas no cambian (thinking preservado)
  let appendOnly = true, fijos = true;
  const delConv = pedidosIA.filter((p) => JSON.stringify(p.cuerpo.messages[0]).includes("hamburguesa"));
  for (let i = 1; i < delConv.length; i++) {
    const a = delConv[i - 1].cuerpo, b2 = delConv[i].cuerpo;
    if (JSON.stringify(b2.messages.slice(0, a.messages.length)) !== JSON.stringify(a.messages)) appendOnly = false;
    if (JSON.stringify(a.system) !== JSON.stringify(b2.system) || JSON.stringify(a.tools) !== JSON.stringify(b2.tools)) fijos = false;
  }
  prueba(`historial solo se agrega al final (${delConv.length} llamadas)`, appendOnly && delConv.length >= 4);
  prueba("system y tools idénticos byte a byte entre llamadas", fijos);
  prueba("los bloques thinking vuelven tal cual", JSON.stringify(delConv[delConv.length - 1].cuerpo.messages).includes('"type":"thinking"'));

  console.log("Restaurante por WhatsApp");
  const alRest = await hasta(async () => enviadosWa.find((e) => e.cuerpo.to === REST && e.cuerpo.type === "interactive"));
  prueba("el restaurante recibe el pedido con botones", alRest && alRest.cuerpo.interactive.action.buttons.length === 2 && alRest.cuerpo.interactive.body.text.includes(ped.id) && alRest.auth === "Bearer tok-prueba" && alRest.url === `/v26.0/${PHONE_ID}/messages`, alRest);
  const btnAceptar = alRest.cuerpo.interactive.action.buttons[0].reply;
  prueba("títulos de botón ≤ 20 caracteres", alRest.cuerpo.interactive.action.buttons.every((b) => b.reply.title.length <= 20));
  // otro número intenta aceptar
  await webhook(avisoWa("573005550000", { type: "interactive", interactive: { type: "button_reply", button_reply: btnAceptar } }));
  await espera(300);
  prueba("otro número no puede aceptar el pedido", (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j.pedido.estadoIdx === 0);
  const avisoAceptar = avisoWa(REST, { type: "interactive", interactive: { type: "button_reply", button_reply: btnAceptar } }, "Rest");
  await webhook(avisoAceptar);
  await webhook(avisoAceptar); // Meta reintenta el mismo aviso
  conv = await hasta(async () => { const v = (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j; return v.pedido.estadoIdx === 2 ? v : null; });
  prueba("restaurante acepta → pedido «En preparación»", !!conv, (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j.pedido);
  const btnListo = await hasta(async () => { const e = enviadosWa.filter((x) => x.cuerpo.to === REST && x.cuerpo.type === "interactive").pop(); return e && e.cuerpo.interactive.action.buttons[0].reply.id.endsWith("|listo") ? e.cuerpo.interactive.action.buttons[0].reply : null; });
  prueba("el restaurante recibe el botón «Pedido listo»", !!btnListo);
  prueba("aviso repetido no duplica mensajes", conv && conv.mensajes.filter((m) => m.texto.startsWith("Estado: Aceptado")).length === 1);
  await webhook(avisoWa(REST, { type: "interactive", interactive: { type: "button_reply", button_reply: btnListo } }, "Rest"));
  const lista = await hasta(async () => (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === CID && x.estado === "Listo" && x.alerta));
  prueba("pedido listo → estado «Listo» y alerta al operador", lista && /no hay domiciliarios en turno/.test(lista.alerta || ""), lista);
  await webhook(avisoWa(REST, { type: "text", text: { body: "se nos acabó el pan" } }, "Rest"));
  const conAviso = await hasta(async () => { const v = (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === CID); return v && /se nos acabó el pan/.test(v.alerta || "") ? v : null; });
  prueba("texto libre del restaurante llega al equipo como alerta", !!conAviso);
  const opConv = (await api(`/api/op/conversaciones/${CID}`, { token: OP })).j;
  prueba("vista del operador sin token ni hilo IA, con estado del bot", !("token" in opConv) && !("ia" in opConv) && opConv.botEstado === "activo" && opConv.whatsappActivo === true, Object.keys(opConv));
  await api(`/api/op/conversaciones/${CID}/leido`, { metodo: "POST", cuerpo: {}, token: OP });
  prueba("abrir el chat (leído) NO borra la alerta", !!(await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === CID).alerta);
  await api(`/api/op/conversaciones/${CID}/leido`, { metodo: "POST", cuerpo: { alerta: true }, token: OP });
  prueba("marcar la alerta como atendida la limpia", (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === CID).alerta === null);

  console.log("Operador toma y devuelve la conversación");
  await api(`/api/op/conversaciones/${CID}/mensajes`, { metodo: "POST", cuerpo: { texto: "Hola Pedro, soy Juan del equipo", autor: "Juan" }, token: OP });
  prueba("al escribir el operador, el bot queda en pausa", (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === CID).bot === "pausado");
  const antes = pedidosIA.length;
  await api(`/api/chat/${CID}/mensajes`, { metodo: "POST", cuerpo: { texto: "gracias Juan" }, cab: { "X-Token": TOK } });
  await espera(500);
  prueba("con el bot en pausa no se llama a la IA", pedidosIA.length === antes);
  r = await api(`/api/op/conversaciones/${CID}/bot`, { metodo: "POST", cuerpo: { activo: true }, token: OP });
  prueba("devolver al asistente", r.s === 200 && r.j.bot === "activo");
  await api(`/api/chat/${CID}/mensajes`, { metodo: "POST", cuerpo: { texto: "¿cómo va?" }, cab: { "X-Token": TOK } });
  await hasta(async () => pedidosIA.length > antes);
  const ultimoCtx = pedidosIA[pedidosIA.length - 1].cuerpo.messages.filter((m) => m.role === "system").pop();
  prueba("el asistente recibe lo que escribió el equipo como contexto", ultimoCtx && JSON.stringify(ultimoCtx).includes("soy Juan del equipo"), ultimoCtx);
  prueba("y los mensajes del cliente durante la pausa", JSON.stringify(pedidosIA[pedidosIA.length - 1].cuerpo.messages).includes("gracias Juan"));

  console.log("Error de la API → pasa a una persona");
  const n2 = await api("/api/chat", { metodo: "POST", cuerpo: { nombre: "Error Test", telefono: "3201112222", consentimiento: true } });
  await api(`/api/chat/${n2.j.id}/mensajes`, { metodo: "POST", cuerpo: { texto: "error500 por favor" }, cab: { "X-Token": n2.j.token } });
  const c2 = await hasta(async () => (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === n2.j.id && x.bot === "pausado"), 15000);
  prueba("falla de la IA: bot en pausa + alerta + aviso al cliente", c2 && /no está disponible/.test(c2.alerta || "") && /Te comunico con una persona/.test(c2.ultimo.texto), c2);

  console.log("Cliente por WhatsApp (Ley 1581)");
  const nWa0 = enviadosWa.length;
  await webhook(avisoWa(CLI_WA, { type: "text", text: { body: "quiero una hamburguesa" } }));
  const consent = await hasta(async () => enviadosWa.slice(nWa0).find((e) => e.cuerpo.to === CLI_WA && e.cuerpo.type === "interactive"));
  prueba("primer mensaje: pide autorización con botones", consent && /Ley 1581/.test(consent.cuerpo.interactive.body.text) && consent.cuerpo.interactive.body.text.includes("https://ubadomi.onrender.com/privacidad.html"), consent && consent.cuerpo);
  prueba("sin autorización no se guarda la conversación", !(await api("/api/op/conversaciones", { token: OP })).j.some((x) => x.canal === "whatsapp"));
  prueba("marca leído con «escribiendo»", enviadosWa.some((e) => e.cuerpo.status === "read" && e.cuerpo.typing_indicator));
  const nIA = pedidosIA.length;
  await webhook(avisoWa(CLI_WA, { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "ley1581|si", title: "Sí, autorizo" } } }));
  const cWa = await hasta(async () => (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.canal === "whatsapp"));
  prueba("al autorizar se crea la conversación de WhatsApp", cWa && cWa.cliente.telefono === "3109998877" && cWa.cliente.nombre === "Ana", cWa);
  const respWa = await hasta(async () => enviadosWa.find((e) => e.cuerpo.to === CLI_WA && e.cuerpo.type === "text" && /Hamburguesa sencilla/.test(e.cuerpo.text.body)), 8000);
  prueba("el asistente atiende el mensaje pendiente y responde por WhatsApp", !!respWa && pedidosIA.length > nIA);
  await webhook(avisoWa(CLI_WA, { type: "location", location: { latitude: 5.3095, longitude: -73.8155 } }));
  const cWa2 = await hasta(async () => { const v = (await api(`/api/op/conversaciones/${cWa.id}`, { token: OP })).j; return v.direccion && v.direccion.pos ? v : null; });
  prueba("ubicación de WhatsApp guarda la dirección con barrio", cWa2 && !!cWa2.direccion.barrio, cWa2 && cWa2.direccion);
  const n3 = enviadosWa.length;
  await webhook(avisoWa("573101231234", { type: "interactive", interactive: { type: "button_reply", button_reply: { id: "ley1581|no", title: "No autorizo" } } }));
  await hasta(async () => enviadosWa.length > n3);
  prueba("«No autorizo» no crea conversación", !(await api("/api/op/conversaciones", { token: OP })).j.some((x) => x.cliente.telefono === "3101231234"));

  console.log("Restaurante fuera de la ventana de 24 h");
  const n4 = await api("/api/chat", { metodo: "POST", cuerpo: { nombre: "Laura", telefono: "3157778888", consentimiento: true } });
  falla131047 = true;
  r = await api(`/api/chat/${n4.j.id}/pedido`, { metodo: "POST", cab: { "X-Token": n4.j.token }, cuerpo: { pedido: { comercio: { id: "a-prueba" }, items: [{ nombre: "Gaseosa", qty: 1, precio: 1 }], direccion: { barrio: "Centro", detalle: "Cra 1 # 2-3", lat: 5.3095, lng: -73.8155 } } } });
  prueba("pedido web con precio manipulado usa el del servidor", r.s === 201 && r.j.pedido.subtotal === 3000, r.j);
  const c4 = await hasta(async () => (await api("/api/op/conversaciones", { token: OP })).j.find((x) => x.id === n4.j.id && x.alerta));
  prueba("error 131047 → alerta clara al operador", c4 && /ventana de 24 h/.test(c4.alerta), c4);
  falla131047 = false;
  r = await api(`/api/op/conversaciones/${n4.j.id}/restaurante`, { metodo: "POST", cuerpo: {}, token: OP });
  prueba("reenviar al restaurante desde el panel", r.s === 200, r);
  r = await api(`/api/chat/${n4.j.id}/cancelar`, { metodo: "POST", cab: { "X-Token": n4.j.token }, cuerpo: { motivo: "me equivoqué" } });
  prueba("cancelar desde la página sigue funcionando", r.s === 200 && r.j.pedido.cancelado.por === "cliente");
  const est = await api(`/api/op/conversaciones/${CID}/estado`, { metodo: "POST", cuerpo: { estadoIdx: 4, domiciliario: { nombre: "Carlos", vehiculo: "moto" } }, token: OP });
  const cEst = (await api(`/api/chat/${CID}`, { cab: { "X-Token": TOK } })).j;
  prueba("cambio de estado del operador usa la frase con el domiciliario", est.s === 200 && cEst.mensajes.some((m) => m.texto === "Estado: Asignado — Asignamos a Carlos para llevar tu pedido."));
  r = await api(`/api/op/conversaciones/${CID}/bot`, { metodo: "POST", cuerpo: { activo: false }, token: OP });
  prueba("tomar la conversación desde el panel", r.j.bot === "pausado");
} catch (e) {
  mal++; console.log("ERROR", e);
} finally {
  console.log(`\n${ok} bien, ${mal} mal`);
  if (mal) console.log("--- log del servidor ---\n" + log.slice(-3000));
  srv.kill(); ia.close(); graph.close();
  setTimeout(() => process.exit(mal ? 1 : 0), 300);
}
