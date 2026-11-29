import { expect, test } from "bun:test"
import { mkdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { files, readConfig, readConversation, readStatus, write } from "../../src/whatsapp/store"
import { tmpdir } from "../fixture/tmpdir"

test("WhatsApp credentials and state live outside the workspace with private file permissions", async () => {
  await using root = await tmpdir()
  const paths = files({
    config: path.join(root.path, "config"),
    data: path.join(root.path, "data"),
    state: path.join(root.path, "state"),
  })
  expect(await readConfig(paths.config)).toBeUndefined()
  expect(await readConversation(paths.conversation)).toEqual({ processed: [], outbox: [] })
  const config = { enabled: true, generation: "one", directory: root.path }
  await write(paths.config, config)
  expect(await readConfig(paths.config)).toEqual(config)
  await write(paths.status, { generation: "one", status: "qr", qr: "private-qr", updated: 1, pid: 123 })
  expect((await readStatus(paths.status))?.qr).toBe("private-qr")
  if (process.platform !== "win32") {
    expect((await stat(paths.status)).mode & 0o777).toBe(0o600)
    expect((await stat(path.dirname(paths.status))).mode & 0o777).toBe(0o700)
  }
  await write(paths.conversation, { processed: ["one"], outbox: [{ id: "reply", text: "hello" }] })
  expect((await readConversation(paths.conversation)).outbox).toHaveLength(1)
})

test("malformed or incomplete config fails closed", async () => {
  await using root = await tmpdir()
  const file = path.join(root.path, "config.json")
  await mkdir(root.path, { recursive: true })
  await writeFile(file, JSON.stringify({ enabled: true }))
  await expect(readConfig(file)).rejects.toThrow()
  await writeFile(file, "{broken")
  await expect(readConfig(file)).rejects.toThrow()
})
