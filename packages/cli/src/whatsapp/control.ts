import type { WhatsAppControl } from "@opencode/tui"
import { Service } from "@opencode/client/effect/service"
import { Global } from "@opencode/util/global"
import { Effect, FileSystem } from "effect"
import { randomUUID } from "node:crypto"
import { realpath, rm, stat } from "node:fs/promises"
import path from "node:path"
import { setTimeout } from "node:timers/promises"
import { ServiceConfig } from "../services/service-config"
import { files, readConfig, readConversation, readStatus, write, type Files } from "./store"

export const makeControl = Effect.fn("whatsapp.control")(function* () {
  const paths = files(yield* Global.Service)
  const options = yield* ServiceConfig.options({ checkVersion: true })
  const run = Effect.runPromiseWith(yield* Effect.context<FileSystem.FileSystem>())
  return createControl(paths, {
    ensure: (signal) => run(Service.ensure(options), { signal }).then(() => {}),
    running: (signal) => run(Service.discover({ file: options.file }), { signal }).then(Boolean),
  })
})

export function createControl(
  paths: Files,
  service: {
    ensure(signal?: AbortSignal): Promise<void>
    running(signal?: AbortSignal): Promise<boolean>
  },
): WhatsAppControl {
  return {
    async status(signal) {
      signal?.throwIfAborted()
      const config = await readConfig(paths.config)
      if (!config?.enabled) return { status: "disabled", directory: config?.directory }
      const [running, current, conversation] = await Promise.all([
        service.running(signal),
        readStatus(paths.status),
        readConversation(paths.conversation),
      ])
      const directory =
        conversation.configuredDirectory === config.directory && conversation.account === current?.account
          ? (conversation.directory ?? config.directory)
          : config.directory
      if (!running || current?.generation !== config.generation) return { status: "stopped", directory }
      return {
        status: current.status,
        directory,
        account: current.account,
        error: current.error,
        qr: current.qr ? await qrLines(current.qr) : undefined,
      }
    },
    async connect(directory, signal) {
      signal?.throwIfAborted()
      const root = await realpath(path.resolve(directory))
      if (!(await stat(root)).isDirectory()) throw new Error("Choose an existing workspace directory")
      const previous = await readConfig(paths.config)
      await write(paths.config, {
        ...previous,
        enabled: true,
        directory: root,
        generation: randomUUID(),
        pairingExpires: Date.now() + 180_000,
      })
      await service.ensure(signal)
    },
    async remove(signal) {
      const config = await readConfig(paths.config)
      if (!config) return
      const generation = randomUUID()
      await write(paths.config, { ...config, enabled: false, generation })
      if (await service.running(signal)) {
        const deadline = Date.now() + 30_000
        while (true) {
          signal?.throwIfAborted()
          const current = await readStatus(paths.status)
          if (current?.status === "stopped" && current.generation === generation) break
          if (Date.now() >= deadline)
            throw new Error("WhatsApp is still stopping. Stop the service and try removing it again.")
          await setTimeout(250, undefined, { signal })
        }
      }
      await rm(paths.auth, { recursive: true, force: true })
      await rm(paths.conversation, { force: true })
      await rm(paths.status, { force: true })
    },
  }
}

async function qrLines(value: string) {
  const { create } = await import("qrcode")
  const code = create(value, { errorCorrectionLevel: "L" })
  const size = code.modules.size
  // Four white modules form the quiet zone required for reliable QR scanning.
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < size && y < size && code.modules.get(y, x) !== 0
  const rows: string[] = []
  for (let y = -4; y < size + 4; y += 2) {
    let row = ""
    for (let x = -4; x < size + 4; x++) {
      const top = dark(x, y)
      const bottom = dark(x, y + 1)
      row += top ? (bottom ? "█" : "▀") : bottom ? "▄" : " "
    }
    rows.push(row)
  }
  return rows
}
