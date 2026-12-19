#!/bin/sh
set -eu

fail() { echo "diths: $*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "Supported systems: macOS and Linux. Windows users can download the .exe from GitHub Releases." ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) fail "Unsupported CPU: $(uname -m)" ;;
esac

base=https://github.com/lassejlv/diths/releases
case "${DITHS_VERSION:-latest}" in
  latest) url=$base/latest/download ;;
  *[!A-Za-z0-9._-]*) fail "Invalid release tag" ;;
  *) url=$base/download/$DITHS_VERSION ;;
esac
asset=diths-$os-$arch.tar.gz
bin=${DITHS_INSTALL_DIR:-"$HOME/.local/bin"}
mkdir -p "$bin"
tmp=$(mktemp -d "$bin/.diths.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT

curl -fsSL --retry 3 "$url/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "Cannot download checksums from $url"
expected=$(awk -v file="$asset" '$2 == file { print $1 }' "$tmp/SHA256SUMS")
[ -n "$expected" ] || fail "No $asset in this release"
curl -fsSL --retry 3 "$url/$asset" -o "$tmp/$asset"
if command -v sha256sum >/dev/null; then
  actual=$(sha256sum < "$tmp/$asset")
else
  actual=$(shasum -a 256 < "$tmp/$asset")
fi
[ "${actual%% *}" = "$expected" ] || fail "Checksum mismatch for $asset"
tar -xOzf "$tmp/$asset" diths > "$tmp/diths"
chmod 755 "$tmp/diths"
"$tmp/diths" --version >/dev/null
mv -f "$tmp/diths" "$bin/diths"
echo "Installed $bin/diths"
case ":$PATH:" in
  *":$bin:"*) ;;
  *) echo "Add $bin to your PATH to run diths." ;;
esac
