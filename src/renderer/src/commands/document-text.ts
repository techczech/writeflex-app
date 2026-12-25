import { commandRegistry, type Command } from './registry'

/** Said in the status bar, and shown beside a palette row, while the active document's text is on its way. */
export const TEXT_AWAITED = 'This document has not loaded yet, so nothing was done.'

// Which commands read or change the text of the open document, or make a version of it. While the text is still
// on its way the editor holds the document before it, so none of these may run. A new command in one of these
// groups is included without being named; one that only opens or arranges something is named in WITHOUT_TEXT.
const TEXT_GROUPS = new Set([
  'Edit lines', 'Format text', 'Insert objects', 'Tables', 'Lists and checkboxes', 'Headings and levels',
  'Move blocks and sections', 'Fold', 'Jump between headings', 'Review changes', 'Review sessions', 'Copy as', 'Export and presets',
])
export const WITHOUT_TEXT = new Set([
  // These also act on the agent's work, a text field or a Folio: what they do to the text is checked where it is done.
  'edit.undo', 'edit.redo',
  'view.outline', 'exportPresets.manage', 'folio.allComments', 'view.hideStrikes', 'view.hideInserts', 'widget.undoStep',
  'review.nextPieceWaiting', 'review.switchMarginView', 'review.toggleMargin', 'review.settledToday', 'review.myEdits',
  'review.showQuietFixes', 'review.showAll', 'review.showComments', 'review.showEdits',
])
export const WITH_TEXT = new Set([
  'app.actionsHere', 'agent.askHere', 'readAloud.start', 'goal.set', 'session.start', 'file.clearDocument',
  'file.checkpoint', 'file.nameVersion', 'file.saveFileVersion', 'file.compareFileVersion', 'file.restoreFileVersion', 'file.saveFileVersionCopy',
  'navigation.followWikilink', 'idea.materialise', 'idea.insertWikilink', 'citation.insertReference', 'insert.reference', 'collection.insertAsQuery',
  'scratchpad.cut', 'scratchpad.insertCopy', 'scratchpad.putBack',
])

const actsOnText = (command: Command): boolean =>
  WITH_TEXT.has(command.id) || (TEXT_GROUPS.has(command.subgroup) && !WITHOUT_TEXT.has(command.id))
const ids = new Set(commandRegistry.filter(actsOnText).map((command) => command.id))

/** The command needs the text of the active document in the editor. */
export const needsDocumentText = (id: string): boolean => ids.has(id)
