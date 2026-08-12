/**
 * Blob opaco de sesión.
 *
 * Deliberadamente `unknown`: el puerto (y cualquiera que lo consuma) no conoce
 * ni debe inspeccionar la forma interna de una sesión. Solo lo recibe de
 * `get()` y lo vuelve a pasar a `save()` tal cual, sin tocarlo.
 *
 * Motivo (evidencia real de Fase 0): la carpeta `session/` contiene hoy
 * creds.json, app-state-sync-key, app-state-sync-version, device-list,
 * identity-key, lid-mapping, pre-key, session, tctoken — y una migración de
 * Baileys (v6→v7) agregó tres de esos tipos sin aviso. Si este tipo enumerara
 * los campos, se rompería en la próxima migración de la librería. Quién sabe
 * qué hay adentro del blob es responsabilidad exclusiva del adaptador
 * concreto (ver BaileysSessionStoreAdapter), nunca de este puerto.
 */
export type AuthState = unknown

/**
 * Puerto de persistencia de sesión. No sabe nada de Baileys, WhatsApp, ni de
 * ningún formato de archivo concreto — eso vive del lado del adaptador.
 */
export interface SessionStore {
  /**
   * Devuelve la última sesión persistida.
   * `null` si nunca se guardó nada, o si la sesión fue borrada con `clear()`.
   */
  get(): Promise<AuthState | null>

  /**
   * Persiste `state`, reemplazando por completo cualquier sesión previa.
   * Tras `await save(x)`, un `get()` inmediato debe devolver el equivalente
   * de `x` (round-trip), no una fusión con lo que hubiera antes.
   */
  save(state: AuthState): Promise<void>

  /**
   * Borra toda la sesión persistida — no una parte de ella.
   * Tras `await clear()`, un `get()` inmediato debe devolver `null`.
   */
  clear(): Promise<void>
}
