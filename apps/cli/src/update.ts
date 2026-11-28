/**
 * Self-update from GitHub Releases (crates/dith-cli/src/update.rs): find the release, download
 * `dith-<target>.tar.gz`, check it against `checksums.txt`, unpack it, atomically replace the
 * running executable, and refresh the dith agent skills in every coding agent's HOME skill directory.
 * Rust shelled out to curl, sha256sum and tar; this uses fetch, node:crypto, node:zlib and the small
 * tar reader below, with the same error wording.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { gunzipSync } from "node:zlib";
import { ioError, ioMessage, RuntimeError } from "./io.ts";
import { parentDir } from "./shared.ts";
import { DITH } from "./spec.ts";
import { joinPath } from "./store.ts";

/** GitHub repository hosting official releases (`owner/repo`). */
export const GITHUB_REPO = "lassejlv/diths";

const VERSION = DITH.version!;
const USER_AGENT = `dith/${VERSION}`;

export interface UpdateOptions {
  /** Only check for a newer release without modifying the installed binary. */
  checkOnly: boolean;
  /** An explicit release tag (`v0.2.0`); defaults to the latest published release. */
  version?: string;
  /** Reinstall even when the installed binary already matches the target release. */
  force: boolean;
  /** Skip refreshing agent skills after updating the binary. */
  noSkills: boolean;
}

/** UpdateReport: what `dith update` prints (field order as serde wrote it). */
export interface UpdateReport {
  status: "ok";
  current_version: string;
  latest_version: string;
  update_available: boolean;
  updated: boolean;
  target: string;
  install_path: string;
  release_url: string;
  skills_updated: boolean;
  /** Coding agents whose global skills directory received the refreshed dith skill. */
  skills_agents: string[];
}

interface GithubRelease {
  tag_name: string;
  html_url: string;
  assets: { name: string; browser_download_url: string }[];
}

/** detect_target: the Rust target triple of the prebuilt binary for this OS and CPU. */
export function detectTarget(): string {
  const key = `${process.platform}-${process.arch}`;
  if (key === "darwin-arm64") return "aarch64-apple-darwin";
  if (key === "linux-x64") return "x86_64-unknown-linux-gnu";
  if (key === "linux-arm64") return "aarch64-unknown-linux-gnu";
  throw new RuntimeError(
    "prebuilt binaries are only published for macOS ARM (aarch64-apple-darwin), Linux Intel (x86_64-unknown-linux-gnu), and Linux ARM (aarch64-unknown-linux-gnu); update from source via `cargo install --git https://github.com/lassejlv/diths --force`",
  );
}

const trimV = (tag: string) => {
  const t = tag.trim();
  return t.startsWith("v") ? t.slice(1) : t;
};

/** parse_semver: `MAJOR.MINOR.PATCH`, with an optional leading `v` and prerelease or build suffix. */
export function parseSemver(raw: string): [bigint, bigint, bigint] | undefined {
  const parts = trimV(raw).split(/[-+]/)[0].split(".");
  if (parts.length < 3) return undefined;
  const nums = parts.slice(0, 3).map((p) => (/^\+?[0-9]+$/.test(p) ? BigInt(p) : undefined));
  if (nums.some((n) => n === undefined || n > 0xffffffffffffffffn)) return undefined;
  return nums as [bigint, bigint, bigint];
}

/** is_newer_version: `candidate` is a strictly newer semantic version than `current`. */
export function isNewerVersion(current: string, candidate: string): boolean {
  const cur = parseSemver(current);
  const cand = parseSemver(candidate);
  if (!cur || !cand) return trimV(current) !== trimV(candidate);
  for (let i = 0; i < 3; i++) if (cand[i] !== cur[i]) return cand[i] > cur[i];
  return false;
}

/** verify_sha256_in_checksums: a `sha256sum` line naming `asset` must carry `actual`; an unlisted asset passes. */
export function verifySha256InChecksums(checksums: string, asset: string, actual: string): void {
  for (const line of checksums.split(/\r?\n/)) {
    const [expected, nameRaw] = line.split(/\s+/).filter(Boolean);
    if (expected === undefined || nameRaw === undefined) continue;
    if (nameRaw.replace(/^\*+/, "") !== asset) continue;
    if (expected.toLowerCase() !== actual.trim().toLowerCase()) {
      throw new RuntimeError(`checksum mismatch for '${asset}': expected ${expected}, got ${actual.trim()}`);
    }
    return;
  }
}

/** What `curl -fsSL` printed for a failed request. */
async function get(url: string, headers: Record<string, string>): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { ...headers, "User-Agent": USER_AGENT }, redirect: "follow" });
  } catch (err) {
    throw new Error((err as Error).message);
  }
  if (!res.ok) throw new Error(`curl: (22) The requested URL returned error: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchRelease(version: string | undefined): Promise<GithubRelease> {
  const url =
    version === undefined
      ? `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
      : `https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${version.startsWith("v") ? version : "v" + version}`;
  let body: Uint8Array;
  try {
    body = await get(url, { Accept: "application/vnd.github+json" });
  } catch (err) {
    throw new RuntimeError(`failed to query GitHub Releases (${url}): ${(err as Error).message}`);
  }
  try {
    const release = JSON.parse(new TextDecoder().decode(body)) as Partial<GithubRelease>;
    for (const field of ["tag_name", "html_url"] as const) {
      if (typeof release[field] !== "string") throw new Error(`missing field \`${field}\``);
    }
    if (!Array.isArray(release.assets)) throw new Error("missing field `assets`");
    for (const a of release.assets) {
      if (typeof a?.name !== "string") throw new Error("missing field `name`");
      if (typeof a.browser_download_url !== "string") throw new Error("missing field `browser_download_url`");
    }
    return release as GithubRelease;
  } catch (err) {
    throw new RuntimeError(`parsing GitHub Releases API response: ${(err as Error).message}`);
  }
}

async function downloadFile(url: string, dest: string): Promise<void> {
  try {
    writeFileSync(dest, await get(url, {}));
  } catch (err) {
    throw new RuntimeError(`failed to download '${url}': ${ioMessage(err)}`);
  }
}

/**
 * `tar -xzf archive -C dest` for the archives dith reads: ustar, GNU long names and pax paths.
 * Regular files and directories are written; links and devices are skipped, and so is any member
 * whose path climbs out of `dest`.
 */
export function extractTarGz(archive: Uint8Array, dest: string): void {
  const tar = gunzipSync(archive);
  const text = (start: number, len: number) => {
    const raw = tar.subarray(start, start + len);
    const end = raw.indexOf(0);
    return new TextDecoder().decode(end < 0 ? raw : raw.subarray(0, end));
  };
  const octal = (start: number, len: number) => {
    if (tar[start] & 0x80) {
      let n = 0;
      for (let i = start + 1; i < start + len; i++) n = n * 256 + tar[i];
      return n;
    }
    return parseInt(text(start, len).trim() || "0", 8);
  };
  let longName: string | undefined;
  let paxPath: string | undefined;
  for (let at = 0, next = 0; at + 512 <= tar.length; at = next) {
    if (tar.subarray(at, at + 512).every((b) => b === 0)) break;
    const size = octal(at + 124, 12);
    const type = String.fromCharCode(tar[at + 156] || 48);
    const data = tar.subarray(at + 512, at + 512 + size);
    if (data.length < size) throw new Error("Unexpected EOF in archive");
    next = at + 512 + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = text(at + 512, size);
      continue;
    }
    if (type === "x") {
      for (const record of new TextDecoder().decode(data).split("\n")) {
        const m = /^\d+ path=(.*)$/.exec(record);
        if (m) paxPath = m[1];
      }
      continue;
    }
    if (type === "g" || type === "K") continue;
    const ustar = tar.subarray(at + 257, at + 262).every((b, i) => b === "ustar".charCodeAt(i));
    const prefix = ustar ? text(at + 345, 155) : "";
    const name = paxPath ?? longName ?? (prefix ? prefix + "/" : "") + text(at, 100);
    longName = paxPath = undefined;
    const parts = name.split("/").filter((p) => p !== "" && p !== ".");
    if (!parts.length || parts.includes("..")) continue;
    const path = joinPath(dest, parts.join("/"));
    if (type === "5") {
      mkdirSync(path, { recursive: true });
    } else if (type === "0" || type === "7") {
      mkdirSync(parentDir(path), { recursive: true });
      writeFileSync(path, data, { mode: octal(at + 100, 8) & 0o777 || 0o644 });
    }
  }
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Whether this is the compiled dith executable (Bun's single-file binaries run from /$bunfs/). */
function isCompiled(): boolean {
  return (globalThis as { Bun?: { main?: string } }).Bun?.main?.startsWith("/$bunfs/") === true;
}

async function installReleaseBinary(
  stageDir: string,
  asset: string,
  archiveUrl: string,
  checksumsUrl: string | undefined,
  installPath: string,
): Promise<void> {
  const archivePath = joinPath(stageDir, asset);
  await downloadFile(archiveUrl, archivePath);
  if (checksumsUrl !== undefined) {
    const checksumsPath = joinPath(stageDir, "checksums.txt");
    let text: string | undefined;
    try {
      await downloadFile(checksumsUrl, checksumsPath);
      text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(checksumsPath));
    } catch {
      text = undefined;
    }
    if (text !== undefined) verifySha256InChecksums(text, asset, createHash("sha256").update(readFileSync(archivePath)).digest("hex"));
  }
  try {
    extractTarGz(readFileSync(archivePath), stageDir);
  } catch (err) {
    throw new RuntimeError(`failed to unpack '${asset}': ${ioMessage(err)}`);
  }
  const extracted = joinPath(stageDir, "dith");
  if (!isFile(extracted)) throw new RuntimeError(`release archive '${asset}' did not contain a 'dith' binary`);
  const parent = parentDir(installPath);
  if (!parent) throw new RuntimeError(`cannot determine parent directory of '${installPath}'`);
  const staged = joinPath(parent, `.dith.update.${process.pid}`);
  try {
    copyFileSync(extracted, staged);
  } catch (err) {
    throw ioError(`copying updated binary into '${parent}' (check write permissions)`, err);
  }
  try {
    chmodSync(staged, 0o755);
  } catch (err) {
    throw ioError("setting executable permissions on updated binary", err);
  }
  try {
    renameSync(staged, installPath);
  } catch (err) {
    rmSync(staged, { force: true });
    throw ioError(`replacing executable '${installPath}'`, err);
  }
}

function createStagingDir(): string {
  const nanos = BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n);
  const dir = joinPath(process.env.TMPDIR || "/tmp", `dith-update-${process.pid}-${nanos}`);
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw ioError(`creating staging directory '${dir}'`, err);
  }
  return dir;
}

/**
 * detect_agent_skill_dirs: the global skills directory of each coding agent installed under `home`
 * (its config directory exists). Keep in sync with `detect_agents` in install.sh.
 */
export function detectAgentSkillDirs(home: string, env: (name: string) => string | undefined): [string, string][] {
  const fromEnv = (name: string, fallback: string) => env(name) || fallback;
  const candidates: [string, string][] = [
    ["Claude Code", fromEnv("CLAUDE_CONFIG_DIR", joinPath(home, ".claude"))],
    ["Codex", fromEnv("CODEX_HOME", joinPath(home, ".codex"))],
    ["Cursor", joinPath(home, ".cursor")],
    ["Gemini CLI", joinPath(home, ".gemini")],
    ["OpenCode", joinPath(fromEnv("XDG_CONFIG_HOME", joinPath(home, ".config")), "opencode")],
    ["GitHub Copilot", joinPath(home, ".copilot")],
    ["Windsurf", joinPath(joinPath(home, ".codeium"), "windsurf")],
    ["Factory Droid", joinPath(home, ".factory")],
    ["Shared agents", joinPath(home, ".agents")],
  ];
  return candidates.filter(([, root]) => isDir(root)).map(([name, root]) => [name, joinPath(root, "skills")]);
}

/** fetch_skills_source: the release's source tarball unpacked into `stageDir`, and its `skills/` directory. */
async function fetchSkillsSource(stageDir: string, tag: string): Promise<string> {
  const archive = joinPath(stageDir, "source.tar.gz");
  await downloadFile(`https://github.com/${GITHUB_REPO}/archive/refs/tags/${tag}.tar.gz`, archive);
  const sourceDir = joinPath(stageDir, "source");
  mkdirSync(sourceDir, { recursive: true });
  try {
    extractTarGz(readFileSync(archive), sourceDir);
  } catch {
    throw new Error(`failed to unpack release source for '${tag}'`);
  }
  const skills = readdirSync(sourceDir)
    .map((name) => joinPath(joinPath(sourceDir, name), "skills"))
    .find(isDir);
  if (skills === undefined) throw new Error(`release source for '${tag}' has no skills directory`);
  return skills;
}

function copyDirRecursive(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = joinPath(src, entry.name);
    const to = joinPath(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(from, to);
    else if (entry.isFile()) copyFileSync(from, to);
  }
}

/** install_skill: replace `<skillsDir>/<name>` (a directory, file or symlink) with a fresh copy of `skill`. */
function installSkill(skill: string, skillsDir: string): void {
  const dest = joinPath(skillsDir, skill.slice(skill.lastIndexOf("/") + 1));
  mkdirSync(skillsDir, { recursive: true });
  let meta;
  try {
    meta = lstatSync(dest);
  } catch {
    meta = undefined;
  }
  if (meta?.isDirectory()) rmSync(dest, { recursive: true });
  else if (meta) unlinkSync(dest);
  copyDirRecursive(skill, dest);
}

/** install_skills_into: every skill (a directory with a SKILL.md) into each agent; the agents that received them all. */
export function installSkillsInto(skillsSrc: string, agents: readonly [string, string][]): string[] {
  let skills: string[];
  try {
    skills = readdirSync(skillsSrc)
      .map((name) => joinPath(skillsSrc, name))
      .filter((path) => isFile(joinPath(path, "SKILL.md")));
  } catch {
    skills = [];
  }
  if (!skills.length) return [];
  return agents
    .filter(([, dir]) =>
      skills.every((skill) => {
        try {
          installSkill(skill, dir);
          return true;
        } catch {
          return false;
        }
      }),
    )
    .map(([name]) => name);
}

/** refresh_agent_skills_silently: copy the release's skills into every detected agent; failures are skipped. */
async function refreshAgentSkillsSilently(stageDir: string, tag: string): Promise<string[]> {
  const home = process.env.HOME;
  if (!home) return [];
  const agents = detectAgentSkillDirs(home, (name) => process.env[name]);
  if (!agents.length) return [];
  try {
    return installSkillsInto(await fetchSkillsSource(stageDir, tag), agents);
  } catch {
    return [];
  }
}

/** run_update: query GitHub Releases, verify the checksum, replace the running binary, refresh skills. */
export async function runUpdate(opts: UpdateOptions): Promise<UpdateReport> {
  const target = detectTarget();
  const installPath = process.execPath;
  const release = await fetchRelease(opts.version);
  const latest = trimV(release.tag_name);
  const updateAvailable = opts.version !== undefined ? latest !== VERSION : isNewerVersion(VERSION, latest);
  const report = (updated: boolean, agents: string[]): UpdateReport => ({
    status: "ok",
    current_version: VERSION,
    latest_version: latest,
    update_available: updateAvailable,
    updated,
    target,
    install_path: installPath,
    release_url: release.html_url,
    skills_updated: agents.length > 0,
    skills_agents: agents,
  });
  if (opts.checkOnly || (!updateAvailable && !opts.force)) return report(false, []);

  const asset = `dith-${target}.tar.gz`;
  const archive = release.assets.find((a) => a.name === asset);
  if (!archive) throw new RuntimeError(`release '${release.tag_name}' does not contain asset '${asset}' yet`);
  if (!isCompiled()) {
    throw new RuntimeError(
      `replacing executable '${installPath}': dith update only replaces a compiled dith binary, not the runtime running src/main.ts`,
    );
  }
  const stageDir = createStagingDir();
  try {
    await installReleaseBinary(
      stageDir,
      asset,
      archive.browser_download_url,
      release.assets.find((a) => a.name === "checksums.txt")?.browser_download_url,
      installPath,
    );
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
  const agents = opts.noSkills ? [] : await refreshAgentSkillsSilently(stageDir, release.tag_name);
  rmSync(stageDir, { recursive: true, force: true });
  return report(true, agents);
}
