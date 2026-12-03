// =========================================================
// UbaDomi — conexión con WhatsApp (API oficial de Meta: WhatsApp Business Platform / Cloud API)
//   - Verifica el webhook y la firma de cada aviso de Meta (X-Hub-Signature-256)
//   - Envía textos y botones, en orden, por cada número
// Variables: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET
//            (opcional) WHATSAPP_API_VERSION, WHATSAPP_API_BASE
// =========================================================
"use strict";
const crypto = require("crypto");

module.exports = function crearWhatsApp() {
  const TOKEN = (process.env.WHATSAPP_TOKEN || "").trim();
  const PHONE_ID = (process.env.WHATSAPP_PHONE_ID || "").trim();
  const VERIFY = (process.env.WHATSAPP_VERIFY_TOKEN || "").trim();
  const SECRETO = (process.env.WHATSAPP_APP_SECRET || "").trim();
  const VERSION = (process.env.WHATSAPP_API_VERSION || "v26.0").trim();
  const BASE = (process.env.WHATSAPP_API_BASE || "https://graph.facebook.com").replace(/\/+$/, "");
  // sin el secreto de la app no se puede comprobar que los avisos vienen de Meta: no se activa
  const activo = !!(TOKEN && PHONE_ID && VERIFY && SECRETO);

  // número en formato internacional sin "+" (Colombia: 57 + 10 dígitos)
  function telWa(tel) {
    const d = String(tel || "").split(/[;,/]/)[0].replace(/\D/g, "");
    if (/^3\d{9}$/.test(d)) return "57" + d;
    if (/^57\d{10}$/.test(d)) return d;
    return d.length >= 8 ? d : "";
  }
  const local = (wa) => (/^573\d{9}$/.test(wa) ? wa.slice(2) : wa);

  // GET del webhook: Meta pide que devolvamos hub.challenge si el token coincide
  function verificar(params) {
    if (!activo) return null;
    const token = params.get("hub.verify_token") || "";
    const ok = params.get("hub.mode") === "subscribe" && token.length === VERIFY.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(VERIFY));
    return ok ? params.get("hub.challenge") || "" : null;
  }

  // la firma es HMAC-SHA256 del cuerpo crudo con el secreto de la app
  function firmaValida(crudo, cabecera) {
    if (!activo || !cabecera || !/^sha256=[a-f0-9]{64}$/i.test(cabecera)) return false;
    const esperado = Buffer.from("sha256=" + crypto.createHmac("sha256", SECRETO).update(crudo).digest("hex"));
    const recibido = Buffer.from(cabecera.toLowerCase());
    return esperado.length === recibido.length && crypto.timingSafeEqual(esperado, recibido);
  }

  async function llamar(cuerpo) {
    const r = await fetch(`${BASE}/${VERSION}/${PHONE_ID}/messages`, {
      method: "POST",
      headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ messaging_product: "whatsapp" }, cuerpo)),
      signal: AbortSignal.timeout(15000)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error((j.error && (j.error.error_data && j.error.error_data.details || j.error.message)) || "WhatsApp respondió " + r.status);
      e.codigo = j.error && j.error.code;
      throw e;
    }
    return j;
  }

  // los mensajes a un mismo número salen en orden, uno detrás de otro
  const colas = new Map();
  function enCola(to, fn) {
    const previo = colas.get(to) || Promise.resolve();
    const p = previo.catch(() => {}).then(fn);
    colas.set(to, p);
    p.catch(() => {}).finally(() => { if (colas.get(to) === p) colas.delete(to); });
    return p;
  }

  function texto(to, body) {
    const partes = [];
    let resto = String(body || "").trim();
    while (resto.length > 4000) { const corte = resto.lastIndexOf("\n", 4000) > 1000 ? resto.lastIndexOf("\n", 4000) : 4000; partes.push(resto.slice(0, corte)); resto = resto.slice(corte).trim(); }
    if (resto) partes.push(resto);
    return enCola(to, async () => { for (const p of partes) await llamar({ to, type: "text", text: { body: p, preview_url: false } }); });
  }

  // hasta 3 botones; el título de cada uno admite 20 caracteres y el cuerpo 1024
  function botones(to, body, lista) {
    return enCola(to, () => llamar({
      to, type: "interactive",
      interactive: {
        type: "button",
        body: { text: String(body).slice(0, 1024) },
        action: { buttons: lista.slice(0, 3).map((b) => ({ type: "reply", reply: { id: String(b.id).slice(0, 256), title: String(b.title).slice(0, 20) } })) }
      }
    }));
  }

  // marca el mensaje como leído y muestra «escribiendo…» mientras se responde
  function leido(messageId) {
    if (!messageId) return;
    llamar({ status: "read", message_id: messageId, typing_indicator: { type: "text" } }).catch(() => {});
  }

  // saca los mensajes entrantes del aviso de Meta (ignora confirmaciones de entrega)
  function extraer(aviso) {
    const salida = [];
    for (const entry of (aviso && Array.isArray(aviso.entry) ? aviso.entry : [])) {
      for (const cambio of (Array.isArray(entry.changes) ? entry.changes : [])) {
        const v = cambio && cambio.field === "messages" && cambio.value;
        if (!v || v.metadata && PHONE_ID && v.metadata.phone_number_id && v.metadata.phone_number_id !== PHONE_ID) continue;
        const nombres = {};
        (v.contacts || []).forEach((k) => { if (k && k.wa_id) nombres[k.wa_id] = k.profile && k.profile.name; });
        for (const m of (v.messages || [])) {
          if (!m || !/^\d{8,15}$/.test(String(m.from || ""))) continue;
          const r = m.interactive && (m.interactive.button_reply || m.interactive.list_reply);
          salida.push({
            id: m.id, from: String(m.from), nombre: String(nombres[m.from] || "").slice(0, 80), tipo: m.type,
            texto: m.type === "text" && m.text ? String(m.text.body || "") : m.type === "button" && m.button ? String(m.button.text || "") : "",
            boton: r ? { id: String(r.id || ""), titulo: String(r.title || "") } : null,
            ubicacion: m.type === "location" && m.location ? { lat: Number(m.location.latitude), lng: Number(m.location.longitude) } : null
          });
        }
      }
    }
    return salida;
  }

  return { activo, version: VERSION, telWa, local, verificar, firmaValida, texto, botones, leido, extraer };
};
