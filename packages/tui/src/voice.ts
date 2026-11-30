export type VoiceEvent =
  | { type: "status"; message: string }
  | { type: "partial" | "final"; text: string; id: number }
  | { type: "error"; message: string }
  | { type: "listening" | "empty"; id: number }
  | { type: "ready" | "paused" | "speaking" | "spoken" }

export type VoiceConnection = {
  listen(id: number): void
  pause(): void
  speak(text: string, voice?: string): void
  stop(): void
  close(): Promise<void>
}

/** Audio lives on the terminal's machine, independently of the agent server. */
export type VoiceControl = {
  open(event: (event: VoiceEvent) => void, signal: AbortSignal): Promise<VoiceConnection>
}

/** Read prose, leave code and long output in the transcript. No extra model request. */
export function spokenReply(text: string) {
  const prose = text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/^\s*\|.*$/gm, " ")
    .replace(/[`*_#>]/g, "")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()
  if (!prose) return "The result is ready in the terminal."
  if (prose.length <= 800) return prose
  const excerpt = prose.slice(0, 720)
  const boundary = Math.max(excerpt.lastIndexOf(". "), excerpt.lastIndexOf("? "), excerpt.lastIndexOf("! "))
  return `${boundary > 200 ? excerpt.slice(0, boundary + 1) : excerpt.slice(0, excerpt.lastIndexOf(" ")) + "."} The full details are in the terminal.`
}
