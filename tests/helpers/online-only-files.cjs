/**
 * Preload (bun --preload, node/electron --require) that makes the files standing under one folder behave as
 * online-only OneDrive files do on a Mac: looking at one (lstat, open) is instant, and the FIRST read of it
 * waits until it is "delivered". A synchronous read therefore holds the thread, an asynchronous one does not.
 *
 * WRITEFLEX_ONLINE_ONLY = JSON { root, ms, stall?, fail?, log? }
 *   root   the folder; files made later (by the code under test) are ordinary, already-here files
 *   ms     how long one delivery takes
 *   stall  a regular expression on the root-relative path: these are never delivered (a synchronous read of
 *          one is held for two seconds, so a failing test ends)
 *   fail   a regular expression as `stall`: asking for one ends in `code` (ETIMEDOUT) after `ms`, until `failing` is false
 *   log    a file every synchronous wait and every event-loop block over 50 ms is appended to
 * globalThis.onlineOnly = { syncWaits, stalled, longestBlock(), resetBlocks(), delivered(), add(path), here(path), failing, code, renamed }
 * `renamed`, when set, is called after each asynchronous rename.
 * `stalled` lists the asynchronous reads that are never answered, each with where it was asked.
 */
const fs = require('node:fs')
const { join, relative, resolve, sep, dirname, basename } = require('node:path')

const options = JSON.parse(process.env.WRITEFLEX_ONLINE_ONLY || 'null')
if (options) install(options)

function install({ root: given, ms, stall, fail, log }) {
  const real = {
    openSync: fs.openSync, closeSync: fs.closeSync, readSync: fs.readSync, readFileSync: fs.readFileSync, copyFileSync: fs.copyFileSync,
    readFile: fs.readFile, promiseOpen: fs.promises.open, promiseReadFile: fs.promises.readFile, appendFileSync: fs.appendFileSync, promiseRename: fs.promises.rename,
    realpathSync: fs.realpathSync, readdirSync: fs.readdirSync,
  }
  const root = real.realpathSync(given)
  const never = stall ? new RegExp(stall) : null
  const fails = (rel) => !!fail && globalThis.onlineOnly.failing && new RegExp(fail).test(rel)
  const waiting = new Map() // absolute path -> null (not asked for yet) or the promise of its delivery
  const walk = (folder) => {
    for (const entry of real.readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) waiting.set(path, null)
    }
  }
  walk(root)
  let deliveredCount = 0
  const state = { syncWaits: [], blocks: [], stalled: [] }
  const note = (row) => { if (log) real.appendFileSync(log, `${JSON.stringify(row)}\n`) }
  const pathOf = (path) => {
    if (path instanceof URL) path = path.pathname
    if (typeof path !== 'string') return null
    const absolute = resolve(path)
    if (waiting.has(absolute)) return absolute
    if (!absolute.includes(basename(root))) return null
    try { const at = join(real.realpathSync(dirname(absolute)), basename(absolute)); return waiting.has(at) ? at : null } catch { return null }
  }
  const arrived = (path) => { if (waiting.delete(path)) deliveredCount += 1 }
  const heldSync = (path) => {
    if (!path || !waiting.has(path)) return
    const rel = relative(root, path).split(sep).join('/')
    const row = { sync: rel, at: Date.now(), stack: (new Error().stack || '').split('\n').slice(3, 12).map((line) => line.trim()) }
    state.syncWaits.push(row)
    note(row)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, never?.test(rel) || fails(rel) ? 2_000 : ms)
    arrived(path)
  }
  const deliveryOf = (path) => {
    if (!path || !waiting.has(path)) return undefined
    let delivery = waiting.get(path)
    if (!delivery) {
      const rel = relative(root, path).split(sep).join('/')
      if (fails(rel)) return new Promise((_, no) => setTimeout(() => { const { code } = globalThis.onlineOnly; no(Object.assign(new Error(`${code}: read`), { code })) }, ms))
      delivery = never?.test(rel) ? new Promise(() => {}) : new Promise((done) => setTimeout(() => { if (waiting.get(path) === delivery) arrived(path); done() }, ms))
      waiting.set(path, delivery)
    }
    return delivery
  }
  const heldAsync = (path) => {
    const delivery = deliveryOf(path)
    if (!delivery) return undefined
    if (never?.test(relative(root, path))) state.stalled.push({ path: relative(root, path), stack: (new Error().stack || '').split('\n').slice(2, 9).map((line) => line.trim()) })
    return delivery
  }

  const descriptors = new Map()
  fs.openSync = (path, ...rest) => { const at = pathOf(path); const fd = real.openSync(path, ...rest); if (at) descriptors.set(fd, at); return fd }
  fs.closeSync = (fd) => { descriptors.delete(fd); return real.closeSync(fd) }
  fs.readSync = (fd, ...rest) => { heldSync(descriptors.get(fd)); return real.readSync(fd, ...rest) }
  fs.readFileSync = (path, ...rest) => { heldSync(typeof path === 'number' ? descriptors.get(path) : pathOf(path)); return real.readFileSync(path, ...rest) }
  fs.copyFileSync = (from, ...rest) => { heldSync(pathOf(from)); return real.copyFileSync(from, ...rest) }
  fs.readFile = (path, ...rest) => { const held = heldAsync(pathOf(path)); if (held) void held.then(() => real.readFile(path, ...rest), rest.at(-1)); else real.readFile(path, ...rest) }
  fs.promises.readFile = async (path, ...rest) => { if (typeof path === 'string') await heldAsync(pathOf(path)); return real.promiseReadFile(path, ...rest) }
  fs.promises.open = async (path, ...rest) => {
    const at = pathOf(path)
    const handle = await real.promiseOpen(path, ...rest)
    if (!at) return handle
    for (const name of ['read', 'readFile']) {
      const own = handle[name].bind(handle)
      Object.defineProperty(handle, name, { configurable: true, value: async (...args) => { await heldAsync(at); return own(...args) } })
    }
    return handle
  }
  fs.promises.rename = async (from, to) => { await real.promiseRename(from, to); globalThis.onlineOnly.renamed?.() }
  require('node:module').syncBuiltinESMExports?.()

  let last = performance.now()
  const monitor = setInterval(() => {
    const now = performance.now()
    const block = now - last - 5
    last = now
    if (block > 20) state.blocks.push(block)
    if (block > 50) note({ block: Math.round(block), at: Date.now() })
  }, 5)
  monitor.unref?.()
  globalThis.onlineOnly = {
    failing: true,
    code: 'ETIMEDOUT',
    syncWaits: state.syncWaits,
    stalled: state.stalled,
    longestBlock: () => { const open = performance.now() - last - 5; return Math.max(0, open, ...state.blocks) },
    resetBlocks: () => { state.blocks = []; last = performance.now() },
    delivered: () => deliveredCount,
    /** A file delivered by sync later, online-only like the rest. */
    add: (path) => { waiting.set(join(real.realpathSync(dirname(path)), basename(path)), null) },
    /** What stands at `path` now is on this disk (a file made here, or none). */
    here: (path) => { waiting.delete(join(real.realpathSync(dirname(path)), basename(path))) },
  }
}
