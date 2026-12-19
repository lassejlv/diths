import { describe, expect, it } from "vitest";
import { animate, compare, diff, dither, DithError, generate, inspect } from "../dist/index.js";
import { decodeApngFrames, encodeApng } from "../src/core/codecs/apng.ts";
import { concatBytes, pngChunk, pngHeader, pngLayout, pngScanlines } from "../src/core/codecs/png.ts";
import { EFFORT_DEFAULT, zlibCompress } from "../src/core/codecs/deflate.ts";

function gradient(width = 32, height = 24): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x * 255) / Math.max(width - 1, 1));
      data[i + 1] = Math.round((y * 255) / Math.max(height - 1, 1));
      data[i + 2] = 160;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

describe("animate", () => {
  it("renders a procedural loop and exports GIF, APNG, spritesheet, Blob, and data URL", async () => {
    const anim = await animate("sphere", {
      preset: "risograph",
      canvasWidth: 48,
      canvasHeight: 48,
      frames: 4,
      fps: 12,
    });

    expect(anim.frames).toHaveLength(4);
    expect(anim.width).toBe(48);
    expect(anim.height).toBe(48);
    expect(anim.palette.length).toBeGreaterThanOrEqual(2);
    expect(anim.changedPixels).toHaveLength(4);
    expect(anim.changedPixels[0]).toBe(0);

    const gif = await anim.toGIF();
    expect(new TextDecoder().decode(gif.subarray(0, 6))).toBe("GIF89a");

    const apng = await anim.toAPNG();
    expect(apng[0]).toBe(0x89);
    expect(new TextDecoder().decode(apng.subarray(1, 4))).toBe("PNG");
    expect(new TextDecoder("latin1").decode(apng)).toContain("acTL");

    const webp = await anim.toWebP();
    expect(new TextDecoder().decode(webp.subarray(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(webp.subarray(8, 12))).toBe("WEBP");
    expect(new TextDecoder("latin1").decode(webp)).toContain("ANMF");

    const sheet = anim.toSpritesheet({ columns: 2 });
    expect(sheet.width).toBe(96);
    expect(sheet.height).toBe(96);

    const blob = await anim.toBlob("gif");
    expect(blob.type).toBe("image/gif");
    expect(blob.size).toBe(gif.length);

    const webpBlob = await anim.toBlob("webp");
    expect(webpBlob.type).toBe("image/webp");
    expect(webpBlob.size).toBe(webp.length);

    const url = await anim.toDataURL("apng");
    expect(url.startsWith("data:image/png;base64,")).toBe(true);

    const webpUrl = await anim.toDataURL("webp");
    expect(webpUrl.startsWith("data:image/webp;base64,")).toBe(true);

    // Re-dithering an animated GIF decodes all frames automatically.
    const reditheredGif = await animate(gif, { preset: "mac-classic" });
    expect(reditheredGif.frames).toHaveLength(4);
    expect(reditheredGif.width).toBe(48);
    expect(reditheredGif.height).toBe(48);

    // Re-dithering an APNG decodes all delta/OVER-composited frames losslessly.
    const reditheredApng = await animate(apng, { preset: "mac-classic" });
    expect(reditheredApng.frames).toHaveLength(4);
    expect(reditheredApng.width).toBe(48);
    expect(reditheredApng.height).toBe(48);
    expect(reditheredApng.frames.map((f) => f.delayMs)).toEqual(anim.frames.map((f) => f.delayMs));

    // Pixel-exact round-trip of APNG frames through animate().
    const roundTrip = await animate(apng, { algorithm: "threshold", colors: anim.palette });
    expect(roundTrip.frames).toHaveLength(anim.frames.length);
    for (let i = 0; i < anim.frames.length; i++) {
      expect(Array.from(roundTrip.frames[i].data)).toEqual(Array.from(anim.frames[i].data));
    }

    // Pixel-exact round-trip of Animated WebP (VP8L delta + OVER blending) through animate().
    const roundTripWebp = await animate(webp, { algorithm: "threshold", colors: anim.palette });
    expect(roundTripWebp.frames).toHaveLength(anim.frames.length);
    for (let i = 0; i < anim.frames.length; i++) {
      expect(Array.from(roundTripWebp.frames[i].data)).toEqual(Array.from(anim.frames[i].data));
    }
  });

  it("produces lossless optimized grayscale PNG without PLTE and compact SVG dots", async () => {
    const bw = await dither(gradient(48, 32), { algorithm: "atkinson", palette: "bw", optimize: true });
    const optPng = await bw.toPNG();
    // Color type byte in IHDR is at offset 8 (sig) + 8 (IHDR len+type) + 9 = 25 -> 0 (grayscale)
    expect(optPng[25]).toBe(0);
    expect(new TextDecoder("latin1").decode(optPng)).not.toContain("PLTE");
    const decoded = await dither(optPng, { algorithm: "threshold", palette: "bw" });
    expect(Array.from(decoded.data)).toEqual(Array.from(bw.data));

    const dotSvg = await bw.toSVG({ svgShape: "dot" });
    expect(dotSvg).toContain('stroke-linecap="round" stroke-width=".76"');
    const dotCount = (dotSvg.match(/h0/g) ?? []).length;
    expect(dotCount).toBeGreaterThan(0);
  });

  it("animates a still image with film boil, ping-pong, and holds", async () => {
    const anim = await animate(gradient(32, 24), {
      preset: "gameboy",
      frames: 3,
      pingPong: true,
      holdStart: 1,
      holdEnd: 1,
    });
    // 3 frames -> ping-pong adds 1 interior frame (4) -> holdStart + holdEnd adds 2 (6).
    expect(anim.frames).toHaveLength(6);
    expect(anim.changedPixels.some((n) => n > 0)).toBe(true);
  });

  it("animates an explicit array of frame inputs", async () => {
    const f1 = await generate("sphere", { canvasWidth: 32, canvasHeight: 32, phase: 0 });
    const f2 = await generate("sphere", { canvasWidth: 32, canvasHeight: 32, phase: 0.5 });
    const anim = await animate(
      [
        { input: f1, delayMs: 80 },
        { input: f2, delayMs: 120 },
      ],
      { algorithm: "atkinson", palette: "bw" },
    );
    expect(anim.frames).toHaveLength(2);
    expect(anim.frames[0].delayMs).toBe(80);
    expect(anim.frames[1].delayMs).toBe(120);
  });

  it("decodes APNG with dispose_op BACKGROUND, PREVIOUS, OVER alpha blending, and IDAT fallback", async () => {
    // 1. Round-trip an encoded APNG with both indexed and RGBA alpha frames.
    const f0 = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) };
    const f1 = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) };
    for (let i = 0; i < 16; i++) {
      f0.data.set([20, 40, 80, 255], i * 4);
      f1.data.set([20, 40, 80, 255], i * 4);
    }
    f1.data.set([220, 50, 90, 255], (1 * 4 + 2) * 4);
    const apngBytes = await encodeApng(
      [
        { image: f0, delayMs: 50 },
        { image: f1, delayMs: 120 },
      ],
      0,
      false,
    );
    const decoded = decodeApngFrames(apngBytes);
    expect(decoded).toHaveLength(2);
    expect(decoded[0].delayNumerMs / decoded[0].delayDenomMs).toBe(50);
    expect(decoded[1].delayNumerMs / decoded[1].delayDenomMs).toBe(120);
    expect(Array.from(decoded[0].image.data)).toEqual(Array.from(f0.data));
    expect(Array.from(decoded[1].image.data)).toEqual(Array.from(f1.data));

    // 2. Construct an APNG where IDAT is static fallback (no fcTL before IDAT),
    //    frame 0 is full opaque red with DISPOSE_OP_NONE,
    //    frame 1 is a 1x1 semi-transparent blue pixel with BLEND_OP_OVER + DISPOSE_OP_PREVIOUS,
    //    frame 2 is a 1x1 green pixel with DISPOSE_OP_BACKGROUND.
    const fallback = { width: 2, height: 2, data: new Uint8Array(16).fill(0) };
    const red = { width: 2, height: 2, data: new Uint8Array([200, 0, 0, 255, 200, 0, 0, 255, 200, 0, 0, 255, 200, 0, 0, 255]) };
    const halfBlue = { width: 1, height: 1, data: new Uint8Array([0, 0, 200, 128]) };
    const green = { width: 1, height: 1, data: new Uint8Array([0, 200, 0, 255]) };
    const layout = pngLayout([fallback, red, halfBlue, green]);

    const compressImg = (img: { width: number; height: number; data: Uint8Array }): Uint8Array => {
      const scan = pngScanlines(img, layout);
      return zlibCompress(scan, scan.length / img.height, EFFORT_DEFAULT);
    };
    const makeFctl = (seq: number, w: number, h: number, x: number, y: number, delayNum: number, delayDen: number, dispose: number, blend: number): Uint8Array => {
      const buf = new Uint8Array(26);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, seq);
      dv.setUint32(4, w);
      dv.setUint32(8, h);
      dv.setUint32(12, x);
      dv.setUint32(16, y);
      dv.setUint16(20, delayNum);
      dv.setUint16(22, delayDen);
      buf[24] = dispose;
      buf[25] = blend;
      return pngChunk("fcTL", buf);
    };
    const makeFdat = (seq: number, z: Uint8Array): Uint8Array => {
      const buf = new Uint8Array(4 + z.length);
      new DataView(buf.buffer).setUint32(0, seq);
      buf.set(z, 4);
      return pngChunk("fdAT", buf);
    };

    const parts = pngHeader(2, 2, layout);
    const actl = new Uint8Array(8);
    new DataView(actl.buffer).setUint32(0, 3);
    parts.splice(2, 0, pngChunk("acTL", actl));
    // Static IDAT (no fcTL before it -> ignored by animation frames).
    parts.push(pngChunk("IDAT", compressImg(fallback)));
    // Frame 0: red, NONE, SOURCE, delay 10/0 (den=0 -> 100 => 100ms).
    parts.push(makeFctl(0, 2, 2, 0, 0, 10, 0, 0, 0), makeFdat(1, compressImg(red)));
    // Frame 1: semi-transparent blue at (0,0), PREVIOUS, OVER, delay 5/100 (50ms).
    parts.push(makeFctl(2, 1, 1, 0, 0, 5, 100, 2, 1), makeFdat(3, compressImg(halfBlue)));
    // Frame 2: green at (1,0), BACKGROUND, SOURCE; pixel (0,0) must have reverted to red!
    parts.push(makeFctl(4, 1, 1, 1, 0, 8, 100, 1, 0), makeFdat(5, compressImg(green)));
    parts.push(pngChunk("IEND", new Uint8Array(0)));

    const customFrames = decodeApngFrames(concatBytes(parts));
    expect(customFrames).toHaveLength(3);
    expect(customFrames[0].delayNumerMs / customFrames[0].delayDenomMs).toBe(100);
    // Frame 0: solid red
    expect(Array.from(customFrames[0].image.data.subarray(0, 4))).toEqual([200, 0, 0, 255]);
    // Frame 1: (0,0) is ~50% blue OVER red -> roughly [100, 0, 100, 255]
    const px1 = Array.from(customFrames[1].image.data.subarray(0, 4));
    expect(px1[0]).toBeGreaterThanOrEqual(99);
    expect(px1[0]).toBeLessThanOrEqual(101);
    expect(px1[2]).toBeGreaterThanOrEqual(99);
    expect(px1[2]).toBeLessThanOrEqual(101);
    expect(px1[3]).toBe(255);
    // Frame 2: (0,0) restored to red via DISPOSE_OP_PREVIOUS; (1,0) is green
    expect(Array.from(customFrames[2].image.data.subarray(0, 4))).toEqual([200, 0, 0, 255]);
    expect(Array.from(customFrames[2].image.data.subarray(4, 8))).toEqual([0, 200, 0, 255]);
  });

  it("rejects invalid temporal/easing options with DithError", async () => {
    await expect(animate("sphere", { temporal: "nope" as never })).rejects.toBeInstanceOf(DithError);
    await expect(animate("sphere", { easing: "nope" as never })).rejects.toBeInstanceOf(DithError);
  });
});

describe("compare", () => {
  it("builds a labeled contact sheet across presets", async () => {
    const sheet = await compare(gradient(64, 48), {
      presets: ["mac-classic", "risograph", "gameboy"],
      columns: 3,
      tileMaxDim: 64,
    });
    expect(sheet.tiles).toHaveLength(3);
    expect(sheet.tiles.map((t) => t.label)).toEqual(["mac-classic", "risograph", "gameboy"]);
    expect(sheet.width).toBeGreaterThan(64 * 3);
    expect(sheet.height).toBeGreaterThan(48);

    const png = await sheet.toPNG();
    expect(png[0]).toBe(0x89);
  });

  it("supports procedural comparison and light theme when input is null", async () => {
    const sheet = await compare(null, {
      pattern: "sphere",
      algorithms: ["atkinson", "bayer4"],
      tileMaxDim: 48,
      theme: "light",
    });
    expect(sheet.tiles).toHaveLength(2);
    expect(sheet.tiles[0].label).toBe("atkinson");
    expect(sheet.tiles[1].label).toBe("bayer4");
  });
});

describe("diff", () => {
  it("reports zero changes for identical images and exact bbox for differences", async () => {
    const base = await dither(gradient(32, 24), "mac-classic");
    const same = await diff(base, base);
    expect(same.changedPixels).toBe(0);
    expect(same.changedPercent).toBe(0);
    expect(same.bbox).toBeNull();

    const modified = { width: base.width, height: base.height, data: new Uint8ClampedArray(base.data) };
    // Flip a 2x2 block at (10, 5)
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const idx = ((5 + dy) * base.width + (10 + dx)) * 4;
        modified.data[idx] ^= 255;
        modified.data[idx + 1] ^= 255;
        modified.data[idx + 2] ^= 255;
      }
    }

    const res = await diff(base, modified);
    expect(res.changedPixels).toBe(4);
    expect(res.bbox).toEqual({ x: 10, y: 5, width: 2, height: 2 });
    expect(res.changedRows).toEqual([[5, 6]]);
    expect(res.changedColumns).toEqual([[10, 11]]);

    const hl = res.highlight();
    expect(hl.width).toBe(base.width);
    expect(hl.height).toBe(base.height);
    const hit = (5 * base.width + 10) * 4;
    expect([hl.data[hit], hl.data[hit + 1], hl.data[hit + 2]]).toEqual([230, 40, 70]);
  });

  it("rejects mismatched dimensions with DithError", async () => {
    await expect(diff(gradient(16, 16), gradient(32, 16))).rejects.toBeInstanceOf(DithError);
  });
});

describe("inspect", () => {
  it("analyzes color, luminance, transparency, dominant palette, and recommendations", async () => {
    const img = gradient(48, 32);
    img.data[3] = 0; // one transparent pixel
    const info = await inspect(img, { dominantColors: 4 });
    expect(info.width).toBe(48);
    expect(info.height).toBe(32);
    expect(info.aspectRatio).toBe(1.5);
    expect(info.hasTransparency).toBe(true);
    expect(info.isGrayscale).toBe(false);
    expect(info.dominantColors).toHaveLength(4);
    expect(info.recommendations.length).toBeGreaterThanOrEqual(3);
    expect(info.recommendations[0].preset).toBe("editorial-print");
  });
});
