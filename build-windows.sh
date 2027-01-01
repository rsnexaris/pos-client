#!/bin/bash
# Build a clean, Windows-only source bundle. Network access requires an explicit option.
set -euo pipefail
cd "$(dirname "$0")"
root="$PWD"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
src="$stage/source"
mkdir -p "$src"/{app/windows/runner/resources,app/windows/flutter,tools,.github/workflows} "$root/dist"
cp app/{pubspec.yaml,pubspec.lock,analysis_options.yaml} "$src/app/"
cp -R app/lib app/test "$src/app/"
cp app/windows/CMakeLists.txt "$src/app/windows/"
cp app/windows/flutter/{CMakeLists.txt,generated_plugin_registrant.cc,generated_plugin_registrant.h,generated_plugins.cmake} "$src/app/windows/flutter/"
cp app/windows/runner/{CMakeLists.txt,*.cpp,*.h,*.rc,*.manifest} "$src/app/windows/runner/"
cp app/windows/runner/resources/*.ico "$src/app/windows/runner/resources/"
cp build-windows.sh build-installer.cmd "$src/"
cp tools/{windows-release.ps1,windows-installer.iss} "$src/tools/"
cp .github/workflows/windows.yml "$src/.github/workflows/"
cd "$src"
if [[ -n "$(find . -type l -print)" ]]; then echo 'Remove symbolic links before staging.' >&2; exit 1; fi
if [[ -n "$(find app/lib app/test -type f ! -name '*.dart' ! -name '.DS_Store' -print)" ]]; then
  echo 'Unexpected non-Dart files in app/lib or app/test. Inspect before upload.' >&2; exit 1
fi
find . -name .DS_Store -delete
if [[ $# -eq 0 || "$1" == --local ]]; then
  COPYFILE_DISABLE=1 zip -q -r "$stage/source.zip" app tools .github build-windows.sh build-installer.cmd
  mv "$stage/source.zip" "$root/dist/Windows-build-source.zip"
  echo "Windows VM source package: $root/dist/Windows-build-source.zip"
  echo 'Extract on Windows. Install Inno Setup 6.3+ and double-click build-installer.cmd to create the standalone installer.'
  exit 0
fi
if [[ $# -ne 2 || ! "$2" =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$ || ( "$1" != --private && "$1" != --create-private ) ]]; then
  echo 'Usage: ./build-windows.sh [--local | --create-private OWNER/REPO | --private OWNER/REPO]' >&2; exit 2
fi
command -v gh >/dev/null || { echo 'Install the GitHub CLI with brew install gh and run gh auth login --scopes workflow.' >&2; exit 1; }
gh auth status --hostname github.com >/dev/null
repo="$2"
if [[ "$1" == --create-private ]]; then
  gh repo create "$repo" --private
fi
[[ "$(gh repo view "$repo" --json visibility --jq .visibility)" == PRIVATE ]] || { echo 'Only private repositories are supported.' >&2; exit 1; }
branch="windows-build/$(date -u +%Y%m%d-%H%M%S)-$$"
git init -q
git checkout -q -b "$branch"
git add -- app tools .github build-installer.cmd
git -c user.name='Restaurant POS' -c user.email='build@localhost' commit -qm "Build Windows cashier and kitchen terminals $branch"
sha=$(git rev-parse HEAD)
git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push "https://github.com/$repo.git" "HEAD:refs/heads/$branch"
echo "Watching https://github.com/$repo/actions"
run=''
for ((i=0;i<40;i++)); do
  run=$(gh run list -R "$repo" --commit "$sha" --event push --json databaseId,workflowName --jq '.[] | select(.workflowName=="Cashier and kitchen for Windows") | .databaseId' | head -1)
  [[ -n "$run" ]] && break
  sleep 3
done
[[ -n "$run" ]] || { echo 'No build started. Check private repository Actions permissions.' >&2; exit 1; }
gh run watch "$run" -R "$repo" --exit-status --interval 10
gh run download "$run" -R "$repo" --name Restaurant-POS-Windows-x64 --dir "$stage/result"
file=Restaurant-POS-Windows-x64.zip
unzip -tq "$stage/result/$file"
unzip -Z1 "$stage/result/$file" > "$stage/files"
for required in restaurant_pos.exe flutter_windows.dll data/app.so data/icudtl.dat; do
  grep -Fxq "$required" "$stage/files" || { echo "Missing $required" >&2; exit 1; }
done
mv "$stage/result/$file" "$root/dist/$file"
shasum -a 256 "$root/dist/$file"
