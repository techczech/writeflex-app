import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInThisContext } from 'node:vm'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const jit = 'com.apple.security.cs.allow-jit'
const executableMemory = 'com.apple.security.cs.allow-unsigned-executable-memory'
const productName = 'WriteFlex Beta'
const helper = `${productName} Helper (Renderer)`
const helperBundle = `Contents/Frameworks/${helper}.app`
const renderer = `${helperBundle}/Contents/MacOS/${helper}`
const gitleaks = 'Contents/Resources/gitleaks/gitleaks'
const main = `Contents/MacOS/${productName}`
const unrelatedHelper = 'Contents/Frameworks/Other Helper.app'
const unknownRole = `Contents/Frameworks/${productName} Helper (Other).app`
const sidecar = `Contents/Frameworks/${productName} Helper.app/Contents/MacOS/sidecar`
const header = 'stub asar header'

// Load fresh script modules without changing Bun's shared module mocks for other tests.
function load<T>(name: string, stubs: Record<string, unknown>): T {
  const file = require.resolve(`../../scripts/${name}`)
  const local = createRequire(file)
  const source = fs.readFileSync(file, 'utf8')
  const js = file.endsWith('.ts') ? ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText : source
  const hook = Object.assign((id: string) => {
    if (id in stubs) return stubs[id]
    if (id.endsWith('/macos-signing.cjs')) return load('lib/macos-signing.cjs', stubs)
    return local(id)
  }, { resolve: local.resolve })
  const module = { exports: {} }
  runInThisContext(`(function (require, module, exports, __dirname) {\n${js}\n})`, { filename: file })(hook, module, module.exports, dirname(file))
  return module.exports as T
}

function write(root: string, name: string, bytes: string | Buffer) {
  const file = join(root, name)
  fs.mkdirSync(dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return file
}

function fixture(run: (root: string) => Promise<void> | void) {
  return async () => {
    const root = fs.mkdtempSync(join(tmpdir(), 'wf-signing-policy-'))
    try { await run(root) } finally { fs.rmSync(root, { force: true, recursive: true }) }
  }
}

type PolicyOptions = { app: string; optionsForFile: (file: string) => { entitlements: string | string[] } }
const appInfo = { productName, productFilename: productName, sanitizedProductName: productName }

function signWithStub(app: string, targets?: string[]) {
  const inherited = { entitlements: 'jit.plist' }
  const sign = (opts: PolicyOptions) => {
    if (!targets) throw new Error('signer was called before rejecting the fixture')
    return targets.map(file => opts.optionsForFile(join(app, file)).entitlements)
  }
  const hook = load<(opts: PolicyOptions, packager: { appInfo: typeof appInfo }) => Promise<unknown>>('sign-electron-package.cjs', {
    'node:module': { createRequire: () => () => ({ sign }) },
    'node:child_process': { execFileSync: (_file: string, args: string[]) => fs.readFileSync(args.at(-1)!, 'utf8') },
  })
  return hook({ app, optionsForFile: () => inherited }, { appInfo })
}

test('the release signer only preserves JIT for exact Electron helper bundles', fixture(async root => {
  write(root, gitleaks, '')
  write(root, `${helperBundle}/Contents/Info.plist`, JSON.stringify({ CFBundleExecutable: helper }))
  expect(await signWithStub(root, ['', helperBundle, unrelatedHelper, unknownRole, sidecar, gitleaks])).toEqual([
    'jit.plist', 'jit.plist', [], [], [], expect.stringMatching(/entitlements\.gitleaks\.plist$/),
  ])
}))

test('a helper bundle only receives inherited JIT when it declares the expected executable', fixture(async root => {
  write(root, gitleaks, '')
  write(root, `${helperBundle}/Contents/Info.plist`, JSON.stringify({ CFBundleExecutable: 'sidecar' }))
  await expect(signWithStub(root, [helperBundle])).rejects.toThrow(/unexpected Electron helper executable/)
}))

test.each(['binary', 'parent directory'])('the release signer rejects a linked gitleaks %s before signing', kind => fixture(async root => {
  const actual = write(root, 'elsewhere/gitleaks', '')
  const link = kind === 'binary' ? join(root, gitleaks) : dirname(join(root, gitleaks))
  fs.mkdirSync(dirname(link), { recursive: true })
  fs.symlinkSync(kind === 'binary' ? actual : dirname(actual), link)
  await expect(signWithStub(root)).rejects.toThrow(/gitleaks.*regular file/i)
})())

function commandStubs(entitlements: (file: string, arch: string) => Record<string, boolean>) {
  const details = 'CodeDirectory flags=0x10000(runtime)\nTeamIdentifier=M7H45AGG8A\nTimestamp=test\n'
  const first = (file: string, args: string[], options: { input?: string } = {}) => {
    if (file === '/usr/bin/lipo') return 'arm64 x86_64\n'
    if (file === '/usr/bin/file') return 'Mach-O executable'
    if (file === '/usr/bin/plutil') {
      if (args.at(-1) === '-') return options.input ?? ''
      return JSON.stringify({ CFBundleName: productName, CFBundleExecutable: args.at(-1)?.includes(helperBundle) ? helper : productName,
        ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: createHash('sha256').update(header).digest('hex') } } })
    }
    if (file !== '/usr/bin/codesign') throw new Error(`Unexpected command ${file}`)
    if (args.includes('--entitlements')) {
      const arch = args.includes('-a') ? args[args.indexOf('-a') + 1]! : 'arm64'
      return JSON.stringify(entitlements(args.at(-1)!, arch))
    }
    return ''
  }
  return { execFileSync: first, spawnSync: (...args: Parameters<typeof first>) => ({ status: 0, stdout: first(...args), stderr: details }) }
}

function verifyWithStub(root: string, extra: string, badArch: string, standalone = false) {
  const app = join(root, standalone ? 'Renamed.app' : `${productName}.app`)
  const staged = join(root, 'fixture')
  const fromApp = (path: string) => path.replace(app, staged)
  for (const file of [main, renderer, gitleaks, extra]) write(staged, file, Buffer.from('feedfacf', 'hex'))
  write(staged, 'Contents/Resources/backup-helper/writeflex-backup-helper', Buffer.concat([
    Buffer.from('feedfacf', 'hex'), Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1'),
  ]))
  const fuseOptions = Object.fromEntries(['RunAsNode', 'EnableCookieEncryption', 'EnableNodeOptionsEnvironmentVariable',
    'EnableNodeCliInspectArguments', 'EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar'].map((key, index) => [key, index]))
  const verifier = load<{ afterSign: (context: object) => Promise<void>; verify: (file: string) => Promise<void> }>('verify-electron-security.cjs', {
    'node:module': { createRequire: () => (id: string) => {
      if (id === 'builder-util/out/filename') return { sanitizeFileName: (name: string) => name }
      if (id === '@electron/asar') return { getRawHeader: () => ({ headerString: header }) }
      return { FuseV1Options: fuseOptions, FuseVersion: { V1: 1 }, getCurrentFuseWire: () => ({ version: 1, ...[48, 49, 48, 48, 49, 49] }) }
    } },
    'node:fs': { ...fs, openSync: (path: string) => fs.openSync(fromApp(path), 'r'),
      readFileSync: (path: string) => fs.readFileSync(fromApp(path)),
      readdirSync: (path: string, options: { withFileTypes: true }) => fs.readdirSync(fromApp(path), options) },
    'node:child_process': commandStubs((file, arch) => {
      if (file.endsWith(gitleaks)) return { [executableMemory]: true }
      if (file.endsWith(main) || file.endsWith(renderer) || (file.endsWith(extra) && arch === badArch)) return { [jit]: true }
      return {}
    }),
  })
  if (standalone) return verifier.verify(app)
  return verifier.afterSign({ electronPlatformName: 'darwin', appOutDir: root, targets: [{}], packager: { appInfo } })
}

test.each([`${unrelatedHelper}/Contents/MacOS/Other Helper`, sidecar])('afterSign rejects JIT on %s', file => fixture(async root => {
  await expect(verifyWithStub(root, file, 'arm64')).rejects.toThrow(/unexpected entitlement.*allow-jit/)
})())

test('afterSign rejects entitlements on a non-native architecture', fixture(async root => {
  await expect(verifyWithStub(root, 'Contents/Resources/tool', 'x86_64')).rejects.toThrow(/unexpected entitlement.*x86_64/)
}))

test('afterSign accepts a normal Electron renderer and entitlements on both slices', fixture(async root => {
  await expect(verifyWithStub(root, sidecar, '')).resolves.toBeUndefined()
}))

test('standalone verification uses the product name recorded inside a renamed app', fixture(async root => {
  await expect(verifyWithStub(root, sidecar, '', true)).resolves.toBeUndefined()
}))

test('the hardened bundled-tool check rejects extra gitleaks entitlements on a non-native architecture', fixture(root => {
  const file = write(root, 'gitleaks', Buffer.concat([Buffer.from('feedfacf', 'hex'), Buffer.alloc(28)]))
  const { checkBundledTools } = load<typeof import('../../scripts/lib/bundled-git-tools-check')>('lib/bundled-git-tools-check.ts', {
    'node:child_process': commandStubs((_file, arch) => arch === 'x86_64'
      ? { [executableMemory]: true, [jit]: true } : { [executableMemory]: true }),
  })
  const result = checkBundledTools([root], { hardened: true, expectedTeam: 'M7H45AGG8A', gitleaksPath: file })
  expect(result.problems).toEqual([expect.stringMatching(/x86_64.*exactly.*allow-unsigned-executable-memory/)])
}))
