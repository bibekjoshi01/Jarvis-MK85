import type { Endpoint } from "@opencode/client/effect/service"
import { setTimeout } from "node:timers/promises"
import { rm } from "node:fs/promises"
import { files, readConfig, readStatus, write } from "./store"
import type { connect } from "./bridge"

/** Only the managed backend owns WhatsApp. Terminal clients never open a second linked session. */
export function start(global: { config: string; state: string; data: string }, endpoint: Endpoint) {
  const paths = files(global)
  const controller = new AbortController()
  let bridge: Awaited<ReturnType<typeof connect>> | undefined
  let generation: string | undefined
  const loop = (async () => {
    while (!controller.signal.aborted) {
      try {
        const config = await readConfig(paths.config)
        if (config?.generation !== generation) {
          const previous = await readStatus(paths.status)
          await bridge?.close(config?.enabled === false)
          bridge = undefined
          generation = config?.generation
          if (config?.enabled) {
            // Revoked credentials cannot produce a new QR until the old local auth is removed.
            if (previous?.status === "logged-out") await rm(paths.auth, { recursive: true, force: true })
            const { connect } = await import("./bridge")
            bridge = await connect({ config, files: paths, endpoint })
          } else if (config) {
            // The owning service finishes removal even if the terminal closes while waiting for it.
            await rm(paths.auth, { recursive: true, force: true })
            await rm(paths.conversation, { force: true })
            await write(paths.status, {
              generation: config.generation,
              status: "stopped",
              updated: Date.now(),
              pid: process.pid,
            })
          }
        }
        await bridge?.flush()
      } catch {
        await bridge?.close().catch(() => {})
        bridge = undefined
        if (generation)
          await write(paths.status, {
            generation,
            status: "error",
            updated: Date.now(),
            pid: process.pid,
            error: "Could not start WhatsApp. Run jarvis-mk85 whatsapp login again.",
          }).catch(() => {})
      }
      await setTimeout(1000, undefined, { signal: controller.signal }).catch(() => {})
    }
    await bridge?.close()
  })()
  return async () => {
    controller.abort()
    await loop
  }
}
