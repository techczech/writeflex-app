import { test, expect } from 'bun:test'
import { gitState, stopSentences, shortReason, documents, stopSentence, shortPath, gitTone, historyLabel, unsentWriting, bundledToolSentence, type GitView } from '../../src/shared/git-sync-view'
function view(): GitView { return { root: '/test', gitFolder: true, discovery: { state: 'no-remote', reason: 'No place yet.' }, busy: false, wait: 3, result: { state: 'up-to-date', enabled: true, computerName: 'This Mac', pending: [], incoming: [], pairs: [], warnings: [], internalPending: [] } } }
test('stopped, attention, outgoing and incoming precedence retains every lower list', () => {
  const v = view(); v.result.incoming.push({ path: 'incoming.md', kind: 'changed' }); expect(gitState(v)).toBe(2)
  v.result.pending.push({ path: 'local.md', kind: 'changed' }); expect(gitState(v)).toBe(3)
  v.result.pairs.push({ id: 'pair', local: 'a.md', other: 'b.md', from: 'Other Mac', at: 1 }); expect(gitState(v)).toBe(5)
  v.result.reason = { code: 'auth-refused', message: 'not displayed' }; expect(gitState(v)).toBe(4)
  expect(v.result.pending).toHaveLength(1); expect(v.result.incoming).toHaveLength(1); expect(v.result.pairs).toHaveLength(1)
})
test('offline waiting stays outgoing until exactly fifteen minutes; every reason has words and a short label', () => {
  const v = view(); v.result.pending.push({ path: 'local.md', kind: 'changed' }); v.result.reason = { code: 'network-unavailable', message: 'not displayed' }; v.failedAt = 1000
  expect(gitState(v, 900999)).toBe(3); expect(gitState(v, 901000)).toBe(4)
  expect(Object.keys(stopSentences)).toHaveLength(22)
  for (const code of Object.keys(stopSentences) as Array<keyof typeof stopSentences>) { expect(stopSentences[code]).toMatch(/\.$/); expect(shortReason[code].split(' ').length).toBeLessThanOrEqual(4) }
})

test('every stopped reason maps to a compact approved phrase', () => {
  expect(Object.keys(shortReason).sort()).toEqual(Object.keys(stopSentences).sort())
  for (const phrase of Object.values(shortReason)) expect(['offline', 'sign in', 'check a document', 'check a large file', 'needs attention']).toContain(phrase)
  expect(shortReason['network-unavailable']).toBe('offline')
  expect(shortReason['auth-refused']).toBe('sign in')
  expect(shortReason['secret-found']).toBe('check a document')
  expect(stopSentences['remote-not-found']).toBe('WriteFlex could not find the connected repository, or no longer has access to it. Nothing can be sent or received until that is put right. Your writing is saved on this Mac.')
  expect(stopSentence({ code: 'remote-not-found', message: '', place: 'github.com/fixture/vault' })).toBe('WriteFlex could not find github.com/fixture/vault, or no longer has access to it. Nothing can be sent or received until that is put right. Your writing is saved on this Mac.')
  expect(documents(1)).toBe('1 document'); expect(documents(2)).toBe('2 documents')
  expect(stopSentence({code: 'secret-found', message: '', document: 'draft.md'})).toBe('A possible password or key was found in draft.md. Remove it, then try again.')
  expect(stopSentence({code: 'secret-found', message: '', document: '.bridle/objects/abc'})).toContain('a saved version of a document')
  expect(shortPath('/a/very/long/path/to/a/repository/on/a/mounted/disk')).toContain('…')

  // Ticket 13: a missing or unrunnable bundled tool, named, in the stopped style; nothing to install, no other Git.
  expect(bundledToolSentence('Git')).toBe("WriteFlex's own copy of Git is missing or cannot run: reinstall or update WriteFlex.")
  expect(bundledToolSentence('Git LFS')).toBe("WriteFlex's own copy of Git LFS is missing or cannot run: reinstall or update WriteFlex.")
  expect(bundledToolSentence('gitleaks')).toBe("WriteFlex's own copy of gitleaks, the password and key safety check, is missing or cannot run: reinstall or update WriteFlex.")
  expect(stopSentences['tools-missing']).toBe(bundledToolSentence('Git'))
  expect(shortReason['tools-missing']).toBe('needs attention')
  for (const sentence of Object.values(stopSentences)) expect(sentence).not.toMatch(/Command Line Tools|Xcode|Homebrew|install gitleaks/i)
})

test('offline with everything sent stays grey, even past fifteen minutes', () => {
  const v = view()
  v.result.reason = { code: 'network-unavailable', message: '' }
  v.result.lastSentAt = 500
  v.failedAt = 1000
  expect(gitState(v, 901000)).toBe(7)
  v.result.held = [{ path: 'scan.lfs', cause: 'lfs', state: 'needs-checking' }]
  expect(gitState(v, 901000)).toBe(6)
  v.result.pairs.push({ id: 'pair', local: 'a.md', other: 'b.md', from: 'Other Mac', at: 1 })
  expect(gitState(v, 901000)).toBe(5)
})

test('a busy Git index stays blue until writing has waited fifteen minutes', () => {
  const v = view()
  v.result.reason = { code: 'index-busy', message: '' }
  v.failedAt = 1000
  expect(gitState(v, 901000)).toBe(8)
  v.result.pending.push({ path: 'draft.md', kind: 'changed' })
  expect(gitState(v, 900999)).toBe(8)
  expect(gitState(v, 901000)).toBe(4)
})

test('history alone has its own state and status label', () => {
  const v = view()
  v.result.internalPending.push('.bridle/journal.jsonl')
  expect(gitState(v)).toBe(9)
  expect(gitTone(gitState(v), false)).toBe('blue')
  expect(historyLabel).toBe('History to send')
})

test('held-file wording uses the actual count and concise instructions', async () => {
  const { heldCount, heldSummary, largeCheckAnnouncement, heldRowStatus } = await import('../../src/shared/git-sync-view')
  expect(heldCount(1)).toBe('1 large file held back')
  expect(heldCount(2)).toBe('2 large files held back')
  expect(heldSummary(2)).toBe('2 large files held back. Other writing is sent as usual.')
  expect(heldRowStatus('changed', 'lfs')).toBe('changed · send it with Git and Git LFS')
  expect(heldRowStatus('changed', 'size')).toBe('changed · send it with Git')
  expect(heldRowStatus('needs-checking')).toBe('not checked yet')
  expect(heldRowStatus('unchanged')).toBe('unchanged · no longer held')
  expect(largeCheckAnnouncement([{ path: 'a.lfs', state: 'changed' }, { path: 'b.lfs', state: 'unchanged' }])).toBe('Checked 2 large files: 1 unchanged, 1 changed.')
})

test('a document held back for the secret check reads as state 6, with the ticket 14 wording everywhere', async () => {
  const { heldCount, heldSummary, heldLabel, heldRowStatus, heldSentence, flaggedSentence, heldHistoryNote, heldStaySentence, secretKindPhrase, routeOf } = await import('../../src/shared/git-sync-view')
  const { secretKind, SECRET_KINDS } = await import('../../src/main/git-vault-sync-flagged')
  const { presentProtection } = await import('../../src/shared/remote-protection')
  const v = view(), file = { path: 'notes/secret.md', cause: 'secret' as const, state: 'changed' as const, kind: 'github-token' as const }
  v.result.held = [file]; v.result.lastSentAt = 500
  expect(gitState(v)).toBe(6); expect(gitTone(gitState(v), false)).toBe('amber')
  expect(heldCount(0, 1)).toBe('1 document held back')
  expect(heldCount(0, 3)).toBe('3 documents held back')
  expect(heldCount(2, 3)).toBe('3 documents and 2 large files held back')
  expect(heldSummary(0, false, 1)).toBe('1 document held back. Other writing is sent as usual.')
  expect(heldLabel([file])).toBe('Documents held back')
  expect(heldLabel([file, { path: 'big.bin', cause: 'size', state: 'changed' }])).toBe('Files held back')
  expect(heldLabel([{ path: 'big.bin', cause: 'size', state: 'changed' }])).toBe('Large files held back')
  expect(heldRowStatus('changed', 'secret', 'github-token')).toBe('looks like a GitHub token')
  expect(heldRowStatus('changed', 'secret')).toBe('looks like a possible password or key')
  expect(flaggedSentence([file])).toBe('A possible password or key was found in notes/secret.md. It is not being sent. Other writing is sent as usual. Remove it from the document and it will be sent.')
  expect(flaggedSentence([file, { ...file, path: 'b.md' }])).toBe('A possible password or key was found in notes/secret.md, b.md. They are not being sent. Other writing is sent as usual. Remove it from these documents and they will be sent.')
  expect(heldSentence(file)).toBe(flaggedSentence([file]))
  expect(heldHistoryNote({ folders: [{ folder: '', name: 'Vault' }], removals: 0 }, 1)).toBe('Saved versions in Vault wait with it, so the other Mac never gets a version it cannot open.')
  expect(heldHistoryNote({ folders: [{ folder: '', name: 'Vault' }, { folder: 'notes', name: 'notes' }], removals: 2 }, 2)).toBe('Saved versions in Vault, notes wait with them, so the other Mac never gets a version it cannot open. 2 removals wait with them too.')
  expect(heldHistoryNote({ folders: [{ folder: '', name: 'Vault' }], removals: 1 }, 1)).toBe('Saved versions in Vault wait with it, so the other Mac never gets a version it cannot open. 1 removal waits with it too.')
  expect(heldHistoryNote({ folders: [], removals: 1 }, 1)).toBe('1 removal waits with it.')
  expect(heldHistoryNote({ folders: [], removals: 3 }, 2)).toBe('3 removals wait with them.')
  expect(heldStaySentence(0, 1)).toBe('1 document is held back and stays on this Mac.')
  expect(heldStaySentence(2, 0)).toBe('2 large files are held back and stay on this Mac.')
  const remote = presentProtection(undefined, routeOf(v), 1000)
  expect(remote).toMatchObject({ heading: 'Some files held back', tone: 'amber' })
  expect(remote.routes[0].text).toStartWith('On; 1 document held back, other writing sent')
  // The closed table: first matching row wins; a phrase for every code.
  expect(['private-key', 'github-pat', 'gitlab-pat', 'slack-bot-token', 'aws-access-token', 'yandex-aws-access-token', 'gcp-api-key', 'openai-api-key', 'hashicorp-tf-password', 'jwt', 'jwt-base64', 'generic-api-key', 'stripe-access-token'].map(secretKind))
    .toEqual(['private-key', 'github-token', 'gitlab-token', 'slack-token', 'cloud-key', 'cloud-key', 'cloud-key', 'ai-key', 'password', 'sign-in-token', 'sign-in-token', 'api-key', 'other'])
  for (const kind of SECRET_KINDS) expect(secretKindPhrase[kind]).toMatch(/^an? /)
})

test('the busy sentence reports a scheduled retry or a check while the window is in use', async () => {
  const { busySentence } = await import('../../src/shared/git-sync-view')
  const at = new Date(2026, 11, 2, 9, 42).getTime()
  expect(busySentence(at)).toBe('Another application is using this repository. WriteFlex tries again at 09:42; nothing is lost.')
  expect(busySentence()).toBe('Another application is using this repository. WriteFlex checks again when you next use this window; nothing is lost.')
})

test('offline with unknown work does not claim it was sent in the remote-copy row', async () => {
  const { presentProtection } = await import('../../src/shared/remote-protection')
  const route = { enabled: true, state: 7, lastSentAt: 500, pendingUnknown: true as const }
  expect(presentProtection(undefined, route).routes[0]).toMatchObject({
    tone: 'grey', text: 'Offline. WriteFlex could not tell what is waiting to be sent.',
  })
})

test('an unknown waiting list survives turning sync off', () => {
  expect(unsentWriting({ ...view().result, pendingUnknown: true })).toMatchObject({ unknown: true })
})

test('a bundled scanner or Git LFS fault keeps its own name in the stopped sentence', () => {
  for (const tool of ['gitleaks', 'Git LFS'] as const) {
    const message = bundledToolSentence(tool)
    expect(stopSentence({ code: 'tools-missing', message })).toBe(message)
  }
})
