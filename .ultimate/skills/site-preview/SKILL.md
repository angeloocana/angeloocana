---
name: site-preview
description: Put a branch's built angeloocana.com on Ângelo's phone, over the tailnet, kept alive by launchd so it survives Ultimate restarts. Use whenever a branch asks Ângelo to look at a preview of the site.
---

# Site preview for Ângelo's phone

Ângelo checks previews on his phone. Links broke four times: twice they were `localhost`, twice the
preview server died with the host. `preview.sh` fixes both: it builds `dist/`, serves it with
`wrangler dev` (what `npm run preview` runs: Cloudflare's static assets with the `_headers` CSP, the 404
page, `/media` from the real R2 bucket) under a temporary user launchd agent, and exposes it with
`tailscale serve` on the Mac's tailnet hostname.

```sh
S=.ultimate/skills/site-preview/preview.sh
$S start "$PWD"          # build, serve, expose; picks a free port in 8460-8499, prints the HTTPS link
$S start "$PWD" 8461     # or name the port (never 44144, never one another preview holds)
$S check 8461            # / and /pt/ answer 200 with the CSP from the tailnet hostname; nonzero otherwise
$S stop 8461             # remove the agent and the mapping, confirm the link no longer answers
$S list                  # previews running now
```

The agent is `com.angeloocana.preview-<worktree>-<port>`; worktrees are named after their conversation.
Its log is in `~/Library/Logs/`. After changing the branch, run `start` again on a new port (or `stop`
then `start`): the server serves `dist/` as it was built.

## Asking Ângelo

1. Run `check <port>` right before the card, and again before every re-ask. Never send a link that
   failed it, and never send a `localhost` or `127.0.0.1` link.
2. Attach every screenshot the card mentions, labelled (`Home, iPhone width`), at most 4 per message;
   send more in a follow-up message.
3. Say in the card that a 200 from the Mac doesn't prove his phone can reach the link: if it doesn't
   open, his phone may be off the tailnet.
4. Run `stop <port>` once he answers, approval or not, and before you submit.

Never touch port 44144 (the review server) or `~/dev/angeloocana-media`. Check `uptime` before `start`:
it runs a full build.
