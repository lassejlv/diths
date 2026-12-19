import { DithError, version, type Recipe } from "diths";
import { GENERATORS } from "../../diths/src/generated.ts";
import { runAnimation, runDiff } from "./animation.ts";
import { prepareShape } from "./assets.ts";
import { help, invalid, parse } from "./flags.ts";
import { capabilities, catalog, presetCommand, resolveOptions, savePreset } from "./presets.ts";
import { batch, compareImages, inspectImage, preview, still } from "./render.ts";
import { update } from "./update.ts";

const args = Bun.argv.slice(2);
const json = args.includes("--json");
const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));

async function main() {
  const [command, ...rest] = args.filter(arg => arg !== "--json");
  if (!command || command === "-h" || command === "--help") return console.log(help());
  if (command === "help") return console.log(help(rest[0]));
  if (command === "-V" || command === "-v" || command === "--version") return console.log(version);
  if (rest.includes("--help") || rest.includes("-h")) return console.log(help(command));
  const { inputs, flags, options } = await parse(command, rest);
  flags.json = json;
  const [first] = inputs;
  if (["generate", "apply", "inspect", "list"].includes(command) && inputs.length !== 1) invalid(`${command} expects one input`);
  if (["compare", "preview"].includes(command) && (inputs.length > 1 || (first && flags.pattern))) invalid("Specify one image or --pattern");
  if (["update", "capabilities"].includes(command) && inputs.length) invalid(`${command} takes no positional arguments`);
  if (flags.recipe === "-" && inputs.includes("-")) invalid("Cannot read both the recipe and the image from stdin");
  if (json && flags.output === "-") invalid("Use a file for output with --json");
  switch (command) {
    case "capabilities": return print(await capabilities());
    case "update": return print(await update(flags));
    case "list": {
      const items = await catalog(first, flags);
      if (json) return print(items);
      return console.log(items.map(item => `${item.id.padEnd(24)}${item.description}`).join("\n"));
    }
    case "preset": return print(await presetCommand(inputs, flags, options));
    case "inspect": return print(await inspectImage(first, flags));
  }

  const pattern = flags.pattern ?? (command === "animate" ? (GENERATORS.includes(first) ? first : undefined) : undefined);
  await resolveOptions(flags, options, command === "generate" || !!pattern || (!first && command !== "diff"));
  switch (command) {
    case "apply":
    case "generate": {
      const report = await still(first, command === "generate", flags, options);
      if (json) print(report);
      return;
    }
    case "preview": {
      const report = await preview(first, flags, options);
      if (json) print(report);
      return;
    }
    case "compare": {
      const report = await compareImages(first, flags, options);
      if (json) print(report);
      else if (!flags.view && flags.output !== "-") console.log(`${report.dry_run ? "Planned" : "Rendered"} ${report.variants.length} variants`);
      return;
    }
    case "batch": {
      const result = await batch(inputs, flags, options);
      if (result.failed) process.exitCode = 1;
      if (json) return print(result);
      for (const item of result.items) if (item.error) console.error(`${item.input}: ${item.error}`);
      return console.log(`${result.succeeded} succeeded, ${result.failed} failed`);
    }
    case "animate":
    case "diff": {
      if (command === "animate") {
        if (pattern === "inflate") {
          options.canvasWidth ??= options.width ?? 480;
          options.canvasHeight ??= options.height ?? 360;
          delete options.width;
          delete options.height;
        }
        await prepareShape(pattern ?? "", flags, options);
      }
      const { summary, ...report } = command === "animate" ? await runAnimation(inputs, flags, options) : await runDiff(inputs, flags);
      if (flags.savePreset && !flags.dryRun && report.recipe) {
        report.saved_preset_path = (await savePreset(flags.savePreset, report.recipe as Recipe, flags)).path;
        if (!flags.emitRecipe) delete report.recipe;
      }
      if (json) print(report);
      else if (summary && flags.output !== "-") console.log(summary);
    }
  }
}

try {
  await main();
} catch (error) {
  const failure = error instanceof DithError ? error : new DithError("RUNTIME_ERROR", (error as Error).message, "Check input and output paths and permissions.");
  if (json) console.error(JSON.stringify(failure.toJSON()));
  else console.error(`error [${failure.code}]: ${failure.message}\nhint: ${failure.suggestion}`);
  process.exitCode = failure.code === "RUNTIME_ERROR" ? 1 : 2;
}
