# OpenCode (personal fork)

Personal development fork maintained by [bibekjoshi01](https://github.com/bibekjoshi01/opencode), based on [anomalyco/opencode](https://github.com/anomalyco/opencode). This fork is independently maintained and is not affiliated with the OpenCode team.

## Local development

Use the Bun version specified in [`package.json`](./package.json), currently `1.4.4` (compatible newer versions in the same major release are also accepted by the build scripts).

```bash
bun install
bun dev .
```

`bun dev` runs this checkout's CLI and terminal interface. Pass another project directory instead of `.` when needed.

To test the terminal interface against an already installed OpenCode background service and its live sessions:

```bash
bun run dev:live .
```

For web development, run the backend and frontend in separate terminals:

```bash
# Terminal 1
bun dev serve --port 4096

# Terminal 2
bun run dev:web
```

The desktop app runs with `bun run dev:desktop`.

## Where to make changes

- `packages/core`: agent behavior, tools, sessions, and persistence.
- `packages/cli`: CLI entrypoint and service lifecycle.
- `packages/tui`: terminal interface.
- `packages/app`: web interface shared with the desktop app.
- `packages/desktop`: Electron desktop application.
- `packages/schema`, `packages/protocol`, and `packages/server`: contracts and backend API.
- `packages/client`: generated TypeScript clients.
- `packages/plugin` and `packages/plugins`: plugin API and integrations.
- `specs/v2`: architecture notes.

## Checking changes

Follow [`AGENTS.md`](./AGENTS.md) and the instructions in the package you change. Run the full lint and type checks from the repository root:

```bash
bun run check
```

Run tests from individual packages, not the repository root. For example:

```bash
cd packages/core
bun run test
bun typecheck
```

After changing the public Protocol or Server API, run `bun run generate` from `packages/client`. Do not edit generated client files directly.

## License

[MIT](./LICENSE). Original copyright and license notices are retained.
