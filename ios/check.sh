#!/bin/sh
set -eu
cd "$(dirname "$0")"
test -s STUB/www/app.js || {
  echo "Missing iPhone assets. Run npm run ios:build in the STUB repository first." >&2
  exit 1
}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/stub-ios.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
plutil -lint STUB/Info.plist
MACOSX_DEPLOYMENT_TARGET=13.0 xcrun --sdk macosx swiftc -parse-as-library -swift-version 5 \
  STUB/PhoneStore.swift STUB/Connection.swift Tests/ProtocolCheck.swift -o "$tmp/protocol-check"
if [ "${1:-}" = "--integration" ]; then
  node ../scripts/remote-swift.mjs "$tmp/protocol-check"
else
  "$tmp/protocol-check"
fi
xcodebuild -project STUB.xcodeproj -scheme STUB -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$tmp/build" \
  CODE_SIGNING_ALLOWED=NO build
app="$tmp/build/Build/Products/Debug-iphonesimulator/STUB.app"
test -x "$app/STUB"
for name in app.js app.css index.html LICENSES.txt; do
  cmp "$app/www/$name" "STUB/www/$name"
done
echo "PASS iPhone Simulator build and embedded interface"
