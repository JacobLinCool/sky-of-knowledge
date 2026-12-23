# Deployment

The page consists of static files on GitHub Pages: https://jacoblincool.github.io/sky-of-knowledge/

| Part | Where it is kept | Published by |
| --- | --- | --- |
| Code | the `main` branch | every push to `main` |
| Data | the file `sky-data.tar` of the [`data` release](https://github.com/JacobLinCool/sky-of-knowledge/releases/tag/data) | `scripts/publish-data.sh` |

The data is not in git because it holds the names of real people. The file of the release is replaced with each update,
so somebody who asks to be left out does not stay in an old version. Git would keep the name for ever.

## Publish a change of the code

Push to `main`, or merge a pull request. The [`Site` workflow](../.github/workflows/site.yml) runs the tests, takes the
data from the release, builds the page and publishes it. If a test fails, the old page stays.

## Publish new data

After [`uv run skymap export`](adding-data.md) and a look at the page with `pnpm dev`:

```sh
scripts/publish-data.sh
```

The script uploads the files in `web/public/data` to the repository that `origin` names, and starts the workflow. It
needs Node.js and the [GitHub command line tool](https://cli.github.com), logged in with write access. Follow the
progress with `gh run list --workflow site.yml`.

Browsers may keep the old page for up to ten minutes.

## Set up a copy of your own

1. Fork or copy the repository. In a fork, first switch the workflows on under *Actions*. Then choose **GitHub
   Actions** as the source under *Settings → Pages*.
2. Build the data, or take it from the release of this repository, and run `scripts/publish-data.sh`.
3. Change the addresses that name this repository: `grep -rn "sky-of-knowledge" web/index.html web/src README.md docs`.

The page works below any path and on any host for static files.

## If something goes wrong

| What you see | Probable reason |
| --- | --- |
| The workflow stops at "Get the data" | There is no release named `data` yet, or it has no `sky-data.tar`. Run `scripts/publish-data.sh` |
| "Could not load the sky. This page reads data format …" | Code and data do not fit together. Export the data again with the present code |
| "Could not load the sky", with other words after it | A file is missing or damaged. Look at the network tab of the browser |
| The page is old | Wait ten minutes, then load it again without the cache |
