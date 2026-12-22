/**
 * SVG canvas stage with pan/zoom, community hulls, and interaction handlers
 * for the Memory Graph workbench.
 *
 * @module dsh-longterm-memory/client/views/links/stage
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactElement } from 'react'

import { selectLinkGraph } from '../../../shared/links.js'
import type {
  LinkGraphAnalysis,
  LinkGraphNode,
  LinkGraphResponse,
} from '../../../shared/links.js'
import { useT } from '../../i18n.js'
import { Button, Empty, Icon } from '../../ui.js'
import { statusLabel, typeLabel } from '../../util.js'
import {
  BOTTOM_PAD,
  MAX_ZOOM,
  MIN_ZOOM,
  SIDE_PAD,
  TOP_PAD,
  clamp,
  computeLayout,
  hullPath,
  isPlaced,
  pairKey,
  shortTitle,
  toneOfType,
  type LayoutResult,
  type PlacedNode,
  type Scope,
  type ViewCommand,
} from './layout.js'
interface StageProps {
  data: LinkGraphResponse
  view: ReturnType<typeof selectLinkGraph>
  analysis: LinkGraphAnalysis
  focusId: string | null
  scope: Scope
  command: ViewCommand
  pathMode: boolean
  pathStart: string | null
  pathEnd: string | null
  path: readonly string[] | null
  onSelect: (id: string | null) => void
  onOpen: (id: string) => void
  onCluster: (key: number | null) => void
  onClearPath: () => void
  onPathDetails: () => void
  onZeroRelink: () => void
  relinkBusy: boolean
  compat: boolean
  cluster: number | null
}

interface Transform {
  x: number
  y: number
  k: number
}

interface PointerState {
  mode: 'pan' | 'node'
  id: string
  startX: number
  startY: number
  originX: number
  originY: number
  moved: boolean
}

export function GraphStage(props: StageProps): ReactElement {
  const translate = useT()
  const hostRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<string | null>(null)
  const [tip, setTip] = useState<{ id: string; x: number; y: number; below: boolean } | null>(null)
  const [transform, setTransform] = useState<Transform>({ x: 0, y: 0, k: 1 })
  const [animate, setAnimate] = useState(false)
  const [manual, setManual] = useState<Map<string, { x: number; y: number }>>(new Map())
  const pointer = useRef<PointerState | null>(null)
  const animateTimer = useRef<number | null>(null)
  const handledSeq = useRef(0)

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (box === undefined) return
      const w = Math.max(0, Math.round(box.width))
      const h = Math.max(0, Math.round(box.height))
      setSize((current) => (current.w === w && current.h === h ? current : { w, h }))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      if (animateTimer.current !== null) window.clearTimeout(animateTimer.current)
    }
  }, [])

  const graphKey = useMemo(() => {
    const nodes = props.view.nodes.map((node) => node.id).join(',')
    const edges = props.view.edges
      .map((edge) => `${edge.source}>${edge.target}:${edge.auto ? 'a' : 'm'}`)
      .join(',')
    const derived = props.view.derivedEdges.map((edge) => `${edge.source}>${edge.target}`).join(',')
    const centre = props.scope === 'local' ? (props.focusId ?? '') : ''
    return `${props.scope}|${centre}|${nodes}|${edges}|${derived}`
  }, [props.view, props.scope, props.focusId])

  const layout = useMemo<LayoutResult>(() => {
    if (size.w === 0 || size.h === 0) {
      return { nodes: [], edges: [], hidden: 0, width: size.w, height: size.h }
    }
    return computeLayout({
      nodes: props.view.nodes,
      edges: props.view.edges,
      derivedEdges: props.view.derivedEdges,
      width: size.w,
      height: size.h,
      focusId: props.scope === 'local' ? props.focusId : null,
    })
    // The view object is recreated for highlight-only changes (search text,
    // selection). Keying on the actual graph contents keeps typing from
    // re-running the force simulation and jumping the canvas.
  }, [graphKey, size])

  const placedById = useMemo(() => {
    const map = new Map<string, PlacedNode>()
    for (const node of layout.nodes) map.set(node.id, node)
    return map
  }, [layout])

  const nodeMap = useMemo(() => {
    const map = new Map<string, LinkGraphNode>()
    for (const node of props.data.nodes) map.set(node.id, node)
    return map
  }, [props.data])

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const edge of props.view.edges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set())
      if (!map.has(edge.target)) map.set(edge.target, new Set())
      map.get(edge.source)?.add(edge.target)
      map.get(edge.target)?.add(edge.source)
    }
    for (const edge of props.view.derivedEdges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set())
      if (!map.has(edge.target)) map.set(edge.target, new Set())
      map.get(edge.source)?.add(edge.target)
      map.get(edge.target)?.add(edge.source)
    }
    return map
  }, [props.view])

  const activeId = hover ?? props.focusId
  const neighbours = useMemo(
    () => (activeId === null ? new Set<string>() : new Set(adjacency.get(activeId) ?? [])),
    [activeId, adjacency],
  )

  const pathNodes = useMemo(() => new Set(props.path ?? []), [props.path])
  const pathEdges = useMemo(() => {
    const set = new Set<string>()
    if (props.path === null) return set
    for (let index = 0; index + 1 < props.path.length; index += 1) {
      const a = props.path[index]
      const b = props.path[index + 1]
      if (a !== undefined && b !== undefined) set.add(pairKey(a, b))
    }
    return set
  }, [props.path])

  const matched = useMemo(() => new Set(props.view.matched), [props.view.matched])
  const isolated = useMemo(() => new Set(props.analysis.isolated), [props.analysis.isolated])

  const clusters = useMemo(() => {
    if (props.cluster === null) return []
    return props.analysis.clusters
      .filter((cluster) => cluster.key === props.cluster)
      .map((cluster) => ({ cluster, points: cluster.nodeIds.map((id) => placedById.get(id)).filter(isPlaced) }))
      .filter((entry) => {
        if (entry.points.length < 3) return false
        const xs = entry.points.map((point) => point.x)
        const ys = entry.points.map((point) => point.y)
        const width = Math.max(...xs) - Math.min(...xs)
        const height = Math.max(...ys) - Math.min(...ys)
        // A community that spans most of the canvas is not a readable cluster;
        // its hull would just be a large shaded triangle behind everything.
        return width <= size.w * 0.56 && height <= size.h * 0.6
      })
  }, [props.analysis.clusters, props.cluster, placedById, size])

  const stopAnimate = useCallback((): void => {
    if (animateTimer.current !== null) window.clearTimeout(animateTimer.current)
    animateTimer.current = null
    setAnimate(false)
  }, [])

  const animateTo = useCallback(
    (next: Transform): void => {
      stopAnimate()
      setAnimate(true)
      setTransform(next)
      animateTimer.current = window.setTimeout(() => {
        animateTimer.current = null
        setAnimate(false)
      }, 340)
    },
    [stopAnimate],
  )

  const fitAll = useCallback((): void => {
    if (layout.nodes.length === 0) return
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const node of layout.nodes) {
      minX = Math.min(minX, node.x - node.r)
      minY = Math.min(minY, node.y - node.r)
      maxX = Math.max(maxX, node.x + node.r)
      maxY = Math.max(maxY, node.y + node.r + 18)
    }
    const width = Math.max(1, maxX - minX)
    const height = Math.max(1, maxY - minY)
    const k = clamp(
      Math.min((size.w - SIDE_PAD) / width, (size.h - TOP_PAD - BOTTOM_PAD) / height),
      MIN_ZOOM,
      1.6,
    )
    animateTo({
      k,
      x: size.w / 2 - ((minX + maxX) / 2) * k,
      y: TOP_PAD + (size.h - TOP_PAD - BOTTOM_PAD) / 2 - ((minY + maxY) / 2) * k,
    })
  }, [layout, size, animateTo])

  const centerOn = useCallback(
    (id: string | null): void => {
      if (id === null) return
      const node = placedById.get(id)
      if (node === undefined) return
      setTransform((previous) => ({
        k: previous.k,
        x: size.w / 2 - node.x * previous.k,
        y: size.h / 2 - node.y * previous.k,
      }))
    },
    [placedById, size],
  )

  const zoomBy = useCallback(
    (factor: number): void => {
      stopAnimate()
      setTransform((previous) => {
        const k = clamp(previous.k * factor, MIN_ZOOM, MAX_ZOOM)
        const scale = k / previous.k
        const cx = size.w / 2
        const cy = size.h / 2
        return { k, x: cx - (cx - previous.x) * scale, y: cy - (cy - previous.y) * scale }
      })
    },
    [size, stopAnimate],
  )

  const layoutKey = useMemo(() => layout.nodes.map((node) => node.id).join('|'), [layout])
  useEffect(() => {
    setManual(new Map())
    if (layout.nodes.length === 0) return
    const frame = window.requestAnimationFrame(() => fitAll())
    return () => window.cancelAnimationFrame(frame)
  }, [layoutKey, size.w, size.h, fitAll, layout.nodes.length])

  useEffect(() => {
    if (props.command.seq <= handledSeq.current) return
    handledSeq.current = props.command.seq
    const kind = props.command.kind
    if (kind === 'fit') fitAll()
    else if (kind === 'center') centerOn(props.focusId)
    else if (kind === 'reset') {
      setManual(new Map())
      fitAll()
    } else if (kind === 'zoomIn') zoomBy(1.3)
    else zoomBy(1 / 1.3)
  }, [props.command, props.focusId, fitAll, centerOn, zoomBy])

  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      stopAnimate()
      const rect = host.getBoundingClientRect()
      const mx = event.clientX - rect.left
      const my = event.clientY - rect.top
      setTransform((previous) => {
        const k = clamp(previous.k * Math.exp(-event.deltaY * 0.0014), MIN_ZOOM, MAX_ZOOM)
        const scale = k / previous.k
        return { k, x: mx - (mx - previous.x) * scale, y: my - (my - previous.y) * scale }
      })
    }
    host.addEventListener('wheel', onWheel, { passive: false })
    return () => host.removeEventListener('wheel', onWheel)
  }, [stopAnimate])

  const startNodeDrag = (event: ReactPointerEvent<SVGGElement>, id: string): void => {
    event.stopPropagation()
    if (event.button !== 0) return
    const placed = placedById.get(id)
    if (placed === undefined) return
    const current = manual.get(id) ?? placed
    pointer.current = {
      mode: 'node',
      id,
      startX: event.clientX,
      startY: event.clientY,
      originX: current.x,
      originY: current.y,
      moved: false,
    }
    svgRef.current?.setPointerCapture(event.pointerId)
  }

  const startPan = (event: ReactPointerEvent<SVGRectElement>): void => {
    if (event.button !== 0) return
    stopAnimate()
    pointer.current = {
      mode: 'pan',
      id: '',
      startX: event.clientX,
      startY: event.clientY,
      originX: transform.x,
      originY: transform.y,
      moved: false,
    }
    svgRef.current?.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>): void => {
    const state = pointer.current
    if (state === null) return
    const dx = event.clientX - state.startX
    const dy = event.clientY - state.startY
    if (!state.moved && Math.hypot(dx, dy) > 3) state.moved = true
    if (state.mode === 'pan') {
      setTransform((previous) => ({ ...previous, x: state.originX + dx, y: state.originY + dy }))
      return
    }
    setManual((previous) => {
      const next = new Map(previous)
      next.set(state.id, { x: state.originX + dx / transform.k, y: state.originY + dy / transform.k })
      return next
    })
  }

  const onPointerUp = (): void => {
    const state = pointer.current
    pointer.current = null
    if (state === null) return
    if (!state.moved) {
      if (state.mode === 'node') props.onSelect(state.id)
      else props.onSelect(null)
    }
  }

  const positionOf = (node: PlacedNode): { x: number; y: number } => manual.get(node.id) ?? node

  const labelPlacement = useMemo(() => {
    const accepted: { x0: number; x1: number; y0: number; y1: number }[] = layout.nodes.map((placed) => {
      const position = positionOf(placed)
      return {
        x0: position.x - placed.r - 3,
        x1: position.x + placed.r + 3,
        y0: position.y - placed.r - 3,
        y1: position.y + placed.r + 3,
      }
    })
    const out = new Map<string, { x: number; anchor: 'start' | 'middle' | 'end'; text: string }>()
    const candidates = layout.nodes
      .map((placed, index) => {
        const node = nodeMap.get(placed.id)
        if (node === undefined) return null
        const forced = placed.id === props.focusId || placed.id === hover
        const neighbour = activeId !== null && neighbours.has(placed.id)
        const isMatch = matched.has(placed.id)
        if (!forced && !neighbour && !isMatch) {
          if (transform.k < 0.55 || !placed.label) return null
        }
        const position = positionOf(placed)
        const text = shortTitle(node.title)
        const width = Math.min(13, text.length) * 7 + 4
        const anchor: 'start' | 'middle' | 'end' =
          position.x < width / 2 + 66 ? 'start' : position.x > layout.width - width / 2 - 66 ? 'end' : 'middle'
        const x =
          anchor === 'start' ? position.x + placed.r + 4 : anchor === 'end' ? position.x - placed.r - 4 : position.x
        const rectX = anchor === 'middle' ? x - width / 2 : anchor === 'start' ? x : x - width
        const y = position.y + placed.r + 15
        return {
          id: placed.id,
          text,
          x,
          anchor,
          rect: { x0: rectX - 2, x1: rectX + width + 2, y0: y - 11, y1: y + 3 },
          priority: forced ? 3000 : neighbour ? 2000 : isMatch ? 1500 : 1000 - index,
        }
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => b.priority - a.priority)

    for (const candidate of candidates) {
      if (out.size >= 28) break
      if (candidate.rect.x0 < 4 || candidate.rect.x1 > layout.width - 4) continue
      const clash = accepted.some(
        (other) =>
          !(
            candidate.rect.x1 < other.x0 ||
            candidate.rect.x0 > other.x1 ||
            candidate.rect.y1 < other.y0 ||
            candidate.rect.y0 > other.y1
          ),
      )
      if (clash && candidate.priority < 3000) continue
      accepted.push(candidate.rect)
      out.set(candidate.id, { x: candidate.x, anchor: candidate.anchor, text: candidate.text })
    }
    return out
  }, [layout, activeId, hover, neighbours, matched, transform.k, manual, nodeMap, props.focusId])

  const hovered = hover === null ? null : nodeMap.get(hover) ?? null
  const hoveredPlaced = hover === null ? null : placedById.get(hover) ?? null

  return (
    <section className={`lmv-wb-stage${props.compat ? ' is-compat' : ''}`} ref={hostRef} aria-label={translate('links.graph')}>
      {size.w === 0 ? null : (
        <svg
          ref={svgRef}
          className="lmv-wb-svg"
          viewBox={`0 0 ${String(size.w)} ${String(size.h)}`}
          role="img"
          aria-label={translate('links.graph')}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            pointer.current = null
          }}
        >
          <defs>
            <marker id="lmv-wb-arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
              <path className="lmv-wb-arrow-shape" d="M0 0 6 3 0 6z" />
            </marker>
          </defs>
          <rect
            className="lmv-wb-bg"
            width={size.w}
            height={size.h}
            onPointerDown={startPan}
          />
          <g
            className={`lmv-wb-viewport${animate ? ' is-animating' : ''}`}
            style={{ transform: `translate(${String(transform.x)}px, ${String(transform.y)}px) scale(${String(transform.k)})` }}
          >
            {clusters.map((entry) => {
              const points = entry.points.map((point) => positionOf(point))
              const path = hullPath(points)
              if (path === null) return null
              return (
                <path
                  key={entry.cluster.key}
                  className="lmv-wb-hull"
                  d={path}
                  onClick={(event) => {
                    event.stopPropagation()
                    props.onCluster(entry.cluster.key)
                  }}
                />
              )
            })}

            {layout.edges.map((edge) => {
              const hot =
                (activeId !== null && (edge.source === activeId || edge.target === activeId)) ||
                pathEdges.has(pairKey(edge.source, edge.target))
              const dim =
                (activeId !== null && !hot) ||
                (pathNodes.size > 0 && !pathEdges.has(pairKey(edge.source, edge.target)))
              const classes = [
                'lmv-wb-edge',
                edge.auto ? 'is-auto' : '',
                edge.derived ? 'is-derived' : '',
                hot ? 'is-hot' : '',
                dim ? 'is-dim' : '',
                pathEdges.has(pairKey(edge.source, edge.target)) ? 'is-path' : '',
              ]
                .filter(Boolean)
                .join(' ')
              return (
                <path
                  key={edge.key}
                  className={classes}
                  d={edge.path}
                  markerEnd={hot && !edge.derived ? 'url(#lmv-wb-arrow)' : undefined}
                />
              )
            })}

            {layout.nodes.map((placed) => {
              const node = nodeMap.get(placed.id)
              if (node === undefined) return null
              const position = positionOf(placed)
              const selected = placed.id === props.focusId
              const isHover = placed.id === hover
              const isNeighbour = activeId !== null && neighbours.has(placed.id)
              const dim =
                (activeId !== null && placed.id !== activeId && !isNeighbour) ||
                (pathNodes.size > 0 && activeId === null && !pathNodes.has(placed.id))
              const classes = [
                'lmv-wb-node',
                `lmv-wb-tone-${toneOfType(node.type)}`,
                selected ? 'is-selected' : '',
                isHover ? 'is-hover' : '',
                isNeighbour ? 'is-neighbour' : '',
                dim ? 'is-dim' : '',
                matched.has(placed.id) ? 'is-match' : '',
                pathNodes.has(placed.id) ? 'is-path' : '',
                isolated.has(placed.id) ? 'is-isolated' : '',
              ]
                .filter(Boolean)
                .join(' ')
              return (
                <g
                  key={placed.id}
                  className={classes}
                  role="button"
                  tabIndex={0}
                  aria-label={node.title}
                  onPointerDown={(event) => startNodeDrag(event, placed.id)}
                  onPointerEnter={() => {
                    setHover(placed.id)
                    const host = hostRef.current?.getBoundingClientRect()
                    if (host === undefined) return
                    const x = transform.x + position.x * transform.k
                    const y = transform.y + position.y * transform.k
                    setTip({
                      id: placed.id,
                      x: clamp(x, 140, Math.max(140, size.w - 140)),
                      y,
                      below: y < 132,
                    })
                  }}
                  onPointerLeave={() => {
                    setHover(null)
                    setTip(null)
                  }}
                  onFocus={() => setHover(placed.id)}
                  onBlur={() => setHover(null)}
                  onDoubleClick={(event) => {
                    event.stopPropagation()
                    props.onOpen(placed.id)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      props.onSelect(placed.id)
                    }
                  }}
                >
                  <title>{`${node.title} · ${typeLabel(node.type)} · ${statusLabel(node.status)}`}</title>
                  <circle className="lmv-wb-halo" cx={position.x} cy={position.y} r={placed.r * 2.5} />
                  <circle className="lmv-wb-core" cx={position.x} cy={position.y} r={placed.r} />
                  {selected ? <circle className="lmv-wb-ring" cx={position.x} cy={position.y} r={placed.r + 6} /> : null}
                  {isolated.has(placed.id) ? (
                    <circle className="lmv-wb-hollow" cx={position.x} cy={position.y} r={placed.r + 3.5} />
                  ) : null}
                  {labelPlacement.get(placed.id) === undefined ? null : (
                    <text
                      className="lmv-wb-label"
                      x={labelPlacement.get(placed.id)?.x}
                      y={position.y + placed.r + 15}
                      textAnchor={labelPlacement.get(placed.id)?.anchor}
                    >
                      {labelPlacement.get(placed.id)?.text}
                    </text>
                  )}
                  {selected && props.scope === 'local' && props.view.nodes.length === 1 ? (
                    <text className="lmv-wb-label lmv-wb-label-hint" x={position.x} y={position.y + placed.r + 34}>
                      {translate('links.localIsolated')}
                    </text>
                  ) : null}
                </g>
              )
            })}
          </g>
        </svg>
      )}

      {layout.hidden > 0 ? (
        <span className="lmv-wb-note lmv-wb-note-top">{translate('links.hidden', { count: layout.hidden })}</span>
      ) : null}

      {props.pathMode ? (
        <div className="lmv-wb-pathbar" role="status">
          <Icon name="route" size={14} />
          <span>
            {props.pathStart === null
              ? translate('links.pathStart')
              : props.pathEnd === null
                ? translate('links.pathEnd')
                : props.path === null
                  ? translate('links.pathNone')
                  : translate('links.pathFound', { count: Math.max(0, props.path.length - 1) })}
          </span>
          {props.path !== null ? (
            <button type="button" className="lmv-wb-pathbar-clear" onClick={props.onPathDetails}>
              {translate('links.pathDetails')}
            </button>
          ) : null}
          <button type="button" className="lmv-wb-pathbar-clear" onClick={props.onClearPath}>
            {translate('links.pathClear')}
          </button>
        </div>
      ) : null}

      <div className="lmv-wb-legend">
        <span className="lmv-wb-legend-item"><span className="lmv-wb-legend-line" />{translate('links.legendManual')}</span>
        <span className="lmv-wb-legend-item"><span className="lmv-wb-legend-line is-auto" />{translate('links.legendAuto')}</span>
        {props.view.derivedEdges.length > 0 ? (
          <span className="lmv-wb-legend-item"><span className="lmv-wb-legend-line is-derived" />{translate('links.legendDerived')}</span>
        ) : null}
        <span className="lmv-wb-legend-item"><span className="lmv-wb-legend-hollow" />{translate('links.legendIsolated')}</span>
      </div>

      <div className="lmv-wb-zoombar" role="group" aria-label={`${translate('links.kickerView')}`}>
        <button type="button" title={translate('links.zoomIn')} aria-label={translate('links.zoomIn')} onClick={() => zoomBy(1.3)}>
          <Icon name="plus" size={14} />
        </button>
        <button type="button" title={translate('links.zoomOut')} aria-label={translate('links.zoomOut')} onClick={() => zoomBy(1 / 1.3)}>
          <Icon name="minus" size={14} />
        </button>
        <button type="button" title={translate('links.fit')} aria-label={translate('links.fit')} onClick={fitAll}>
          <Icon name="fit" size={14} />
        </button>
        <button type="button" title={translate('links.center')} aria-label={translate('links.center')} onClick={() => centerOn(props.focusId)}>
          <Icon name="target" size={14} />
        </button>
        <button
          type="button"
          title={translate('links.reset')}
          aria-label={translate('links.reset')}
          onClick={() => {
            setManual(new Map())
            fitAll()
          }}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>

      {props.compat ? <span className="lmv-wb-compat-chip" title={translate('links.compat')}>{translate('links.compatShort')}</span> : null}

      {!props.pathMode && props.data.stats.edges === 0 && layout.nodes.length > 0 ? (
        <div className="lmv-wb-zero">
          <div className="lmv-wb-zero-text">
            <b>{translate('links.zeroLinks')}</b>
            <span>{translate('links.zeroLinksHint')}</span>
          </div>
          <Button variant="primary" size="sm" disabled={props.compat || props.relinkBusy} onClick={props.onZeroRelink}>
            <Icon name="spark" size={13} />
            {translate('links.relink')}
          </Button>
        </div>
      ) : null}

      {size.w > 0 && layout.nodes.length === 0 && props.data.nodes.length > 0 ? (
        <div className="lmv-wb-no-results">
          <Empty title={translate('links.noResults')} hint={translate('links.noResultsHint')} />
        </div>
      ) : null}

      {hovered !== null && hoveredPlaced !== null && tip !== null ? (
        <div className={`lmv-wb-tip${tip.below ? ' is-below' : ''}`} style={{ left: tip.x, top: tip.y }}>
          <span className="lmv-wb-tip-title">{hovered.title}</span>
          <span className="lmv-wb-tip-meta">
            {typeLabel(hovered.type)}
            <span className="lmv-sep">·</span>
            {statusLabel(hovered.status)}
            <span className="lmv-sep">·</span>
            {translate('links.degrees', { in: hovered.inDegree, out: hovered.outDegree })}
          </span>
          {hovered.preview.length === 0 ? null : <span className="lmv-wb-tip-preview">{hovered.preview}</span>}
          <span className="lmv-wb-tip-hint">{translate('links.doubleClick')}</span>
        </div>
      ) : null}
    </section>
  )
}

/* ================================================================= detail === */
