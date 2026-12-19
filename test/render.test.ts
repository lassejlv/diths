import { describe, expect, test } from "vitest";
import { dither, generate, type Generator } from "../dist/index.js";
import { cases, input, sha256 } from "./fixtures.ts";

describe("frozen output hashes", () => {
  for (const c of cases) {
    test(c.id, async () => {
      const out = c.generate ? await generate(c.generate as Generator, c.options) : await dither(input(c.input!), c.options);
      const bytes = c.format === "svg" ? await out.toSVG() : c.format === "gif" ? await out.toGIF() : await out.toPNG();
      expect(await sha256(bytes), c.id).toBe(c.sha256);
    });
  }
});

test("replaying result.recipe reproduces the pixels", async () => {
  const first = await dither(input("png"), { preset: "manga", inkLines: 0.3 });
  const again = await dither(input("png"), { recipe: first.recipe });
  const fromJson = await dither(input("png"), { recipe: JSON.stringify(first.recipe) });
  expect(await sha256(await again.toPNG())).toBe(await sha256(await first.toPNG()));
  expect(await sha256(await fromJson.toPNG())).toBe(await sha256(await first.toPNG()));
});
