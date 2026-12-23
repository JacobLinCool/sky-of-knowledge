#!/bin/sh
# Uploads the data files of the page to the "data" release and publishes the page again.
# Run it after `uv run skymap export`. It needs the GitHub command line tool, logged in.
set -eu

cd "$(dirname "$0")/.."
test -f web/public/data/manifest.json || {
  echo "No data in web/public/data. Run: cd pipeline && uv run skymap export" >&2
  exit 1
}

folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
# Only the files that the manifest names. An older one could still hold somebody who asked to be left out.
files=$(sed -n '/"files"/,/}/s/.*: "\(.*\)".*/\1/p' web/public/data/manifest.json)
test -n "$files"
# macOS would add files of its own to the archive.
COPYFILE_DISABLE=1 tar -c -f "$folder/sky-data.tar" -C web/public/data manifest.json $files

date=$(sed -n 's/.*"dataDate": "\(.*\)".*/\1/p' web/public/data/manifest.json)
notes="Data files of the page, made from the DBLP tables of $date (CC0). Each update replaces this file."
if gh release view data >/dev/null 2>&1; then
  gh release edit data --notes "$notes"
else
  gh release create data --title "Data files" --notes "$notes" --latest=false
fi
gh release upload data "$folder/sky-data.tar" --clobber
gh workflow run site.yml --ref main
echo "Uploaded. The page is published in a few minutes: gh run list --workflow site.yml"
