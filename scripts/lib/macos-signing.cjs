'use strict'

const { execFileSync } = require('node:child_process')
const { lstatSync, readdirSync, realpathSync } = require('node:fs')
const { basename, dirname, join, relative } = require('node:path')

const gitleaksPath = 'Contents/Resources/gitleaks/gitleaks'
const executableMemory = 'com.apple.security.cs.allow-unsigned-executable-memory'

// electron-builder uses the outer identifier (including beta) plus ".helper"
// and an optional role. The bundle and executable can be renamed independently.
function electronHelpers(app) {
  const contents = join(app, 'Contents')
  const frameworks = join(contents, 'Frameworks')
  const { CFBundleIdentifier: appId } = readPlist(join(contents, 'Info.plist'))
  if (!appId || typeof appId !== 'string') throw new Error(`missing app identifier: ${app}`)
  const root = realpathSync(app)
  const prefix = `${appId}.helper`
  const helpers = new Map()
  const ids = new Set()
  for (const bundle of executableBundles(contents)) {
    if (dirname(bundle) !== frameworks || !bundle.endsWith('.app')) {
      throw new Error(`unrecognised executable bundle: ${bundle}`)
    }
    const plist = join(bundle, 'Contents', 'Info.plist')
    if (!lstatSync(plist).isFile() || realpathSync(plist) !== join(root, relative(app, plist))) {
      throw new Error(`unrecognised executable bundle: ${bundle} (redirected Info.plist)`)
    }
    const { CFBundleIdentifier: id, CFBundlePackageType, LSUIElement, CFBundleExecutable: name } = readPlist(plist)
    const hasRole = typeof id === 'string' && id.startsWith(prefix + '.') &&
      id.slice(prefix.length + 1).split('.').every(part => /^[A-Za-z0-9-]+$/.test(part))
    if (CFBundlePackageType !== 'APPL' || LSUIElement !== true || (id !== prefix && !hasRole) || ids.has(id)) {
      throw new Error(`unrecognised executable bundle: ${bundle} (${id})`)
    }
    ids.add(id)
    if (!name || typeof name !== 'string' || basename(name) !== name || name === '.' || name === '..') {
      throw new Error(`unexpected Electron helper executable: ${bundle}`)
    }
    const executable = join(bundle, 'Contents', 'MacOS', name)
    const stat = lstatSync(executable, { throwIfNoEntry: false })
    if (!stat?.isFile() || realpathSync(executable) !== join(root, relative(app, executable)) ||
        !/Mach-O.*\bexecutable\b/.test(execFileSync('/usr/bin/file', ['-b', executable], { encoding: 'utf8' }))) {
      throw new Error(`unexpected Electron helper executable: ${executable}`)
    }
    helpers.set(bundle, executable)
  }
  if (!ids.has(prefix + '.Renderer')) throw new Error('expected Electron renderer helper missing')
  return helpers
}

// Inspect nested code independently of the signer's callbacks. A new executable
// bundle format must not fall through to the empty policy for ordinary binaries.
function* executableBundles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (/\.(app|xpc|appex)$/i.test(entry.name)) {
      if (!entry.isDirectory()) throw new Error(`unrecognised executable bundle: ${path}`)
      yield path
    } else if (entry.name === 'Contents' && !dir.endsWith('.app') && lstatSync(join(path, 'MacOS'), { throwIfNoEntry: false })) {
      throw new Error(`unrecognised executable bundle: ${dir}`)
    }
    if (entry.isDirectory()) yield* executableBundles(path)
  }
}

function readPlist(path, input) {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', path], { input, encoding: 'utf8' }))
}

function* signedEntitlements(file) {
  const output = execFileSync('/usr/bin/lipo', ['-archs', file], { encoding: 'utf8', stdio: 'pipe' }).trim()
  if (!output) throw new Error(`no Mach-O architectures found: ${file}`)
  for (const arch of output.split(/\s+/)) {
    const label = `${file} (${arch})`
    const xml = execFileSync('/usr/bin/codesign', ['-d', '-a', arch, '--entitlements', '-', '--xml', file], {
      encoding: 'utf8', stdio: 'pipe',
    })
    const values = xml.trim() ? readPlist('-', xml) : {}
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`invalid entitlement dictionary: ${label}`)
    yield { arch, values }
  }
}

module.exports = { electronHelpers, executableMemory, gitleaksPath, readPlist, signedEntitlements }
