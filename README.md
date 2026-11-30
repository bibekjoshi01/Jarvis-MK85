# Jarvis MK85

Personal terminal-only fork of [anomalyco/opencode](https://github.com/anomalyco/opencode), maintained by [bibekjoshi01](https://github.com/bibekjoshi01/opencode). Independently maintained and not affiliated with the upstream team.

## Run locally

Install the Bun version pinned in `package.json` (currently `1.4.4`), then:

```bash
bun install
bun dev .
```

Replace `.` with the project directory you want to work on. Configure your model/provider through the terminal interface.

## Build a local executable

```bash
bun run build
```

Run the resulting executable directly:

```bash
./packages/cli/dist/jarvis-mk85 .
```

Windows uses `packages/cli/dist/jarvis-mk85.exe`. Only the current machine's target is built. The build uses the local channel and includes no browser UI or upstream self-updater.

## Where to modify

- `packages/cli`: commands, configuration, service lifecycle, and executable build.
- `packages/tui`: terminal screens, keybindings, themes, and notification sounds.
- `packages/core`: agent behavior, tools, sessions, and persistence.
- `packages/ai`: model/provider integrations.
- `packages/schema`, `packages/protocol`, and `packages/server`: internal contracts and the local backend.
- `packages/client`: internal communication used by the terminal; this is not a separately distributed SDK.
- `packages/plugin`: local agent and terminal plugin support.
- `packages/plugins/figma`: optional Figma MCP connector and skills, usable from the terminal.

To make the command available from any project, create a link once after building:

```bash
mkdir -p "$HOME/.local/bin"
ln -s "$(pwd)/packages/cli/dist/jarvis-mk85" "$HOME/.local/bin/jarvis-mk85"
```

Then run `jarvis-mk85 .` from a project directory. The link continues to use the latest executable after rebuilding. Existing OpenCode-compatible configuration, credentials, and sessions are retained.

The backend and internal client remain necessary because the terminal talks to a local background service. Desktop, web apps, extensions, public websites, installers, publishing pipelines, and the standalone SDK are removed.

## Local voice on Mac

On macOS 26 or later, open `/voice` → **Start voice conversation**. Or press **Ctrl+X, then V** to toggle voice. Speak English and pause for about 1.2 seconds: Jarvis sends the transcript through the normal agent, keeps the complete response in the terminal, speaks a short prose excerpt, and listens again. **Ctrl+X, then Z** stops speech. Say “Jarvis, stop listening” while it is listening to turn voice off.

`/voice` and `/settings` let you mute spoken replies or choose **Review transcripts before sending**, where you edit the transcript and press Enter. Voice starts off each time. The status line shows when it is listening, recognizing, working, speaking, or paused. It pauses during agent work, spoken replies, dialogs, permissions, shell mode and typed drafts. Reply interruption currently uses the shortcut; speaking over Jarvis is not supported.

Recognition uses Apple's [on-device English SpeechTranscriber](https://developer.apple.com/documentation/speech/speechtranscriber) and speech uses the installed macOS Daniel voice. The first activation downloads Apple's English speech assets if needed and requests microphone permission for your terminal/Jarvis. Speech processing is local and needs no speech API key or subscription; your configured agent model's usual usage costs still apply. Transcripts become normal saved session messages; raw microphone recordings are not saved. In `tui.json`, `voice.voice` can select another installed macOS voice identifier.

The microphone belongs to the computer running the terminal client, and only one Jarvis terminal can use voice at a time. Closing the terminal releases it. The background service and WhatsApp connector do not keep the microphone listening. For an SSH-only Linux/server installation, use text or WhatsApp; this local voice engine requires a Mac terminal client.

`bun run build` embeds the signed native speech helper in the executable. Building on Mac requires Xcode command line tools with the macOS 26+ SDK; running the built executable does not need Swift tooling. Native audio regression tests use synthetic recordings without opening the microphone:

```bash
cd packages/cli
JARVIS_TEST_NATIVE_VOICE=1 bun test test/voice.test.ts
```

## WhatsApp

Jarvis can listen to your WhatsApp **Message yourself** chat using a QR-linked WhatsApp Web session through [Baileys](https://github.com/WhiskeySockets/Baileys). No WhatsApp Business API key is needed. Baileys is unofficial; model and hosting costs are separate.

In the normal local terminal interface, open `/connect` → **WhatsApp**. Its Messaging entry shows connection status. Select **Connect with QR code**, **Reconnect**, **Change workspace**, or **Remove WhatsApp**. Removal disables the connector and removes its local linked-device credentials while preserving saved conversations. The menu is available when the terminal uses its local background service.

Pairing has a three-minute window. If the QR expires or WhatsApp unlinks the device, the menu shows that pairing is required; reconnect to obtain a fresh QR. Temporary network disconnections reconnect automatically. Enlarge the terminal or reduce its font size if the complete QR cannot fit.

After building, start or restart the installed service, then link your phone:

```bash
jarvis-mk85 service restart
jarvis-mk85 whatsapp login /absolute/path/to/your/workspace
```

Scan the terminal QR from WhatsApp → Settings → Linked devices → Link a device. Send `/help` in **Message yourself**, then chat normally. Only your own self-chat is accepted; groups, other people's messages, media and old history are ignored. Replies are prefixed `[Jarvis MK85]` to prevent reply loops.

The connector uses the existing agent, MCP tools, model/provider configuration, and permissions on that machine. You can pass `--model provider/model` and `--agent build` to `whatsapp login`. Tasks run in the selected workspace. The WhatsApp conversation has its own persistent Jarvis session, which you can also open in the terminal with `jarvis-mk85 --session <id>`.

WhatsApp conversations are numbered per workspace, for example `WhatsApp · Jarvis MK85 - 1`, then `- 2`. The serial continues across service restarts. `/new` starts a fresh conversation on your next message.

In WhatsApp, use `/pwd` or `/status` to see the workspace, `/ls` to list its folders and files, and `/cd path` to change workspace. Paths can be absolute, relative, `..`, or `~`; paths containing spaces can be quoted. `/ls path` lists another folder without switching. Changing workspace starts a fresh conversation and requires the agent to be idle; use `/stop` first if it is working.

Permission requests include `/approve CODE` and `/deny CODE`; approval allows that request once. Questions show their field keys and an `/answer CODE {"field":"value"}` command. Use `/cancel CODE` to dismiss one. Shared MCP authentication or browser authorization should be completed from the terminal.

The service keeps listening after you close the terminal and reconnects after network interruptions. Pending replies are saved for reconnection. Keep the host awake and online. After a reboot, run `jarvis-mk85 service start`; automatic OS startup is not installed. Queued messages are cleared when the service stops, while agent session history remains available.

Check the connection with `jarvis-mk85 whatsapp status`. Use `jarvis-mk85 whatsapp logout` to disable the connector and remove its local WhatsApp credentials. Credentials and connector state are stored in private directories under Jarvis's existing data/config/state locations, outside the repository. Do not share those directories or the pairing QR.

## Sessions and storage

```bash
jarvis-mk85 session list                  # Current project's conversations
jarvis-mk85 session list --all            # Conversations across all projects
jarvis-mk85 session list --all --format json
jarvis-mk85 --session <session-id>         # Open a conversation
jarvis-mk85 session delete <session-id>    # Permanently delete it and its children
jarvis-mk85 debug paths                   # Show the resolved storage locations
```

`--all` follows every results page; use `--max-count N` to limit it. Internal child sessions are grouped under their parent conversation.

Default storage is `~/.local/share/jarvis/jarvis-local.db`, configuration is in `~/.config/jarvis`, state is in `~/.local/state/jarvis`, and cache is in `~/.cache/jarvis`. XDG environment overrides remain supported. The WhatsApp connector's conversation pointer and linked-device credentials live under `~/.local/share/jarvis/whatsapp`.

## Check changes

```bash
bun run check
```

Run tests from individual packages, for example `cd packages/cli && bun test`. Follow [AGENTS.md](./AGENTS.md) and the package instructions. After changing API contracts, run `bun run generate` from `packages/client`.

## License

[MIT](./LICENSE). Original copyright and license notices are retained.
