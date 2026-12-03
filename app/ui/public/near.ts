// Starts a game once, the first time any element matching `selector` comes within a screen of view (either
// way: the games sit in rows that scroll sideways). Its code is imported only then, not with the page, and
// it starts only if the page is still mounted once the import has come: an unmount during the download
// already ran its cleanup, so a start after it would leave timers and observers behind. A failed import (a
// dropped chunk on a flaky phone network) watches again after a pause that doubles each time, so the game
// still starts on the next approach without hammering a dead network.
export function whenNear(selector: string, signal: AbortSignal, load: () => Promise<(signal: AbortSignal) => unknown>) {
  let targets = [...document.querySelectorAll(selector)]
  if (!targets.length) return
  let pause = 2000
  let watch = () => { if (!signal.aborted) for (let el of targets) near.observe(el) }
  let near = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    near.disconnect()
    if (signal.aborted) return
    load().then((play) => { if (!signal.aborted) play(signal) }, () => {
      setTimeout(watch, pause)
      pause *= 2
    })
  }, { rootMargin: '100% 100%' })
  watch()
  signal.addEventListener('abort', () => near.disconnect())
}
