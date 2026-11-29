# Terminal development

This is Jarvis MK85, a personal, terminal-only coding agent based on OpenCode. Keep the CLI and TUI; do not reintroduce desktop apps, browser interfaces, public hosting, installers, release publishing, or a standalone SDK.

## Architecture

- `packages/cli` owns commands, local service lifecycle, and the native executable build.
- `packages/tui` owns the terminal interface and its terminal plugins.
- `packages/core` owns agent behavior, tools, sessions, and persistence.
- `packages/schema` and `packages/protocol` define shared contracts; `packages/server` composes the local backend.
- `packages/client` is the internal client the terminal uses to communicate with that backend. It is required even though this fork does not ship a public SDK.
- `packages/ai` owns model/provider integrations. Keep provider authentication and terminal plugin support.
- Runtime dependencies flow from Schema to Core and Protocol, then from Core and Protocol to Server. Client may depend on Schema and Protocol, never Core or Server.
- After changing the public Protocol or Server API, run `bun run generate` from `packages/client`. Never edit generated client files directly.

## Development

- Use the Bun version pinned in `package.json` and install with `bun install`.
- Run the source CLI/TUI with `bun dev .`; pass another directory to open that project.
- Build the current machine's executable with `bun run build`. Builds use the local channel and do not fetch an upstream CLI.
- Use `bun run dev:live` only to attach a development TUI to an already running installed background service.
- The branch is `dev`. Use short branch names with hyphens and conventional commit messages such as `fix(tui): correct scrolling`.

## Style

- Prefer `const`, inference, early returns, and small changes to existing code.
- Validate unknown values at their owning boundary; do not repeat validation of typed internal values.
- Do not add speculative abstractions, defensive retries, or single-use wrappers.
- Avoid `any`, import aliases, star imports, and type-position `import(...)` references.
- Use Bun APIs where appropriate. In Effect generators, bind services to variables before calling methods.
- Use semantic theme tokens in the TUI. Preserve the reusable Experiments framework even when its registry is empty.
- Keep filesystem state, permissions, tools, and model resolution scoped to the appropriate Location.
- Preserve durable session events, execution recovery, and inbox ordering when changing session behavior.

## Verification

- Run `bun run check` from the root for lint and type checks.
- Run focused `bun typecheck` from a package; do not invoke `tsc` directly.
- Run tests from the affected package, never from the repository root.
- For TUI renderer tests, drive the real component with explicit terminal dimensions and wait for observable frames. Use package fixtures and clean up renderers, timers, and temporary files.
- Test real behavior and avoid mocks. Do not add tests that merely assert removed files or features are absent.
- Keep runtime dependencies, lockfiles, license notices, and package-specific `AGENTS.md` guidance consistent with changes.
