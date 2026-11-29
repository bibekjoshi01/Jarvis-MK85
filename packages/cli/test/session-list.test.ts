import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Service } from "@opencode/client/effect/service"
import { Schema } from "effect"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { createAcpFixture } from "./acp/subprocess"
import { createBackend } from "./fixture/backend"
import { isolatedEnv } from "./fixture/environment"

test("session list --all crosses project boundaries, paginates, excludes children, and respects limits", async () => {
  await using fixture = await createAcpFixture()
  const other = path.join(fixture.root, "other-project")
  await mkdir(other)
  for (const directory of [fixture.home, other]) {
    for (const args of [
      ["init", "--quiet"],
      [
        "-c",
        "user.name=Jarvis test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        directory,
      ],
    ]) {
      const command = Bun.spawnSync(["git", "-C", directory, ...args], { stdout: "pipe", stderr: "pipe" })
      expect(command.exitCode).toBe(0)
    }
  }
  await using backend = await createBackend(fixture.root)
  const client = OpenCode.make({ baseUrl: backend.endpoint.url, headers: Service.headers(backend.endpoint) })
  const first = await client.session.create({ title: "First project", location: { directory: fixture.home } })
  for (let offset = 0; offset < 200; offset += 20)
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        client.session.create({
          title: `Other project ${offset + index}`,
          location: { directory: other },
        }),
      ),
    )
  await client.session.create({ title: "Child session", parentID: first.id, location: { directory: fixture.home } })

  const list = async (...args: string[]) => {
    const child = Bun.spawn(
      [
        process.execPath,
        "--tsconfig-override",
        path.join(import.meta.dir, "../tsconfig.json"),
        path.join(import.meta.dir, "../src/index.ts"),
        "session",
        "list",
        "--server",
        backend.endpoint.url,
        "--format",
        "json",
        ...args,
      ],
      {
        cwd: fixture.home,
        env: isolatedEnv(fixture.root, { OPENCODE_PASSWORD: backend.endpoint.auth.password }),
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
    return Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String }))))(stdout)
  }
  expect(await list()).toEqual([{ id: first.id }])
  expect(await list("--all")).toHaveLength(201)
  expect(await list("--all", "--max-count", "3")).toHaveLength(3)
}, 90_000)
