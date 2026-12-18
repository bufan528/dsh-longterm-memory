/**
 * Filesystem primitives for the vault.
 *
 * A host plugin is ordinary Node code, so the vault is owned with `node:fs`
 * directly. `ctx.fs` is deliberately not used: the shipped base bundle mounts
 * `dsh-fs-sandbox`, whose default policy is `workspace-write` rooted at
 * `process.cwd()`, so a memory vault in the user's home would be denied. The
 * atomic-replace and cross-process-lock algorithms below mirror
 * `@deepseek-ai/dsh-atomic-write` (the same package DSH presents to its own
 * tools) so behaviour matches the host's, without depending on that package
 * resolving from this plugin.
 *
 * @module dsh-longterm-memory/host/core/fsx
 */

import { constants } from 'node:fs'
import { access, mkdir, open, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { randomBytes, randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'

/** Error codes surfaced to the UI and asserted by tests. */
export const FS_CODES = {
  notFound: 'FS_NOT_FOUND',
  denied: 'FS_DENIED',
  invalidPath: 'FS_INVALID_PATH',
  invalidName: 'FS_INVALID_NAME',
  busy: 'FS_BUSY',
  io: 'FS_IO',
  outsideVault: 'FS_OUTSIDE_VAULT',
} as const

export type FsCode = (typeof FS_CODES)[keyof typeof FS_CODES]

export class FsError extends Error {
  readonly code: FsCode
  readonly path: string | undefined

  constructor(code: FsCode, message: string, path?: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'FsError'
    this.code = code
    this.path = path
  }
}

const WINDOWS_TRANSIENT_RENAME = new Set(['EACCES', 'EBUSY', 'EPERM'])
const RENAME_RETRY_INITIAL_MS = 20
const RENAME_RETRY_MAX_MS = 200
const RENAME_RETRY_LIMIT = 8

function isTransientRename(error: unknown): boolean {
  if (process.platform !== 'win32') return false
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && WINDOWS_TRANSIENT_RENAME.has(code)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

async function renameWithRetry(temp: string, target: string): Promise<void> {
  let wait = RENAME_RETRY_INITIAL_MS
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(temp, target)
      return
    } catch (error) {
      if (!isTransientRename(error) || attempt >= RENAME_RETRY_LIMIT) throw error
    }
    await delay(wait)
    wait = Math.min(wait * 2, RENAME_RETRY_MAX_MS)
  }
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target, constants.F_OK)
    return true
  } catch {
    return false
  }
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    const info = await stat(target)
    return info.isDirectory()
  } catch {
    return false
  }
}

/**
 * Replace `filename` with `content` in one observable step.
 *
 * The content is written to a random-suffix sibling opened with exclusive create
 * (so a symlink planted at the temp path is refused), then renamed over the
 * target. A reader therefore sees either the previous complete file or the new
 * complete file, never a partial one.
 */
export async function writeFileAtomic(
  filename: string,
  content: string | Uint8Array,
  options: { mode?: number; dirMode?: number } = {},
): Promise<void> {
  await mkdir(dirname(filename), { recursive: true, ...(options.dirMode === undefined ? {} : { mode: options.dirMode }) })
  const temp = `${filename}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(temp, content, { mode: options.mode ?? 0o644, flag: 'wx' })
    await renameWithRetry(temp, filename)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw wrapFsError(error, FS_CODES.io, 'atomic write failed', filename)
  }
}

export interface LockOptions {
  /** How long to wait for an existing lock before giving up. */
  waitMs?: number
  /** A lock whose recorded pid is gone is taken over after this long. */
  staleMs?: number
}

/**
 * Serialise a read-modify-write cycle on `filename` across processes.
 *
 * A `wx`-created `<file>.lock` sibling records the holder pid; a lock whose
 * holder no longer exists is taken over. Readers stay lock-free because the
 * commit is an atomic rename.
 */
export async function withFileLock<T>(filename: string, operation: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const waitMs = options.waitMs ?? 2000
  const staleMs = options.staleMs ?? 30_000
  const lockPath = `${filename}.lock`
  const deadline = Date.now() + waitMs
  let handle: Awaited<ReturnType<typeof open>> | undefined
  let wait = 25

  for (;;) {
    try {
      handle = await open(lockPath, 'wx')
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code !== 'EEXIST') {
        throw wrapFsError(error, FS_CODES.io, 'could not create the vault lock file', lockPath)
      }
      if (await isStaleLock(lockPath, staleMs)) {
        await rm(lockPath, { force: true }).catch(() => undefined)
        continue
      }
      if (Date.now() >= deadline) {
        throw new FsError(
          FS_CODES.busy,
          `another DSH process is writing ${filename}; the lock file ${lockPath} is still held`,
          lockPath,
        )
      }
      await delay(wait)
      wait = Math.min(wait * 2, 200)
      continue
    }
    // The lock file exists but is still empty for a moment; a write failure must not
    // leak the lock (otherwise every later writer waits for it to go stale).
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString(), nonce: randomUUID() }))
    } catch (error) {
      await handle.close().catch(() => undefined)
      await rm(lockPath, { force: true }).catch(() => undefined)
      throw wrapFsError(error, FS_CODES.io, 'could not write the vault lock file', lockPath)
    }
    break
  }

  try {
    return await operation()
  } finally {
    await handle?.close().catch(() => undefined)
    await rm(lockPath, { force: true }).catch(() => undefined)
  }
}

export async function isStaleLock(lockPath: string, staleMs: number): Promise<boolean> {
  let info
  try {
    info = await stat(lockPath)
  } catch {
    // Vanished between EEXIST and stat: `open(wx)` re-checks, so treat as free.
    return true
  }
  if (Date.now() - info.mtimeMs > staleMs) return true
  let raw: string
  try {
    raw = await readFile(lockPath, 'utf8')
  } catch {
    return true
  }
  try {
    const parsed = JSON.parse(raw) as { pid?: unknown }
    if (typeof parsed.pid !== 'number') {
      // A non-empty but malformed payload is only trusted to be stale after a grace
      // period; a freshly-created empty lock belongs to a live writer mid-open.
      return Date.now() - info.mtimeMs > 1000
    }
    return !isProcessAlive(parsed.pid)
  } catch {
    // The empty-file window between open('wx') and writeFile: not stale while recent.
    return Date.now() - info.mtimeMs > 1000
  }
}

function isProcessAlive(pid: number): boolean {
  if (pid === process.pid) return true
  try {
    // Signal 0 performs the permission/existence check without delivering a signal.
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === 'EPERM'
  }
}

export async function readTextIfExists(target: string): Promise<string | null> {
  try {
    return await readFile(target, 'utf8')
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return null
    throw wrapFsError(error, FS_CODES.io, 'could not read file', target)
  }
}

export async function statOrNull(target: string): Promise<{ size: number; mtimeMs: number; isDirectory: boolean } | null> {
  try {
    const info = await stat(target)
    return { size: info.size, mtimeMs: info.mtimeMs, isDirectory: info.isDirectory() }
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') return null
    throw wrapFsError(error, FS_CODES.io, 'could not stat path', target)
  }
}

/**
 * Windows hands out `EPERM` / `EBUSY` for a file that is *briefly* held by
 * another process — Defender, the search indexer, or Obsidian's own watcher.
 * These are transient: a short bounded retry turns a spurious failure into a
 * success without hiding a permanently locked file (it still throws at the end).
 */
const TRANSIENT_REMOVE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const REMOVE_RETRY_DELAYS_MS = [20, 40, 80, 160, 320] as const

export async function removeFile(target: string): Promise<void> {
  let lastError: unknown = null
  for (let attempt = 0; attempt <= REMOVE_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await unlink(target)
      return
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') return
      lastError = error
      const code = (error as { code?: unknown } | null)?.code
      if (typeof code !== 'string' || !TRANSIENT_REMOVE_CODES.has(code)) {
        throw wrapFsError(error, FS_CODES.io, 'could not remove file', target)
      }
      const delay = REMOVE_RETRY_DELAYS_MS[attempt]
      if (delay === undefined) break
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  throw wrapFsError(lastError, FS_CODES.io, 'could not remove file', target)
}

/** FNV-1a fingerprint used for cheap signatures (same algorithm as index checksums). */
function checksum(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Recursively list files under `root` whose name ends with one of `extensions`. */
export async function listFiles(root: string, extensions: readonly string[], options: { maxDepth?: number; skipDirs?: readonly string[] } = {}): Promise<string[]> {
  const maxDepth = options.maxDepth ?? 12
  const skip = new Set(options.skipDirs ?? ['.git', 'node_modules'])
  const out: string[] = []

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') return
      throw wrapFsError(error, FS_CODES.io, 'could not list directory', dir)
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const lower = entry.name.toLowerCase()
      if (extensions.some((extension) => lower.endsWith(extension))) out.push(full)
    }
  }

  await walk(root, 0)
  out.sort()
  return out
}

/**
 * Cheap directory-tree signature: names, sizes and directory mtimes.
 *
 * It intentionally does not hash Markdown contents. The persisted index keeps
 * per-file checksums for full syncs; this signature only decides whether a
 * startup scan can be skipped safely. Any added, removed, renamed or resized
 * file changes the signature, and directory mtime also catches content edits
 * whose byte length happens not to change on filesystems that expose it.
 */
export async function directorySignature(
  roots: readonly string[],
  extensions: readonly string[],
  options: { skipDirs?: readonly string[] } = {},
): Promise<{ signature: string; fileCount: number }> {
  const skip = new Set(options.skipDirs ?? ['.git', 'node_modules', '.obsidian', '.dsh-memory', 'Companion', 'Reminders'])
  // Keyed by lower-case absolute path so overlapping scan roots contribute one
  // row each. The final sort makes the fingerprint independent of root order or
  // filesystem enumeration order.
  const rows = new Map<string, string>()
  let fileCount = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'ENOENT') return
      throw wrapFsError(error, FS_CODES.io, 'could not stat directory', dir)
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      const key = full.toLowerCase()
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) continue
        const info = await stat(full).catch(() => null)
        rows.set('D\0' + key, 'D\0' + key + '\0' + String(info?.mtimeMs ?? 0))
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const lower = entry.name.toLowerCase()
      if (!extensions.some((extension) => lower.endsWith(extension))) continue
      const info = await stat(full).catch(() => null)
      if (!rows.has('F\0' + key)) {
        rows.set('F\0' + key, 'F\0' + key + '\0' + String(info?.size ?? 0) + '\0' + String(info?.mtimeMs ?? 0))
        fileCount += 1
      }
    }
  }
  for (const root of roots) await walk(root, 0)
  return { signature: checksum([...rows.values()].sort().join('\n')), fileCount }
}

/**
 * Join a vault-relative path onto the vault root, refusing escapes.
 *
 * Both `..` traversal and absolute inputs are rejected, as are Windows drive
 * letters and UNC prefixes, so no caller can address a file outside the vault.
 */
export function safeJoin(root: string, relativePath: string): string {
  if (isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath) || relativePath.startsWith('\\\\')) {
    throw new FsError(FS_CODES.invalidPath, `expected a vault-relative path, received an absolute one: ${relativePath}`, relativePath)
  }
  const normalizedRelative = normalize(relativePath).replace(/^([.][/\\])+/, '')
  const target = resolve(root, normalizedRelative)
  const rootResolved = resolve(root)
  const rel = relative(rootResolved, target)
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel)) {
    throw new FsError(FS_CODES.outsideVault, `path escapes the vault root: ${relativePath}`, target)
  }
  return target
}

/** Convert an absolute path inside `root` into the `/`-separated vault-relative form. */
export function toVaultRelative(root: string, absolute: string): string {
  const rel = relative(resolve(root), resolve(absolute))
  return rel.split(sep).join('/')
}

/**
 * Join a `/`-separated vault-relative path onto the vault root.
 *
 * Uses the host platform's path rules; never turn `/` into a literal backslash,
 * which on POSIX would create one file whose name contains `\` instead of a
 * directory entry (the root cause of the POSIX data-loss reports).
 */
export function vaultAbsolutePath(root: string, relativePath: string): string {
  return join(root, ...relativePath.split('/'))
}

/** Characters that are illegal in a Windows file name. */
const ILLEGAL_NAME = /[\\/:*?"<>|\u0000-\u001f]/

export function assertSafeFileName(name: string): void {
  if (name.length === 0 || name.length > 200 || ILLEGAL_NAME.test(name) || name === '.' || name === '..') {
    throw new FsError(FS_CODES.invalidName, `unsafe file name: ${JSON.stringify(name)}`, name)
  }
}

function wrapFsError(error: unknown, code: FsCode, message: string, path: string): FsError {
  if (error instanceof FsError) return error
  const nodeCode = (error as { code?: unknown } | null)?.code
  const mapped: FsCode =
    nodeCode === 'ENOENT'
      ? FS_CODES.notFound
      : nodeCode === 'EACCES' || nodeCode === 'EPERM'
        ? FS_CODES.denied
        : code
  const detail = error instanceof Error ? error.message : String(error)
  return new FsError(mapped, `${message}: ${detail}`, path, { cause: error })
}
