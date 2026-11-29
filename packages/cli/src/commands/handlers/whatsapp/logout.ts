import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { makeControl } from "../../../whatsapp/control"

export default Runtime.handler(Commands.commands.whatsapp.commands.logout, () =>
  Effect.gen(function* () {
    const control = yield* makeControl()
    yield* Effect.tryPromise({ try: (signal) => control.remove(signal), catch: (error) => error })
    process.stdout.write(
      "WhatsApp disabled and local linked-session credentials removed. Jarvis's agent sessions are preserved.\n",
    )
  }),
)
