# Terminal plugin package

- This package supports plugins loaded by the local agent and terminal UI. Keep the Effect and Promise interfaces and `src/tui/` support.
- Effect domains extend the corresponding internal API client interface from `@opencode/client/effect/api`; do not redefine existing client functions.
- Add only plugin-specific capabilities beyond those client interfaces.
- The former GUI plugin SDK is intentionally removed. Do not restore Electron, Vite, or browser UI dependencies here.
- Preserve runtime module discovery and local plugin loading when changing exports.
