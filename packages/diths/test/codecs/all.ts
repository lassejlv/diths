#!/usr/bin/env node
/**
 * Every input-decoder check in test/codecs (BMP, TIFF, WebP), for Node, Bun and Deno:
 *
 *   node test/codecs/all.ts
 *   bun test/codecs/all.ts
 *   deno run --no-lock --allow-read test/codecs/all.ts
 */

await import("./bmp.ts");
await import("./tiff.ts");
await import("./webp.ts");
