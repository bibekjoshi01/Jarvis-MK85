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

## Check changes

```bash
bun run check
```

Run tests from individual packages, for example `cd packages/cli && bun test`. Follow [AGENTS.md](./AGENTS.md) and the package instructions. After changing API contracts, run `bun run generate` from `packages/client`.

## License

[MIT](./LICENSE). Original copyright and license notices are retained.
