import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "neutral",
  target: "es2022",
  dts: { generator: "oxc" },
  outputOptions: {
    // Every codec but PNG, the PNG optimizer and the generators load on first use (see
    // src/core/codecs/index.ts and engine.generate). Code they share with the entry goes into one chunk.
    chunkFileNames: "[name]-[hash].js",
    codeSplitting: { groups: [{ name: "generate", test: /[\\/]core[\\/]generate[\\/]/, includeDependenciesRecursively: false }, { name: "shared", minShareCount: 2 }] },
  },
});
