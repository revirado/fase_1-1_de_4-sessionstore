import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { useMultiFileAuthState } from 'baileys'
import type { AuthenticationState } from 'baileys'
import type { AuthState, SessionStore } from '../ports/session-store.js'

/**
 * Representación concreta que usa ESTE adaptador para el blob opaco del
 * puerto: un mapa nombre-de-archivo -> contenido crudo (texto), calcado 1:1
 * de lo que `useMultiFileAuthState` ya escribe en disco (creds.json,
 * pre-key-N.json, app-state-sync-key-X.json, etc.).
 *
 * A propósito, nada de este archivo interpreta un solo campo de adentro de
 * esos archivos: no hay un `switch` por tipo de clave, ni una lista de
 * nombres esperados. Lo que Baileys haya escrito en la carpeta — sea cual
 * sea el nombre del archivo — se lee, se guarda y se devuelve tal cual. Así,
 * si una futura migración de Baileys agrega un tipo de clave nuevo, este
 * adaptador lo persiste igual, sin cambios de código.
 */
type FileBlob = Record<string, string>

function isFileBlob(value: unknown): value is FileBlob {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.entries(value).every(([k, v]) => typeof k === 'string' && typeof v === 'string')
}

export class BaileysSessionStoreAdapter implements SessionStore {
  constructor(private readonly sessionDir: string) {}

  async get(): Promise<AuthState | null> {
    const files = await this.listFiles()
    if (files.length === 0) return null

    const blob: FileBlob = {}
    for (const file of files) {
      blob[file] = await readFile(path.join(this.sessionDir, file), 'utf-8')
    }
    return blob
  }

  async save(state: AuthState): Promise<void> {
    if (!isFileBlob(state)) {
      throw new TypeError(
        'BaileysSessionStoreAdapter.save() recibió un AuthState con una forma inesperada; ' +
          'se esperaba el blob devuelto por get() de esta misma clase de adaptador.'
      )
    }

    await mkdir(this.sessionDir, { recursive: true })

    // Reemplazo total, no fusión: lo que ya está en disco y no viene en el
    // blob nuevo se borra, para que save() sea un verdadero "esto es la
    // sesión ahora", no un merge parcial que puede dejar basura vieja.
    const existing = await this.listFiles()
    const incoming = new Set(Object.keys(state))
    await Promise.all(
      existing.filter((file) => !incoming.has(file)).map((file) => rm(path.join(this.sessionDir, file), { force: true }))
    )

    await Promise.all(
      Object.entries(state).map(([file, content]) => writeFile(path.join(this.sessionDir, file), content, 'utf-8'))
    )
  }

  async clear(): Promise<void> {
    await rm(this.sessionDir, { recursive: true, force: true })
    await mkdir(this.sessionDir, { recursive: true })
  }

  /**
   * Puente hacia Baileys — a propósito FUERA del contrato `SessionStore`
   * (que es agnóstico a la librería). Devuelve exactamente lo que necesita
   * `makeWASocket({ auth })`, operando sobre la MISMA carpeta que
   * gestionan get()/save()/clear().
   *
   * Por eso restaurar una sesión con save() y levantar el socket a través de
   * este método reconecta sin QR: es, literalmente, `useMultiFileAuthState`
   * leyendo los archivos que save() acaba de escribir — no hay reimplementación
   * propia de cómo Baileys interpreta sus claves.
   */
  async getBaileysAuthState(): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
    return useMultiFileAuthState(this.sessionDir)
  }

  private async listFiles(): Promise<string[]> {
    let entries
    try {
      entries = await readdir(this.sessionDir, { withFileTypes: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw err
    }
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
  }
}
