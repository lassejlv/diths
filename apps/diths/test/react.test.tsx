import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DithError, DitherResult } from "../dist/index.js";
import { DitherCanvas, DitherImage, useDither, useGenerate } from "../dist/react/index.js";

function gradient(width = 24, height = 16): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x * 255) / (width - 1));
      data[i + 1] = Math.round((y * 255) / (height - 1));
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { data, width, height };
}

async function waitFor(assertion: () => void, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      assertion();
      return;
    } catch (err) {
      lastError = err;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
    }
  }
  throw lastError;
}

let happyWindow: Window;
let container: HTMLDivElement;
let root: Root | null = null;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const DOM_KEYS = ["window", "document", "HTMLElement", "HTMLCanvasElement", "HTMLImageElement", "Node", "navigator", "ImageData", "IS_REACT_ACT_ENVIRONMENT"] as const;

beforeAll(() => {
  for (const key of DOM_KEYS) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  happyWindow = new Window();
  for (const key of ["window", "document", "HTMLElement", "HTMLCanvasElement", "HTMLImageElement", "Node", "navigator"] as const) {
    Object.defineProperty(globalThis, key, { value: (happyWindow as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  if (typeof globalThis.ImageData !== "function") {
    Object.defineProperty(globalThis, "ImageData", {
      configurable: true,
      writable: true,
      value: class PolyfillImageData {
        readonly data: Uint8ClampedArray;
        readonly width: number;
        readonly height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      },
    });
  }
  // Minimal 2D canvas context stub so drawTo() runs cleanly in happy-dom.
  Object.defineProperty(happyWindow.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement, kind: string) {
      if (kind !== "2d") return null;
      let lastPixels: { width: number; height: number } | null = null;
      return {
        canvas: this,
        imageSmoothingEnabled: true,
        putImageData(img: { width: number; height: number }) {
          lastPixels = img;
          this.canvas.setAttribute("data-drawn", `${img.width}x${img.height}`);
        },
        drawImage() {
          this.canvas.setAttribute("data-drawn", `${this.canvas.width}x${this.canvas.height}`);
        },
        getImageData() {
          return lastPixels;
        },
      };
    },
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
});

afterAll(async () => {
  await happyWindow.close();
  for (const key of DOM_KEYS) {
    const prev = savedGlobals.get(key);
    if (prev) Object.defineProperty(globalThis, key, prev);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

function mount(element: React.ReactElement): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
}

describe("diths/react", () => {
  it("useDither renders pixels, stays stable for inline options, and handles null input", async () => {
    const pixels = gradient(20, 12);
    let latest: { result: DitherResult | null; loading: boolean; error: DithError | null } = {
      result: null,
      loading: false,
      error: null,
    };

    function Probe({ input, preset }: { input: typeof pixels | null; preset: "mac-classic" | "risograph" }) {
      const state = useDither(input, { preset });
      latest = state;
      return <div data-status={state.loading ? "loading" : state.result ? `${state.result.width}x${state.result.height}` : "idle"} />;
    }

    mount(<Probe input={pixels} preset="mac-classic" />);
    await waitFor(() => {
      expect(latest.loading).toBe(false);
      expect(latest.result?.width).toBe(20);
    });
    expect(latest.error).toBeNull();
    expect(latest.result?.height).toBe(12);
    expect(container.firstElementChild?.getAttribute("data-status")).toBe("20x12");

    // Switching to null resets cleanly without errors.
    act(() => {
      root?.render(<Probe input={null} preset="mac-classic" />);
    });
    await waitFor(() => {
      expect(latest.result).toBeNull();
    });
    expect(latest.error).toBeNull();
    expect(container.firstElementChild?.getAttribute("data-status")).toBe("idle");
  });

  it("useDither reports DithError on invalid preset", async () => {
    const pixels = gradient(12, 12);
    let err: DithError | null = null;

    function Probe() {
      const state = useDither(pixels, "not-a-preset" as never);
      err = state.error;
      return <div />;
    }

    mount(<Probe />);
    await waitFor(() => {
      expect(err).not.toBeNull();
    });
    expect(err?.code).toBe("UNKNOWN_PRESET");
  });

  it("useGenerate renders procedural patterns", async () => {
    let out: DitherResult | null = null;

    function Probe() {
      const state = useGenerate("sphere", { preset: "gameboy", canvasWidth: 32, canvasHeight: 32 });
      out = state.result;
      return <div />;
    }

    mount(<Probe />);
    await waitFor(() => {
      expect(out).not.toBeNull();
    });
    expect(out?.width).toBe(32);
    expect(out?.height).toBe(32);
  });

  it("<DitherCanvas /> draws dithered output to canvas and calls onResult", async () => {
    const pixels = gradient(24, 16);
    let rendered: DitherResult | null = null;

    mount(
      <DitherCanvas
        src={pixels}
        options="risograph"
        aria-label="Dithered preview"
        onResult={(r) => {
          rendered = r;
        }}
      />,
    );
    await waitFor(() => {
      expect(rendered?.width).toBe(24);
    });

    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute("aria-label")).toBe("Dithered preview");
    expect(canvas?.width).toBe(24);
    expect(canvas?.height).toBe(16);
    expect(canvas?.getAttribute("data-drawn")).toBe("24x16");
  });

  it("<DitherImage /> renders fallback then img with encoded output", async () => {
    let rendered: DitherResult | null = null;
    let caught: DithError | null = null;

    mount(
      <DitherImage
        pattern="sphere"
        options={{ preset: "mac-classic", canvasWidth: 28, canvasHeight: 28 }}
        format="svg"
        alt="Sphere"
        fallback={<span data-fallback="true">Loading</span>}
        onResult={(r) => {
          rendered = r;
        }}
        onError={(e) => {
          caught = e;
        }}
      />,
    );
    expect(container.querySelector("[data-fallback]")).not.toBeNull();

    await waitFor(() => {
      if (caught) throw caught;
      expect(container.querySelector("img")).not.toBeNull();
    });
    const img = container.querySelector("img");
    expect(img?.getAttribute("alt")).toBe("Sphere");
    const src = img?.getAttribute("src") ?? "";
    expect(src.startsWith("blob:") || src.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(rendered?.width).toBe(28);
  });
});
