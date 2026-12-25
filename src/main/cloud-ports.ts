/**
 * What WriteFlex asks the Mac and OneDrive about a vault in OneDrive. Everything runs in another process or
 * on a worker thread, is time-limited, and answers null when it cannot be found out: nothing depends on it.
 * Nothing here opens a document or changes what OneDrive keeps.
 */
import { execFile, spawn } from 'node:child_process'
import { readFile, statfs } from 'node:fs/promises'

const ONEDRIVE_APP = '/Applications/OneDrive.app/Contents/MacOS/OneDrive'
const COMMAND_TIMEOUT_MS = 5_000
const SURVEY_TIMEOUT_MS = 60_000

/** `folders`: absolute paths of folders that are online-only themselves. `bytes`: what is not here, of every kind of file. */
export type CloudSurvey = { folders: string[]; bytes: number }
export type CloudPorts = {
  /** Is OneDrive open? */
  running(): Promise<boolean | null>
  /** Is Always Keep on This Device on for this folder? Ask only while OneDrive is open. */
  pinned(folder: string): Promise<boolean | null>
  free(folder: string): Promise<number | null>
  offline(): boolean
  survey(root: string): Promise<CloudSurvey | null>
  /** The folder is closed: stop whatever still runs for it. */
  stop?(): void
}

type Ran = { code: number | null; output: string }
const run = (command: string, args: string[], signal: AbortSignal): Promise<Ran> => new Promise((resolve) => {
  execFile(command, args, { timeout: COMMAND_TIMEOUT_MS, signal }, (error, stdout, stderr) => {
    const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
    resolve({ code, output: `${stdout}\n${stderr}` })
  })
})

/** OneDrive exits with 1 even when it answers, so only the text counts. */
export function pinStateOf(output: string): boolean | null {
  const state = /pin state\s*[=:]\s*(\w+)/i.exec(output)?.[1]
  return state === undefined ? null : state.toLowerCase() === 'pinned'
}

/** One line of the survey: what it is, its size, its path. A name with a line break in it yields lines that do not match. */
export function addSurveyLine(survey: CloudSurvey, line: string): void {
  const found = /^(Directory|Regular File)\|(\d+)\|(\/.*)$/.exec(line)
  if (!found) return
  if (found[1] === 'Directory') survey.folders.push(found[3])
  else survey.bytes += Number(found[2])
}

/** `find` never enters a folder that is online-only (`-prune`), so looking does not fetch its list. */
function survey(root: string, signal: AbortSignal): Promise<CloudSurvey | null> {
  return new Promise((resolve) => {
    const found: CloudSurvey = { folders: [], bytes: 0 }
    const child = spawn('/usr/bin/nice', ['-n', '10', '/usr/bin/find', root, '-flags', '+dataless', '(', '-type', 'd', '-prune', '-o', '-type', 'f', ')',
      '-exec', '/usr/bin/stat', '-f', '%HT|%z|%N', '{}', '+'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: SURVEY_TIMEOUT_MS, signal })
    let rest = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) addSurveyLine(found, line)
    })
    child.on('error', () => resolve(null))
    // A file that vanished meanwhile makes find exit with 1: what it did find still holds. A kill does not.
    child.on('close', (code) => resolve(code === null ? null : found))
  })
}

export function macCloudPorts(isOnline: () => boolean): CloudPorts {
  const stopped = new AbortController()
  return {
    running: async () => { const { code } = await run('/usr/bin/pgrep', ['-x', 'OneDrive'], stopped.signal); return code === 0 ? true : code === 1 ? false : null },
    pinned: async (folder) => pinStateOf((await run(ONEDRIVE_APP, ['/getpin', folder], stopped.signal)).output),
    free: async (folder) => statfs(folder).then((info) => info.bavail * info.bsize, () => null),
    offline: () => !isOnline(),
    survey: (root) => survey(root, stopped.signal),
    stop: () => stopped.abort(),
  }
}

/** The harness's stand-in (unpackaged e2e runs only): the answers come from a file the spec rewrites, never from OneDrive. */
export function scriptedCloudPorts(file: string): CloudPorts {
  type Script = { running?: boolean | null; pinned?: boolean | null; free?: number | null; offline?: boolean; survey?: CloudSurvey | null }
  let last: Script = {}
  const stopped = new AbortController()
  const script = async (): Promise<Script> => { try { last = JSON.parse(await readFile(file, 'utf8')) as Script } catch { /* keep the last answers */ } return last }
  return {
    running: async () => (await script()).running ?? null,
    pinned: async () => (await script()).pinned ?? null,
    free: async () => (await script()).free ?? null,
    offline: () => last.offline ?? false,
    survey: async (root) => (await script()).survey ?? survey(root, stopped.signal),
    stop: () => stopped.abort(),
  }
}
