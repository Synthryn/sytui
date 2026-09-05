#!/bin/sh
set -eu

: "${SYTUI_GNU_TOOLCHAIN_ROOT:?missing authenticated GNU producer root}"
: "${SYTUI_GNU_MACHINE:?missing authenticated GNU producer machine}"

export PATH="$SYTUI_GNU_TOOLCHAIN_ROOT/usr/bin"
export LD_PRELOAD="$SYTUI_GNU_TOOLCHAIN_ROOT/usr/lib64/libbfd-2.30-128.el8_10.so"

output=""
previous=""
for argument in "$@"; do
  if [ "$previous" = "-o" ]; then
    output="$argument"
    break
  fi
  previous="$argument"
done
test -n "$output"

"$SYTUI_GNU_TOOLCHAIN_ROOT/usr/bin/gcc" \
  -fno-use-linker-plugin \
  "-B$SYTUI_GNU_TOOLCHAIN_ROOT/usr/libexec/gcc/$SYTUI_GNU_MACHINE/8/" \
  "-B$SYTUI_GNU_TOOLCHAIN_ROOT/usr/lib/gcc/$SYTUI_GNU_MACHINE/8/" \
  "-B$SYTUI_GNU_TOOLCHAIN_ROOT/usr/bin/" \
  "--sysroot=$SYTUI_GNU_TOOLCHAIN_ROOT" \
  -fuse-ld=bfd \
  "$@"

"$SYTUI_GNU_TOOLCHAIN_ROOT/usr/bin/objcopy" \
  --strip-all \
  --remove-section=.comment \
  --remove-section=.gnu.build.attributes \
  "$output"
