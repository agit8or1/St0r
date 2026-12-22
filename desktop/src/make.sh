#!/bin/bash
set -eu
cd "$(dirname "$0")"
export TMPDIR="$PWD"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
libs=()
for lib in KERNEL32 USER32 GDI32 ADVAPI32 SHELL32 WS2_32 IPHLPAPI; do
  sed -n "/^\/\/ $lib$/,/^$/p" desktop.cpp | grep -oE '[a-zA-Z0-9_]+\(' | tr -d '(' > "$tmp/names"
  { echo "LIBRARY $lib.dll"; echo EXPORTS; cat "$tmp/names"; } > "$tmp/lib.def"
  awk '{print ".global "$1"\n"$1": ret"}' "$tmp/names" | as -o "$tmp/stub.o"
  ld -mi386pep --shared --no-insert-timestamp --out-implib "$tmp/$lib.a" -o "$tmp/$lib.dll" "$tmp/stub.o" "$tmp/lib.def"
  libs+=("$tmp/$lib.a")
done
g++ -std=c++17 -Os -Wall -mabi=ms -mno-red-zone -fshort-wchar -fpie -ffreestanding -fno-exceptions -fno-rtti -fno-ident -fno-asynchronous-unwind-tables -fno-jump-tables -fstack-protector-strong -mstack-protector-guard=global -fno-unwind-tables -c desktop.cpp -o "$tmp/app.o"
ld -mi386pep --subsystem windows:6.0 --no-insert-timestamp --dynamicbase --nxcompat --high-entropy-va --enable-reloc-section -s -e start -o St0r-Desktop.exe "$tmp/app.o" "${libs[@]}"
