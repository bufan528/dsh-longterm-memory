/**
 * Rank fusion.
 *
 * The rule under test: channels are combined by *rank*, never by adding raw
 * scores. A channel that emits bigger numbers must not thereby win, and a
 * candidate that only one channel found must not be drowned out.
 *
 * @module tests/unit/recall-fusion.test
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_RRF_K, fuseRankings } from '../../src/shared/recall-fusion.js'

describe('fuseRankings', () => {
  it('scores by rank, not by any raw magnitude', () => {
    const fused = fuseRankings([
      { name: 'lexical', weight: 1, ids: ['a', 'b'] },
      { name: 'graph', weight: 1, ids: ['b', 'c'] },
    ], { k: 0 })
    // k=0 makes the arithmetic readable: 1/1, 1/1 + 1/2, 1/2.
    const byId = new Map(fused.map((entry) => [entry.id, entry.rrf]))
    expect(byId.get('a')).toBe(1)
    expect(byId.get('b')).toBe(1.5)
    expect(byId.get('c')).toBe(0.5)
    expect(fused[0]?.id).toBe('b')
  })

  it('a candidate found by both channels outranks one found by either alone', () => {
    const fused = fuseRankings([
      { name: 'lexical', weight: 1, ids: ['lex-only', 'both'] },
      { name: 'graph', weight: 0.55, ids: ['graph-only', 'both'] },
    ])
    expect(fused[0]?.id).toBe('both')
    expect(fused[0]?.channels).toEqual(['lexical', 'graph'])
  })

  it('records the 1-based rank inside each channel', () => {
    const [candidate] = fuseRankings([
      { name: 'lexical', weight: 1, ids: ['x', 'y'] },
      { name: 'graph', weight: 1, ids: ['y'] },
    ]).filter((entry) => entry.id === 'y')
    expect(candidate?.ranks).toEqual({ lexical: 2, graph: 1 })
  })

  it('a lower channel weight cannot outrank the same position in a stronger channel', () => {
    const fused = fuseRankings([
      { name: 'lexical', weight: 1, ids: ['lex'] },
      { name: 'graph', weight: 0.55, ids: ['graph'] },
    ])
    expect(fused.map((entry) => entry.id)).toEqual(['lex', 'graph'])
  })

  it('ignores a channel whose weight is zero', () => {
    const fused = fuseRankings([
      { name: 'lexical', weight: 1, ids: ['a'] },
      { name: 'graph', weight: 0, ids: ['b'] },
    ])
    expect(fused.map((entry) => entry.id)).toEqual(['a'])
  })

  it('keeps only the better rank when a channel repeats an id', () => {
    const [candidate] = fuseRankings([{ name: 'lexical', weight: 1, ids: ['a', 'b', 'a'] }], { k: 0 })
    expect(candidate?.ranks.lexical).toBe(1)
    expect(candidate?.id).toBe('a')
  })

  it('prefers a lexical hit over a graph-only hit at an equal fusion score', () => {
    // Two channels with the same weight and the same rank produce the same RRF.
    const fused = fuseRankings([
      { name: 'lexical', weight: 1, ids: ['lex'] },
      { name: 'graph', weight: 1, ids: ['graph'] },
    ])
    expect(fused.map((entry) => entry.id)).toEqual(['lex', 'graph'])
  })

  it('consults the caller tie-break, then falls back to the id', () => {
    // Two candidates that only the graph channel found, at the same rank, can tie.
    // Build that by fusing one channel per candidate with an identical weight.
    let calls = 0
    const fused = fuseRankings(
      [
        { name: 'graph', weight: 1, ids: ['a'] },
        { name: 'graph', weight: 1, ids: ['b'] },
      ],
      {
        tieBreak: (x, y) => {
          calls += 1
          return y.id.localeCompare(x.id)
        },
      },
    )
    expect(calls).toBeGreaterThan(0)
    expect(fused.map((entry) => entry.id)).toEqual(['b', 'a'])

    // Without a tie-break, the id keeps the order stable.
    expect(fuseRankings([
      { name: 'graph', weight: 1, ids: ['a'] },
      { name: 'graph', weight: 1, ids: ['b'] },
    ]).map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('is deterministic for identical input', () => {
    const channels = [
      { name: 'lexical' as const, weight: 1, ids: ['a', 'b', 'c'] },
      { name: 'graph' as const, weight: 0.55, ids: ['c', 'd'] },
    ]
    expect(fuseRankings(channels)).toEqual(fuseRankings(channels))
  })

  it('uses the documented default k when none is given', () => {
    expect(DEFAULT_RRF_K).toBe(20)
    const fused = fuseRankings([{ name: 'lexical', weight: 1, ids: ['a'] }])
    expect(fused[0]?.rrf).toBeCloseTo(1 / 21, 6)
  })

  it('returns nothing for empty channels', () => {
    expect(fuseRankings([{ name: 'lexical', weight: 1, ids: [] }])).toEqual([])
  })
})
