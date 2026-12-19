'use strict'

const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

const gitleaksPath = 'Contents/Resources/gitleaks/gitleaks'
const executableMemory = 'com.apple.security.cs.allow-unsigned-executable-memory'

// The Frameworks helper names that electron-builder's electronMac.js derives
// from appInfo.sanitizedProductName. Electron may omit the optional variants.
function electronHelpers(app, product) {
  return ['', ' (GPU)', ' (Plugin)', ' (Renderer)', ' EH', ' NP'].map(suffix => {
    const name = `${product} Helper${suffix}`
    const bundle = join(app, 'Contents', 'Frameworks', `${name}.app`)
    return { name, bundle, executable: join(bundle, 'Contents', 'MacOS', name), renderer: suffix === ' (Renderer)' }
  })
}

function readPlist(path, input) {
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', path], { input, encoding: 'utf8' }))
}

function verifyHelperExecutable({ name, bundle }) {
  const info = readPlist(join(bundle, 'Contents', 'Info.plist'))
  if (info.CFBundleExecutable !== name) throw new Error(`unexpected Electron helper executable: ${bundle}`)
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

module.exports = { electronHelpers, executableMemory, gitleaksPath, readPlist, signedEntitlements, verifyHelperExecutable }
