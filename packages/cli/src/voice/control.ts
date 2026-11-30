import path from "node:path"
import { release } from "node:os"
import { chmod, mkdir } from "node:fs/promises"
import { createHash } from "node:crypto"
import { Flock } from "@opencode/util/flock"
import type { VoiceControl, VoiceEvent } from "@opencode/tui"
import binding from "./binding"

function parseEvent(line: string): VoiceEvent {
  const value: unknown = JSON.parse(line)
  if (!value || typeof value !== "object" || !("type" in value)) throw new Error("Invalid voice helper response")
  const type = value.type
  if (type === "partial" || type === "final") {
    if (!("text" in value) || typeof value.text !== "string") throw new Error("Invalid speech transcript")
    if (!("id" in value) || typeof value.id !== "number") throw new Error("Missing speech turn identifier")
    return { type, text: value.text, id: value.id }
  }
  if (type === "status" || type === "error") {
    if (!("message" in value) || typeof value.message !== "string") throw new Error("Invalid speech status")
    return { type, message: value.message }
  }
  if (type === "listening" || type === "empty") {
    if (!("id" in value) || typeof value.id !== "number") throw new Error("Missing speech turn identifier")
    return { type, id: value.id }
  }
  if (type === "ready" || type === "paused" || type === "speaking" || type === "spoken") return { type }
  throw new Error("Unknown voice helper response")
}

export function createVoice(input: { cache: string; state: string; executable?: string }): VoiceControl | undefined {
  if (process.platform !== "darwin" || Number(release().split(".")[0]) < 25) return
  return {
    async open(event, signal) {
      const lease = await Flock.acquire("terminal-microphone", {
        dir: path.join(input.state, "locks"),
        timeoutMs: 100,
        signal,
      }).catch((error: unknown) => {
        if (error instanceof Error && error.message.startsWith("Timed out waiting for lock:"))
          throw new Error("Voice is already active in another Jarvis terminal. Turn it off there first.")
        throw error
      })
      try {
        signal.throwIfAborted()
        const source = input.executable ?? (await binding())
        if (!source) throw new Error("Local voice requires macOS 26 or later")
        const bytes = await Bun.file(source).bytes()
        const hash = createHash("sha256").update(bytes).digest("hex")
        const dir = path.join(input.cache, "voice", hash)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const executable = path.join(dir, "jarvis-voice")
        if (!(await Bun.file(executable).exists())) {
          await Bun.write(executable, bytes, { mode: 0o700 })
          await chmod(executable, 0o700)
        }
        signal.throwIfAborted()
        const proc = Bun.spawn([executable], { stdin: "pipe", stdout: "pipe", stderr: "ignore" })
        let closed = false
        let ready = false
        let closing: Promise<void> | undefined
        const command = (value: object) => {
          if (closed || proc.exitCode !== null) return
          try {
            proc.stdin.write(JSON.stringify(value) + "\n")
          } catch {
            event({ type: "error", message: "Voice engine disconnected" })
            void close()
          }
        }
        const close = () =>
          (closing ??= (async () => {
            closed = true
            signal.removeEventListener("abort", abort)
            const timer = setTimeout(() => proc.kill(), 2000)
            try {
              try {
                await proc.stdin.end()
              } catch {
                /* The helper may already have exited. */
              }
              await proc.exited
            } finally {
              clearTimeout(timer)
              await lease.release()
            }
          })())
        const abort = () => {
          void close()
        }
        signal.addEventListener("abort", abort, { once: true })
        if (signal.aborted) await close()
        void (async () => {
          const reader = proc.stdout.pipeThrough(new TextDecoderStream()).getReader()
          let pending = ""
          try {
            while (!closed) {
              const chunk = await reader.read()
              if (chunk.done) break
              pending += chunk.value
              if (pending.length > 256_000) throw new Error("Voice helper response is too large")
              const lines = pending.split("\n")
              pending = lines.pop() ?? ""
              for (const line of lines) {
                if (!line.trim() || closed) continue
                const next = parseEvent(line)
                if (next.type === "ready") ready = true
                event(next)
              }
            }
            const code = await proc.exited
            if (!closed)
              event({
                type: "error",
                message: ready
                  ? `Voice engine stopped (${code})`
                  : "Local voice could not start. Requires macOS 26+ and Apple's English speech assets.",
              })
          } catch (error) {
            if (!closed) event({ type: "error", message: error instanceof Error ? error.message : String(error) })
          } finally {
            reader.releaseLock()
            await close()
          }
        })()
        return {
          listen: (id) => command({ type: "listen", id }),
          pause: () => command({ type: "pause" }),
          speak: (text, voice) => command({ type: "speak", text, voice }),
          stop: () => command({ type: "stop" }),
          close,
        }
      } catch (error) {
        await lease.release()
        throw error
      }
    },
  }
}
