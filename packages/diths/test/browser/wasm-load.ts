// A .wasm URL that serves something else (a 404 page, a dev server's index.html fallback) must
// fail as a DithError that says where to look, and a later init() must be free to try again.
import { expect, test } from "vite-plus/test";
import { DithError, init } from "../../dist/index.js";

test("init({ wasm }) with a URL that is not a .wasm file", async () => {
  const err = await init({ wasm: "/no-such-module.wasm" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(DithError);
  const e = err as DithError;
  expect(e.code).toBe("RUNTIME_ERROR");
  expect(e.message).toContain("/no-such-module.wasm");
  expect(e.cause).toBeDefined();
  expect(e.suggestion).toMatch(/optimizeDeps/);
  expect(e.suggestion).toMatch(/application\/wasm/);
});

test("a malformed wasm URL string", async () => {
  const err = await init({ wasm: "http://" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(DithError);
  expect((err as DithError).message).toMatch(/invalid argument 'wasm'/);
});
