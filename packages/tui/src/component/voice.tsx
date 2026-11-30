import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { useTuiApp, useTuiLifecycle } from "../context/runtime"
import { useLocation } from "../context/location"
import { useRoute } from "../context/route"
import { usePromptRef } from "../context/prompt"
import { useData } from "../context/data"
import { useClient } from "../context/client"
import { useConfig } from "../config"
import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useToast } from "../ui/toast"
import { useTheme } from "../context/theme"
import { emptyPrompt } from "../prompt/history"
import { spokenReply, type VoiceConnection, type VoiceEvent } from "../voice"
import { errorMessage } from "../util/error"

export function createVoiceConversation() {
  const app = useTuiApp()
  const lifecycle = useTuiLifecycle()
  const route = useRoute()
  const location = useLocation()
  const prompt = usePromptRef()
  const data = useData()
  const client = useClient()
  const config = useConfig()
  const dialog = useDialog()
  const toast = useToast()
  const [enabled, setEnabled] = createSignal(false)
  const [status, setStatus] = createSignal("Off")
  const [partial, setPartial] = createSignal("")
  let connection: VoiceConnection | undefined
  let controller: AbortController | undefined
  let ready = false
  let listening = false
  let speaking = false
  let capture = ""
  let captureID = 0
  let epoch = 0
  let pending:
    | { sessionID?: string; before: Set<string>; admitting: boolean; started: number; ran: boolean }
    | undefined
  let reviewing: { key: string; before: Set<string> } | undefined
  const sessionID = () => (route.data.type === "session" ? route.data.sessionID : undefined)
  const key = () => {
    const id = sessionID()
    const scope = (id ? data.session.get(id)?.location : location.ref) ?? data.location.default()
    return JSON.stringify([route.data.type, id, scope.directory])
  }
  const voiceOutput = () => config.data.voice?.speak !== false
  const review = () => config.data.voice?.submit === "review"
  const blocked = () => {
    const id = sessionID()
    const composer = prompt.current
    if (dialog.stack.length || route.data.type === "plugin" || client.connection.status() !== "connected") return true
    if (
      !composer?.focused ||
      composer.mode !== "normal" ||
      composer.current.text ||
      composer.current.files?.length ||
      composer.current.agents?.length ||
      composer.current.skills?.length
    )
      return true
    if (
      id &&
      (data.session.status(id) === "running" ||
        data.session.permission.list(id)?.length ||
        data.session.form.list(id)?.length)
    )
      return true
    return false
  }
  const close = async () => {
    epoch++
    setEnabled(false)
    ready = false
    listening = false
    speaking = false
    pending = undefined
    reviewing = undefined
    setPartial("")
    controller?.abort()
    controller = undefined
    const old = connection
    connection = undefined
    await old?.close()
  }
  const off = async () => {
    await close()
    setStatus("Off")
  }
  const fail = (message: string) => {
    void close()
    setStatus(message)
    toast.show({ title: "Voice", message, variant: "error" })
  }
  const speak = (text: string) => {
    if (!voiceOutput()) return
    speaking = true
    listening = false
    setStatus("Speaking · Ctrl+X Z to stop")
    connection?.speak(text, config.data.voice?.voice)
  }
  const submit = async (text: string, token: number) => {
    if (!enabled() || blocked() || capture !== key()) return
    if (/^(?:(?:hey\s+)?jarvis[,\s]+)?(?:stop listening|voice off)[.!?]?$/i.test(text)) {
      await off()
      return
    }
    // Dictation uses the normal composer. Never replace a typed draft or invoke terminal commands by voice.
    const composer = prompt.current
    if (!composer || /^(?:\/|exit$|quit$|:q$)/i.test(text.trim())) return
    composer.set({ ...emptyPrompt(), text })
    if (review()) {
      reviewing = {
        key: key(),
        before: new Set(sessionID() ? data.session.message.list(sessionID()!).map((item) => item.id) : []),
      }
      setStatus("Review transcript · Enter to send")
      return
    }
    const id = sessionID()
    const turn = {
      sessionID: id,
      before: new Set(id ? data.session.message.list(id).map((item) => item.id) : []),
      admitting: true,
      started: Date.now(),
      ran: false,
    }
    pending = turn
    setStatus("Working · full response in terminal")
    const accepted = await composer.submit()
    if (epoch !== token || pending !== turn) return
    turn.admitting = false
    turn.sessionID = sessionID()
    capture = key()
    if (!accepted || !turn.sessionID) pending = undefined
  }
  const receive = (event: VoiceEvent, token: number) => {
    if (token !== epoch || !enabled()) return
    switch (event.type) {
      case "ready":
        ready = true
        break
      case "status":
        setStatus(event.message)
        break
      case "partial":
        if (event.id !== captureID || !listening) break
        setPartial(event.text)
        break
      case "listening":
        if (event.id !== captureID || !listening) break
        setStatus(review() ? "Listening · transcript for review" : "Listening · pause to send")
        break
      case "final": {
        if (event.id !== captureID) break
        const valid = listening
        listening = false
        setPartial("")
        if (valid) void submit(event.text.trim(), token).catch((error) => fail(errorMessage(error)))
        break
      }
      case "empty":
        if (event.id !== captureID) break
        listening = false
        setPartial("")
        break
      case "paused":
        // This may be an acknowledgement of a pause before speaking.
        break
      case "speaking":
        speaking = true
        setStatus("Speaking · Ctrl+X Z to stop")
        break
      case "spoken":
        speaking = false
        break
      case "error":
        fail(event.message)
        break
    }
  }
  const start = async () => {
    if (enabled()) return
    if (!app.voice) {
      fail("Local voice is available on macOS 26 or later.")
      return
    }
    setEnabled(true)
    setStatus("Preparing local English voice…")
    controller = new AbortController()
    const token = ++epoch
    try {
      const opened = await app.voice.open((event) => receive(event, token), controller.signal)
      if (token !== epoch) {
        await opened.close()
        return
      }
      connection = opened
    } catch (error) {
      if (token === epoch) fail(errorMessage(error))
    }
  }
  const interrupt = () => {
    if (!speaking) return
    speaking = false
    connection?.stop()
  }
  const tick = () => {
    if (!enabled() || !connection || !ready) return
    if (reviewing && !pending) {
      const id = sessionID()
      const messages = id ? data.session.message.list(id) : []
      if (id && messages.some((item) => item.type === "user" && !reviewing!.before.has(item.id))) {
        pending = { sessionID: id, before: reviewing.before, admitting: false, started: Date.now(), ran: false }
        reviewing = undefined
      } else if (reviewing.key !== key()) reviewing = undefined
    }
    const turn = pending
    if (turn && !turn.admitting) {
      const id = turn.sessionID
      if (!id || sessionID() !== id || capture !== key()) {
        pending = undefined
        interrupt()
      } else {
        const running = data.session.status(id) === "running"
        turn.ran ||= running
        const messages = data.session.message.list(id).filter((item) => !turn.before.has(item.id))
        const reply = messages.filter((item) => item.type === "assistant")
        const latest = reply.at(-1)
        const settled = latest?.time.completed !== undefined
        if (
          !running &&
          settled &&
          !dialog.stack.length &&
          !data.session.permission.list(id)?.length &&
          !data.session.form.list(id)?.length
        ) {
          pending = undefined
          // Only prose in the final assistant message: no hidden reasoning, tool logs, or intermediate narration.
          if (latest?.type === "assistant")
            speak(spokenReply(latest.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")))
        } else if (
          !running &&
          !reply.length &&
          !data.session.input.list(id).length &&
          Date.now() - turn.started > (turn.ran ? 1000 : 15000)
        ) {
          pending = undefined
          setStatus("Ready · check the terminal for errors")
        } else if (data.session.permission.list(id)?.length || data.session.form.list(id)?.length) {
          setStatus("Needs your answer in the terminal")
        }
      }
    }
    const wants = !pending && !speaking && !blocked()
    if (listening && (!wants || capture !== key())) {
      listening = false
      setPartial("")
      connection.pause()
    }
    if (wants && !listening) {
      capture = key()
      listening = true
      setStatus(review() ? "Listening · transcript for review" : "Listening · pause to send")
      connection.listen(++captureID)
    } else if (!wants && !pending && !speaking) {
      setStatus(reviewing ? "Review transcript · Enter to send" : "Paused · finish typing or close the dialog")
    }
    if (speaking && (!voiceOutput() || (pending === undefined && capture !== key()))) interrupt()
  }
  createEffect(() => {
    if (!enabled()) return
    const timer = setInterval(tick, 150)
    onCleanup(() => clearInterval(timer))
  })
  const removeFinalizer = lifecycle.add(close)
  onCleanup(() => {
    removeFinalizer()
    void close()
  })
  const toggle = () => (enabled() ? void off() : void start())
  const menu = () =>
    dialog.replace(() => (
      <DialogSelect
        title="Jarvis voice · local English"
        options={[
          {
            title: enabled() ? "Turn voice off" : "Start voice conversation",
            value: "toggle",
            onSelect: () => {
              dialog.clear()
              toggle()
            },
          },
          {
            title: voiceOutput() ? "Mute spoken replies" : "Enable spoken replies",
            value: "speak",
            onSelect: () => {
              void config
                .update((draft) => {
                  draft.voice = { ...draft.voice, speak: !voiceOutput() }
                })
                .catch(toast.error)
            },
          },
          {
            title: review() ? "Send speech automatically after a pause" : "Review transcripts before sending",
            value: "review",
            onSelect: () => {
              void config
                .update((draft) => {
                  draft.voice = { ...draft.voice, submit: review() ? "auto" : "review" }
                })
                .catch(toast.error)
            },
          },
          {
            title: "Stop speaking",
            value: "stop",
            onSelect: () => {
              interrupt()
              dialog.clear()
            },
          },
        ]}
        footer={
          <box gap={1}>
            <text>{status()}</text>
            <text>Ctrl+X V toggles voice · Ctrl+X Z stops speech.</text>
            <text>Speech stays on this Mac. Transcripts go to your configured agent model.</text>
            <text>Microphone pauses during replies, work, dialogs and typed drafts.</text>
          </box>
        }
      />
    ))
  return { enabled, status, partial, toggle, interrupt, menu }
}

export function VoiceStatus(props: { voice: ReturnType<typeof createVoiceConversation> }) {
  const theme = useTheme()
  return (
    <Show when={props.voice.enabled()}>
      <box paddingLeft={2} paddingRight={2} flexShrink={0}>
        <text fg={theme.text.muted} wrapMode="word">
          Voice · {props.voice.status()}
        </text>
        <Show when={props.voice.partial()}>
          <text fg={theme.text.base} maxHeight={2} wrapMode="word">
            {props.voice.partial()}
          </text>
        </Show>
      </box>
    </Show>
  )
}
