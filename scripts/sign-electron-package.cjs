'use strict'

const { lstatSync, realpathSync } = require('node:fs')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { electronHelpers, gitleaksPath, verifyHelperExecutable } = require('./lib/macos-signing.cjs')
const builderRequire = createRequire(require.resolve('app-builder-lib'))
const { sign } = builderRequire('./codeSign/macCodeSign.js')
const gitleaksEntitlements = resolve(__dirname, '../build/entitlements.gitleaks.plist')

module.exports = async (options, packager) => {
  const app = resolve(options.app)
  const gitleaks = resolve(app, gitleaksPath)
  if (!lstatSync(gitleaks).isFile() || realpathSync(gitleaks) !== resolve(realpathSync(app), gitleaksPath)) {
    throw new Error(`bundled gitleaks must be a regular file at ${gitleaks}`)
  }
  const helpers = electronHelpers(app, packager.appInfo.sanitizedProductName)
  return sign({
    ...options,
    optionsForFile(file) {
      const policy = options.optionsForFile(file)
      // gitleaks embeds wazero, which needs executable memory under the hardened runtime.
      // A string is a path to a plist; an array would be read as a list of entitlement keys.
      const target = resolve(file)
      if (target === gitleaks) return { ...policy, entitlements: gitleaksEntitlements }
      // Signing an app bundle applies the plist to its declared main executable.
      const helper = helpers.find(({ bundle }) => bundle === target)
      if (helper) verifyHelperExecutable(helper)
      return target === app || helper ? policy : { ...policy, entitlements: [] }
    },
  })
}
