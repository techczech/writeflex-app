'use strict'

const { createRequire } = require('node:module')
const { relative, resolve } = require('node:path')
const builderRequire = createRequire(require.resolve('app-builder-lib'))
const { sign } = builderRequire('./codeSign/macCodeSign.js')
const gitleaksEntitlements = resolve(__dirname, '../build/entitlements.gitleaks.plist')

module.exports = async options => {
  const gitleaks = resolve(options.app, 'Contents', 'Resources', 'gitleaks', 'gitleaks')
  return sign({
    ...options,
    optionsForFile(file) {
      const policy = options.optionsForFile(file)
      // gitleaks embeds wazero, which needs executable memory under the hardened runtime.
      // A string is a path to a plist; an array would be read as a list of entitlement keys.
      if (resolve(file) === gitleaks) return { ...policy, entitlements: gitleaksEntitlements }
      // Electron's executable app bundles need JIT. Framework code, native modules and
      // the jitless backup process get an empty dictionary instead of the inherited JIT plist.
      const electronApp = file === options.app ||
        /^Contents\/Frameworks\/[^/]+ Helper(?: \([^)]+\))?\.app$/.test(relative(options.app, file))
      return electronApp ? policy : { ...policy, entitlements: [] }
    },
  })
}
