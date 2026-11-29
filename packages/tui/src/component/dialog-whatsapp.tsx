import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DIALOG_INSET, dialogWidth, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogPrompt } from "../ui/dialog-prompt"
import { DialogSelect } from "../ui/dialog-select"
import { errorMessage } from "../util/error"
import type { WhatsAppControl, WhatsAppState } from "../whatsapp"

const labels: Record<WhatsAppState["status"], string> = {
  disabled: "Not connected",
  stopped: "Service stopped",
  connecting: "Connecting…",
  qr: "Scan QR code",
  connected: "Connected",
  reconnecting: "Reconnecting…",
  "logged-out": "Pairing required",
  expired: "Pairing expired",
  error: "Needs attention",
}

export const whatsAppLabel = (state?: WhatsAppState) => (state ? labels[state.status] : "Checking connection…")

export function useWhatsAppState(control: WhatsAppControl) {
  const [state, setState] = createSignal<WhatsAppState>()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = async () => {
    try {
      const next = await control.status(controller.signal)
      if (!controller.signal.aborted) setState(next)
    } catch (error) {
      if (!controller.signal.aborted) setState({ status: "error", error: errorMessage(error) })
    }
  }
  const poll = async () => {
    await refresh()
    if (!controller.signal.aborted)
      timer = setTimeout(() => {
        void poll()
      }, 1000)
  }
  onMount(() => {
    void poll()
  })
  onCleanup(() => {
    controller.abort()
    clearTimeout(timer)
  })
  return { state, refresh }
}

export function DialogWhatsApp(props: { control: WhatsAppControl; directory: string; setup?: string }) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const { state, refresh } = useWhatsAppState(props.control)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [confirmRemove, setConfirmRemove] = createSignal(false)
  const directory = () => state()?.directory ?? props.directory
  const operation = async (action: "connect" | "remove", workspace = directory()) => {
    if (busy()) return
    setBusy(true)
    setError(undefined)
    try {
      if (action === "connect") await props.control.connect(workspace)
      else await props.control.remove()
      setConfirmRemove(false)
      await refresh()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  const workspace = () =>
    dialog.replace(() => (
      <DialogPrompt
        title="WhatsApp workspace"
        value={directory()}
        placeholder="Full path to the workspace folder"
        description={() => (
          <text fg={theme.text.muted}>Changing workspace starts a fresh conversation and reconnects WhatsApp.</text>
        )}
        onConfirm={(value) => {
          dialog.replace(() => <DialogWhatsApp control={props.control} directory={value} setup={value} />)
        }}
        onCancel={() => dialog.replace(() => <DialogWhatsApp control={props.control} directory={directory()} />)}
      />
    ))
  onMount(() => {
    if (props.setup) void operation("connect", props.setup)
  })

  return (
    <Show
      when={state()?.status === "qr" && state()?.qr}
      fallback={
        <DialogSelect
          title={`WhatsApp · ${whatsAppLabel(state())}`}
          locked={busy()}
          preserveSelection
          onMove={() => setConfirmRemove(false)}
          options={[
            {
              title: busy()
                ? "Updating connection…"
                : state()?.status === "connected"
                  ? "Reconnect"
                  : "Connect with QR code",
              value: "connect",
              onSelect: () => {
                void operation("connect")
              },
            },
            { title: "Change workspace", value: "workspace", onSelect: workspace },
            ...(state()?.status !== "disabled"
              ? [
                  {
                    title: confirmRemove() ? "Press enter again to remove WhatsApp" : "Remove WhatsApp",
                    value: "remove",
                    onSelect: () => {
                      if (!confirmRemove()) {
                        setConfirmRemove(true)
                        return
                      }
                      void operation("remove")
                    },
                  },
                ]
              : []),
          ]}
          footer={
            <box gap={1}>
              <text fg={theme.text.muted}>Workspace: {directory()}</text>
              <Show when={error() ?? state()?.error}>
                {(message) => <text fg={theme.text.feedback.error.base}>{message()}</text>}
              </Show>
              <text fg={theme.text.muted}>
                Use Message yourself to chat. Removing WhatsApp keeps saved conversations.
              </text>
            </box>
          }
        />
      }
    >
      {
        <PairingQR
          rows={state()?.qr ?? []}
          busy={busy()}
          error={error()}
          refresh={() => {
            void operation("connect")
          }}
          cancel={() => {
            void operation("remove")
          }}
        />
      }
    </Show>
  )
}

function PairingQR(props: {
  rows: readonly string[]
  busy: boolean
  error?: string
  refresh: () => void
  cancel: () => void
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  const columns = () => props.rows[0]?.length ?? 0
  const size = () => (columns() + 2 * DIALOG_INSET > dialogWidth("large") ? "xlarge" : "large")
  const fits = () =>
    Math.min(dimensions().width - 2, dialogWidth(size())) - 2 * DIALOG_INSET >= columns() &&
    dimensions().height >= props.rows.length + 12
  createEffect(() => dialog.setSize(size()))
  onMount(() => dialog.setCentered(true))
  onCleanup(() => {
    if (dialog.stack.length) dialog.setCentered(false)
  })
  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      {
        bind: "r",
        title: "Refresh WhatsApp QR",
        group: "WhatsApp",
        run: () => {
          if (!props.busy) props.refresh()
        },
      },
      {
        bind: "ctrl+d",
        title: "Cancel WhatsApp setup",
        group: "WhatsApp",
        run: () => {
          if (!props.busy) props.cancel()
        },
      },
    ],
  }))
  return (
    <DialogLayout header={<DialogHeader title="Connect WhatsApp" />}>
      <box gap={1}>
        <text fg={theme.text.muted}>On your phone: WhatsApp → Settings → Linked devices → Link a device.</text>
        <Show
          when={fits()}
          fallback={
            <text fg={theme.text.feedback.warning.base}>
              Enlarge the terminal to at least {columns() + 8} columns × {props.rows.length + 12} rows to show the
              complete QR.
            </text>
          }
        >
          {/* QR ink needs fixed black/white contrast, independently of the selected UI theme. */}
          <box alignSelf="center" backgroundColor="#ffffff" width={columns()} height={props.rows.length} flexShrink={0}>
            <text fg="#000000" wrapMode="none">
              {props.rows.join("\n")}
            </text>
          </box>
        </Show>
        <text fg={theme.text.muted}>r refresh QR · ctrl+d cancel setup · esc close</text>
        <Show when={props.error}>{(message) => <text fg={theme.text.feedback.error.base}>{message()}</text>}</Show>
      </box>
    </DialogLayout>
  )
}
