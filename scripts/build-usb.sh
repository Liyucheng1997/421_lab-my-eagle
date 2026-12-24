#!/bin/bash
# 编译 Mac 版的 iPhone / iPad 数据线小程序（Apple 芯片 + Intel 通用），输出到 usb/bin/MagpieUsb
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p usb/bin
for arch in arm64 x86_64; do
  xcrun swiftc -O -swift-version 5 -target "$arch-apple-macos12.0" -o "usb/bin/MagpieUsb-$arch" usb/MagpieUsb.swift
done
lipo -create usb/bin/MagpieUsb-arm64 usb/bin/MagpieUsb-x86_64 -output usb/bin/MagpieUsb
rm usb/bin/MagpieUsb-arm64 usb/bin/MagpieUsb-x86_64
lipo -archs usb/bin/MagpieUsb
