# angeloocana.com

[Ângelo Ocanã's personal site](https://angeloocana.com): projects, career and hobbies, in English (`/`) and Portuguese (`/pt`). Built with Remix 3, prerendered to static files and hosted on Cloudflare.

## Run locally

Use the Node version in [`.node-version`](.node-version).

```sh
npm ci
npm run dev
```

Open <http://localhost:44100>. The dev server does not publish clip edits by default. Videos and some screenshots are not in Git; see the [clip workflow](scripts/clips/README.md).

`npm test` runs the clip tests with `$PYTHON` or `python3`. They need FFmpeg (including `ffprobe`), NumPy and Pillow.

See [`package.json`](package.json) for other scripts. Before contributing, read [`AGENTS.md`](AGENTS.md) and enable the pre-commit hook with `git config core.hooksPath .githooks`.
