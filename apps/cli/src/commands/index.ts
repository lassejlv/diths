/** Command dispatch (cli.rs `dispatch`): one handler per subcommand, given the parsed matches. */

import type { Matches } from "../args/parse.ts";
import { handleAnimate } from "./animate.ts";
import { handleApply } from "./apply.ts";
import { handleBatch } from "./batch.ts";
import { handleCapabilities } from "./capabilities.ts";
import { handleCompare } from "./compare.ts";
import { handleDiff } from "./diff.ts";
import { handleGenerate } from "./generate.ts";
import { handleInspect } from "./inspect.ts";
import { handleList } from "./list.ts";
import { handlePreset } from "./preset.ts";
import { handlePreview } from "./preview.ts";
import { handleUpdate } from "./update.ts";

export type Handler = (m: Matches) => void | Promise<void>;

/** Handlers by subcommand name (the parser resolves aliases to names). */
export const COMMANDS: Record<string, Handler> = {
  apply: handleApply,
  generate: handleGenerate,
  animate: handleAnimate,
  preview: handlePreview,
  preset: handlePreset,
  compare: handleCompare,
  batch: handleBatch,
  diff: handleDiff,
  inspect: handleInspect,
  list: handleList,
  update: handleUpdate,
  capabilities: handleCapabilities,
};

export async function dispatch(m: Matches): Promise<void> {
  await COMMANDS[m.path[0]](m);
}
