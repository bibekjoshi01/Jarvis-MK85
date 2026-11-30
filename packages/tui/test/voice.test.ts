import { expect, test } from "bun:test"
import { spokenReply } from "../src/voice"

test("speech reads prose without code, image data, URLs or table rows", () => {
  const text =
    "Done. See [the file](/tmp/test.ts).\n```ts\nconst secret = 123\n```\n| file | count |\n![image](data:abc)\n**Ready**."
  expect(spokenReply(text)).toBe("Done. See the file. Ready.")
  expect(spokenReply("```sh\nls -la\n``` ")).toBe("The result is ready in the terminal.")
})

test("long spoken replies end at a sentence and point to full terminal details", () => {
  const result = spokenReply("This is a complete sentence. ".repeat(60))
  expect(result.length).toBeLessThan(800)
  expect(result).toEndWith("sentence. The full details are in the terminal.")
})
