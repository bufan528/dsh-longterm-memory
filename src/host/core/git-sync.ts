/**
 * Git-backed vault sync: local commit, fast-forward merge or conflict stop.
 *
 * Safety rules:
 * - never run a shell (`execFile`, fixed args);
 * - derived files (index, embeddings, quarantine) are not committed;
 * - before touching history, create a backup branch pointing at HEAD;
 * - a merge conflict aborts the merge instead of leaving markers in memory notes,
 *   reports the conflicted paths, and keeps the local commit + backup branch.
 *
 * @module dsh-longterm-memory/host/core/git-sync
 */

import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const GIT_TIMEOUT_MS = 30_000
const FALLBACK_IDENTITY = ['-c', 'user.name=DSH Memory Vault', '-c', 'user.email=dsh-memory-vault@localhost'] as const
const DERIVED_EXCLUDES = [
  ':(exclude).dsh-memory/index.json',
  ':(exclude).dsh-memory/embeddings.json',
  ':(exclude).dsh-memory/quarantine',
]

export interface GitSyncStatus {
  isRepo: boolean
  branch: string
  remotes: string[]
  remote: string
  dirty: boolean
  lastCommit: string | null
  lastCommitAt: string | null
  ahead: number | null
  behind: number | null
}

export interface GitSyncResult {
  ok: boolean
  status: 'synced' | 'local-only' | 'conflict' | 'error'
  initialized: boolean
  committed: boolean
  pulled: boolean
  pushed: boolean
  backupRef: string | null
  branch: string
  remote: string
  conflicted: string[]
  detail: string
}

async function git(cwd: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync('git', [...args], {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024,
  })
  return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') }
}

async function gitOrNull(cwd: string, args: readonly string[]): Promise<{ stdout: string; stderr: string } | null> {
  try {
    return await git(cwd, args)
  } catch {
    return null
  }
}

function errorDetail(error: unknown): string {
  if (error !== null && typeof error === 'object') {
    const record = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
    const stderr = typeof record.stderr === 'string' ? record.stderr.trim() : ''
    const stdout = typeof record.stdout === 'string' ? record.stdout.trim() : ''
    if (stderr.length > 0) return stderr.split('\n').slice(0, 4).join('\n')
    if (stdout.length > 0) return stdout.split('\n').slice(0, 4).join('\n')
    if (typeof record.message === 'string') return record.message
  }
  return String(error)
}

function samePath(a: string, b: string): boolean {
  const normalize = (value: string): string => {
    const resolved = resolve(value).replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return normalize(a) === normalize(b)
}

export async function gitSyncStatus(root: string, preferredRemote = 'origin'): Promise<GitSyncStatus> {
  const inside = await gitOrNull(root, ['rev-parse', '--is-inside-work-tree'])
  const topLevel = await gitOrNull(root, ['rev-parse', '--show-toplevel'])
  // A vault nested inside some unrelated parent repository is not its own repo;
  // committing there would write into the user's project history.
  if (inside === null || inside.stdout.trim() !== 'true' || topLevel === null || !samePath(topLevel.stdout.trim(), root)) {
    return {
      isRepo: false, branch: '', remotes: [], remote: '', dirty: false,
      lastCommit: null, lastCommitAt: null, ahead: null, behind: null,
    }
  }
  const branch = (await gitOrNull(root, ['rev-parse', '--abbrev-ref', 'HEAD']))?.stdout.trim() ?? ''
  const remotes = ((await gitOrNull(root, ['remote']))?.stdout ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  const remote = remotes.includes(preferredRemote) ? preferredRemote : (remotes[0] ?? '')
  const dirty = ((await gitOrNull(root, ['status', '--porcelain']))?.stdout ?? '').trim().length > 0
  const lastCommit = (await gitOrNull(root, ['rev-parse', 'HEAD']))?.stdout.trim() ?? ''
  const lastCommitAt = (await gitOrNull(root, ['log', '-1', '--format=%cI']))?.stdout.trim() ?? ''
  let ahead: number | null = null
  let behind: number | null = null
  if (remote.length > 0 && branch.length > 0) {
    const counts = await gitOrNull(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])
    if (counts !== null) {
      const [aheadRaw, behindRaw] = counts.stdout.trim().split(/\s+/)
      if (aheadRaw !== undefined && behindRaw !== undefined) {
        ahead = Number(aheadRaw)
        behind = Number(behindRaw)
      }
    }
  }
  return {
    isRepo: true,
    branch,
    remotes,
    remote,
    dirty,
    lastCommit: lastCommit.length > 0 ? lastCommit : null,
    lastCommitAt: lastCommitAt.length > 0 ? lastCommitAt : null,
    ahead,
    behind,
  }
}

async function commitAll(root: string, message: string): Promise<boolean> {
  await git(root, ['add', '-A', '--', '.', ...DERIVED_EXCLUDES])
  const staged = (await git(root, ['diff', '--cached', '--name-only'])).stdout.trim()
  if (staged.length === 0) return false
  try {
    await git(root, ['commit', '-m', message])
  } catch {
    // A machine without a global git identity still deserves a local commit.
    await git(root, [...FALLBACK_IDENTITY, 'commit', '-m', message])
  }
  return true
}

export async function gitSync(
  root: string,
  options: { remote?: string; branch?: string; message?: string } = {},
): Promise<GitSyncResult> {
  const status = await gitSyncStatus(root, options.remote ?? 'origin')
  const initialized = !status.isRepo
  if (initialized) {
    try {
      await git(root, ['init'])
    } catch (error) {
      return {
        ok: false, status: 'error', initialized: false, committed: false, pulled: false, pushed: false,
        backupRef: null, branch: '', remote: '', conflicted: [], detail: errorDetail(error),
      }
    }
  }

  const result: GitSyncResult = {
    ok: true, status: 'local-only', initialized, committed: false, pulled: false, pushed: false,
    backupRef: null, branch: status.branch, remote: options.remote ?? status.remote, conflicted: [], detail: '',
  }

  try {
    const head = await gitOrNull(root, ['rev-parse', '--verify', 'HEAD'])
    if (head !== null) {
      const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
      const backup = `dsh-sync-backup-${stamp}`
      const exists = await gitOrNull(root, ['rev-parse', '--verify', `refs/heads/${backup}`])
      const ref = exists === null ? backup : `${backup}-${Math.random().toString(36).slice(2, 6)}`
      await git(root, ['branch', ref, 'HEAD'])
      result.backupRef = ref
    }

    result.committed = await commitAll(root, options.message ?? `chore(vault): sync ${new Date().toISOString()}`)

    const current = await gitSyncStatus(root, result.remote)
    result.branch = options.branch ?? current.branch
    const remote = options.remote ?? current.remote
    result.remote = remote
    if (remote.length === 0 || !current.remotes.includes(remote)) {
      result.status = 'local-only'
      result.detail = result.committed ? '已在本地提交；未配置远程仓库。' : '没有需要提交的改动；未配置远程仓库。'
      return result
    }
    if (result.branch.length === 0 || result.branch === 'HEAD') {
      result.branch = 'main'
      await git(root, ['branch', '-M', result.branch])
    }

    // Fetch the remote branch into FETCH_HEAD. A missing branch is a first push.
    let remoteHasBranch = true
    try {
      await git(root, ['fetch', remote, result.branch])
    } catch {
      remoteHasBranch = false
    }

    if (remoteHasBranch) {
      try {
        // Runners and fresh machines often have no global git identity; merge needs one
        // before it can even report a content conflict (and commit a clean merge).
        await git(root, [...FALLBACK_IDENTITY, 'merge', '--no-edit', '--allow-unrelated-histories', 'FETCH_HEAD'])
        result.pulled = true
      } catch (mergeError) {
        const conflicted = (await gitOrNull(root, ['diff', '--name-only', '--diff-filter=U']))?.stdout
          .split('\n').map((line) => line.trim()).filter(Boolean) ?? []
        const mergeInProgress = (await gitOrNull(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])) !== null
        await gitOrNull(root, ['merge', '--abort'])
        result.ok = false
        result.conflicted = conflicted
        if (conflicted.length === 0 && !mergeInProgress) {
          result.status = 'error'
          result.detail = `合并失败：${errorDetail(mergeError)}`
          return result
        }
        result.status = 'conflict'
        result.detail = `合并冲突，已中止合并并保留本地提交与备份分支（${result.backupRef ?? '无'}）；冲突文件：${conflicted.join(', ') || errorDetail(mergeError)}`
        return result
      }
    }

    try {
      await git(root, ['push', remote, `HEAD:refs/heads/${result.branch}`])
      result.pushed = true
      result.status = 'synced'
      result.detail = result.pulled ? '已提交、合并并推送。' : '已提交并推送。'
    } catch (pushError) {
      result.ok = false
      result.status = 'error'
      result.detail = `本地已提交，但推送失败：${errorDetail(pushError)}`
    }
    return result
  } catch (error) {
    result.ok = false
    result.status = 'error'
    result.detail = errorDetail(error)
    return result
  }
}
