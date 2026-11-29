// A Cloudflare Worker that renders one fixture case per request, through the package's entry.
import { dither, generate } from "../dist/index.js";

export default {
  async fetch(request) {
    const { input, generate: kind, options, format } = await request.json();
    const out = kind ? await generate(kind, options) : await dither(Uint8Array.from(atob(input), (c) => c.charCodeAt(0)), options);
    const bytes = format === "svg" ? new TextEncoder().encode(await out.toSVG()) : format === "gif" ? await out.toGIF() : await out.toPNG();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Response.json({ sha256: [...digest].map((b) => b.toString(16).padStart(2, "0")).join("") });
  },
};
