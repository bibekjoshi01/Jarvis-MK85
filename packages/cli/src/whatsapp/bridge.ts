import { OpenCode } from "@opencode/client/promise"
import { Service, type Endpoint } from "@opencode/client/effect/service"
import { noTimeoutFetch } from "@opencode/util/no-timeout-fetch"
import makeWASocket, {
  Browsers,
  DisconnectReason,
  jidNormalizedUser,
  useMultiFileAuthState,
  type WASocket,
} from "@whiskeysockets/baileys"
import { mkdir, rm } from "node:fs/promises"
import pino from "pino"
import { createAgent } from "./agent"
import { incoming, PREFIX } from "./messages"
import { write, type Config, type Files, type Status } from "./store"

export async function connect(input: { config: Config; files: Files; endpoint: Endpoint }) {
  await mkdir(input.files.auth, { recursive: true, mode: 0o700 })
  const { state, saveCreds } = await useMultiFileAuthState(input.files.auth)
  const client = OpenCode.make({
    baseUrl: input.endpoint.url,
    headers: Service.headers(input.endpoint),
    fetch: noTimeoutFetch,
  })
  let socket: WASocket | undefined
  let agent: Awaited<ReturnType<typeof createAgent>> | undefined
  let ready: Promise<void> | undefined
  let connected = false
  let closed = false
  let unlinked = false
  let paused = false
  let pairing: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let credentials = Promise.resolve()
  let statuses = Promise.resolve()
  // Ignore history and offline instructions from before this listener started.
  let since = Date.now() - 10_000
  const status = (value: Omit<Status, "generation" | "updated" | "pid">) => {
    statuses = statuses.then(() =>
      write(input.files.status, {
        ...value,
        generation: input.config.generation,
        updated: Date.now(),
        pid: process.pid,
      }),
    )
    return statuses
  }
  const fail = () => status({ status: "error", error: "WhatsApp connection failed. Run whatsapp login to reconnect." })

  const open = async () => {
    if (closed || paused) return
    await status({ status: attempts ? "reconnecting" : "connecting" })
    const current = makeWASocket({
      auth: state,
      logger: pino({ level: "silent" }),
      browser: Browsers.ubuntu("Jarvis MK85"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      connectTimeoutMs: 20_000,
      defaultQueryTimeoutMs: 20_000,
      getMessage: async () => undefined,
    })
    socket = current
    current.ev.on("creds.update", () => {
      credentials = credentials.then(saveCreds).catch(() => fail())
    })
    current.ev.on("connection.update", (update) => {
      if (closed || paused || socket !== current) return
      if (update.qr) {
        clearTimeout(pairing)
        const remaining = (input.config.pairingExpires ?? Date.now() + 180_000) - Date.now()
        pairing = setTimeout(
          () => {
            if (closed || connected) return
            paused = true
            clearTimeout(retry)
          socket?.end(undefined)
            void status({
              status: "expired",
              error: "Pairing expired. Select Connect to generate a new QR code.",
            }).catch(() => {})
          },
          Math.max(0, remaining),
        )
        if (remaining > 0) void status({ status: "qr", qr: update.qr }).catch(() => {})
      }
      if (update.connection === "open") {
        clearTimeout(pairing)
        connected = true
        attempts = 0
        const account = jidNormalizedUser(current.user?.id)
        ready = (async () => {
          if (!agent) {
            since = Date.now() - 10_000
            agent = await createAgent({
              client,
              config: input.config,
              account,
              file: input.files.conversation,
              send: async (id, text) => {
                const active = socket
                if (!connected || !active?.user) throw new Error("WhatsApp is disconnected")
                await active.sendMessage(jidNormalizedUser(active.user.id), { text: PREFIX + text }, { messageId: id })
              },
            })
          }
          if (closed || !connected || socket !== current) return
          await status({ status: "connected", account })
          await agent.flush().catch(() => {})
        })()
        void ready.catch(() => fail()).catch(() => {})
      }
      if (update.connection !== "close") return
      connected = false
      const error = update.lastDisconnect?.error
      const code = error && "output" in error ? (error.output as { statusCode?: number }).statusCode : undefined
      if (code === DisconnectReason.loggedOut) {
        unlinked = true
        void status({ status: "logged-out", error: "WhatsApp unlinked this session. Run whatsapp login again." }).catch(
          () => {},
        )
        return
      }
      if (code === DisconnectReason.connectionReplaced) {
        void status({
          status: "error",
          error: "Another instance replaced this WhatsApp connection. Stop the other instance, then reconnect.",
        }).catch(() => {})
        return
      }
      attempts++
      void status({ status: "reconnecting" }).catch(() => {})
      retry = setTimeout(
        () => {
          void open()
            .catch(() => fail())
            .catch(() => {})
        },
        code === DisconnectReason.restartRequired ? 0 : Math.min(1000 * 2 ** Math.min(attempts, 5), 30_000),
      )
    })
    current.ev.on("messages.upsert", ({ type, messages }) => {
      if (type !== "notify" || closed || !connected || !current.user) return
      const account = current.user
      void (async () => {
        await ready
        if (!agent || closed) return
        for (const message of messages) {
          const accepted = incoming(message, account, since, agent.processed())
          if (accepted) await agent.receive(accepted)
        }
      })()
        .catch(() => fail())
        .catch(() => {})
    })
  }

  await open()
  return {
    flush: async () => {
      if (connected) await agent?.flush().catch(() => {})
    },
    async close(logout = false) {
      closed = true
      connected = false
      clearTimeout(retry)
      clearTimeout(pairing)
      await ready?.catch(() => {})
      await agent?.close()
      if (logout) await socket?.logout().catch(() => {})
      socket?.end(undefined)
      await credentials
      if (unlinked) await rm(input.files.auth, { recursive: true, force: true })
      await status({ status: "stopped" })
    },
  }
}
