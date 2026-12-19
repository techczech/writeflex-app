/**
 * What a send holds back when the secret check flags a document (plan disk-writes-2026-11, ticket 14; ADR-0055).
 *
 * The hold is at the level of a Collection's history: a flagged document, every byte-identical copy of it, the whole
 * store (`F/.bridle/…`, `F/.writeflex/…`) of every folder from the vault down to the document's folder, and every
 * deletion of a document in those stores. Any finding outside that set stops the whole send, as before. Paths here are
 * repository paths; a store is named by its folder ('' is the repository root).
 */
import type { SecretKind } from './git-vault-sync-types'
import type { TreeEntry } from './git-vault-sync-git'

/** The part of the scanner's finding this module reads (kept structural so only the sync engine imports the scanner package). */
type SecretFinding = { path: string; rule: string }

/** Above this many held documents in one send the send stops as before. */
export const FLAGGED_DOCUMENT_LIMIT = 20

/** The table's order is the precedence: when several findings share one blob, the earliest code wins. */
const KINDS: readonly [SecretKind, (rule: string) => boolean][] = [
  ['private-key', rule => rule === 'private-key'],
  ['github-token', rule => rule.startsWith('github-')],
  ['gitlab-token', rule => rule.startsWith('gitlab-')],
  ['slack-token', rule => rule.startsWith('slack-')],
  ['cloud-key', rule => ['aws-', 'yandex-aws-', 'gcp-', 'azure-', 'digitalocean-', 'cloudflare-'].some(start => rule.startsWith(start))],
  ['ai-key', rule => ['openai-', 'anthropic-', 'huggingface-'].some(start => rule.startsWith(start))],
  ['password', rule => rule.includes('password')],
  ['sign-in-token', rule => rule === 'jwt' || rule === 'jwt-base64'],
  ['api-key', rule => rule === 'generic-api-key'],
  ['other', () => true],
]
export const SECRET_KINDS: readonly SecretKind[] = KINDS.map(([kind]) => kind)
export const secretKind = (rule: string): SecretKind => KINDS.find(([, matches]) => matches(rule))![0]
const earlier = (a: SecretKind | undefined, b: SecretKind): SecretKind => a !== undefined && SECRET_KINDS.indexOf(a) <= SECRET_KINDS.indexOf(b) ? a : b
/** A stored code read back: anything unknown keeps the hold as `other`. */
export const knownKind = (value: unknown): SecretKind => SECRET_KINDS.includes(value as SecretKind) ? value as SecretKind : 'other'

/** The store a path is in: the folder before its first app segment, matched as `internalKind` matches it. */
export function storeOf(path: string): string | undefined {
  const parts = path.split('/'), at = parts.findIndex(p => ['.bridle', '.writeflex'].includes(p.toLowerCase()))
  return at < 0 ? undefined : parts.slice(0, at).join('/')
}
/** The stores of every folder from the vault folder down to the document's own folder. */
export function documentStores(path: string, vaultFolder: string): string[] {
  const parts = path.split('/').slice(0, -1), from = vaultFolder ? vaultFolder.split('/').length : 0
  const stores = [vaultFolder]
  for (let i = from + 1; i <= parts.length; i++) stores.push(parts.slice(0, i).join('/'))
  return stores
}

export type HeldSet = {
  /** Held documents with their candidate blob id and kind. */
  documents: Map<string, { blob: string; kind: SecretKind }>
  /** Documents in HEAD, absent from the candidate, in a held store. */
  deletions: Set<string>
  stores: Set<string>
  /** The flagged blob ids and their kinds. */
  blobs: Map<string, SecretKind>
}
type Paths = { isDocument: (path: string) => boolean; inVault: (path: string) => boolean; vaultFolder: string }
const same = (a?: TreeEntry, b?: TreeEntry) => a?.oid === b?.oid && a?.mode === b?.mode
export const changedPaths = (a: Map<string, TreeEntry>, b: Map<string, TreeEntry>) => [...new Set([...a.keys(), ...b.keys()])].filter(p => !same(a.get(p), b.get(p))).sort()

/** Step 3: the whole held set, before any other finding is judged. `tooMany` names the first held document past the limit. */
export function heldSet(findings: readonly SecretFinding[], direct: ReadonlySet<string>, head: Map<string, TreeEntry>, candidate: Map<string, TreeEntry>, p: Paths): HeldSet | { tooMany: string } {
  const flagged = new Set(findings.filter(f => direct.has(f.path) && p.isDocument(f.path)).map(f => f.path))
  const blobs = new Map<string, SecretKind>()
  for (const f of findings) if (flagged.has(f.path)) {
    const blob = candidate.get(f.path)!.oid
    blobs.set(blob, earlier(blobs.get(blob), secretKind(f.rule)))
  }
  const changed = changedPaths(head, candidate)
  const documents = new Map<string, { blob: string; kind: SecretKind }>()
  for (const path of [...flagged, ...changed.filter(path => p.isDocument(path) && blobs.has(candidate.get(path)?.oid ?? ''))].sort()) {
    const blob = candidate.get(path)!.oid
    documents.set(path, { blob, kind: blobs.get(blob)! })
  }
  if (documents.size > FLAGGED_DOCUMENT_LIMIT) return { tooMany: [...documents.keys()][0] }
  const stores = new Set<string>()
  for (const path of documents.keys()) for (const store of documentStores(path, p.vaultFolder)) stores.add(store)
  for (const path of changed) {
    const store = storeOf(path), entry = candidate.get(path)
    if (store !== undefined && p.inVault(path) && entry && blobs.has(entry.oid)) stores.add(store)
  }
  const deletions = new Set([...head.keys()].filter(path => !candidate.has(path) && p.isDocument(path) && documentStores(path, p.vaultFolder).some(store => stores.has(store))))
  return { documents, deletions, stores, blobs }
}
/** Whether a vault path lies inside one of the stores. */
export const inStores = (path: string, stores: ReadonlySet<string>, inVault: (path: string) => boolean) => {
  const store = storeOf(path)
  return store !== undefined && inVault(path) && stores.has(store)
}
/** Step 4: the first finding the held set does not account for. */
export function uncovered(findings: readonly SecretFinding[], held: HeldSet, inVault: (path: string) => boolean): SecretFinding | undefined {
  return findings.find(f => !held.documents.has(f.path) && !inStores(f.path, held.stores, inVault))
}
/** Step 6's paths: held documents, held deletions and every path inside a held store, in either tree. */
export function heldPaths(held: HeldSet, head: Map<string, TreeEntry>, candidate: Map<string, TreeEntry>, inVault: (path: string) => boolean): string[] {
  const paths = new Set([...held.documents.keys(), ...held.deletions])
  for (const path of [...head.keys(), ...candidate.keys()]) if (inStores(path, held.stores, inVault)) paths.add(path)
  return [...paths].sort()
}
/** Step 5: whether the other copy's changes since the merge base touch anything held. */
export function touchesHeld(paths: readonly string[], held: HeldSet, inVault: (path: string) => boolean): boolean {
  return paths.some(path => held.documents.has(path) || held.deletions.has(path) || inStores(path, held.stores, inVault))
}
