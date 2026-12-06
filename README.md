# dith

A CLI for dithered images, halftones and pixel art.

<table>
  <tr>
    <td><img src="assets/examples/sphere-mac-classic.png" width="200" alt="Sphere, mac-classic preset"></td>
    <td><img src="assets/examples/sphere-risograph.png" width="200" alt="Sphere, risograph preset"></td>
    <td><img src="assets/examples/sphere-gameboy.png" width="200" alt="Sphere, gameboy preset"></td>
    <td><img src="assets/examples/rings-halftone-zine.png" width="200" alt="Rings, halftone-zine preset"></td>
  </tr>
  <tr>
    <td align="center"><code>mac-classic</code></td>
    <td align="center"><code>risograph</code></td>
    <td align="center"><code>gameboy</code></td>
    <td align="center"><code>halftone-zine</code></td>
  </tr>
</table>

## Install

```bash
curl -fsSL https://cdn.diths.design/install.sh | bash
```

Or from source: `cargo install --git https://github.com/lassejlv/diths dith-cli`

## Use

```bash
# Dither a photo
dith apply photo.png -o out.png --preset mac-classic

# Generate art without an input image
dith generate sphere -o sphere.png --preset risograph

# Compare presets on one sheet
dith compare photo.png -o sheet.png --presets mac-classic,risograph,gameboy

# Make a looping GIF
dith animate sphere -o sphere.gif --preset gameboy --frames 32
```

Run `dith --help` for everything else, or `dith capabilities` for a JSON list of every command, preset and palette.

## Remote MCP server

`dith-mcp` serves dith to MCP clients (Claude, Cursor, Capy and others) over the Streamable HTTP transport, so agents can dither without installing the CLI. It exposes four tools that mirror the CLI, with the same argument names in snake_case (`--pixel-size` is `pixel_size`):

| Tool | Does |
| --- | --- |
| `apply` | Dither an image sent as base64 (`image`) or a public https URL (`image_url`); returns a PNG |
| `generate` | Render procedural art (sphere, mesh, waves, noise, ...) with no input; returns a PNG |
| `animate` | Render a seamless looping GIF of a procedural pattern |
| `list` | List presets, palettes, algorithms or generators as JSON |

Each render comes back as MCP image content plus a JSON report holding the resolved recipe, which replays with `dith apply in.png -o out.png --recipe recipe.json`.

Run it locally or in Docker:

```bash
cargo run --release -p dith-mcp                 # http://localhost:8080/mcp
docker build -f crates/dith-mcp/Dockerfile -t dith-mcp .
docker run -p 8080:8080 -e DITH_MCP_TOKEN=change-me dith-mcp
```

Connect a client to `https://<host>/mcp`. Most clients take a config like this one (Cursor's `.cursor/mcp.json`, Claude Code's `.mcp.json`):

```json
{
  "mcpServers": {
    "dith": {
      "type": "http",
      "url": "https://<host>/mcp",
      "headers": { "Authorization": "Bearer <DITH_MCP_TOKEN>" }
    }
  }
}
```

Or with Claude Code: `claude mcp add --transport http dith https://<host>/mcp --header "Authorization: Bearer <token>"`.

Settings, all optional:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address |
| `DITH_MCP_TOKEN` | unset | Bearer token required on `/mcp`; auth is off when unset. `/health` stays open |
| `DITH_MCP_ALLOWED_HOSTS` | unset (any) | Comma-separated `Host` header allowlist |
| `DITH_MCP_MAX_BODY_MB` | `24` | Largest request body |
| `DITH_MCP_MAX_INPUT_MB` / `DITH_MCP_MAX_INPUT_PIXELS` | `16` / `40000000` | Largest input image, encoded and decoded |
| `DITH_MCP_MAX_OUTPUT_DIM` / `DITH_MCP_MAX_OUTPUT_PIXELS` | `2048` / `4194304` | Largest still output; larger sources are scaled down unless a size is set |
| `DITH_MCP_MAX_ANIM_DIM` / `DITH_MCP_MAX_ANIM_FRAMES` / `DITH_MCP_MAX_ANIM_PIXELS` | `1024` / `240` / `48000000` | Animation canvas, frame count and total pixel budget |
| `DITH_MCP_FETCH_TIMEOUT_SECS` | `15` | Download timeout for `image_url` |
| `DITH_MCP_MAX_CONCURRENT` | `2` | Renders at once; later calls queue |
| `DITH_MCP_MAX_IN_FLIGHT` | `16` | `/mcp` requests handled at once, queued ones included; more get HTTP 503 |
| `RUST_LOG` | `info,rmcp=warn` | Log filter |

`image_url` must be https and resolve to a public address; SVG input and the `inflate` generator stay CLI-only, because they read files.

## License

MIT
