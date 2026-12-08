/**
 * Overview (记忆总览): everything the vault can say about itself at a glance.
 *
 * Reads only from the real `overview` RPC — no mock data anywhere — and wires
 * the two index actions plus `openVault` to their real routes.
 *
 * Layout follows three rules borrowed from the HIG:
 * 1. one band at the top answers "where am I, is it healthy, what is the one
 *    thing I should press" — so the primary action lives there and nowhere else;
 * 2. numbers that imply an action are separated from numbers that are just
 *    inventory, because mixing the two makes everything look equally urgent;
 * 3. proportions are drawn, not listed — eight equal boxes hide the fact that
 *    one category dominates.
 *
 * @module dsh-longterm-memory/client/views/overview
 */

import { useEffect, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'

import type { CapabilityReport, OverviewResponse, SaveRequest } from '../../shared/protocol.js'
import { CONFIDENCE_LEVELS, MEMORY_TYPES } from '../../shared/types.js'
import type { Confidence, MemoryType } from '../../shared/types.js'
import type { VaultInfo } from '../../shared/types.js'
import { call, useAsync, useMutation } from '../api.js'
import { useT } from '../i18n.js'
import { usePage } from '../page-api.js'
import { Badge, Button, Card, Empty, ErrorNotice, Field, Icon, Loading, Notice, Select, Stat, TagChip, TextArea, TextInput } from '../ui.js'
import { formatTime, splitList, typeLabel } from '../util.js'
import { HitRow } from './hit-row.js'
import { MergeDialog } from './merge.js'

/** One cell of the attention strip. */
function AttnCell(props: {
  value: number
  label: string
  tone?: 'plain' | 'warn' | 'error'
  onClick?: () => void
}): ReactElement {
  const tone = props.tone ?? 'plain'
  const className = `lmv-attn-cell${tone === 'plain' ? '' : ` lmv-attn-${tone}`}`
  const body = (
    <>
      <span className="lmv-attn-value">{props.value}</span>
      <span className="lmv-attn-label">{props.label}</span>
    </>
  )
  if (props.onClick === undefined) return <div className={className}>{body}</div>
  return (
    <button type="button" className={className} onClick={props.onClick}>
      {body}
    </button>
  )
}

const ONBOARDING_DISMISSED_KEY = 'dsh-longterm-memory:onboarding-dismissed'

/** The empty-vault path: one visible action that produces a first memory. */
function QuickCreateMemory(props: { onSaved: () => void; onDismiss: () => void }): ReactElement {
  const page = usePage()
  const translate = useT()
  const save = useMutation((payload: SaveRequest) => call('save', payload))
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [type, setType] = useState<MemoryType>('knowledge')
  const [confidence, setConfidence] = useState<Confidence>('medium')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [tags, setTags] = useState('')

  const submit = async (): Promise<void> => {
    if (summary.trim().length === 0) {
      page.toast(translate('overview.quickCreateNeedText'), 'error')
      return
    }
    const payload: SaveRequest = {
      type,
      title:
        title.trim().length > 0
          ? title.trim()
          : summary.trim().split(/\n/)[0]?.slice(0, 80) ?? translate('overview.quickCreateTitle'),
      summary: summary.trim(),
      tags: splitList(tags),
      confidence,
      importance: 60,
    }
    try {
      const result = await save.run(payload)
      if (result !== undefined) {
        page.toast(translate('overview.quickCreateDone', { id: result.id }), 'ok')
        setTitle('')
        setSummary('')
        setTags('')
        props.onSaved()
      }
    } catch {
      /* rendered from the mutation state */
    }
  }

  return (
    <Card
      title={<><Icon name="spark" />{translate('overview.quickCreateTitle')}</>}
      actions={<Button variant="ghost" onClick={props.onDismiss}>{translate('overview.onboardingDismiss')}</Button>}
    >
      <span className="lmv-subhead">{translate('overview.quickCreateHint')}</span>
      <div className="lmv-form-2">
        <Field label={translate('edit.fieldTitle')}>
          <TextInput value={title} block onChange={setTitle} placeholder={translate('edit.fieldTitle')} />
        </Field>
        <Field label={translate('edit.summary')}>
          <TextArea
            value={summary}
            rows={3}
            onChange={setSummary}
            ariaLabel={translate('edit.summary')}
            placeholder={translate('overview.onboardingStep1')}
          />
        </Field>
      </div>
      <div className="lmv-wrap">
        <Button
          variant="primary"
          disabled={save.busy || summary.trim().length === 0}
          onClick={() => void submit()}
        >
          <Icon name="check" size={14} />
          {save.busy ? translate('overview.quickCreateSaving') : translate('overview.quickCreateSave')}
        </Button>
        <Button variant="ghost" ariaExpanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)}>
          {translate('overview.quickCreateMore')}
        </Button>
      </div>
      {save.error === null ? null : <ErrorNotice error={save.error} />}
      {detailsOpen ? (
        <div className="lmv-fade">
          <div className="lmv-toolbar">
            <Field label={translate('edit.type')}>
              <Select<MemoryType>
                value={type}
                options={MEMORY_TYPES.map((value) => ({ value, label: typeLabel(value) }))}
                onChange={setType}
              />
            </Field>
            <Field label={translate('edit.confidence')}>
              <Select<Confidence>
                value={confidence}
                options={CONFIDENCE_LEVELS.map((value) => ({ value, label: translate('confidence.' + value) }))}
                onChange={setConfidence}
              />
            </Field>
            <Field label={translate('edit.tags')}>
              <TextInput value={tags} onChange={setTags} placeholder={translate('common.comma')} />
            </Field>
          </div>
        </div>
      ) : null}
    </Card>
  )
}


/** Old Hosts predate advisory health; degrade that field instead of crashing the page. */
function normalizeOverview(value: OverviewResponse | null): OverviewResponse | null {
  if (value === null) return null
  const wire = value as OverviewResponse & Partial<Pick<OverviewResponse, 'health'>>
  return {
    ...value,
    health: {
      stale: wire.health?.stale ?? [],
      similar: wire.health?.similar ?? [],
    },
  }
}

/** Render the overview pane. */
export function OverviewView(props: { vault: VaultInfo; capabilities: CapabilityReport }): ReactElement {
  const page = usePage()
  const translate = useT()
  const overview = useAsync(() => call('overview', {}), [])
  const rebuild = useMutation(() => call('rebuildIndex', {}))
  const sync = useMutation(() => call('syncIndex', {}))
  const openVault = useMutation(() => call('openVault', {}))
  const [openNotice, setOpenNotice] = useState<{ opened: boolean; detail: string } | null>(null)
  const [onboardingDismissed, setOnboardingDismissed] = useState(false)
  // Duplicate pair the user chose to reconcile from the health card. Null = closed.
  const [mergeIds, setMergeIds] = useState<string[] | null>(null)

  useEffect(() => {
    try {
      setOnboardingDismissed(window.localStorage.getItem(ONBOARDING_DISMISSED_KEY) === '1')
    } catch {
      /* private browsing without storage is still usable */
    }
  }, [])


  const data = normalizeOverview(overview.data)
  const vault = data?.vault ?? props.vault
  const busy = data?.busy === true || rebuild.busy || sync.busy

  const refresh = (): void => {
    overview.reload()
    page.refreshStatus()
  }

  const doRebuild = async (): Promise<void> => {
    try {
      const result = await rebuild.run()
      if (result !== undefined) {
        page.toast(
          `${translate('overview.rebuildDone', {
            records: result.records,
            repaired: result.repairedFiles,
            ms: result.tookMs,
          })}${result.quarantined.length > 0 ? ` — ${translate('manage.quarantined')}: ${String(result.quarantined.length)}` : ''}`,
          'ok',
        )
      }
      refresh()
    } catch {
      /* rendered from the mutation state */
    }
  }

  const doSync = async (): Promise<void> => {
    try {
      const result = await sync.run()
      if (result !== undefined) {
        page.toast(
          translate('overview.syncDone', {
            added: result.added.length,
            updated: result.updated.length,
            removed: result.removed.length,
            unchanged: result.unchanged,
          }),
          'ok',
        )
      }
      refresh()
    } catch {
      /* rendered from the mutation state */
    }
  }

  const doOpen = async (): Promise<void> => {
    try {
      const result = await openVault.run()
      if (result !== undefined) setOpenNotice(result)
    } catch {
      /* rendered from the mutation state */
    }
  }

  const tagList = data?.tags ?? []
  const stats = vault.stats
  const needsWork = stats.pending + stats.conflicts + stats.stale + stats.outOfSync
  const busyNow = busy || overview.loading
  const isEmptyVault = stats.total === 0
  const showOnboarding = isEmptyVault && !onboardingDismissed

  const dismissOnboarding = (): void => {
    setOnboardingDismissed(true)
    try {
      window.localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1')
    } catch {
      /* localStorage is optional */
    }
  }


  // The distribution only draws categories that exist; an all-zero vault gets a
  // hint instead of eight invisible bars.
  const typeRows = MEMORY_TYPES.map((type) => ({ type, count: stats.byType[type] ?? 0 })).filter(
    (row) => row.count > 0,
  )
  const typeMax = typeRows.reduce((max, row) => Math.max(max, row.count), 0)

  // A memory that was just created is not "recently updated" news: showing the
  // same row in both cards made the page look like it had twice as much to do.
  const createdIds = new Set((data?.recentCreated ?? []).map((hit) => hit.record.id))
  const recentBlocks: { key: string; title: string; empty: string; rows: OverviewResponse['recentCreated'] }[] = [
    { key: 'created', title: translate('overview.recentCreated'), empty: translate('overview.recentCreatedEmpty'), rows: data?.recentCreated ?? [] },
    {
      key: 'updated',
      title: translate('overview.recentUpdated'),
      empty: translate('overview.recentUpdatedEmpty'),
      rows: (data?.recentUpdated ?? []).filter((hit) => !createdIds.has(hit.record.id)),
    },
    { key: 'pending', title: translate('overview.pendingList'), empty: translate('overview.pendingListEmpty'), rows: data?.pending ?? [] },
    { key: 'problems', title: translate('overview.problemsList'), empty: translate('overview.problemsListEmpty'), rows: data?.problems ?? [] },
  ]

  /** A time-of-day greeting plus the one sentence that matters today. */
  const hour = new Date().getHours()
  const greeting =
    hour < 5
      ? translate('overview.greetNight')
      : hour < 11
        ? translate('overview.greetMorning')
        : hour < 14
          ? translate('overview.greetNoon')
          : hour < 18
            ? translate('overview.greetAfternoon')
            : translate('overview.greetEvening')
  const headline =
    stats.pending > 0
      ? translate('overview.heroPending', { count: stats.pending })
      : stats.conflicts > 0
        ? translate('overview.heroConflicts', { count: stats.conflicts })
        : stats.total === 0
          ? translate('overview.heroEmpty')
          : translate('overview.heroCalm', { count: stats.total })

  /** Error notices from the three mutations, stacked in one place. */
  const mutationErrors: ReactNode[] = []
  if (rebuild.error !== null) mutationErrors.push(<ErrorNotice key="rebuild" error={rebuild.error} />)
  if (sync.error !== null) mutationErrors.push(<ErrorNotice key="sync" error={sync.error} />)
  if (openVault.error !== null) mutationErrors.push(<ErrorNotice key="open" error={openVault.error} />)

  return (
    <div className="lmv-main">
      <section className="lmv-hero">
        <div className="lmv-hero-main">
          <span className="lmv-kicker">{greeting}</span>
          <h2 className="lmv-hero-title">{headline}</h2>
          <span className="lmv-hero-path" title={vault.path}>
            <Icon name="book" size={13} />
            {vault.path}
          </span>
          <div className="lmv-hero-facts">
            <Badge kind={vault.initialized ? 'ok' : 'error'}>
              {vault.initialized ? translate('common.enabled') : translate('common.disabled')}
            </Badge>
            <Badge kind={vault.obsidianVault ? 'brand' : 'plain'}>
              Obsidian: {vault.obsidianVault ? translate('common.yes') : translate('common.no')}
            </Badge>
            <Badge kind={vault.index.healthy ? 'ok' : 'warn'}>
              {vault.index.healthy
                ? translate('overview.indexHealthyYes')
                : translate('overview.indexHealthyNo')}
            </Badge>
          </div>
        </div>
        <div className="lmv-hero-actions">
          <Button variant="primary" disabled={busy} onClick={() => void doSync()}>
            <Icon name="refresh" />
            {translate('overview.sync')}
          </Button>
          <Button disabled={busy} onClick={() => void doRebuild()}>
            {translate('overview.rebuild')}
          </Button>
          <Button variant="ghost" disabled={openVault.busy} onClick={() => void doOpen()}>
            {translate('manage.openVault')}
          </Button>
        </div>
        {busy ? (
          <div className="lmv-hero-full">
            <Loading label={translate('overview.busy')} />
          </div>
        ) : null}
        {mutationErrors.length === 0 ? null : <div className="lmv-hero-full lmv-stack">{mutationErrors}</div>}
        {openNotice === null ? null : (
          <div className="lmv-hero-full">
            <Notice kind={openNotice.opened ? 'ok' : 'warn'}>{openNotice.detail}</Notice>
          </div>
        )}
      </section>

      {showOnboarding ? (
        <section className="lmv-onboarding">
          <div className="lmv-onboarding-copy">
            <span className="lmv-kicker">{translate('overview.onboardingTitle')}</span>
            <p className="lmv-prose-p">{translate('overview.onboardingIntro')}</p>
            <ol className="lmv-onboarding-steps">
              <li>{translate('overview.onboardingStep1')}</li>
              <li>{translate('overview.onboardingStep2')}</li>
              <li>{translate('overview.onboardingStep3')}</li>
            </ol>
          </div>
          <div className="lmv-onboarding-actions">
            <Badge kind="brand">{translate('overview.emptyAction')}</Badge>
            <Button variant="ghost" onClick={dismissOnboarding}>{translate('overview.onboardingDismiss')}</Button>
          </div>
        </section>
      ) : null}

      {showOnboarding ? <QuickCreateMemory onSaved={refresh} onDismiss={dismissOnboarding} /> : null}

      {/* Nothing needs you → one quiet line, not a card built around a sentence.
          The card only appears once there is a grid worth framing. */}
      {overview.error === null && !overview.loading && needsWork === 0 ? (
        <div className="lmv-clear">
          <Icon name="check" size={14} />
          <span>{translate('overview.attentionClear')}</span>
        </div>
      ) : (
      <Card
        title={
          <>
            <Icon name="bolt" />
            {translate('overview.attention')}
          </>
        }
        actions={
          data === null || data.outOfSync.length === 0 ? null : (
            <Badge kind="warn">{translate('overview.outOfSync')}</Badge>
          )
        }
      >
        {overview.error === null ? null : <ErrorNotice error={overview.error} onRetry={overview.reload} />}
        {overview.loading && data === null ? (
          <Loading />
        ) : (
          <div className="lmv-attn">
            <AttnCell
              value={stats.pending}
              label={translate('overview.pending')}
              tone={stats.pending > 0 ? 'warn' : 'plain'}
              onClick={() => {
                page.openInbox()
              }}
            />
            <AttnCell
              value={stats.conflicts}
              label={translate('overview.problems')}
              tone={stats.conflicts > 0 ? 'error' : 'plain'}
            />
            <AttnCell
              value={stats.stale}
              label={translate('overview.stale')}
              tone={stats.stale > 0 ? 'warn' : 'plain'}
            />
            <AttnCell
              value={stats.outOfSync}
              label={translate('overview.outOfSync')}
              tone={stats.outOfSync > 0 ? 'warn' : 'plain'}
            />
          </div>
        )}
      </Card>
      )}

            {data?.health !== undefined && (data.health.stale.length > 0 || data.health.similar.length > 0) ? (
        <Card
          title={<><Icon name="shield" />{translate('overview.healthTitle')}</>}
          actions={<Badge kind="warn">{data.health.stale.length + data.health.similar.length}</Badge>}
        >
          <span className="lmv-subhead">{translate('overview.healthCopy')}</span>
          {data.health.stale.length === 0 ? null : (
            <div className="lmv-stack">
              <span className="lmv-field-label">{translate('overview.healthStale')} · {translate('overview.healthStaleHint')}</span>
              <div className="lmv-list">
                {data.health.stale.map((hit) => (
                  <div key={hit.record.id} className="lmv-row">
                    <span className="lmv-row-main">
                      <span className="lmv-row-title">{hit.record.title}</span>
                      <span className="lmv-meta">{translate('detail.updatedAt')}: {formatTime(hit.record.updatedAt)}</span>
                    </span>
                    <Button variant="ghost" onClick={() => page.openMemory(hit.record.id)}>
                      {translate('overview.healthReview')}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {data.health.similar.length === 0 ? null : (
            <div className="lmv-stack">
              <span className="lmv-field-label">{translate('overview.healthSimilar')} · {translate('overview.healthSimilarHint')}</span>
              <div className="lmv-list">
                {data.health.similar.map((pair) => (
                  <div key={pair.left.record.id + ':' + pair.right.record.id} className="lmv-row">
                    <span className="lmv-row-main">
                      <span className="lmv-row-title">{pair.left.record.title} ↔ {pair.right.record.title}</span>
                      <span className="lmv-meta">{translate('overview.healthSimilarity', { value: Math.round(pair.similarity * 100) })}</span>
                    </span>
                    <Button variant="ghost" onClick={() => page.openMemory(pair.left.record.id)}>
                      {translate('overview.healthReview')}
                    </Button>
                    <Button onClick={() => setMergeIds([pair.left.record.id, pair.right.record.id])}>
                      {translate('overview.healthMerge')}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      ) : null}

      <Card
          title={
            <>
              <Icon name="overview" />
              {translate('overview.ledger')}
            </>
          }
          actions={
            <Badge kind="brand">
              {translate('overview.indexCount')}: {vault.index.count}
            </Badge>
          }
        >
          <div className="lmv-grid">
            <Stat icon="book" label={translate('overview.total')} value={stats.total} />
            <Stat icon="star" label={translate('overview.pinned')} value={stats.pinned} />
            <Stat icon="inbox" label={translate('overview.archived')} value={stats.archived} />
            <Stat
              icon="refresh"
              label={translate('overview.outOfSync')}
              value={stats.outOfSync}
              tone={stats.outOfSync > 0 ? 'warn' : 'plain'}
            />
          </div>
          <div className="lmv-kv">
            <span className="lmv-kv-key">{translate('overview.indexBuiltAt')}</span>
            <span className="lmv-kv-val">{formatTime(vault.index.builtAt)}</span>
            <span className="lmv-kv-key">{translate('overview.indexPath')}</span>
            <span className="lmv-kv-val lmv-mono">{vault.index.path}</span>
          </div>
          {data !== null && data.outOfSync.length > 0 ? (
            <>
              <span className="lmv-field-label">{translate('overview.outOfSyncList')}</span>
              <div className="lmv-list">
                {data.outOfSync.map((path) => (
                  <span key={path} className="lmv-mono">
                    {path}
                  </span>
                ))}
              </div>
            </>
          ) : null}
        </Card>


      <div className="lmv-grid-2">
        <Card
          title={
            <>
              <Icon name="star" />
              {translate('overview.byType')}
            </>
          }
          actions={busyNow ? null : <Badge kind="plain">{String(typeRows.length)}</Badge>}
        >
          {overview.loading && data === null ? (
            <Loading />
          ) : typeRows.length === 0 ? (
            <Empty
              icon="spark"
              title={translate('overview.noStats')}
              hint={translate('overview.distEmpty')}
              action={<span className="lmv-meta">{translate('overview.emptyAction')}</span>}
            />
          ) : (
            <div className="lmv-dist">
              {typeRows.map((row) => (
                <div key={row.type} className={`lmv-dist-row${row.count === 0 ? ' lmv-dist-zero' : ''}`}>
                  <span className="lmv-dist-label">{typeLabel(row.type)}</span>
                  <span className="lmv-dist-track">
                    <span
                      className="lmv-dist-fill"
                      // The unit matters: `width: "50"` is invalid CSS and silently
                      // made every bar full-width.
                      style={{ width: `${String(Math.max(4, Math.round((row.count / Math.max(1, typeMax)) * 100)))}%` }}
                    />
                  </span>
                  <span className="lmv-dist-value">{row.count}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card
          title={
            <>
              <Icon name="manage" />
              {translate('overview.tags')}
            </>
          }
          actions={tagList.length === 0 ? null : <span className="lmv-subhead">{translate('overview.tagsHint')}</span>}
        >
          {tagList.length === 0 ? (
            <Empty icon="manage" title={translate('overview.tags')} hint={translate('overview.tagsEmptyHint')} />
          ) : (
            <div className="lmv-chips lmv-chips-scroll">
              {tagList.map((entry) => (
                <TagChip
                  key={entry.tag}
                  tag={entry.tag}
                  count={entry.count}
                  onClick={() => {
                    page.searchTag(entry.tag)
                  }}
                />
              ))}
            </div>
          )}
        </Card>
      </div>

      {data !== null && data.recallAudit !== undefined && data.recallAudit.length > 0 ? (
        <Card
          title={<><Icon name="clock" />{translate('overview.recallAudit')}</>}
          actions={<Badge kind="plain">{String(data.recallAudit.length)}</Badge>}
        >
          <span className="lmv-subhead">{translate('overview.recallAuditHint')}</span>
          <div className="lmv-list">
            {data.recallAudit.map((entry) => (
              <div key={entry.at + entry.sessionId + entry.mode} className="lmv-row">
                <span className="lmv-row-main">
                  <span className="lmv-row-title">
                    {entry.mode === 'standing' ? translate('overview.recallStanding') : translate('overview.recallQuery')}
                  </span>
                  <span className="lmv-meta">
                    <Badge kind="plain">
                      {String(entry.memoryIds.length)} {translate('overview.recallMemories')}
                    </Badge>
                    <span>{String(entry.usedTokens)} tokens</span>
                    {entry.project === undefined
                      ? <Badge kind="plain">{translate('common.global')}</Badge>
                      : <span className="lmv-mono">{entry.project}</span>}
                    <span>{formatTime(entry.at)}</span>
                    <span className="lmv-mono">session {entry.sessionId}</span>
                  </span>
                  {entry.reasons.length === 0 ? null : (
                    <span className="lmv-row-preview">{entry.reasons.join(' · ')}</span>
                  )}
                  {entry.memories === undefined || entry.memories.length === 0 ? (
                    <span className="lmv-wrap">
                      {entry.memoryIds.map((id) => (
                        <Button key={id} size="sm" variant="ghost" onClick={() => page.openMemory(id)}>
                          <Icon name="search" size={13} />
                          <span className="lmv-mono">{id.slice(0, 26)}</span>
                        </Button>
                      ))}
                    </span>
                  ) : (
                    <span className="lmv-wrap">
                      {entry.memories.map((memory) => (
                        <Button
                          key={memory.id}
                          size="sm"
                          variant="ghost"
                          disabled={!memory.present}
                          onClick={() => page.openMemory(memory.id)}
                          title={memory.present ? memory.id : translate('overview.recallMissing')}
                        >
                          <Icon name="book" size={13} />
                          {memory.title}
                        </Button>
                      ))}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {data !== null && recentBlocks.some((block) => block.rows.length > 0) ? (
        <div className="lmv-grid-wide">
          {recentBlocks.filter((block) => block.rows.length > 0).map((block) => (
            <Card
              key={block.key}
              title={block.title}
              actions={<Badge kind="plain">{String(block.rows.length)}</Badge>}
            >
              <div className="lmv-list">
                {block.rows.map((hit) => (
                  <HitRow
                    key={hit.record.id}
                    hit={hit}
                    selected={page.selection.includes(hit.record.id)}
                    onToggleSelect={() => {
                      page.toggleSelect(hit.record.id)
                    }}
                    onOpen={() => {
                      page.openMemory(hit.record.id)
                    }}
                  />
                ))}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Empty icon="spark" title={translate('overview.quietTitle')} hint={translate('overview.quietHint')} />
      )}

      <details className="lmv-overview-more">
        <summary>{translate('overview.moreDetails')}</summary>
        <div className="lmv-overview-more-body">
      <Card
        title={
          <>
            <Icon name="diagnostics" />
            {translate('overview.capabilities')}
          </>
        }
        actions={
          <Badge kind="plain">
            {translate('cap.registeredTools')}: {String(props.capabilities.registeredTools.length)}
          </Badge>
        }
      >
        <div className="lmv-wrap">
          <Badge kind={props.capabilities.filesystem ? 'ok' : 'error'}>{translate('cap.filesystem')}</Badge>
          <Badge kind={props.capabilities.webServer ? 'ok' : 'error'}>{translate('cap.webServer')}</Badge>
          <Badge kind={props.capabilities.systemPrompt ? 'ok' : 'warn'}>{translate('cap.systemPrompt')}</Badge>
          <Badge kind={props.capabilities.tools ? 'ok' : 'warn'}>{translate('cap.tools')}</Badge>
          <Badge kind={props.capabilities.sessionEvents ? 'ok' : 'warn'}>{translate('cap.sessionEvents')}</Badge>
          <Badge kind={props.capabilities.llmExtraction ? 'ok' : 'plain'}>{translate('cap.llmExtraction')}</Badge>
        </div>
        <div className="lmv-kv">
          <span className="lmv-kv-key">{translate('cap.registeredTools')}</span>
          <span className="lmv-kv-val lmv-mono">
            {props.capabilities.registeredTools.length === 0
              ? translate('common.none')
              : props.capabilities.registeredTools.join(', ')}
          </span>
        </div>
        {Object.keys(props.capabilities.notes).length === 0 ? null : (
          <div className="lmv-list">
            <span className="lmv-field-label">{translate('overview.notes')}</span>
            {Object.entries(props.capabilities.notes).map(([key, note]) => (
              <Notice key={key} kind="warn">
                {key}: {note}
              </Notice>
            ))}
          </div>
        )}
      </Card>

        </div>
      </details>

      {mergeIds === null ? null : (
        <MergeDialog
          ids={mergeIds}
          onClose={() => setMergeIds(null)}
          onDone={(id) => {
            setMergeIds(null)
            page.toast(translate('merge.done', { id }), 'ok')
            refresh()
          }}
        />
      )}
    </div>
  )
}
