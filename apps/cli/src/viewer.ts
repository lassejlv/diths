/**
 * The fullscreen terminal viewer (viewer.rs run_fullscreen_viewer): `--view` without `--inline` on a
 * terminal. Not ported yet; its port replaces this file.
 */

import type { Image } from "diths/core";
import { notPorted } from "./commands/not-ported.ts";

/** viewer.rs FullscreenViewerInput. */
export interface FullscreenViewerInput {
  primary: Image;
  /** The undithered source, shown when the viewer toggles to raw. */
  rawSource: Image | null;
  title: string;
  startRaw: boolean;
  backend: "kitty" | "braille" | "ascii";
}

export function runFullscreenViewer(_input: FullscreenViewerInput): void | Promise<void> {
  notPorted("viewer");
}
