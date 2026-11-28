/** `dith update` (crates/dith-cli/src/commands/update.rs): self-update from GitHub Releases. */

import { toJson } from "diths/core";
import type { Matches } from "../args/parse.ts";
import { writeOut } from "../io.ts";
import { runUpdate } from "../update.ts";

export async function handleUpdate(m: Matches): Promise<void> {
  const report = await runUpdate({
    checkOnly: m.flag("check"),
    version: m.get<string>("version"),
    force: m.flag("force"),
    noSkills: m.flag("no_skills"),
  });
  if (m.json) {
    writeOut(toJson(report) + "\n");
    return;
  }
  let text: string;
  if (report.updated) {
    text = `Updated dith ${report.current_version} -> ${report.latest_version} (${report.target}) at ${report.install_path}\n`;
    if (report.skills_updated) text += `Refreshed dith agent skill for ${report.skills_agents.join(", ")}\n`;
  } else if (report.update_available) {
    text = `Update available: dith ${report.current_version} -> ${report.latest_version} (${report.release_url})\nRun \`dith update\` to install.\n`;
  } else {
    text = `dith ${report.current_version} is already up to date (latest: ${report.latest_version})\n`;
  }
  writeOut(text);
}
