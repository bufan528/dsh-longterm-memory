/**
 * Browser trust fence and HTTP payload helpers for the plugin RPC surface.
 *
 * @module dsh-longterm-memory/host/dsh/routes-security
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { ERROR_CODES } from '../../shared/protocol.js'
import { ServiceError } from '../core/service.js'

/** The desktop shell serves the GUI from this origin. */
export const SHELL_APP_ORIGIN = 'dsh-app://app'

export const MAX_BODY_BYTES = 8 * 1024 * 1024

/**
 * Admit the desktop shell origin (`dsh-app://<host>`) without hardcoding a
 * single host name so future shell renames keep working, while still refusing
 * credentials, paths, queries, or fragments.
 */
export function isShellAppOrigin(origin: string): boolean {
  if (origin === SHELL_APP_ORIGIN) return true
  try {
    const url = new URL(origin)
    if (url.protocol !== 'dsh-app:' || url.hostname.length === 0) return false
    if (url.username !== '' || url.password !== '') return false
    if (url.pathname !== '' && url.pathname !== '/') return false
    return url.search === '' && url.hash === ''
  } catch {
    return false
  }
}

export function isTrustedRequest(request: IncomingMessage, trustedHosts: readonly string[]): boolean {
  const host = header(request, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false

  if (header(request, 'sec-fetch-site') === 'cross-site') return false
  const origin = header(request, 'origin')
  // A non-browser client may omit Origin. A browser POST cannot use a different
  // authority: compare the full host (including port), not only hostname.
  if (origin === undefined) return true
  if (isShellAppOrigin(origin)) return true
  try {
    const originUrl = new URL(origin)
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
    if (originUrl.username !== '' || originUrl.password !== '') return false
    if (originUrl.pathname !== '/' || originUrl.search !== '' || originUrl.hash !== '') return false
    if (originUrl.host !== hostUrl.host) return false
    // The Host authority does not carry a scheme. Direct TLS is visible on the
    // socket; a plain local DSH web listener is http. Reverse-proxy TLS is not
    // accepted here unless the browser origin matches this direct connection.
    return originUrl.protocol === requestScheme(request) + ':'
  } catch {
    return false
  }
}

export function requestScheme(request: IncomingMessage): 'http' | 'https' {
  const socket = request.socket as { encrypted?: boolean } | undefined
  return socket?.encrypted === true ? 'https' : 'http'
}

export function isJsonContentType(value: string | undefined): boolean {
  if (value === undefined) return false
  return value.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
}

export function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined
}

export function parseAuthority(authority: string): URL | undefined {
  try {
    return new URL(`http://${authority}`)
  } catch {
    return undefined
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

export function isTrustedAuthority(hostUrl: URL, trustedHosts: readonly string[]): boolean {
  return trustedHosts.some((entry) => {
    const entryUrl = parseAuthority(entry)
    if (entryUrl === undefined) return false
    const entryPort = entryUrl.port
    return entryPort === '' ? entryUrl.hostname === hostUrl.hostname : entryUrl.host === hostUrl.host
  })
}

export function extractMethod(url: string, prefix: string): string | null {
  let pathname: string
  try {
    pathname = new URL(url, 'http://dsh.internal').pathname
  } catch {
    return null
  }
  if (!pathname.startsWith(`${prefix}/`)) return null
  const method = pathname.slice(prefix.length + 1)
  if (method.length === 0 || method.includes('/')) return null
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(method)) return null
  return method
}

export async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
    total += buffer.length
    if (total > MAX_BODY_BYTES) {
      throw new ServiceError(ERROR_CODES.invalid, `请求体过大（上限 ${String(MAX_BODY_BYTES)} 字节）。`)
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function writeJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

export function isRecord(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function requireString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== 'string') throw new ServiceError(ERROR_CODES.invalid, `字段 ${field} 必须是字符串。`)
  if (!allowEmpty && value.trim().length === 0) throw new ServiceError(ERROR_CODES.invalid, `字段 ${field} 不能为空。`)
  return value
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
