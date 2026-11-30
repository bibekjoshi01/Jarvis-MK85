import path from "node:path"
import { mkdir } from "node:fs/promises"

export async function buildVoice() {
  if (process.platform !== "darwin") return
  const root = path.resolve(import.meta.dirname, "..")
  const dir = path.join(root, ".cache", "voice")
  await mkdir(dir, { recursive: true })
  const binary = path.join(dir, "jarvis-voice")
  const result = Bun.spawn(
    [
      "xcrun",
      "swiftc",
      "-parse-as-library",
      "-swift-version",
      "5",
      "-O",
      "-module-cache-path",
      path.join(dir, "modules"),
      "-target",
      `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx26.0`,
      "-Xlinker",
      "-sectcreate",
      "-Xlinker",
      "__TEXT",
      "-Xlinker",
      "__info_plist",
      "-Xlinker",
      path.join(root, "native/voice/Info.plist"),
      path.join(root, "native/voice/main.swift"),
      "-o",
      binary,
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [code, error] = await Promise.all([result.exited, new Response(result.stderr).text()])
  if (code !== 0)
    throw new Error(`Cannot build local Mac voice helper. Install current Xcode command line tools.\n${error}`)
  const signed = Bun.spawn(
    ["/usr/bin/codesign", "--force", "--sign", "-", "--identifier", "local.jarvis-mk85.voice", binary],
    { stdout: "ignore", stderr: "pipe" },
  )
  const [signedCode, signedError] = await Promise.all([signed.exited, new Response(signed.stderr).text()])
  if (signedCode !== 0) throw new Error(signedError)
  return binary
}
