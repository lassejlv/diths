import { presets, type Preset, type RgbaPixels } from "diths";
import sample from "../../../assets/intro-poster.jpg";
import { engines } from "./engines.ts";
import "./style.css";

const THUMB_WIDTH = 320;
const VIEW_WIDTH = 960;

const engineSelect = document.querySelector<HTMLSelectElement>("#engine")!;
const view = document.querySelector<HTMLCanvasElement>("#view")!;
const name = document.querySelector<HTMLElement>("#name")!;
const description = document.querySelector<HTMLElement>("#description")!;
const timing = document.querySelector<HTMLElement>("#timing")!;
const list = document.querySelector<HTMLUListElement>("#presets")!;

const image = new Image();
image.src = sample;
await image.decode();

function scaled(width: number): ImageData {
  const height = Math.round((image.naturalHeight * width) / image.naturalWidth);
  const context = new OffscreenCanvas(width, height).getContext("2d")!;
  context.drawImage(image, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

function paint(canvas: HTMLCanvasElement, pixels: RgbaPixels): void {
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height), 0, 0);
}

const thumbSource = scaled(THUMB_WIDTH);
const viewSource = scaled(VIEW_WIDTH);
const all = await presets();
let selected = all[0]!;
let run = 0;

const buttons = all.map((preset) => {
  const button = document.createElement("button");
  const canvas = Object.assign(document.createElement("canvas"), { width: thumbSource.width, height: thumbSource.height });
  button.type = "button";
  button.title = preset.description;
  button.append(canvas, preset.name);
  button.addEventListener("click", () => {
    selected = preset;
    void renderView(run);
  });
  const item = document.createElement("li");
  item.append(button);
  list.append(item);
  return { preset, button, canvas };
});

for (const engine of engines) engineSelect.add(new Option(engine.label, engine.id));
engineSelect.addEventListener("change", () => void render());

const engine = () => engines.find((e) => e.id === engineSelect.value)!;

async function renderView(current: number): Promise<void> {
  for (const { preset, button } of buttons) button.setAttribute("aria-pressed", String(preset === selected));
  const preset = selected;
  const start = performance.now();
  const out = await engine().dither(viewSource, { preset: preset.id as Preset });
  if (current !== run || preset !== selected) return;
  paint(view, out);
  name.textContent = preset.name;
  description.textContent = preset.description;
  timing.textContent = `${engine().label}, ${Math.round(performance.now() - start)} ms`;
}

async function render(): Promise<void> {
  const current = ++run;
  try {
    await renderView(current);
    for (const { preset, canvas } of buttons) {
      try {
        const out = await engine().dither(thumbSource, { preset: preset.id as Preset });
        if (current !== run) return;
        paint(canvas, out);
        canvas.title = "";
      } catch (err) {
        canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
        canvas.title = err instanceof Error ? err.message : String(err);
      }
    }
  } catch (err) {
    description.textContent = err instanceof Error ? err.message : String(err);
  }
}

await render();
