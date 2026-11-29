import { parseMarkdownBlocks } from '../../../shared/markdown/dialect'
import { frontmatterBlock } from '../../../shared/markdown/frontmatter'
import { caretSentence, paragraphAt, type ParagraphRange } from './focus-modes'
import { segmentSentences, type SentenceRange } from './sentences'
import type { SpeechEngine } from './speech-engine'
import { wordRangeAt, type WordRange } from './word-range'
import {
  projectSpeakable,
  sourceOffsetAt,
  type PendingChange,
  type Speakable,
  type SpeakableOptions,
} from './speakable'

export type PlayerState = {
  speaking: boolean
  paused: boolean
  sourceOffset: number | null
  /** The word being spoken, in source offsets. null when the voice sends no word boundaries. */
  word: WordRange | null
  rate: number
}

export type Player = {
  start(source: string, fromOffset: number, opts: SpeakableOptions): void
  pause(): void
  continuePaused(): void
  resume(source: string, caretOffset: number, opts: SpeakableOptions): void
  stop(): void
  setRate(rate: number): void
  nudgeRate(delta: number): void
  skipSentence(direction: 1 | -1): void
  skipParagraph(direction: 1 | -1): void
  state(): PlayerState
}

type PreparedParagraph = {
  range: ParagraphRange
  speakable: Speakable
}

type ActiveParagraph = PreparedParagraph & {
  source: string
  opts: SpeakableOptions
  spokenFrom: number
  cancelledDeliberately: boolean
}

type SetextUnderline = { to: number; level: 1 | 2 }

const MIN_RATE = 0.5
const MAX_RATE = 2.5
const RATE_STEP = 0.1

export const READ_ALOUD_RATES: readonly number[] = Array.from(
  { length: Math.round((MAX_RATE - MIN_RATE) / RATE_STEP) + 1 },
  (_, index) => Math.round((MIN_RATE + index * RATE_STEP) * 10) / 10,
)

export function normaliseReadAloudRate(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return 1
  return Math.max(MIN_RATE, Math.min(MAX_RATE, Math.round(numeric * 10) / 10))
}

function localChanges(changes: PendingChange[] | undefined, range: ParagraphRange): PendingChange[] {
  if (!changes) return []
  return changes
    .filter((change) => change.from <= range.to && change.to >= range.from)
    .map((change) => ({
      ...change,
      from: Math.max(0, change.from - range.from),
      to: Math.min(range.to - range.from, change.to - range.from),
    }))
}

function setextUnderlinesOf(source: string): ReadonlyMap<number, SetextUnderline> {
  const underlines = new Map<number, SetextUnderline>()
  if (!/^[ \t]{0,3}(?:=+|-{3,})[ \t]*\r?$/m.test(source)) return underlines

  const bodyFrom = frontmatterBlock(source)?.end ?? (source.startsWith('\uFEFF') ? 1 : 0)
  const body = parseMarkdownBlocks(source.slice(bodyFrom)).topNode
  for (let node = body.firstChild; node; node = node.nextSibling) {
    if (node.name !== 'SetextHeading1' && node.name !== 'SetextHeading2') continue
    const marker = node.getChild('HeaderMark')
    if (!marker) continue
    const markerFrom = bodyFrom + marker.from
    const from = source.lastIndexOf('\n', markerFrom - 1) + 1
    const lineEnd = source.indexOf('\n', markerFrom)
    underlines.set(from, {
      to: lineEnd === -1 ? source.length : lineEnd,
      level: node.name === 'SetextHeading1' ? 1 : 2,
    })
  }
  return underlines
}

function prepareParagraph(
  source: string,
  range: ParagraphRange,
  opts: SpeakableOptions,
  setextUnderlines: ReadonlyMap<number, SetextUnderline>,
): PreparedParagraph {
  // Keep the typed-line range for navigation and highlighting. Give speech projection
  // the underline as context, including any pending changes anchored in it.
  const underline = setextUnderlines.get(range.to + 1)
  const projectionRange = underline ? { from: range.from, to: underline.to } : range
  return {
    range,
    speakable: projectSpeakable(source.slice(projectionRange.from, projectionRange.to), {
      ...opts,
      changes: localChanges(opts.changes, projectionRange),
    }, range.from, underline && { level: underline.level, to: range.to - range.from }),
  }
}

function adjacentParagraph(
  source: string,
  range: ParagraphRange,
  direction: 1 | -1,
  setextUnderlines: ReadonlyMap<number, SetextUnderline>,
): ParagraphRange | null {
  const first = direction === 1 ? range.to + 1 : range.from - 1
  for (let pos = first; pos >= 0 && pos < source.length; pos += direction) {
    if (/\s/.test(source[pos])) continue
    const candidate = paragraphAt(source, pos)
    if (!candidate || !setextUnderlines.has(candidate.from)) return candidate
    pos = direction === 1 ? candidate.to : candidate.from
  }
  return null
}

function spokenOffsetAt(speakable: Speakable, sourceOffset: number): number {
  for (const piece of speakable.pieces) {
    if (piece.sourceFrom === piece.sourceTo) {
      const projected = speakable.text.slice(piece.spokenFrom, piece.spokenTo)
      if (piece.sourceFrom >= sourceOffset && !/^\s+$/.test(projected)) return piece.spokenFrom
      continue
    }
    if (sourceOffset <= piece.sourceFrom) return piece.spokenFrom
    if (sourceOffset < piece.sourceTo) return piece.spokenFrom + sourceOffset - piece.sourceFrom
  }
  return speakable.text.length
}

function sentencesIn(source: string, range: ParagraphRange): SentenceRange[] {
  return segmentSentences(source.slice(range.from, range.to), range.from)
}

function sentenceAt(source: string, range: ParagraphRange, sourceOffset: number): SentenceRange | null {
  return caretSentence(sentencesIn(source, range), sourceOffset)
}

function firstSourceOffsetAtOrAfter(speakable: Speakable, spokenIndex: number): number | null {
  for (let index = spokenIndex; index < speakable.text.length; index++) {
    const mapped = sourceOffsetAt(speakable, index)
    if (mapped !== null) return mapped
  }
  return null
}

export function createPlayer(engine: SpeechEngine, onState: (state: PlayerState) => void): Player {
  let currentState: PlayerState = {
    speaking: false,
    paused: false,
    sourceOffset: null,
    word: null,
    rate: 1,
  }
  let active: ActiveParagraph | null = null
  let queued: ActiveParagraph | null = null
  let setextUnderlines: ReadonlyMap<number, SetextUnderline> = new Map()

  const publish = (): void => {
    onState({ ...currentState })
  }

  const finish = (): void => {
    active = null
    queued = null
    currentState = {
      ...currentState,
      speaking: false,
      paused: false,
      sourceOffset: null,
      word: null,
    }
    publish()
  }

  const preparePlayback = (
    source: string,
    opts: SpeakableOptions,
    prepared: PreparedParagraph,
    fromOffset: number,
  ): ActiveParagraph => {
    const sentence = sentenceAt(source, prepared.range, fromOffset)
    const sentenceFrom = sentence?.from ?? prepared.range.from
    return {
      ...prepared,
      source,
      opts,
      spokenFrom: spokenOffsetAt(prepared.speakable, sentenceFrom),
      cancelledDeliberately: false,
    }
  }

  const publishPlayback = (playback: ActiveParagraph): void => {
    currentState = {
      ...currentState,
      speaking: true,
      paused: false,
      sourceOffset: firstSourceOffsetAtOrAfter(playback.speakable, playback.spokenFrom),
      // A new paragraph or restart: no word is known until the voice reports one.
      word: null,
    }
    publish()
  }

  const enqueue = (playback: ActiveParagraph): void => {
    engine.speak(
      playback.speakable.text.slice(playback.spokenFrom),
      { voiceURI: null, rate: currentState.rate },
      {
        onBoundary(charIndex, name) {
          if (active !== playback) return
          const mapped = sourceOffsetAt(playback.speakable, playback.spokenFrom + charIndex)
          // Only a 'word' boundary marks a word; nothing is estimated for voices that send none.
          // Any other boundary, or a spoken index with no source text, drops the old word.
          const word = name === 'word' && mapped !== null ? wordRangeAt(playback.source, mapped) : null
          currentState = {
            ...currentState,
            sourceOffset: mapped !== null ? mapped : currentState.sourceOffset,
            word,
          }
          publish()
        },
        onEnd() {
          if (active !== playback) return
          if (!queued) {
            finish()
            return
          }
          active = queued
          queued = null
          publishPlayback(active)
          queueFollowing(active)
        },
        onError(error) {
          if (
            playback.cancelledDeliberately &&
            (error === 'interrupted' || error === 'canceled')
          ) {
            return
          }
          if (active !== playback) return
          playback.cancelledDeliberately = true
          if (queued) queued.cancelledDeliberately = true
          engine.cancel()
          finish()
        },
      },
    )
  }

  const queueFollowing = (playback: ActiveParagraph): void => {
    const nextRange = adjacentParagraph(playback.source, playback.range, 1, setextUnderlines)
    if (!nextRange) return
    queued = preparePlayback(
      playback.source,
      playback.opts,
      prepareParagraph(playback.source, nextRange, playback.opts, setextUnderlines),
      nextRange.from,
    )
    enqueue(queued)
  }

  const playFrom = (source: string, fromOffset: number, opts: SpeakableOptions): void => {
    if (active?.source !== source) setextUnderlines = setextUnderlinesOf(source)
    if (active) active.cancelledDeliberately = true
    if (queued) queued.cancelledDeliberately = true
    engine.cancel()
    active = null
    queued = null
    let range = paragraphAt(source, Math.max(0, Math.min(source.length, fromOffset)))
    if (range && setextUnderlines.has(range.from)) {
      range = adjacentParagraph(source, range, -1, setextUnderlines)
      if (range) fromOffset = range.from
    }
    if (!range) {
      finish()
      return
    }
    active = preparePlayback(source, opts, prepareParagraph(source, range, opts, setextUnderlines), fromOffset)
    publishPlayback(active)
    enqueue(active)
    queueFollowing(active)
  }

  const jumpToSentence = (direction: 1 | -1): void => {
    if (!active) return
    const offset = currentState.sourceOffset ?? active.range.from
    const sentences = sentencesIn(active.source, active.range)
    const current = caretSentence(sentences, offset)
    const index = current ? sentences.findIndex((sentence) => sentence.from === current.from) : -1
    const target = index >= 0 ? sentences[index + direction] : null
    if (target) {
      playFrom(active.source, target.from, active.opts)
      return
    }

    const range = adjacentParagraph(active.source, active.range, direction, setextUnderlines)
    if (!range) return
    const adjacentSentences = sentencesIn(active.source, range)
    const adjacent = direction === 1 ? adjacentSentences[0] : adjacentSentences.at(-1)
    if (adjacent) playFrom(active.source, adjacent.from, active.opts)
  }

  const applyRate = (rate: number): void => {
    const next = normaliseReadAloudRate(rate)
    if (next === currentState.rate) return
    currentState = { ...currentState, rate: next }
    engine.setRate(next)
    publish()
  }

  return {
    start(source, fromOffset, opts) {
      playFrom(source, fromOffset, opts)
    },

    pause() {
      if (!currentState.speaking || currentState.paused) return
      engine.pause()
      currentState = { ...currentState, paused: true }
      publish()
    },

    continuePaused() {
      if (!currentState.speaking || !currentState.paused) return
      engine.resume()
      currentState = { ...currentState, paused: false }
      publish()
    },

    resume(source, caretOffset, opts) {
      playFrom(source, caretOffset, opts)
    },

    stop() {
      if (active) active.cancelledDeliberately = true
      if (queued) queued.cancelledDeliberately = true
      engine.cancel()
      finish()
    },

    setRate(rate) {
      applyRate(rate)
    },

    nudgeRate(delta) {
      if (delta === 0) return
      applyRate(currentState.rate + Math.sign(delta) * RATE_STEP)
    },

    skipSentence(direction) {
      jumpToSentence(direction)
    },

    skipParagraph(direction) {
      if (!active) return
      const range = adjacentParagraph(active.source, active.range, direction, setextUnderlines)
      if (range) playFrom(active.source, range.from, active.opts)
    },

    state() {
      return { ...currentState }
    },
  }
}
