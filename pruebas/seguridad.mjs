// Pruebas de seguridad y de modo demo/real del servidor UbaDomi
import { spawn } from "node:child_process";
import { readFileSync, rmSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

import { copiaProyecto, OUT } from "./_comun.mjs";
const PROY = copiaProyecto();
const SCR = OUT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, mal = 0;
const check = (nombre, cond, extra = "") => { cond ? ok++ : mal++; console.log((cond ? "  OK   " : "  FALLA") + " " + nombre + (extra ? "  → " + extra : "")); };

const caja = { window: {} };
vm.runInNewContext(readFileSync(join(PROY, "restaurantes.js"), "utf8"), caja);
const A0 = caja.window.RESTAURANTES_MANUALES[0];
const P0 = A0.productos[0];

async function arrancar(puerto, env) {
  const disco = join(SCR, "disco-" + puerto);
  rmSync(disco, { recursive: true, force: true }); mkdirSync(disco, { recursive: true });
  const proc = spawn(process.execPath, ["servidor.js"], { cwd: PROY, env: { ...process.env, PORT: String(puerto), UBADOMI_DISCO: disco, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let salida = ""; proc.stdout.on("data", (d) => (salida += d)); proc.stderr.on("data", (d) => (salida += d));
  for (let i = 0; i < 40; i++) { try { await fetch(`http://localhost:${puerto}/`); break; } catch { await sleep(150); } }
  return { proc, disco, salida: () => salida, base: `http://localhost:${puerto}` };
}
const J = { "Content-Type": "application/json" };
async function req(base, metodo, ruta, cuerpo, headers = {}) {
  const r = await fetch(base + ruta, { method: metodo, headers: { ...J, ...headers }, body: cuerpo ? JSON.stringify(cuerpo) : undefined, redirect: "manual" });
  let j = null; try { j = await r.json(); } catch {}
  return { s: r.status, j, h: r.headers };
}
const pedidoDe = (items, id = "a-0") => ({ pedido: { comercio: { id, nombre: "Truco", telefono: "1", lat: 1, lng: 1 }, items, envio: 0, direccion: { barrio: "Centro", detalle: "Calle 1", lat: 5.3, lng: -73.8 } } });

/* ===== 1) Modo demo (local) ===== */
console.log("\n[1] Servidor en modo demo");
let s = await arrancar(8291, { UBADOMI_CLAVE: "clave-de-prueba-123" });
let r = await fetch(s.base + "/");
check("cabecera X-Frame-Options", r.headers.get("x-frame-options") === "DENY");
check("CSP frame-ancestors", /frame-ancestors 'none'/.test(r.headers.get("content-security-policy") || ""));
check("Referrer-Policy", !!r.headers.get("referrer-policy"));
check("config.js trae MODO_DEMO = true", /MODO_DEMO = true;/.test(await (await fetch(s.base + "/config.js")).text()));
for (const f of ["/README.md", "/skills-lock.json", "/render.yaml", "/servidor.js", "/package.json", "/datos/clave-operador.txt", "/.git/config", "/.gitignore", "/%2e%2e/%2e%2e/Windows/win.ini"]) {
  const x = await fetch(s.base + f); check("bloqueado " + f, x.status === 403 || x.status === 404, String(x.status));
}
check("ruta mal codificada no tumba el servidor", (await fetch(s.base + "/%E0%A4%A")).status === 400);

// conversación
let c = await req(s.base, "POST", "/api/chat", { nombre: "Prueba", telefono: "3001234567", consentimiento: true });
check("crear conversación", c.s === 201);
const T = { "X-Token": c.j.token }, R = "/api/chat/" + c.j.id;
// precio manipulado
let p = await req(s.base, "POST", R + "/pedido", pedidoDe([{ nombre: P0.nombre, qty: 2, precio: 1 }]), T);
check("pedido con precio manipulado se acepta…", p.s === 201, String(p.s) + " " + JSON.stringify(p.j && p.j.error || ""));
const it = p.j && p.j.pedido && p.j.pedido.items[0];
check("…pero con el precio real del menú", it && it.precio === P0.precio, `${it && it.precio} vs ${P0.precio}`);
check("domicilio sale del comercio, no del navegador", p.j && p.j.pedido.envio === A0.costoEnvio, String(p.j && p.j.pedido.envio));
check("nombre del comercio sale del servidor", p.j && p.j.pedido.comercio.nombre === A0.nombre);
check("total = subtotal + envío reales", p.j && p.j.pedido.total === P0.precio * 2 + A0.costoEnvio);
await req(s.base, "POST", R + "/cancelar", {}, T);
p = await req(s.base, "POST", R + "/pedido", pedidoDe([{ nombre: "Langosta gratis", qty: 1, precio: 0 }]), T);
check("producto que no está en el menú → 409", p.s === 409, JSON.stringify(p.j));
p = await req(s.base, "POST", R + "/pedido", pedidoDe([{ nombre: P0.nombre, qty: 1 }], "no-existe"), T);
check("comercio inexistente → 400", p.s === 400);
// content-type
r = await fetch(s.base + "/api/chat", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ nombre: "X", telefono: "3001234567", consentimiento: true }) });
check("POST sin JSON (formulario de otra página) → 415", r.status === 415);
// SSE límite
const ctrls = [];
let ultimo = 0;
for (let i = 0; i < 7; i++) { const ac = new AbortController(); ctrls.push(ac); const x = await fetch(s.base + R + "/eventos?token=" + c.j.token, { signal: ac.signal }); ultimo = x.status; }
check("máximo 6 conexiones en vivo por chat", ultimo === 429, String(ultimo));
ctrls.forEach((a) => a.abort());
// login
let estados = [];
for (let i = 0; i < 9; i++) estados.push((await req(s.base, "POST", "/api/op/login", { clave: "mala" + i })).s);
check("8 claves malas → bloqueo 429", estados[7] === 401 && estados[8] === 429, estados.join(","));
check("bloqueado aunque la clave sea correcta", (await req(s.base, "POST", "/api/op/login", { clave: "clave-de-prueba-123" })).s === 429);
// fotos en disco
s.proc.kill();
s = await arrancar(8292, { UBADOMI_CLAVE: "clave-de-prueba-123" });
const tok = (await req(s.base, "POST", "/api/op/login", { clave: "clave-de-prueba-123" })).j.token;
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.alloc(40)]);
r = await fetch(s.base + "/api/op/fotos", { method: "POST", headers: { "Content-Type": "image/webp", Authorization: "Bearer " + tok }, body: webp });
const up = await r.json();
check("foto subida va al disco persistente", r.status === 201 && existsSync(join(s.disco, up.url)), up.url);
check("foto subida se sirve", (await fetch(s.base + "/" + up.url)).status === 200);
check("fotos de referencia siguen saliendo del código", (await fetch(s.base + "/fotos/referencia/pizza-1.webp")).status === 200);
check("no quedan fotos en la carpeta del proyecto", readdirSync(join(PROY, "fotos")).every((f) => f === "referencia"));
check("datos guardados en el disco, no en el proyecto", existsSync(join(s.disco, "datos")));
const diag = await req(s.base, "GET", "/api/op/diagnostico", null, { Authorization: "Bearer " + tok });
check("diagnóstico solo con sesión", (await req(s.base, "GET", "/api/op/diagnostico")).s === 401 && diag.s === 200, JSON.stringify(diag.j));
s.proc.kill();

/* ===== 2) Modo real + proxy + producción ===== */
console.log("\n[2] Servidor en modo real, detrás de proxy, en producción");
s = await arrancar(8293, { UBADOMI_CLAVE: "clave-de-prueba-123", UBADOMI_DEMO: "0", UBADOMI_PROXY: "2", NODE_ENV: "production" });
check("config.js trae MODO_DEMO = false", /MODO_DEMO = false;/.test(await (await fetch(s.base + "/config.js", { headers: { "X-Forwarded-For": "1.1.1.1, 10.0.0.1", "X-Forwarded-Proto": "https" } })).text()));
r = await fetch(s.base + "/", { headers: { "X-Forwarded-Proto": "http", "X-Forwarded-For": "1.1.1.1, 10.0.0.1" }, redirect: "manual" });
check("http → https (301)", r.status === 301 && /^https:/.test(r.headers.get("location") || ""), r.headers.get("location"));
r = await fetch(s.base + "/", { headers: { "X-Forwarded-Proto": "https", "X-Forwarded-For": "1.1.1.1, 10.0.0.1" } });
check("HSTS con https", !!r.headers.get("strict-transport-security"));
const H = (ip) => ({ "X-Forwarded-Proto": "https", "X-Forwarded-For": `9.9.9.9, ${ip}, 10.0.0.1` });
c = await req(s.base, "POST", "/api/chat", { nombre: "Prueba", telefono: "3001234567", consentimiento: true }, H("2.2.2.2"));
p = await req(s.base, "POST", "/api/chat/" + c.j.id + "/pedido", pedidoDe([{ nombre: P0.nombre, qty: 1 }]), { ...H("2.2.2.2"), "X-Token": c.j.token });
check("comercio de demostración no recibe pedidos en modo real", p.s === 400, JSON.stringify(p.j));
estados = [];
for (let i = 0; i < 8; i++) estados.push((await req(s.base, "POST", "/api/op/login", { clave: "mala" }, H("3.3.3.3"))).s);
const otro = await req(s.base, "POST", "/api/op/login", { clave: "clave-de-prueba-123" }, H("4.4.4.4"));
check("el bloqueo de una IP no afecta a otra (IP real tras el proxy)", otro.s === 200, String(otro.s));
const spoof = await req(s.base, "POST", "/api/op/login", { clave: "mala" }, { "X-Forwarded-Proto": "https", "X-Forwarded-For": "8.8.8.8, 3.3.3.3, 10.0.0.1" });
check("cambiar la IP falsa de la izquierda no salta el bloqueo", spoof.s === 429, String(spoof.s));
const tok2 = otro.j.token;
const d2 = await req(s.base, "GET", "/api/op/diagnostico", null, { ...H("4.4.4.4"), Authorization: "Bearer " + tok2 });
check("diagnóstico ve la IP real", d2.j && d2.j.ipDetectada === "4.4.4.4", JSON.stringify(d2.j));
s.proc.kill();

/* ===== 3) Producción sin clave o con clave corta ===== */
console.log("\n[3] Arranque en producción sin clave segura");
for (const [nombre, env] of [["sin clave", {}], ["clave corta", { UBADOMI_CLAVE: "1234" }]]) {
  const x = await arrancar(8294, { NODE_ENV: "production", UBADOMI_CLAVE: "", ...env });
  await sleep(800);
  check("no arranca " + nombre, x.proc.exitCode === 1, x.salida().trim().split("\n")[0]);
  x.proc.kill();
}

console.log(`\nResultado: ${ok} OK, ${mal} fallas`);
process.exit(mal ? 1 : 0);
