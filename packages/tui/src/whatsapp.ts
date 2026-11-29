export type WhatsAppState = Readonly<{
  status:
    | "disabled"
    | "stopped"
    | "connecting"
    | "qr"
    | "connected"
    | "reconnecting"
    | "logged-out"
    | "expired"
    | "error"
  directory?: string
  account?: string
  error?: string
  qr?: readonly string[]
}>

/** Host-owned controls for the local background service's WhatsApp connector. */
export type WhatsAppControl = Readonly<{
  status(signal?: AbortSignal): Promise<WhatsAppState>
  connect(directory: string, signal?: AbortSignal): Promise<void>
  remove(signal?: AbortSignal): Promise<void>
}>
