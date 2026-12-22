/**
 * Deterministic layout constants, types, and force-directed placement for the
 * Memory Graph workbench.
 *
 * @module dsh-longterm-memory/client/views/links/layout
 */

import { LINK_RENDER_LIMIT } from '../../../shared/links.js'
import type { DerivedTagEdge, LinkGraphEdge, LinkGraphNode } from '../../../shared/links.js'
/** The canvas refuses to draw more than this many nodes at once. */
export const MAX_LAYOUT_NODES = LINK_RENDER_LIMIT

/** Composition insets, exported so layout tests can assert the same band. */
export const LAYOUT_INSETS = { top: 84, bottom: 68, side: 60 } as const

export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
export const ITERATIONS = 200
export const MIN_ZOOM = 0.35
export const MAX_ZOOM = 3.2
export const TOP_PAD = LAYOUT_INSETS.top
export const BOTTOM_PAD = LAYOUT_INSETS.bottom
export const SIDE_PAD = LAYOUT_INSETS.side
export const TIME_WINDOWS = [
  { key: 'timeAll', days: 0 },
  { key: 'time30', days: 30 },
  { key: 'time90', days: 90 },
  { key: 'time365', days: 365 },
] as const

export type TimeKey = (typeof TIME_WINDOWS)[number]['key']
export type Scope = 'global' | 'local'
export type Depth = 1 | 2 | 3
export type ViewCommandKind = 'fit' | 'center' | 'reset' | 'zoomIn' | 'zoomOut'

export interface ViewCommand {
  kind: ViewCommandKind
  seq: number
}

export interface LayoutInput {
  nodes: readonly LinkGraphNode[]
  edges: readonly LinkGraphEdge[]
  derivedEdges?: readonly DerivedTagEdge[]
  width: number
  height: number
  /** Only set in local scope: the node pinned to the centre. */
  focusId: string | null
}

export interface PlacedNode {
  id: string
  x: number
  y: number
  r: number
  /** False when the label should be suppressed above the density budget. */
  label: boolean
}

export interface PlacedEdge {
  key: string
  source: string
  target: string
  path: string
  auto: boolean
  derived: boolean
}

export interface LayoutResult {
  nodes: PlacedNode[]
  edges: PlacedEdge[]
  /** Nodes dropped because of {@link MAX_LAYOUT_NODES}. */
  hidden: number
  width: number
  height: number
}

/* ================================================================= layout === */

/**
 * Place the visible graph.
 *
 * Deterministic: the same nodes always land in the same pixels. That matters
 * more than it sounds — a layout that jitters on every filter change makes the
 * picture unreadable, and a layout that is random makes "I saw it over there"
 * useless.
 */
export function computeLayout(input: LayoutInput): LayoutResult {
  const width = Math.max(240, input.width)
  const height = Math.max(220, input.height)
  const ordered = [...input.nodes].sort(
    (a, b) => degreeOf(b) - degreeOf(a) || a.id.localeCompare(b.id),
  )
  let kept = ordered.slice(0, MAX_LAYOUT_NODES)
  const focusId = input.focusId
  if (focusId !== null && !kept.some((node) => node.id === focusId)) {
    const focusNode = ordered.find((node) => node.id === focusId)
    if (focusNode !== undefined) {
      kept = [focusNode, ...ordered.filter((node) => node.id !== focusId).slice(0, MAX_LAYOUT_NODES - 1)]
    }
  }
  const hidden = Math.max(0, input.nodes.length - kept.length)
  if (kept.length === 0) return { nodes: [], edges: [], hidden: 0, width, height }

  const usableW = Math.max(80, width - SIDE_PAD * 2)
  const usableH = Math.max(80, height - TOP_PAD - BOTTOM_PAD)
  const cx = width / 2
  const cy = TOP_PAD + usableH / 2
  const count = kept.length
  const spread = Math.min(usableW, usableH) * 0.42
  const positions = new Map<string, { x: number; y: number }>()

  kept.forEach((node, index) => {
    if (node.id === focusId) {
      positions.set(node.id, { x: cx, y: cy })
      return
    }
    const angle = hashAngle(node.id) + index * GOLDEN_ANGLE
    const radius = spread * Math.sqrt((index + 0.7) / count)
    positions.set(node.id, { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius })
  })

  const keptIds = new Set(kept.map((node) => node.id))
  const springs: { source: string; target: string; weight: number }[] = []
  for (const edge of input.edges) {
    if (!keptIds.has(edge.source) || !keptIds.has(edge.target)) continue
    springs.push({ source: edge.source, target: edge.target, weight: edge.auto ? 0.05 : 0.07 })
  }
  for (const edge of input.derivedEdges ?? []) {
    if (!keptIds.has(edge.source) || !keptIds.has(edge.target)) continue
    springs.push({ source: edge.source, target: edge.target, weight: 0.018 })
  }

  const iterations = count <= 120 ? ITERATIONS : count <= 240 ? 120 : 80
  const area = usableW * usableH
  const k = Math.sqrt(area / Math.max(1, count)) * 0.74

  for (let step = 0; step < iterations; step += 1) {
    const temperature = (1 - step / iterations) * Math.min(usableW, usableH) * 0.09
    const disp = new Map<string, { x: number; y: number }>()
    for (const node of kept) disp.set(node.id, { x: 0, y: 0 })

    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        const a = kept[i]
        const b = kept[j]
        if (a === undefined || b === undefined) continue
        const pa = positions.get(a.id)
        const pb = positions.get(b.id)
        if (pa === undefined || pb === undefined) continue
        let dx = pa.x - pb.x
        let dy = pa.y - pb.y
        let distance = Math.hypot(dx, dy)
        if (distance < 0.01) {
          dx = 0.11 * (i - j + 0.5)
          dy = 0.13
          distance = Math.hypot(dx, dy)
        }
        const force = (k * k) / distance
        const ux = dx / distance
        const uy = dy / distance
        push(disp, a.id, ux * force, uy * force)
        push(disp, b.id, -ux * force, -uy * force)
      }
    }

    for (const spring of springs) {
      const pa = positions.get(spring.source)
      const pb = positions.get(spring.target)
      if (pa === undefined || pb === undefined) continue
      const dx = pa.x - pb.x
      const dy = pa.y - pb.y
      const distance = Math.max(0.01, Math.hypot(dx, dy))
      const force = ((distance * distance) / k) * spring.weight
      const ux = dx / distance
      const uy = dy / distance
      push(disp, spring.source, -ux * force, -uy * force)
      push(disp, spring.target, ux * force, uy * force)
    }

    for (const node of kept) {
      if (node.id === focusId) continue
      const point = positions.get(node.id)
      if (point === undefined) continue
      push(disp, node.id, (cx - point.x) * 0.014, (cy - point.y) * 0.014)
    }

    for (const node of kept) {
      if (node.id === focusId) continue
      const point = positions.get(node.id)
      const delta = disp.get(node.id)
      if (point === undefined || delta === undefined) continue
      const length = Math.hypot(delta.x, delta.y)
      if (length < 0.0001) continue
      const travel = Math.min(length, temperature)
      point.x = Math.min(width - SIDE_PAD, Math.max(SIDE_PAD, point.x + (delta.x / length) * travel))
      point.y = Math.min(height - BOTTOM_PAD, Math.max(TOP_PAD, point.y + (delta.y / length) * travel))
    }
  }

  fitPositions(
    kept.map((node) => node.id),
    positions,
    { width, height, usableW, usableH, cx, cy, focusId },
  )
  relax(kept, positions, focusId)
  for (const node of kept) {
    const point = positions.get(node.id)
    if (point === undefined) continue
    point.x = Math.min(width - SIDE_PAD, Math.max(SIDE_PAD, point.x))
    point.y = Math.min(height - BOTTOM_PAD, Math.max(TOP_PAD, point.y))
  }

  const placedNodes: PlacedNode[] = kept.map((node, index) => {
    const point = positions.get(node.id) ?? { x: cx, y: cy }
    return {
      id: node.id,
      x: point.x,
      y: point.y,
      r: radiusOf(node, node.id === focusId),
      label: count <= 24 || index < 18,
    }
  })
  const placedById = new Map<string, PlacedNode>()
  for (const placed of placedNodes) placedById.set(placed.id, placed)

  const placedEdges: PlacedEdge[] = []
  const seen = new Set<string>()
  const addEdge = (edge: { source: string; target: string; auto: boolean }, derived: boolean): void => {
    const key = `${edge.source}->${edge.target}:${derived ? 'd' : edge.auto ? 'a' : 'm'}`
    if (seen.has(key)) return
    seen.add(key)
    const from = placedById.get(edge.source)
    const to = placedById.get(edge.target)
    if (from === undefined || to === undefined) return
    placedEdges.push({
      key,
      source: edge.source,
      target: edge.target,
      path: edgePath(from, to, edge.source < edge.target ? 1 : -1, derived),
      auto: edge.auto,
      derived,
    })
  }
  for (const edge of input.edges) {
    if (!keptIds.has(edge.source) || !keptIds.has(edge.target)) continue
    addEdge(edge, false)
  }
  for (const edge of input.derivedEdges ?? []) {
    if (!keptIds.has(edge.source) || !keptIds.has(edge.target)) continue
    addEdge({ source: edge.source, target: edge.target, auto: false }, true)
  }

  return { nodes: placedNodes, edges: placedEdges, hidden, width, height }
}

function fitPositions(
  ids: readonly string[],
  positions: Map<string, { x: number; y: number }>,
  context: { width: number; height: number; usableW: number; usableH: number; cx: number; cy: number; focusId: string | null },
): void {
  if (ids.length <= 1) {
    const only = ids[0]
    if (only !== undefined) positions.set(only, { x: context.cx, y: context.cy })
    return
  }
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const id of ids) {
    const point = positions.get(id)
    if (point === undefined) continue
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const scale = Math.min(context.usableW / spanX, context.usableH / spanY, 1.45)
  const anchor = context.focusId === null ? null : positions.get(context.focusId)
  const originX = anchor?.x ?? (minX + maxX) / 2
  const originY = anchor?.y ?? (minY + maxY) / 2
  for (const id of ids) {
    const point = positions.get(id)
    if (point === undefined) continue
    point.x = context.cx + (point.x - originX) * scale
    point.y = context.cy + (point.y - originY) * scale
    point.x = Math.min(context.width - SIDE_PAD, Math.max(SIDE_PAD, point.x))
    point.y = Math.min(context.height - BOTTOM_PAD, Math.max(TOP_PAD, point.y))
  }
}

/** A short relaxation pass so node cores never overlap, even in a dense cluster. */
function relax(
  nodes: readonly LinkGraphNode[],
  positions: Map<string, { x: number; y: number }>,
  focusId: string | null,
): void {
  const placed = nodes.map((node) => ({
    id: node.id,
    r: radiusOf(node, node.id === focusId),
  }))
  for (let pass = 0; pass < 18; pass += 1) {
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i]
        const b = placed[j]
        if (a === undefined || b === undefined) continue
        const pa = positions.get(a.id)
        const pb = positions.get(b.id)
        if (pa === undefined || pb === undefined) continue
        const min = a.r + b.r + 8
        let dx = pb.x - pa.x
        let dy = pb.y - pa.y
        let distance = Math.hypot(dx, dy)
        if (distance >= min) continue
        if (distance < 0.01) {
          dx = 0.2 * (i - j + 0.5)
          dy = 0.2
          distance = Math.hypot(dx, dy)
        }
        const shift = (min - distance) / 2
        const ux = dx / distance
        const uy = dy / distance
        if (a.id !== focusId) {
          pa.x -= ux * shift
          pa.y -= uy * shift
        }
        if (b.id !== focusId) {
          pb.x += ux * shift
          pb.y += uy * shift
        }
      }
    }
  }
}

/** A quadratic between two node boundaries; reciprocal links bend opposite ways. */
function edgePath(from: PlacedNode, to: PlacedNode, sign: number, derived: boolean): string {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.max(1, Math.hypot(dx, dy))
  const ux = dx / distance
  const uy = dy / distance
  const startX = from.x + ux * (from.r + 2)
  const startY = from.y + uy * (from.r + 2)
  const endX = to.x - ux * (to.r + 4)
  const endY = to.y - uy * (to.r + 4)
  if (derived) return `M${round(startX)} ${round(startY)} L${round(endX)} ${round(endY)}`
  const bend = Math.min(34, distance * 0.13) * sign
  const midX = (startX + endX) / 2 - uy * bend
  const midY = (startY + endY) / 2 + ux * bend
  return `M${round(startX)} ${round(startY)} Q${round(midX)} ${round(midY)} ${round(endX)} ${round(endY)}`
}

/** Convex hull with a soft margin, or null when the cluster is too small. */
export function hullPath(points: readonly { x: number; y: number }[]): string | null {
  if (points.length < 3) return null
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: { x: number; y: number }[] = []
  for (const point of sorted) {
    while (lower.length >= 2) {
      const a = lower[lower.length - 2]
      const b = lower[lower.length - 1]
      if (a === undefined || b === undefined || cross(a, b, point) > 0) break
      lower.pop()
    }
    lower.push(point)
  }
  const upper: { x: number; y: number }[] = []
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const point = sorted[index]
    if (point === undefined) continue
    while (upper.length >= 2) {
      const a = upper[upper.length - 2]
      const b = upper[upper.length - 1]
      if (a === undefined || b === undefined || cross(a, b, point) > 0) break
      upper.pop()
    }
    upper.push(point)
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1))
  if (hull.length < 3) return null
  const centroid = hull.reduce((acc, point) => ({ x: acc.x + point.x / hull.length, y: acc.y + point.y / hull.length }), { x: 0, y: 0 })
  const margin = hull.map((point) => {
    const dx = point.x - centroid.x
    const dy = point.y - centroid.y
    const length = Math.max(0.01, Math.hypot(dx, dy))
    return { x: point.x + (dx / length) * 16, y: point.y + (dy / length) * 16 }
  })
  const first = margin[0]
  if (first === undefined) return null
  return `M${round(first.x)} ${round(first.y)}${margin
    .slice(1)
    .map((point) => ` L${round(point.x)} ${round(point.y)}`)
    .join('')} Z`
}

function push(map: Map<string, { x: number; y: number }>, id: string, x: number, y: number): void {
  const entry = map.get(id)
  if (entry === undefined) return
  entry.x += x
  entry.y += y
}

export function isPlaced(value: PlacedNode | undefined): value is PlacedNode {
  return value !== undefined
}

function radiusOf(node: LinkGraphNode, focus: boolean): number {
  const base = 6 + Math.sqrt(node.inDegree + node.outDegree) * 2.2
  return Math.min(19, base) + (focus ? 3 : 0)
}

export function degreeOf(node: LinkGraphNode): number {
  return node.inDegree + node.outDegree
}

export function toneOfType(type: string): string {
  if (type === 'profile' || type === 'preference') return 'blue'
  if (type === 'project' || type === 'project-state') return 'green'
  if (type === 'decision') return 'amber'
  if (type === 'task') return 'orange'
  if (type === 'knowledge') return 'teal'
  if (type === 'experience') return 'violet'
  return 'muted'
}

export function matchesNode(node: LinkGraphNode, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return false
  return node.title.toLowerCase().includes(needle) || node.tags.some((tag) => tag.toLowerCase().includes(needle))
}

export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

export function shortTitle(title: string): string {
  return title.length > 13 ? `${title.slice(0, 13)}…` : title
}

function hashAngle(seed: string): number {
  let hash = 2166136261
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (((hash >>> 0) % 10_000) / 10_000) * Math.PI * 2
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}
