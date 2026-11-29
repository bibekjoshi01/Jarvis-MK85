import { jidNormalizedUser, normalizeMessageContent, type WAMessage } from "@whiskeysockets/baileys"

export const PREFIX = "[Jarvis MK85]\n"
export const MAX_MESSAGE = 16_000

/** Only messages sent by the linked account to its own self-chat can control this machine. */
export function incoming(
  message: WAMessage,
  account: { id: string; lid?: string },
  since: number,
  processed: ReadonlySet<string>,
) {
  const key = message.key
  if (!key.fromMe || !key.id || !key.remoteJid || processed.has(key.id)) return
  const peers = new Set([jidNormalizedUser(account.id), jidNormalizedUser(account.lid)])
  if (!peers.has(jidNormalizedUser(key.remoteJid))) return
  const timestamp = Number(message.messageTimestamp ?? 0) * 1000
  if (!Number.isFinite(timestamp) || timestamp < since) return
  const content = normalizeMessageContent(message.message)
  // Media, edits, reactions and protocol notifications never become agent instructions.
  const text = content?.conversation ?? content?.extendedTextMessage?.text
  if (!text?.trim() || text.startsWith(PREFIX)) return
  return { id: key.id, jid: key.remoteJid, text: text.trim() }
}

export function chunks(text: string, limit = 3500) {
  const result: string[] = []
  let rest = text.trim()
  while (rest) {
    if (rest.length <= limit) {
      result.push(rest)
      break
    }
    const newline = rest.lastIndexOf("\n", limit)
    let end = newline > limit / 2 ? newline : limit
    // Keep UTF-16 surrogate pairs together when splitting emoji.
    if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--
    result.push(rest.slice(0, end))
    rest = rest.slice(end).trimStart()
  }
  return result
}
