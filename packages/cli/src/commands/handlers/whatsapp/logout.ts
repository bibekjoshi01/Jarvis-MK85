import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import { setTimeout } from "node:timers/promises"
import { Service } from "@opencode/client/effect/service"
import { Global } from "@opencode/util/global"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServiceConfig } from "../../../services/service-config"
import { files, readConfig, readStatus, write } from "../../../whatsapp/store"

export default Runtime.handler(Commands.commands.whatsapp.commands.logout, () =>
  Effect.gen(function* () {
    const paths = files(yield* Global.Service)
    const config = yield* Effect.tryPromise(() => readConfig(paths.config))
    if (!config) {
      process.stdout.write("WhatsApp is not configured.\n")
      return
    }
    const generation = randomUUID()
    yield* Effect.tryPromise(() => write(paths.config, { ...config, enabled: false, generation }))
    const service = yield* Service.discover({ file: yield* ServiceConfig.registrationFile() })
    yield* Effect.tryPromise({
      try: async (signal) => {
        // Wait for the owner to close its socket before removing authentication files.
        if (service) {
          const deadline = Date.now() + 30_000
          while (true) {
            const status = await readStatus(paths.status)
            if (status?.status === "stopped" && status.generation === generation) break
            if (Date.now() >= deadline)
              throw new Error("Connector is still stopping. Stop the service, then run whatsapp logout again.")
            await setTimeout(250, undefined, { signal })
          }
        }
        await rm(paths.auth, { recursive: true, force: true })
        await rm(paths.conversation, { force: true })
        await rm(paths.status, { force: true })
        process.stdout.write(
          "WhatsApp disabled and local linked-session credentials removed. Jarvis's agent sessions are preserved.\n",
        )
      },
      catch: (error) => error,
    })
  }),
)
