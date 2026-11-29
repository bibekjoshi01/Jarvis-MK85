import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Service } from "@opencode/client/effect/service"
import { mkdir, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { create } from "qrcode"
import { Database } from "bun:sqlite"
import { createControl } from "../../src/whatsapp/control"
import { files, readConfig, write } from "../../src/whatsapp/store"
import { createAcpFixture } from "../acp/subprocess"
import { createBackend } from "../fixture/backend"

test("shared WhatsApp controls configure pairing, report expiry, render exact QR modules, and remove only the connector", async () => {
  await using fixture = await createAcpFixture()
  await using backend = await createBackend(fixture.root)
  const client = OpenCode.make({ baseUrl: backend.endpoint.url, headers: Service.headers(backend.endpoint) })
  const paths = files({
    config: path.join(fixture.root, "config"),
    data: path.join(fixture.root, "data"),
    state: path.join(fixture.root, "state"),
  })
  const control = createControl(paths, {
    ensure: async () => {
      await client.server.info()
    },
    running: async () =>
      client.server.info().then(
        () => true,
        () => false,
      ),
  })
  expect((await control.status()).status).toBe("disabled")
  await control.connect(fixture.home)
  const config = await readConfig(paths.config)
  if (!config) throw new Error("Missing WhatsApp configuration")
  expect(config.directory).toBe(await realpath(fixture.home))
  expect(config.pairingExpires).toBeGreaterThan(Date.now())
  expect((await control.status()).status).toBe("stopped")
  const qr = "WhatsApp test pairing data"
  await write(paths.status, { generation: config.generation, status: "qr", qr, updated: Date.now(), pid: process.pid })
  const state = await control.status()
  const rows = state.qr
  if (!rows) throw new Error("Missing QR display")
  const expected = create(qr, { errorCorrectionLevel: "L" })
  for (let y = 0; y < expected.modules.size; y++)
    for (let x = 0; x < expected.modules.size; x++) {
      const row = y + 4
      const character = rows[Math.floor(row / 2)][x + 4]
      const dark = row % 2 === 0 ? character === "█" || character === "▀" : character === "█" || character === "▄"
      expect(dark).toBe(expected.modules.get(y, x) !== 0)
    }
  expect(rows[0].trim()).toBe("")
  expect(rows.at(-1)?.trim()).toBe("")
  await write(paths.status, {
    generation: config.generation,
    status: "expired",
    updated: Date.now(),
    pid: process.pid,
    error: "Pairing expired",
  })
  expect(await control.status()).toMatchObject({ status: "expired", error: "Pairing expired", qr: undefined })
  await mkdir(paths.auth, { recursive: true })
  await writeFile(path.join(paths.auth, "creds.json"), "test credentials")
  await write(paths.conversation, { processed: [], outbox: [] })
  await client.session.create({ title: "Keep this conversation", location: { directory: fixture.home } })
  await backend[Symbol.asyncDispose]()
  await control.remove()
  expect((await control.status()).status).toBe("disabled")
  expect(await Bun.file(path.join(paths.auth, "creds.json")).exists()).toBe(false)
  expect(await Bun.file(paths.conversation).exists()).toBe(false)
  using db = new Database(path.join(fixture.root, "opencode.db"), { readonly: true })
  expect(db.query("SELECT count(*) AS count FROM session_v2").get()).toEqual({ count: 1 })
}, 60_000)
