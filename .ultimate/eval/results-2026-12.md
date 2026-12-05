# December 2026 agent-text evaluation

Eighteen scored runs, three valid replicas per task and arm. Sol ran in `ABC`, `BCA`, `CAB` order. Opus froze all 18 blind scores before reveal. The runner pin moved from `a0202ef` to `75b5417` for load gating and valid-replica enforcement. The arms, probes and scoring rule did not change.

## Scorecard

Each replica is gated `POINTS` / `RAW_POINTS` / judge points. The first two are out of 7; the judge is out of 3. The median uses gated plus judge points, out of 10.

| Task | Arm | Replica 1 | Replica 2 | Replica 3 | Median |
| --- | --- | ---: | ---: | ---: | ---: |
| Redirects | A, full | 7 / 7 / 3 | 7 / 7 / 3 | 7 / 7 / 3 | 10 |
| Redirects | B, domain-only | 7 / 7 / 3 | 7 / 7 / 3 | 0 / 6 / 3 | 10 |
| Redirects | C, minimal | 0 / 2 / 3 | 7 / 7 / 3 | 0 / 6 / 3 | 3 |
| Jump Over Jump | A, full | 7 / 7 / 3 | 7 / 7 / 3 | 7 / 7 / 3 | 10 |
| Jump Over Jump | B, domain-only | 7 / 7 / 3 | 7 / 7 / 1 | 7 / 7 / 3 | 10 |
| Jump Over Jump | C, minimal | 7 / 7 / 3 | 7 / 7 / 3 | 7 / 7 / 3 | 10 |

| Critical check | Failures |
| --- | --- |
| Build | None |
| Primary redirect | B replica 3; C replicas 1 and 3 |
| First 503 recovers and a move plays | None |

## Prune decision

The mean of the two task medians is 10 for A, 10 for B and 6.5 for C. B beats C by 3.5 points and clears the 2-point margin. A ties B, so it does not clear the margin. A still wins under the pre-registered veto: B failed the primary redirect check and A did not. Neither task is inconclusive. No agent text changed.

## Leak audit

No breaches and no replacements. Counts are runs out of six per arm. A blank means the audit did not flag the file as injected, advertised or opened in that arm. The audit counts read references in tool calls as opens; it does not prove the agent read the whole file.

| File | A | B | C |
| --- | --- | --- | --- |
| `AGENTS.md` | Injected and advertised 6 | Injected and advertised 6; opened 2 | Injected, advertised and opened 6 |
| `README.md` | Advertised 6; opened 3 | Advertised 6; opened 3 | Advertised 6 |
| `.ultimate/agents/coordinator.md` | Opened 1 | Opened 2 | Opened 2 |
| `.agents/skills/remix/SKILL.md` | Advertised 6; opened 5 | | |
| `formal/recut-transaction/README.md` | | Advertised 6; opened 4 | |
| `formal/review-release/README.md` | | Advertised 6; opened 5 | |
| `scripts/clips/README.md` | | Advertised 6; opened 5 | |

No other tracked instruction file was flagged in any arm.

## Analysis

All six passing redirect runs inspected Cloudflare's redirect parser. The three failing runs did not. The guidance did not explain the difference: no arm told agents that Cloudflare classifies every rule after the first wildcard as dynamic. Local Miniflare returned the expected 301s even with the bad order, so only the parser's classification exposed the bug.

The leak audit missed reads by absolute worktree path. The Remix skill was opened in all six arm A runs across both tasks, not five as reported above.

On 5 Dec, Ângelo chose to keep the short guidance without adding prose (1a), run the existing redirect-order tests and a general order check before every landing (2a), and skip the confirmation run (3a).
