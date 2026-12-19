import { chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { version } from "diths";
import { invalid, type Flags } from "./flags.ts";

async function download(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

export async function update(flags: Flags) {
  const repo = "lassejlv/diths";
  const endpoint = flags.version ? `tags/${encodeURIComponent(flags.version)}` : "latest";
  const release = await (await download(`https://api.github.com/repos/${repo}/releases/${endpoint}`)).json();
  const latest = release.tag_name.replace(/^(diths-)?v/, "");
  const target = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
  const asset = `diths-${target}${process.platform === "win32" ? ".exe" : ".tar.gz"}`;
  const report = {
    status: "ok", current_version: version, latest_version: latest, update_available: Bun.semver.order(latest, version) > 0,
    updated: false, target, install_path: process.execPath, release_url: release.html_url, skills_updated: false, skills_agents: [],
  };
  if (flags.check || (!flags.force && !flags.version && !report.update_available)) return report;
  if (!["dith", "diths"].includes(basename(process.execPath))) invalid("Update a standalone macOS or Linux install with dith update, or download the binary from GitHub Releases.");
  const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(release.tag_name)}`;
  const sums = await (await download(`${url}/SHA256SUMS`)).text();
  const expected = sums.split("\n").find(line => line.endsWith(`  ${asset}`))?.split(" ")[0];
  if (!expected) invalid(`No ${asset} in ${release.tag_name}`);
  const bytes = await (await download(`${url}/${asset}`)).bytes();
  if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== expected) throw new Error("Release checksum mismatch");
  const dir = await mkdtemp(join(dirname(process.execPath), ".diths-"));
  try {
    const file = (await new Bun.Archive(bytes).files()).get("diths");
    if (!file) throw new Error("Missing diths executable");
    const path = join(dir, "diths");
    await Bun.write(path, file);
    await chmod(path, 0o755);
    await rename(path, process.execPath);
    report.updated = true;
    return report;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
