import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { generate, version } from "diths";

const cwd = mkdtempSync(resolve(tmpdir(), "diths-"));
const binary = resolve(import.meta.dir, "../dist", process.platform === "win32" ? "diths.exe" : "diths");
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(...args: string[]) {
  const { stdout, stderr, exitCode } = Bun.spawnSync([binary, ...args], { cwd });
  return { stdout: stdout.toString().trim(), stderr: stderr.toString().trim(), exitCode };
}

test("standalone CLI exposes the library version and catalogs", () => {
  expect(run("--version").stdout).toBe(version);
  expect(JSON.parse(run("list", "presets", "--json").stdout)).toContainEqual(expect.objectContaining({ id: "gameboy" }));
});

test("AOT output matches TypeScript, including lazy-loaded codecs", async () => {
  const image = await generate("sphere", { width: 48, height: 36, preset: "risograph" });
  expect(run("generate", "sphere", "-p", "risograph", "--width", "48", "--height", "36", "-o", "orb.png").exitCode).toBe(0);
  expect(await image.toPNG()).toEqual(await Bun.file(resolve(cwd, "orb.png")).bytes());
  expect(run("apply", "orb.png", "-a", "atkinson", "-o", "print.webp").exitCode).toBe(0);
  expect(JSON.parse(run("inspect", "print.webp").stdout)).toMatchObject({ width: 48, height: 36 });
  expect(JSON.parse(run("diff", "orb.png", "orb.png").stdout).changedPixels).toBe(0);
});

test("animation and comparison work outside the checkout", async () => {
  expect(run("animate", "waves", "--width", "32", "--height", "32", "--frames", "3", "-o", "loop.gif").exitCode).toBe(0);
  expect(await Bun.file(resolve(cwd, "loop.gif")).slice(0, 6).text()).toBe("GIF89a");
  expect(run("compare", "--presets", "gameboy,mac-classic", "-o", "sheet.png").exitCode).toBe(0);
});

test("invalid flags and formats fail without writing output", async () => {
  expect(run("generate", "sphere", "--frames", "3", "-o", "bad.png").stderr).toContain("--frames");
  expect(run("generate", "sphere", "--width", "oops", "-o", "bad.png").exitCode).not.toBe(0);
  expect(run("animate", "sphere", "-o", "bad.png").exitCode).not.toBe(0);
  expect(await Bun.file(resolve(cwd, "bad.png")).exists()).toBe(false);
});
