import { describe, expect, test } from 'bun:test'
import { parentPath, rootName, switcherList, switchStayedMessage, worksText } from '../../src/shared/vault-switcher'

/** Vaults ticket 06: the switcher's list model (settings pins and recents + vault presence → sections). */
const HOME = '/tmp/example-author'

describe('switcherList', () => {
  test('a vault with no cached count reads —; counts are grouped the British way', () => {
    expect(worksText(null)).toBe('—')
    expect(worksText(1)).toBe('1 piece')
    expect(worksText(1882)).toBe('1,882 pieces')
  })

  test('names and parent paths', () => {
    expect(rootName('/tmp/example-author/Writing/')).toBe('Writing')
    expect(parentPath('/tmp/example-author/Writing', HOME)).toBe('~')
    expect(parentPath('/tmp/example-author-other/Writing', HOME)).toBe('/tmp/example-author-other')
    expect(parentPath('/Writing', HOME)).toBe('/')
  })
})

test('the line when a switch stays because the window could not close names what could not be saved', () => {
  expect(switchStayedMessage({ kind: 'refused', failed: [{ path: 'drafts/policy.md' }] })).toBe('Could not save policy.md — staying in this folder')
  expect(switchStayedMessage({ kind: 'refused', failed: [{ path: 'a.md' }, { path: 'b.md' }] })).toBe('Could not save 2 documents — staying in this folder')
  expect(switchStayedMessage({ kind: 'refused', failed: [{ path: 'a.md', reason: 'The disk is full.' }] })).toBe('The disk is full. Staying in this folder.')
  expect(switchStayedMessage({ kind: 'refused', failed: [{ path: 'a.md', reason: 'The disk is full.' }, { path: 'b.md' }] })).toBe('The disk is full. Could not save 1 more — staying in this folder')
  expect(switchStayedMessage({ kind: 'still-typing' })).toBe('Still saving what you typed — staying in this folder')
  expect(switchStayedMessage(null)).toBe('Could not save your documents — staying in this folder')
})
