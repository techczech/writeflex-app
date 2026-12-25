import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { bundledLicences } from '../../electron.vite.config'
import { bootstrapImportViolations, checkPackagedEntry } from '../../scripts/lib/packaged-entry'
import { checkSources, classifySpecifier, findSpecifiers, stripComments, unusedDependencies } from '../../scripts/check-packaged-imports'
import { gateCipherForSmoke } from '../../src/main/secrets-store'

const manifest = {
  dependencies: { '@readflex/sidecar': 'file:../x', docx: '9.7.1' },
  devDependencies: { vite: '^6' },
}

test('static import check: shipped, builtin and electron imports pass', () => {
  expect(checkSources([{ file: 'a.js', source: 'import {app} from "electron"; import fs from "node:fs"; import d from "docx/x"; import "./b.js"' }], manifest)).toEqual([])
})

test('static import check: undeclared, dev-only, absolute, file: and missing file-dependency imports fail', () => {
  const sources = [{ file: 'a.js', source: 'import a from "left-pad"; import b from "vite"; import c from "/abs/x.js"; import d from "file:///x.js"; import e from "@readflex/sidecar"' }]
  const problems = checkSources(sources, manifest, () => false)
  expect(problems.map((problem) => problem.specifier).sort()).toEqual(['/abs/x.js', '@readflex/sidecar', 'file:///x.js', 'left-pad', 'vite'])
  expect(classifySpecifier('@readflex/sidecar', manifest, () => true)).toBeNull()
})

test('static import check ignores specifiers in comments', () => {
  expect(checkSources([{ file: 'a.js', source: '// import x from "left-pad"\n/* require("nope") */\nexport const a = 1' }], manifest)).toEqual([])
  expect(stripComments('// import x from "left-pad"\nexport const a = 1', 'esm')).not.toContain('left-pad')
})

test('a dependency only the renderer uses fails; one a loaded package needs passes', () => {
  const installed: Record<string, object> = {
    docx: { dependencies: { jszip: '3' }, peerDependencies: { contract: '1', react: '18' }, peerDependenciesMeta: { react: { optional: true } } },
  }
  const shipped = { dependencies: { docx: '9', jszip: '3', contract: '1', react: '18', mermaid: '11' } }
  expect(unusedDependencies([{ source: 'import d from "docx/x"' }], shipped, (name) => installed[name] ?? null)).toEqual(['react', 'mermaid'])
})

/** The licence list written for the modules `ids` of an app in the folder `app`, among `files`. */
function licencesOf(files: Record<string, string | object>, ids: (root: string) => string[], app = ''): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-licences-')))
  try {
    for (const [path, text] of Object.entries(files)) { mkdirSync(resolve(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text)) }
    let written = ''
    const plugin = bundledLicences() as unknown as { configResolved(config: object): void; generateBundle(this: object, options: object, bundle: object): void }
    plugin.configResolved({ root: join(root, app) })
    plugin.generateBundle.call({ getModuleIds: () => ids(root), emitFile: (file: { source: string }) => { written = file.source } }, {}, {})
    expect(written).not.toContain(root)
    return written
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('bundled licences: a linked package outside node_modules is listed; the app and local paths are not', () => {
  const written = licencesOf({
    'linked/package.json': { name: '@example/linked', version: '1.2.3', license: 'MIT' },
    'linked/LICENSE': 'Linked licence text',
    'linked/dist/package.json': { type: 'module' },
    'node_modules/installed/package.json': { name: 'installed', version: '4.5.6', license: 'ISC' },
  }, (root) => [join(root, 'linked/dist/index.js'), `\0${join(root, 'linked/dist/other.js')}?commonjs-module`,
    join(root, 'node_modules/installed/index.js'), resolve(import.meta.dir, '../../src/main/index.ts'), '\0vite/preload-helper.js'])
  expect(written).toBe(`@example/linked 1.2.3 (MIT)\n\nLinked licence text\n\n${'-'.repeat(80)}\n\ninstalled 4.5.6 (ISC)\n`)
})

test('bundled licences: what a ready-packed package holds is listed, all the way down, in the version it asks for', () => {
  const pkg = (name: string, version: string, more = {}) => ({ name, version, license: 'MIT', ...more })
  const written = licencesOf({
    'node_modules/packed/package.json': pkg('packed', '1.0.0', { dependencies: { inside: '2', deeper: '1' } }),
    'node_modules/packed/node_modules/inside/package.json': pkg('inside', '2.0.0'),
    'node_modules/packed/node_modules/inside/LICENSE': 'Nested text',
    'node_modules/inside/package.json': pkg('inside', '1.0.0'), // another version, which nothing here asks for
    'node_modules/deeper/package.json': pkg('deeper', '1.0.0', { dependencies: { '@far/down': '1' } }),
    'node_modules/@far/down/package.json': pkg('@far/down', '1.0.0', { dependencies: { packed: '1' } }), // a circle
    'node_modules/@far/down/LICENSE': 'Far text',
    'node_modules/unrelated/package.json': pkg('unrelated', '1.0.0'),
  }, (root) => [join(root, 'node_modules/packed/dist/index.js')])
  expect(written.split(`\n\n${'-'.repeat(80)}\n\n`)).toEqual(['@far/down 1.0.0 (MIT)\n\nFar text', 'deeper 1.0.0 (MIT)', 'inside 2.0.0 (MIT)\n\nNested text', 'packed 1.0.0 (MIT)\n'])
})

test('bundled licences: a linked package finds what the app has installed; one that is missing fails the build unless it is optional', () => {
  const linked = (more: object) => licencesOf({
    'elsewhere/linked/package.json': { name: '@example/linked', version: '1.0.0', license: 'MIT', ...more },
    'app/node_modules/shared/package.json': { name: 'shared', version: '3.0.0', license: 'MIT' },
  }, (root) => [join(root, 'elsewhere/linked/index.js')], 'app')
  expect(linked({ dependencies: { shared: '3' }, optionalDependencies: { 'other-system': '1' } })).toContain('shared 3.0.0 (MIT)')
  expect(() => linked({ dependencies: { gone: '1' } })).toThrow('@example/linked depends on gone, which is not installed')
})

function fakeAsar(files: Record<string, string>) {
  return {
    extractFile: (_archive: string, file: string) => {
      if (!(file in files)) throw new Error(`${file} not found in archive`)
      return Buffer.from(files[file]!)
    },
    listPackage: () => Object.keys(files).map((file) => `/${file}`),
  }
}
const goodManifest = JSON.stringify({ main: './out/main/bootstrap.js', dependencies: { '@readflex/sidecar': 'file:../x' } })

test('entry preflight: a good entry passes', async () => {
  expect(await checkPackagedEntry('/x/WriteFlex.app', fakeAsar({
    'package.json': goodManifest, 'out/main/bootstrap.js': VALID, 'node_modules/@readflex/sidecar/package.json': '{}',
  }))).toBeNull()
})

test('entry preflight verifies the fixed EPUB bootstrap entry and its packaged resources', async () => {
  const files = {
    'package.json': goodManifest,
    'out/main/bootstrap.js': VALID + '\nawait import(new URL("./publication-epub-worker.js", import.meta.url).href);',
    'node_modules/@readflex/sidecar/package.json': '{}',
    'out/main/publication-epub-worker.js': '',
    'out/main/publication-epub-commit.js': '',
    'out/preload/publication-epub-worker.js': '',
    'out/renderer/publication-epub-worker.html': '<script type="module" src="./assets/worker.js"></script>',
  }
  expect(await checkPackagedEntry('/x/WriteFlex.app', fakeAsar(files))).toContain('EPUB worker script missing')
  expect(await checkPackagedEntry('/x/WriteFlex.app', fakeAsar({ ...files, 'out/renderer/assets/worker.js': '' }))).toBeNull()
})

test('entry preflight: missing entry, syntax error and unshipped file: dependency refuse', async () => {
  expect(await checkPackagedEntry('/x/WriteFlex.app', fakeAsar({ 'package.json': goodManifest }))).toContain('not found')
  expect(await checkPackagedEntry('/x/WriteFlex.app', fakeAsar({ 'package.json': goodManifest, 'out/main/bootstrap.js': 'import {' }))).toContain('failed')
  expect(await checkPackagedEntry('/x/WriteFlex.app', fakeAsar({ 'package.json': goodManifest, 'out/main/bootstrap.js': VALID }))).toContain('@readflex/sidecar')
})

test('smoke mode never touches safeStorage: the gated cipher says unavailable', () => {
  const touched: string[] = []
  const gated = gateCipherForSmoke(() => { touched.push('safeStorage'); throw new Error('must not be reached') }, true)
  expect(gated.isEncryptionAvailable()).toBe(false)
  expect(() => gated.encryptString('x')).toThrow()
  expect(() => gated.decryptString(Buffer.from('x'))).toThrow()
  expect(touched).toEqual([])
})

test('outside smoke mode the cipher passes through to safeStorage', () => {
  const gated = gateCipherForSmoke(() => ({ isEncryptionAvailable: () => true, encryptString: () => Buffer.from('e'), decryptString: () => 'd' }), false)
  expect(gated.isEncryptionAvailable()).toBe(true)
})

const VALID = 'import { writeSync } from "node:fs";\nimport { app, crashReporter, dialog } from "electron";\n// import x from "./chunks/c.js"\nawait import(new URL("./index.js", import.meta.url).href);'

test('bootstrap import contract: the valid entry passes', async () => {
  expect(await bootstrapImportViolations(VALID)).toEqual([])
})

test('bootstrap import contract: bad built-ins and names are rejected', async () => {
  expect((await bootstrapImportViolations('import { x } from "node:does-not-exist"')).join()).toContain('unknown built-in')
  expect((await bootstrapImportViolations('import { nope } from "node:fs"')).join()).toContain('no export "nope"')
  expect((await bootstrapImportViolations('import { constructor } from "node:fs"')).join()).toContain('no export "constructor"')
  expect((await bootstrapImportViolations('import { toString } from "node:fs"')).join()).toContain('no export "toString"')
})

test('bootstrap import contract: electron, chunk, side-effect and extra dynamic imports are rejected', async () => {
  expect((await bootstrapImportViolations('import { shell } from "electron"')).join()).toContain('unknown Electron export "shell"')
  expect((await bootstrapImportViolations('import electron from "electron"')).join()).toContain('default or namespace')
  expect((await bootstrapImportViolations('import * as e from "electron"')).join()).toContain('default or namespace')
  expect((await bootstrapImportViolations('import { a } from "./chunks/x.js"')).join()).toContain('./chunks/x.js')
  expect((await bootstrapImportViolations('import "./side.js"')).join()).toContain('./side.js')
  expect((await bootstrapImportViolations('await import("./other.js")')).join()).toContain('dynamic import')
})


test('static import check ignores import syntax inside strings and retains real static and dynamic imports', () => {
  const source = `const event = "scratchpad:external-import"; const message = 'require("ghost")';
    const widget = \`import bad from "ghost-widget"\`;
    import real from "docx"; export { thing } from "actual-export";
    await import("actual-dynamic"); require("actual-require");`
  expect(findSpecifiers(source).sort()).toEqual(['actual-dynamic', 'actual-export', 'actual-require', 'docx'])
  expect(checkSources([{ file: 'minified.js', source }], manifest).map((p) => p.specifier).sort())
    .toEqual(['actual-dynamic', 'actual-export', 'actual-require'])
})
