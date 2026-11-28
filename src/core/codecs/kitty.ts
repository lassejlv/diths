/**
 * output.rs render_kitty / encode_kitty_png: a PNG sent as chunked Kitty graphics protocol escape
 * sequences (transmit and display, PNG payload, direct, quiet), for Kitty, Ghostty and WezTerm.
 */

import type { Image } from "../types.ts";
import { encodeFastPng } from "./png.ts";

/** Base64 payload bytes per Kitty graphics chunk (the protocol's limit). */
const CHUNK_SIZE = 4096;

/** Options for Kitty graphics output (output.rs KittyOptions). */
export interface KittyOptions {
  /** Display width in terminal columns (c=). */
  cols?: number | null;
  /** Display height in terminal rows (r=). */
  rows?: number | null;
  /** Wrap every escape in tmux DCS passthrough. */
  tmuxPassthrough?: boolean;
  /** Newline after the last chunk (default true). */
  trailingNewline?: boolean;
  /** C=1: leave the cursor where it is. */
  noCursorMove?: boolean;
  /** A stable image id (i=N,p=1) for in-place frame updates. */
  imageId?: number | null;
}

/** The escape that clears every Kitty graphics placement. */
export function kittyClearSequence(tmuxPassthrough: boolean): string {
  return tmuxPassthrough ? "\x1bPtmux;\x1b\x1b_Ga=d,d=A,q=2\x1b\x1b\\\x1b\\" : "\x1b_Ga=d,d=A,q=2\x1b\\";
}

const TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** RFC 4648 Base64. */
export function base64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = "";
  const full = bytes.length - (bytes.length % 3);
  for (let i = 0; i < full; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunk += TABLE[n >> 18] + TABLE[(n >> 12) & 63] + TABLE[(n >> 6) & 63] + TABLE[n & 63];
    if (chunk.length >= 8192) {
      parts.push(chunk);
      chunk = "";
    }
  }
  if (bytes.length - full === 1) {
    const n = bytes[full] << 16;
    chunk += TABLE[n >> 18] + TABLE[(n >> 12) & 63] + "==";
  } else if (bytes.length - full === 2) {
    const n = (bytes[full] << 16) | (bytes[full + 1] << 8);
    chunk += TABLE[n >> 18] + TABLE[(n >> 12) & 63] + TABLE[(n >> 6) & 63] + "=";
  }
  parts.push(chunk);
  return parts.join("");
}

/** output.rs encode_kitty_png: wrap PNG bytes in chunked Kitty graphics escapes. */
export function encodeKittyPng(png: Uint8Array, options: KittyOptions = {}): string {
  const encoded = base64(png);
  const count = Math.max(Math.ceil(encoded.length / CHUNK_SIZE), 1);
  const open = options.tmuxPassthrough ? "\x1bPtmux;\x1b\x1b_G" : "\x1b_G";
  const close = options.tmuxPassthrough ? "\x1b\x1b\\\x1b\\" : "\x1b\\";
  const out: string[] = [];
  for (let idx = 0; idx * CHUNK_SIZE < encoded.length; idx++) {
    const more = idx + 1 === count ? 0 : 1;
    const chunk = encoded.slice(idx * CHUNK_SIZE, (idx + 1) * CHUNK_SIZE);
    let keys = "";
    if (idx === 0) {
      keys = "a=T,f=100,t=d,q=2";
      if (options.imageId != null && options.imageId > 0) keys += ",i=" + options.imageId + ",p=1";
      if (options.noCursorMove) keys += ",C=1";
      if (options.cols != null && options.cols > 0) keys += ",c=" + options.cols;
      if (options.rows != null && options.rows > 0) keys += ",r=" + options.rows;
      keys += ",";
    }
    out.push(open + keys + "m=" + more + ";" + chunk + close);
  }
  if (options.trailingNewline ?? true) out.push("\n");
  return out.join("");
}

/** output.rs render_kitty: the image as a fast PNG in Kitty graphics escapes. */
export function renderKitty(img: Image, options: KittyOptions = {}): string {
  return encodeKittyPng(encodeFastPng(img), options);
}
