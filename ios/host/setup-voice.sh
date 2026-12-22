#!/bin/bash
# Download the optional English whisper.cpp model. Never replace an existing model.
set -euo pipefail
dir="$HOME/.cache/whisper-cpp"
model="$dir/ggml-base.en.bin"
hash=a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002
check() { echo "$hash  $1" | shasum -a 256 -c -; }
command -v whisper-cli >/dev/null || { echo "Install whisper-cli first: brew install whisper.cpp" >&2; exit 1; }
mkdir -p "$dir"
if [[ -e "$model" ]]; then check "$model"; exit; fi
tmp=$(mktemp "$dir/model.XXXXXX")
trap 'rm -f "$tmp"' EXIT
curl -fL --retry 2 -o "$tmp" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
check "$tmp"
mv -n "$tmp" "$model"
