import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestWaWebVersion } from 'baileys'
import type { WASocket } from 'baileys'
import { Boom } from '@hapi/boom'
import P from 'pino'
import qrcodeTerminal from 'qrcode-terminal'
import fs from 'node:fs'
import path from 'node:path'

const SESSION_DIR = path.resolve('session')
const LOGS_DIR = path.resolve('logs')
const EVENTS_LOG = path.join(LOGS_DIR, 'events.jsonl')

fs.mkdirSync(SESSION_DIR, { recursive: true })
fs.mkdirSync(LOGS_DIR, { recursive: true })

const disconnectReasonNames: Record<number, string> = {}
for (const [name, value] of Object.entries(DisconnectReason)) {
  if (typeof value === 'number') disconnectReasonNames[value] = name
}

function safeStringify(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, val) => {
      if (typeof val === 'bigint') return val.toString()
      if (val instanceof Uint8Array) return `<Buffer ${val.length} bytes>`
      return val
    },
    2
  )
}

function logEvent(event: string, payload: unknown) {
  const record = { ts: new Date().toISOString(), event, payload }
  const line = safeStringify(record)
  console.log(`\n[${record.ts}] ${event}\n${line}\n`)
  fs.appendFileSync(EVENTS_LOG, line + '\n---\n')
}

// --- Backoff para reconexion (higiene del laboratorio, no politica final) ---
const BASE_DELAY_MS = 1000
const MAX_DELAY_MS = 30000
let reconnectAttempts = 0

function nextBackoffDelay(): number {
  const exp = Math.min(BASE_DELAY_MS * 2 ** reconnectAttempts, MAX_DELAY_MS)
  reconnectAttempts += 1
  const jitter = Math.round(Math.random() * exp * 0.2)
  return exp + jitter
}

// --- Adenda: experimento de mensajes salientes ---
// Se dispara UNA sola vez por corrida, solo si se pasan las variables de entorno.
// No hay ningun tipo de auto-lectura/auto-ACK sobre mensajes ENTRANTES aca:
// esto solo envia un mensaje propio y observa su propio ciclo de estado.
let outgoingExperimentRan = false

async function runOutgoingExperiment(sock: WASocket, to: string, text: string) {
  console.log(`\n[experimento-saliente] Enviando mensaje de prueba a ${to}...`)
  try {
    const result = await sock.sendMessage(to, { text })
    logEvent('sendMessage.return (envio valido)', result)
  } catch (err) {
    logEvent('sendMessage.error (envio valido)', {
      message: (err as Error)?.message,
      name: (err as Error)?.name,
      raw: err,
    })
  }

  if (process.env.SEND_TEST_INVALID === '1') {
    const invalidJid = '0000000000@s.whatsapp.net'
    console.log(`\n[experimento-saliente] Enviando a numero invalido a proposito (${invalidJid})...`)
    try {
      const result = await sock.sendMessage(invalidJid, { text: 'Este envio deberia fallar' })
      logEvent('sendMessage.return (envio invalido)', result)
    } catch (err) {
      logEvent('sendMessage.error (envio invalido)', {
        message: (err as Error)?.message,
        name: (err as Error)?.name,
        raw: err,
      })
    }
  }
}

async function start() {
  const { version, isLatest } = await fetchLatestWaWebVersion({})
  console.log(`Usando WA Web v${version.join('.')} (es la ultima conocida: ${isLatest})`)

  const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR)

  const sock: WASocket = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
  })

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', (update) => {
    logEvent('connection.update', update)

    const { connection, qr, lastDisconnect } = update

    if (qr) {
      console.log('Escanea este QR con WhatsApp (Dispositivos vinculados):')
      qrcodeTerminal.generate(qr, { small: true })
    }

    if (connection === 'open') {
      reconnectAttempts = 0
      console.log('Conexion abierta.')

      const sendTo = process.env.SEND_TEST_TO
      if (sendTo && !outgoingExperimentRan) {
        outgoingExperimentRan = true
        const sendText = process.env.SEND_TEST_TEXT ?? 'Mensaje de prueba - Fase 0 adenda (salientes)'
        void runOutgoingExperiment(sock, sendTo, sendText)
      }
    }

    if (connection === 'close') {
      const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode
      const reasonName = statusCode !== undefined ? disconnectReasonNames[statusCode] ?? 'desconocido' : 'sin codigo'
      console.log(`Conexion cerrada. code=${statusCode} (${reasonName})`)

      if (statusCode === DisconnectReason.loggedOut) {
        console.log('Sesion invalidada (logout). No se reconecta solo.')
        return
      }

      const delayMs = statusCode === DisconnectReason.restartRequired ? 0 : nextBackoffDelay()
      console.log(`Se asume recuperable, reconectando en ${delayMs}ms...`)
      setTimeout(() => {
        start()
      }, delayMs)
    }
  })

  sock.ev.on('messages.upsert', (event) => {
    logEvent('messages.upsert', event)
  })

  // Nuevo: ciclo de vida de mensajes ya enviados/recibidos (ticks de entrega,
  // ediciones, revocaciones). Solo logueo crudo, no reacciono a nada.
  sock.ev.on('messages.update', (event) => {
    logEvent('messages.update', event)
  })
}

start().catch((err) => {
  console.error('Error fatal al iniciar:', err)
  process.exit(1)
})
