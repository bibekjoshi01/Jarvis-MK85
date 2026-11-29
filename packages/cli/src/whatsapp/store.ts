import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"

const Config = Schema.Struct({
  enabled: Schema.Boolean,
  generation: Schema.String,
  directory: Schema.String,
  model: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  pairingExpires: Schema.optional(Schema.Number),
})
export type Config = typeof Config.Type

const Status = Schema.Struct({
  generation: Schema.String,
  status: Schema.Literals([
    "connecting",
    "qr",
    "connected",
    "reconnecting",
    "logged-out",
    "expired",
    "stopped",
    "error",
  ]),
  updated: Schema.Number,
  pid: Schema.Number,
  qr: Schema.optional(Schema.String),
  account: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
})
export type Status = typeof Status.Type

const Conversation = Schema.Struct({
  account: Schema.optional(Schema.String),
  directory: Schema.optional(Schema.String),
  configuredDirectory: Schema.optional(Schema.String),
  session: Schema.optional(Schema.String),
  serials: Schema.optional(Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))),
  processed: Schema.Array(Schema.String),
  outbox: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
})
export type Conversation = typeof Conversation.Type

export function files(global: { config: string; state: string; data: string }) {
  const data = path.join(global.data, "whatsapp")
  return {
    config: path.join(global.config, "jarvis-whatsapp.json"),
    status: path.join(global.state, "whatsapp", "status.json"),
    data,
    auth: path.join(data, "auth"),
    conversation: path.join(data, "conversation.json"),
  }
}
export type Files = ReturnType<typeof files>

async function read<Value>(file: string, decode: (text: string) => Value) {
  const data = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (data === undefined) return
  return decode(data)
}

export const readConfig = (file: string) => read(file, Schema.decodeUnknownSync(Schema.fromJsonString(Config)))
export const readStatus = (file: string) => read(file, Schema.decodeUnknownSync(Schema.fromJsonString(Status)))
export const readConversation = async (file: string): Promise<Conversation> =>
  (await read(file, Schema.decodeUnknownSync(Schema.fromJsonString(Conversation)))) ?? { processed: [], outbox: [] }

export async function write(file: string, value: Config | Status | Conversation) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
  await rename(temporary, file)
}
