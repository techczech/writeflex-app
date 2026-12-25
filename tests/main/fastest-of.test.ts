import { expect, test } from 'bun:test'
import { fastestOfFive } from './fastest-of'

const busy = (ms: number): void => { const until = performance.now() + ms; while (performance.now() < until); }

test('code that is slow in every try is over the limit, after five tries', () => {
  let tries = 0
  expect(fastestOfFive(20, () => { tries += 1; busy(25) })).toBeGreaterThanOrEqual(25)
  expect(tries).toBe(5)
})

test('code that is ten times over the limit twice is not tried again', () => {
  let tries = 0
  expect(fastestOfFive(2, () => { tries += 1; busy(25) })).toBeGreaterThanOrEqual(25)
  expect(tries).toBe(2)
})

test('one long pause does not put quick code over the limit', () => {
  let tries = 0
  expect(fastestOfFive(20, () => { tries += 1; if (tries === 1) busy(250) })).toBeLessThan(20)
  expect(tries).toBeGreaterThan(1)
})

test('one pause does not put quick code over the limit', () => {
  let tries = 0
  expect(fastestOfFive(20, () => { tries += 1; if (tries === 1) busy(25) })).toBeLessThan(20)
  expect(tries).toBeGreaterThan(1)
})

test('a reader whose time grows with the square of the text is over the limit that a linear one keeps', () => {
  const hostile = ' '.repeat(30_000) + 'x'
  // Retries from every blank: the mistake that the limits on the heading reader are there to catch.
  expect(fastestOfFive(50, () => hostile.replace(/ +$/, ''))).toBeGreaterThan(50)
  expect(fastestOfFive(50, () => hostile.trimEnd())).toBeLessThan(50)
})
