/**
 * Recall Lab: run the retriever and show *why* it returned what it returned.
 *
 * Two things this panel refuses to do:
 *
 * 1. It never claims to be what a live session saw. What it runs is a Vault-level
 *    preview with the scopes a desktop session would have; a real injection is
 *    listed separately under "运行时记录" and comes from the Host's own trace
 *    buffer, after the Owner Gate.
 * 2. It never dresses up a disabled channel. Semantic recall is off unless the user
 *    configures a loopback embedding endpoint, so the switch shows off and produces
 *    no rows — no placeholder results, no fake score.
 *
 * The explanation column is the point of the panel: a memory that arrived through
 * a relation says which seed, which direction, manual or inferred, and the stored
 * reason.
 *
 * @module dsh-longterm-memory/client/views/recall-lab
 */

import { useState } from 'react'
import type { ReactElement } from 'react'

import type { RpcResultMap } from '../../shared/protocol.js'
import type { RecallStrategy } from '../../shared/recall-fusion.js'
import type { RecallTrace } from '../../shared/recall-trace.js'
import { call, useAsync } from '../api.js'
import { useT } from '../i18n.js'
import { usePage } from '../page-api.js'
import { Badge, Button, Card, Collapse, DisclosureChevron, Empty, Icon, Stat, TextInput } from '../ui.js'
import { formatTime, shortId } from '../util.js'

type RpcPreview = RpcResultMap['previewRecall']

const STRATEGIES: readonly RecallStrategy[] = ['hybrid', 'legacy']

/** One channel dot: enabled, disabled, or unavailable in this build. */
function ChannelDot(props: { label: string; state: 'on' | 'off' }): ReactElement {
  return (
    <span className={`lmv-lab-ch lmv-lab-ch-${props.state}`}>
      <span className="lmv-lab-dot" aria-hidden="true" />
      {props.label}
    </span>
  )
}

/**
 * A relation reads as "title → title", not as two truncated ids.
 *
 * Names come from the same trace, so an endpoint that is not already a seed or a
 * candidate falls back to its id rather than triggering a lookup that could reveal
 * something outside the scope.
 */
function relationText(
  translate: ReturnType<typeof useT>,
  relation: NonNullable<RecallTrace['candidates'][number]['relation']>,
  names: ReadonlyMap<string, string>,
): string {
  const kind = relation.kind === 'manual' ? translate('lab.relation.manual') : translate('lab.relation.auto')
  const direction =
    relation.direction === 'incoming' ? translate('lab.relation.incoming') : translate('lab.relation.outgoing')
  const arrow = relation.direction === 'incoming' ? '←' : '→'
  const from = names.get(relation.fromId) ?? shortId(relation.fromId, 14)
  const to = names.get(relation.toId) ?? shortId(relation.toId, 14)
  const base = `${kind}·${direction} ${from} ${arrow} ${to}`
  return relation.reason === undefined ? base : `${base} — ${relation.reason}`
}

/** id → display title, from a trace's own rows. */
function nameMap(trace: RecallTrace): Map<string, string> {
  const map = new Map<string, string>()
  for (const seed of trace.seeds) if (seed.title !== undefined) map.set(seed.memoryId, seed.title)
  for (const candidate of trace.candidates) {
    if (candidate.title !== undefined) map.set(candidate.memoryId, candidate.title)
  }
  return map
}

/** The trace table shown under both the preview and the runtime list. */
function TraceTable(props: { trace: RecallTrace; showExcluded: boolean }): ReactElement {
  const translate = useT()
  const names = nameMap(props.trace)
  const rows = props.showExcluded
    ? props.trace.candidates
    : props.trace.candidates.filter((candidate) => candidate.included)
  if (rows.length === 0) {
    return <Empty icon="search" title={translate('lab.noCandidates')} hint={translate('lab.noCandidatesHint')} />
  }
  return (
    <div className="lmv-lab-trace">
      {rows.map((candidate) => (
        <div key={candidate.memoryId} className={`lmv-lab-row${candidate.included ? '' : ' lmv-lab-row-out'}`}>
          <span className="lmv-lab-rank">{String(candidate.rank)}</span>
          <span className="lmv-lab-main">
            <span className="lmv-lab-title">
              <span className="lmv-lab-name">{candidate.title ?? shortId(candidate.memoryId, 22)}</span>
              {candidate.channels.map((channel) => (
                <Badge key={channel} kind={channel === 'graph' || channel === 'semantic' ? 'brand' : 'plain'}>
                  {translate(`lab.channel.${channel}`)}
                </Badge>
              ))}
              {candidate.included ? null : <Badge kind="warn">{translate('lab.excluded')}</Badge>}
              {candidate.validity === undefined ? null : (
                <Badge kind="warn">{translate(`lab.validity.${candidate.validity}`)}</Badge>
              )}
              {candidate.sourceTrust === undefined ? null : (
                <Badge kind="plain">{translate(`lab.trust.${candidate.sourceTrust}`)}</Badge>
              )}
            </span>
            {candidate.relation === undefined ? null : (
              <span className="lmv-lab-relation">{relationText(translate, candidate.relation, names)}</span>
            )}
          </span>
          <span className="lmv-lab-score">{candidate.rrf.toFixed(3)}</span>
        </div>
      ))}
    </div>
  )
}

/** The whole panel. */
export function RecallLabCard(): ReactElement {
  const translate = useT()
  const page = usePage()
  const [query, setQuery] = useState('')
  const [strategy, setStrategy] = useState<RecallStrategy>('hybrid')
  const [showExcluded, setShowExcluded] = useState(false)
  const [runAt, setRunAt] = useState(0)
  const [preview, setPreview] = useState<RpcPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  const traces = useAsync(() => call('recallTraceList', { limit: 8 }), [runAt])

  const run = (): void => {
    setBusy(true)
    setError(null)
    void (async () => {
      try {
        const result = await call('previewRecall', { query, limit: 8, mode: 'injection', strategy })
        setPreview(result)
        setRunAt(Date.now())
        traces.reload()
      } catch (caught) {
        setError(caught)
      } finally {
        setBusy(false)
      }
    })()
  }

  const trace = preview?.trace ?? null
  const sourceOf = (name: 'lexical' | 'graph' | 'semantic'): RecallTrace['sources'][number] | undefined =>
    trace?.sources.find((source) => source.name === name)

  return (
    <Card
      title={<><Icon name="target" />{translate('lab.title')}</>}
      actions={<Badge kind="plain">{translate('lab.previewBadge')}</Badge>}
    >
      <span className="lmv-meta">{translate('lab.hint')}</span>

      <div className="lmv-lab-bar">
        <TextInput
          value={query}
          placeholder={translate('lab.placeholder')}
          onChange={setQuery}
        />
        <Button variant="primary" disabled={busy} onClick={run}>
          <Icon name="search" />
          {busy ? translate('lab.running') : translate('lab.run')}
        </Button>
      </div>

      <div className="lmv-lab-bar">
        <span className="lmv-lab-seg" role="group" aria-label={translate('lab.strategy')}>
          {STRATEGIES.map((option) => (
            <button
              key={option}
              type="button"
              className={`lmv-lab-seg-btn${strategy === option ? ' is-on' : ''}`}
              onClick={() => {
                setStrategy(option)
              }}
            >
              {translate(`lab.strategy.${option}`)}
            </button>
          ))}
        </span>
        <span className="lmv-lab-channels">
          <ChannelDot label={translate('lab.channel.lexical')} state={sourceOf('lexical')?.status === 'used' ? 'on' : 'off'} />
          <ChannelDot label={translate('lab.channel.graph')} state={sourceOf('graph')?.status === 'used' ? 'on' : 'off'} />
          <ChannelDot label={translate('lab.channel.semantic')} state={sourceOf('semantic')?.status === 'used' ? 'on' : 'off'} />
          {sourceOf('semantic')?.status === 'used' ? (
            <span className="lmv-meta">
              {translate('lab.sourceUsed', {
                count: sourceOf('semantic')?.candidateCount ?? 0,
                ms: sourceOf('semantic')?.elapsedMs ?? 0,
              })}
            </span>
          ) : (
            <span className="lmv-meta">{translate('lab.semanticOff')}</span>
          )}
        </span>
      </div>

      {error === null ? null : <span className="lmv-notice lmv-notice-error">{translate('lab.failed')}</span>}

      {trace === null ? (
        <Empty icon="target" title={translate('lab.idleTitle')} hint={translate('lab.idleHint')} />
      ) : (
        <>
          <div className="lmv-lab-stats">
            <Stat label={translate('lab.tokens')} value={`${String(trace.usedTokens)} / ${String(trace.budgetTokens)}`} />
            <Stat label={translate('lab.candidates')} value={trace.candidates.length + trace.omittedCount} />
            <Stat label={translate('lab.included')} value={trace.includedIds.length} />
            <Stat label={translate('lab.elapsed')} value={`${trace.elapsedMs.toFixed(1)} ms`} />
          </div>

          {trace.fallback === undefined ? null : (
            <span className="lmv-meta">{translate(`lab.fallback.${trace.fallback}`)}</span>
          )}

          <div className="lmv-lab-cols">
            <div className="lmv-lab-col">
              <span className="lmv-lab-col-title">{translate('lab.results')}</span>
              <TraceTable trace={trace} showExcluded={showExcluded} />
            </div>
            <div className="lmv-lab-col">
              <span className="lmv-lab-col-title">{translate('lab.seeds')}</span>
              {trace.seeds.length === 0 ? (
                <span className="lmv-meta">{translate('lab.noSeeds')}</span>
              ) : (
                <div className="lmv-lab-seeds">
                  {trace.seeds.map((seed) => (
                    <span key={seed.memoryId} className="lmv-lab-seed">
                      <span className="lmv-lab-rank">{String(seed.rank)}</span>
                      <span className="lmv-lab-name">{seed.title ?? shortId(seed.memoryId, 26)}</span>
                    </span>
                  ))}
                </div>
              )}
              <span className="lmv-lab-col-title">{translate('lab.sources')}</span>
              <div className="lmv-lab-seeds">
                {trace.sources.map((source) => (
                  <span key={source.name} className="lmv-lab-source">
                    <span>{translate(`lab.channel.${source.name}`)}</span>
                    <span className="lmv-meta">
                      {source.status === 'used'
                        ? translate('lab.sourceUsed', { count: source.candidateCount, ms: source.elapsedMs })
                        : translate('lab.sourceOff')}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="lmv-lab-bar">
            <Button variant="ghost" onClick={() => { setShowExcluded(!showExcluded) }}>
              <DisclosureChevron open={showExcluded} />
              {showExcluded ? translate('lab.hideExcluded') : translate('lab.showExcluded', { count: trace.omittedCount + trace.candidates.filter((c) => !c.included).length })}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                const firstSeed = trace.seeds[0]?.memoryId
                if (firstSeed !== undefined) page.openLinks(firstSeed)
              }}
              disabled={trace.seeds.length === 0}
            >
              <Icon name="links" />
              {translate('lab.openGraph')}
            </Button>
          </div>
        </>
      )}

      <hr className="lmv-hr" />
      <span className="lmv-lab-col-title">{translate('lab.runtime')}</span>
      <span className="lmv-meta">{translate('lab.runtimeHint')}</span>
      {traces.data === null || traces.data.traces.length === 0 ? (
        <span className="lmv-meta">{translate('lab.runtimeEmpty')}</span>
      ) : (
        <div className="lmv-lab-runtimes">
          {traces.data.traces.map((entry) => (
            <RuntimeRow key={entry.id} trace={entry} />
          ))}
        </div>
      )}
    </Card>
  )

  function RuntimeRow(props: { trace: RecallTrace }): ReactElement {
    const [open, setOpen] = useState(false)
    const entry = props.trace
    const lexical = entry.sources.find((source) => source.name === 'lexical')?.candidateCount ?? 0
    const graph = entry.sources.find((source) => source.name === 'graph')?.candidateCount ?? 0
    return (
      <div className="lmv-lab-runtime">
        <button
          type="button"
          className="lmv-lab-runtime-head"
          onClick={() => { setOpen(!open) }}
        >
          <DisclosureChevron open={open} />
          <span className="lmv-meta">{formatTime(entry.at)}</span>
          <Badge kind={entry.mode === 'injection' ? 'brand' : 'plain'}>{translate(`lab.mode.${entry.mode}`)}</Badge>
          <span className="lmv-meta">
            {translate('lab.runtimeSummary', {
              included: entry.includedIds.length,
              tokens: entry.usedTokens,
              lexical,
              graph,
            })}
          </span>
        </button>
        <Collapse open={open}>
          <TraceTable trace={entry} showExcluded />
        </Collapse>
      </div>
    )
  }
}
