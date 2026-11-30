import type { ChangeStatus, EditClass, NewChange } from '../preload'
import { fileMutationName, fileMutationPath, fileMutationRecord } from './file-mutation-input'
import type { VersionContentRequest } from './version-content'

function invalid(field: string): Error {
  return new Error('Invalid review request. Check ' + field + '.')
}

export function reviewName(value: unknown, field: string): string {
  const name = fileMutationName(value, field)
  if (!name.trim()) throw invalid(field)
  return name
}

export function reviewStatus(value: unknown): ChangeStatus {
  if (value === 'pending' || value === 'accepted' || value === 'rejected' || value === 'held') return value
  throw invalid('the review status')
}

export function reviewEditClass(value: unknown): EditClass {
  if (value === 'copy' || value === 'content' || value === 'move' || value === 'insert' || value === 'housekeeping') return value
  throw invalid('the edit class')
}

function range(value: unknown, field: string): { from: number; to: number } | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(field)
  const { from, to } = value as Record<string, unknown>
  if (typeof from !== 'number' || typeof to !== 'number' ||
    !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) throw invalid(field)
  return { from, to }
}

function changeEdit(input: Record<string, unknown>) {
  const path = fileMutationPath(input.path, 'the document path')
  const { editClass, summary, oldText, newText, isCorrection } = input
  if (typeof summary !== 'string' || typeof oldText !== 'string' || typeof newText !== 'string' || typeof isCorrection !== 'boolean') {
    throw invalid('the change text and edit details')
  }
  return {
    path, summary, oldText, newText, isCorrection,
    editClass: editClass === null ? null : reviewEditClass(editClass),
    category: typeof input.category === 'string' ? input.category : null,
    anchor: range(input.anchor, 'the edit selection'),
  }
}

export function parseWriterChangeInput(raw: unknown): NewChange {
  return { ...changeEdit(fileMutationRecord(raw)), provenance: 'writer' }
}

export function parseNewChangeInput(raw: unknown): NewChange {
  const input = fileMutationRecord(raw)
  const edit = changeEdit(input)
  const { provenance, appliedBy, insertAfter } = input
  if (provenance !== 'writer' && provenance !== 'agent' && provenance !== 'reviewer') throw invalid('who made the change')
  const moveFrom = range(input.moveFrom, 'the original move selection')
  const moveTo = range(input.moveTo, 'the destination selection')
  if ((moveFrom === undefined) !== (moveTo === undefined)
    || (moveFrom !== undefined && edit.editClass !== 'move')) throw invalid('both move selections')
  if (insertAfter !== undefined && (edit.editClass !== 'insert' || typeof insertAfter !== 'string')) throw invalid('the insertion point')
  for (const flag of ['whole', 'frontmatter', 'outsideRefused'] as const) {
    if (input[flag] !== undefined && input[flag] !== true && input[flag] !== false) throw invalid('the change scope')
  }
  const authorInput = input.author as { name?: unknown; email?: unknown } | null | undefined
  const author = typeof authorInput?.name === 'string' && authorInput.name.trim()
    ? { name: authorInput.name, ...(typeof authorInput.email === 'string' ? { email: authorInput.email } : {}) }
    : undefined

  // The journal also carries outside-source fields. Keep those with the record for their existing
  // ledger readers. The store remains responsible for assigning the ID and admitting file attachments.
  return {
    ...input, ...edit, provenance, author, moveFrom, moveTo, insertAfter,
    ts: typeof input.ts === 'number' && Number.isFinite(input.ts) ? input.ts : undefined,
    status: input.status == null ? undefined : reviewStatus(input.status),
    sessionId: typeof input.sessionId === 'string' ? input.sessionId : undefined,
    reviewerLabel: typeof input.reviewerLabel === 'string' ? input.reviewerLabel : undefined,
    appliedBy: appliedBy === 'writer' || appliedBy === 'agent' ? appliedBy : undefined,
    snapshotId: input.snapshotId === undefined ? undefined : reviewName(input.snapshotId, 'the snapshot ID'),
    versionId: input.versionId === undefined ? undefined : reviewName(input.versionId, 'the version ID'),
    whole: input.whole === true ? true : undefined,
    frontmatter: input.frontmatter === true ? true : undefined,
  }
}

/** Supplied selectors constrain lookup. An invalid selector never becomes an unscoped lookup. */
export function parseVersionSelection(input: Record<string, unknown>): VersionContentRequest {
  return {
    path: input.path === undefined ? undefined : fileMutationPath(input.path, 'the document path'),
    id: input.id === undefined ? undefined : reviewName(input.id, 'the version ID'),
    versionId: input.versionId === undefined ? undefined : reviewName(input.versionId, 'the version ID'),
    snapshotId: input.snapshotId === undefined ? undefined : reviewName(input.snapshotId, 'the snapshot ID'),
  }
}
