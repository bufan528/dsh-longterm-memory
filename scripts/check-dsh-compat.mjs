#!/usr/bin/env node
/**
 * check-dsh-compat.mjs — verify `engines.dsh` admits exactly the DSH releases this
 * plugin declares support for, and (with `--latest`) flag a newly published host
 * release that would be rejected by the current range.
 *
 * The host decides installability with
 *   semver.satisfies(runtimeVersion, engines.dsh, { includePrerelease: true })
 * (@deepseek-ai/dsh-app-boot `evaluatePluginCompatibility`, see docs/compatibility.md §2).
 * This script re-implements that comparator evaluation without adding a `semver`
 * dependency, and exits non-zero when a checked release disagrees with the matrix.
 *
 * Usage:
 *   node scripts/check-dsh-compat.mjs            # fixed host matrix
 *   node scripts/check-dsh-compat.mjs --latest   # also probe npm for the newest DSH
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

function parseVersion(text) {
  const match = VERSION_RE.exec(String(text).trim())
  if (match === null) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] === undefined ? [] : match[4].split('.'),
  }
}

function compareIdentifier(a, b) {
  const aNumeric = /^\d+$/.test(a)
  const bNumeric = /^\d+$/.test(b)
  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b))
  if (aNumeric) return -1
  if (bNumeric) return 1
  if (a === b) return 0
  return a < b ? -1 : 1
}

function compareVersions(a, b) {
  for (const field of ['major', 'minor', 'patch']) {
    if (a[field] !== b[field]) return Math.sign(a[field] - b[field])
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  const bound = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < bound; index += 1) {
    if (a.pre[index] === undefined) return -1
    if (b.pre[index] === undefined) return 1
    const delta = compareIdentifier(a.pre[index], b.pre[index])
    if (delta !== 0) return delta
  }
  return 0
}

const OPERATORS = new Set(['>=', '<=', '>', '<', '='])

/** Space-separated comparator form only (`>=x.y.z-rc.n <a.b.c-0`), same scope as check-version-consistency. */
function satisfies(version, range) {
  const parsed = parseVersion(version)
  if (parsed === null) return { ok: false, reason: `cannot parse version ${version}` }
  const comparators = range.trim().split(/\s+/).filter(Boolean)
  if (comparators.length === 0) return { ok: false, reason: 'engines.dsh is empty' }
  for (const comparator of comparators) {
    const match = /^(>=|<=|>|<|=)?(.+)$/.exec(comparator)
    const operator = match?.[1] ?? '='
    const target = parseVersion(match?.[2] ?? '')
    if (!OPERATORS.has(operator) || target === null) {
      return { ok: false, reason: `unsupported comparator ${JSON.stringify(comparator)}` }
    }
    const delta = compareVersions(parsed, target)
    const met =
      operator === '>='
        ? delta >= 0
        : operator === '<='
          ? delta <= 0
          : operator === '>'
            ? delta > 0
            : operator === '<'
              ? delta < 0
              : delta === 0
    if (!met) return { ok: false, reason: null }
  }
  return { ok: true, reason: null }
}

const ROOT = process.cwd()
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const range = String(pkg?.engines?.dsh ?? '')
const fails = []

/** [version, shouldBeAdmitted] — multi-generation matrix covering 0.2.x through 1.x. */
const HOST_MATRIX = [
  ['0.2.0-rc.2', false],
  ['0.2.1-rc.2', false],
  ['0.2.1-rc.3', true],
  ['0.2.2-rc.1', true],
  ['0.2.2-rc.3', true],
  ['0.3.0-rc.1', true],
  ['0.3.0-rc.2', true],
  ['0.3.0-rc.3', true],
  ['0.3.0-rc.4', true],
  ['0.3.0-rc.5', true],
  ['0.4.0-alpha.3', true],
  ['0.4.0-rc.1', true],
  ['0.5.0-rc.1', true],
  ['0.9.0', true],
  ['1.0.0-rc.1', true],
  ['1.2.0', true],
  ['2.0.0-0', false],
  ['2.0.0-rc.1', false],
]

console.log(`engines.dsh = ${range}`)
for (const [version, expected] of HOST_MATRIX) {
  const result = satisfies(version, range)
  const admitted = result.ok
  const mark = admitted === expected ? 'ok  ' : 'FAIL'
  if (admitted !== expected) fails.push(`${version}: expected admitted=${String(expected)}, got ${String(admitted)}`)
  console.log(`  ${mark} ${version} -> ${admitted ? 'admitted' : 'rejected'}${admitted === expected ? '' : '  <-- mismatch'}`)
}

const declared = Object.keys(pkg?.dsh?.compatibility?.dshReleases ?? {})
const verified = Object.entries(pkg?.dsh?.compatibility?.dshReleases ?? {})
  .filter(([, status]) => status === 'verified-current')
  .map(([version]) => version)
for (const version of verified) {
  if (!satisfies(version, range).ok) fails.push(`verified-current ${version} is NOT admitted by engines.dsh`)
  if (!declared.includes(version)) fails.push(`verified-current ${version} missing from dshReleases`)
}
if (verified.length !== 1) fails.push(`expected exactly one verified-current release, found ${verified.length}`)

if (process.argv.includes('--latest')) {
  try {
    const response = await fetch('https://registry.npmjs.org/@deepseek-ai%2Fdsh', {
      headers: { accept: 'application/vnd.npm.install-v1+json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`registry responded ${String(response.status)}`)
    const meta = await response.json()
    const tags = meta['dist-tags'] ?? {}
    for (const channel of ['latest', 'next']) {
      const version = tags[channel]
      if (typeof version !== 'string') continue
      const admitted = satisfies(version, range).ok
      console.log(`  npm ${channel} = ${version} -> ${admitted ? 'admitted' : 'rejected'}`)
      if (!admitted) fails.push(`newly published @deepseek-ai/dsh@${channel} ${version} is outside engines.dsh ${range}; verify and widen the range`)
    }
  } catch (error) {
    console.warn(`  (npm probe skipped: ${error instanceof Error ? error.message : String(error)})`)
  }
}

if (fails.length > 0) {
  console.error('dsh compatibility check: FAIL')
  for (const failure of fails) console.error(` - ${failure}`)
  process.exit(1)
}
console.log('dsh compatibility check: OK')
