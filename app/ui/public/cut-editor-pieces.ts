import type { Moment, Piece } from '../../content/cuts.ts'

type VideoPiece = Extract<Piece, { kind: 'vid' }>
export type PieceEdit = Partial<Pick<VideoPiece, 'start' | 'secs' | 'cx' | 'zoom' | 'cy'> & { zoomIn: boolean }>

const MIN_OVERLAP = 0.15
const JOIN_GAP = 0.05
const MIN_REMAINDER = 0.4
const round = (n: number) => Math.round(n * 100) / 100
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
export const end = (p: VideoPiece) => p.start + p.secs

/** Indexes (1-based) of the pieces that use this moment, and the parts of it they use (0..1). */
export function uses(list: readonly Piece[], path: string, m: Pick<Moment, 's' | 'e'>) {
  let numbers: number[] = []
  let parts: [number, number][] = []
  let len = m.e - m.s
  list.forEach((p, i) => {
    if (p.kind !== 'vid' || p.path !== path || overlap(p.start, end(p), m.s, m.e) < MIN_OVERLAP) return
    numbers.push(i + 1)
    parts.push([(Math.max(p.start, m.s) - m.s) / len, (Math.min(end(p), m.e) - m.s) / len])
  })
  return { numbers, parts }
}

/** The framing to use for a new piece of this video: the nearest piece of it that is already framed. */
export function framingFor(pieces: readonly Piece[], current: readonly Piece[], path: string, at: number) {
  let near = [...pieces, ...current]
    .filter((p): p is VideoPiece => p.kind === 'vid' && p.path === path)
    .sort((a, b) => Math.abs(a.start - at) - Math.abs(b.start - at))[0]
  return near ? { cx: near.cx, zoom: near.zoom, cy: near.cy } : { cx: 0.5, zoom: 1, cy: 0.5 }
}

export function addRange(pieces: readonly Piece[], current: readonly Piece[], path: string, a: number, b: number) {
  let next: Piece[] = []
  let first: VideoPiece | undefined
  let focus = -1
  let s = a
  let e = b
  for (let p of pieces) {
    if (p.kind === 'vid' && p.path === path && p.start <= b + JOIN_GAP && end(p) >= a - JOIN_GAP) {
      if (!first) {
        first = p
        focus = next.length
      }
      s = Math.min(s, p.start)
      e = Math.max(e, end(p))
    } else next.push(p)
  }
  if (first) {
    next.splice(focus, 0, { ...first, start: round(s), secs: round(e - s) })
  } else {
    let after = pieces.findLastIndex((p) => p.kind === 'vid' && p.path === path && end(p) <= a + JOIN_GAP)
    let before = pieces.findIndex((p) => p.kind === 'vid' && p.path === path && p.start >= b - JOIN_GAP)
    focus = after >= 0 ? after + 1 : before >= 0 ? before : pieces.length
    next.splice(focus, 0, { kind: 'vid', path, start: round(a), secs: round(b - a), ...framingFor(pieces, current, path, a) })
  }
  return { pieces: next, focus }
}

export function removeRange(pieces: readonly Piece[], focus: number, path: string, a: number, b: number) {
  let kept = pieces[focus]
  let next = pieces.flatMap((p) => {
    if (p.kind !== 'vid' || p.path !== path || overlap(p.start, end(p), a, b) <= 0) return [p]
    let parts: Piece[] = []
    if (a - p.start >= MIN_REMAINDER) parts.push({ ...p, secs: round(a - p.start) })
    if (end(p) - b >= MIN_REMAINDER) parts.push({ ...p, start: round(b), secs: round(end(p) - b) })
    return parts
  })
  return { pieces: next, focus: next.includes(kept) ? next.indexOf(kept) : Math.min(focus, next.length - 1) }
}

export function editPiece(p: Piece, patch: PieceEdit, dur: number): Piece {
  let next = { ...p, ...patch }
  if (next.kind === 'vid') {
    next.start = round(Math.max(0, Math.min(dur - 0.3, next.start)))
    next.secs = round(Math.max(0.3, Math.min(dur - next.start, next.secs)))
    next.zoom = Math.max(1, Math.min(3, next.zoom))
  } else next.secs = round(Math.max(0.3, Math.min(10, next.secs)))
  return next
}

export function movePiece(pieces: readonly Piece[], focus: number, from: number, by: number) {
  let to = from + by
  if (to < 0 || to >= pieces.length) return
  let next = [...pieces]
  ;[next[from], next[to]] = [next[to], next[from]]
  return { pieces: next, focus: focus === from ? to : focus === to ? from : focus }
}

export function removePiece(pieces: readonly Piece[], focus: number, index: number) {
  let next = [...pieces]
  next.splice(index, 1)
  return { pieces: next, focus: Math.min(focus, next.length - 1) }
}
