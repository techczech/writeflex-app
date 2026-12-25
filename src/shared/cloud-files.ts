/**
 * What WriteFlex says about documents that a cloud service (OneDrive) keeps in its cloud and not on this
 * computer: the limits, the decision which message to show, and every sentence. Pure, so main decides, the
 * renderer draws, and tests read the same words. Design: docs/design/2026-12-23-onedrive-awareness (version B
 * with version C's cloud icons, chosen by Dominik on 23 December 2026).
 */

/** WriteFlex speaks when more than this share of the documents (or saved versions) is not on this computer. */
export const SPEAK_ABOVE_SHARE = 0.1
/** A document that arrives sooner than this says nothing. */
export const SLOW_DOCUMENT_MS = 1_000
/** A document that has not arrived after this long is called late. */
export const STUCK_DOCUMENT_MS = 15_000
/** A hidden message comes back when this share more of the documents has left. */
export const GREW_A_LOT_SHARE = 0.1
/** Less free space than this, or less than the vault needs, is a nearly full Mac. */
export const LOW_DISK_BYTES = 10e9

export type CloudFilesNote =
  /** Much of the vault is not here. `bytes` is what keeping it here needs. */
  | { kind: 'open'; away: number; documents: number; bytes: number; free: number | null; lowDisk: boolean }
  /** Documents that were here at `since` are not here now. */
  | { kind: 'left'; left: number; since: number; free: number | null; lowDisk: boolean }
  /** Always Keep on This Device is on, and not every document is here yet. */
  | { kind: 'kept'; here: number; documents: number; progress: KeptProgress; bytes: number; free: number | null; lowDisk: boolean }

/** Only what WriteFlex can know. `arriving`: files were seen to arrive in the last minute. `waiting`: none was, and
 *  nothing says why, so the message does not guess that OneDrive is paused or signed out. */
export type KeptProgress = 'arriving' | 'waiting' | 'offline' | 'closed'

export type CloudFilesView = {
  root: string
  /** The service's name as it goes into a sentence: OneDrive. */
  service: string
  /** The vault's folder as Finder names it. */
  folder: string
  documents: number
  /** Documents that are only in the cloud, workspace-relative. */
  away: string[]
  note: CloudFilesNote | null
  history: { total: number; away: number } | null
}
/** Asked for while a document is being waited for; null means it could not be found out. */
export type CloudWaitFacts = { running: boolean | null; offline: boolean }
export type CloudAction = 'show' | 'open-service' | 'storage'

/** What a person hid: the cause then, and the least number of documents missing since. */
export type HiddenCloudNote = { cause: 'away' | 'disk' | 'kept'; away: number }

export const speaksAbout = (part: number, whole: number): boolean => whole > 0 && part / whole > SPEAK_ABOVE_SHARE
export const isLowDisk = (free: number | null, needed: number): boolean => free !== null && (free < LOW_DISK_BYTES || free < needed)

export type CloudNoteFacts = {
  documents: number
  away: number
  left: number
  since: number
  bytes: number
  free: number | null
  /** Always Keep is on for the vault, and this is how far it has come; null when it is off or that is not known. */
  kept: KeptProgress | null
}

/** The one message under the file list, or none. Hiding is judged apart (`staysHidden`). */
export function cloudFilesNote(facts: CloudNoteFacts): CloudFilesNote | null {
  const { documents, away, left, since, bytes, free } = facts
  if (away === 0) return null
  const lowDisk = isLowDisk(free, bytes)
  if (facts.kept) return { kind: 'kept', here: documents - away, documents, progress: facts.kept, bytes, free, lowDisk }
  if (speaksAbout(left, documents)) return { kind: 'left', left, since, free, lowDisk }
  if (speaksAbout(away, documents)) return { kind: 'open', away, documents, bytes, free, lowDisk }
  return null
}

const causeOf = (note: CloudFilesNote): HiddenCloudNote['cause'] => note.kind === 'kept' ? 'kept' : note.lowDisk ? 'disk' : 'away'
export const hiddenBy = (note: CloudFilesNote, away: number): HiddenCloudNote => ({ cause: causeOf(note), away })

/** A hidden message stays hidden unless the number grows a lot or it has another cause (more free space is none). */
export function staysHidden(hidden: HiddenCloudNote | null, note: CloudFilesNote, away: number, documents: number): boolean {
  if (!hidden) return false
  const cause = causeOf(note)
  if (cause !== hidden.cause && !(cause === 'away' && hidden.cause === 'disk')) return false
  return (away - hidden.away) / documents <= GREW_A_LOT_SHARE
}

// ---- Words -------------------------------------------------------------------------------------

/** The chosen wording, 23 December 2026. */
export const onlyInCloud = (service: string): string => `only in the ${service} cloud, not synced to this computer`
export const cloudIconLabel = (service: string): string => `O${onlyInCloud(service).slice(1)}`
export const keepStep = (folder: string): string => `In Finder, right-click ${folder} and choose Always Keep on This Device.`

const count = (n: number): string => n.toLocaleString('en-GB')
const documentsAre = (n: number): string => n === 1 ? '1 document is' : `${count(n)} documents are`
export function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${bytes < 10e9 ? (Math.round(bytes / 1e8) / 10).toString() : count(Math.round(bytes / 1e9))} GB`
  return `${count(Math.max(1, Math.round(bytes / 1e6)))} MB`
}

const startOfDay = (time: number): number => new Date(time).setHours(0, 0, 0, 0)
/** `22 Dec (Tue, yesterday)`: a date with its weekday and its distance. */
export function dayWithDistance(time: number, now: number): string {
  const date = new Date(time)
  const days = Math.round((startOfDay(now) - startOfDay(time)) / 86_400_000)
  const mondayOffset = (new Date(now).getDay() + 6) % 7
  const distance = days <= 0 ? 'today' : days === 1 ? 'yesterday' : days <= mondayOffset ? 'this week' : days <= mondayOffset + 7 ? 'last week'
    : days < 60 ? `${Math.round(days / 7)} weeks ago` : `${Math.round(days / 30)} months ago`
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : ` ${date.getFullYear()}`
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${date.getDate()} ${months[date.getMonth()]}${year} (${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]}, ${distance})`
}

export type CloudMessage = {
  tone: 'amber' | 'blue' | 'grey'
  icon: 'cloud' | 'cloud-download' | 'cloud-off' | 'hard-drive'
  head: string
  body: string
  action?: { id: CloudAction | 'keep'; label: string }
  /** The step after the button, in small print. */
  how?: string
  /** 0 to 100. */
  progress?: number
}

const storage = { id: 'storage', label: 'Open Storage settings' } as const
const show = { id: 'show', label: 'Show in Finder' } as const
const keep = { id: 'keep', label: 'Keep the vault on this Mac…' } as const

/** The message under the file list. */
export function filesMessage(note: CloudFilesNote, service: string, folder: string, now: number): CloudMessage {
  const free = note.free === null ? '' : sizeText(note.free)
  if (note.kind === 'kept') return keptMessage(note, service, free)
  if (note.kind === 'left') {
    const head = `${documentsAre(note.left)} now ${onlyInCloud(service)}`
    return note.lowDisk
      ? { tone: 'amber', icon: 'hard-drive', head, body: `This Mac has only ${free} free. Free some space first, then keep the vault on this Mac.`, action: storage }
      : { tone: 'amber', icon: 'cloud', head, body: `${note.left === 1 ? 'It was' : 'They were'} on this computer on ${dayWithDistance(note.since, now)}. ${note.left === 1 ? 'It' : 'They'} will open more slowly.`, action: show, how: keepStep(folder) }
  }
  const head = `${note.away * 2 > note.documents ? 'Most' : 'Part'} of this vault is ${onlyInCloud(service)}`
  const body = `That is ${count(note.away)} of ${count(note.documents)} documents. They open more slowly, and search may find only their names.`
  const needs = `It needs ${sizeText(note.bytes)}.`
  return note.lowDisk
    ? { tone: 'amber', icon: 'hard-drive', head, body, action: storage, how: `Keeping the vault on this Mac needs ${sizeText(note.bytes)}, and this Mac has ${free} free. Free some space first.` }
    : { tone: 'amber', icon: 'cloud', head, body, action: show, how: `${keepStep(folder)} ${needs}${free ? ` This Mac has ${free} free.` : ''}` }
}

function keptMessage(note: CloudFilesNote & { kind: 'kept' }, service: string, free: string): CloudMessage {
  const here = `${count(note.here)} of ${count(note.documents)} documents are here.`
  const progress = Math.floor((note.here / note.documents) * 100)
  const waiting = { tone: 'amber', head: 'This vault is set to be kept on this Mac, but part of it has not arrived yet', progress } as const
  if (note.progress === 'arriving') return { tone: 'blue', icon: 'cloud-download', head: 'This vault is downloading to this Mac', body: `${here} You can keep writing.`, progress }
  if (note.progress === 'closed') return { ...waiting, icon: 'cloud-off', body: `${here} ${service} is not open on this Mac.`, action: { id: 'open-service', label: `Open ${service}` } }
  if (note.progress === 'offline') return { ...waiting, icon: 'cloud-off', body: `${here} This Mac is offline.` }
  if (note.lowDisk) return { ...waiting, icon: 'hard-drive', body: `${here} The vault needs ${sizeText(note.bytes)}, and this Mac has ${free} free.`, action: storage }
  return { ...waiting, icon: 'cloud', body: `${here} WriteFlex has seen none arrive in the last minute. The ${service} menu shows what it is doing.` }
}

export type CloudWait = CloudWaitFacts & {
  waitedMs: number
  /** The read came back without the document. */
  failed: boolean
}
/** The message in the place of a document that has not arrived; null while it is too soon to say anything. */
export function documentMessage(wait: CloudWait, service: string): CloudMessage | null {
  if (wait.waitedMs < SLOW_DOCUMENT_MS && !wait.failed) return null
  const open = { id: 'open-service', label: `Open ${service}` } as const
  if (wait.running === false) {
    return { tone: 'amber', icon: 'cloud-off', head: `${service} is not open on this Mac`, body: `This document is ${onlyInCloud(service)}. Open ${service} to get it.`, action: open }
  }
  if (wait.offline) {
    return { tone: 'amber', icon: 'cloud-off', head: 'This Mac is offline', body: `This document is ${onlyInCloud(service)}. ${wait.failed ? 'Try again when this Mac is online.' : 'It cannot arrive until this Mac is online.'}` }
  }
  if (wait.failed || wait.waitedMs >= STUCK_DOCUMENT_MS) {
    // Told in steps of five seconds: a count that ticks draws the eye for nothing.
    const waited = Math.floor(wait.waitedMs / 5_000) * 5
    return { tone: 'amber', icon: 'cloud-download', head: 'This document has not arrived yet',
      body: `${wait.failed ? 'It could not be read.' : `WriteFlex has waited ${waited < 120 ? `${waited} seconds` : `${Math.floor(waited / 60)} minutes`}.`} Check that this Mac is online, then see what ${service} is doing.`, action: open }
  }
  return { tone: 'blue', icon: 'cloud-download', head: `Waiting for this document from ${service}`, body: `It is ${onlyInCloud(service)}. It will appear here when it arrives. You can work in other documents meanwhile.` }
}

/** What a search covered. `read`: the text of these was searched, wherever their files are now. `away`: these were
 *  not, and are only in the cloud. Any others could not be read. `names`: the names of the rest were searched, which
 *  a search for tags cannot do. */
export type SearchCoverage = { read: number; documents: number; away: number; names: boolean }

/** The message under the count of search results. */
export function searchMessage(searched: SearchCoverage, service: string): CloudMessage | null {
  const missed = searched.documents - searched.read
  if (!speaksAbout(missed, searched.documents)) return null
  const rest = searched.away === 0 ? 'The rest could not be read.'
    : searched.away >= missed ? `The rest are ${onlyInCloud(service)}.`
    : `Of the rest, ${documentsAre(searched.away)} ${onlyInCloud(service)}, and ${count(missed - searched.away)} could not be read.`
  return { tone: 'grey', icon: 'cloud', head: `Searched the text of ${count(searched.read)} of ${count(searched.documents)} documents`,
    body: `${rest} ${searched.names ? 'WriteFlex searched their names, not their text.' : 'They were not searched.'}`, ...(searched.away > 0 ? { action: keep } : {}) }
}

/** The message in the list of versions. */
export function historyMessage(history: { total: number; away: number }, service: string): CloudMessage | null {
  if (!speaksAbout(history.away, history.total)) return null
  return { tone: 'grey', icon: 'cloud', head: 'Some earlier versions may be missing here',
    body: `${count(history.away)} of this vault’s ${count(history.total)} saved versions are ${onlyInCloud(service)}. They will join this list when they arrive.`, action: keep }
}

/** The Sync tab of a vault the service syncs and WriteFlex does not. */
export const cloudSyncHeading = (service: string): string => `This vault is in your ${service} folder`
/** In the status bar. */
export const cloudSyncLabel = (service: string): string => `In your ${service} folder`
/** Where WriteFlex offers its own sync below. */
export const cloudGitBody = (service: string): string => `WriteFlex saves your writing in that folder, and syncing it is ${service}’s work. The ${service} menu shows whether it is up to date.`
export const cloudSyncBody = (service: string): string => `There is nothing to set up here. ${cloudGitBody(service)}`
