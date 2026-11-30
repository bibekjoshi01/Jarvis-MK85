export * as HomeMemoryPlugin from "./home-memory.js"

import { define, type Context } from "@opencode/plugin/effect/plugin"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionID } from "@opencode/schema/session-id"
import type { SessionMessage } from "@opencode/schema/session-message"
import { FSUtil } from "@opencode/util/fs-util"
import { TextBoundary } from "@opencode/util/text-boundary"
import { Global } from "@opencode/util/global"
import { Clock, DateTime, Effect, Option, Schema } from "effect"
import path from "path"
import { Environment } from "../environment/index.js"
import { Flag } from "../flag.js"
import { Reference } from "../reference.js"

const DAY = 24 * 60 * 60 * 1000
const MESSAGE_LIMIT = 4_000
const SESSION_LIMIT = 40_000
const TOTAL_LIMIT = 200_000

const MAINTENANCE_METADATA_KEY = "homeMemoryMaintenance"
const State = Schema.Struct({
  session: Schema.optional(SessionID),
  pending: Schema.optional(SessionID),
  last: Schema.Finite,
})
const decodeState = Schema.decodeUnknownOption(State)

const description = (directory: string, skills: string | undefined) =>
  [
    "Your own long-term workspace for helping this user across sessions. It persists between conversations and nothing in it is loaded automatically, so look here before asking the user something they may have told you before, and before redoing work.",
    `- ${path.join(directory, "memory")}: what you know about the user and want to remember: preferences, people, accounts, decisions, corrections they gave you.`,
    `- ${path.join(directory, "docs")}: documents you write or manage for the user.`,
    `- ${path.join(directory, "scripts")}: reusable scripts you build for recurring tasks.`,
    ...(skills
      ? [
          `- ${skills}: skills you write for the user's recurring workflows, one per ${path.join(skills, "<name>", "SKILL.md")} in the standard SKILL.md format. They load automatically as available skills whenever the user works in their home folder.`,
        ]
      : []),
    "Read, write, reorganize and delete anything in it whenever it helps. Keep files small and well named so grep finds them. Don't use it for throwaway scratch work.",
  ].join("\n")

const maintenance = (
  directory: string,
  skills: string | undefined,
  transcripts: string,
) => `Daily memory maintenance. Nobody is watching; don't ask questions.

Your workspace is ${directory}, with memory/, docs/ and scripts/ folders${skills ? `, plus the skills you wrote for the user in ${skills}, one per <name>/SKILL.md, which load automatically` : ""}. Below are the conversations the user had in their home folder since the last run (user and assistant text only, long messages cut).

1. Pick up anything worth remembering that isn't saved yet: preferences, facts about the user and the people and things in their life, decisions, corrections, recurring tasks. Skip one-off details and anything already saved.
2. Update what changed and delete what's stale or wrong.
3. Reorganize: merge duplicates, split files that grew too big, rename unclear files, keep the layout easy to grep.${skills ? "\n4. Keep skills accurate and working: fix steps, paths and commands that changed, and turn recurring workflows into skills." : ""}

Work only inside ${directory}${skills ? ` and ${skills}` : ""}. Finish with a short summary of what you added, changed and removed.

<conversations>
${transcripts}
</conversations>`

export const Plugin = define({
  id: "opencode.home-memory",
  effect: Effect.fn("HomeMemoryPlugin")(function* (ctx) {
    if (!(yield* Flag.enabled("home_memory"))) return
    const environment = yield* Effect.serviceOption(Environment.Service)
    if (Option.isSome(environment) && !environment.value.local) return
    const global = yield* Global.Service
    if (path.resolve(ctx.location.directory) !== path.resolve(global.home)) return
    const fs = yield* FSUtil.Service
    const directory = path.join(global.data, "memory", ctx.location.project.id)
    const skills = (yield* Flag.enabled("project_overlay"))
      ? path.join(global.config, "project", ctx.location.project.id, "skills")
      : undefined
    yield* Effect.forEach(
      [...["memory", "docs", "scripts"].map((name) => path.join(directory, name)), ...(skills ? [skills] : [])],
      (target) => fs.ensureDir(target),
      { discard: true },
    ).pipe(Effect.catchCause((cause) => Effect.logWarning("failed to create home memory folders", { cause })))

    yield* ctx.reference.transform((editor) => {
      editor.add(
        "memory",
        Reference.LocalSource.make({
          type: "local",
          path: AbsolutePath.make(directory),
          description: description(directory, skills),
        }),
      )
    })

    // Keep this fork's project-scoped home memory and existing storage keys.
    const tick = runMaintenance({
      storage: ctx.storage,
      session: ctx.session,
      key: `state/${ctx.location.project.id}`,
      location: AbsolutePath.make(ctx.location.directory),
      directory,
      skills,
    }).pipe(Effect.catchCause((cause) => Effect.logWarning("home memory maintenance failed", { cause })))

    yield* tick.pipe(Effect.andThen(Effect.sleep("1 hour")), Effect.forever, Effect.forkScoped)
  }),
})

export function runMaintenance(deps: {
  readonly storage: Pick<Context["storage"], "get" | "set">
  readonly session: Pick<Context["session"], "get" | "create" | "update" | "list" | "context" | "prompt">
  readonly key: string
  readonly location: AbsolutePath
  readonly directory: string
  readonly skills?: string
}) {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const state = decodeState(yield* deps.storage.get(deps.key)).pipe(Option.getOrUndefined)
    if (!state) return yield* deps.storage.set(deps.key, { last: now })
    if (now - state.last < DAY) return
    const page = yield* deps.session.list({ directory: deps.location, parentID: null, order: "desc", limit: 100 })
    const recent = page.data.filter(
      (session) =>
        session.id !== state.session &&
        session.metadata?.[MAINTENANCE_METADATA_KEY] !== true &&
        DateTime.toEpochMillis(session.time.updated) > state.last,
    )
    const sections = yield* Effect.forEach(recent, (session) =>
      deps.session.context({ sessionID: session.id }).pipe(
        Effect.map((messages) => transcript(session.title ?? session.id, messages)),
        Effect.orElseSucceed(() => ""),
      ),
    )
    const transcripts = sections
      .filter((section) => section.length > 0)
      .reduce((all, section) => (all.length + section.length > TOTAL_LIMIT ? all : `${all}${section}\n\n`), "")
      .trim()
    if (!transcripts) return yield* deps.storage.set(deps.key, { ...state, last: now })
    const pending = state.pending
      ? yield* deps.session.get({ sessionID: state.pending }).pipe(Effect.option)
      : Option.none()
    // Each accepted cycle gets a fresh context. Reuse an unprompted session after an admission failure.
    const session = Option.isSome(pending)
      ? pending.value
      : yield* deps.session.create({
          title: "Memory maintenance",
          metadata: { [MAINTENANCE_METADATA_KEY]: true },
        })
    if (!session.time.archived) yield* deps.session.update({ sessionID: session.id, archived: true })
    if (state.pending !== session.id) yield* deps.storage.set(deps.key, { ...state, pending: session.id })
    yield* deps.session.prompt({
      sessionID: session.id,
      text: maintenance(deps.directory, deps.skills, transcripts),
      delivery: "queue",
    })
    // Failed admission must leave the watermark intact so the same conversations are retried.
    yield* deps.storage.set(deps.key, { session: session.id, last: now })
  })
}

function transcript(title: string, messages: readonly SessionMessage.Info[]) {
  const lines = messages.flatMap((message) => {
    if (message.type === "user") return [`user: ${cut(message.text)}`]
    if (message.type !== "assistant") return []
    const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
    return text.length === 0 ? [] : [`assistant: ${cut(text)}`]
  })
  if (!lines.some((line) => line.startsWith("user: "))) return ""
  const body = lines.join("\n")
  return `<conversation title="${title.replaceAll('"', "'")}">\n${body.length > SESSION_LIMIT ? TextBoundary.tail(body, SESSION_LIMIT) : body}\n</conversation>`
}

function cut(text: string) {
  return text.length > MESSAGE_LIMIT
    ? `${TextBoundary.head(text, 1_500)}\n[cut]\n${TextBoundary.tail(text, 2_500)}`
    : text
}
