#!/bin/bash
set -eu
cd "$(dirname "$0")"
export TMPDIR="$PWD"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
libs=()
for lib in KERNEL32 USER32 GDI32 ADVAPI32 SHELL32 WS2_32 IPHLPAPI WINHTTP; do
  sed -n "/^\/\/ $lib$/,/^$/p" desktop.cpp | grep -oE '[a-zA-Z0-9_]+\(' | tr -d '(' > "$tmp/names"
  { echo "LIBRARY $lib.dll"; echo EXPORTS; cat "$tmp/names"; } > "$tmp/lib.def"
  awk '{print ".global "$1"\n"$1": ret"}' "$tmp/names" | as -o "$tmp/stub.o"
  ld -mi386pep --shared --no-insert-timestamp --out-implib "$tmp/$lib.a" -o "$tmp/$lib.dll" "$tmp/stub.o" "$tmp/lib.def"
  libs+=("$tmp/$lib.a")
done
g++ -std=c++17 -Os -Wall -mabi=ms -mno-red-zone -fshort-wchar -fpie -ffreestanding -fno-exceptions -fno-rtti -fno-ident -fno-asynchronous-unwind-tables -fno-jump-tables -fstack-protector-strong -mstack-protector-guard=global -fno-unwind-tables -c desktop.cpp -o "$tmp/app.o"

# The program's icon, as a Windows resource section: Explorer and the Start menu take it from there.
# Layout: directory (types, ids, language) -> data entries -> icon group -> the images from St0r.ico.
le() { od -An -v -tu"$2" -j"$1" -N"$2" St0r.ico | tr -d ' '; }
n=$(le 4 2)
{
  dir() { echo ".long 0,0,0; .short 0,$1"; }  # a directory with $1 numbered entries
  echo '.section .rsrc,"a"; .balign 4; root:'
  dir 2; echo '.long 3,icons-root+0x80000000,14,groups-root+0x80000000'
  echo 'icons:'; dir "$n"; for ((i = 1; i <= n; i++)); do echo ".long $i,icon$i-root+0x80000000"; done
  echo 'groups:'; dir 1; echo '.long 1,group-root+0x80000000'
  for ((i = 1; i <= n; i++)); do echo "icon$i:"; dir 1; echo ".long 0x409,entry$i-root"; done
  echo 'group:'; dir 1; echo '.long 0x409,entry0-root'
  for ((i = 0; i <= n; i++)); do echo "entry$i: .long RSRC+data$i-root,end$i-data$i,0,0"; done
  # The group is the .ico header, with each image's file offset replaced by its resource id.
  echo '.balign 4; data0: .incbin "St0r.ico",0,6'
  for ((i = 1; i <= n; i++)); do echo ".incbin \"St0r.ico\",$((6 + 16 * (i - 1))),12; .short $i"; done
  echo 'end0:'
  for ((i = 1; i <= n; i++)); do
    at=$((6 + 16 * (i - 1)))
    echo ".balign 4; data$i: .incbin \"St0r.ico\",$(le $((at + 12)) 4),$(le $((at + 8)) 4); end$i:"
  done
} > "$tmp/icon.s"
# The entries hold addresses relative to the program's start, which ELF objects cannot express: link once to see where
# the section lands, then again with that address.
link() {
  as --defsym "RSRC=$1" -o "$tmp/icon.o" "$tmp/icon.s"
  ld -mi386pep --subsystem windows:6.0 --no-insert-timestamp --dynamicbase --nxcompat --high-entropy-va --enable-reloc-section -s -e start -o St0r-Desktop.exe "$tmp/app.o" "$tmp/icon.o" "${libs[@]}"
}
section() { objdump -h St0r-Desktop.exe | awk '$2 == ".rsrc" {print $4}'; }
link 0
base=$(objdump -p St0r-Desktop.exe | awk '$1 == "ImageBase" {print $2}')
at=$(section)
link $((16#$at - 16#$base))
[ "$(section)" = "$at" ] || { echo "the resource section moved between links" >&2; exit 1; }
