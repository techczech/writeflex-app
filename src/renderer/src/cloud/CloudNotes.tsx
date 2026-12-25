/**
 * What WriteFlex says about documents that are only in OneDrive's cloud, each message where it matters:
 * under the file list, in place of a document, above search results and in the list of versions, with a
 * cloud beside every document that is not on this computer. Design: docs/design/2026-12-23-onedrive-awareness.
 */
import { memo, useEffect, useRef, useState } from 'react'
import { Cloud, CloudDownload, CloudOff, FolderOpen, HardDrive, X } from 'lucide-react'
import {
  SLOW_DOCUMENT_MS, STUCK_DOCUMENT_MS, cloudGitBody, cloudIconLabel, cloudSyncHeading, documentMessage, filesMessage, historyMessage, keepStep, searchMessage,
  type CloudAction, type CloudMessage, type CloudWaitFacts, type SearchCoverage,
} from '../../../shared/cloud-files'
import { setCloudWaiting, useCloudFiles } from './cloud-files-store'
import './cloud-files.css'

const MESSAGE_ICON = { cloud: Cloud, 'cloud-download': CloudDownload, 'cloud-off': CloudOff, 'hard-drive': HardDrive }
const ACTION_ICON = { show: FolderOpen, 'open-service': Cloud, storage: HardDrive, keep: CloudDownload }
const act = (action: CloudAction): void => { void window.writeflex.cloudFiles.act(action) }

/** `folder`: for the button that shows the Finder step in place. */
export function CloudNote({ message, folder, onHide }: { message: CloudMessage; folder: string; onHide?: () => void }): JSX.Element {
  const [keeping, setKeeping] = useState(false)
  const Icon = MESSAGE_ICON[message.icon]
  const action = message.action?.id === 'keep' && keeping ? { id: 'show', label: 'Show in Finder' } as const : message.action
  const ActionIcon = action && ACTION_ICON[action.id]
  return (
    <div className={`od-note ${message.tone}`}>
      <div className="od-head">
        <Icon aria-hidden="true" />
        <span role="status">{message.head}</span>
        {onHide && <button type="button" className="od-hide" title="Hide this message" aria-label="Hide this message" onClick={onHide}><X aria-hidden="true" /></button>}
      </div>
      <p>{message.body}</p>
      {message.progress !== undefined && (
        <div className="od-track" role="progressbar" aria-label={message.head} aria-valuemin={0} aria-valuemax={100} aria-valuenow={message.progress}>
          <i style={{ width: `${message.progress}%` }} />
        </div>
      )}
      {keeping && <p>{keepStep(folder)}</p>}
      {action && ActionIcon && (
        <button type="button" className="od-act" onClick={() => { if (action.id === 'keep') setKeeping(true); else act(action.id) }}>
          <ActionIcon aria-hidden="true" />{action.label}
        </button>
      )}
      {message.how && <p>{message.how}</p>}
    </div>
  )
}

/** Scrolling and unfolding settle first. */
const REPORT_ROWS_MS = 300
/** Tells main which rows with a cloud are on screen, so that their clouds go soon after the documents arrive. */
function useRowsOnScreen(root: string | null, away: ReadonlySet<string> | null): void {
  const told = useRef('')
  useEffect(() => {
    if (root === null || !away?.size) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const report = (): void => {
      const rows = [...document.querySelectorAll<HTMLElement>('.od-cloud')].filter((icon) => {
        const { top, bottom, height } = icon.getBoundingClientRect()
        return height > 0 && bottom > 0 && top < window.innerHeight
      }).map((icon) => icon.dataset.path ?? '')
      const said = JSON.stringify([root, rows])
      if (said === told.current) return
      told.current = said
      void window.writeflex.cloudFiles.visible(root, rows)
    }
    const soon = (): void => { clearTimeout(timer); timer = setTimeout(report, REPORT_ROWS_MS) }
    soon()
    const events = ['scroll', 'click', 'keyup', 'resize'] as const
    for (const event of events) window.addEventListener(event, soon, { capture: true, passive: true })
    return () => {
      clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, soon, { capture: true })
    }
  }, [root, away])
}

export function CloudFilesNote(): JSX.Element | null {
  const cloud = useCloudFiles((state) => state)
  useRowsOnScreen(cloud?.root ?? null, cloud?.away ?? null)
  if (!cloud?.note) return null
  return <CloudNote message={filesMessage(cloud.note, cloud.service, cloud.folder, Date.now())} folder={cloud.folder}
    onHide={() => void window.writeflex.cloudFiles.hide()} />
}

export function CloudSearchNote({ searched }: { searched?: SearchCoverage }): JSX.Element | null {
  const cloud = useCloudFiles((state) => state)
  const message = cloud && searched ? searchMessage(searched, cloud.service) : null
  return message && cloud && <CloudNote message={message} folder={cloud.folder} />
}

export function CloudHistoryNote(): JSX.Element | null {
  const cloud = useCloudFiles((state) => state)
  const message = cloud?.history ? historyMessage(cloud.history, cloud.service) : null
  return message && cloud && <CloudNote message={message} folder={cloud.folder} />
}

/** Above Git sync's own panel while Git sync is off, which says only what WriteFlex itself sends. */
export function CloudGitLine(): JSX.Element | null {
  const service = useCloudFiles((state) => state?.service ?? null)
  return service === null ? null : <p className="od-git"><b>{cloudSyncHeading(service)}.</b> {cloudGitBody(service)}</p>
}

/**
 * Beside a document in the file list, for as long as it is not on this computer. The list draws every row again
 * whenever another document is opened; more than a thousand icons do not have to be drawn with them (`memo`).
 */
export const CloudIcon = memo(function CloudIcon({ path }: { path: string }): JSX.Element | null {
  const service = useCloudFiles((state) => state?.away.has(path) ? state.service : null)
  if (service === null) return null
  const label = cloudIconLabel(service)
  return <span className="od-cloud" data-path={path} role="img" aria-label={label} title={label}><Cloud aria-hidden="true" /></span>
})

/** How often a wait looks again at what may be holding the document up, and tells the time waited. */
const LOOK_AGAIN_MS = 5_000
/** Asked before the message is due, so that it appears with the right reason. */
const FIRST_FACTS_MS = SLOW_DOCUMENT_MS / 2
const LINES = [96, 91, 98, 62, 0, 94, 97, 88, 95, 40, 0, 92, 97, 85]

/**
 * The page of a document whose text has not arrived. Give it the path as `key`: the wait is counted from
 * when it appears. When the read has `failed`, the document is asked for again until it is here.
 */
export function DocumentWait({ path, failed, retry }: { path: string; failed: boolean; retry: () => Promise<unknown> }): JSX.Element | null {
  const cloud = useCloudFiles((state) => state)
  const away = cloud?.away.has(path) ?? false
  const [started] = useState(Date.now)
  const [now, setNow] = useState(started)
  const [facts, setFacts] = useState<CloudWaitFacts>({ running: null, offline: false })
  const latest = useRef({ failed, retry })
  latest.current = { failed, retry }
  const asking = useRef(false)

  useEffect(() => {
    if (!away) return
    let current = true
    setCloudWaiting(path)
    // One request at a time: each one holds a thread for as long as the document is held up.
    const askAgain = (): void => {
      if (!latest.current.failed || asking.current) return
      asking.current = true
      void latest.current.retry().catch(() => {}).finally(() => { asking.current = false })
    }
    const look = (): void => {
      setNow(Date.now())
      void window.writeflex.cloudFiles.waiting().then((next) => { if (current) setFacts(next) }, () => {})
    }
    const timers = [
      setTimeout(look, FIRST_FACTS_MS),
      ...[SLOW_DOCUMENT_MS, STUCK_DOCUMENT_MS].map((due) => setTimeout(() => setNow(Date.now()), Math.max(0, started + due - Date.now()))),
    ]
    const repeat = setInterval(() => { look(); askAgain() }, LOOK_AGAIN_MS)
    return () => {
      current = false
      timers.forEach(clearTimeout)
      clearInterval(repeat)
      setCloudWaiting(null)
      // It has just arrived, or the page is going: a read that had failed is made once more.
      askAgain()
    }
  }, [away, path, started])

  if (!cloud || !away) return null
  const message = documentMessage({ ...facts, failed, waitedMs: now - started }, cloud.service)
  return (
    <div className="od-page" data-testid="document-wait">
      <div className="od-doc">
        <h1>{path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')}</h1>
        {message && <CloudNote message={message} folder={cloud.folder} />}
        <div className="od-lines" aria-hidden="true">{LINES.map((width, index) => <i key={index} style={{ width: `${width}%` }} />)}</div>
      </div>
    </div>
  )
}
