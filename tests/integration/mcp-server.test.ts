/**
 * Read-only MCP server: stdio protocol handlers over a real vault.
 *
 * @module tests/integration/mcp-server.test.ts
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { cleanup, makeTempRoot } from '../helpers.js'
import { MemoryService } from '../../src/host/core/service.js'
import { createMcpContext, handleMcpRequest } from '../../src/host/mcp/server.js'
import type { VaultDiscovery } from '../../src/shared/types.js'

let root: string
let vault: string
let service: MemoryService

function discoveryFor(path: string): VaultDiscovery {
  return {
    environment: 'desktop',
    filesystem: true,
    obsidian: { detected: false, configPath: null, vaults: [] },
    current: null,
    candidates: [path],
    needsChoice: false,
    rationale: 'test',
    warnings: [],
  }
}

beforeEach(async () => {
  root = await makeTempRoot('mcp')
  vault = join(root, 'DSH Memory')
  service = new MemoryService({ configuredVaultPath: vault, discoveryProvider: async () => discoveryFor(vault) })
  await service.initialize(vault)
})

afterEach(async () => {
  await cleanup(root)
})

describe('read-only MCP server', () => {
  it('lists only read-only tools and searches real memories', async () => {
    const saved = await service.save({
      type: 'knowledge',
      title: '发布前跑全量检查',
      summary: '每次发布前运行 npm run check。',
      tags: ['发布'],
      confidence: 'high',
      importance: 70,
    })
    const ctx = createMcpContext(vault)

    const init = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, ctx)
    expect(init?.result).toMatchObject({ serverInfo: { name: 'dsh-memory-vault-mcp' } })

    const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx)
    const tools = (listed?.result as { tools: { name: string }[] }).tools
    expect(tools.map((tool) => tool.name).sort()).toEqual(['get_memory', 'list_memories', 'search_memory'])
    expect(tools.some((tool) => /save|write|delete|forget/i.test(tool.name))).toBe(false)

    const search = await handleMcpRequest({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'search_memory', arguments: { query: '发布前检查' } },
    }, ctx)
    const searchText = (search?.result as { content: { text: string }[] }).content[0]?.text ?? ''
    expect(searchText).toContain(saved.id)
    expect(searchText).toContain('发布前跑全量检查')

    const got = await handleMcpRequest({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'get_memory', arguments: { id: saved.id } },
    }, ctx)
    const gotText = (got?.result as { content: { text: string }[] }).content[0]?.text ?? ''
    expect(gotText).toContain('发布前跑全量检查')

    const missing = await handleMcpRequest({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'get_memory', arguments: { id: 'nope' } },
    }, ctx)
    expect((missing?.result as { isError?: boolean }).isError).toBe(true)
  })

  it('answers unknown methods and notifications correctly', async () => {
    const ctx = createMcpContext(vault)
    expect(await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx)).toBeNull()
    const unknown = await handleMcpRequest({ jsonrpc: '2.0', id: 9, method: 'nope' }, ctx)
    expect(unknown?.error?.code).toBe(-32601)
  })
})
