/** `dith list` (crates/dith-cli/src/commands/list.rs): one catalog section, filtered by --tag and --category. */

import {
  ALGORITHMS,
  GENERATORS,
  listPresets,
  OUTPUT_FORMATS,
  PALETTE_CATALOG,
  presetSummaryRecord,
  RECIPE_FLOATS,
  toJson,
} from "diths/core";
import type { Matches } from "../args/parse.ts";
import { writeOut } from "../io.ts";
import { presetFiles } from "../store.ts";

/** str::to_ascii_lowercase. */
export const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** `{:<width}`: pad with spaces to `width` characters. */
const pad = (s: string, width: number) => s + " ".repeat(Math.max(width - Array.from(s).length, 0));

export function handleList(m: Matches): void {
  const tag = m.has("tag") ? asciiLower(m.get<string>("tag")!) : undefined;
  const category = m.has("category") ? asciiLower(m.get<string>("category")!) : undefined;
  const print = (items: unknown, lines: () => string[], floats = {}) =>
    writeOut(
      m.json
        ? toJson(items, floats) + "\n"
        : lines()
            .map((line) => line + "\n")
            .join(""),
    );

  switch (m.get<string>("kind")) {
    case "algorithms": {
      const items = ALGORITHMS.filter((a) => category === undefined || asciiLower(a.category).includes(category)).filter(
        (a) =>
          tag === undefined ||
          asciiLower(a.description).includes(tag) ||
          asciiLower(a.best_for).includes(tag) ||
          asciiLower(a.category).includes(tag),
      );
      return print(items, () => items.map((a) => `${pad(a.id, 20)} [${pad(a.category, 15)}]  ${a.description} — Best for: ${a.best_for}`));
    }
    case "palettes": {
      const items = PALETTE_CATALOG.filter((p) => category === undefined || asciiLower(p.category).includes(category)).filter(
        (p) => tag === undefined || p.tags.some((t) => asciiLower(t).includes(tag)) || p.id.includes(tag),
      );
      return print(items, () =>
        items.map((p) => `${pad(p.id, 18)} [${pad(p.category, 10)}] (${p.colors.length} colors)  ${p.description}`),
      );
    }
    case "presets": {
      const items = listPresets(presetFiles()).filter((p) => tag === undefined || p.tags.some((t) => asciiLower(t).includes(tag)));
      return print(
        items.map(presetSummaryRecord),
        () => items.map((p) => `${pad(p.id, 18)} [${pad(p.source, 7)}] [algo: ${pad(p.algorithm, 16)}]  ${p.description}`),
        RECIPE_FLOATS,
      );
    }
    case "generators":
      return print(GENERATORS, () => GENERATORS.map((g) => `${pad(g.id, 18)} ${g.description} — Best for: ${g.best_for}`));
    default:
      return print(OUTPUT_FORMATS, () => OUTPUT_FORMATS.map((f) => `${pad(f.id, 10)} ${f.description}`));
  }
}
