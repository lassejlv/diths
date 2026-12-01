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

Or from source: `cargo install --git https://github.com/lassejlv/diths`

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

## License

MIT or Apache-2.0, at your option.
