import type { FormInfo, OpenCodeClient, PermissionRequest } from "@opencode/client/promise"
import { Form } from "@opencode/schema/form"
import { Schema } from "effect"
import { generateMessageIDV2 } from "@whiskeysockets/baileys"
import { randomBytes } from "node:crypto"
import { readdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { runNonInteractivePrompt } from "../run/noninteractive"
import { parseSessionTargetModel, resolveSessionTarget } from "../session-target"
import { errorMessage } from "../util/error"
import { chunks, MAX_MESSAGE } from "./messages"
import { readConversation, write, type Config, type Conversation } from "./store"

const HELP = [
  "Send a message here to work with Jarvis on this machine.",
  "/status — current workspace and session",
  "/pwd — show the current workspace path",
  "/ls [path] — list folders and files",
  "/new — start a fresh conversation",
  "/stop — cancel the current task and queued messages",
  "/cd path — change workspace (absolute, relative, .. or ~; when idle)",
  "/approve CODE or /deny CODE — answer a permission request",
  '/answer CODE {"field":"value"} — answer a question',
  "/cancel CODE — dismiss a question",
  "/help — show these commands",
].join("\n")

export async function createAgent(input: {
  client: OpenCodeClient
  config: Config
  account: string
  file: string
  send: (id: string, text: string) => Promise<void>
}) {
  const saved = await readConversation(input.file)
  let state: Conversation =
    saved.account === input.account ? saved : { account: input.account, processed: [], outbox: [] }
  const sameWorkspace = state.configuredDirectory === input.config.directory
  let directory = sameWorkspace ? (state.directory ?? input.config.directory) : input.config.directory
  state = {
    ...state,
    directory,
    configuredDirectory: input.config.directory,
    session: sameWorkspace ? state.session : undefined,
  }
  let running: AbortController | undefined
  let queued = 0
  let epoch = 0
  let closed = false
  let tasks = Promise.resolve()
  let accepted = Promise.resolve()
  let writing = Promise.resolve()
  let flushing: Promise<void> | undefined
  const permissions = new Map<string, PermissionRequest>()
  const forms = new Map<string, FormInfo>()

  const persist = () => {
    const snapshot = state
    writing = writing.then(() => write(input.file, snapshot))
    return writing
  }
  const flush = () => {
    if (flushing) return flushing
    flushing = (async () => {
      while (!closed && state.outbox.length) {
        const message = state.outbox[0]
        await input.send(message.id, message.text)
        state = { ...state, outbox: state.outbox.slice(1) }
        await persist()
      }
    })().finally(() => {
      flushing = undefined
    })
    return flushing
  }
  const say = async (text: string) => {
    state = {
      ...state,
      outbox: [...state.outbox, ...chunks(text).map((text) => ({ id: generateMessageIDV2(input.account), text }))],
    }
    await persist()
    // A disconnect retains replies on disk. The next connection flushes them in order.
    await flush().catch(() => {})
  }
  const permission = async (request: PermissionRequest) => {
    if ([...permissions.values()].some((pending) => pending.id === request.id)) return
    const code = randomBytes(3).toString("hex")
    permissions.set(code, request)
    await say(
      `Permission ${code}: ${request.action}\n${request.resources.join("\n").slice(0, 6000)}\n\n/approve ${code}\n/deny ${code}`,
    )
  }
  const form = async (info: FormInfo) => {
    if ([...forms.values()].some((pending) => pending.id === info.id)) return
    const code = randomBytes(3).toString("hex")
    forms.set(code, info)
    const fields = info.fields.map((field) => {
      if (field.type === "external") return `${field.title ?? field.key}: ${field.url}`
      const options = "options" in field ? field.options?.map((option) => `${option.value}: ${option.label}`) : []
      return [`${field.key} (${field.type}): ${field.title ?? field.key}`, field.description, ...(options ?? [])]
        .filter(Boolean)
        .join("\n")
    })
    await say(`${info.title}\n${fields.join("\n\n")}\n\n/answer ${code} {"field":"value"}\n/cancel ${code}`)
  }

  const command = async (text: string) => {
    const separator = text.search(/\s/)
    const name = separator === -1 ? text : text.slice(0, separator)
    const argument = separator === -1 ? "" : text.slice(separator).trim()
    const rest = argument.split(/\s+/)
    if (name === "/help") return say(HELP)
    if (name === "/pwd") return say(directory)
    if (name === "/ls") {
      const target = resolveDirectory(argument, directory)
      const entries = await readdir(target, { withFileTypes: true })
      entries.sort(
        (left, right) =>
          Number(right.isDirectory()) - Number(left.isDirectory()) || left.name.localeCompare(right.name),
      )
      await say(
        [
          `Folder: ${target}`,
          ...entries
            .slice(0, 100)
            .map((entry) => entry.name + (entry.isDirectory() ? "/" : entry.isSymbolicLink() ? "@" : "")),
          entries.length === 0 ? "(empty)" : entries.length > 100 ? `… ${entries.length - 100} more entries` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      )
      return
    }
    if (name === "/status")
      return say(
        `Workspace: ${directory}\nSession: ${state.session ?? "new"}\n${running ? "Working" : "Idle"}; ${queued} queued`,
      )
    if (name === "/stop") {
      epoch++
      running?.abort()
      return say("Stopping the current task and clearing queued messages.")
    }
    if (name === "/approve" || name === "/deny") {
      const pending = permissions.get(argument)
      if (!pending) return say("Permission code not found. Use the code from the permission message.")
      await input.client.permission.reply({
        sessionID: pending.sessionID,
        requestID: pending.id,
        decision: name === "/approve" ? "once" : "reject",
      })
      permissions.delete(argument)
      return say(name === "/approve" ? "Approved once." : "Denied.")
    }
    if (name === "/answer" || name === "/cancel") {
      const code = rest[0]
      const pending = forms.get(code)
      if (!pending) return say("Question code not found.")
      if (name === "/cancel") {
        await input.client.session.form.cancel({ sessionID: pending.sessionID, formID: pending.id })
      } else {
        const answer = Schema.decodeUnknownSync(Schema.fromJsonString(Form.Answer))(rest.slice(1).join(" "))
        await input.client.session.form.reply({ sessionID: pending.sessionID, formID: pending.id, answer })
      }
      forms.delete(code)
      return say("Answer sent.")
    }
    if (name !== "/new" && name !== "/cd") return say(`Unknown command.\n${HELP}`)
    if (running || queued) return say("Use /stop and wait for the task to finish before changing conversations.")
    if (name === "/cd") {
      if (!argument) return say("Use /cd path, /cd .. or /cd ~. Use /ls to see the folders available.")
      const target = resolveDirectory(argument, directory)
      if (!(await stat(target)).isDirectory())
        return say("Choose a directory, rather than a file. Use /ls to list folders.")
      directory = target
    }
    state = { ...state, session: undefined, directory }
    await persist()
    await say(`Started a new conversation in ${directory}.`)
  }

  const execute = async (text: string, signal: AbortSignal) => {
    const target = await resolveSessionTarget({
      client: input.client,
      location: { directory },
      session: state.session,
      model: parseSessionTargetModel(input.config.model),
      agent: input.config.agent,
      signal,
      prepare: async ({ model, agent }) => ({ model, agent }),
    })
    state = { ...state, session: target.session.id }
    directory = target.location.directory
    state = { ...state, directory }
    await persist()
    if (!target.resume) {
      let serial = state.serials?.[directory] ?? 0
      let cursor: string | undefined
      do {
        const page = await input.client.session.list({
          directory,
          parentID: null,
          search: "WhatsApp",
          limit: 200,
          cursor,
        })
        for (const session of page.data) {
          const match = session.title?.match(/^WhatsApp · Jarvis MK85 - (\d+)$/)
          const existing = Number(match?.[1])
          if (Number.isSafeInteger(existing)) serial = Math.max(serial, existing)
        }
        cursor = page.cursor.next ?? undefined
      } while (cursor)
      serial++
      state = { ...state, serials: { ...state.serials, [directory]: serial } }
      await persist()
      await input.client.session.update({ sessionID: target.session.id, title: `WhatsApp · Jarvis MK85 - ${serial}` })
    }
    const answers = new Map<string, string>()
    let failure: string | undefined
    await runNonInteractivePrompt({
      client: input.client,
      sessionID: target.session.id,
      location: target.location,
      message: text,
      files: [],
      model: target.model,
      agent: target.agent,
      thinking: false,
      format: "json",
      auto: false,
      standalone: false,
      signal,
      renderTool: async () => {},
      renderToolError: async () => {},
      output: {
        text: (value, part) => {
          answers.set(part, (answers.get(part) ?? "") + value)
        },
        error: (error) => {
          failure = error.message
        },
        permission,
        form,
      },
    })
    await say(
      [
        [...answers.values()].join("\n\n").trim(),
        failure ? `Error: ${failure}` : signal.aborted ? "Task stopped." : undefined,
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 60_000) || "Task finished without a text response.",
    )
  }

  return {
    processed: () => new Set(state.processed),
    flush,
    receive(message: { id: string; text: string }) {
      accepted = accepted
        .then(async () => {
          if (closed || state.processed.includes(message.id)) return
          state = { ...state, processed: [...state.processed.slice(-999), message.id] }
          await persist()
          if (message.text.length > MAX_MESSAGE) return say(`Please keep messages under ${MAX_MESSAGE} characters.`)
          if (message.text.startsWith("/")) return command(message.text)
          if (queued >= 10) return say("The queue is full. Wait for a reply or use /stop.")
          const ticket = epoch
          queued++
          tasks = tasks.then(async () => {
            queued--
            if (closed || ticket !== epoch) return
            const controller = new AbortController()
            running = controller
            await execute(message.text, controller.signal)
              .catch((error) => say(`Could not complete the task: ${errorMessage(error)}`))
              .finally(() => {
                running = undefined
                permissions.clear()
                forms.clear()
              })
          })
        })
        .catch((error) => say(`Could not process the message: ${errorMessage(error)}`))
      return accepted
    },
    async close() {
      closed = true
      epoch++
      running?.abort()
      await accepted
      await tasks
      await writing
    },
  }
}

function resolveDirectory(value: string, current: string) {
  const unquoted = /^("[\s\S]*"|'[\s\S]*')$/.test(value) ? value.slice(1, -1) : value
  if (unquoted === "~") return homedir()
  if (unquoted.startsWith("~/")) return path.resolve(homedir(), unquoted.slice(2))
  return path.resolve(current, unquoted || ".")
}
