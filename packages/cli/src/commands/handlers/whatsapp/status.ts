import { Service } from "@opencode/client/effect/service"
import { Global } from "@opencode/util/global"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { ServiceConfig } from "../../../services/service-config"
import { files, readConfig, readStatus, readConversation } from "../../../whatsapp/store"

export default Runtime.handler(Commands.commands.whatsapp.commands.status, () =>
  Effect.gen(function* () {
    const paths = files(yield* Global.Service)
    const config = yield* Effect.tryPromise(() => readConfig(paths.config))
    if (!config?.enabled) {
      process.stdout.write("WhatsApp is disabled. Use jarvis-mk85 whatsapp login <workspace>.\n")
      return
    }
    const service = yield* Service.discover({ file: yield* ServiceConfig.registrationFile() })
    const status = yield* Effect.tryPromise(() => readStatus(paths.status))
    const conversation = yield* Effect.tryPromise(() => readConversation(paths.conversation))
    const directory =
      conversation.configuredDirectory === config.directory && conversation.account === status?.account
        ? (conversation.directory ?? config.directory)
        : config.directory
    const current = service && status?.generation === config.generation
    process.stdout.write(
      [
        `WhatsApp: ${current ? status.status : "stopped"}`,
        `Workspace: ${directory}`,
        "Access: linked account's Message yourself only",
        ...(current && status.error ? [status.error] : []),
        ...(!service ? ["Start listening with jarvis-mk85 service start."] : []),
        "",
      ].join("\n"),
    )
  }),
)
