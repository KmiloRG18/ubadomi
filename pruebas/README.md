# Pruebas automáticas de UbaDomi

```
npm test                       # las cuatro, una tras otra
node pruebas/seguridad.mjs     # o una sola
```

| Archivo | Qué revisa | Pruebas |
|---|---|---|
| `seguridad.mjs` | Clave del operador, sesiones, límites de abuso, cabeceras de seguridad, subida de fotos, archivos que no se deben servir, datos personales. | 41 |
| `asistente-whatsapp.mjs` | El asistente con IA y WhatsApp contra servidores **simulados** de Anthropic y Meta: no gasta dinero ni manda mensajes reales. Autorización de datos, pedido completo, aviso al restaurante, firma del webhook, fallas de la API. | 53 |
| `domiciliarios.mjs` | Lista de domiciliarios, reparto automático al que lleva más tiempo libre, cola cuando todos están ocupados, botones «Ya lo recogí» / «Entregado», cancelaciones, reinicio del servidor. | 29 |
| `navegador.mjs` | La página en Edge sin ventana: modo real y modo demostración, compra completa, vista de celular sin desplazamiento horizontal, sin errores de JavaScript. | 16 |

Cómo funcionan:

- Cada prueba corre sobre una **copia temporal** del proyecto (en la carpeta temporal del sistema), así que nunca toca `datos/` ni las fotos reales.
- En esa copia el horario de atención queda abierto las 24 horas, para que el resultado no dependa de la hora en que se corran.
- `navegador.mjs` necesita Microsoft Edge. Si está en otra ruta: `set EDGE_PATH=...` antes de correrla.
- Usan los puertos 8296–8343 y 9351 de la máquina; si otro programa los ocupa, ciérralo antes de correrlas.
