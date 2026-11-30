import { expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { testEffect } from "../lib/effect"
import { serve } from "./fixture/http"
import { remote, world } from "./harness"

const it = testEffect(Layer.empty)

it.live("a slow MCP initialization does not block another server being added", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const slow = yield* serve({ era: "legacy" })
    const fast = yield* serve({ era: "legacy" })
    slow.intercept(async (_, body) => {
      if (body?.method !== "initialize") return
      await Effect.runPromise(Deferred.succeed(entered, undefined))
      await Effect.runPromise(Deferred.await(release))
    })
    const places = yield* world
    const place = yield* places.open()
    yield* place.mcp.reload()
    const adding = yield* place.mcp.add("slow", remote(slow.url)).pipe(Effect.forkChild({ startImmediately: true }))
    yield* Deferred.await(entered)
    yield* place.mcp.add("fast", remote(fast.url)).pipe(Effect.timeout("5 seconds"))
    expect(yield* place.settled("fast")).toEqual({ status: "connected" })
    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(adding)
    expect(yield* place.settled("slow")).toEqual({ status: "connected" })
    expect((yield* place.mcp.servers()).map((server) => server.name).toSorted()).toEqual(["fast", "slow"])
  }),
)
