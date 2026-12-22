/**
 * Header, filter rail, and detail rail components for the Memory Graph workbench.
 *
 * @module dsh-longterm-memory/client/views/links/rails
 */

import { useEffect, useMemo, useRef } from 'react'
import type { ReactElement } from 'react'

import { selectLinkGraph } from '../../../shared/links.js'
import type {
  LinkGraphAnalysis,
  LinkGraphNode,
  LinkGraphResponse,
  LinkRelationFilter,
  LinkSpecialFilter,
} from '../../../shared/links.js'
import { TYPE_DESCRIPTORS } from '../../../shared/types.js'
import { useT } from '../../i18n.js'
import { Badge, Button, Empty, ErrorNotice, Icon, Notice, TextInput } from '../../ui.js'
import { formatTime, statusKind, statusLabel, typeLabel } from '../../util.js'
import { TIME_WINDOWS, toneOfType, type Depth, type Scope, type TimeKey } from './layout.js'
interface HeaderProps {
  query: string
  onQuery: (value: string) => void
  onSearch: (id: string) => void
  searchOpen: boolean
  onSearchOpen: (open: boolean) => void
  results: readonly LinkGraphNode[]
  scope: Scope
  onScope: (scope: Scope) => void
  depth: Depth
  onDepth: (depth: Depth) => void
  pathMode: boolean
  onTogglePath: () => void
  onFilters: () => void
  stats: string
  onClearQuery: () => void
}

export function WorkbenchHeader(props: HeaderProps): ReactElement {
  const translate = useT()
  const searchRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!props.searchOpen) return
    const onDown = (event: PointerEvent): void => {
      if (searchRef.current?.contains(event.target as Node) === true) return
      props.onSearchOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [props.searchOpen, props.onSearchOpen])

  useEffect(() => {
    if (!props.searchOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.onSearchOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props.searchOpen, props.onSearchOpen])

  return (
    <header className="lmv-wb-top">
      <div className="lmv-wb-ident">
        <span className="lmv-wb-title">{translate('links.title')}</span>
        <span className="lmv-wb-subtitle">{translate('links.subtitle')}</span>
        <span className="lmv-wb-stat">{props.stats}</span>
      </div>

      <div className="lmv-wb-search" ref={searchRef}>
        <span className="lmv-wb-search-icon" aria-hidden="true">
          <Icon name="search" size={14} />
        </span>
        <TextInput
          value={props.query}
          onChange={props.onQuery}
          placeholder={translate('links.searchPlaceholder')}
          ariaLabel={translate('links.searchPlaceholder')}
          type="search"
          block
          onEnter={() => {
            const first = props.results[0]
            if (first !== undefined) props.onSearch(first.id)
          }}
        />
        {props.query.trim().length > 0 ? (
          <button
            type="button"
            className="lmv-wb-search-clear"
            aria-label={translate('links.clearSearch')}
            title={translate('links.clearSearch')}
            onClick={props.onClearQuery}
          >
            <Icon name="close" size={12} />
          </button>
        ) : null}
        {props.searchOpen && props.query.trim().length > 0 ? (
          <div className="lmv-wb-search-menu" role="listbox">
            {props.results.length === 0 ? (
              <span className="lmv-wb-search-empty">{translate('links.searchEmpty')}</span>
            ) : (
              props.results.map((node) => (
                <button
                  key={node.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="lmv-wb-search-item"
                  onClick={() => props.onSearch(node.id)}
                >
                  <span className={`lmv-wb-dot lmv-wb-tone-${toneOfType(node.type)}`} aria-hidden="true" />
                  <span className="lmv-wb-search-item-main">
                    <span className="lmv-wb-search-item-title">{node.title}</span>
                    <span className="lmv-wb-search-item-meta">
                      {typeLabel(node.type)}
                      <span className="lmv-sep">·</span>
                      {translate('links.degrees', { in: node.inDegree, out: node.outDegree })}
                    </span>
                  </span>
                </button>
              ))
            )}
            <span className="lmv-wb-search-hint">{translate('links.searchHint')}</span>
          </div>
        ) : null}
      </div>

      <div className="lmv-wb-actions">
        <div className="lmv-wb-seg" role="group" aria-label={translate('links.scopeHint')}>
          <button
            type="button"
            className={`lmv-wb-seg-btn${props.scope === 'global' ? ' is-on' : ''}`}
            onClick={() => props.onScope('global')}
          >
            {translate('links.scopeGlobal')}
          </button>
          <button
            type="button"
            className={`lmv-wb-seg-btn${props.scope === 'local' ? ' is-on' : ''}`}
            onClick={() => props.onScope('local')}
          >
            {translate('links.scopeLocal')}
          </button>
        </div>
        {props.scope === 'local' ? (
          <div className="lmv-wb-seg" role="group" aria-label={translate('links.depth')}>
            {([1, 2, 3] as const).map((level) => (
              <button
                key={level}
                type="button"
                className={`lmv-wb-seg-btn${props.depth === level ? ' is-on' : ''}`}
                title={translate('links.depthHint')}
                onClick={() => props.onDepth(level)}
              >
                {level}
              </button>
            ))}
          </div>
        ) : null}
        <button
          type="button"
          className={`lmv-wb-chip-btn${props.pathMode ? ' is-on' : ''}`}
          onClick={props.onTogglePath}
        >
          <Icon name="route" size={13} />
          <span>{translate('links.path')}</span>
        </button>
        <button type="button" className="lmv-wb-chip-btn lmv-wb-only-narrow" onClick={props.onFilters}>
          <Icon name="filter" size={13} />
          <span>{translate('links.filters')}</span>
        </button>
      </div>
    </header>
  )
}

/* =============================================================== filters === */

interface FilterRailProps {
  data: LinkGraphResponse
  view: ReturnType<typeof selectLinkGraph>
  analysis: LinkGraphAnalysis
  types: readonly string[]
  onType: (type: string) => void
  tags: readonly string[]
  onTag: (tag: string) => void
  onAllTags: () => void
  time: TimeKey
  onTime: (time: TimeKey) => void
  relation: LinkRelationFilter
  onRelation: (relation: LinkRelationFilter) => void
  derived: boolean
  onDerived: (on: boolean) => void
  special: LinkSpecialFilter
  onSpecial: (special: LinkSpecialFilter) => void
  scope: Scope
  depth: Depth
  onDepth: (depth: Depth) => void
  cluster: number | null
  onCluster: (key: number | null) => void
  compat: boolean
  relinkBusy: boolean
  relinkError: unknown
  onRelink: () => void
  onRefresh: () => void
  onClose: () => void
  autoEdges: number
}

export function FilterRail(props: FilterRailProps): ReactElement {
  const translate = useT()
  const typeFacets = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of props.data.nodes) counts.set(node.type, (counts.get(node.type) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
  }, [props.data])
  const tagFacets = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of props.data.nodes) {
      for (const tag of new Set(node.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
      .slice(0, 10)
  }, [props.data])

  return (
    <aside className="lmv-wb-left" aria-label={translate('links.filters')}>
      <div className="lmv-wb-left-head">
        <span className="lmv-kicker">{translate('links.kickerExplore')}</span>
        <span className="lmv-wb-rail-title">{translate('links.filters')}</span>
        <button
          type="button"
          className="lmv-wb-icon-btn lmv-wb-only-narrow"
          aria-label={translate('links.filtersClose')}
          title={translate('links.filtersClose')}
          onClick={props.onClose}
        >
          <Icon name="close" size={13} />
        </button>
      </div>

      <div className="lmv-wb-facets">
        <section className="lmv-wb-facet">
          <span className="lmv-kicker">{translate('links.typeSection')}</span>
          <div className="lmv-wb-chips">
            {typeFacets.map(([type, count]) => (
              <button
                key={type}
                type="button"
                className={`lmv-wb-chip lmv-wb-tone-${toneOfType(type)}${props.types.includes(type) ? ' is-on' : ''}`}
                onClick={() => props.onType(type)}
              >
                <span className="lmv-wb-dot" aria-hidden="true" />
                <span>{typeLabel(type)}</span>
                <span className="lmv-wb-chip-count">{count}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="lmv-wb-facet">
          <span className="lmv-kicker">{translate('links.tagSection')}</span>
          <div className="lmv-wb-chips">
            <button
              type="button"
              className={`lmv-wb-chip${props.tags.length === 0 ? ' is-on' : ''}`}
              onClick={props.onAllTags}
            >
              {translate('links.allTags')}
            </button>
            {tagFacets.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                className={`lmv-wb-chip${props.tags.includes(tag) ? ' is-on' : ''}`}
                onClick={() => props.onTag(tag)}
              >
                <span>#{tag}</span>
                <span className="lmv-wb-chip-count">{count}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="lmv-wb-facet">
          <span className="lmv-kicker">{translate('links.timeSection')}</span>
          <div className="lmv-wb-seg lmv-wb-seg-block">
            {TIME_WINDOWS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={`lmv-wb-seg-btn${props.time === entry.key ? ' is-on' : ''}`}
                onClick={() => props.onTime(entry.key)}
              >
                {translate(`links.${entry.key}`)}
              </button>
            ))}
          </div>
        </section>

        <section className="lmv-wb-facet">
          <span className="lmv-kicker">{translate('links.relationSection')}</span>
          <div className="lmv-wb-seg lmv-wb-seg-block">
            {(
              [
                ['all', 'links.relAll'],
                ['manual', 'links.relManual'],
                ['auto', 'links.relAuto'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`lmv-wb-seg-btn${props.relation === key ? ' is-on' : ''}`}
                onClick={() => props.onRelation(key)}
              >
                {translate(label)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`lmv-wb-switch${props.derived ? ' is-on' : ''}`}
            role="switch"
            aria-checked={props.derived}
            onClick={() => props.onDerived(!props.derived)}
          >
            <span className="lmv-wb-switch-track" aria-hidden="true"><span /></span>
            <span>{translate('links.derivedToggle')}</span>
          </button>
          <span className="lmv-wb-hint">{translate('links.derivedHint')}</span>
        </section>

        <section className="lmv-wb-facet">
          <span className="lmv-kicker">{translate('links.structureSection')}</span>
          <div className="lmv-wb-struct">
            <button
              type="button"
              className={`lmv-wb-struct-row${props.special === 'none' ? ' is-on' : ''}`}
              onClick={() => props.onSpecial('none')}
            >
              <span>{translate('links.structAll')}</span>
              <span>{props.data.nodes.length}</span>
            </button>
            <button
              type="button"
              className={`lmv-wb-struct-row${props.special === 'isolated' ? ' is-on' : ''}`}
              onClick={() => props.onSpecial('isolated')}
            >
              <span>{translate('links.structIsolated')}</span>
              <span>{props.analysis.isolated.length}</span>
            </button>
            <button
              type="button"
              className={`lmv-wb-struct-row${props.special === 'hubs' ? ' is-on' : ''}`}
              onClick={() => props.onSpecial('hubs')}
            >
              <span>{translate('links.structHubs')}</span>
              <span>{props.analysis.hubs.length}</span>
            </button>
            <button
              type="button"
              className={`lmv-wb-struct-row${props.special === 'bridges' ? ' is-on' : ''}`}
              onClick={() => props.onSpecial('bridges')}
            >
              <span>{translate('links.structBridges')}</span>
              <span>{props.analysis.bridges.length}</span>
            </button>
          </div>
          <span className="lmv-wb-hint">{translate('links.structHint')}</span>
        </section>

        {props.analysis.clusters.length > 0 ? (
          <section className="lmv-wb-facet">
            <span className="lmv-kicker">{translate('links.clusters')}</span>
            <div className="lmv-wb-chips">
              <button
                type="button"
                className={`lmv-wb-chip${props.cluster === null ? ' is-on' : ''}`}
                onClick={() => props.onCluster(null)}
              >
                {translate('links.allClusters')}
              </button>
              {props.analysis.clusters.slice(0, 6).map((entry, index) => (
                <button
                  key={entry.key}
                  type="button"
                  className={`lmv-wb-chip${props.cluster === entry.key ? ' is-on' : ''}`}
                  onClick={() => props.onCluster(entry.key)}
                >
                  {translate('links.clusterLabel', { index: index + 1 })}
                  <span className="lmv-wb-chip-count">{entry.nodeIds.length}</span>
                </button>
              ))}
            </div>
            <span className="lmv-wb-hint">{translate('links.clusterHint')}</span>
          </section>
        ) : null}

        {props.scope === 'local' ? (
          <section className="lmv-wb-facet">
            <span className="lmv-kicker">{translate('links.depth')}</span>
            <div className="lmv-wb-seg lmv-wb-seg-block">
              {([1, 2, 3] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  className={`lmv-wb-seg-btn${props.depth === level ? ' is-on' : ''}`}
                  onClick={() => props.onDepth(level)}
                >
                  {level}
                </button>
              ))}
            </div>
            <span className="lmv-wb-hint">{translate('links.depthHint')}</span>
          </section>
        ) : null}
      </div>

      <div className="lmv-wb-left-foot">
        <div className="lmv-wb-mini-stats">
          <MiniStat label={translate('links.statsNodes')} value={props.view.nodes.length} />
          <MiniStat label={translate('links.statsEdges')} value={props.view.edges.length} />
          <MiniStat label={translate('links.statsAuto')} value={props.autoEdges} />
          <MiniStat label={translate('links.statsOrphans')} value={props.analysis.isolated.length} />
          <MiniStat label={translate('links.statsDangling')} value={props.data.stats.dangling} />
          <MiniStat label={translate('links.statsComponents')} value={props.analysis.components.length} />
          <MiniStat label={translate('links.statsClusters')} value={props.analysis.clusters.length} />
        </div>
        <div className="lmv-wb-foot-actions">
          <span className="lmv-wb-only-narrow">
            <Button variant="primary" size="sm" onClick={props.onClose}>
              {translate('links.viewCanvas')}
            </Button>
          </span>
          <Button variant="ghost" size="sm" disabled={props.compat || props.relinkBusy} onClick={props.onRelink}>
            <Icon name="spark" size={13} />
            {translate('links.relink')}
          </Button>
          <Button variant="ghost" size="sm" onClick={props.onRefresh}>
            <Icon name="refresh" size={13} />
            {translate('links.refresh')}
          </Button>
        </div>
        <span className="lmv-wb-hint">{translate('links.relinkHint')}</span>
        {props.compat ? <Notice kind="warn">{translate('links.compat')}</Notice> : null}
        {props.relinkError === null ? null : <ErrorNotice error={props.relinkError} />}
      </div>
    </aside>
  )
}

function MiniStat(props: { label: string; value: number }): ReactElement {
  return (
    <span className="lmv-wb-mini-stat">
      <b>{String(props.value)}</b>
      <span>{props.label}</span>
    </span>
  )
}

/* ================================================================= canvas === */

interface DetailProps {
  data: LinkGraphResponse
  node: LinkGraphNode | null
  compat: boolean
  pathMode: boolean
  pathStart: string | null
  pathEnd: string | null
  path: readonly string[] | null
  onInspect: (id: string) => void
  onOpen: (id: string) => void
  onExplore: (id: string) => void
  onLocate: () => void
  onPickTag: (tag: string) => void
  onClearPath: () => void
  onClose: () => void
}

export function DetailRail(props: DetailProps): ReactElement {
  const translate = useT()
  const node = props.node
  const nodeMap = useMemo(() => {
    const map = new Map<string, LinkGraphNode>()
    for (const item of props.data.nodes) map.set(item.id, item)
    return map
  }, [props.data])

  const related = useMemo(() => {
    if (node === null) {
      return { outgoing: [], auto: [], backlinks: [], shared: [] }
    }
    const outgoing = props.data.edges.filter((edge) => edge.source === node.id && !edge.auto)
    const auto = props.data.edges.filter((edge) => edge.auto && (edge.source === node.id || edge.target === node.id))
    const backlinks = props.data.edges.filter((edge) => edge.target === node.id && !edge.auto)
    const connected = new Set<string>()
    for (const edge of [...outgoing, ...auto, ...backlinks]) {
      connected.add(edge.source)
      connected.add(edge.target)
    }
    const generic = new Set(Object.values(TYPE_DESCRIPTORS).map((descriptor) => descriptor.defaultTag))
    const sharedFiltered: { peer: LinkGraphNode; tag: string }[] = []
    for (const peer of props.data.nodes) {
      if (peer.id === node.id || connected.has(peer.id)) continue
      const tag = peer.tags.find((candidate) => node.tags.includes(candidate) && !generic.has(candidate))
      if (tag === undefined) continue
      sharedFiltered.push({ peer, tag })
      if (sharedFiltered.length >= 8) break
    }
    return { outgoing, auto, backlinks, shared: sharedFiltered }
  }, [node, props.data])

  return (
    <aside className="lmv-wb-right" aria-label={translate('links.kickerDetail')}>
      <div className="lmv-wb-right-head">
        <span className="lmv-kicker">{translate('links.kickerDetail')}</span>
        <button
          type="button"
          className="lmv-wb-icon-btn lmv-wb-only-narrow"
          aria-label={translate('links.detailClose')}
          title={translate('links.detailClose')}
          onClick={props.onClose}
        >
          <Icon name="close" size={13} />
        </button>
      </div>

      <div className="lmv-wb-detail">
        {props.pathMode ? (
          <div className="lmv-wb-path-panel">
            <span className="lmv-kicker">{translate('links.pathMode')}</span>
            {props.pathStart === null ? (
              <span className="lmv-wb-hint">{translate('links.pathStart')}</span>
            ) : props.pathEnd === null ? (
              <span className="lmv-wb-hint">{translate('links.pathEnd')}</span>
            ) : props.path === null ? (
              <Notice kind="warn">{translate('links.pathNone')}</Notice>
            ) : (
              <>
                <span className="lmv-wb-path-count">{translate('links.pathFound', { count: Math.max(0, props.path.length - 1) })}</span>
                <div className="lmv-wb-path-list">
                  {props.path.map((id, index) => (
                    <button key={`${id}-${String(index)}`} type="button" className="lmv-wb-path-node" onClick={() => props.onInspect(id)}>
                      <span className="lmv-wb-path-index">{index + 1}</span>
                      <span>{nodeMap.get(id)?.title ?? id}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
            <div className="lmv-wb-path-actions">
              <span className="lmv-wb-hint">{translate('links.pathHint')}</span>
              <Button variant="ghost" size="sm" onClick={props.onClearPath}>
                {translate('links.pathClear')}
              </Button>
            </div>
          </div>
        ) : null}

        {node === null ? (
          <div className="lmv-wb-detail-empty">
            <Empty title={translate('links.noneSelected')} hint={translate('links.noneSelectedHint')} />
          </div>
        ) : (
          <>
            <div className="lmv-wb-detail-title-row">
              <span className={`lmv-wb-dot lmv-wb-tone-${toneOfType(node.type)}`} aria-hidden="true" />
              <h2 className="lmv-wb-detail-title">{node.title}</h2>
            </div>
            <div className="lmv-wb-detail-badges">
              <Badge kind="plain">{typeLabel(node.type)}</Badge>
              <Badge kind={statusKind(node.status)}>{statusLabel(node.status)}</Badge>
              {node.pinned ? <Badge kind="warn">{translate('detail.pinned')}</Badge> : null}
            </div>
            {node.preview.length === 0 ? null : <p className="lmv-wb-detail-preview">{node.preview}</p>}
            <span className="lmv-wb-detail-meta">
              {translate('links.metaUpdated')} {formatTime(node.updatedAt)}
            </span>
            <div className="lmv-wb-detail-tags">
              {node.tags.length === 0 ? (
                <span className="lmv-wb-hint">{translate('links.noTags')}</span>
              ) : (
                node.tags.map((tag) => (
                  <button key={tag} type="button" className="lmv-wb-tag" onClick={() => props.onPickTag(tag)}>
                    #{tag}
                  </button>
                ))
              )}
            </div>

            <div className="lmv-wb-detail-stats">
              <MiniStat label={translate('links.statOut')} value={node.outDegree} />
              <MiniStat label={translate('links.statIn')} value={node.inDegree} />
              <MiniStat label={translate('links.statAuto')} value={related.auto.length} />
              <MiniStat label={translate('links.statTag')} value={related.shared.length} />
            </div>

            <div className="lmv-wb-detail-actions">
              <Button variant="primary" size="sm" onClick={() => props.onOpen(node.id)}>
                {translate('links.open')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => props.onExplore(node.id)}>
                <Icon name="route" size={13} />
                {translate('links.focusExplore')}
              </Button>
              <button
                type="button"
                className="lmv-wb-icon-btn"
                title={translate('links.locate')}
                aria-label={translate('links.locate')}
                onClick={props.onLocate}
              >
                <Icon name="target" size={14} />
              </button>
            </div>

            <RelationGroup
              title={translate('links.outgoing')}
              empty={translate('links.noOutgoing')}
              rows={related.outgoing.map((edge) => ({
                key: `${edge.source}-${edge.target}`,
                direction: 'out',
                peer: nodeMap.get(edge.target),
                detail: edge.context.trim().length === 0 ? translate('links.noContext') : edge.context,
                kind: 'manual',
                onClick: () => props.onInspect(edge.target),
              }))}
            />
            {related.auto.length === 0 ? null : (
              <RelationGroup
                title={translate('links.autoLinks')}
                empty={translate('links.noAutoLinks')}
                rows={related.auto.map((edge) => {
                  const outgoing = edge.source === node.id
                  const peerId = outgoing ? edge.target : edge.source
                  return {
                    key: `auto-${edge.source}-${edge.target}`,
                    direction: outgoing ? 'out' : 'in',
                    peer: nodeMap.get(peerId),
                    detail: edge.reason ?? translate('links.noContext'),
                    kind: 'auto',
                    onClick: () => props.onInspect(peerId),
                  }
                })}
              />
            )}
            <RelationGroup
              title={translate('links.backlinks')}
              empty={translate('links.noBacklinks')}
              rows={related.backlinks.map((edge) => ({
                key: `${edge.source}-${edge.target}`,
                direction: 'in',
                peer: nodeMap.get(edge.source),
                detail: edge.context.trim().length === 0 ? translate('links.noContext') : edge.context,
                kind: 'manual',
                onClick: () => props.onInspect(edge.source),
              }))}
            />
            {related.shared.length === 0 ? null : (
              <RelationGroup
                title={translate('links.sharedTags')}
                empty={translate('links.noSharedTags')}
                rows={related.shared.map((entry) => ({
                  key: `tag-${entry.peer.id}`,
                  direction: 'tag',
                  peer: entry.peer,
                  detail: `#${entry.tag}`,
                  kind: 'derived',
                  onClick: () => props.onInspect(entry.peer.id),
                }))}
              />
            )}
            {props.compat ? <span className="lmv-wb-hint">{translate('links.compat')}</span> : null}
          </>
        )}
      </div>
    </aside>
  )
}

interface RelationRow {
  key: string
  direction: string
  peer: LinkGraphNode | undefined
  detail: string
  kind: string
  onClick: () => void
}

function RelationGroup(props: { title: string; empty: string; rows: readonly RelationRow[] }): ReactElement {
  const translate = useT()
  return (
    <section className="lmv-wb-rel-group">
      <div className="lmv-wb-rel-head">
        <span className="lmv-kicker">{props.title}</span>
        <span className="lmv-wb-chip-count">{props.rows.length}</span>
      </div>
      {props.rows.length === 0 ? (
        <span className="lmv-wb-hint">{props.empty}</span>
      ) : (
        <div className="lmv-wb-rel-list">
          {props.rows.map((row) => (
            <button key={row.key} type="button" className="lmv-wb-rel" onClick={row.onClick}>
              <span className={`lmv-wb-rel-dir lmv-wb-rel-dir-${row.direction}`} aria-hidden="true">
                {row.direction === 'in' ? '←' : row.direction === 'out' ? '→' : '◇'}
              </span>
              <span className="lmv-wb-rel-main">
                <span className="lmv-wb-rel-title">
                  {row.peer?.title ?? '—'}
                  {row.kind === 'auto' ? <span className="lmv-wb-badge">{translate('links.autoBadge')}</span> : null}
                  {row.kind === 'derived' ? <span className="lmv-wb-badge">{translate('links.derivedBadge')}</span> : null}
                </span>
                <span className="lmv-wb-rel-meta">{row.detail}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
