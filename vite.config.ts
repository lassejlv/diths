import { defineConfig } from "vite-plus";

export default defineConfig({
  check: { fmt: false },
  fmt: {
    printWidth: 140,
    ignorePatterns: ["target/**", "crates/**", "**/dist/**", "**/wasm/**", "**/test/fixtures/**", "**/*.md", "bun.lock"],
  },
  lint: {
    ignorePatterns: ["target/**", "crates/**", "**/dist/**", "**/wasm/**", "**/test/fixtures/**"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true },
  },
});
