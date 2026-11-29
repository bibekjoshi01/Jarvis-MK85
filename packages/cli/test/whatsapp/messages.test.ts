import { describe, expect, test } from "bun:test"
import type { WAMessage } from "@whiskeysockets/baileys"
import { chunks, incoming, PREFIX } from "../../src/whatsapp/messages"

const account = { id: "15550000001:4@s.whatsapp.net", lid: "123456:4@lid" }
const now = Date.now()
const message = (input: Partial<WAMessage> = {}): WAMessage => ({
  key: { id: "message-1", fromMe: true, remoteJid: "15550000001@s.whatsapp.net" },
  messageTimestamp: Math.floor(now / 1000),
  message: { conversation: "hello" },
  ...input,
})
const accept = (input: WAMessage) => incoming(input, account, now - 10_000, new Set())

describe("WhatsApp admission", () => {
  test("accepts only the owner's self-chat, including LID addresses", () => {
    expect(accept(message())?.text).toBe("hello")
    expect(accept(message({ key: { id: "lid", fromMe: true, remoteJid: "123456@lid" } }))?.id).toBe("lid")
    for (const key of [
      { id: "other", fromMe: false, remoteJid: "15550000001@s.whatsapp.net" },
      { id: "outgoing", fromMe: true, remoteJid: "15550000002@s.whatsapp.net" },
      { id: "group", fromMe: true, remoteJid: "123456@g.us" },
      { id: "status", fromMe: true, remoteJid: "status@broadcast" },
    ])
      expect(accept(message({ key }))).toBeUndefined()
  })

  test("rejects replayed history, duplicate deliveries and its own replies", () => {
    expect(accept(message({ messageTimestamp: Math.floor(now / 1000) - 60 }))).toBeUndefined()
    expect(incoming(message(), account, now - 10_000, new Set(["message-1"]))).toBeUndefined()
    expect(accept(message({ message: { conversation: PREFIX + "Reply" } }))).toBeUndefined()
    expect(accept(message({ message: { imageMessage: { caption: "run this" } } }))).toBeUndefined()
    expect(accept(message({ message: { protocolMessage: { type: 14 } } }))).toBeUndefined()
  })

  test("accepts long text messages and wrapped disappearing messages", () => {
    expect(accept(message({ message: { extendedTextMessage: { text: "follow up" } } }))?.text).toBe("follow up")
    expect(accept(message({ message: { ephemeralMessage: { message: { conversation: "private" } } } }))?.text).toBe(
      "private",
    )
  })
})

test("long replies keep all text and split emoji safely", () => {
  const value = "a".repeat(3499) + "😀" + "b".repeat(4000)
  const result = chunks(value)
  expect(result.join("")).toBe(value)
  expect(result.every((text) => text.length <= 3500)).toBe(true)
  expect(chunks("  ")).toEqual([])
})
