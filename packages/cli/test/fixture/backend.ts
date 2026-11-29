import { Schema } from "effect"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { isolatedEnv } from "./environment"

export async function createBackend(root: string) {
  const password = randomUUID()
  const child = Bun.spawn([process.execPath, "run", "src/index.ts", "serve", "--stdio", "--port", "0"], {
    cwd: path.join(import.meta.dir, "../.."),
    env: isolatedEnv(root, {
      OPENCODE_CONFIG_CONTENT: undefined,
      OPENCODE_MODELS_PATH: path.join(root, "models.json"),
      OPENCODE_PASSWORD: password,
      OPENCODE_FLAGS: "-full_codemode",
    }),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  const errors = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  const schema = Schema.fromJsonString(Schema.Struct({ url: Schema.String }))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const address = await Promise.race([
      (async () => {
        let buffer = ""
        while (true) {
          const next = await reader.read()
          if (next.done) throw new Error(`Backend exited: ${await errors}`)
          buffer += decoder.decode(next.value, { stream: true })
          for (const line of buffer.split("\n").slice(0, -1)) {
            if (line.startsWith('{"url":')) return Schema.decodeUnknownSync(schema)(line)
          }
          buffer = buffer.slice(buffer.lastIndexOf("\n") + 1)
        }
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Backend startup timed out")), 30_000)
      }),
    ])
    return {
      endpoint: { url: address.url, auth: { type: "basic" as const, username: "opencode", password } },
      async [Symbol.asyncDispose]() {
        child.stdin.end()
        const kill = setTimeout(() => child.kill("SIGKILL"), 10_000)
        await child.exited
        clearTimeout(kill)
        reader.releaseLock()
      },
    }
  } catch (error) {
    child.kill("SIGKILL")
    await child.exited
    throw error
  } finally {
    clearTimeout(timer)
  }
}
