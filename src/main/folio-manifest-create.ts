import { MANIFEST_NAME, assertManifestAbsent } from './folio'
import { NameTaken, type Workspace } from './workspace'

/**
 * Commit a Make Folio draft after confirmation or agent preparation. Recheck absence in the Workspace's
 * write turn and request a create-only save. The agent's document-only Workspace guards the same save,
 * including the checked rename on volumes without hard links.
 */
export async function createFolioManifest(ws: Workspace, dir: string, draft: string, reportSkipped?: (message: string) => void): Promise<Awaited<ReturnType<Workspace['saveFile']>>> {
  const path = dir ? `${dir}/${MANIFEST_NAME}` : MANIFEST_NAME
  return ws.exclusiveAll(async () => {
    await assertManifestAbsent(ws, dir, reportSkipped)
    let saved: Awaited<ReturnType<Workspace['saveFile']>>
    try {
      saved = await ws.saveFile(path, draft, { exclusive: true })
    } catch (error) {
      if (error instanceof NameTaken) throw new Error(`A Folio manifest appeared in ${dir || 'the workspace root'} while Make Folio was waiting. Nothing was replaced.`)
      throw error
    }
    if (saved.content !== saved.written) {
      throw new Error(`The Folio manifest in ${dir || 'the workspace root'} changed after it was created. Folio setup stopped.`)
    }
    await ws.activateFolioDeclaration(dir)
    return saved
  })
}
