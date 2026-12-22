/**
 * Memory Graph (记忆图谱): a three-column workbench over the real memory index.
 *
 * The page never invents a relation. Every solid edge is a `[[wikilink]]` that a
 * note really contains (or the plugin really wrote into its generated block);
 * shared-tag suggestions are a separate, off-by-default layer drawn with a
 * dotted line. The structural filters (isolated / hub / bridge / community) are
 * computed from that real graph, so a pretty picture can never claim a link that
 * the vault does not have.
 *
 * @module dsh-longterm-memory/client/views/links
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import {
  analyseLinkGraph,
  buildLinkGraphFromRecords,
  selectLinkGraph,
  shortestLinkPath,
} from '../../shared/links.js'
import type {
  LinkGraphAnalysis,
  LinkGraphNode,
  LinkGraphResponse,
  LinkRelationFilter,
  LinkSpecialFilter,
} from '../../shared/links.js'
import { ERROR_CODES } from '../../shared/protocol.js'
import { call, errCode, useAsync, useMutation } from '../api.js'
import { useT } from '../i18n.js'
import { usePage } from '../page-api.js'
import { Empty, ErrorNotice, Skeleton } from '../ui.js'
import {
  TIME_WINDOWS,
  matchesNode,
  type Depth,
  type Scope,
  type TimeKey,
  type ViewCommand,
  type ViewCommandKind,
} from './links/layout.js'
import { DetailRail, FilterRail, WorkbenchHeader } from './links/rails.js'
import { GraphStage } from './links/stage.js'

export {
  LAYOUT_INSETS,
  MAX_LAYOUT_NODES,
  computeLayout,
  type LayoutInput,
  type LayoutResult,
  type PlacedEdge,
  type PlacedNode,
} from './links/layout.js'

interface GraphLoad {
  graph: LinkGraphResponse
  /** True when the running host predates the `links` method. */
  compat: boolean
}
/** Render the memory graph workbench. */
export function LinksView(props: { focus: string | null }): ReactElement {
  const page = usePage()
  const translate = useT()
  const graphState = useAsync<GraphLoad>(async () => {
    try {
      return { graph: await call('links', {}), compat: false }
    } catch (error) {
      if (errCode(error) !== ERROR_CODES.notFound) throw error
      const result = await call('search', { limit: 500 })
      return { graph: buildLinkGraphFromRecords(result.hits.map((hit) => hit.record)), compat: true }
    }
  }, [])

  const [picked, setPicked] = useState<string | null>(props.focus)
  const [scope, setScope] = useState<Scope>(props.focus === null ? 'global' : 'local')
  const [depth, setDepth] = useState<Depth>(2)
  const [query, setQuery] = useState('')
  const [types, setTypes] = useState<readonly string[]>([])
  const [tags, setTags] = useState<readonly string[]>([])
  const [time, setTime] = useState<TimeKey>('timeAll')
  const [relation, setRelation] = useState<LinkRelationFilter>('all')
  const [derived, setDerived] = useState(false)
  const [special, setSpecial] = useState<LinkSpecialFilter>('none')
  const [cluster, setCluster] = useState<number | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [detailOpen, setDetailOpen] = useState(props.focus !== null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [pathMode, setPathMode] = useState(false)
  const [pathStart, setPathStart] = useState<string | null>(null)
  const [pathEnd, setPathEnd] = useState<string | null>(null)
  const [command, setCommand] = useState<ViewCommand>({ kind: 'fit', seq: 0 })
  const relink = useMutation(() => call('relink', {}))
  const autoPicked = useRef(false)

  const data = graphState.data?.graph ?? null
  const compat = graphState.data?.compat === true
  const nodeById = useMemo(() => {
    const map = new Map<string, LinkGraphNode>()
    for (const node of data?.nodes ?? []) map.set(node.id, node)
    return map
  }, [data])
  const analysis = useMemo<LinkGraphAnalysis | null>(() => (data === null ? null : analyseLinkGraph(data)), [data])

  const effectiveFocus = useMemo(() => {
    if (picked !== null && nodeById.has(picked)) return picked
    if (scope === 'local') return data?.nodes[0]?.id ?? null
    return null
  }, [picked, nodeById, scope, data])
  const focusNode = effectiveFocus === null ? null : (nodeById.get(effectiveFocus) ?? null)

  const since = useMemo(() => {
    const window = TIME_WINDOWS.find((entry) => entry.key === time)
    if (window === undefined || window.days === 0) return null
    return new Date(Date.now() - window.days * 86_400_000).toISOString()
  }, [time])

  const view = useMemo(() => {
    if (data === null) return null
    return selectLinkGraph(data, {
      query,
      types,
      tags,
      since,
      relation,
      derived,
      special,
      scope,
      focusId: effectiveFocus,
      depth,
      cluster,
    })
  }, [data, query, types, tags, since, relation, derived, special, scope, effectiveFocus, depth, cluster])

  const path = useMemo(() => {
    if (data === null || pathStart === null || pathEnd === null) return null
    return shortestLinkPath(data, pathStart, pathEnd)
  }, [data, pathStart, pathEnd])

  useEffect(() => {
    if (autoPicked.current || data === null || data.nodes.length === 0) return
    autoPicked.current = true
    if (picked === null && props.focus === null) setPicked(data.nodes[0]?.id ?? null)
  }, [data, picked, props.focus])

  useEffect(() => {
    if (data === null || picked === null) return
    if (!nodeById.has(picked)) setPicked(null)
  }, [data, nodeById, picked])

  useEffect(() => {
    if (cluster === null || analysis === null) return
    if (!analysis.clusters.some((entry) => entry.key === cluster)) setCluster(null)
  }, [analysis, cluster])

  useEffect(() => {
    if (!pathMode) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setPathMode(false)
        setPathStart(null)
        setPathEnd(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pathMode])

  const runView = useCallback((kind: ViewCommandKind): void => {
    setCommand((previous) => ({ kind, seq: previous.seq + 1 }))
  }, [])

  const handleSelect = useCallback(
    (id: string | null): void => {
      if (id === null) {
        setPicked(null)
        return
      }
      setPicked(id)
      if (!pathMode) setDetailOpen(true)
      if (pathMode) {
        if (pathStart === null) {
          setPathStart(id)
          setPathEnd(null)
        } else if (pathEnd === null && id !== pathStart) {
          setPathEnd(id)
        } else {
          setPathStart(id)
          setPathEnd(null)
        }
      }
    },
    [pathMode, pathStart, pathEnd],
  )

  const handleSearchPick = useCallback(
    (id: string): void => {
      setPicked(id)
      setDetailOpen(true)
      setSearchOpen(false)
      window.setTimeout(() => runView('center'), 30)
    },
    [runView],
  )

  /** Inspect a memory from the detail rail without changing path endpoints. */
  const handleInspect = useCallback((id: string): void => {
    setPicked(id)
    setDetailOpen(true)
  }, [])

  const runRelink = async (): Promise<void> => {
    try {
      const result = await relink.run()
      if (result === undefined) return
      page.toast(translate('links.relinkDone', { changed: result.changed, links: result.links }), 'ok')
      graphState.reload()
      page.refreshStatus()
    } catch {
      /* rendered from the mutation state */
    }
  }

  const toggleType = (type: string): void => {
    setTypes((current) => (current.includes(type) ? current.filter((item) => item !== type) : [...current, type]))
  }
  const toggleTag = (tag: string): void => {
    setTags((current) => (current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]))
  }
  const pickCluster = (key: number | null): void => {
    setCluster(key)
    setSpecial('none')
  }
  const exitPath = (): void => {
    setPathMode(false)
    setPathStart(null)
    setPathEnd(null)
  }

  if (graphState.error !== null) {
    return (
      <div className="lmv-wb lmv-wb-state">
        <ErrorNotice error={graphState.error} onRetry={graphState.reload} />
      </div>
    )
  }
  if (data === null || view === null || analysis === null) {
    return (
      <div className="lmv-wb lmv-wb-state">
        <Skeleton variant="card" />
        <Skeleton variant="rows" count={5} />
      </div>
    )
  }
  if (data.nodes.length === 0) {
    return (
      <div className="lmv-wb">
        <WorkbenchHeader
          query={query}
          onQuery={setQuery}
          onSearch={handleSearchPick}
          searchOpen={searchOpen}
          onSearchOpen={setSearchOpen}
          results={[]}
          scope={scope}
          onScope={setScope}
          depth={depth}
          onDepth={setDepth}
          pathMode={pathMode}
          onTogglePath={() => {
            if (pathMode) {
              exitPath()
              return
            }
            // Path picking happens on the canvas; on a phone the detail drawer
            // would cover the very nodes the user needs to tap next.
            setDetailOpen(false)
            setPathMode(true)
          }}
          onFilters={() => setFiltersOpen(true)}
          stats={translate('links.filteredCount', { count: 0, total: 0 })}
          onClearQuery={() => setQuery('')}
        />
        <div className="lmv-wb-empty">
          <Empty icon="links" title={translate('links.noMemories')} hint={translate('links.noMemoriesHint')} />
        </div>
      </div>
    )
  }

  const searchResults = data.nodes.filter((node) => matchesNode(node, query)).slice(0, 6)
  const autoEdges = data.edges.filter((edge) => edge.auto).length

  return (
    <div className={`lmv-wb${filtersOpen ? ' is-filters-open' : ''}${detailOpen ? ' is-detail-open' : ''}`}>
      <WorkbenchHeader
        query={query}
        onQuery={(next) => {
          setQuery(next)
          setSearchOpen(next.trim().length > 0)
        }}
        onSearch={handleSearchPick}
        searchOpen={searchOpen}
        onSearchOpen={setSearchOpen}
        results={searchResults}
        scope={scope}
        onScope={(next) => {
          setScope(next)
          if (next === 'global') setCluster(null)
        }}
        depth={depth}
        onDepth={setDepth}
        pathMode={pathMode}
        onTogglePath={() => {
          if (pathMode) {
            exitPath()
            return
          }
          setDetailOpen(false)
          setPathMode(true)
        }}
        onFilters={() => setFiltersOpen(true)}
        stats={
          query.trim().length === 0
            ? translate('links.filteredCount', { count: view.nodes.length, total: data.nodes.length })
            : `${translate('links.filteredCount', { count: view.nodes.length, total: data.nodes.length })} · ${translate('links.matchedCount', { count: view.matched.length })}`
        }
        onClearQuery={() => {
          setQuery('')
          setSearchOpen(false)
        }}
      />

      <div className="lmv-wb-cols">
        <FilterRail
          data={data}
          view={view}
          analysis={analysis}
          types={types}
          onType={toggleType}
          tags={tags}
          onTag={toggleTag}
          onAllTags={() => setTags([])}
          time={time}
          onTime={setTime}
          relation={relation}
          onRelation={setRelation}
          derived={derived}
          onDerived={setDerived}
          special={special}
          onSpecial={(next) => {
            setSpecial(next)
            setCluster(null)
          }}
          scope={scope}
          depth={depth}
          onDepth={setDepth}
          cluster={cluster}
          onCluster={pickCluster}
          compat={compat}
          relinkBusy={relink.busy}
          relinkError={relink.error}
          onRelink={() => void runRelink()}
          onRefresh={() => {
            graphState.reload()
            page.refreshStatus()
          }}
          onClose={() => setFiltersOpen(false)}
          autoEdges={autoEdges}
        />

        <GraphStage
          data={data}
          view={view}
          analysis={analysis}
          focusId={effectiveFocus}
          scope={scope}
          command={command}
          pathMode={pathMode}
          pathStart={pathStart}
          pathEnd={pathEnd}
          path={path}
          onSelect={handleSelect}
          onOpen={page.openMemory}
          onCluster={pickCluster}
          onClearPath={exitPath}
          onPathDetails={() => setDetailOpen(true)}
          onZeroRelink={() => void runRelink()}
          relinkBusy={relink.busy}
          compat={compat}
          cluster={cluster}
        />

        <DetailRail
          data={data}
          node={focusNode}
          compat={compat}
          pathMode={pathMode}
          pathStart={pathStart}
          pathEnd={pathEnd}
          path={path}
          onInspect={handleInspect}
          onOpen={page.openMemory}
          onExplore={(id) => {
            setPicked(id)
            setScope('local')
            setDepth(2)
            setCluster(null)
            setSpecial('none')
            setDetailOpen(true)
            setPathMode(false)
            setPathStart(null)
            setPathEnd(null)
            window.setTimeout(() => runView('fit'), 30)
          }}
          onLocate={() => runView('center')}
          onPickTag={(tag) => {
            setTags([tag])
            setFiltersOpen(false)
          }}
          onClearPath={exitPath}
          onClose={() => setDetailOpen(false)}
        />
      </div>
    </div>
  )
}

/* ================================================================ header === */
