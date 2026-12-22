// Git vault sync: an in-place edit Git can only see by its bytes (ADR-0055 "Ordering, collisions and live writes").
// An editor that writes a file in place keeps its inode; one that keeps the size and lands in the same second as the
// file's checkout leaves a stat block Git cannot tell from the old one. Git catches that case only through its racy
// rule: an index entry whose mtime is not older than the index file is checked by content. These cases build that
// state exactly (no timing): the edited file and its index entry share a stat block, the entry holds the old blob, and
// the index file's mtime equals the file's. Send must send the edit; a receive must keep it beside the incoming text.
// WriteFlex's own save (temporary file, then rename) gets a new inode, so it is a control here, not the fault.
import { expect } from 'bun:test'
import { lstat, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createGitleaksScanner } from '@app-patterns/vault-sync'
import { syncGit } from '../../src/main/git-vault-sync-git'
import { join } from 'node:path'
import { Workspace } from '../../src/main/workspace'
import { fixtureForFile, text, racyInPlaceEdit as racyEdit, gitSees as gitSeesChanged } from './git-vault-sync-fixture'
import { testWithSafeSyncGitAndGitleaks } from './git-sync-prerequisites'

const fixture = fixtureForFile()
const timeout = 60_000
type Fixture = Awaited<ReturnType<typeof fixture>>
const ORIGINAL = 'The initial draft.\n'
const EDITED = 'The changed draft.\n'

const racyInPlaceEdit = (f: Fixture, next: string, root = f.a, path = 'draft.md', before = ORIGINAL) => racyEdit(f, next, root, path, before)
const gitSees = (f: Fixture, root = f.a) => gitSeesChanged(f, root)

testWithSafeSyncGitAndGitleaks('a same-size in-place edit in the checkout second is sent', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    // Git's own racy rule sees the edit on the real index.
    expect(f.git(f.a, '-c', 'diff.autoRefreshIndex=false', 'diff', '--name-only')).toBe('draft.md')
    expect((await f.A.status(f.av)).state).toBe('waiting-to-send')
    const sent = await f.A.send(f.av)
    expect(sent.reason).toBeUndefined(); expect(sent.state).toBe('up-to-date')
    expect(f.git(f.a, 'show', 'origin/main:draft.md') + '\n').toBe(EDITED)
    expect((await f.B.fetchAndIntegrate(f.bv)).incoming).toContainEqual({ path: 'draft.md', kind: 'changed' })
    expect(await text(f.b, 'draft.md')).toBe(EDITED)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a same-size in-place edit in the checkout second survives an incoming edit of the same document', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    await f.put(f.b, 'draft.md', 'Mac B rewrote the draft.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const result = await f.A.fetchAndIntegrate(f.av)
    expect(await text(f.a, 'draft.md')).toBe(EDITED)
    expect(result.pairs).toHaveLength(1)
    expect(await text(f.a, result.pairs[0].other)).toBe('Mac B rewrote the draft.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a same-size in-place edit in the checkout second is still sent after a receive of another document', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    await f.put(f.b, 'second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    await f.A.fetchAndIntegrate(f.av)
    expect(await text(f.a, 'draft.md')).toBe(EDITED); expect(await text(f.a, 'second.md')).toBe('Mac B changed the second.\n')
    const sent = await f.A.send(f.av)
    expect(sent.reason).toBeUndefined()
    expect(f.git(f.a, 'show', 'origin/main:draft.md') + '\n').toBe(EDITED)
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('control: WriteFlex\'s own save replaces the inode, so Git sees it without the racy rule', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    const before = await lstat(join(f.a, 'draft.md'))
    await new Workspace(f.a).saveFile('draft.md', EDITED)
    expect((await lstat(join(f.a, 'draft.md'))).ino).not.toBe(before.ino)
    const sent = await f.A.send(f.av)
    expect(sent.reason).toBeUndefined()
    expect(f.git(f.a, 'show', 'origin/main:draft.md') + '\n').toBe(EDITED)
  } finally { await f.close() }
}, timeout)

// Each receive installs a fresh index file, newer than every cached entry; an entry the receive leaves alone keeps its old
// stat block. Without the prepared index clearing those blocks, Git stops checking the edit by content after the receive.
testWithSafeSyncGitAndGitleaks('a racy in-place sibling edit stays visible after a receive, so a later sibling change stops sync', async () => {
  const f = await fixture(true)
  try {
    await racyInPlaceEdit(f, 'Altered siblings.\n', f.a, 'sibling/notes.md', 'Original sibling.\n')
    expect(await gitSees(f)).toBe('sibling/notes.md')
    await f.put(f.b, 'vault/second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    expect((await f.A.fetchAndIntegrate(f.av)).state).not.toBe('stopped')
    expect(await text(f.a, 'vault/second.md')).toBe('Mac B changed the second.\n')
    expect(await gitSees(f)).toBe('sibling/notes.md')
    await f.put(f.b, 'sibling/notes.md', 'Remote sibling.\n'); f.git(f.b, 'commit', '-qam', 'Another tool updates the sibling'); f.git(f.b, 'push', '-q')
    const result = await f.A.fetchAndIntegrate(f.av)
    expect(result.reason?.code).toBe('sibling-changes')
    expect(await text(f.a, 'sibling/notes.md')).toBe('Altered siblings.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a racy in-place edit deferred by an unavailable scanner is kept beside a later incoming edit', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    await f.put(f.b, 'second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const stopped = await f.engineA({ scanner: createGitleaksScanner({ gitleaksPath: join(f.base, 'missing-scanner'), searchDirs: [] }) }).fetchAndIntegrate(f.av)
    expect(stopped.reason?.code).toBe('scanner-unavailable')
    expect(await text(f.a, 'second.md')).toBe('Mac B changed the second.\n'); expect(await text(f.a, 'draft.md')).toBe(EDITED)
    expect(await gitSees(f)).toBe('draft.md')
    await f.put(f.b, 'draft.md', 'Mac B rewrote the draft.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const result = await f.A.fetchAndIntegrate(f.av)
    expect(await text(f.a, 'draft.md')).toBe(EDITED)
    expect(result.pairs).toHaveLength(1)
    expect(await text(f.a, result.pairs[0].other)).toBe('Mac B rewrote the draft.\n')
  } finally { await f.close() }
}, timeout)

// The disposable diff index sits in a folder Git cannot write. Were it writable, \`git diff\` would refresh and rewrite
// the copy, and that writer reads every racy entry, also those outside the pathspec (large files included).
testWithSafeSyncGitAndGitleaks('a read-only diff never runs Git\'s index writer, so racy files outside its paths are not read', async () => {
  const f = await fixture()
  try {
    const counter = join(f.base, 'clean-runs')
    await writeFile(counter, '')
    f.git(f.a, 'config', 'filter.spy.clean', `echo run >> '${counter}'; cat`)
    await f.put(f.a, '.gitattributes', 'spy.txt filter=spy\n'); await f.put(f.a, 'spy.txt', 'Spy.\n')
    f.git(f.a, 'add', '.gitattributes', 'spy.txt'); f.git(f.a, 'commit', '-qm', 'Spy filter')
    // spy.txt racy: its entry and the index file share one second.
    const second = Math.floor(Date.now() / 1000) - 60
    await utimes(join(f.a, 'spy.txt'), second, second); f.git(f.a, 'update-index', '--refresh')
    await utimes(join(f.a, '.git/index'), second, second)
    // draft.md's stat block no longer matches (same bytes): Git's diff then refreshes the whole index and writes it.
    const later = second + 30; await utimes(join(f.a, 'draft.md'), later, later)
    await writeFile(counter, '')
    expect((await syncGit(f.a, f.gitEnv).run(['diff', '--name-only', '--', 'draft.md'])).code).toBe(0)
    expect(await readFile(counter, 'utf8')).toBe('')
    // Control: the same diff against the real, writable index runs the writer and the filter.
    f.git(f.a, '-c', 'diff.autoRefreshIndex=true', 'diff', '--name-only', '--', 'draft.md')
    expect(await readFile(counter, 'utf8')).toBe('run\n')
  } finally { await f.close() }
}, timeout)

// Every path that installs the real index, forced to fail where it can, then checked at the next receive: the edit must
// still stop a sibling change (a sibling) or stay beside the incoming text (a vault document). The PR lists the paths.

// A rollback (here: Git cannot move the branch, its lock is held) puts the original index bytes back. In a new file they
// would be newer than every entry and an edit only the racy rule shows would drop out of Git's view; the file keeps its time.
const holdBranch = (f: Fixture) => writeFile(join(f.a, '.git/refs/heads/main.lock'), '')
const releaseBranch = (f: Fixture) => rm(join(f.a, '.git/refs/heads/main.lock'))

testWithSafeSyncGitAndGitleaks('a racy in-place sibling edit stays visible after a receive rolled back at the branch, so a later sibling change stops sync', async () => {
  const f = await fixture(true)
  try {
    await racyInPlaceEdit(f, 'Altered siblings.\n', f.a, 'sibling/notes.md', 'Original sibling.\n')
    await f.put(f.b, 'vault/second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const head = f.git(f.a, 'rev-parse', 'HEAD'), index = await readFile(join(f.a, '.git/index'))
    await holdBranch(f)
    expect((await f.A.fetchAndIntegrate(f.av)).state).toBe('stopped')
    await releaseBranch(f)
    expect(f.git(f.a, 'rev-parse', 'HEAD')).toBe(head); expect(await readFile(join(f.a, '.git/index'))).toEqual(index)
    expect(await text(f.a, 'vault/second.md')).toBe('The second document.\n')
    expect(await gitSees(f)).toBe('sibling/notes.md')
    await f.put(f.b, 'sibling/notes.md', 'Remote sibling.\n'); f.git(f.b, 'commit', '-qam', 'Another tool updates the sibling'); f.git(f.b, 'push', '-q')
    expect((await f.A.fetchAndIntegrate(f.av)).reason?.code).toBe('sibling-changes')
    expect(await text(f.a, 'sibling/notes.md')).toBe('Altered siblings.\n')
  } finally { await f.close() }
}, timeout)

testWithSafeSyncGitAndGitleaks('a racy in-place edit deferred by an unavailable scanner stays beside a later incoming edit after a receive rolled back at the branch', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    await f.put(f.b, 'second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const index = await readFile(join(f.a, '.git/index'))
    await holdBranch(f)
    const stopped = await f.engineA({ scanner: createGitleaksScanner({ gitleaksPath: join(f.base, 'missing-scanner'), searchDirs: [] }) }).fetchAndIntegrate(f.av)
    expect(stopped.state).toBe('stopped')
    await releaseBranch(f)
    expect(await readFile(join(f.a, '.git/index'))).toEqual(index); expect(await text(f.a, 'second.md')).toBe('The second document.\n')
    expect(await gitSees(f)).toBe('draft.md')
    await f.put(f.b, 'draft.md', 'Mac B rewrote the draft.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const result = await f.A.fetchAndIntegrate(f.av)
    expect(await text(f.a, 'draft.md')).toBe(EDITED)
    expect(result.pairs).toHaveLength(1)
    expect(await text(f.a, result.pairs[0].other)).toBe('Mac B rewrote the draft.\n')
  } finally { await f.close() }
}, timeout)

/** A receive in a child process that exits at `phase`, as a crash or a forced quit would. */
async function crashReceive(f: Fixture, phase: string): Promise<number | null> {
  const source = `import { createGitVaultSync } from ${JSON.stringify(join(process.cwd(), 'src/main/git-vault-sync.ts'))};
    import { SettingsStore } from ${JSON.stringify(join(process.cwd(), 'src/main/settings.ts'))};
    const engine = createGitVaultSync({ settings: new SettingsStore(${JSON.stringify(join(f.base, 'a-settings.json'))}),
      computerName: 'Mac A', gitEnv: ${JSON.stringify(f.gitEnv)}, renameProbe: async () => ({ honoured: true, version: 'not under test' }), checkpoint: async phase => { if (phase === ${JSON.stringify(phase)}) process.exit(88); } });
    const result = await engine.fetchAndIntegrate(${JSON.stringify(f.av)}); if (result.reason) console.error(result.reason.code); process.exit(result.reason ? 2 : 0);`
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 2000 - errors.length) })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Crash probe timed out')) }, 30000)
    child.on('close', exit => { clearTimeout(timer); if (exit === 1 || exit === 2) reject(new Error(`Crash probe failed before its checkpoint: ${errors}`)); else resolve(exit) })
  })
}

// Recovery installs the index the crashed receive prepared (before the install) or finds it installed (after it).
for (const phase of ['after-write', 'after-index-install']) testWithSafeSyncGitAndGitleaks(`a racy in-place sibling edit stays visible after recovery from a crash ${phase}, so a later sibling change stops sync`, async () => {
  const f = await fixture(true)
  try {
    await racyInPlaceEdit(f, 'Altered siblings.\n', f.a, 'sibling/notes.md', 'Original sibling.\n')
    await f.put(f.b, 'vault/second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    expect(await crashReceive(f, phase)).toBe(88)
    expect((await f.A.fetchAndIntegrate(f.av)).state).not.toBe('stopped')
    expect(await text(f.a, 'vault/second.md')).toBe('Mac B changed the second.\n')
    expect(await gitSees(f)).toBe('sibling/notes.md')
    await f.put(f.b, 'sibling/notes.md', 'Remote sibling.\n'); f.git(f.b, 'commit', '-qam', 'Another tool updates the sibling'); f.git(f.b, 'push', '-q')
    expect((await f.A.fetchAndIntegrate(f.av)).reason?.code).toBe('sibling-changes')
    expect(await text(f.a, 'sibling/notes.md')).toBe('Altered siblings.\n')
  } finally { await f.close() }
}, timeout)

// A rollback writes the original index bytes into WriteFlex's lock and puts the original file's times on it. On APFS a
// time earlier than the lock's creation moves its birth time back too, so the lock no longer matches the owner record
// by birth time. A crash right then (a real child process, exiting as soon as the times are set) must still be recovered.
testWithSafeSyncGitAndGitleaks('a crash while a rollback restores the index times is recovered; the lock is not left busy', async () => {
  const f = await fixture()
  try {
    await racyInPlaceEdit(f, EDITED)
    await f.put(f.b, 'second.md', 'Mac B changed the second.\n'); expect((await f.B.send(f.bv)).state).toBe('up-to-date')
    const lock = join(f.a, '.git/index.lock')
    await holdBranch(f)
    const source = `import { open } from 'node:fs/promises'; import { existsSync } from 'node:fs';
      import { createGitVaultSync } from ${JSON.stringify(join(process.cwd(), 'src/main/git-vault-sync.ts'))};
      import { SettingsStore } from ${JSON.stringify(join(process.cwd(), 'src/main/settings.ts'))};
      const probe = await open(${JSON.stringify(join(f.a, '.git/HEAD'))}, 'r'), FileHandle = Object.getPrototypeOf(probe); await probe.close();
      const utimes = FileHandle.utimes;
      FileHandle.utimes = async function (...times) { await utimes.apply(this, times); if (existsSync(${JSON.stringify(lock)})) process.exit(95); };
      const engine = createGitVaultSync({ settings: new SettingsStore(${JSON.stringify(join(f.base, 'a-settings.json'))}),
        computerName: 'Mac A', gitEnv: ${JSON.stringify(f.gitEnv)}, renameProbe: async () => ({ honoured: true, version: 'not under test' }) });
      const result = await engine.fetchAndIntegrate(${JSON.stringify(f.av)}); console.error(result.reason?.code ?? 'no crash'); process.exit(2);`
    const exit = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'ignore', 'pipe'] })
      let errors = ''
      child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 2000 - errors.length) })
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Crash probe timed out')) }, 30000)
      child.on('close', code => { clearTimeout(timer); if (code === 1 || code === 2) reject(new Error(`Crash probe did not crash at the rollback: ${errors}`)); else resolve(code) })
    })
    expect(exit).toBe(95)
    const owner = JSON.parse(await readFile(join(f.a, '.git/index.writeflex-owner.json'), 'utf8'))
    expect(owner.restored).toBeDefined()
    // The state under test: on APFS the lock's birth time no longer matches the recorded one.
    if (process.platform === 'darwin') expect((await lstat(lock)).birthtimeMs).not.toBe(owner.birthtimeMs)
    await releaseBranch(f)
    const result = await f.A.fetchAndIntegrate(f.av)
    expect(result.reason).toBeUndefined()
    expect(await lstat(lock).then(() => true, () => false)).toBe(false)
    expect(await text(f.a, 'second.md')).toBe('Mac B changed the second.\n'); expect(await text(f.a, 'draft.md')).toBe(EDITED)
    // The interrupted receive had committed the edit; recovery finished it.
    expect(f.git(f.a, 'show', 'HEAD:draft.md') + '\n').toBe(EDITED)
  } finally { await f.close() }
}, timeout)
