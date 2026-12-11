// Utilidades compartidas por las pruebas automáticas de UbaDomi.
// Cada prueba corre sobre una COPIA temporal del proyecto (nunca toca datos/ ni fotos/ reales)
// con el horario de atención abierto las 24 horas, para que el resultado no dependa de la hora.
import { mkdtempSync, mkdirSync, cpSync, readdirSync, readFileSync, writeFileSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PROY_REAL = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// carpeta temporal de esta corrida (discos de prueba, perfiles del navegador, capturas)
export const OUT = mkdtempSync(join(tmpdir(), "ubadomi-pruebas-"));

const EXCLUIR = new Set([".git", ".claude", ".vscode", "datos", "node_modules", "pruebas", "fotos", "docs"]);
export function copiaProyecto() {
  const dest = join(OUT, "proyecto");
  mkdirSync(dest, { recursive: true });
  for (const n of readdirSync(PROY_REAL)) {
    if (EXCLUIR.has(n)) continue;
    cpSync(join(PROY_REAL, n), join(dest, n), { recursive: true });
  }
  // solo las fotos de referencia (las subidas desde el panel no hacen falta)
  cpSync(join(PROY_REAL, "fotos", "referencia"), join(dest, "fotos", "referencia"), { recursive: true });
  // node_modules se enlaza (no se copia)
  if (existsSync(join(PROY_REAL, "node_modules"))) symlinkSync(join(PROY_REAL, "node_modules"), join(dest, "node_modules"), "junction");
  // horario abierto todo el día
  const cfg = join(dest, "config.js");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace(/abre:\s*"[^"]*"/, 'abre: "00:00"').replace(/cierra:\s*"[^"]*"/, 'cierra: "23:59"'));
  return dest;
}

// Navegador Edge (las pruebas de navegador lo controlan sin ventana). Se puede cambiar con EDGE_PATH.
export const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
