/** Process I/O for the CLI: blocking writes to stdout and stderr, stdin, and Rust-worded I/O errors. */

import { readSync, writeSync } from "node:fs";

/** A runtime failure (exit 1, code RUNTIME_ERROR), worded like anyhow's `{err:#}`: "context: cause". */
export class RuntimeError extends Error {}

/** `strerror` text of the errno values the CLI meets, as Rust's io::Error prints them. */
const STRERROR: Record<string, string> = {
  ENOENT: "No such file or directory",
  EACCES: "Permission denied",
  EPERM: "Operation not permitted",
  EISDIR: "Is a directory",
  ENOTDIR: "Not a directory",
  EEXIST: "File exists",
  ENOTEMPTY: "Directory not empty",
  ENOSPC: "No space left on device",
  EROFS: "Read-only file system",
  EMFILE: "Too many open files",
  EBUSY: "Device or resource busy",
  EINVAL: "Invalid argument",
  EPIPE: "Broken pipe",
  ELOOP: "Too many levels of symbolic links",
  ENAMETOOLONG: "File name too long",
  EXDEV: "Invalid cross-device link",
};

/** Rust's Display of an OS io::Error: "No such file or directory (os error 2)". */
export function ioMessage(err: unknown): string {
  const e = err as { code?: string; errno?: number; message?: string };
  if (e?.code && e.errno !== undefined) {
    const text = STRERROR[e.code];
    if (text) return `${text} (os error ${Math.abs(e.errno)})`;
  }
  return e?.message ?? String(err);
}

/** A RuntimeError with anyhow-style context. */
export function ioError(context: string, err: unknown): RuntimeError {
  return new RuntimeError(`${context}: ${ioMessage(err)}`);
}

function writeAll(fd: number, data: string | Uint8Array): void {
  let bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  while (bytes.length) {
    try {
      const n = writeSync(fd, bytes);
      bytes = bytes.subarray(n);
    } catch (err) {
      if ((err as { code?: string }).code !== "EAGAIN") throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
  }
}

export function writeOut(data: string | Uint8Array): void {
  writeAll(1, data);
}

export function writeErr(data: string | Uint8Array): void {
  writeAll(2, data);
}

/** All of stdin (fd 0) until EOF. */
export function readStdin(): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const buf = new Uint8Array(1 << 16);
    let n: number;
    try {
      n = readSync(0, buf, 0, buf.length, null);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "EAGAIN") {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
        continue;
      }
      if (code === "EOF") break;
      throw err;
    }
    if (n === 0) break;
    chunks.push(buf.subarray(0, n));
    total += n;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Whether a stream is a terminal (stdout 1, stderr 2). */
export function isTerminal(fd: 1 | 2): boolean {
  return (fd === 1 ? process.stdout : process.stderr).isTTY === true;
}
