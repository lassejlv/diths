import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "neutral",
  target: "es2022",
  dts: { generator: "oxc" },
  outputOptions: {
    // Decoders other than PNG and GIF, and the generators, are loaded on first use (see
    // decodeImage and engine.generate). Code they share with the entry goes into one chunk.
    chunkFileNames: "[name]-[hash].js",
    codeSplitting: { groups: [{ name: "generate", test: /[\\/]core[\\/]generate[\\/]/, includeDependenciesRecursively: false }, { name: "shared", minShareCount: 2 }] },
  },
});
