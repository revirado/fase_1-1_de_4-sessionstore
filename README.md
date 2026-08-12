# baileys-lab — Fase 0

Laboratorio mínimo para observar el comportamiento real de Baileys (conexión, QR, `DisconnectReason`, `messages.upsert`). Nada de esto es arquitectura final: es un script que loggea crudo lo que Baileys entrega.

## Requisitos

- Node.js **20 o superior** (el propio `package.json` de `baileys` lo exige vía un chequeo de `engines`; si tenés `nvm`, usá `nvm use 20`).
- Un WhatsApp propio para vincular como "dispositivo vinculado".

## Instalación

```bash
npm install
```

## Ejecución

```bash
npm start
```

Va a imprimir un QR en la terminal. Escaneálo desde WhatsApp → Configuración → Dispositivos vinculados. Después de escanear, Baileys **te va a desconectar y reconectar solo** (es esperado, no es un error: así entrega las credenciales finales).

## Adenda: experimento de mensajes salientes

El script ahora puede enviarse a sí mismo un mensaje de prueba y loguear todo su ciclo de vida — se dispara una sola vez, solo si le pasás variables de entorno, y **no** toca nada relacionado a mensajes entrantes (nada de auto-lectura ni auto-ACK, a propósito).

Envío normal, a un número/JID controlado por vos:

```bash
SEND_TEST_TO="549387xxxxxxx@s.whatsapp.net" npm start
```

Con texto propio:

```bash
SEND_TEST_TO="549387xxxxxxx@s.whatsapp.net" SEND_TEST_TEXT="hola desde el laboratorio" npm start
```

Para que además intente un envío a un número inválido a propósito (para ver la forma real del error), sumá `SEND_TEST_INVALID=1`:

```bash
SEND_TEST_TO="549387xxxxxxx@s.whatsapp.net" SEND_TEST_INVALID=1 npm start
```

Qué mirar en `logs/events.jsonl` después de correrlo:

- `sendMessage.return (envio valido)` — el valor de retorno de `sock.sendMessage(...)`. Fijate si `key.id` ya viene ahí de forma síncrona.
- Varios `messages.update` seguidos seguidos de ese mismo envío — es la secuencia de estados del mensaje. El campo a mirar es `update.status`, un número. Según el propio tipo de la librería (`WebMessageInfo.Status`), los valores posibles son `0=ERROR, 1=PENDING, 2=SERVER_ACK, 3=DELIVERY_ACK, 4=READ, 5=PLAYED` — pero cuáles de estos aparecen realmente, en qué orden y con qué demora, es exactamente lo que hay que observar, no asumir.
- Si usaste `SEND_TEST_INVALID=1`: `sendMessage.return (envio invalido)` o `sendMessage.error (envio invalido)` — no sabemos de antemano si Baileys rechaza el envío inválido de forma síncrona (excepción) o si "parece" exitoso y el fallo llega después por `messages.update` con `status: ERROR` — es parte de lo que hay que ver.

Dejá correr el proceso unos 10-15 segundos después del envío antes de cortarlo, para dar tiempo a que lleguen todos los `messages.update` de la secuencia.

## Si te tira `code=405` en loop y nunca aparece el QR

Ya te pasó y ya está arreglado en este script, pero queda documentado por si vuelve a aparecer. La causa **no es tu red ni tu configuración**: Baileys trae hardcodeado un número de versión de "WhatsApp Web" con el que se identifica ante los servidores, y WhatsApp expira esas versiones cada ~2 meses. Si la versión que trae la librería ya venció, el servidor rechaza el handshake con `405` antes de llegar siquiera a la etapa de emitir el QR — por eso lo ves en loop contra distintas locations (`odn`, `rva`, `lla`, etc., son datacenters de WhatsApp, no algo de tu lado).

La solución (ya aplicada en `src/index.ts`) es pedirle a Baileys que resuelva la versión vigente en cada arranque, en vez de usar la que trae por default:

```ts
import { fetchLatestWaWebVersion } from 'baileys'
const { version, isLatest } = await fetchLatestWaWebVersion({})
const sock = makeWASocket({ version, auth: state, logger })
```

`fetchLatestWaWebVersion` scrapea el `service worker` público de `web.whatsapp.com` para sacar la revisión actual, así que no depende de que Baileys haya sacado un release nuevo. Corré `npm start` de nuevo — debería mostrarte en consola algo como `Usando WA Web v2.3000.XXXXXX (es la ultima conocida: true)` y ahí sí tendrías que ver el QR.

Si después de esto seguís viendo `405` (o ves `isLatest: false` con un `error` en la consola), lo más probable es que tu red esté bloqueando la salida a `web.whatsapp.com` — ahí sí sería un tema de tu conexión, no de la librería.

## Qué hace el script (`src/index.ts`)

- Al arrancar, resuelve la versión vigente de WhatsApp Web con `fetchLatestWaWebVersion` (ver sección de abajo) en vez de usar la que Baileys trae por default.
- Ante un cierre recuperable, reconecta con **backoff exponencial + jitter** (1s, 2s, 4s... hasta un tope de 30s), salvo el caso `515` (`restartRequired`), que reconecta ya mismo porque es parte del baile normal post-vinculación. El contador de backoff se resetea apenas la conexión llega a `open`. Esto es higiene básica del script — evita martillar la red y, más importante, evita el patrón de reconexión que Meta puede interpretar como comportamiento de bot. La política final de reconexión para el driver real es decisión de otra fase; esto es solo para que el laboratorio no se comporte mal mientras se prueba.
- Persiste la sesión en `session/` con `useMultiFileAuthState`, tal cual, sin envolver.
- Loggea a `logs/events.jsonl` (y por consola) el objeto **completo** de cada `connection.update` y cada `messages.upsert`, con timestamp.
- En cada `connection.update` con `connection === 'close'`, imprime el código numérico de `DisconnectReason` junto con su nombre (solo para que la consola sea legible mientras observás — no reinterpreta ni traduce nada).
- Reconecta automáticamente salvo que el código sea `loggedOut` (401).

Una sola concesión práctica al "loggear todo sin filtrar": los `Buffer`/`Uint8Array` (miniaturas de media, claves binarias) se reemplazan en el log por `<Buffer N bytes>` porque `JSON.stringify` no los serializa de forma legible y arruinaría el archivo. Ningún campo de negocio se omite; es solo para que el `.jsonl` sea inspeccionable en un editor de texto.

## Los tres escenarios a provocar (pasos 5-7 de la Fase 0)

1. **Caída de red**: desconectá el wifi unos segundos. Deberías ver un código recuperable (lo más común: `connectionLost` 408 o `connectionClosed` 428) y reconexión automática.
2. **Logout remoto**: cerrá el dispositivo vinculado desde el teléfono. Deberías ver `loggedOut` (401) y que el script *no* reconecta solo.
3. **Reinicio de proceso**: matá el proceso (`Ctrl+C`) y volvé a correr `npm start` sin haber hecho logout. Debería reconectar sin pedir QR nuevo (la carpeta `session/` ya tiene credenciales válidas).

## Tabla de referencia de `DisconnectReason` (de la librería, no observada aún)

| Código | Nombre | Uso típico |
|---|---|---|
| 401 | `loggedOut` | Logout real desde el teléfono. No reconectar. |
| 403 | `forbidden` | — |
| 408 | `connectionLost` / `timedOut` | Mismo código numérico para ambos nombres. Red caída o timeout. |
| 411 | `multideviceMismatch` | — |
| 428 | `connectionClosed` | Cierre "normal" del socket. |
| 440 | `connectionReplaced` | Otro dispositivo tomó la sesión. |
| 500 | `badSession` | Sesión corrupta; puede requerir re-vincular. |
| 503 | `unavailableService` | — |
| 515 | `restartRequired` | Aparece después de escanear el QR; hay que recrear el socket. |

Completá la columna "estado observado" con lo que realmente veas en tus logs — esta tabla es solo el punto de partida documentado por la librería, no un reemplazo de la observación pedida en la Fase 0.

## Pregunta abierta para devolver sin resolver

Baileys 7.x finalizó el sistema **LID** de WhatsApp: los `id`/`participant` de `messages.upsert` pueden venir como LID en vez de como número de teléfono, con un campo alternativo (`remoteJidAlt`/`participantAlt`) para el otro formato. Vas a ver esto crudo en tus logs de `messages.upsert`. Cómo se identifica a un contacto (LID vs PN) en el contrato formal es una decisión de fase posterior — quedó anotada acá, no resuelta.
