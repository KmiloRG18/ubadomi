// Prueba de la asignación automática de domiciliarios (WhatsApp de Meta simulado)
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copiaProyecto, OUT } from "./_comun.mjs";
const PROY = copiaProyecto();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, mal = 0;
const check = (cond, txt) => { if (cond) ok++; else mal++; console.log((cond ? "✔ " : "✘ ") + txt); };
const disco = join(OUT, "disco-doms"); rmSync(disco, { recursive: true, force: true }); mkdirSync(join(disco, "datos"), { recursive: true });
writeFileSync(join(disco, "datos", "comercios.json"), JSON.stringify([{ id: "a-prueba", nombre: "Hamburguesas La Prueba", categoria: "rapida", telefono: "3001112233", direccion: "Calle 6 # 7-10", costoEnvio: 3000, lat: 5.3095, lng: -73.8155, productos: [{ nombre: "Hamburguesa sencilla", precio: 12000 }] }]));
// Meta simulado: guarda lo que se envía
const enviados = [];
let fallarA = null;
const graph = http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
  const m = JSON.parse(b || "{}");
  if (m.to) enviados.push(m);
  if (fallarA && m.to === fallarA && m.type !== "text") { res.writeHead(400, { "content-type": "application/json" }); return res.end('{"error":{"message":"fuera de la ventana","code":131047}}'); }
  res.writeHead(200, { "content-type": "application/json" }); res.end('{"messages":[{"id":"wamid.x"}]}'); }); }).listen(8343);
const srv = spawn(process.execPath, ["servidor.js"], { cwd: PROY, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PORT: "8341", UBADOMI_DISCO: disco, UBADOMI_DEMO: "0", UBADOMI_CLAVE: "clave-de-prueba-123", ANTHROPIC_API_KEY: "",
  WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_ID: "111", WHATSAPP_VERIFY_TOKEN: "v", WHATSAPP_APP_SECRET: "s", WHATSAPP_API_BASE: "http://127.0.0.1:8343" } });
const B = "http://localhost:8341";
for (let i = 0; i < 40; i++) { try { await fetch(B + "/"); break; } catch { await sleep(150); } }
const req = async (metodo, ruta, cuerpo, cab = {}) => { const r = await fetch(B + ruta, { method: metodo, headers: { "Content-Type": "application/json", ...cab }, body: cuerpo ? JSON.stringify(cuerpo) : undefined }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const { j: login } = await req("POST", "/api/op/login", { clave: "clave-de-prueba-123" });
const OP = { Authorization: "Bearer " + login.token };
const opApi = (m, r, c) => req(m, "/api/op" + r, c, OP);
const webhook = (from, msg) => { const s = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: from, profile: { name: "X" } }], messages: [{ from, id: "wamid." + crypto.randomBytes(5).toString("hex"), ...msg }] } }] }] });
  return fetch(B + "/api/whatsapp/webhook", { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + crypto.createHmac("sha256", "s").update(s).digest("hex") }, body: s }); };
const boton = (from, id) => webhook(from, { type: "interactive", interactive: { type: "button_reply", button_reply: { id, title: "x" } } });
const conv = async (id) => (await opApi("GET", "/conversaciones/" + id)).j;
const REST = "573001112233", ANA = "573101111111", BETO = "573202222222";

// 1. Domiciliarios: Ana y Beto en turno, Carlos fuera de turno
let r = await opApi("PUT", "/domiciliarios", { domiciliarios: [
  { nombre: "Ana Torres", telefono: "310 111 1111", vehiculo: "Moto ABC12D", enTurno: true },
  { nombre: "Beto Ruiz", telefono: "3202222222", vehiculo: "Bicicleta", enTurno: true },
  { nombre: "Carlos Paz", telefono: "3153333333", enTurno: false }] });
check(r.status === 200 && r.j.domiciliarios.length === 3, "se guardan 3 domiciliarios");
check(r.j.domiciliarios.filter((d) => d.estado === "libre").length === 2 && r.j.domiciliarios[2].estado === "fuera", "2 libres y 1 fuera de turno");
check((await opApi("PUT", "/domiciliarios", { domiciliarios: [{ nombre: "" }] })).status === 400, "rechaza un domiciliario sin nombre");
check((await req("GET", "/api/op/domiciliarios")).status === 401, "la lista exige sesión del operador");

// 2. Tres clientes hacen pedido
const clientes = [];
for (const [n, t] of [["Laura", "3157770001"], ["Pedro", "3157770002"], ["Sofía", "3157770003"]]) {
  const { j: c } = await req("POST", "/api/chat", { nombre: n, telefono: t, consentimiento: true });
  const p = await req("POST", `/api/chat/${c.id}/pedido`, { pedido: { comercio: { id: "a-prueba" }, items: [{ nombre: "Hamburguesa sencilla", qty: 1 }], direccion: { barrio: "Centro", detalle: "Cra 5 # 4-20 casa azul", lat: 5.308, lng: -73.815 } } }, { "X-Token": c.token });
  check(p.status === 201, `pedido de ${n} creado`);
  clientes.push(c);
}
await sleep(500);
const pedidoDe = async (c) => (await conv(c.id)).pedido;
const idsPed = await Promise.all(clientes.map(async (c) => (await pedidoDe(c)).id));

// 3. El restaurante acepta y marca listos los tres pedidos (por WhatsApp)
for (let i = 0; i < 3; i++) { await boton(REST, `ub|${clientes[i].id}|${idsPed[i]}|aceptar`); await sleep(150); }
for (let i = 0; i < 3; i++) { await boton(REST, `ub|${clientes[i].id}|${idsPed[i]}|listo`); await sleep(600); }
await sleep(800);
const p0 = await pedidoDe(clientes[0]), p1 = await pedidoDe(clientes[1]), p2 = await pedidoDe(clientes[2]);
check(p0.estadoIdx === 4 && p1.estadoIdx === 4, "los dos primeros pedidos quedan «Asignado»");
check(new Set([p0.domiciliario?.nombre, p1.domiciliario?.nombre]).size === 2 && [p0, p1].every((p) => ["Ana Torres", "Beto Ruiz"].includes(p.domiciliario?.nombre)), `se reparten entre Ana y Beto (${p0.domiciliario?.nombre}, ${p1.domiciliario?.nombre})`);
check(p2.estadoIdx === 3 && !p2.domiciliario, "el tercero espera (todos ocupados)");
const c2 = await conv(clientes[2].id);
check(c2.alerta && /ocupados/.test(c2.alerta.texto), "el panel recibe la alerta de que todos están ocupados");
check(!(p0.domiciliario.nombre === "Carlos Paz" || p1.domiciliario.nombre === "Carlos Paz"), "no se asigna a quien está fuera de turno");
const msjCliente = (await req("GET", `/api/chat/${clientes[0].id}`, null, { "X-Token": clientes[0].token })).j.mensajes.map((m) => m.texto).join("\n");
check(new RegExp("Asignamos a " + p0.domiciliario.nombre).test(msjCliente), "el cliente ve el nombre de su domiciliario");

// 4. Mensaje de WhatsApp a los domiciliarios
const aDom = (num) => enviados.filter((m) => m.to === num && m.type === "interactive");
const numDe = (p) => (p.domiciliario.nombre === "Ana Torres" ? ANA : BETO);
const msjA = aDom(numDe(p0))[0];
check(!!msjA, "al domiciliario le llega el pedido por WhatsApp");
const cuerpo = msjA?.interactive?.body?.text || "";
check(/Recoger en: Hamburguesas La Prueba/.test(cuerpo) && /Laura · 3157770001/.test(cuerpo) && /Cra 5 # 4-20/.test(cuerpo) && /maps\.google\.com\/\?q=5\.308,-73\.815/.test(cuerpo) && /\$15\.000/.test(cuerpo), "el mensaje trae restaurante, cliente, dirección, mapa y valor a cobrar");
check(msjA?.interactive?.action?.buttons?.length === 2, "con los botones «Ya lo recogí» y «Entregado»");

// 5. Un número que no es el domiciliario no puede tocar los botones
await boton("573009999999", `dm|${clientes[0].id}|${p0.id}|entregado`); await sleep(300);
check((await pedidoDe(clientes[0])).estadoIdx === 4, "otro número no puede marcar el pedido");

// 6. El domiciliario del primer pedido lo recoge y lo entrega -> queda libre y toma el tercero
await boton(numDe(p0), `dm|${clientes[0].id}|${p0.id}|recogido`); await sleep(300);
check((await pedidoDe(clientes[0])).estadoIdx === 5, "«Ya lo recogí» pasa el pedido a «En camino»");
await boton(numDe(p0), `dm|${clientes[0].id}|${p0.id}|entregado`); await sleep(900);
check((await pedidoDe(clientes[0])).estadoIdx === 6, "«Entregado» cierra el pedido");
const p2b = await pedidoDe(clientes[2]);
check(p2b.estadoIdx === 4 && p2b.domiciliario?.nombre === p0.domiciliario.nombre, `el pedido que esperaba se asigna solo a quien quedó libre (${p2b.domiciliario?.nombre})`);
check(!(await conv(clientes[2].id)).alerta, "la alerta de «todos ocupados» se quita sola");

// 7. Cancelar un pedido libera al domiciliario
const r7 = await opApi("POST", `/conversaciones/${clientes[1].id}/cancelar`, { motivo: "prueba" }); await sleep(600);
const lista7 = (await opApi("GET", "/domiciliarios")).j.domiciliarios;
check(r7.status === 200 && lista7.find((d) => d.nombre === p1.domiciliario.nombre).estado === "libre", "al cancelar, su domiciliario queda libre");
check(enviados.some((m) => m.to === numDe(p1) && m.type === "text" && /cancelado/.test(m.text.body)), "y le avisa por WhatsApp que no tiene que llevarlo");

// 8. Domiciliario que escribe a mano
await webhook(numDe(p1), { type: "text", text: { body: "hola" } }); await sleep(300);
check(enviados.some((m) => m.to === numDe(p1) && m.type === "text" && /Estás en turno/.test(m.text.body)), "si el domiciliario escribe «hola», le confirma que está en turno (no lo trata como cliente)");

// 9. Nadie en turno: alerta distinta; al activar a Carlos se asigna solo
await opApi("PUT", "/domiciliarios", { domiciliarios: lista7.map((d) => ({ ...d, enTurno: false })) });
const { j: c4 } = await req("POST", "/api/chat", { nombre: "Marta", telefono: "3157770004", consentimiento: true });
await req("POST", `/api/chat/${c4.id}/pedido`, { pedido: { comercio: { id: "a-prueba" }, items: [{ nombre: "Hamburguesa sencilla", qty: 2 }], direccion: { barrio: "Centro", detalle: "Calle 8 # 6-30" } } }, { "X-Token": c4.token });
const p4 = await pedidoDe(c4);
await opApi("POST", `/conversaciones/${c4.id}/estado`, { estadoIdx: 3 }); await sleep(800);
let c4v = await conv(c4.id);
check(c4v.pedido.estadoIdx === 3 && /no hay domiciliarios en turno/.test(c4v.alerta?.texto || ""), "si nadie está en turno, avisa al equipo");
const actual = (await opApi("GET", "/domiciliarios")).j.domiciliarios;
await opApi("PUT", "/domiciliarios", { domiciliarios: actual.map((d) => ({ ...d, enTurno: d.nombre === "Carlos Paz" })) }); await sleep(500);
c4v = await conv(c4.id);
check(c4v.pedido.estadoIdx === 4 && c4v.pedido.domiciliario?.nombre === "Carlos Paz", "al poner a Carlos en turno, el pedido se le asigna solo");

// 10. WhatsApp no deja escribirle (ventana de 24 h): se asigna igual y el equipo recibe la alerta para llamarlo
await opApi("POST", `/conversaciones/${clientes[2].id}/estado`, { estadoIdx: 6 }); await sleep(500); // Ana entrega el de Sofía
fallarA = ANA;
await opApi("PUT", "/domiciliarios", { domiciliarios: actual.map((d) => ({ ...d, enTurno: d.nombre === "Ana Torres" })) });
const { j: c5 } = await req("POST", "/api/chat", { nombre: "Julián", telefono: "3157770005", consentimiento: true });
await req("POST", `/api/chat/${c5.id}/pedido`, { pedido: { comercio: { id: "a-prueba" }, items: [{ nombre: "Hamburguesa sencilla", qty: 1 }], direccion: { barrio: "Centro", detalle: "Calle 9 # 5-10" } } }, { "X-Token": c5.token });
await opApi("POST", `/conversaciones/${c5.id}/estado`, { estadoIdx: 3 }); await sleep(900);
const c5v = await conv(c5.id);
check(c5v.pedido.domiciliario?.nombre === "Ana Torres" && /debe escribir primero/.test(c5v.alerta?.texto || ""), "si WhatsApp no deja escribirle, queda asignado y el equipo recibe alerta para llamarlo");
fallarA = null;

// 11. El operador lo cambia a mano por otro de la lista: se reconoce por el nombre y queda ocupado
await opApi("POST", `/conversaciones/${c5.id}/estado`, { estadoIdx: 4, domiciliario: { nombre: "beto ruiz", vehiculo: "Bicicleta", telefono: "3202222222" } }); await sleep(600);
const l11 = (await opApi("GET", "/domiciliarios")).j.domiciliarios;
check(l11.find((d) => d.nombre === "Beto Ruiz").estado === "ocupado" && l11.find((d) => d.nombre === "Ana Torres").estado === "libre", "al cambiarlo a mano, Beto queda ocupado y Ana libre");

// 12. Se guarda en el disco
srv.kill(); await sleep(500);
const srv2 = spawn(process.execPath, ["servidor.js"], { cwd: PROY, stdio: "ignore", env: { ...process.env, PORT: "8341", UBADOMI_DISCO: disco, UBADOMI_DEMO: "0", UBADOMI_CLAVE: "clave-de-prueba-123", ANTHROPIC_API_KEY: "", WHATSAPP_TOKEN: "" } });
for (let i = 0; i < 40; i++) { try { await fetch(B + "/"); break; } catch { await sleep(150); } }
const { j: login2 } = await req("POST", "/api/op/login", { clave: "clave-de-prueba-123" });
const l12 = (await req("GET", "/api/op/domiciliarios", null, { Authorization: "Bearer " + login2.token })).j.domiciliarios;
check(l12.length === 3 && l12.find((d) => d.nombre === "Beto Ruiz").estado === "ocupado", "la lista y quién está ocupado sobreviven a un reinicio");
srv2.kill(); graph.close();
console.log(`\n${ok} bien, ${mal} mal`);
process.exit(mal ? 1 : 0);
