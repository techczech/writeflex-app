import { AUTH_CHANNELS, AuthFlowBroker, registerAuthIpc, type AuthBrokerIo, type IpcMainLike } from '@bridle/electron/main'
import type { BridleAuth } from '@bridle/core'

/**
 * WriteFlex's provider lanes (moved here from the deleted bespoke auth-broker.ts):
 * openai-codex = the "ChatGPT" OAuth lane; zai + anthropic = API-key lanes. The
 * framework broker derives oauth/apikey capability per provider from the catalogue.
 */
export const WRITEFLEX_AUTH_PROVIDERS = ['openai-codex', 'anthropic', 'zai'] as const

/**
 * One app-wide broker on the shared bridle.auth:* channels (D1 in the migration
 * spec): auth state is global, so interactive login events broadcast to every
 * window rather than routing to the requester the old per-window broker map did.
 */
export function registerWriteFlexAuth(
  ipcMain: IpcMainLike,
  auth: BridleAuth,
  io: AuthBrokerIo,
  slotsChanged: () => void = () => {},
): { broker: AuthFlowBroker; dispose: () => void } {
  const broker = new AuthFlowBroker(auth, io, { include: [...WRITEFLEX_AUTH_PROVIDERS] })
  const stopChanges = auth.onChange(slotsChanged)
  const unregister = registerAuthIpc({
    handle(channel, listener) {
      ipcMain.handle(channel, (event, input: unknown) => listener(event, checkedAuthInput(channel, input)))
    },
    removeHandler: channel => ipcMain.removeHandler(channel),
  }, broker)
  const dispose = (): void => { stopChanges(); unregister() }
  return { broker, dispose }
}

/** Check interactive fields before the shared broker starts or settles an authentication operation. */
function checkedAuthInput(channel: string, raw: unknown): unknown {
  const input = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  switch (channel) {
    case AUTH_CHANNELS.login: {
      const providerId = authProvider(input.providerId)
      return { providerId, method: typeof input.method === 'string' ? input.method : undefined }
    }
    case AUTH_CHANNELS.respond: {
      const { requestId, value } = input
      if (typeof requestId !== 'string' || !requestId.trim()) throw new Error('Check which sign-in request you are answering.')
      if (value !== undefined && typeof value !== 'string') throw new Error('Check the sign-in reply. Enter it as text.')
      return { requestId, value }
    }
    case AUTH_CHANNELS.setApiKey: {
      const providerId = authProvider(input.providerId)
      if (typeof input.key !== 'string' || !input.key.trim()) throw new Error('Check the API key. Enter it as text.')
      return { providerId, key: input.key }
    }
    case AUTH_CHANNELS.logout:
      return authProvider(raw)
    default:
      return raw
  }
}

function authProvider(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('Check the account provider in Settings.')
  return value
}
