/**
 * The Folio organ (Task 24, ADR-0008). A Folio is a folder DECLARED to compile to one output via a
 * manifest — the existing `_report-structure.json` shape (ordered parts, roles, render modes, output).
 * Folio-ness is declared, NEVER inferred: a numeric-prefixed folder is only a hint that may prompt a
 * "Make Folio" suggestion. This module READS the manifest, resolves the piece ORDER (manifest order,
 * else numeric-prefix-then-alpha as the manifest-less fallback), and DRAFTS a manifest proposal from
 * what a folder already contains. Writing the draft to disk is the agent/user's explicit act (the
 * folio.create_manifest capability / Make Folio), never something this reader does.
 */

import { folioDeclaration, assertNoRelatedFolio } from './folio-declaration'
import { existsSync, lstatSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { posix } from 'node:path'
import type { Workspace } from './workspace'
import { MANIFEST_NAME } from '../shared/folio-constants'
import { jsonArrayLayout, rewriteJsonArrayByKey } from './json-array-layout'
import { isAgentInstructionsName } from '../shared/folio-agent-files'
import { chapterNumber, compareChapterOrder } from '../shared/folio-chapter-order'
import { isFolioPartCandidateName, isNotInOutlineName, isRoomSupportName } from '../shared/folio-part-name'

export const FOLIO_BACKUP_NAME = '.folio-backup.json'
export const FOLIO_OWNERSHIP_NAME = '.folio-instructions.json'

export { MANIFEST_NAME } from '../shared/folio-constants'

/** One declared part of a Folio. Real manifests use paths both relative to and including content_root. */
export type FolioFile = { path: string; role?: string; render?: string; toc?: boolean }
/** A parsed Folio manifest. `contentRoot` is relative to the Folio folder ('' when the parts sit in it). */
export type Folio = {
  contentRoot: string
  output?: string
  titleMatter?: string
  title?: string
  files: FolioFile[]
  /** Set when the manifest's `content_root` is absolute or leaves the Folio's folder. No entry of such a
   *  manifest resolves (they are not re-read relative to the folder: the author did not list those
   *  files), and the Plan refuses to write it. `contentRoot` is then '' so that a reader which joins
   *  it to the folder cannot be pointed outside the folder. */
  contentRootRefused?: true
  /** Set when `files` holds an element that is not an entry with a `path` (a bare string, an object without
   *  one). `files` above leaves such elements out, so a writer that rebuilds the array from `files` would
   *  delete them: the Outline refuses to change such a Folio, and the Plan keeps them as authored. */
  unreadableEntries?: true
}
/** A listed entry that will not be read or exported, with its path exactly as the manifest wrote it.
 *  `agent-instructions`: the entry names AGENTS.md, CLAUDE.md or a conflict copy of either, which is never a part.
 *  `room-support`: the entry names the Folio room's evidence-and-notes file or a `.canvas` file (`isRoomSupportName`). */
export type FolioLeftOut = { path: string; reason: 'not-found' | 'outside-folio' | 'agent-instructions' | 'room-support' }
/** A Folio's listed entries, resolved: the pieces in manifest order, and the entries left out. */
export type FolioPieces = { pieces: string[]; leftOut: FolioLeftOut[] }

/** A workspace-relative path inside `dir` (or at the root when `dir` is ''). */
function inDir(dir: string, ...parts: string[]): string {
  const joined = parts.filter((p) => p !== '' && p !== '.').join('/')
  return dir === '' ? joined : joined === '' ? dir : posix.join(dir, joined)
}

/** The canonical Index Note path for a folder, including the workspace-root name at the root. */
export function indexNotePath(ws: Pick<Workspace, 'root'>, dir: string): string {
  const name = dir === '' ? posix.basename(ws.root) : posix.basename(dir)
  return inDir(dir, `_${name}_INDEX.md`)
}

/** Every recognised cover path for a folder, anchored to the same name as indexNotePath. */
export function collectionCoverPaths(ws: Pick<Workspace, 'root'>, dir: string): string[] {
  const name = dir === '' ? posix.basename(ws.root) : posix.basename(dir)
  return [
    indexNotePath(ws, dir),
    inDir(dir, `_${name}.md`),
    inDir(dir, 'README.md'),
    inDir(dir, 'index.md'),
  ]
}

/** An authored path that names a filesystem root or a drive rather than a place relative to the Folio. */
function isAbsoluteAuthored(authored: string): boolean {
  return /^[\\/]/.test(authored) || /^[a-zA-Z]:[\\/]/.test(authored)
}

/**
 * THE containment rule (owner's decision, 2026-10-13): a Folio may only contain pieces inside its own
 * folder. True when the authored segments, joined below `dir` and normalised, name a place strictly
 * inside `dir` at any depth (inside the workspace root when `dir` is ''). An absolute segment is never
 * inside. A backslash counts as a separator here, so a manifest written on Windows cannot step out.
 * Every manifest path and every `content_root` is checked here and nowhere else.
 */
function staysInsideFolio(dir: string, ...authored: string[]): boolean {
  if (authored.some(isAbsoluteAuthored)) return false
  const segments = authored.map((part) => part.replace(/\\/g, '/')).filter((part) => part !== '')
  const base = dir === '' ? '' : posix.normalize(dir).replace(/\/+$/, '')
  const full = posix.normalize(posix.join(base || '.', ...segments))
  if (full === '.' || full === '..' || full.startsWith('../') || posix.isAbsolute(full)) return false
  return base === '' || full.startsWith(`${base}/`)
}

/** The manifest's `content_root` when it stays inside the Folio's folder, else '' (the folder itself). */
function safeContentRoot(dir: string, contentRoot: string): string {
  const empty = contentRoot === '' || contentRoot === '.' || contentRoot === './'
  return empty || staysInsideFolio(dir, contentRoot) ? contentRoot : ''
}

/** Whether the manifest's `content_root` was refused: flagged by `readManifest`, or still carrying a
 *  root that leaves the folder when the manifest was built by hand. */
export function manifestContentRootRefused(dir: string, manifest: Pick<Folio, 'contentRoot' | 'contentRootRefused'>): boolean {
  return manifest.contentRootRefused === true || safeContentRoot(dir, manifest.contentRoot) !== manifest.contentRoot
}

/**
 * The workspace-relative locations accepted for an authored manifest path, at most two. Existing report
 * generators disagree about whether `files[].path` includes `content_root`, so readers try the
 * content-root-relative interpretation first and the manifest-folder-relative interpretation second.
 * A location outside the Folio's folder is never a candidate: this is the single place manifest paths
 * become workspace paths, and every reader (order, export, Plan, rename repair, folder pieces) asks here.
 * A manifest whose `content_root` was refused has no candidates at all: reading its entries relative
 * to the folder instead would export files the author did not list.
 */
export function manifestFilePathCandidates(dir: string, manifest: Folio, file: Pick<FolioFile, 'path'>): string[] {
  if (manifestContentRootRefused(dir, manifest)) return []
  const contentRoot = manifest.contentRoot
  const candidates: string[] = []
  if (staysInsideFolio(dir, contentRoot, file.path)) candidates.push(inDir(dir, contentRoot, file.path))
  if (staysInsideFolio(dir, file.path)) {
    const fallback = inDir(dir, file.path)
    if (!candidates.includes(fallback)) candidates.push(fallback)
  }
  return candidates
}

/** Shared folder predicate for Plan pools, labels and agent strays. */
export function pathUnderFolioRoot(root: string, path: string): boolean {
  return root === '' || path.startsWith(`${root.replace(/\/+$/, '')}/`)
}

/** Resolve an authored manifest path without changing its original string. Null when the file is not
 *  in the listing, or when the path leaves the Folio's folder. */
export function resolveManifestFilePath(
  dir: string,
  manifest: Folio,
  file: Pick<FolioFile, 'path'>,
  present: ReadonlySet<string>,
): string | null {
  return manifestFilePathCandidates(dir, manifest, file).find((path) => present.has(path)) ?? null
}

/**
 * Whether an authored manifest path names a Folio room support file (`isRoomSupportName`): judged on the path as
 * authored AND on every workspace path it can resolve to (`manifestFilePathCandidates`, normalised, so the one
 * `resolveManifestFilePath` returns is among them). An authored `_paper_EVIDENCE-AND-NOTES.md/x/..` keeps no support
 * basename but normalises to the support file (Opus review r1 of Folio room ticket 04). Pure: judged on names, with
 * or without the file present. Links are judged by `resolvesToRoomSupportFile` at the boundaries that read.
 */
function namesRoomSupportFile(dir: string, manifest: Folio, file: Pick<FolioFile, 'path'>): boolean {
  return isRoomSupportName(file.path) || manifestFilePathCandidates(dir, manifest, file).some(isRoomSupportName)
}

/** The manifest's `title_matter` file as a workspace path, or null when it names none or no present file (ADR-0046).
 *  Null too when it names a Folio room support file (`namesRoomSupportFile`: authored or resolved): such a file is
 *  never a title page, front matter or the source of an export title (I-9, spec-folio-room-data-model § 22, § 23 r6-1). */
export function titleMatterPath(dir: string, manifest: Folio, present: ReadonlySet<string>): string | null {
  if (!manifest.titleMatter || namesRoomSupportFile(dir, manifest, { path: manifest.titleMatter })) return null
  return resolveManifestFilePath(dir, manifest, { path: manifest.titleMatter }, present)
}

/**
 * One entry of a manifest's logical order (`manifestPartEntries`). `slot` is the entry's index in `manifest.files`,
 * which is its index in the authored `files` array whenever the manifest has no `unreadableEntries` (the only writer
 * that maps back by slot, folio-manifest-order.ts, refuses a manifest that has them). `path` is the entry resolved by
 * `resolveManifestFilePath`: null when no file is at its place, or it has no place inside the Folio's folder.
 */
export type ManifestPartEntry = { slot: number; file: FolioFile; path: string | null }

/**
 * THE function that turns a manifest's `files` into an order (spec-folio-room-data-model § 1 D-FILES-2 (c)): the
 * entries in authored order, each with its slot and resolved path, minus every entry naming a Folio room support
 * file (`namesRoomSupportFile`: on the authored path or any place it resolves to, so the listing does not matter). Every reader
 * of a Folio's running order, part list or first part asks here; a unit test (folio-manifest-part-entries.test.ts)
 * fails on any other reader of a parsed manifest's `files` outside its allow-list. Pure; an entry listed twice
 * appears twice, as authored.
 */
export function manifestPartEntries(dir: string, manifest: Folio, present: ReadonlySet<string>): ManifestPartEntry[] {
  const entries: ManifestPartEntry[] = []
  manifest.files.forEach((file, slot) => {
    if (!namesRoomSupportFile(dir, manifest, file)) entries.push({ slot, file, path: resolveManifestFilePath(dir, manifest, file, present) })
  })
  return entries
}

/** The entries `manifestPartEntries` leaves out, with their slots: the ones naming a room support file (`namesRoomSupportFile`).
 *  They form no order; `folioPieces` lists them in `leftOut` as `room-support`. */
export function manifestRoomSupportEntries(dir: string, manifest: Folio): Array<{ slot: number; file: FolioFile }> {
  const entries: Array<{ slot: number; file: FolioFile }> = []
  manifest.files.forEach((file, slot) => {
    if (namesRoomSupportFile(dir, manifest, file)) entries.push({ slot, file })
  })
  return entries
}

/** Whether an entry has no place inside the Folio's folder under either path convention, or belongs to
 *  a manifest whose `content_root` was refused. An unresolved entry that has a place inside is simply a
 *  file that is not there. The Plan keeps such entries exactly as authored when it writes the manifest. */
export function manifestEntryPointsOutsideFolio(dir: string, manifest: Folio, file: Pick<FolioFile, 'path'>): boolean {
  return manifestFilePathCandidates(dir, manifest, file).length === 0
}

// The name rule every Folio part list applies lives in shared/folio-part-name.ts (one rule for main and the
// renderer's Outline); covers are excluded by path, per folder, by `fallbackFolioParts`'s callers.
export { isFolioPartCandidateName } from '../shared/folio-part-name'

/**
 * The never-a-part rule as the Collection lists apply it (the Folder dashboard rows, the Board, the Word
 * export, word counts, digests): a file named as agent instructions anywhere inside a Folio, that is, its own
 * folder or any folder above it up to the Collection root declares a Folio (so an AGENTS.md in a Folio's
 * `content_root` subfolder is left out too). An AGENTS.md in a folder that is in no Folio is left to show as before.
 */
export function isFolioAgentInstructionsFile(ws: Pick<Workspace, 'root' | 'absolute'>, path: string): boolean {
  if (!isAgentInstructionsName(path)) return false
  let dir = posix.dirname(path) === '.' ? '' : posix.dirname(path)
  for (;;) {
    try {
      if (folioDeclaration(ws, dir).isFolio) return true
    } catch {
      return false
    }
    if (dir === '') return false
    const parent = posix.dirname(dir)
    dir = parent === '.' ? '' : parent
  }
}

/** Direct-child Markdown files that may become Folio parts, in the manifest-less fallback order. */
export async function fallbackFolioParts(ws: Workspace, dir: string): Promise<string[]> {
  const covers = new Set(collectionCoverPaths(ws, dir))
  return (await ws.listFilesIn(dir, { recursive: false }))
    .filter((file) => file.directory === dir && isFolioPartCandidateName(file.name) && !covers.has(file.path))
    .sort((a, b) => compareChapterOrder(a.name, b.name))
    .map((file) => file.path)
}

/**
 * Every Markdown file at any depth under `root` that may become a Folio part: the shared name rule
 * (`isNotInOutlineName`: no `_`-prefixed file, backup, agent instructions or cover, case-insensitively, the
 * rule the sidebar Outline applies too), direct children first in chapter order, then subfolder files by path.
 * The "Not in the outline" group is this list minus the running order.
 */
export async function folioPartsUnderRoot(ws: Pick<Workspace, 'listFilesIn'>, root: string): Promise<string[]> {
  const files = (await ws.listFilesIn(root)).filter((file) => isNotInOutlineName(file.name))
  const direct = files.filter((file) => file.directory === root).sort((a, b) => compareChapterOrder(a.name, b.name))
  const deeper = files.filter((file) => file.directory !== root).sort((a, b) => a.path.localeCompare(b.path))
  return [...direct, ...deeper].map((file) => file.path)
}

/**
 * Read a folder's Folio manifest into a typed shape, or null when the folder declares none (no
 * `_report-structure.json`) or the file is unreadable/malformed — a Folio is never inferred, so a
 * missing or broken manifest simply means "not a Folio", never a throw. Superset-tolerant: unknown
 * top-level and per-file keys are ignored so a richer real-world manifest still parses.
 */
export async function readManifest(ws: Pick<Workspace, 'readFile'>, dir: string): Promise<Folio | null> {
  const path = inDir(dir, MANIFEST_NAME)
  let raw: string
  try {
    raw = (await ws.readFile(path)).content
  } catch {
    return null // no manifest → not a Folio
  }
  return parseManifest(dir, raw)
}

/** Collection fallback is safe for export only when no manifest stands at the declared path. */
export async function readManifestForExport(ws: Pick<Workspace, 'absolute' | 'readFile'>, dir: string): Promise<Folio | null> {
  const path = inDir(dir, MANIFEST_NAME)
  const unreadable = () => new Error(`WriteFlex could not read the Folio manifest (${path}). Check the file or restore a complete copy, then try exporting again.`)
  try {
    await lstat(ws.absolute(path))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw unreadable()
  }
  const manifest = await readManifest(ws, dir)
  if (!manifest) throw unreadable()
  return manifest
}

/** The manifest a text declares, by `readManifest`'s rule (null when it is not a JSON object). For a caller
 *  that must judge the parsed manifest and the bytes it was parsed from as one read. */
export function parseManifest(dir: string, raw: string): Folio | null {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null // malformed manifest → treat as not-a-Folio rather than throwing
  }
  if (typeof json !== 'object' || json === null) return null
  const obj = json as Record<string, unknown>
  const rawFiles = Array.isArray(obj.files) ? obj.files : []
  const files: FolioFile[] = []
  let unreadableEntries = false
  for (const entry of rawFiles) {
    if (!(typeof entry === 'object' && entry !== null && typeof (entry as Record<string, unknown>).path === 'string')) unreadableEntries = true
    if (typeof entry === 'object' && entry !== null && typeof (entry as Record<string, unknown>).path === 'string') {
      const e = entry as Record<string, unknown>
      files.push({
        path: e.path as string,
        ...(typeof e.role === 'string' ? { role: e.role } : {}),
        ...(typeof e.render === 'string' ? { render: e.render } : {}),
        ...(typeof e.toc === 'boolean' ? { toc: e.toc } : {}),
      })
    }
  }
  const authoredRoot = typeof obj.content_root === 'string' ? obj.content_root : ''
  const contentRoot = safeContentRoot(dir, authoredRoot)
  return {
    contentRoot,
    ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim() } : {}),
    ...(contentRoot !== authoredRoot ? { contentRootRefused: true as const } : {}),
    ...(typeof obj.output === 'string' ? { output: obj.output } : {}),
    ...(typeof obj.title_matter === 'string' ? { titleMatter: obj.title_matter } : {}),
    files,
    ...(unreadableEntries ? { unreadableEntries: true as const } : {}),
  }
}

/** Refuse every destructive Folio-create path when a manifest already exists, including malformed
 *  JSON that readManifest deliberately treats as a non-Folio for read-only projection purposes. */
export async function assertManifestAbsent(ws: Workspace, dir: string, reportSkipped?: (message: string) => void): Promise<void> {
  await assertNoRelatedFolio(ws, dir, reportSkipped)
  const path = inDir(dir, MANIFEST_NAME)
  if (!existsSync(ws.absolute(path))) return
  if (await readManifest(ws, dir)) {
    throw new Error(`A Folio manifest already exists in ${dir || 'the workspace root'}.`)
  }
  throw new Error(`The existing ${MANIFEST_NAME} in ${dir || 'the workspace root'} could not be parsed as valid JSON. Fix or move it before making this folder a Folio.`)
}

/**
 * A Folio's listed entries, resolved: the pieces that exist inside its folder, in the manifest's exact
 * `files` order, and the entries left out with the reason. An entry is left out when no file is at its
 * place (`not-found`), or when it has no place inside the Folio's folder or the manifest's `content_root` leaves
 * the folder (`outside-folio`: it is never read).
 * An entry listed twice resolves twice, in both positions, as it always has. Null when the folder
 * declares no manifest.
 */
export async function folioPieces(ws: Pick<Workspace, 'listFilesIn' | 'readFile'>, dir: string, listing?: ReadonlySet<string>): Promise<FolioPieces | null> {
  const manifest = await readManifest(ws, dir)
  return manifest ? resolveFolioPieces(ws, dir, manifest, listing) : null
}

export async function folioPiecesForExport(ws: Workspace, dir: string): Promise<FolioPieces | null> {
  const manifest = await readManifestForExport(ws, dir)
  return manifest ? resolveFolioPieces(ws, dir, manifest) : null
}

async function resolveFolioPieces(ws: Pick<Workspace, 'listFilesIn'>, dir: string, manifest: Folio, listing?: ReadonlySet<string>): Promise<FolioPieces> {
  // Containment: no candidate lies outside `dir`, so the Folio's own folder is the whole listing needed
  // (`listing`: that folder's listing, when the caller already has it).
  const present = listing ?? new Set((await ws.listFilesIn(dir)).map((f) => f.path))
  const pieces: string[] = []
  const leftOut: Array<FolioLeftOut & { slot: number }> = []
  // A room support file (evidence and notes, the Map) is never a piece, found or not (I-9), judged on the authored path and where it resolves.
  for (const { slot, file } of manifestRoomSupportEntries(dir, manifest)) leftOut.push({ slot, path: file.path, reason: 'room-support' })
  for (const { slot, file, path } of manifestPartEntries(dir, manifest, present)) {
    if (path && isAgentInstructionsName(path)) leftOut.push({ slot, path: file.path, reason: 'agent-instructions' })
    else if (path) pieces.push(path)
    else leftOut.push({ slot, path: file.path, reason: manifestEntryPointsOutsideFolio(dir, manifest, file) ? 'outside-folio' : 'not-found' })
  }
  // In the manifest's order, as one pass over `files` listed them.
  return { pieces, leftOut: leftOut.sort((a, b) => a.slot - b.slot).map(({ path, reason }) => ({ path, reason })) }
}

/**
 * The ordered workspace-relative paths of a folder's pieces. With a manifest: its exact `files` order,
 * resolved against content_root and filtered to those that exist on disk inside the Folio's folder (an
 * entry for a deleted file, or one that points outside the folder, is skipped; `folioPieces` names
 * them). Without one: the folder's direct-child Markdown files by numeric prefix then alpha — the
 * manifest-less fallback.
 */
export async function orderFor(ws: Workspace, dir: string): Promise<string[]> {
  return (await folioPieces(ws, dir))?.pieces ?? fallbackFolioParts(ws, dir)
}

/**
 * Draft a Folio manifest for a folder from every direct-child Markdown part in fallback order, each
 * proposed as a `section` (role guessing beyond that is the writer's call). The shared fallback-part
 * policy excludes covers, Index Notes, backups and every underscore-prefixed file. A populated top
 * level always wins when it has numbered parts. Otherwise numbered `contents/` parts win over
 * unnumbered top-level notes; an otherwise empty top level uses `contents/`. Returns pretty-printed
 * JSON text; writing it is the caller's explicit act.
 */
/** The parent folder of a workspace-relative dir ('' for a top-level folder or the root itself). */
function parentDir(dir: string): string {
  const p = posix.dirname(dir)
  return p === '.' ? '' : p
}

/**
 * The compile order that GOVERNS a folder: the folder's own manifest if it is a flat Folio, OR an
 * ancestor manifest whose `content_root` resolves exactly to this folder (the canonical report shape —
 * `report/_report-structure.json` with `content_root: contents` governs `report/contents`). Null when
 * no manifest governs the folder.
 */
async function governingOrder(ws: Workspace, dir: string): Promise<string[] | null> {
  if (await readManifest(ws, dir)) return orderFor(ws, dir)
  for (let ancestor = parentDir(dir); ; ancestor = parentDir(ancestor)) {
    const m = await readManifest(ws, ancestor)
    if (m) {
      const contentDir = m.contentRoot ? inDir(ancestor, m.contentRoot) : ancestor
      if (contentDir === dir) return orderFor(ws, ancestor)
    }
    if (ancestor === '') return null // checked every ancestor up to and including the root
  }
}

/**
 * Reorder per-file scan entries so a Folio folder's file-groups follow the manifest's compile order —
 * declared pieces first (in manifest order), everything undeclared trailing in its original (path)
 * order. A stable sort preserves each file's intra-file entry order. A folder no manifest governs
 * (checking the folder AND ancestors whose content_root points at it) returns the entries untouched.
 * Lives here (main-only) so the pure jumps scanner the renderer imports stays Node-free; the ipc
 * jumps:scan handler applies it to a folder scan.
 */
export async function orderEntriesByFolio<T extends { file: string }>(ws: Workspace, dir: string, entries: T[]): Promise<T[]> {
  const order = await governingOrder(ws, dir)
  if (!order) return entries
  const rank = new Map(order.map((p, i) => [p, i]))
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (rank.get(a.e.file) ?? Infinity) - (rank.get(b.e.file) ?? Infinity) || a.i - b.i)
    .map((x) => x.e)
}

export async function draftManifest(ws: Workspace, dir: string, onWarning?: (warning: string) => void): Promise<string> {
  const backupPath = inDir(dir, FOLIO_BACKUP_NAME)
  if (existsSync(ws.absolute(backupPath))) {
    try {
      if (!lstatSync(ws.absolute(backupPath)).isFile()) throw new Error('The Folio backup must be a plain file.')
      const source = (await ws.readFile(backupPath)).content
      const json: unknown = JSON.parse(source)
      if (!json || typeof json !== 'object' || Array.isArray(json) || !Array.isArray((json as { files?: unknown }).files)) throw new Error('The Folio backup has no files array.')
      const manifest = parseManifest(dir, source)
      if (!manifest || manifest.contentRootRefused || manifest.unreadableEntries) throw new Error('The Folio backup is not a readable manifest.')
      const present = new Set((await ws.listFilesIn(dir)).map(file => file.path))
      const entries = jsonArrayLayout(source, 'files').entries
      const retained = entries.filter(entry => resolveManifestFilePath(dir, manifest, entry.value as FolioFile, present) !== null)
      const listed = new Set(retained.map(entry => resolveManifestFilePath(dir, manifest, entry.value as FolioFile, present)))
      const root = inDir(dir, manifest.contentRoot)
      const added = (await folioPartsUnderRoot(ws, root)).filter(path => !listed.has(path))
        .map(path => ({ path: posix.relative(root || '.', path), role: 'section' }))
      if (retained.length === entries.length && added.length === 0) return source
      const desired = retained.map(entry => entry.value as Record<string, unknown>)
      return rewriteJsonArrayByKey(source, 'files', 'path', [...desired, ...added],
        new Map(desired.map((value, index) => [value, entries.indexOf(retained[index])])))
    } catch {
      onWarning?.('The saved running order could not be read. A fresh running order was made.')
    }
  }
  const direct = await fallbackFolioParts(ws, dir)
  const contentsSub = await fallbackFolioParts(ws, inDir(dir, 'contents'))
  // Numbered by the same rule the chapter order sorts by (`chapterNumber`): a digit run that stands on its own.
  const directHasNumberedParts = direct.some((path) => chapterNumber(path) !== null)
  const contentsHasNumberedParts = contentsSub.some((path) => chapterNumber(path) !== null)
  const useContents = contentsSub.length > 0 && (
    direct.length === 0 || (!directHasNumberedParts && contentsHasNumberedParts)
  )
  const contentRoot = useContents ? 'contents' : ''
  const parts = useContents ? contentsSub : direct
  if (parts.length === 0 && !existsSync(ws.absolute(indexNotePath(ws, dir)))) throw new Error('This folder has no Markdown files to include in a Folio.')
  const manifest = {
    schema_version: 1,
    content_root: contentRoot,
    files: parts.map((path) => ({ path: posix.basename(path), role: 'section' })),
  }
  return `${JSON.stringify(manifest, null, 2)}\n`
}
