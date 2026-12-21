#!/usr/bin/env bash
# Build CineFree.ipa trên macOS (không ký - unsigned).
# Dùng: bash build-ipa.sh
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "❌ Không tìm thấy xcodebuild. Script này chỉ chạy trên macOS có Xcode."
  echo "   → Dùng GitHub Actions (.github/workflows/build-ios.yml) thay thế."
  exit 1
fi

echo "▶ 1/6 Cài dependencies..."
npm install --legacy-peer-deps

echo "▶ 2/6 Tạo project iOS (expo prebuild)..."
npx expo prebuild --platform ios --clean

echo "▶ 3/6 Cấu hình NODE_BINARY..."
echo "export NODE_BINARY=$(command -v node)" > ios/.xcode.env.local

echo "▶ 4/6 pod install..."
(cd ios && pod install --repo-update)

WORKSPACE="$(cd ios && ls -d *.xcworkspace | head -1)"
SCHEME="$(basename "$WORKSPACE" .xcworkspace)"
echo "   workspace=$WORKSPACE scheme=$SCHEME"

echo "▶ 5/6 xcodebuild archive..."
mkdir -p build
xcodebuild \
  -workspace "ios/$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -archivePath "$PWD/build/CineFree.xcarchive" \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  archive

APP_DIR="$PWD/build/CineFree.xcarchive/Products/Applications/CineFree.app"

if [ ! -f "$APP_DIR/main.jsbundle" ] || [ ! -s "$APP_DIR/main.jsbundle" ]; then
  echo "   main.jsbundle chưa có → đóng gói JS bundle..."
  npx expo export:embed \
    --platform ios \
    --dev false \
    --reset-cache \
    --entry-file index.ts \
    --bundle-output "$APP_DIR/main.jsbundle" \
    --assets-dest "$APP_DIR"
fi

codesign --force --deep --sign - "$APP_DIR" || true

echo "▶ 6/6 Đóng gói IPA..."
rm -rf build/Payload build/CineFree.ipa
mkdir -p build/Payload
cp -r "$APP_DIR" build/Payload/
(cd build && zip -r -y CineFree.ipa Payload && rm -rf Payload)

echo
echo "✅ Xong: $PWD/build/CineFree.ipa"
echo "   Cài bằng TrollStore / Esign / Scarlet / Sideloadly / AltStore."
