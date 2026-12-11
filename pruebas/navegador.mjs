// Prueba en Edge real (CDP): modo real y modo demo, escritorio y celular
import { spawn } from "node:child_process";
import { writeFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { copiaProyecto, OUT as SALIDA, EDGE } from "./_comun.mjs";
const PROY = copiaProyecto();
const OUT = SALIDA;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, mal = 0;
const check = (n, c, x = "") => { c ? ok++ : mal++; console.log((c ? "  OK   " : "  FALLA") + " " + n + (x !== "" ? "  → " + x : "")); };

async function servidor(puerto, env) {
  const disco = join(OUT, "disco-nav-" + puerto); rmSync(disco, { recursive: true, force: true }); mkdirSync(disco, { recursive: true });
  const p = spawn(process.execPath, ["servidor.js"], { cwd: PROY, env: { ...process.env, PORT: String(puerto), UBADOMI_DISCO: disco, UBADOMI_CLAVE: "clave-de-prueba-123", ...env }, stdio: "ignore" });
  for (let i = 0; i < 40; i++) { try { await fetch(`http://localhost:${puerto}/`); break; } catch { await sleep(150); } }
  return p;
}
const PUERTO_CDP = 9351;
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${PUERTO_CDP}`, `--user-data-dir=${join(OUT, "perfil-nav")}`, "about:blank"], { stdio: "ignore" });
let info; for (let i = 0; i < 40; i++) { try { info = await (await fetch(`http://127.0.0.1:${PUERTO_CDP}/json/new?about:blank`, { method: "PUT" })).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(info.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let seq = 0; const pend = new Map(); let errores = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") errores.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === "Log.entryAdded" && d.params.entry.level === "error" && !/overpass|osrm|tile\.openstreetmap|Receiving end/i.test((d.params.entry.url || "") + d.params.entry.text)) errores.push("log: " + d.params.entry.text + " " + (d.params.entry.url || "")); };
const cmd = (method, params = {}) => { const id = ++seq; ws.send(JSON.stringify({ id, method, params })); return new Promise((r) => pend.set(id, r)); };
const ev = async (e) => { const r = await cmd("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) return "EXC: " + r.result.exceptionDetails.exception?.description; return r.result?.result?.value; };
const foto = async (n) => { const r = await cmd("Page.captureScreenshot", { format: "png" }); writeFileSync(join(OUT, n + ".png"), Buffer.from(r.result.data, "base64")); };
await cmd("Runtime.enable"); await cmd("Log.enable"); await cmd("Page.enable"); await cmd("Network.enable");
await cmd("Network.setCacheDisabled", { cacheDisabled: true });
const escritorio = () => cmd("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
const celular = () => cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
async function abrir(url) {
  await cmd("Page.navigate", { url }); await sleep(2500);
  for (let i = 0; i < 60 && !(await ev("document.querySelectorAll('#gridOtros .otro-card').length")); i++) await sleep(500);
  await sleep(800);
}
const sinScrollH = () => ev("document.documentElement.scrollWidth <= innerWidth + 1");

/* ===== MODO REAL ===== */
console.log("\n[Modo real]");
const real = await servidor(8296, { UBADOMI_DEMO: "0" });
await escritorio();
await abrir("http://localhost:8296/");
check("Bootstrap y Leaflet cargan con SRI", await ev("!!(window.bootstrap && window.L)"));
check("sin comercios de demostración", (await ev("document.querySelectorAll('.store-badge-demo').length")) === 0);
check("mensaje 'Pronto tendremos aliados'", /Pronto tendremos/.test(await ev("document.querySelector('#gridAliados').textContent")));
check("oculta '0 comercios aliados' en la portada", await ev("document.querySelector('#heroAliadosFila').classList.contains('d-none')"));
check("restaurantes del municipio cargados", (await ev("document.querySelectorAll('#gridOtros .otro-card').length")) > 0, await ev("document.querySelectorAll('#gridOtros .otro-card').length"));
await ev("document.querySelector('#gridAliados [data-abrir-chat]').click()"); await sleep(800);
check("'pídelo por el chat' abre el chat", await ev("(() => { const p = document.querySelector('#chatPanel, .chat-panel, [id*=chat][class*=open], [id*=chat].show'); return !!p && getComputedStyle(p).display !== 'none'; })()"));
await foto("real-escritorio");
await celular();
await abrir("http://localhost:8296/");
check("celular: sin desplazamiento horizontal (comercios)", await sinScrollH());
await ev("document.querySelector('#gridAliados').scrollIntoView({block:'start'}); scrollBy(0,-120)"); await sleep(600);
await foto("real-celular");
await ev("document.querySelector('[data-vista=seguimiento]').click()"); await sleep(1200);
check("seguimiento sin pedido: sin botón de demostración", await ev("document.querySelector('#btnPedidoDemo').classList.contains('d-none')"));
check("celular: sin desplazamiento horizontal (seguimiento)", await sinScrollH());
await foto("real-celular-seguimiento");
await ev("document.querySelector('[data-vista=mapa]').click()"); await sleep(2500);
check("celular: sin desplazamiento horizontal (mapa)", await sinScrollH());
await foto("real-celular-mapa");
check("modo real: sin errores de JavaScript", errores.length === 0, errores.join(" || "));
real.kill();

/* ===== MODO DEMO: compra completa con el servidor ===== */
console.log("\n[Modo demo: compra completa]");
errores = [];
const demo = await servidor(8297, {});
await escritorio();
await cmd("Page.navigate", { url: "http://localhost:8297/" }); await sleep(1500);
await ev(`localStorage.clear(); localStorage.setItem("ubadomi-direccion", JSON.stringify({ barrio: "Centro", detalle: "Calle 7 # 6-20", lat: 5.3085, lng: -73.8152 }))`);
await abrir("http://localhost:8297/");
check("aparecen los 6 comercios de demostración", (await ev("document.querySelectorAll('#gridAliados .store-card').length")) === 6);
await ev("document.querySelector('#gridAliados [data-menu]').click()"); await sleep(1200);
const prod = await ev("(() => { const b = document.querySelector('#modalProductos [data-add]'); const t = b.closest('[class*=producto], li, .row, div').textContent; b.click(); b.click(); return t.replace(/\\s+/g,' ').trim().slice(0,80); })()");
await sleep(500);
await ev("bootstrap.Modal.getInstance(document.querySelector('.modal.show'))?.hide()"); await sleep(600);
await ev("bootstrap.Offcanvas.getOrCreateInstance(document.querySelector('.offcanvas')).show()"); await sleep(800);
await ev(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', {bubbles:true})); }; set('clienteNombre', 'Cliente Prueba'); set('clienteTelefono', '3001234567'); document.getElementById('consentimiento').checked = true; document.getElementById('cartResumen').requestSubmit(); })()`);
await sleep(3000);
const pedido = await ev("JSON.stringify(JSON.parse(localStorage.getItem('ubadomi-pedido')||'null'))");
const pj = JSON.parse(pedido || "null");
check("el pedido llegó al servidor (gestionado por el equipo)", pj && pj.remoto === true, pj ? `#${pj.id} ${pj.comercio} total ${pj.total}` : "sin pedido");
check("producto agregado (2 unidades)", pj && pj.items && pj.items[0].qty === 2, prod);
check("pedido real: sin control piloto", await ev("document.querySelector('#controlPiloto').classList.contains('d-none')"));
await foto("demo-seguimiento");
await ev("document.querySelector('[data-vista=catalogo]').click()"); await sleep(600);
await ev("document.querySelector('[data-vista=seguimiento]').click()"); await sleep(800);
check("modo demo: sin errores de JavaScript", errores.length === 0, errores.join(" || "));
demo.kill();

console.log(`\nResultado: ${ok} OK, ${mal} fallas`);
edge.kill(); process.exit(mal ? 1 : 0);
