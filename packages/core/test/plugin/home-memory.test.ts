import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { DateTime, Duration, Effect, Layer, Schema, Stream } from "effect"
import { App } from "@opencode/core/app"
import { ConfigPluginSource } from "@opencode/core/config/plugin/source"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Flag } from "@opencode/core/flag"
import { Instance } from "@opencode/core/instance"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-services"
import { SessionID } from "@opencode/schema/session-id"
import { KV } from "@opencode/core/kv"
import type { Context } from "@opencode/plugin/effect/plugin"
import { HomeMemoryPlugin } from "@opencode/core/plugin/home-memory"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionMessageTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionExecution } from "@opencode/core/session/execution"
import { Plugin } from "@opencode/core/plugin"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Reference } from "@opencode/core/reference"
import { AbsolutePath } from "@opencode/core/schema"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Npm } from "@opencode/util/npm"
import { Bus } from "../../src/bus"
import { Database } from "../../src/database/database"
import { tempGlobalLayer } from "../fixture/global"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const unexpected = (pkg: string) =>
  Effect.fail(new Npm.InstallFailedError({ add: [pkg], dir: "", cause: new Error(`Unexpected Npm call: ${pkg}`) }))

const instances = Layer.effect(
  LocationServiceMap.Service,
  Effect.gen(function* () {
    const map = yield* LocationServiceMap.make(
      (ref: Location.Ref) => Instance.layer(ref, { discovery: false, replacements: bindings }),
      { idleTimeToLive: Duration.infinity },
    )
    const bindings: LayerNode.Replacements = [
      App.node.replace(App.configured({ channel: "dev" })),
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      ConfigPluginSource.node.replace(
        Layer.succeed(
          ConfigPluginSource.Service,
          ConfigPluginSource.Service.of({ operations: () => Effect.succeed([]), changes: () => Stream.never }),
        ),
      ),
      Npm.node.replace(
        Layer.succeed(
          Npm.Service,
          Npm.Service.of({
            add: unexpected,
            resolve: (name) => Effect.succeed({ directory: "", name }),
            check: () => Effect.succeed(false),
            update: unexpected,
            follows: () => Effect.succeed(false),
            reject: () => Effect.succeed(false),
            which: () => Effect.undefined,
          }),
        ),
      ),
      SessionExecution.node.replace(SessionExecution.noopLayer),
      LocationServiceMap.node.replace(Layer.succeed(LocationServiceMap.Service, map)),
      Instance.node.replace(
        Layer.succeed(Instance.Service, { provide: (session) => Effect.provide(map.get(session.location)) }),
      ),
    ]
    return map
  }),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Global.node,
      Database.node,
      Bus.node,
      KV.node,
      SessionStore.node,
      SdkPlugins.node,
      LocationServiceMap.node,
    ]),
    [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      SessionExecution.node.replace(SessionExecution.noopLayer),
      LocationServiceMap.node.replace(instances),
    ],
  ),
)

const references = (directory: string) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    return yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      yield* plugins.awaitActivation
      const service = yield* Reference.Service
      const location = yield* Location.Service
      return { list: yield* service.list(), project: location.project.id }
    }).pipe(
      Effect.scoped,
      Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
    )
  })

describe("HomeMemoryPlugin", () => {
  it.live("gives sessions in the home folder a memory workspace stored by project", () =>
    Effect.gen(function* () {
      const result = yield* references(Global.Path.home)
      const memory = result.list.find((reference) => reference.name === "memory")
      const directory = memory?.path ?? ""
      expect(directory.endsWith(path.join("data", "memory", result.project))).toBe(true)
      expect(memory?.description).toContain(path.join(directory, "scripts"))
      expect(memory?.description).toContain(
        path.join("config", "project", result.project, "skills", "<name>", "SKILL.md"),
      )
      const folders = yield* Effect.promise(() => fs.readdir(directory))
      expect(folders.toSorted()).toEqual(["docs", "memory", "scripts"])
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  )

  it.live("leaves skills out of the description without project_overlay", () =>
    Effect.gen(function* () {
      const result = yield* references(Global.Path.home)
      const memory = result.list.find((reference) => reference.name === "memory")
      expect(memory?.description).toContain(path.join(memory?.path ?? "", "scripts"))
      expect(memory?.description).not.toContain("SKILL.md")
    }).pipe(Effect.provideService(Flag.Overrides, "-project_overlay")),
  )

  it.live("leaves other folders alone", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const result = yield* references(directory.path)
      expect(result.list.map((reference) => reference.name)).not.toContain("memory")
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  )

  it.live("stays off when the flag is off", () =>
    Effect.gen(function* () {
      const result = yield* references(Global.Path.home)
      expect(result.list.map((reference) => reference.name)).not.toContain("memory")
    }).pipe(Effect.provideService(Flag.Overrides, "-home_memory")),
  )
})

it.live("memory maintenance retries failed admission, preserves conclusions, and starts each cycle fresh", () =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    const sdk = yield* SdkPlugins.Service
    let captured: Context | undefined
    yield* sdk.register({
      id: "memory-regression",
      effect: (ctx) =>
        Effect.sync(() => {
          captured = ctx
        }),
    })
    yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      yield* plugins.awaitActivation
      const ctx = captured
      if (!ctx) throw new Error("Memory test host did not activate")
      const database = yield* Database.Service
      const store = yield* SessionStore.Service
      const chat = yield* ctx.session.create({ title: "Remember this" })
      const messageID = SessionMessage.ID.create()
      const text = `OPENING_PREFERENCE ${"x".repeat(5000)} FINAL_CONCLUSION`
      const {
        id: _,
        type,
        ...data
      } = Schema.encodeSync(SessionMessage.Info)(
        SessionMessage.User.make({
          id: messageID,
          type: "user",
          text,
          time: { created: DateTime.makeUnsafe(Date.now() - 1000) },
        }),
      )
      yield* database.db
        .insert(SessionMessageTable)
        .values({ id: messageID, session_id: chat.id, type, seq: 1, time_created: Date.now() - 1000, data })
        .run()
        .pipe(Effect.orDie)
      const key = "state/regression"
      yield* ctx.storage.set(key, { last: 0 })
      const deps = {
        storage: ctx.storage,
        session: ctx.session,
        key,
        location: AbsolutePath.make(Global.Path.home),
        directory: "/memory",
      }
      const rejected = HomeMemoryPlugin.runMaintenance({
        ...deps,
        session: { ...ctx.session, prompt: () => Effect.die("admission unavailable") },
      })
      expect((yield* Effect.exit(rejected))._tag).toBe("Failure")
      const pending = yield* ctx.storage.get(key)
      if (
        !pending ||
        typeof pending !== "object" ||
        !("pending" in pending) ||
        typeof pending.pending !== "string" ||
        !("last" in pending)
      )
        throw new Error("No pending maintenance session")
      expect(pending.last).toBe(0)
      expect((yield* Effect.exit(rejected))._tag).toBe("Failure")
      expect(yield* ctx.storage.get(key)).toEqual(pending)
      yield* HomeMemoryPlugin.runMaintenance(deps)
      const state = yield* ctx.storage.get(key)
      if (!state || typeof state !== "object" || !("session" in state) || typeof state.session !== "string")
        throw new Error("No maintenance session")
      expect("pending" in state).toBe(false)
      expect(state.session).toBe(pending.pending)
      const sessionID = SessionID.make(state.session)
      const session = yield* store.get(sessionID)
      expect(session?.metadata?.homeMemoryMaintenance).toBe(true)
      expect(session?.time.archived).toBeDefined()
      const inbox = yield* SessionInbox.list(database.db, sessionID)
      expect(inbox).toHaveLength(1)
      expect(JSON.stringify(inbox)).toContain("OPENING_PREFERENCE")
      expect(JSON.stringify(inbox)).toContain("FINAL_CONCLUSION")
      expect(JSON.stringify(inbox)).toContain("[cut]")
      yield* HomeMemoryPlugin.runMaintenance(deps)
      expect(yield* SessionInbox.list(database.db, sessionID)).toHaveLength(1)
      // Deliberately omit the previous ID: metadata must exclude all older maintenance sessions.
      yield* ctx.storage.set(key, { last: 0 })
      yield* HomeMemoryPlugin.runMaintenance(deps)
      const next = yield* ctx.storage.get(key)
      expect(next).not.toEqual(state)
      if (!next || typeof next !== "object" || !("session" in next) || typeof next.session !== "string")
        throw new Error("No second cycle")
      expect(next.session).not.toBe(state.session)
      expect(yield* SessionInbox.list(database.db, SessionID.make(next.session))).toHaveLength(1)
    }).pipe(
      Effect.scoped,
      Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(Global.Path.home) }))),
    )
  }).pipe(Effect.provideService(Flag.Overrides, undefined)),
)
