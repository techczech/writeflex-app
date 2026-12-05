// Checks the Git, Git LFS and gitleaks WriteFlex carries (ticket 13), in a packaged app's Resources or in the staged
// folders: every Mach-O file has a valid code signature (with `hardened`, the hardened runtime and a secure
// timestamp too) and links only system libraries under /usr/lib or /System, which library validation accepts. The
// linked libraries are read from the Mach-O load commands here, not with `otool`, which is one of Apple's
// install-dialog stubs on a Mac without the Command Line Tools. `codesign` is part of macOS itself.
import { spawnSync } from 'node:child_process'
import { lstatSync, openSync, readSync, closeSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const MH_MAGIC_64 = 0xfeedfacf, MH_CIGAM_64 = 0xcffaedfe, FAT_MAGIC = 0xcafebabe, FAT_MAGIC_64 = 0xcafebabf
const LOAD_DYLIB = new Set([0xc, 0x80000018, 0x8000001f, 0x20, 0x80000023])

function magic(path: string): number | null {
  const fd = openSync(path, 'r')
  try { const head = Buffer.alloc(4); return readSync(fd, head, 0, 4, 0) === 4 ? head.readUInt32BE(0) : null } finally { closeSync(fd) }
}

export function isMachO(path: string): boolean {
  const m = magic(path)
  return m === MH_MAGIC_64 || m === MH_CIGAM_64 || m === FAT_MAGIC || m === FAT_MAGIC_64
}

/** The dynamic libraries one thin 64-bit image names. */
function thinLibraries(bytes: Buffer, at: number): string[] {
  const le = bytes.readUInt32BE(at) === MH_CIGAM_64
  const u32 = (offset: number) => le ? bytes.readUInt32LE(at + offset) : bytes.readUInt32BE(at + offset)
  const count = u32(16), libraries: string[] = []
  let offset = 32
  for (let i = 0; i < count; i++) {
    const cmd = u32(offset), size = u32(offset + 4)
    if (LOAD_DYLIB.has(cmd)) {
      const nameAt = at + offset + u32(offset + 8)
      libraries.push(bytes.subarray(nameAt, bytes.indexOf(0, nameAt)).toString('utf8'))
    }
    offset += size
  }
  return libraries
}

export function linkedLibraries(path: string): string[] {
  const bytes = readFileSync(path), m = bytes.readUInt32BE(0)
  if (m !== FAT_MAGIC && m !== FAT_MAGIC_64) return thinLibraries(bytes, 0)
  const wide = m === FAT_MAGIC_64, libraries: string[] = []
  for (let i = 0; i < bytes.readUInt32BE(4); i++) libraries.push(...thinLibraries(bytes, wide ? Number(bytes.readBigUInt64BE(8 + i * 32 + 8)) : bytes.readUInt32BE(8 + i * 20 + 8)))
  return libraries
}

export function machOFiles(folder: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), st = lstatSync(path)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) walk(path)
      else if (st.isFile() && isMachO(path)) found.push(path)
    }
  }
  walk(folder)
  return found.sort()
}

const GITLEAKS_ENTITLEMENT = 'com.apple.security.cs.allow-unsigned-executable-memory'

function signedEntitlements(file: string): Record<string, unknown> | null {
  const signature = spawnSync('/usr/bin/codesign', ['--display', '--entitlements', '-', '--xml', file], { encoding: 'utf8' })
  if (signature.status !== 0) return null
  if (!signature.stdout.trim()) return {}
  const plist = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
    encoding: 'utf8', input: signature.stdout,
  })
  if (plist.status !== 0) return null
  const value = JSON.parse(plist.stdout)
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

export type ToolCheck = { files: string[]; problems: string[] }

/** Problems in the bundled tools under these folders (an empty list passes). */
export function checkBundledTools(folders: string[], options: { hardened?: boolean; expectedTeam?: string; gitleaksPath?: string } = {}): ToolCheck {
  const team = options.expectedTeam
  if (options.hardened && (!team || !/^[A-Z0-9]{10}$/.test(team))) {
    throw new Error('A valid expected signing team identifier is required for the hardened check.')
  }
  const files = folders.flatMap(machOFiles), problems: string[] = []
  if (!files.length) problems.push('No Mach-O files found in ' + folders.join(', '))
  const gitleaks = options.gitleaksPath && resolve(options.gitleaksPath)
  if (options.hardened && gitleaks && !files.some(file => resolve(file) === gitleaks)) {
    problems.push(gitleaks + ' is missing from the bundled Mach-O files')
  }
  for (const file of files) {
    for (const library of linkedLibraries(file)) {
      if (!library.startsWith('/usr/lib/') && !library.startsWith('/System/')) problems.push(`${file} links ${library}, outside /usr/lib and /System`)
    }
    const verify = spawnSync('/usr/bin/codesign', ['--verify', '--strict', file], { encoding: 'utf8' })
    if (verify.status !== 0) problems.push(`${file} has no valid signature: ${verify.stderr.trim()}`)
    if (options.hardened) {
      const shown = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', file], { encoding: 'utf8' }).stderr ?? ''
      if (!/flags=0x[0-9a-f]*\([^)]*runtime/.test(shown)) problems.push(`${file} is not signed with the hardened runtime`)
      if (/^TeamIdentifier=(.+)$/m.exec(shown)?.[1] !== team) problems.push(file + ' does not have the expected signing team ' + team)
      if (!/^Timestamp=/m.test(shown)) problems.push(`${file} has no secure timestamp`)
      if (/^Signature=adhoc/m.test(shown)) problems.push(`${file} has only an ad-hoc signature`)
      const entitlements = signedEntitlements(file)
      if (!entitlements) {
        problems.push(`${file} has unreadable signing entitlements`)
      } else if (resolve(file) === gitleaks) {
        if (Object.keys(entitlements).length !== 1 || entitlements[GITLEAKS_ENTITLEMENT] !== true) {
          problems.push(`${file} must have exactly the ${GITLEAKS_ENTITLEMENT} entitlement set to true`)
        }
      } else if (Object.keys(entitlements).length !== 0) {
        problems.push(`${file} must have no signing entitlements`)
      }
    }
  }
  return { files, problems }
}
