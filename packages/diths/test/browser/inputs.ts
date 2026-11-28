// Browser image sources that cannot be read: each must fail as a DithError that names the source,
// keeps the browser's own error as `cause` and says what to check.
import { expect, test } from "vite-plus/test";
import { DithError, dither, init } from "../../dist/index.js";

await init();

const fails = async (promise: Promise<unknown>): Promise<DithError> => {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(DithError);
    return err as DithError;
  }
  throw new Error("expected a DithError");
};

const loaded = (img: HTMLImageElement, src: string) =>
  new Promise<HTMLImageElement>((done) => {
    img.onload = img.onerror = () => done(img);
    img.src = src;
  });

test("document.querySelector that finds nothing", async () => {
  const err = await fails(dither(document.querySelector("img.does-not-exist") as never));
  expect([err.code, err.message]).toEqual(["INVALID_ARGUMENT", expect.stringContaining("null")]);
  expect(err.suggestion).toMatch(/querySelector/);
  expect(err.validValues).toContain("Blob / File");
});

test("an <img> whose URL does not exist (Vite serves its index.html for it)", async () => {
  const img = await loaded(new Image(), "/images/does-not-exist.png");
  const err = await fails(dither(img));
  expect(err.code).toBe("INVALID_ARGUMENT");
  expect(err.message).toContain("<img src=");
  expect(err.message).toContain("/images/does-not-exist.png");
  expect(err.message).toMatch(/cannot read pixels from/);
  expect((err.cause as Error).name).toBe("EncodingError");
  expect(err.message).toContain((err.cause as Error).message);
  expect(err.suggestion).toMatch(/404/);
  expect(err.suggestion).toMatch(/public\//);
  expect(err.suggestion).toMatch(/PNG, JPEG, GIF or WebP/);
  expect(err.suggestion).toMatch(/CORS/);
});

test("an <img> that is not an image, and one with no src", async () => {
  const text = await fails(dither(await loaded(new Image(), "data:text/plain;base64,aGVsbG8=")));
  expect(text.message).toContain("data:text/plain");
  expect(text.cause).toBeInstanceOf(Error);
  const none = await fails(dither(new Image()));
  expect(none.message).toMatch(/<img src="">/);
  expect(none.cause).toBeInstanceOf(Error);
});

test("a long src is truncated in the message", async () => {
  const src = `data:text/plain;base64,${"A".repeat(5000)}`;
  const err = await fails(dither(await loaded(new Image(), src)));
  expect(err.message).toContain("…");
  expect(err.message.length).toBeLessThan(500);
});

test("a <video> with no frame yet", async () => {
  const err = await fails(dither(document.createElement("video")));
  expect(err.message).toMatch(/<video src="">/);
  expect(err.message).toMatch(/no frame yet/);
  expect(err.suggestion).toMatch(/loadeddata/);
});

test("a closed ImageBitmap and an empty canvas", async () => {
  const bitmap = await createImageBitmap(new ImageData(2, 2));
  bitmap.close();
  const closed = await fails(dither(bitmap));
  expect(closed.message).toMatch(/ImageBitmap/);
  expect(closed.message).toMatch(/no pixels/);
  const empty = await fails(dither(Object.assign(document.createElement("canvas"), { width: 0, height: 0 })));
  expect(empty.message).toMatch(/no pixels/);
});
