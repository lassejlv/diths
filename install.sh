#!/bin/sh
set -eu

fail() { echo "diths: $*" >&2; exit 1; }

version=${DITHS_VERSION:-${DITH_VERSION:-latest}}
bin=${DITHS_INSTALL_DIR:-${DITH_INSTALL_DIR:-"$HOME/.local/bin"}}
replace=${DITH_YES:-0}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) version=${2:?Missing release tag}; shift ;;
    --dir) bin=${2:?Missing install directory}; shift ;;
    --no-skills) ;;
    --yes|-y) replace=1 ;;
    --help|-h) echo "Usage: install.sh [--version TAG] [--dir PATH] [--yes]"; exit 0 ;;
    *) fail "Unknown argument: $1" ;;
  esac
  shift
done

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
case "$version" in
  latest) url=$base/latest/download ;;
  *[!A-Za-z0-9._-]*) fail "Invalid release tag" ;;
  *) url=$base/download/$version ;;
esac
asset=diths-$os-$arch.tar.gz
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
if [ ! -e "$bin/dith" ] && [ ! -L "$bin/dith" ]; then
  ln -s diths "$bin/dith"
elif [ "$(readlink "$bin/dith" || true)" != diths ]; then
  if [ "$replace" = 1 ] && [ ! -d "$bin/dith" ]; then
    ln -sf diths "$bin/dith"
  else
    echo "Kept existing $bin/dith. Pass --yes to replace it with a link to diths."
  fi
fi
case ":$PATH:" in
  *":$bin:"*) ;;
  *) echo "Add $bin to your PATH to run diths." ;;
esac
