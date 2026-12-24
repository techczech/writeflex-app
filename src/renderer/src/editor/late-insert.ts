import { StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state'

type Place = { id: symbol; at: number; touched: boolean }

/** Where a dropped or pasted file goes once it has been read. Kept in the document's own state, so it follows
 *  every change of the text, on screen or not. Words typed exactly there meanwhile come after the file. */
export const markInsertPlace = StateEffect.define<{ id: symbol; at: number }>()
export const clearInsertPlace = StateEffect.define<symbol>()

/** A deletion covers the place, or ends or starts at it. An undo of it may put the words back on either side. */
const deletedAround = (tr: Transaction, at: number): boolean => {
  let touched = false
  tr.changes.iterChangedRanges((from, to) => { if (to > from && from <= at && at <= to) touched = true }, true)
  return touched
}

export const insertPlaces = StateField.define<readonly Place[]>({
  create: () => [],
  update(value, tr) {
    let next = value
    if (tr.docChanged && value.length) next = value.map((place) => ({ ...place, at: tr.changes.mapPos(place.at, -1), touched: place.touched || deletedAround(tr, place.at) }))
    for (const effect of tr.effects) {
      if (effect.is(markInsertPlace)) next = [...next, { ...effect.value, touched: false }]
      else if (effect.is(clearInsertPlace)) next = next.filter((place) => place.id !== effect.value)
    }
    return next
  },
})

/** The place now, or null when the document was read again from disk and its old state is gone. Text was deleted
 *  around it: the end of the line it is in, so that a file never goes inside a word the writer put back. */
export function insertPlace(state: EditorState, id: symbol): number | null {
  const place = state.field(insertPlaces, false)?.find((item) => item.id === id)
  if (!place) return null
  return place.touched ? state.doc.lineAt(place.at).to : place.at
}
