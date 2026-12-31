---
title: How trying Blood made my TypeScript 70× faster
date: '2026-12-30'
shareImage: /posts/blood-vs-typescript/timings.png
shareImageAlt: 'Median time to choose a move in WebKit on a Mac, including worker startup. Original TypeScript: 1,895 ms. Blood: 25 ms. Optimized TypeScript: 27 ms.'
tags:
  - AI
  - TypeScript
  - Blood
---

I asked Ultimate, my AI coding assistant, to try [Blood](https://blood-lang.org/) on the computer player in [Jump Over Jump](https://jumpoverjump.com/), a board game I'm rebuilding with AI.

The original TypeScript took 1,895 ms to choose a move. Blood took 25 ms.

Pretty impressive! Except the agents had made several optimizations while writing the Blood version. When they applied those same optimizations to TypeScript, it took **27 ms**.

<img src="/posts/blood-vs-typescript/timings.png" width="1200" height="630" alt="Median time to choose a move, including worker startup: 1,895 ms in the original TypeScript, 25 ms in Blood and 27 ms in the optimized TypeScript." />

Which brings me to a question I've been wanting to ask my AI:

**Why didn't you write it that way the first time?**

Looking at the original code, I can see how we got there.

When you move a piece, the game creates a new state, keeping the previous one intact. The computer uses that same code to figure out which move to play.

Makes sense. Why maintain two implementations of the same rules?

Well, you move one piece per turn. The computer might try 120,000 moves before deciding which one to play.

That's a lot of copying.

The optimized version moves a piece, explores the possibilities and puts it back. It also uses a more compact representation of the board and avoids recalculating scores.

<img src="/posts/blood-vs-typescript/jump.png" width="1200" height="660" loading="lazy" alt="The bot jumps the white piece over the black piece, then puts the white piece back on its starting square. The black piece stays in place." />

What I find interesting is that the original computer player had won all 36 games we tested against its predecessors. We had even tested performance. But we'd given it 1.1 seconds to think, and it was taking 1.1 seconds to think.

We were measuring how well it played in a given time. We should've also measured how long it took to do a given amount of work.

That's something I'd like my coding agents to consider before calling a feature done:

> Show me the most frequently executed part of this code. What are we doing thousands of times that we could avoid?

---

*The timings are medians from WebKit on my Mac, including browser worker startup. Neither optimization has been released yet.*
