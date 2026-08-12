import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { useMultiFileAuthState } from 'baileys'
import { BaileysSessionStoreAdapter } from './baileys-session-store.adapter.js'

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), prefix))
}

/**
 * Deja una carpeta en el estado en que quedaría `session/` real después de
 * escanear el QR en Fase 0: creds "registered" (la señal real que usa
 * Baileys para no volver a pedir QR) + al menos dos tipos de clave
 * distintos, para no probar solo con creds.json.
 */
async function seedPairedSession(dir: string) {
  const { state, saveCreds } = await useMultiFileAuthState(dir)
  state.creds.registered = true
  state.creds.me = { id: '5493874879396:12@s.whatsapp.net', name: 'Lab Test' }
  await saveCreds()
  await state.keys.set({
    'pre-key': {
      '1': { public: Buffer.from([1, 2, 3]), private: Buffer.from([4, 5, 6]) },
    },
    'app-state-sync-key': {
      abc: { keyData: Buffer.from([9, 9, 9]) },
    },
  })
  return state
}

test('round-trip: save() + get() preserva una sesión que reconecta sin QR', async () => {
  const originDir = await tempDir('sessionstore-origin-')
  const restoredDir = await tempDir('sessionstore-restored-')
  try {
    const originalState = await seedPairedSession(originDir)

    // Capturamos la sesión a través del puerto, sin saber qué hay adentro.
    const store = new BaileysSessionStoreAdapter(originDir)
    const snapshot = await store.get()
    assert.ok(snapshot, 'get() debe devolver una sesión después de que Baileys escribió sus archivos')

    // Simulamos "reinicio de proceso, misma sesión": restauramos en una
    // carpeta nueva y limpia, y dejamos que el propio useMultiFileAuthState
    // de Baileys la lea — esa es la condición real que decide si pide QR o no.
    const restoredStore = new BaileysSessionStoreAdapter(restoredDir)
    await restoredStore.save(snapshot)

    const { state: restoredState } = await useMultiFileAuthState(restoredDir)

    assert.equal(restoredState.creds.registered, true, 'las credenciales restauradas deben seguir "registered"')
    assert.equal(restoredState.creds.me?.id, originalState.creds.me?.id, 'debe conservar la identidad vinculada')

    const restoredPreKeys = await restoredState.keys.get('pre-key', ['1'])
    assert.deepEqual(restoredPreKeys['1']?.public, Buffer.from([1, 2, 3]), 'debe conservar claves de tipo pre-key')

    const restoredSyncKeys = await restoredState.keys.get('app-state-sync-key', ['abc'])
    assert.ok(restoredSyncKeys.abc, 'debe conservar también claves de otro tipo (app-state-sync-key)')
  } finally {
    await rm(originDir, { recursive: true, force: true })
    await rm(restoredDir, { recursive: true, force: true })
  }
})

test('get() devuelve null si nunca se guardó nada (carpeta inexistente o vacía)', async () => {
  const neverUsedDir = path.join(await tempDir('sessionstore-parent-'), 'nested', 'never-created')
  const store = new BaileysSessionStoreAdapter(neverUsedDir)
  const snapshot = await store.get()
  assert.equal(snapshot, null)
})

test('clear() elimina toda la sesión persistida, no solo creds.json', async () => {
  const dir = await tempDir('sessionstore-clear-')
  try {
    await seedPairedSession(dir)

    const filesBefore = await readdir(dir)
    assert.ok(
      filesBefore.length > 1,
      `la fixture debe tener más de un archivo antes de limpiar (tenía: ${filesBefore.join(', ')})`
    )

    const store = new BaileysSessionStoreAdapter(dir)
    await store.clear()

    const filesAfter = await readdir(dir)
    assert.deepEqual(filesAfter, [], 'la carpeta debe quedar completamente vacía tras clear()')

    const snapshot = await store.get()
    assert.equal(snapshot, null, 'get() después de clear() no debe devolver ningún rastro utilizable')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('el adaptador no rompe si aparece un tipo de clave que no está en la lista conocida hoy', async () => {
  const dir = await tempDir('sessionstore-newkey-')
  const restoredDir = await tempDir('sessionstore-newkey-restored-')
  try {
    const { saveCreds } = await useMultiFileAuthState(dir)
    await saveCreds()

    // Simulamos una clave de un tipo que Baileys todavía no usa hoy (como
    // pasaría tras una migración futura de la librería) sin esperar a que
    // ocurra de verdad.
    const futureKeyContent = JSON.stringify({ hello: 'from a future baileys migration' })
    await writeFile(path.join(dir, 'future-key-type-42.json'), futureKeyContent, 'utf-8')

    const store = new BaileysSessionStoreAdapter(dir)
    const snapshot = await store.get()
    assert.ok(snapshot && typeof snapshot === 'object')
    assert.ok(
      'future-key-type-42.json' in (snapshot as Record<string, string>),
      'debe capturar también archivos de tipos desconocidos, sin filtrarlos por nombre'
    )

    const restoredStore = new BaileysSessionStoreAdapter(restoredDir)
    await restoredStore.save(snapshot)
    const restoredContent = await readFile(path.join(restoredDir, 'future-key-type-42.json'), 'utf-8')
    assert.equal(restoredContent, futureKeyContent, 'el contenido del tipo de clave desconocido debe sobrevivir intacto')
  } finally {
    await rm(dir, { recursive: true, force: true })
    await rm(restoredDir, { recursive: true, force: true })
  }
})

test('save() reemplaza por completo: un archivo viejo que no viene en el blob nuevo se borra', async () => {
  const dir = await tempDir('sessionstore-replace-')
  try {
    await seedPairedSession(dir)
    const store = new BaileysSessionStoreAdapter(dir)
    const fullSnapshot = (await store.get()) as Record<string, string>
    assert.ok('creds.json' in fullSnapshot)

    // Un blob "más nuevo" que ya no incluye pre-key-1.json (p. ej. porque
    // Baileys la rotó/eliminó del lado real).
    const trimmedSnapshot: Record<string, string> = { 'creds.json': fullSnapshot['creds.json'] }
    await store.save(trimmedSnapshot)

    const filesAfter = await readdir(dir)
    assert.deepEqual(filesAfter, ['creds.json'], 'save() debe dejar la carpeta igual al blob dado, no fusionarlo con lo anterior')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
