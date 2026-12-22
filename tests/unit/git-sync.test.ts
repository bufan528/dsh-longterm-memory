/**
 * Git sync: local commit, push, and conflict stop without touching notes.
 *
 * @module tests/unit/git-sync.test
 */

import { execFile } from 'node:child_process'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, makeTempRoot } from '../helpers.js'
import { gitSync, gitSyncStatus } from '../../src/host/core/git-sync.js'

const execFileAsync = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => cleanup(root)))
})

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    windowsHide: true,
  })
  return String(result.stdout ?? '').trim()
}

async function setup(): Promise<{ root: string; vault: string; remote: string }> {
  const root = await makeTempRoot('git-sync')
  roots.push(root)
  const vault = join(root, 'vault')
  const remote = join(root, 'remote.git')
  await mkdir(vault, { recursive: true })
  await writeFile(join(vault, 'note.md'), 'line one\nline two\n', 'utf8')
  await execFileAsync('git', ['init', '--bare', '-b', 'main', remote], { windowsHide: true })
  await git(vault, ['init', '-b', 'main'])
  await git(vault, ['remote', 'add', 'origin', remote])
  return { root, vault, remote }
}

describe('git sync', () => {
  it('reports a plain directory as not a repository', async () => {
    const root = await makeTempRoot('git-plain')
    roots.push(root)
    const status = await gitSyncStatus(root)
    expect(status.isRepo).toBe(false)
    expect(status.remote).toBe('')
  })

  it('commits, pushes and is a no-op when nothing changed', async () => {
    const { vault, remote } = await setup()
    const first = await gitSync(vault, { remote: 'origin' })
    expect(first.ok).toBe(true)
    expect(first.status).toBe('synced')
    expect(first.committed).toBe(true)
    expect(first.pushed).toBe(true)
    expect(first.branch).toBe('main')
    const remoteHead = await git(remote, ['rev-parse', '--verify', 'refs/heads/main'])
    expect(remoteHead).toMatch(/^[0-9a-f]{40}$/)

    const second = await gitSync(vault, { remote: 'origin' })
    expect(second.ok).toBe(true)
    expect(second.committed).toBe(false)
    expect(second.status).toBe('synced')
    expect(second.backupRef).not.toBeNull()
  })

  it('works local-only when no remote is configured', async () => {
    const root = await makeTempRoot('git-local')
    roots.push(root)
    const vault = join(root, 'vault')
    await mkdir(vault, { recursive: true })
    await writeFile(join(vault, 'note.md'), 'hello\n', 'utf8')
    const result = await gitSync(vault)
    expect(result.ok).toBe(true)
    expect(result.initialized).toBe(true)
    expect(result.committed).toBe(true)
    expect(result.status).toBe('local-only')
    expect(result.pushed).toBe(false)
    const status = await gitSyncStatus(vault)
    expect(status.isRepo).toBe(true)
    expect(status.dirty).toBe(false)
  })

  it('aborts on merge conflict, keeps local note and a backup branch', async () => {
    const { root, vault, remote } = await setup()
    await gitSync(vault, { remote: 'origin' })

    const other = join(root, 'other')
    await execFileAsync('git', ['clone', remote, other], { windowsHide: true })
    await git(other, ['checkout', 'main'])
    await writeFile(join(other, 'note.md'), 'remote change\n', 'utf8')
    await git(other, ['add', '-A'])
    await git(other, ['commit', '-m', 'remote edit'])
    await git(other, ['push', 'origin', 'main'])

    await writeFile(join(vault, 'note.md'), 'local change\n', 'utf8')
    const result = await gitSync(vault, { remote: 'origin' })
    expect(result.ok).toBe(false)
    expect(result.status).toBe('conflict')
    expect(result.committed).toBe(true)
    expect(result.conflicted).toContain('note.md')
    expect(result.backupRef).not.toBeNull()
    expect((await readFile(join(vault, 'note.md'), 'utf8')).replace(/\r\n/g, '\n')).toBe('local change\n')
    const status = await gitSyncStatus(vault)
    expect(status.dirty).toBe(false)
  })
})
