import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { gitState, routeOf, gitTone, busyHeading, busySentence, offlineSentence, pendingUnknownSentence, nothingWaiting, historyHeading, historyLabel, historySentence, heldCount, heldSummary, heldRowStatus, flaggedHeld, largeHeld, flaggedSentence, heldHistoryNote, heldStaySentence, largeCheckAnnouncement, heldSentence, largeCheckSentence, leftAtQuitSentence, activitySentence, activityDetail, activityTime, noRecordBeforeSentence, activityGapSentence, stopSentences, stopSentence, shortReason, documents, unsentNames, shortPath, type GitView, type GitSyncAction } from '../../../shared/git-sync-view'
import { calendarTime } from '../components/relative-time'
import type { ReactNode } from 'react'
import { presentProtection, turnOnCaution } from '../../../shared/remote-protection'
import './git-sync.css'
export function useGitSync(root: string | null, readDirty: () => string[]) {
  const [view, setView] = useState<GitView | null>(null), current = useRef({ root, readDirty })
  current.current = { root, readDirty }
  const call = useCallback(async (action: GitSyncAction, value?: unknown) => {
    const captured = current.current.root
    const next = await window.writeflex.gitSync.call({ action, value })
    if (current.current.root !== captured || next?.root !== captured) return null
    // The week is answered from the event log alone: only its lines change.
    if (action === 'activity-week') { setView(previous => previous ? { ...previous, activity: next.activity, activityWeek: true, activityNoRecordBefore: next.activityNoRecordBefore, activityGap: next.activityGap } : next); return next }
    setView(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    return next
  }, [])
  useEffect(() => {
    setView(null)
    const off = window.writeflex.gitSync.onPrepare(input => {
      if (input.root === current.current.root) void window.writeflex.gitSync.buffers({ ...input, paths: current.current.readDirty() })
    })
    if (root) void call('open')
    const timer = setInterval(() => { if (current.current.root) void call('status') }, 1000)
    const clock = setInterval(() => setView(v => v ? { ...v } : v), 60000)
    return () => { off(); clearInterval(timer); clearInterval(clock) }
  }, [root])
  return { view: view?.root === root ? view : null, call }
}
export type GitController = ReturnType<typeof useGitSync>
const age = calendarTime
const source = (name?: string) => !name || name === 'other copy' ? 'another computer' : name
const needs = (n: number) => `${documents(n)} ${n === 1 ? 'needs' : 'need'} you`
function Heading({ tone, children, id }: { tone: string; children: ReactNode; id?: string }) {
  return <h2 id={id} className="sync-heading"><i className={`sync-dot ${tone}`} aria-hidden="true" />{children}</h2>
}
function KeptPair({ pair, first, open, dismiss }: {
  pair: GitView['result']['pairs'][number]; first: boolean; open: (path: string) => void; dismiss: () => void
}) {
  const beside = folder(pair.local) === folder(pair.other)
  const local = beside ? fileName(pair.local) : pair.local
  const other = beside ? fileName(pair.other) : pair.other
  const from = source(pair.from)
  const version = from === 'another computer' ? 'The version from another computer' : 'The ' + from + ' version'
  return <article>
    <p><strong title={pair.local}>{local}</strong> was changed here and on {from}. Yours is still <span title={pair.local}>{local}</span>. {version} is saved {beside ? 'beside it as' : 'as'} <strong title={pair.other}>{other}</strong>. Nothing was merged.</p>
    <div className="git-actions">
      <button className={first ? 'btn primary' : 'btn'} onClick={() => { open(pair.local); open(pair.other) }}>Open both</button>
      <button className="btn" onClick={dismiss}>I have dealt with this</button>
    </div>
    <p className="git-history-notice">Both files stay in the vault until you remove one.</p>
  </article>
}
function Rows({ rows }: { rows: Array<[string, string]> }) {
  return <dl className="sync-list git-rows">{rows.map(([name, value]) => <div className="trow" key={name}><dt>{name} </dt><dd>{value}</dd></div>)}</dl>
}
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
/** Check ticket 08: what sync did, from the machine-local event log (never Git). Five lines, or the last week. */
function RecentActivity({ view, showWeek }: { view: GitView; showWeek: () => void }) {
  const now = Date.now()
  return <section className="git-state git-activity" aria-label="Recent activity">
    <h2 className="sync-heading git-activity-heading">Recent activity</h2>
    {view.activityWeek && view.activityGap && <p className="git-history-notice">{activityGapSentence}</p>}
    {view.activityWeek && view.activityNoRecordBefore !== undefined && <p className="git-history-notice">{noRecordBeforeSentence(view.activityNoRecordBefore)}</p>}
    <ol className="git-activity-list">{view.activity!.map(item => {
      const detail = activityDetail(item)
      return <li key={item.id}><time dateTime={new Date(item.at).toISOString()}>{activityTime(item.at, now)}</time><span>{activitySentence(item)}{detail && <small>{detail}</small>}</span></li>
    })}</ol>
    {!view.activityWeek && <p><button className="git-link" onClick={showWeek}>Show the last week</button></p>}
  </section>
}
/** Issue 257: the remote copy of this folder, from WriteFlex sync's own state when sync is on, otherwise from the backup tool's records; never from a save. */
export function ProtectionSection({ view }: { view: GitView }) {
  const p = presentProtection(view.protection, routeOf(view), Date.now(), view.protection?.tool ?? view.backupTool)
  return <section className="git-state git-protection" aria-label="Remote copy" data-protection={p.tone}>
    <Heading tone={p.tone}>{p.heading}</Heading>
    <ul className="git-routes">{p.routes.map(r => <li key={r.name} data-route={r.name}><i className={`sync-dot ${r.tone}`} aria-hidden="true" /><span><strong>{r.name}:</strong> {r.text}</span></li>)}</ul>
    {p.lines.map(line => <p key={line}>{line}</p>)}
    {p.caution && <p className="git-protection-caution" role="note"><i className="sync-dot amber" aria-hidden="true" /> {p.caution}</p>}
    {p.gaps.length > 0 && <div className="git-protection-gaps" role="note">{p.gaps.map(line => <p key={line}>{line}</p>)}</div>}
  </section>
}
/** Status-bar mark for a Git vault whose WriteFlex sync is off: what the backup tool's records say, in a few words. */
export function ProtectionMark({ view, onOpen }: { view: GitView; onOpen: () => void }) {
  const p = presentProtection(view.protection, routeOf(view), Date.now(), view.protection?.tool ?? view.backupTool)
  const detail = `${p.heading}. ${[...p.routes.map(r => `${r.name}: ${r.text}`), ...p.lines, ...p.gaps].join(' ')}`
  return <button className={`git-sync-mark protection-mark ${p.tone}`} aria-label={`Remote copy: ${p.label}`} title={detail} onClick={onOpen}><i aria-hidden="true" /><strong>{p.label}</strong><span className="sync-announcement" role="status" aria-live="polite">{p.heading}</span></button>
}
export function GitMark({ controller, onOpen }: { controller: GitController; onOpen: () => void }) {
  const v = controller.view
  if (!v?.result.enabled) return null
  const state = gitState(v), r = v.result, tone = gitTone(state, v.busy)
  const label = state === 4 ? 'Sync stopped: ' + shortReason[v.toolFault ? 'tools-missing' : r.reason!.code]
    : state === 5 ? r.pairs.length + (r.pairs.length === 1 ? ' needs you' : ' need you')
    : state === 6 ? r.held!.length + ' held back'
    : state === 7 ? 'Offline'
    : state === 8 && r.pending.length ? r.pending.length + ' to send'
    : state === 8 ? busyHeading
    : state === 9 ? historyLabel
    : v.busy ? 'Updating…'
    : state === 3 ? r.pending.length + ' to send' : 'Up to date'
  const detail = state === 4 ? 'Sync stopped: ' + (v.toolFault ?? stopSentence(r.reason!))
    : state === 6 ? heldSummary(largeHeld(r.held).length, r.reason?.code === 'network-unavailable', flaggedHeld(r.held).length)
    : state === 7 || state === 8 || state === 9 ? label
    : v.leftAtQuit ? leftAtQuitSentence[v.leftAtQuit]
    : state === 2 ? documents(r.incoming.length) + ' updated from ' + source(r.lastReceived?.from) : label
  return <button className={`git-sync-mark ${tone}`} aria-label={detail} title={detail} onClick={onOpen}><i aria-hidden="true" /><strong>{label}</strong><span className="sync-announcement" role="status" aria-live="polite">{detail}</span></button>
}
export function GitPanel({ controller, open, modifiedAt = {} }: { controller: GitController; open: (path: string) => void; modifiedAt?: Record<string, number> }) {
  const [change, setChange] = useState(false), v = controller.view
  const [confirmRoot, setConfirmRoot] = useState<string>()
  const [turnOffProblem, setTurnOffProblem] = useState<string>()
  const [turningOff, setTurningOff] = useState(false)
  const sendThenOff = useRef<HTMLButtonElement>(null)
  const turnOff = useRef<HTMLButtonElement>(null)
  const turnOffHeading = useId()
  const confirming = Boolean(v?.result.enabled && confirmRoot === v.root)
  useEffect(() => {
    if (confirming && !turningOff) sendThenOff.current?.focus()
  }, [confirming, turningOff])

  if (!v) return null
  const r = v.result, call = controller.call, state = gitState(v)
  const location = r.location ?? (v.discovery.state === 'ready' ? v.discovery : undefined)
  const localRemote = v.discovery.state === 'ready' ? v.discovery.localPath : location?.localPath
  const destination = localRemote ? shortPath(localRemote) : location ? `${location.host} repository ${location.repository} (Git)` : 'previously connected repository (Git)'
  const edited = (path: string) => { const time = modifiedAt[path] ?? v.edits?.[path]; return time === undefined ? 'edit time not known' : `edited ${age(time)}` }
  const button = (label: string, action: GitSyncAction, primary = true) => <button className={`btn${primary ? ' primary' : ''}`} disabled={v.busy && action !== 'disable'} onClick={() => void call(action)}>{label}</button>
  const finishTurnOff = async (action: 'disable' | 'disable-keep' | 'send-and-disable') => {
    setTurningOff(true)
    setTurnOffProblem(undefined)
    try {
      const next = await call(action)
      if (!next) return
      if (next.result.enabled) {
        setTurnOffProblem(next.turnOffProblem)
        setConfirmRoot(next.root)
      } else {
        setConfirmRoot(undefined)
        setChange(false)
      }
    } catch {
      setConfirmRoot(v.root)
      setTurnOffProblem(stopSentences['operation-failed'])
    } finally { setTurningOff(false) }
  }
  const kept = v.unsentAtDisable
  const keptNames = kept ? unsentNames([...kept.documents, ...(kept.history ? ['version history'] : []), ...kept.held]) : ''
  const keptNotice = kept?.unknown ? <p className="git-history-notice">{pendingUnknownSentence}</p>
    : keptNames && <p className="git-history-notice">Not sent before sync was turned off: <strong>{keptNames}</strong>.</p>
  if (v.experimentalOff && v.restartPending === 'on') return <section className="sync-panel git-panel" aria-label="Vault sync">
    <ProtectionSection view={v} />
    <Heading tone="blue">Sync starts after a restart</Heading>
    <p>Vault sync with Git is switched on and starts the next time WriteFlex opens. Quit and reopen WriteFlex, then come back here to turn sync on for this vault.</p>
  </section>
  // One of WriteFlex's own sync tools is missing or cannot run: no Git runs and nothing is installed; the sentence names it.
  if (v.discovery.state === 'tools-missing') return <section className="sync-panel git-panel" aria-label="Vault sync"><ProtectionSection view={v} /><section className="git-state">{v.paused ? <Heading tone="red">Sync has stopped</Heading> : <Heading tone="blue">Sync this vault</Heading>}<p role={v.turnOffProblem ? 'alert' : undefined}>{v.discovery.reason}</p></section>{keptNotice}{v.paused && <p>Sync is switched on for this vault and is paused. Nothing is sent or received. {pendingUnknownSentence} <button className="git-link" onClick={() => void call('disable')}>Turn sync off</button></p>}</section>
  // Vault sync with Git switched off at launch: the remote copy (issue 257), what a save means, and one plain line when
  // this vault has been part of sync. Nothing here offers to turn sync on or runs it.
  if (v.experimentalOff) return <section className="sync-panel git-panel" aria-label="Vault sync"><ProtectionSection view={v} /><p>WriteFlex sync is off for this vault. WriteFlex saves your writing on this Mac only and sends nothing anywhere.</p>{v.syncMarker && <p>Vault sync with Git is switched off (experimental).</p>}</section>
  if (!r.enabled) return <section className="sync-panel git-panel" aria-label="Vault sync"><ProtectionSection view={v} /><Heading tone="blue">Sync this vault</Heading>{v.toolFault && <p>{v.toolFault}</p>}{r.warnings.filter(w=>w.message.includes("while sync is off")).map(w=><p className="git-history-notice" key={w.path}>{w.message}</p>)}{r.reason ? <p>{stopSentence(r.reason)}</p> : v.discovery.state === 'ready' ? <><p>WriteFlex sync is off for this vault. WriteFlex saves your writing on this Mac only and sends nothing anywhere.</p><p>Turn it on and WriteFlex sends this folder&rsquo;s changes to <span title={localRemote}>{localRemote ? shortPath(localRemote) : `${v.discovery.host} repository ${v.discovery.repository}`}</span>, branch {v.discovery.branch}: it checks when you open the vault, sends three minutes after your last save, and sends when you quit.</p></> : <p>{v.discovery.state === 'unsupported' ? stopSentences.unsupported : v.discovery.state === 'detached' ? 'Choose a branch for this folder with Git before turning on sync.' : v.discovery.state === 'operation-in-progress' ? 'Another update is unfinished in this folder. Finish it with Git before turning on sync.' : v.discovery.state === 'no-remote' ? 'This folder has no place to send changes. Connect it to a repository with Git before turning on sync.' : v.discovery.state === 'ambiguous-remote' ? 'This folder has more than one possible place to send changes. Choose one with Git before turning on sync.' : 'This folder cannot be safely updated here. Check its location and arrangement with Git.'}</p>}{keptNotice}{!r.reason && v.discovery.state === 'ready' && turnOnCaution(v.protection) && <p className="git-protection-caution" role="note"><i className="sync-dot amber" aria-hidden="true" /> {turnOnCaution(v.protection)}</p>}{!r.reason && v.discovery.state === 'ready' && button('Turn on sync for this vault', 'enable')}</section>
  const waiting = r.pending.length > 0 || r.internalPending.length > 0
  const offline = r.reason?.code === 'network-unavailable'
  const historyOnly = !r.pendingUnknown && r.pending.length === 0 && r.internalPending.length > 0
  const held = largeHeld(r.held), flagged = flaggedHeld(r.held), heldNote = heldHistoryNote(r.heldHistory, flagged.length)
  const checks = new Map(r.largeChecks?.map(check => [check.path, check]))
  const cleared = r.largeChecks?.filter(check => check.state === 'unchanged' && !held.some(file => file.path === check.path)) ?? []
  const holdRows = [
    ...held.map(file => ({ path: file.path, status: checks.get(file.path)?.state ?? file.state, cause: file.cause, title: heldSentence(file, !r.reason) })),
    ...cleared.map(check => ({ path: check.path, status: check.state, cause: undefined, title: largeCheckSentence(check) })),
  ]
  const lastSent = r.lastSentAt === undefined ? '' : 'Last sent ' + age(r.lastSentAt) + '.'
  const destinationName = localRemote ? shortPath(localRemote) : location ? location.host + ' repository ' + location.repository : 'the connected repository'
  return <section className="sync-panel git-panel" aria-label="Vault sync" aria-busy={v.busy}>
    <div role="status" aria-live="polite" className="sync-announcement">{state === 4 ? 'Sync has stopped' : state === 5 ? needs(r.pairs.length) : state === 3 ? `${documents(r.pending.length)} waiting to be sent` : state === 6 ? heldSummary(held.length, offline, flagged.length) : state === 7 ? 'Offline' : state === 8 ? busyHeading : state === 9 ? historyLabel : state === 2 ? `${documents(r.incoming.length)} updated from ${source(r.lastReceived?.from)}` : 'Up to date'}</div>
    {state === 1 && <section className="git-state"><Heading tone="green">Up to date</Heading><p title={localRemote}>Everything here is also in {destinationName}.{lastSent && ' ' + lastSent}</p><Rows rows={[
      ['This Mac:', r.computerName], ['Last change from elsewhere:', r.lastReceived ? `${source(r.lastReceived.from)}, ${age(r.lastReceived.at)}` : 'None yet'],
    ]} />{button('Sync now', 'fetch', false)}</section>}
    {state === 4 && <section className="git-state"><Heading tone="red">Sync has stopped</Heading><p>{v.toolFault ?? (r.reason ? stopSentence(r.reason) : '')}</p><p>{lastSent && lastSent + ' '}{r.pendingUnknown ? pendingUnknownSentence : r.pending.length ? 'Your writing is saved on this Mac only.' : historyOnly ? 'Version history is waiting to be sent.' : nothingWaiting}</p>{r.pending.length > 0 && <Rows rows={[[ 'Waiting to be sent:', documents(r.pending.length) ]]} />}{v.toolFault ? button('Sync now', 'fetch', false) : button('Try now', 'send')}</section>}
    {state === 7 && <section className="git-state"><Heading tone="grey">Offline</Heading><p>{r.pendingUnknown ? pendingUnknownSentence : r.lastSentAt === undefined ? nothingWaiting : 'Everything here was sent ' + age(r.lastSentAt) + '.'} {offlineSentence}</p>{button('Check now', 'fetch', false)}</section>}
    {state === 8 && <section className="git-state"><Heading tone="blue">{busyHeading}</Heading><p>{busySentence(v.nextBusyRetryAt)}</p>{r.pending.length > 0 && <Rows rows={r.pending.map(d => [d.path, edited(d.path)])} />}{button('Try now', 'send', false)}</section>}
    {!!r.pairs.length && <section className="git-state"><Heading tone="amber">{needs(r.pairs.length)}</Heading>{r.pairs.map((pair, i) => <KeptPair key={pair.id} pair={pair} first={i === 0} open={open} dismiss={() => void call('done', pair.id)} />)}{offline && <p>Offline. {offlineSentence}</p>}{state === 5 && !r.reason && !r.pendingUnknown && !waiting && !r.held?.length && <p>Everything else is up to date.</p>}</section>}
    {historyOnly && <section className="git-state"><Heading tone="blue">{historyHeading}</Heading><p>{historySentence}</p>{r.reason?.code === 'network-unavailable' && state !== 4 && <p>Will send when you are back online.</p>}{button('Send now', 'send', false)}</section>}
    {r.pending.length > 0 && state !== 8 && <section className="git-state"><Heading tone="blue">{documents(r.pending.length)} waiting to be sent</Heading><p>WriteFlex sends {v.wait} minute{v.wait === 1 ? '' : 's'} after you stop typing, and when you quit.</p>{r.reason?.code === 'network-unavailable' && state !== 4 && <p>Will send when you are back online.</p>}<Rows rows={r.pending.map(d => [d.path, edited(d.path)])} />{button('Send now', 'send')}</section>}
    {flagged.length > 0 && <section className="git-state">
      <Heading tone="amber">{heldCount(0, flagged.length)}</Heading>
      <p>{flaggedSentence(flagged, !r.reason)}</p>
      <dl className="sync-list git-rows git-held-rows">{flagged.map(file => <div className="trow" key={file.path} title={heldSentence(file, !r.reason)}>
        <dt><strong>{fileName(file.path)}</strong><small>{folder(file.path) || fileName(v.root)}</small></dt><dd>{heldRowStatus(file.state, file.cause, file.kind)}</dd>
      </div>)}</dl>
      {heldNote && <p className="git-held-note"><small>{heldNote}</small></p>}
    </section>}
    {holdRows.length > 0 && <section className="git-state">
      <Heading tone="amber">{heldCount(held.length)}</Heading>
      <p>{offline ? 'Offline. ' + offlineSentence : 'WriteFlex leaves large files alone and sends the rest of your writing as usual.'}</p>
      <dl className="sync-list git-rows git-held-rows">{holdRows.map(row => <div className="trow" key={row.path} title={row.title}>
        <dt><strong>{fileName(row.path)}</strong><small>{folder(row.path) || fileName(v.root)}</small></dt><dd>{heldRowStatus(row.status, row.cause)}</dd>
      </div>)}</dl>
      {held.length > 0 && button('Check large files now', 'check-large-files', false)}
    </section>}
    <div role="status" aria-live="polite" className="sync-announcement">{r.largeChecks && largeCheckAnnouncement(r.largeChecks)}</div>
    {r.pendingUnknown && state !== 4 && state !== 7 && <p className="git-history-notice" role="status">{pendingUnknownSentence}</p>}
    {!!r.incoming.length && <section className="git-state"><Heading tone="green">{documents(r.incoming.length)} updated from {source(r.lastReceived?.from)}</Heading>{r.lastReceived && <p>Brought in {age(r.lastReceived.at)}.</p>}<Rows rows={r.incoming.map(d => [d.path, d.kind === 'new' ? 'new' : d.kind === 'removed' ? 'removed' : 'changed'])} /><button className="btn primary" disabled={!r.incoming.some(d => d.kind !== 'removed')} title={r.incoming.every(d => d.kind === 'removed') ? 'These documents were removed. Their names are listed above.' : undefined} onClick={() => { const d = r.incoming.find(d => d.kind !== 'removed'); if (d) open(d.path) }}>Show what changed</button><p>Nothing of yours was overwritten.</p></section>}
    {v.leftAtQuit && <p className="git-history-notice" role="status" aria-live="polite">{leftAtQuitSentence[v.leftAtQuit]}</p>}
    {[...new Set(r.warnings.filter(w => w.code === 'history-kept').map(w => w.message))].map(message => <p className="git-history-notice" role="status" aria-live="polite" key={message}>{message}</p>)}
    {!!v.activity?.length && <RecentActivity view={v} showWeek={() => void call('activity-week')} />}
    <ProtectionSection view={v} />
    {v.restartPending === 'off' && <p className="git-history-notice">Vault sync with Git is switched off in Settings and stops the next time WriteFlex opens.</p>}
    <footer>
      <p title={localRemote}>Kept in: {destination}</p>
      {confirming ? <div role="group" aria-labelledby={turnOffHeading}>
        <Heading id={turnOffHeading} tone="amber">Turn sync off?</Heading>
        {r.pending.length > 0 && <p>{documents(r.pending.length)} {r.pending.length === 1 ? 'has' : 'have'} not been sent: <strong>{unsentNames(r.pending.map(d => d.path))}</strong>. If sync is turned off now {r.pending.length === 1 ? 'it stays' : 'they stay'} on this Mac only.</p>}
        {r.internalPending.length > 0 && <p>Version history has not been sent.</p>}
        {(held.length > 0 || flagged.length > 0) && <p>{heldStaySentence(held.length, flagged.length)}</p>}
        {turnOffProblem ? <p role="alert">{turnOffProblem}</p> : r.pendingUnknown && <p>{pendingUnknownSentence}</p>}
        <div className="git-actions">
          <button ref={sendThenOff} className="btn primary" disabled={turningOff} onClick={() => void finishTurnOff('send-and-disable')}>Send, then turn off</button>
          <button className="btn" disabled={turningOff || v.busy} onClick={() => void finishTurnOff('disable-keep')}>Turn off, keep them on this Mac</button>
          <button className="btn" disabled={turningOff} onClick={() => { setConfirmRoot(undefined); setTurnOffProblem(undefined); requestAnimationFrame(() => turnOff.current?.focus()) }}>Keep sync on</button>
        </div>
      </div> : <>
        <p>Sends automatically · <button className="git-link" onClick={() => setChange(!change)}>Change</button></p>
        {change && <>
          <label>Send after <select value={v.wait} onChange={e => void call('wait', Number(e.target.value))}>{[1,3,10].map(n => <option key={n} value={n}>{n} minute{n === 1 ? '' : 's'}</option>)}</select></label>
          <button ref={turnOff} className="btn" disabled={turningOff} onClick={() => void finishTurnOff('disable')}>Turn sync off</button>
        </>}
      </>}
    </footer>
  </section>
}
