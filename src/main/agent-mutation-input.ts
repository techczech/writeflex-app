import type { WriteFlexApi } from '../preload'
import { assertRelativeWorkspacePath } from './workspace'

const NAME_LIMIT = 4096

export function invalidAgentRequest(field: string): Error {
  return new Error(`Invalid agent operation request. Check ${field}.`)
}

export function agentMutationRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidAgentRequest('the request')
  return raw as Record<string, unknown>
}

export function agentMutationId(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > NAME_LIMIT || !value.trim() || value.includes('\0')) {
    throw invalidAgentRequest(field)
  }
  return value
}

export function agentMutationPath(value: unknown, field: string, allowRoot = false): string {
  if (allowRoot && value === '') return ''
  const path = agentMutationId(value, field)
  try {
    assertRelativeWorkspacePath(path)
  } catch {
    throw invalidAgentRequest(field)
  }
  return path
}

type PromptArgs = Parameters<WriteFlexApi['prompt']>
type PaletteTarget = Parameters<WriteFlexApi['promptPaletteSkill']>[0]

export function parseAgentPromptInput(raw: unknown): {
  text: PromptArgs[0]
  activeFile: PromptArgs[1]
  activeCollectionDir: PromptArgs[2]
  runOnFolder: PromptArgs[3]
  paletteSkill: PaletteTarget | undefined
} {
  const input = agentMutationRecord(raw)
  if (typeof input.text !== 'string') throw invalidAgentRequest('the prompt text')
  const activeFile = input.activeFile === null || input.activeFile === undefined
    ? input.activeFile : agentMutationPath(input.activeFile, 'the active document')
  const activeCollectionDir = input.activeCollectionDir === undefined
    ? undefined : agentMutationPath(input.activeCollectionDir, 'the active Collection', true)
  const runOnFolder = input.runOnFolder === undefined
    ? undefined : agentMutationPath(input.runOnFolder, 'the launch folder', true)

  let paletteSkill: PaletteTarget | undefined
  if (input.paletteSkill !== undefined) {
    const target = agentMutationRecord(input.paletteSkill)
    paletteSkill = {
      id: agentMutationId(target.id, 'the palette run ID'),
      threadId: agentMutationId(target.threadId, 'the thread ID'),
    }
  }
  return { text: input.text, activeFile, activeCollectionDir, runOnFolder, paletteSkill }
}

type ResolveArgs = Parameters<WriteFlexApi['resolveChange']>

export function parseResolveChangeInput(raw: unknown): {
  id: ResolveArgs[0]
  action: ResolveArgs[1]
  options: NonNullable<ResolveArgs[2]>
} {
  const input = agentMutationRecord(raw)
  const id = agentMutationId(input.id, 'the change ID')
  const { action, sweep, batchPath } = input
  const document = input.document === undefined ? {} : { document: agentMutationPath(input.document, 'the document') }
  if (action !== 'accept' && action !== 'reject') throw invalidAgentRequest('the decision')
  // The batch path only checks the ledger row the writer saw. Keep the match condition so a
  // stale preview cannot fall through to an ordinary accept. Other optional values keep their defaults.
  if (typeof batchPath === 'string') return { id, action, options: { sweep: false, batchPath } }
  return { id, action, options: sweep === false ? { sweep, ...document } : document }
}
