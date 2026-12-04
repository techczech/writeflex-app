import type { WriteFlexApi } from '../preload'
import { isSaveBasis } from '../shared/save-basis'
import { isBackupReceiptSaveInput } from './backup-helper/receipt-service'
import { assertRelativeWorkspacePath, SaveWithoutBasis } from './workspace'

// Bound names and paths generously beyond what the filesystem can store.
// The editor's document body and its disk basis retain the existing text contract.
const PATH_LIMIT = 4096

function invalid(field: string): Error {
  return new Error(`Invalid file operation request. Check ${field}.`)
}

export function fileMutationRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('the request')
  return raw as Record<string, unknown>
}

export function fileMutationName(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > PATH_LIMIT || value.includes('\0')) throw invalid(field)
  return value
}

export function fileMutationPath(value: unknown, field: string, allowEmpty = false): string {
  const path = fileMutationName(value, field)
  if (allowEmpty && path === '') return path
  try {
    assertRelativeWorkspacePath(path)
  } catch {
    throw invalid(field)
  }
  return path
}

type SaveArgs = Parameters<WriteFlexApi['saveFile']>

export function parseFileSaveInput(raw: unknown): {
  path: SaveArgs[0]
  content: SaveArgs[1]
  basis: SaveArgs[2]
  receipt?: SaveArgs[3]
} {
  const input = fileMutationRecord(raw)
  const path = fileMutationPath(input.path, 'the document path')
  const { content, basis, receipt } = input
  if (typeof content !== 'string') throw invalid('the document text')
  if (!isSaveBasis(basis)) throw new SaveWithoutBasis(path)
  // A malformed receipt never blocks the save: it is dropped, as the receipt service itself did before.
  const kept = receipt !== undefined && isBackupReceiptSaveInput(receipt) ? receipt : undefined
  return { path, content, basis, ...(kept === undefined ? {} : { receipt: kept }) }
}
