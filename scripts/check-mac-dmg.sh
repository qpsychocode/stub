#!/bin/bash
# Verify a distribution image without changing /Applications or launching its code.
set -euo pipefail
if [[ $# != 2 || ! -f "$2" ]]; then
  echo "Usage: bash scripts/check-mac-dmg.sh arm64|x64 path/to/STUB.dmg" >&2
  exit 2
fi
case "$1" in
  arm64) cpu=arm64 ;;
  x64) cpu=x86_64 ;;
  *) exit 2 ;;
esac
image="$2"
root="$(mktemp -d "${TMPDIR:-/tmp}/stub-install.XXXXXXXX")"
mount="$root/image"
app="$root/Applications/STUB.app"
mkdir "$mount" "$root/Applications"
sw_vers -productVersion
shasum -a 256 "$image"
hdiutil verify "$image"
if [[ "${STUB_REQUIRE_NOTARY:-false}" == true ]]; then
  codesign --verify --strict "$image"
  xcrun stapler validate "$image"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$image"
fi
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"' EXIT
[[ -d "$mount/STUB.app" && ! -L "$mount/STUB.app" ]]
[[ "$(readlink "$mount/Applications")" == /Applications ]]
ditto "$mount/STUB.app" "$app"
hdiutil detach "$mount"
trap - EXIT
plist="$app/Contents/Info.plist"
[[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == com.qpsycho.stub ]]
echo "STUB $(plutil -extract CFBundleShortVersionString raw "$plist"), minimum macOS $(plutil -extract LSMinimumSystemVersion raw "$plist")"
[[ -x "$app/Contents/MacOS/STUB" ]]
lipo "$app/Contents/MacOS/STUB" -verify_arch "$cpu"
codesign --verify --deep --strict --verbose=2 "$app"
codesign --display --verbose=2 "$app"
if [[ "${STUB_REQUIRE_NOTARY:-false}" == true ]]; then
  codesign --verify --strict -R='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' "$app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
else
  echo "Local integrity check only. Gatekeeper acceptance is not established."
fi
if [[ -n "${GITHUB_ENV:-}" ]]; then
  echo "STUB_TEST_APP=$app" >> "$GITHUB_ENV"
fi
