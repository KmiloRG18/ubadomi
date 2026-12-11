# UbaDomi · Domicilios en Ubaté

Sistema web de domicilios para la Villa de San Diego de Ubaté (Cundinamarca).
El cliente pide desde el menú de un comercio aliado o por chat a cualquier
restaurante; el equipo UbaDomi gestiona el pedido con el restaurante y el
cliente lo sigue en vivo en el mapa. Pago en efectivo contra entrega.

## Cómo encenderlo

Requisito: [Node.js](https://nodejs.org) 18 o superior. La única librería externa es el SDK de Anthropic para el asistente: `npm install` la primera vez.

```
npm start
```

- Página del cliente: http://localhost:8080
- Panel del operador: http://localhost:8080/operador.html
- La **clave del operador** aparece en la consola y queda en `datos/clave-operador.txt`.
  Para usar una propia: `set UBADOMI_CLAVE=miClave` (Windows) antes de `npm start`.

## Qué hay en cada parte

| Parte | Qué hace |
|---|---|
| **Comercios** | Aliados con menú y carrito + todos los restaurantes del municipio (OpenStreetMap o Google Maps). |
| **Mapa** | Restaurantes en el mapa, filtros, "Cerca de mí". |
| **Seguir pedido** | Los 7 estados del pedido, ruta por calles reales, cancelar, calificar y "Mis pedidos". |
| **Chat** | El cliente escribe a UbaDomi; puede borrar sus datos (Ley 1581). |
| **Asistente con IA** | Responde el chat de la página y el de WhatsApp: busca restaurantes, muestra el menú, arma el pedido y lo crea cuando el cliente confirma. Si algo se sale de lo normal, pasa la conversación al equipo. |
| **WhatsApp** | Los clientes escriben al número de UbaDomi (piden autorización de datos en el primer mensaje). Los pedidos llegan al restaurante con botones «Aceptar» / «No disponible» / «Pedido listo», que mueven el estado solos. |
| **Panel → Chats** | Responder, crear pedidos, escribir/llamar al restaurante, cambiar estados, notas internas. |
| **Panel → Comercios** | Crear y editar aliados y sus menús (precios, agotados, ocultar). «Publicar cambios» los muestra en la página. |
| **Panel → Domiciliarios** | Lista del equipo de reparto y quién está en turno. Cuando un pedido queda «Listo», se asigna solo al domiciliario libre que lleva más tiempo sin pedido; si todos están ocupados, espera y se asigna apenas uno entregue. |
| **Panel → Resumen** | Pedidos, ventas, ticket promedio, calificaciones y ranking por restaurante. |

## Archivos

| Archivo | Para qué |
|---|---|
| `config.js` | API key de Google (opcional), horario de atención, **datos del responsable de datos personales** (completar antes de publicar). |
| `restaurantes.js` | Aliados iniciales y barrios. Después de publicar desde el panel, manda `datos/comercios.json`. |
| `restaurantes-osm.json` | Copia de respaldo de OpenStreetMap. Actualizar con `npm run actualizar-osm`. |
| `restaurantes-locales.json` | Negocios de Ubaté que no están en OpenStreetMap (lista de UbaDomi, sacada de directorios públicos). Ubicación aproximada; los que no tienen `lat`/`lng` salen en la lista pero no en el mapa. Confirmar cada dato con el negocio y borrarlo de aquí cuando se vuelva aliado. |
| `datos/` | Conversaciones, pedidos, aliados y clave. **Contiene datos personales: no lo compartas.** |
| `marca/` | Logo de UbaDomi: ícono de la pestaña, de la app instalable y de la barra. |
| `fotos/` | Fotos de aliados y productos subidas desde el panel (públicas, en WebP). |
| `privacidad.html`, `terminos.html` | Política de datos (Ley 1581/2012) y términos del servicio. |
| `bot.js` | Asistente con IA (Claude): instrucciones, herramientas y conversación. |
| `pruebas/` | Pruebas automáticas (seguridad, asistente y WhatsApp simulados, domiciliarios, página en el navegador). Ver `pruebas/README.md`. |
| `whatsapp.js` | Conexión con la API oficial de WhatsApp (Meta): envío de mensajes y verificación del webhook. |

## Fotos de los negocios

- **Aliados:** en el panel → Comercios → «Subir foto» (negocio) y la cámara de cada producto. Se reducen en el navegador (1200 px el negocio, 600 px los productos) y luego «Publicar cambios». Usa fotos propias o autorizadas por el dueño.
- **Restaurantes de Google Maps:** con `GOOGLE_MAPS_API_KEY` en `config.js` cada restaurante muestra su primera foto de Google con el crédito del autor (Google lo exige). Requiere «Places API (New)»; pedir fotos tiene costo en la facturación de Google.
- **Mientras tanto (imágenes de referencia):** los negocios sin foto propia muestran una foto de su tipo de comida (bandeja paisa, almojábanas, pollo a la brasa…) tomada de Wikimedia Commons con licencia libre, en `fotos/referencia/`. Siempre van rotuladas «Imagen de referencia» y sus autores y licencias están en `creditos.html` (enlace en el pie de página). En cuanto un aliado sube su foto, o hay foto de Google, se reemplaza sola.
- No se copian fotos de la página de Google Maps: sus términos y los derechos de autor de quien las tomó no lo permiten.

## Comandos

```
npm start              # enciende el servidor
npm run actualizar-osm # actualiza la copia de restaurantes de OpenStreetMap
npm run check          # revisa la sintaxis de los archivos
```

## Publicarlo en internet (Render)

El archivo `render.yaml` ya trae todo configurado: plan Starter con disco de 1 GB, HTTPS y publicación automática cada vez que se sube un cambio a GitHub.

1. En https://render.com entra con tu cuenta de GitHub.
2. **New → Blueprint** → elige el repositorio `ubadomi` → **Apply**.
3. Al terminar, en el servicio → **Environment** copia el valor de `UBADOMI_CLAVE`: es la clave del panel del operador.
4. Entra a `https://<tu-servicio>.onrender.com/operador.html` y, ya con sesión, abre `/api/op/diagnostico`: `ipDetectada` debe ser tu IP pública (si sale una IP de Render, cambia `UBADOMI_PROXY` a `1`).
5. Completa `RESPONSABLE` en `config.js` (C.C./NIT, correo, WhatsApp) y súbelo a GitHub.

### Variables del servidor

| Variable | Para qué |
|---|---|
| `UBADOMI_CLAVE` | Clave del operador (mínimo 12 caracteres). En producción es obligatoria. |
| `UBADOMI_DEMO` | `0` = modo real (sin comercios ficticios ni controles de prueba); `1` = modo demostración para la sustentación. |
| `UBADOMI_DISCO` | Carpeta del disco persistente (`/var/data`): ahí quedan `datos/` y las fotos subidas. |
| `UBADOMI_PROXY` | Cuántos proxies hay delante (Render: `2`). Sirve para limitar abusos por la IP real del visitante. |
| `NODE_ENV` | `production` exige una clave segura para arrancar. |
| `ANTHROPIC_API_KEY` | Enciende el asistente con IA. Sin ella el chat lo atiende solo el equipo. |
| `UBADOMI_MODELO_IA` | Modelo del asistente. Por defecto `claude-opus-5-5`; `claude-haiku-5-5` es mucho más barato. |
| `UBADOMI_ESFUERZO_IA` | `low` (por defecto), `medium` o `high`: cuánto razona el asistente antes de responder. |
| `UBADOMI_BOT` | `0` apaga el asistente aunque esté la clave. |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | Conectan WhatsApp (las cuatro son obligatorias; ver abajo). |
| `UBADOMI_URL_PUBLICA` | Dirección del sitio (`https://ubadomi.onrender.com`), para enlazar la política de datos en WhatsApp. |

### Asistente con IA

1. Crea una cuenta en https://platform.claude.com, carga saldo y crea una **API key**.
2. En Render → **Environment** agrega `ANTHROPIC_API_KEY` con esa clave y guarda (Render vuelve a publicar).
3. En el panel → **Resumen → Estado del servidor** debe decir «Asistente con IA activo».

Cómo trabaja:
- Precios, domicilio y pedido salen siempre del servidor; el asistente no puede inventarlos ni cambiarlos.
- Solo crea el pedido después de un «sí» del cliente, y dentro del horario de atención.
- En la lista del panel cada chat dice **Asistente** o **Equipo**. Si alguien del equipo escribe, el asistente se calla en ese chat; con «Devolver al asistente» vuelve a responder.
- Si el asistente no sabe qué hacer, falla la conexión o el cliente pide una persona, el chat se marca en amarillo, suena el aviso y queda en manos del equipo.
- Cada mensaje del asistente es una llamada a la API de Anthropic y tiene costo. `claude-haiku-5-5` cuesta una fracción de `claude-opus-5-5` (precios en la página de Anthropic).

### WhatsApp con el número de prueba de Meta

1. En https://developers.facebook.com → **Mis apps → Crear app** → caso de uso **WhatsApp** (conectar con clientes).
2. En **WhatsApp → Configuración de la API** aparece el número de prueba. Copia el **Identificador del número de teléfono** (`WHATSAPP_PHONE_ID`) y genera un **token de acceso** (`WHATSAPP_TOKEN`).
   - El token temporal dura 24 horas. Para uno permanente: Business Manager → Usuarios del sistema → crear uno con permiso `whatsapp_business_messaging` y generar su token.
3. En el campo **Para** agrega y verifica los celulares que van a probar (máximo 5 con el número de prueba): el tuyo y el del restaurante aliado.
4. En **Configuración de la app → Básica** copia la **Clave secreta de la app** (`WHATSAPP_APP_SECRET`).
5. Inventa una palabra larga para `WHATSAPP_VERIFY_TOKEN`.
6. Agrega las cuatro variables y `UBADOMI_URL_PUBLICA` en Render → **Environment** y guarda.
7. En Meta → **WhatsApp → Configuración → Webhook**: URL `https://ubadomi.onrender.com/api/whatsapp/webhook`, el mismo token de verificación → **Verificar y guardar**. Luego suscríbete al campo **messages**.
8. Desde un celular registrado escribe «hola» al número de prueba: debe pedirte la autorización de datos y después responder el asistente.

Para que los pedidos lleguen al restaurante por WhatsApp:
- El aliado debe tener su celular en el panel → **Comercios → Teléfono**.
- WhatsApp solo deja escribirle a alguien que haya escrito al número de UbaDomi en las **últimas 24 horas** (si no, haría falta una plantilla aprobada por Meta). Pídele al restaurante que escriba «hola» al iniciar el turno. Si el envío falla, el panel muestra una alerta para llamarlo, y el botón «Reenviar al restaurante por WhatsApp» lo intenta de nuevo.

### Domiciliarios y asignación automática

1. En el panel → **Domiciliarios** agrega a cada domiciliario con su celular y actívalo **En turno** cuando empiece a trabajar (apágalo cuando termine).
2. Cuando el restaurante toca «Pedido listo» (o el equipo pone el pedido en «Listo»), el servidor lo asigna al domiciliario en turno que lleva más tiempo sin pedido y el estado pasa a «Asignado». El cliente ve su nombre.
3. Si WhatsApp está conectado, al domiciliario le llega el pedido (restaurante, productos, cliente, dirección con enlace al mapa y valor a cobrar) con los botones **«Ya lo recogí»** (→ En camino) y **«Entregado»** (→ Entregado, y queda libre). Igual que con los restaurantes, debe escribir «hola» al número de UbaDomi al iniciar el turno por la ventana de 24 h.
4. Si todos están ocupados, el pedido espera y se asigna solo apenas uno entregue; si nadie está en turno, el panel muestra una alerta. El equipo siempre puede cambiar el domiciliario a mano en el pedido.

### Seguridad incluida

- Los precios, el domicilio y los datos del comercio de un pedido salen del menú del servidor, no del navegador.
- Límite de solicitudes por IP, bloqueo de 15 minutos tras 8 claves incorrectas y máximo de conexiones en vivo.
- Cabeceras de seguridad (no se puede incrustar en otra página, HTTPS obligatorio con HSTS) y verificación de integridad (SRI) de Bootstrap y Leaflet.
- Las peticiones a la API solo aceptan JSON, así que otra página no puede enviar formularios a nombre del visitante.
- `datos/`, el código del servidor y los archivos de configuración no se sirven por la web.
- Si usas Google Maps, restringe la API key a tu dominio en Google Cloud.
- El webhook de WhatsApp solo acepta avisos firmados por Meta con la clave secreta de la app (`X-Hub-Signature-256`), ignora avisos repetidos, solo el número del restaurante del pedido puede aceptarlo o rechazarlo y solo el domiciliario asignado puede marcarlo recogido o entregado.
- La conversación interna del asistente no se envía al navegador ni al panel.

## Pendientes conocidos

- Con el número de prueba de Meta solo 5 celulares pueden escribir y recibir. Para atender al público hay que registrar un número propio y verificar el negocio en Meta.
- Escribirle primero a un restaurante que no ha escrito en 24 h requiere una plantilla aprobada por Meta (aún no está).
- Los restaurantes que no son aliados (sin menú) se siguen gestionando a mano: el asistente toma el pedido y se lo pasa al equipo.
- Un solo usuario operador (clave compartida); no hay roles.
- El seguimiento de la moto es simulado según el estado; no hay GPS real del domiciliario.
