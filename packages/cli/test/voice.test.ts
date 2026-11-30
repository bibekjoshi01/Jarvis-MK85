import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { buildVoice } from "../script/voice"
import { createVoice } from "../src/voice/control"

// Opt in on a Mac: uses Apple's installed speech assets and synthetic audio, never the microphone.
const native = process.platform === "darwin" && process.env.JARVIS_TEST_NATIVE_VOICE === "1" ? test : test.skip
native(
  "native English recognition handles consecutive turns; host releases its microphone lease on close/abort",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "jarvis-voice-test-"))
    try {
      const executable = await buildVoice()
      expect(executable).toBeDefined()
      const audio = path.join(dir, "test.aiff")
      const say = Bun.spawn(
        ["/usr/bin/say", "-v", "Daniel", "-o", audio, "Hello Jarvis. Please show me the files in this project."],
        { stdout: "ignore", stderr: "pipe" },
      )
      expect(await say.exited).toBe(0)
      const process = Bun.spawn([executable!, "--conversation-file", audio], { stdout: "pipe", stderr: "pipe" })
      const [code, output, error] = await Promise.all([
        process.exited,
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
      ])
      expect(code, error).toBe(0)
      const events = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      const finals = events.filter((event) => event.type === "final")
      expect(finals).toHaveLength(2)
      expect(finals.map((event) => event.id)).toEqual([0, 1])
      const speechFile = path.join(dir, "speech.caf")
      const synthesis = Bun.spawn([executable!, "--synthesize", speechFile], { stdout: "pipe", stderr: "pipe" })
      const [synthesisCode, synthesisOutput] = await Promise.all([
        synthesis.exited,
        new Response(synthesis.stdout).text(),
      ])
      expect(synthesisCode).toBe(0)
      expect(synthesisOutput).toContain('"synthesized"')
      expect(Bun.file(speechFile).size).toBeGreaterThan(10000)
      for (const event of finals) expect(event.text.toLowerCase()).toContain("please show me the files in this project")
      expect(events.filter((event) => event.type === "partial").length).toBeGreaterThan(2)

      const control = createVoice({ executable, state: dir, cache: dir })!
      const ready = Promise.withResolvers<void>()
      const abort = new AbortController()
      const connection = await control.open((event) => {
        if (event.type === "ready") ready.resolve()
      }, abort.signal)
      try {
        await ready.promise
        await expect(control.open(() => {}, new AbortController().signal)).rejects.toThrow("another Jarvis terminal")
      } finally {
        await connection.close()
      }
      // Reopening proves the actual child process and its lease were released.
      const reopened = await control.open(() => {}, abort.signal)
      abort.abort()
      await reopened.close()
      const third = await control.open(() => {}, new AbortController().signal)
      await third.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
  120000,
)
