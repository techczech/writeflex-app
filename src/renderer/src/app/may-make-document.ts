import { createContext } from 'react'

/** Asked before a document that is then shown is made: false while an open edit of the document on screen was
 *  refused just now (the person is told; the same act again goes on), so that none is made and then not shown. */
export const MayMakeDocument = createContext<() => boolean>(() => true)
