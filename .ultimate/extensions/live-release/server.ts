import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  ROOT_CONVERSATION_ID,
  defineDoc,
  defineEntry,
  defineExtension,
  defineTask,
} from '@earendil-works/pi-durable'
import type {
  ConversationDocToken,
  ConversationId,
  JsonObject,
  Tx,
} from '@earendil-works/pi-durable'
import { checking, isCommit, releaseProbe } from './checks.ts'
import type { Stage } from './checks.ts'
import { RECEIPT_DOC, RECEIPT_KIND } from './receipt.ts'
import type { ReceiptEntryData, ReceiptHistory } from './receipt.ts'

const ENTRY = defineEntry<ReceiptEntryData>(RECEIPT_KIND)
const Receipts = defineDoc<ReceiptHistory>({
  kind: RECEIPT_DOC,
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ receipts: {} }),
})
export const docs = [Receipts]

const DEADLINE_MS = 15 * 60_000
const FIRST_RETRY_MS = 5_000
const MAX_RETRY_MS = 60_000
const READ_TIMEOUT_MS = 15_000
const done = { status: 'terminal', outcome: { status: 'completed', result: null } } as const
const probe = releaseProbe()

const Verify = defineTask<
  ReceiptEntryData & { deadline: number },
  { phase: 'poll'; stage: Stage; delay: number },
  null
>({
  name: 'live-release.verify',
  version: 1,
  initial: () => ({ phase: 'poll', stage: 'push', delay: FIRST_RETRY_MS }),
  phases: {
    poll: async (task, runtime, ctx) => {
      const { submission, sha, deadline } = task.input
      const { stage, delay } = task.state.checkpoint
      const remaining = deadline - runtime.now()
      const result =
        remaining > 0
          ? await probe(
              sha,
              stage,
              AbortSignal.any([
                runtime.signal,
                AbortSignal.timeout(Math.min(READ_TIMEOUT_MS, remaining)),
              ]),
            )
          : undefined
      await runtime.commit(async (tx) => {
        const { receipts } = await tx.doc(Receipts, runtime.conversationId)
        if (!result) {
          const { state, detail } = receipts[submission]
          receipts[submission] = {
            state: 'timed out',
            detail: state === 'build passed' ? `Workers Builds passed. ${detail}` : detail,
          }
          return done
        }
        if (
          receipts[submission].state !== result.receipt.state ||
          receipts[submission].detail !== result.receipt.detail
        ) {
          receipts[submission] = result.receipt
        }
        if (!result.next) return done
        if (result.next !== stage) {
          return {
            status: 'running',
            checkpoint: { phase: 'poll', stage: result.next, delay: FIRST_RETRY_MS },
          }
        }
        return {
          status: 'sleeping',
          until: Math.min(deadline, runtime.now() + delay),
          checkpoint: { phase: 'poll', stage, delay: Math.min(MAX_RETRY_MS, delay * 2) },
        }
      }, ctx)
    },
  },
  abort: (task, runtime, ctx) =>
    runtime.commit(async (tx) => {
      const { receipts } = await tx.doc(Receipts, runtime.conversationId)
      receipts[task.input.submission] = { state: 'stopped', detail: 'Verification was stopped.' }
      return { status: 'terminal', outcome: { status: 'aborted' } }
    }, ctx),
})

type Landing = ReceiptEntryData & { target: string; lander: ConversationId }
type WorkspaceReads = {
  git(cwd: string, ...args: string[]): Promise<string>
  doc: ConversationDocToken<{ landerConversations: Record<string, ConversationId> }>
}
type Host = {
  ultimateRoot: string
  projectRoot: string
  doc(kind: string): ConversationDocToken<JsonObject> | undefined
  need(api: { name: string; service?: WorkspaceReads }): WorkspaceReads
  react(
    name: string,
    events: readonly { name: string }[],
    onLanding: (tx: Tx, event: { at: string; data: Landing }) => Promise<void>,
    options: { from: 'now' },
  ): void
}

export default async function liveRelease(host: Host) {
  const api = pathToFileURL(join(host.ultimateRoot, 'extensions/workspaces/api.ts')).href
  const { SubmissionLanded, WorkspacesApi } = await import(/* @vite-ignore */ api)
  const workspaces = host.need(WorkspacesApi)
  const source = await realpath(
    await workspaces.git(host.projectRoot, 'rev-parse', '--show-toplevel'),
  )
  host.react(
    'verify',
    [SubmissionLanded],
    async (tx, { at, data }) => {
      const { target, sha, submission, lander } = data
      if (target !== 'master' || !isCommit(sha)) return
      const index = await tx.doc(workspaces.doc, ROOT_CONVERSATION_ID)
      if (index.landerConversations[source] !== lander) return
      const standing = host.doc('ultimate.standing-agents')
      const ultimate = standing && (await tx.doc(standing, ROOT_CONVERSATION_ID)).ultimate
      if (typeof ultimate !== 'number') return
      const conversationId = ultimate as ConversationId
      const { receipts } = await tx.doc(Receipts, conversationId)
      if (receipts[submission]) return
      receipts[submission] = checking
      await tx.appendEntry(ENTRY, conversationId, { data: { submission, sha } })
      await tx.createTask(
        Verify,
        { submission, sha, deadline: Date.parse(at) + DEADLINE_MS },
        {
          ownership: { kind: 'conversation' },
          background: true,
          conversationId,
        },
      )
    },
    { from: 'now' },
  )
  return defineExtension({ name: 'live-release', tasks: [Verify] })
}
