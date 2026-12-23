#!/bin/sh
# Uploads the data files of the page to the "data" release and publishes the page again.
# Run it after `uv run skymap export`. It needs Node.js and the GitHub command line tool, logged in.
set -eu

cd "$(dirname "$0")/.."
test -f web/public/data/manifest.json || {
  echo "No data in web/public/data. Run: cd pipeline && uv run skymap export" >&2
  exit 1
}

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
manifest() {
  node -p "const manifest = JSON.parse(fs.readFileSync('web/public/data/manifest.json', 'utf8')); $1"
}
# Only the files that the manifest names. An older one could still hold somebody who asked to be left out.
files=$(manifest "Object.values(manifest.files).join(' ')")
test -n "$files"
# macOS would add files of its own to the archive.
COPYFILE_DISABLE=1 tar -c -f "$folder/sky-data.tar" -C web/public/data manifest.json $files

date=$(manifest "manifest.dataDate")
notes="Data files of the page, made from the DBLP tables of $date (CC0). Each update replaces this file."
# In the clone of a fork, gh would otherwise choose the repository that it was forked from.
GH_REPO=$(gh repo view "$(git remote get-url origin)" --json nameWithOwner --jq .nameWithOwner)
export GH_REPO
if gh release view data >/dev/null 2>&1; then
  gh release edit data --notes "$notes"
else
  gh release create data --title "Data files" --notes "$notes" --latest=false
fi
gh release upload data "$folder/sky-data.tar" --clobber
gh workflow run site.yml --ref main
echo "Uploaded. The page is published in a few minutes: gh run list --workflow site.yml"
