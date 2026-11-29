import { ArrowUpRight, Check, TriangleAlert, X } from '@lucide/solid'
import { dynamic } from '@solidjs/web'
import { createMemo, Show } from 'solid-js'
import { cn, defineWebExtension, docRef, useDocOf } from '@/sdk/solid'
import type { SolidEntryProps } from '@/sdk/solid'
import { GITHUB_REPO, RECEIPT_DOC, RECEIPT_KIND } from './receipt.ts'
import type { Receipt, ReceiptEntryData, ReceiptHistory, ReceiptState } from './receipt.ts'

const Receipts = docRef<ReceiptHistory>(RECEIPT_DOC)
/** The standing agents' index (owned by subagents), read by kind so this folder imports no other extension. */
const STANDING = 'ultimate.standing-agents'

type Tone = 'pending' | 'live' | 'failed' | 'stopped'
const tones = {
  pending: { border: 'border-l-brand/60', color: 'text-brand', icon: undefined },
  live: { border: 'border-l-success/70', color: 'text-success', icon: Check },
  failed: { border: 'border-l-error/70', color: 'text-error', icon: X },
  stopped: { border: 'border-l-warning/70', color: 'text-warning', icon: TriangleAlert },
}
const states: Record<ReceiptState, { tone: Tone; label: string }> = {
  checking: { tone: 'pending', label: 'checking push' },
  'not pushed': { tone: 'stopped', label: 'not pushed' },
  waiting: { tone: 'pending', label: 'building' },
  'build failed': { tone: 'failed', label: 'build failed' },
  'build passed': { tone: 'pending', label: 'build passed · going live' },
  live: { tone: 'live', label: 'live' },
  'timed out': { tone: 'stopped', label: 'timed out' },
  stopped: { tone: 'stopped', label: 'stopped' },
}
const showsChecks = new Set<ReceiptState>(['build failed', 'timed out'])
const isSha = (sha: string) => /^[0-9a-f]{7,40}$/i.test(sha)

function ExternalLink(props: { href: string; title: string; children: string }) {
  return (
    <a
      class="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      href={props.href}
      rel="noreferrer"
      target="_blank"
      title={props.title}
    >
      {props.children}
      <ArrowUpRight class="size-3 opacity-60" />
    </a>
  )
}

function ReceiptCard(props: SolidEntryProps) {
  const data = () => (props.entry.data ?? {}) as Partial<ReceiptEntryData>
  const doc = useDocOf(() => props.entry.conversationId, Receipts)
  const receipt = createMemo<Receipt>(() => {
    const submission = data().submission
    const row = submission === undefined ? undefined : doc()?.receipts[submission]
    return row ?? { state: 'checking', detail: '' }
  })
  const state = () => states[receipt().state] ?? states.checking
  const tone = () => tones[state().tone]
  const Icon = dynamic(() => tone().icon)
  const sha = () => (isSha(data().sha ?? '') ? data().sha : undefined)
  const commit = () => `https://github.com/${GITHUB_REPO}/commit/${sha()}`
  return (
    <section
      aria-label={`Deployment${sha() ? ` ${sha()?.slice(0, 7)}` : ''}: ${state().label}`}
      class={cn(
        'min-w-0 rounded-md border border-l-2 border-border bg-muted/20 px-3 py-2 font-mono text-[12px]',
        tone().border,
      )}
      data-live-release={receipt().state}
    >
      <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span class="flex size-3.5 shrink-0 items-center justify-center">
          <Show
            when={tone().icon}
            fallback={<span class="size-1.5 animate-pulse-dot rounded-full bg-brand" />}
          >
            <Icon class={cn('size-3.5', tone().color)} />
          </Show>
        </span>
        <span class="shrink-0 text-muted-foreground">deploy</span>
        <span class={cn('min-w-0', tone().color)}>{state().label}</span>
        <Show when={sha()}>
          {(full) => (
            <ExternalLink href={commit()} title={`Commit ${full()} on GitHub`}>
              {full().slice(0, 7)}
            </ExternalLink>
          )}
        </Show>
        <Show when={sha() && showsChecks.has(receipt().state)}>
          <span class="ml-auto">
            <ExternalLink href={`${commit()}/checks`} title="The commit's checks on GitHub">
              checks
            </ExternalLink>
          </span>
        </Show>
      </div>
      <Show when={receipt().detail}>
        {(detail) => (
          <p class="mt-1 pl-5.5 text-muted-foreground break-words [overflow-wrap:anywhere]">
            {detail()}
          </p>
        )}
      </Show>
    </section>
  )
}

export default defineWebExtension({
  entries: { [RECEIPT_KIND]: ReceiptCard },
  compact: {
    when: (conversation, docs) =>
      (docs[STANDING] as Record<string, unknown> | null | undefined)?.ultimate === conversation.id,
    docs: [STANDING],
    thread: (row) => row.entry.kind === RECEIPT_KIND || 'hidden',
  },
})
