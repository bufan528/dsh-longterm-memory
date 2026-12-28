/**
 * DSH compatibility check gate (scripts/check-dsh-compat.mjs).
 *
 * Pins the two behaviours that matter:
 *   1. the current `engines.dsh` admits 0.3.0-rc.x and rejects 0.2.0 / 0.4.x;
 *   2. a stale range (the 0.5.0 one that rejected 0.3.x, issue #4) fails the gate.
 *
 * @module tests/unit/dsh-compat-gate.test
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const scriptPath = path.join(repoRoot, 'scripts', 'check-dsh-compat.mjs')

function runGate(cwd: string): { code: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [scriptPath], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, output }
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string }
    return { code: failure.status ?? 1, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` }
  }
}

describe('DSH compatibility gate', () => {
  it('accepts the current engines.dsh declaration across 0.2.x, 0.3.x, 0.4.x and 1.x', () => {
    const result = runGate(repoRoot)
    expect(result.code).toBe(0)
    expect(result.output).toContain('dsh compatibility check: OK')
    expect(result.output).toContain('0.3.0-rc.4 -> admitted')
    expect(result.output).toContain('0.4.0-rc.1 -> admitted')
    expect(result.output).toContain('0.5.0-rc.1 -> admitted')
    expect(result.output).toContain('1.0.0-rc.1 -> admitted')
    expect(result.output).toContain('2.0.0-0 -> rejected')
  })

  it('rejects narrow legacy ranges that blocked DSH 0.3.x or 0.4.x', () => {
    for (const staleRange of ['>=0.2.1-rc.3 <0.3.0-0', '>=0.2.1-rc.3 <0.4.0-0']) {
      const dir = mkdtempSync(path.join(repoRoot, '.scratch', 'compatgate-'))
      try {
        const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
        pkg.engines.dsh = staleRange
        writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
        const result = runGate(dir)
        expect(result.code, staleRange).toBe(1)
        expect(result.output).toContain('dsh compatibility check: FAIL')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })
})
