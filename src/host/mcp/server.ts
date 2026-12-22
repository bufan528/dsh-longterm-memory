#!/usr/bin/env node
/**
 * Read-only MCP server for a DSH Memory Vault.
 *
 * Exposes search/read over stdio JSON-RPC. There are deliberately no write tools:
 * another agent can look up what you already chose to remember, but changes stay
 * behind the plugin's journal, Inbox and review gates.
 *
 * Usage: node lib/host/mcp/server.js --vault "<path to vault>"
 * or set DSH_MEMORY_VAULT.
 *
 * @module dsh-longterm-memory/host/mcp/server
 */

import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildIndex } from '../core/indexing.js'
import { readTextIfExists, vaultAbsolutePath } from '../core/fsx.js'
import { queryIndex } from '../../shared/search.js'
import type { MemoryIndex } from '../../shared/search.js'

export interface McpContext {
  vault: string
  getIndex(): Promise<MemoryIndex>
}

export interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: string | number | null
  result?: unknown
  error?: { code: number; message: string }
}

const TOOLS = [
  {
    name: 'search_memory',
    description: 'Search active memories in the local read-only memory vault. Returns ranked matches with ids, titles and summaries.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for' },
        limit: { type: 'number', description: 'Maximum results (1-20)' },
      },
      required: ['query'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_memory',
    description: 'Read one memory note (raw Markdown including frontmatter) by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_memories',
    description: 'List active memories in the vault, optionally filtered by type or tag.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string' },
        tag: { type: 'string' },
        limit: { type: 'number', description: 'Maximum results (1-50)' },
      },
    },
    annotations: { readOnlyHint: true },
  },
]

export function createMcpContext(vault: string): McpContext {
  let cached: { index: MemoryIndex; at: number } | null = null
  return {
    vault,
    async getIndex() {
      if (cached !== null && Date.now() - cached.at < 2_000) return cached.index
      const built = await buildIndex(vault)
      cached = { index: built.index, at: Date.now() }
      return built.index
    },
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

function textResult(text: string, isError = false): { content: { type: 'text'; text: string }[]; isError?: boolean } {
  return isError ? { content: [{ type: 'text', text }], isError: true } : { content: [{ type: 'text', text }] }
}

async function callTool(name: string, argsValue: unknown, ctx: McpContext): Promise<unknown> {
  const args = asRecord(argsValue)
  const index = await ctx.getIndex()
  const now = new Date().toISOString()
  if (name === 'search_memory') {
    const query = typeof args['query'] === 'string' ? args['query'].trim() : ''
    if (query.length === 0) return textResult('query must be a non-empty string', true)
    const limit = clampInt(args['limit'], 8, 1, 20)
    const hits = queryIndex(index, {
      text: query,
      limit,
      filters: { statuses: ['active'], validAt: now, includeExpired: false },
    })
    const rows = hits.map((hit) => ({
      id: hit.record.id,
      title: hit.record.title,
      type: hit.record.type,
      tags: hit.record.tags,
      summary: hit.record.preview,
      updatedAt: hit.record.updatedAt,
      reasons: hit.reasons,
    }))
    return textResult(JSON.stringify({ count: rows.length, results: rows }, null, 2))
  }
  if (name === 'get_memory') {
    const id = typeof args['id'] === 'string' ? args['id'].trim() : ''
    if (id.length === 0) return textResult('id must be a non-empty string', true)
    const record = index.records.get(id)
    if (record === undefined) return textResult(`No memory with id ${id}`, true)
    const content = await readTextIfExists(vaultAbsolutePath(ctx.vault, record.path))
    if (content === null) return textResult(`Memory file for ${id} is missing on disk`, true)
    return textResult(JSON.stringify({ id: record.id, path: record.path, content }, null, 2))
  }
  if (name === 'list_memories') {
    const limit = clampInt(args['limit'], 20, 1, 50)
    const type = typeof args['type'] === 'string' && args['type'].length > 0 ? args['type'] : undefined
    const tag = typeof args['tag'] === 'string' && args['tag'].length > 0 ? args['tag'] : undefined
    const hits = queryIndex(index, {
      limit,
      filters: {
        statuses: ['active'],
        validAt: now,
        includeExpired: false,
        ...(type === undefined ? {} : { types: [type] }),
        ...(tag === undefined ? {} : { tags: [tag] }),
      },
    })
    const rows = hits.map((hit) => ({
      id: hit.record.id,
      title: hit.record.title,
      type: hit.record.type,
      tags: hit.record.tags,
      summary: hit.record.preview,
      updatedAt: hit.record.updatedAt,
    }))
    return textResult(JSON.stringify({ count: rows.length, results: rows }, null, 2))
  }
  return textResult(`Unknown tool: ${name}`, true)
}

/** Pure request handler, exported so tests can drive the protocol without stdio. */
export async function handleMcpRequest(request: JsonRpcRequest, ctx: McpContext): Promise<JsonRpcResponse | null> {
  const id = request.id ?? null
  const method = typeof request.method === 'string' ? request.method : ''
  if (id === null && method.startsWith('notifications/')) return null
  const params = asRecord(request.params)
  try {
    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0', id,
          result: {
            protocolVersion: typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'dsh-memory-vault-mcp', version: '0.5.1' },
          },
        }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
      case 'tools/call': {
        const name = typeof params['name'] === 'string' ? params['name'] : ''
        if (!TOOLS.some((tool) => tool.name === name)) {
          return { jsonrpc: '2.0', id, result: textResult(`Unknown tool: ${name}`, true) }
        }
        const result = await callTool(name, params['arguments'], ctx)
        return { jsonrpc: '2.0', id, result }
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
    }
  } catch (error) {
    return { jsonrpc: '2.0', id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } }
  }
}

export function startMcpServer(vault: string): void {
  const ctx = createMcpContext(resolve(vault))
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (trimmed.length === 0) return
    void (async () => {
      let parsed: JsonRpcRequest
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`)
        return
      }
      const response = await handleMcpRequest(parsed, ctx)
      if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`)
    })()
  })
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const vault = argValue('--vault') ?? process.env['DSH_MEMORY_VAULT']
  if (vault === undefined || vault.trim().length === 0) {
    process.stderr.write('Usage: dsh-memory-vault-mcp --vault "<vault path>" (or set DSH_MEMORY_VAULT)\n')
    process.exit(2)
  } else {
    startMcpServer(vault)
  }
}
