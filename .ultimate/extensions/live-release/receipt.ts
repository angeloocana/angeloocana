export const RECEIPT_KIND = 'live-release.receipt'
export const RECEIPT_DOC = 'live-release.receipts'
export const GITHUB_REPO = 'angeloocana/angeloocana'

export type ReceiptState =
  | 'checking'
  | 'not pushed'
  | 'waiting'
  | 'build failed'
  | 'build passed'
  | 'live'
  | 'timed out'
  | 'stopped'
export type Receipt = { state: ReceiptState; detail: string }
export type ReceiptHistory = { receipts: Record<string, Receipt> }
export type ReceiptEntryData = { submission: string; sha: string }
