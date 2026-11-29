import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client/promise"
import { Service } from "@opencode/client/effect/service"
import { noTimeoutFetch } from "@opencode/util/no-timeout-fetch"
import { Schema } from "effect"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { createAgent } from "../../src/whatsapp/agent"
import { readConversation } from "../../src/whatsapp/store"
import { createAcpFixture, toolCallStream } from "../acp/subprocess"
import { createBackend } from "../fixture/backend"

test("WhatsApp runs the real agent, preserves context, handles approval and questions, and flushes offline replies", async () => {
  let envFile = ""
  const slow = Promise.withResolvers<string>()
  await using fixture = await createAcpFixture({
    respond(request) {
      const body = Schema.decodeUnknownSync(Schema.Struct({ messages: Schema.Array(Schema.Unknown) }))(request)
      const last = JSON.stringify(body.messages.at(-1))
      if (last.includes("slow task")) return slow.promise
      if (last.includes("fail this task"))
        return new Response(JSON.stringify({ error: { message: "test provider failure" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        })
      if (last.includes("read my env")) return toolCallStream("read_env", "read", { path: envFile })
      if (last.includes("ask my color"))
        return toolCallStream("question", "question", {
          questions: [
            {
              header: "Color",
              question: "Which color?",
              options: [{ label: "Blue", description: "Use blue" }],
            },
          ],
        })
      return "Jarvis test reply"
    },
  })
  envFile = path.join(fixture.home, ".env")
  await writeFile(envFile, "JARVIS_TEST_VALUE=hello\n")
  await using backend = await createBackend(fixture.root)
  const client = OpenCode.make({
    baseUrl: backend.endpoint.url,
    headers: Service.headers(backend.endpoint),
    fetch: noTimeoutFetch,
  })
  const file = path.join(fixture.root, "whatsapp", "conversation.json")
  const sent: { id: string; text: string }[] = []
  let online = true
  const options = {
    client,
    config: { enabled: true, generation: "test", directory: fixture.home },
    account: "15550000001@s.whatsapp.net",
    file,
    send: async (id: string, text: string) => {
      if (!online) throw new Error("disconnected")
      sent.push({ id, text })
    },
  }
  let agent = await createAgent(options)
  try {
    await agent.receive({ id: "hello", text: "remember banana" })
    await until(() => sent.some((message) => message.text.includes("Jarvis test reply")))
    const first = (await readConversation(file)).session
    expect(first).toBeDefined()
    await agent.receive({ id: "hello", text: "remember banana" })
    await agent.receive({ id: "context", text: "what did I say?" })
    await until(() => sent.filter((message) => message.text === "Jarvis test reply").length === 2)
    expect(JSON.stringify(fixture.llm.requests.at(-1))).toContain("remember banana")

    await agent.receive({ id: "permission", text: "read my env" })
    await until(() => sent.some((message) => message.text.startsWith("Permission ")))
    const permission = sent.find((message) => message.text.startsWith("Permission "))
    const code = permission?.text.match(/^Permission (\w+):/)?.[1]
    expect(code).toBeDefined()
    await agent.receive({ id: "approve", text: `/approve ${code}` })
    await until(() => sent.filter((message) => message.text === "Jarvis test reply").length === 3)

    await agent.receive({ id: "question", text: "ask my color" })
    await until(() => sent.some((message) => message.text.includes("Which color?")))
    const question = sent.find((message) => message.text.includes("Which color?"))
    const answerCode = question?.text.match(/\/answer (\w+)/)?.[1]
    const questionKey = question?.text.match(/\n([^\n ]+) \(string\)/)?.[1]
    expect(answerCode).toBeDefined()
    expect(questionKey).toBeDefined()
    await agent.receive({
      id: "answer",
      text: `/answer ${answerCode} ${JSON.stringify({ [questionKey ?? ""]: "Blue" })}`,
    })
    await until(() => sent.filter((message) => message.text === "Jarvis test reply").length === 4)

    // Approval is once-only: another read asks again; denial ends the tool's turn.
    await agent.receive({ id: "permission-again", text: "read my env" })
    await until(() => sent.filter((message) => message.text.startsWith("Permission ")).length === 2)
    const denied = sent
      .findLast((message) => message.text.startsWith("Permission "))
      ?.text.match(/^Permission (\w+):/)?.[1]
    await agent.receive({ id: "deny", text: `/deny ${denied}` })
    await until(() => sent.some((message) => message.text.startsWith("Error:")))

    await agent.receive({ id: "slow", text: "slow task" })
    await until(() => JSON.stringify(fixture.llm.requests.at(-1)).includes("slow task"))
    await agent.receive({ id: "queued", text: "this queued message should be cancelled" })
    await agent.receive({ id: "stop", text: "/stop" })
    await until(() => sent.some((message) => message.text.includes("Task stopped.")))
    slow.resolve("Stopped model response")
    expect(JSON.stringify(fixture.llm.requests)).not.toContain("this queued message should be cancelled")

    const exitCode = process.exitCode
    const errors = sent.filter((message) => message.text.startsWith("Error:")).length
    await agent.receive({ id: "failure", text: "fail this task" })
    await until(() => sent.filter((message) => message.text.startsWith("Error:")).length > errors)
    expect(process.exitCode).toBe(exitCode)
    await agent.receive({ id: "recovered", text: "hello after a failure" })
    await until(() => sent.filter((message) => message.text === "Jarvis test reply").length === 5)

    online = false
    await agent.receive({ id: "offline", text: "hello while offline" })
    await until(async () => (await readConversation(file)).outbox.length > 0)
    await agent.close()
    agent = await createAgent(options)
    online = true
    await agent.flush()
    expect((await readConversation(file)).outbox).toHaveLength(0)
    expect((await readConversation(file)).session).toBe(first)
    await agent.receive({ id: "new", text: "/new" })
    expect((await readConversation(file)).session).toBeUndefined()
    await agent.receive({ id: "workspace", text: `/cd ${fixture.root}` })
    expect((await readConversation(file)).directory).toBe(fixture.root)
  } finally {
    slow.resolve("Stopped model response")
    await agent.close()
  }
}, 90_000)

test("WhatsApp numbers conversations per workspace across restarts and supports folder navigation", async () => {
  await using fixture = await createAcpFixture()
  await using backend = await createBackend(fixture.root)
  const client = OpenCode.make({
    baseUrl: backend.endpoint.url,
    headers: Service.headers(backend.endpoint),
    fetch: noTimeoutFetch,
  })
  const file = path.join(fixture.root, "whatsapp", "conversation.json")
  const other = path.join(fixture.root, "other workspace")
  await mkdir(other)
  await writeFile(path.join(other, "example.txt"), "test")
  await client.session.create({ title: "WhatsApp · Jarvis MK85 - 7", location: { directory: fixture.home } })
  const replies: string[] = []
  const options = {
    client,
    file,
    account: "15550000001@s.whatsapp.net",
    config: { enabled: true, generation: "test", directory: fixture.home },
    send: async (_id: string, text: string) => {
      replies.push(text)
    },
  }
  let agent = await createAgent(options)
  const receive = (text: string) => agent.receive({ id: crypto.randomUUID(), text })
  const prompt = async (text: string) => {
    const count = replies.filter((reply) => reply === "accepted").length
    await receive(text)
    await until(() => replies.filter((reply) => reply === "accepted").length > count)
    // Reopen after every prompt to prove the active session, workspace and serial counters survive restart.
    await agent.close()
    agent = await createAgent(options)
    const state = await readConversation(file)
    if (!state.session) throw new Error("Missing WhatsApp session")
    return client.session.get({ sessionID: state.session })
  }
  try {
    await receive("/pwd")
    expect(replies.at(-1)).toBe(fixture.home)
    await receive("/ls ..")
    expect(replies.at(-1)).toContain("other workspace/")
    expect(fixture.llm.requests).toHaveLength(0)

    const first = await prompt("hello")
    expect(first.title).toBe("WhatsApp · Jarvis MK85 - 8")
    expect((await prompt("same conversation")).id).toBe(first.id)
    await receive("/new")
    expect((await prompt("new conversation")).title).toBe("WhatsApp · Jarvis MK85 - 9")

    await receive("/cd ..")
    expect((await readConversation(file)).directory).toBe(fixture.root)
    await receive('/cd "other workspace"')
    expect((await readConversation(file)).directory).toBe(other)
    await receive("/ls")
    expect(replies.at(-1)).toContain("example.txt")
    await receive("/cd missing-directory")
    expect(replies.at(-1)).toContain("Could not process the message")
    expect((await readConversation(file)).directory).toBe(other)
    expect((await prompt("other project")).title).toBe("WhatsApp · Jarvis MK85 - 1")

    await receive(`/cd "${fixture.home}"`)
    expect((await prompt("back to the first workspace")).title).toBe("WhatsApp · Jarvis MK85 - 10")
    await receive("/status")
    expect(replies.at(-1)).toContain(fixture.home)
  } finally {
    await agent.close()
  }
}, 90_000)

async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 20_000
  while (!(await check())) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for a WhatsApp reply")
    await Bun.sleep(20)
  }
}
