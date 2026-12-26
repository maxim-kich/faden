#!/bin/sh
# Builds dictation's engine, tinyasr, as Faden serves it: tinyasr.wasm, and
# tinyasr-relaxed.wasm for browsers with relaxed SIMD.
#
#   ./build-wasm.sh <tinyasr's source> <folder for the two files>
#
# Needs Rust 1.101.0 with the wasm32-unknown-unknown target. tinyasr has no
# dependencies. Another Rust version works too, but gives other bytes.
set -eu
source=$(cd "$1" && pwd)
mkdir -p "$2"
out=$(cd "$2" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cargo_home=${CARGO_HOME:-$HOME/.cargo}

build() {
  # The builder's own folders stay out of the file.
  RUSTFLAGS="-C target-feature=$1 --remap-path-prefix=$source=/tinyasr --remap-path-prefix=$cargo_home=/cargo" \
    CARGO_PROFILE_RELEASE_TRIM_PATHS=none \
    cargo build --offline --release --target wasm32-unknown-unknown \
    --manifest-path "$source/web/wasm/Cargo.toml" --target-dir "$work/$2"
  cp "$work/$2/wasm32-unknown-unknown/release/tinyasr_web.wasm" "$out/$2.wasm"
}
build +simd128 tinyasr
build +simd128,+relaxed-simd tinyasr-relaxed
