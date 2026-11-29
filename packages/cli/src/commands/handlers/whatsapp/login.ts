import { randomUUID } from "node:crypto"
import { realpath, stat } from "node:fs/promises"
import path from "node:path"
import { setTimeout } from "node:timers/promises"
import { Service } from "@opencode/client/effect/service"
import { Global } from "@opencode/util/global"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServiceConfig } from "../../../services/service-config"
import { parseSessionTargetModel } from "../../../session-target"
import { files, readStatus, write } from "../../../whatsapp/store"

export default Runtime.handler(Commands.commands.whatsapp.commands.login, (input) =>
  Effect.gen(function* () {
    const paths = files(yield* Global.Service)
    const generation = randomUUID()
    yield* Effect.tryPromise(async () => {
      const directory = await realpath(path.resolve(Option.getOrElse(input.directory, () => process.cwd())))
      if (!(await stat(directory)).isDirectory()) throw new Error("The workspace must be a directory")
      const model = Option.getOrUndefined(input.model)
      parseSessionTargetModel(model)
      await write(paths.config, {
        enabled: true,
        generation,
        directory,
        model,
        agent: Option.getOrUndefined(input.agent),
        pairingExpires: Date.now() + 180_000,
      })
    })
    yield* Service.ensure(yield* ServiceConfig.options({ checkVersion: true }))
    process.stdout.write("Linking WhatsApp. On your phone, open Settings → Linked devices → Link a device.\n")
    yield* Effect.tryPromise({
      try: async (signal) => {
        const { toString } = await import("qrcode")
        const deadline = Date.now() + 180_000
        let lastQR: string | undefined
        while (Date.now() < deadline) {
          const status = await readStatus(paths.status)
          if (status?.generation === generation) {
            if (status.status === "connected") {
              process.stdout.write(
                "WhatsApp connected. Open ‘Message yourself’ and send /help.\nThe background service keeps listening after this terminal closes.\n",
              )
              return
            }
            if (status.status === "error" || status.status === "logged-out" || status.status === "expired")
              throw new Error(status.error ?? "WhatsApp disconnected. Run login again.")
            if (status.qr && status.qr !== lastQR) {
              process.stdout.write(
                await toString(status.qr, { type: "terminal", small: true, errorCorrectionLevel: "L" }),
              )
              lastQR = status.qr
            }
          }
          await setTimeout(500, undefined, { signal })
        }
        throw new Error(
          "Pairing timed out. Run jarvis-mk85 whatsapp login again. If no QR appeared, restart the service after rebuilding.",
        )
      },
      catch: (error) => error,
    })
  }),
)
