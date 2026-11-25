/**
 * Markdown / AGENTS.md import: turn external notes into reviewable candidates.
 *
 * This module is deliberately pure. It does not write to the vault, does not
 * call a model, and never promotes anything to active memory. Its output is a
 * preview the human can inspect before choosing the Inbox path.
 *
 * @module dsh-longterm-memory/shared/markdown-import
 */

import { scanSecrets } from '../host/core/engine.js'
import type { Confidence, MemoryType } from './types.js'

export interface MarkdownImportCandidate {
  key: string
  type: MemoryType
  title: string
  summary: string
  tags: string[]
  confidence: Confidence
  evidence: string
  source: string
  instruction: boolean
  reason: string
  project?: string
}

export interface MarkdownImportProblem {
  source: string
  reason: string
}

export interface MarkdownImportPreview {
  total: number
  valid: number
  invalid: number
  problems: MarkdownImportProblem[]
  candidates: MarkdownImportCandidate[]
}

export interface MarkdownImportInput {
  name: string
  content: string
  project?: string
  type?: MemoryType
}

const MAX_FILES = 40
const MAX_CANDIDATES = 120
const MAX_SOURCE_BYTES = 1_000_000
const MAX_SUMMARY = 4000
const MAX_TITLE = 120
const MAX_EVIDENCE = 1600

function cleanLine(value: string): string {
  return value.replace(/^\s*(?:[-*+]|\d+[.)])\s*/, '').replace(/\s+/g, ' ').trim()
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

function isInstructionSource(name: string): boolean {
  // Browser file inputs may report either a bare name or a full local path.
  const base = name.replace(/\\/g, '/').split('/').pop() ?? name
  return /^agents?\.md$/i.test(base) || /^claude\.md$/i.test(base) || /^instructions?\.md$/i.test(base)
}

function typeForHeading(heading: string, instruction: boolean): MemoryType {
  if (instruction) return /决策|decision|规则|convention/i.test(heading) ? 'decision' : 'knowledge'
  if (/偏好|preference|喜欢|习惯|风格/i.test(heading)) return 'preference'
  if (/项目|project|状态|进度|milestone/i.test(heading)) return 'project-state'
  if (/决策|decision|选择|取舍/i.test(heading)) return 'decision'
  if (/任务|todo|待办|next/i.test(heading)) return 'task'
  if (/经验|lesson|复盘|retro/i.test(heading)) return 'experience'
  if (/背景|profile|关于|who/i.test(heading)) return 'profile'
  return 'knowledge'
}

function normalizeTitle(value: string, fallback: string): string {
  const first = cleanLine(value).replace(/^#+\s*/, '').trim()
  if (first.length === 0) return fallback.slice(0, MAX_TITLE)
  return first.length > MAX_TITLE ? first.slice(0, MAX_TITLE - 1) + '…' : first
}

function splitMarkdown(content: string): { heading: string; lines: string[] }[] {
  const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const sections: { heading: string; lines: string[] }[] = []
  let heading = ''
  let bucket: string[] = []
  let inFence = false
  const flush = (): void => {
    if (bucket.some((line) => line.trim().length > 0)) sections.push({ heading, lines: [...bucket] })
    bucket = []
  }
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (headingMatch !== null) {
      flush()
      heading = headingMatch[2] ?? ''
      continue
    }
    bucket.push(line)
  }
  flush()
  return sections
}

function sectionItems(section: { heading: string; lines: string[] }): string[] {
  const items: string[] = []
  let paragraph: string[] = []
  const flush = (): void => {
    const text = cleanLine(paragraph.join(' '))
    if (text.length > 0) items.push(text)
    paragraph = []
  }
  for (const line of section.lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0) {
      flush()
      continue
    }
    if (/^(?:[-*+]|\d+[.)])\s+/.test(trimmed)) {
      flush()
      const item = cleanLine(trimmed)
      if (item.length >= 12) items.push(item)
      continue
    }
    paragraph.push(trimmed)
  }
  flush()
  return items
}

export function parseMarkdownImport(input: MarkdownImportInput): MarkdownImportPreview {
  const source = input.name.trim() || 'Markdown'
  const content = input.content.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const problems: MarkdownImportProblem[] = []
  if (content.trim().length === 0) {
    return { total: 0, valid: 0, invalid: 1, problems: [{ source, reason: '文件为空' }], candidates: [] }
  }
  if (new TextEncoder().encode(content).byteLength > MAX_SOURCE_BYTES) {
    return { total: 0, valid: 0, invalid: 1, problems: [{ source, reason: '文件超过 1 MB，请拆分后再导入' }], candidates: [] }
  }
  const instruction = isInstructionSource(source)
  const sections = splitMarkdown(content)
  const candidates: MarkdownImportCandidate[] = []
  const seen = new Set<string>()
  const seenSectionTitles = new Set<string>()
  for (const section of sections) {
    const baseType = input.type ?? typeForHeading(section.heading, instruction)
    const heading = cleanLine(section.heading).replace(/^#+\s*/, '').trim()
    for (const raw of sectionItems(section)) {
      if (candidates.length >= MAX_CANDIDATES) break
      const findings = scanSecrets(raw)
      const high = findings.find((finding) => finding.severity === 'high')
      if (high !== undefined) {
        problems.push({ source, reason: '含疑似机密（' + high.kind + '），已跳过' })
        continue
      }
      const summary = raw.slice(0, MAX_SUMMARY)
      // A heading is the section title; make repeated rows distinguishable by
      // appending the opening of their own text.
      const baseTitle = normalizeTitle(
        heading || raw,
        heading.length > 0 ? heading + ' · ' + summary.slice(0, 48) : summary,
      )
      const title = heading.length > 0 && seenSectionTitles.has(heading.toLowerCase())
        ? normalizeTitle(baseTitle + ' · ' + summary, summary)
        : baseTitle
      if (heading.length > 0) seenSectionTitles.add(heading.toLowerCase())
      const dedupeKey = (title + '\u0000' + summary).toLowerCase()
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      candidates.push({
        key: slug(source) + '-' + String(candidates.length + 1),
        type: instruction && (baseType === 'profile' || baseType === 'preference') ? 'decision' : baseType,
        title,
        summary,
        tags: [instruction ? 'agents-md' : 'markdown-import', baseType],
        confidence: instruction ? 'medium' : 'low',
        evidence: [
          '来源：' + source,
          instruction ? '来源类型：工作说明（不是用户事实，需确认适用性）' : '来源类型：Markdown 文件',
          '原文片段：' + raw.slice(0, MAX_EVIDENCE),
        ].join('\n'),
        source,
        instruction,
        reason: instruction
          ? '由 AGENTS.md/工作说明提炼；确认后才会成为项目知识'
          : '由 Markdown 文件提炼；需人工确认后才会成为记忆',
        ...(input.project?.trim() ? { project: input.project.trim().slice(0, 200) } : {}),
      })
    }
    if (candidates.length >= MAX_CANDIDATES) break
  }
  if (candidates.length === 0 && problems.length === 0) {
    problems.push({ source, reason: '未找到可提炼的段落或列表项' })
  }
  return {
    total: candidates.length + problems.length,
    valid: candidates.length,
    invalid: problems.length,
    problems,
    candidates,
  }
}

export function parseMarkdownImports(inputs: readonly MarkdownImportInput[]): MarkdownImportPreview {
  const candidates: MarkdownImportCandidate[] = []
  const problems: MarkdownImportProblem[] = []
  for (const input of inputs.slice(0, MAX_FILES)) {
    const parsed = parseMarkdownImport(input)
    for (const candidate of parsed.candidates) {
      if (candidates.some((existing) => existing.title === candidate.title && existing.summary === candidate.summary)) continue
      candidates.push(candidate)
    }
    problems.push(...parsed.problems)
    if (candidates.length >= MAX_CANDIDATES) break
  }
  return {
    total: candidates.length + problems.length,
    valid: candidates.length,
    invalid: problems.length,
    problems,
    candidates: candidates.slice(0, MAX_CANDIDATES),
  }
}

