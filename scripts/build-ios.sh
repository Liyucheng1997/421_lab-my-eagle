#!/bin/bash
# 编译 iPhone / iPad 端（只能在 Mac 上，需要 Xcode）。
#   scripts/build-ios.sh             → dist/Magpie-Phone-iOS-<版本>.ipa，没有签名，由 AppDrop 用安装者自己的 Apple ID 签
#   scripts/build-ios.sh simulator   → dist/ios-simulator/Magpie.app，给 tests/ios-sim.mjs 用
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${1:-device}" = simulator ]; then
  sdk=iphonesimulator platform=iPhoneSimulator target=arm64-apple-ios16.0-simulator out=dist/ios-simulator
else
  sdk=iphoneos platform=iPhoneOS target=arm64-apple-ios16.0 out=dist/ios/Payload
fi
app="$out/Magpie.app"
rm -rf "$out"
mkdir -p "$app"

link=()
if [ $sdk = iphonesimulator ]; then
  # 模拟器里的应用没有正式签名，钥匙串要靠这一段才能用
  cat > "$out/entitlements.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>application-identifier</key><string>TEST.io.github.liyucheng1997.magpie.phone</string></dict></plist>
EOF
  link=(-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$out/entitlements.plist")
fi
xcrun -sdk $sdk swiftc -O -swift-version 5 -parse-as-library -module-name Magpie -target $target \
  ${link[@]+"${link[@]}"} -o "$app/Magpie" ios/Magpie/*.swift

plist="$app/Info.plist"
cp ios/Magpie/Info.plist "$plist"
version=$(plutil -extract CFBundleShortVersionString raw "$plist")
sdkver=$(xcrun -sdk $sdk --show-sdk-version)
plutil -replace CFBundleVersion -string "$(date -u +%Y%m%d%H%M)" "$plist"
plutil -replace CFBundleSupportedPlatforms -json "[\"$platform\"]" "$plist"
plutil -replace DTPlatformName -string $sdk "$plist"
plutil -replace DTPlatformVersion -string "$sdkver" "$plist"
plutil -replace DTSDKName -string "$sdk$sdkver" "$plist"
plutil -convert binary1 "$plist"
printf 'APPL????' > "$app/PkgInfo"

icon() { sips -z "$1" "$1" ios/icon.png --out "$app/$2.png" > /dev/null; }
icon 120 AppIcon60x60@2x
icon 180 AppIcon60x60@3x
icon 152 AppIcon76x76@2x~ipad
icon 167 AppIcon83.5x83.5@2x~ipad

if [ $sdk = iphonesimulator ]; then
  codesign --force --sign - "$app"
  echo "$app"
else
  ipa="Magpie-Phone-iOS-$version.ipa"
  rm -f "dist/$ipa"
  (cd dist/ios && zip -qry "../$ipa" Payload)
  echo "dist/$ipa"
fi
