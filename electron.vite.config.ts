import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import { build as viteBuild, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { readerHostDevelopment } from './scripts/reader-host-development'

const releaseVersion = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')).version as string
if (!existsSync(resolve(__dirname, 'resources/whats-new', `${releaseVersion}.md`))) throw new Error(`Missing bundled What’s new notes for ${releaseVersion}`)

// The shared-settings packages are bundled (not left as node_modules files): they are vendored tarballs,
// and the Settings window is sandboxed, so its preload cannot require packages at all.
const BUNDLED = ['@app-patterns/commands', '@app-patterns/settings', '@app-patterns/settings-electron', '@app-patterns/settings-react']

// The Settings window's preload is sandboxed: it may require nothing but electron, so it is one CommonJS
// file, built as its own bundle after the main preload (as a second input rollup would share chunks with
// index.ts that the sandbox cannot load).
function settingsPreload(): Plugin {
  let outDir: string
  return {
    name: 'writeflex-settings-preload',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir) },
    apply: 'build',
    async closeBundle() {
      for (const name of ['settings']) await viteBuild({
        configFile: false,
        logLevel: 'warn',
        build: {
          outDir,
          emptyOutDir: false,
          minify: false,
          lib: { entry: resolve(__dirname, 'src/preload/' + name + '.ts'), formats: ['cjs'], fileName: () => name + '.js' },
          rollupOptions: { external: ['electron'] }
        }
      })
    }
  }
}


/**
 * The folder of the package a bundled module belongs to; undefined for the app's own source and virtual modules.
 * A linked package (file:../readflex/…) resolves to its real folder outside node_modules, so there the nearest
 * package.json with a name decides.
 */
function packageRoot(id: string): string | undefined {
  const file = id.replace(/^\0/u, '').replace(/\?.*$/su, '').replaceAll('\\', '/')
  const installed = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(file)?.[1]
  if (installed) return existsSync(resolve(installed, 'package.json')) ? installed : undefined
  if (!isAbsolute(file)) return undefined
  for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
    const manifest = resolve(folder, 'package.json')
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name) return resolve(folder) === realpathSync(__dirname) ? undefined : folder
  }
  return undefined
}

type PackageManifest = { name: string; version: string; license?: unknown; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
const manifestOf = (root: string): PackageManifest => JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

/**
 * `roots` and every package they depend on, all the way down. A package can come ready-packed, with the code of its
 * dependencies inside its own file (markmap-html-parser holds cheerio, roughjs holds hachure-fill), and then those
 * are no modules of ours. So some are listed whose code is not in the app, which does no harm.
 * Each is looked for as its own asker finds it, so a nested version is found before the shared one.
 */
function withDependencies(roots: Iterable<string>, app: string): Set<string> {
  const found = new Set<string>()
  const queue = [...roots].map((root) => realpathSync(root))
  for (let root = queue.pop(); root !== undefined; root = queue.pop()) {
    if (found.has(root)) continue
    found.add(root)
    const { name, dependencies, optionalDependencies } = manifestOf(root)
    for (const wanted of Object.keys({ ...dependencies, ...optionalDependencies })) {
      const installed = installedFor(root, wanted) ?? installedFor(app, wanted) // the app's own, for a linked package
      if (installed) queue.push(realpathSync(installed))
      else if (!optionalDependencies?.[wanted]) throw new Error(`${name} depends on ${wanted}, which is not installed: its licence cannot be listed.`)
    }
  }
  return found
}
function installedFor(from: string, name: string): string | undefined {
  for (let folder = from; ; folder = dirname(folder)) {
    const root = resolve(folder, 'node_modules', name)
    if (existsSync(resolve(root, 'package.json'))) return root
    if (folder === dirname(folder)) return undefined
  }
}

// Packages bundled into out/ are devDependencies, so no raw copy (or its licence file) ships. Their notices go here.
export function bundledLicences(): Plugin {
  let sourceRoot: string
  return {
    name: 'writeflex-bundled-licences',
    apply: 'build',
    configResolved(config) { sourceRoot = config.root },
    generateBundle(_options, bundle) {
      const roots = new Set<string>()
      // Assets add what stylesheets link to (the serif font), which are not modules.
      const assets = Object.values(bundle).flatMap((file) => file.type === 'asset' ? file.originalFileNames.map((name) => resolve(sourceRoot, name)) : [])
      for (const id of [...this.getModuleIds(), ...assets]) {
        const root = packageRoot(id)
        if (root) roots.add(root)
      }
      const notices = [...withDependencies(roots, sourceRoot)].map((root) => {
        const { name, version, license } = manifestOf(root)
        const texts = readdirSync(root).filter((file) => /^(?:licen[cs]e|copying|notice)/iu.test(file) && statSync(resolve(root, file)).isFile()).sort()
        return [`${name} ${version} (${typeof license === 'string' ? license : 'see text'})`, ...texts.map((file) => readFileSync(resolve(root, file), 'utf8').trim())].join('\n\n')
      })
      this.emitFile({ type: 'asset', fileName: 'third-party-licences.txt', source: [...new Set(notices)].sort().join(`\n\n${'-'.repeat(80)}\n\n`) + '\n' })
    }
  }
}

export default defineConfig(({ command }) => ({
  main: {
    // @app-patterns/vault-sync is bundled, not shipped: main uses its reviewed socket client and read-only history validation;
    // bundling leaves the helper's server and backup engine out of the app (_TASK-LOG/2026-10-25-vault-sync-bridge.md).
    plugins: [bundledLicences(), externalizeDepsPlugin({ exclude: ['@app-patterns/vault-sync', ...BUNDLED] }), ...(command === 'serve' ? [readerHostDevelopment(__dirname)] : [])],
    // The update-test flavour's switch (src/main/update-test-build.ts): false here, so its branches are dead code in
    // every production bundle. Only electron.vite.update-test.config.ts sets it true.
    define: { __WF_UPDATE_TEST__: 'false' },
    // Bootstrap imports the fixed headless command entry before loading the desktop app.
    build: {
      ...(command === 'serve' ? { watch: {} } : {}),
      outDir: 'out/main',
      rollupOptions: {
        input: {
          bootstrap: resolve(__dirname, 'src/main/bootstrap.ts'),
          index: resolve(__dirname, 'src/main/index.ts'),
          'writeflex-cli': resolve(__dirname, 'src/main/writeflex-cli.ts'),
        }
      }
    }
  },
  preload: {
    plugins: [settingsPreload()],
    build: {
      outDir: 'out/preload',
      externalizeDeps: false,
      lib: { entry: resolve(__dirname, 'src/preload/index.ts'), formats: ['cjs'], fileName: () => 'index.cjs' },
    },
  },
  renderer: {
    plugins: [react(), bundledLicences(), {
      name: 'writeflex-renderer-policy',
      apply: 'build',
      transformIndexHtml(_html, context) {
        if (!context.filename.endsWith('/index.html')) return
        return [{
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: wf-asset: https:; font-src 'self' data:; media-src 'self' blob: wf-asset:; connect-src 'self'; frame-src wf-reader: wf-widget:; base-uri 'none'; form-action 'none'",
          },
          injectTo: 'head-prepend',
        }]
      },
    }],
    build: { outDir: 'out/renderer', manifest: true, rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html'), 'reader-host': resolve(__dirname, 'src/renderer/reader-host.html'), settings: resolve(__dirname, 'src/renderer/settings.html') } } },
    // Keep a single React and CodeMirror state instance across vendored packages.
    resolve: { dedupe: ['react', 'react-dom', '@codemirror/state'] }
  }
}))
