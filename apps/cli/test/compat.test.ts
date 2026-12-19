import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cwd = mkdtempSync(join(tmpdir(), "dith-compat-"));
const binary = resolve(import.meta.dir, "../dist", process.platform === "win32" ? "diths.exe" : "diths");
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function json(args: string[], expectedExit = 0) {
  const proc = Bun.spawnSync([binary, ...args, "--json"], { cwd, env: { ...process.env, DITH_PRESETS_DIR: "" } });
  expect(proc.exitCode, proc.stderr.toString()).toBe(expectedExit);
  return JSON.parse((expectedExit === 2 ? proc.stderr : proc.stdout).toString());
}

test("the risograph PNG matches the original dith binary", async () => {
  const args = ["generate", "sphere", "-P", "risograph", "--canvas-width", "96", "--canvas-height", "80", "-o", "orb.png"];
  const report = json([...args, "--preview", "--emit-recipe"]);
  expect(report).toMatchObject({ status: "ok", algorithm: "stucki", output_dimensions: [96, 80], palette_name: "risograph-blue" });
  expect(report.preview_braille.length).toBeGreaterThan(10);
  expect(report.recipe.preprocess.auto_levels).toBe(false);
  expect(json([...args, "--no-clobber"], 2).code).toBe("OUTPUT_EXISTS");
  const bytes = await Bun.file(join(cwd, "orb.png")).bytes();
  expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe("a9f6422f683693fd8f5c97c888a0fad77b3fd0f6600a800a0f4e77fda00645d8");
});

test("preset save, discovery, dry-run overrides and deletion", async () => {
  json(["preset", "save", "paper", "-a", "atkinson", "-p", "bw", "--tags", "print"]);
  expect(json(["list", "presets", "--tag", "print"])).toContainEqual(expect.objectContaining({ id: "paper", source: "project" }));
  const plan = json(["generate", "waves", "-P", "paper", "-p", "gameboy", "-o", "dry.png", "--dry-run", "--bias", "-0.1"]);
  expect(plan).toMatchObject({ dry_run: true, bytes_written: 0, algorithm: "atkinson", palette_name: "gameboy" });
  expect(await Bun.file(join(cwd, "dry.png")).exists()).toBe(false);
  expect(json(["compare", "--pattern", "waves", "--presets", "paper,manga", "--dry-run"]).variants[0].label).toBe("paper");
  json(["preset", "delete", "paper"]);
  expect(json(["preset", "show", "paper"], 2).code).toBe("UNKNOWN_PRESET");
});

test("structured errors, partial batch failure and inline terminal payloads", () => {
  const error = json(["generate", "sphere", "-p", "not-a-palette", "-f", "ascii"], 2);
  expect(error.code).toBe("UNKNOWN_PALETTE");
  expect(error.valid_values).toContain("bw");
  expect(json(["batch", "missing.png", "--out-dir", "out"], 1)).toMatchObject({ status: "partial_failure", failed: 1 });
  expect(json(["preview", "--pattern", "sphere", "--inline", "--cols", "36", "--width", "32", "--height", "32"]).preview_payload).toStartWith("\x1b_Ga=T,f=100,t=d,q=2,c=36,");
});

test("SVG ink and nonuniform frame timing survive animation and diff", async () => {
  await Bun.write(join(cwd, "mark.svg"), '<svg viewBox="0 0 32 32"><rect width="10" height="10" fill="black"/></svg>');
  await Bun.write(join(cwd, "open.svg"), '<svg viewBox="0 0 32 32"><rect width="10" height="10" fill="white"/></svg>');
  await Bun.write(join(cwd, "times.json"), "[140,60]");
  const report = json(["animate", "sphere", "--cycles", "0", "--width", "32", "--height", "32", "--frames", "2",
    "--overlay-frames", "mark.svg,open.svg", "--timings", "times.json", "-o", "loop.apng"]);
  expect(report.total_duration_ms).toBe(200);
  expect(report.frames[1].changed_pixels).toBe(100);
  expect(json(["diff", "--frames", "loop.apng"]).union.changed_pixels).toBe(100);
});
