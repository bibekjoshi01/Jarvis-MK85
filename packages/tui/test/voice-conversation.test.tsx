import { expect, test } from "bun:test"
import type { VoiceControl, VoiceEvent } from "../src/voice"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

// Audio is a host boundary. Drive its real TUI consumer without capturing the test machine's microphone.
async function fixture(review = false) {
  let receive: (event: VoiceEvent) => void = () => {}
  const commands: string[] = []
  const requests: { path: string; body: unknown }[] = []
  let aborted = false
  const voice: VoiceControl = {
    async open(event, signal) {
      commands.push("open")
      receive = event
      signal.addEventListener("abort", () => {
        aborted = true
      })
      queueMicrotask(() => event({ type: "ready" }))
      return {
        listen(id) {
          commands.push("listen")
          event({ type: "listening", id })
        },
        pause() {
          commands.push("pause")
          event({ type: "paused" })
        },
        speak(text) {
          commands.push(`speak:${text}`)
          event({ type: "speaking" })
        },
        stop() {
          commands.push("stop")
          event({ type: "spoken" })
        },
        async close() {
          commands.push("close")
        },
      }
    },
  }
  const id = `ses_voice_${crypto.randomUUID()}`
  const location = { directory, project: { id: "project", directory, canonical: directory } }
  const session = {
    id,
    projectID: "project",
    title: "Voice fixture",
    agent: "build",
    model: { providerID: "demo", id: "model" },
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  }
  const setup = await createAppFixture({
    width: 110,
    height: 35,
    app: { voice },
    args: { sessionID: id },
    config: {
      animations: false,
      voice: { submit: review ? "review" : "auto" },
      keybinds: { "voice.toggle": "f4", "voice.stop": "f5", "session.new": "f6" },
    },
    fetch: async (url, request) => {
      if (url.pathname === `/api/session/${id}`) return json({ data: session })
      if (url.pathname === `/api/session/${id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${id}/inbox` && request.method === "GET") return json({ data: [] })
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider") return json({ location, data: [{ id: "demo", name: "Demo" }] })
      if (url.pathname === "/api/model")
        return json({ location, data: [{ id: "model", providerID: "demo", name: "Demo Model", variants: [] }] })
      if (request.method === "POST" && !url.pathname.startsWith("/api/rpc/")) {
        const body = await request.json()
        requests.push({ path: url.pathname, body })
        if (url.pathname.endsWith("/prompt"))
          return json({
            data: {
              id: body.id,
              sessionID: id,
              time: { created: Date.now() },
              type: "user",
              delivery: "steer",
              payload: { text: body.text },
            },
          })
        return new Response(null, { status: 204 })
      }
      return undefined
    },
  })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("Demo Model"))
  return { setup, commands, requests, id, emit: (event: VoiceEvent) => receive(event), aborted: () => aborted }
}

test("voice transcribes through the normal composer, pauses for work, speaks final prose and closes", async () => {
  const f = await fixture()
  await using setup = f.setup
  expect(f.commands).toEqual([])
  setup.mockInput.pressKey("F4")
  await setup.waitForFrame((frame) => frame.includes("Voice · Listening"))
  f.emit({ type: "partial", id: 1, text: "Show my files" })
  await setup.waitForFrame((frame) => frame.includes("Show my files"))
  f.emit({ type: "final", id: 1, text: "Show my files" })
  await setup.waitFor(() => f.requests.some((request) => JSON.stringify(request.body).includes("Show my files")))
  setup.events.emit({
    id: "evt_voice_started",
    created: Date.now(),
    type: "session.execution.started",
    durable: { aggregateID: f.id, seq: 1, version: 1 },
    data: { sessionID: f.id },
  })
  const start = Date.now()
  setup.events.emit({
    id: "evt_voice_step",
    created: start,
    type: "session.step.started",
    durable: { aggregateID: f.id, seq: 2, version: 1 },
    data: {
      sessionID: f.id,
      assistantMessageID: "msg_voice_reply",
      agent: "build",
      model: { providerID: "demo", id: "model" },
      started: start,
    },
  })
  setup.events.emit({
    id: "evt_voice_text_start",
    created: start,
    type: "session.text.started",
    durable: { aggregateID: f.id, seq: 3, version: 1 },
    data: { sessionID: f.id, assistantMessageID: "msg_voice_reply", ordinal: 0 },
  })
  setup.events.emit({
    id: "evt_voice_text",
    created: start + 1,
    type: "session.text.delta",
    data: { sessionID: f.id, assistantMessageID: "msg_voice_reply", ordinal: 0, delta: "Done.\n```sh\nls\n```" },
  })
  setup.events.emit({
    id: "evt_voice_ended",
    created: start + 2,
    type: "session.step.ended",
    durable: { aggregateID: f.id, seq: 4, version: 1 },
    data: {
      sessionID: f.id,
      assistantMessageID: "msg_voice_reply",
      finish: "stop",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  })
  setup.events.emit({
    id: "evt_voice_idle",
    created: start + 3,
    type: "session.execution.succeeded",
    durable: { aggregateID: f.id, seq: 5, version: 1 },
    data: { sessionID: f.id },
  })
  await setup
    .waitFor(() => f.commands.some((command) => command === "speak:Done."))
    .catch(() => {
      throw new Error(JSON.stringify(f.commands) + "\n" + setup.captureCharFrame())
    })
  setup.mockInput.pressKey("F5")
  await setup
    .waitFor(() => f.commands.includes("stop"))
    .catch(() => {
      throw new Error("stop: " + JSON.stringify(f.commands))
    })
  await setup
    .waitFor(() => f.commands.filter((command) => command === "listen").length === 2)
    .catch(() => {
      throw new Error("resume: " + JSON.stringify(f.commands) + "\n" + setup.captureCharFrame())
    })
  setup.mockInput.pressKey("F4")
  await setup
    .waitFor(() => f.aborted() && f.commands.includes("close"))
    .catch(() => {
      throw new Error("off: " + JSON.stringify(f.commands))
    })
  f.emit({ type: "final", id: 1, text: "This must never be sent" })
  expect(f.requests.some((request) => JSON.stringify(request.body).includes("never be sent"))).toBe(false)
})

test("voice review preserves the transcript until Enter, pauses for typed drafts and ignores late audio", async () => {
  const f = await fixture(true)
  await using setup = f.setup
  setup.mockInput.pressKey("F4")
  await setup.waitForFrame((frame) => frame.includes("Voice · Listening"))
  await setup.mockInput.typeText("My draft")
  await setup.waitFor(() => f.commands.includes("pause"))
  f.emit({ type: "final", id: 1, text: "Wrong draft" })
  expect(setup.captureCharFrame()).toContain("My draft")
  expect(f.requests).toEqual([])
  // Clear the typed draft using the normal prompt binding, then dictate for review.
  setup.mockInput.pressKey("c", { ctrl: true })
  await setup.waitFor(() => f.commands.filter((command) => command === "listen").length === 2)
  f.emit({ type: "final", id: 2, text: "Please inspect this project" })
  await setup.waitForFrame(
    (frame) => frame.includes("Review transcript") && frame.includes("Please inspect this project"),
  )
  expect(f.requests).toEqual([])
  setup.mockInput.pressEnter()
  await setup.waitFor(() =>
    f.requests.some((request) => JSON.stringify(request.body).includes("Please inspect this project")),
  )
})

test("voice menu persists mute and review settings and never starts a microphone on opening", async () => {
  const f = await fixture()
  await using setup = f.setup
  await setup.mockInput.typeText("/voice")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("Jarvis voice · local English"))
  expect(f.commands).toEqual([])
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitFor(() => setup.config().voice?.speak === false)
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  await setup.waitFor(() => setup.config().voice?.submit === "review")
})

test("switching sessions rejects late recognition from the previous microphone turn", async () => {
  const f = await fixture()
  await using setup = f.setup
  setup.mockInput.pressKey("F4")
  await setup.waitForFrame((frame) => frame.includes("Voice · Listening"))
  setup.mockInput.pressKey("F6")
  await setup.waitFor(() => f.commands.filter((command) => command === "listen").length >= 2)
  f.emit({ type: "partial", id: 1, text: "Old session audio" })
  f.emit({ type: "final", id: 1, text: "Old session audio" })
  await setup.renderOnce()
  expect(setup.captureCharFrame()).not.toContain("Old session audio")
  expect(f.requests.some((request) => JSON.stringify(request.body).includes("Old session audio"))).toBe(false)
})
