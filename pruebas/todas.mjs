// Corre todas las pruebas automáticas, una tras otra:  node pruebas/todas.mjs
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const SUITES = [
  ["Seguridad del servidor", "seguridad.mjs"],
  ["Asistente con IA y WhatsApp (simulados)", "asistente-whatsapp.mjs"],
  ["Domiciliarios y asignación automática", "domiciliarios.mjs"],
  ["Página en el navegador (Edge sin ventana)", "navegador.mjs"]
];
const resumen = [];
for (const [nombre, archivo] of SUITES) {
  console.log(`\n=== ${nombre} (${archivo}) ===`);
  const r = spawnSync(process.execPath, [join(DIR, archivo)], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 300000 });
  process.stdout.write(r.stdout || "");
  const salida = r.stdout || "";
  const ok = (salida.match(/^\s*(✓|✔|OK\s)/gm) || []).length, mal = (salida.match(/^\s*(✗|✘|FALLA)/gm) || []).length;
  resumen.push({ nombre, ok, mal, salida: r.status });
}
console.log("\n=== Resumen ===");
for (const s of resumen) console.log(`${s.mal === 0 && s.salida === 0 ? "OK " : "MAL"}  ${s.nombre}: ${s.ok}/${s.ok + s.mal}`);
process.exit(resumen.every((s) => s.mal === 0 && s.salida === 0) ? 0 : 1);
