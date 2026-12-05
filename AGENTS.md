# angeloocana.com agent guide

- **This repo is public.** Never commit secrets, `.env` files, raw footage, screenshots, the clip catalogue, review notes or other personal data. The Instagram export contains locations and names. No @mentions in public captions. Check the frame before approving: prefer footage of Ângelo, never use strangers' children, and don't make strangers the subject. Ângelo's own daughter may appear with his approval.
- **Protect the review setup.** Leave `~/dev/angeloocana` on `master` and clean. Work in a separate worktree. Don't stop the always-on review server or take port `44144`. Don't move or delete the shared media folder `~/dev/angeloocana-media`.
- **Ask first** before anything hard to undo outside the repo, including DNS or hosting changes and media deletion.
- **Ship through `master`.** Open a PR and merge; pushes to `master` deploy through Workers Builds. The exception is the always-on review server: its publisher can push an isolated commit of `app/content/clips.json` and `app/content/media.json` to `origin/master`. Staging a cut is private; approving it there can publish it.

## Keep these decisions

- Render clip posters first and mount videos only near view. A video element per clip made Safari on iPhone close the page.
- Keep `public/sw.js` and `/offline-plugin-app-shell-fallback/` until 2027 so returning visitors can get out of Gatsby's old offline cache.
- Keep `legacy/resumes/` in Git until Ângelo replaces the resumes. He chose to keep them; they aren't deployed.

## References

- [Project scripts](package.json) and [clip workflow and publisher recovery](scripts/clips/README.md).
- [Recut model](formal/recut-transaction/README.md) and [release model](formal/review-release/README.md).
- Skills: [Remix](.agents/skills/remix/SKILL.md), [verify review release](.agents/skills/verify-review-release/SKILL.md), and [preview on Ângelo's phone](.ultimate/skills/site-preview/SKILL.md).
