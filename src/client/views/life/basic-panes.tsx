/**
 * Overview, sharing, review, privacy, and diagnostics panes for the Companion centre.
 *
 * @module dsh-longterm-memory/client/views/life/basic-panes
 */
import { useState } from 'react'
import type { ReactElement } from 'react'

import { call, useAsync, useMutation } from '../../api.js'
import { useT } from '../../i18n.js'
import {
  Button, Card, Checkbox, Empty, Icon, KvList, Loading, Notice, Select, Skeleton,
} from '../../ui.js'
import type { PluginSettings, RpcResultMap, VisibilityReviewRow } from '../../../shared/protocol.js'
import type { MemoryVisibility } from '../../../shared/types.js'
import { PaneError, VISIBILITY_OPTIONS } from './shared.js'
export function OverviewPane(): ReactElement {
  const t = useT()
  const status = useAsync(() => call('status', {}), [])
  const owner = useAsync(() => call('ownerBindingStatus', {}), [])
  const companion = useAsync(() => call('companionStatus', {}), [])
  if (status.loading) return <Loading label={t('common.loading')} />
  if (status.error !== null) return <PaneError error={status.error} onRetry={status.reload} />
  return (
    <Card title={t('life.overview.title')}>
      <KvList items={[
        { key: t('life.overview.vault'), value: status.data?.vault?.path ?? '—' },
        { key: t('life.overview.memories'), value: status.data?.vault?.stats?.total ?? '—' },
        { key: t('life.overview.owner'), value: owner.data?.bound === true ? t('life.common.bound') : t('life.common.unbound') },
        { key: t('life.overview.persona'), value: companion.data === null ? t('life.common.unavailable')
          : companion.data.usingDefault ? t('life.common.default') : companion.data.documents.name },
      ]} />
      {owner.data?.bound !== true ? <Notice kind="warn">{t('life.overview.needBinding')}</Notice> : null}
    </Card>
  )
}

export function SharingPane(props: { onChanged: () => void }): ReactElement {
  const t = useT()
  const state = useAsync(() => call('visibilityReview', {}), [])
  const apply = useMutation((id: string, visibility: MemoryVisibility) =>
    call('setVisibility', { id, visibility, reason: '用户在共享记忆页面逐条确认' }))
  const [choices, setChoices] = useState<Record<string, MemoryVisibility>>({})

  if (state.loading) return <Skeleton variant="rows" count={4} />
  if (state.error !== null) return <PaneError error={state.error} onRetry={state.reload} />
  const review: RpcResultMap['visibilityReview'] = state.data ?? {
    rows: [],
    byVisibility: { shared: 0, 'desktop-private': 0, 'qq-private': 0, 'wechat-private': 0 },
  }
  const rows: readonly VisibilityReviewRow[] = review.rows
  return (
    <Card
      title={<><Icon name="sharing" />{t('life.sharing.title')}</>}
      actions={
        <>
          <span className="lmv-badge lmv-badge-brand">{`${t('life.sharing.shared')} ${String(review.byVisibility.shared)}`}</span>
          <span className="lmv-badge">{`${t('life.sharing.desktopPrivate')} ${String(review.byVisibility['desktop-private'])}`}</span>
          <span className="lmv-badge">{`${t('life.sharing.qqPrivate')} ${String(review.byVisibility['qq-private'])}`}</span>
          <span className="lmv-badge">{`${t('life.sharing.wechatPrivate')} ${String(review.byVisibility['wechat-private'])}`}</span>
        </>
      }
    >
      <Notice kind="warn">{t('life.sharing.warning')}</Notice>
      {apply.error !== null ? <PaneError error={apply.error} /> : null}
      {rows.length === 0 ? (
        <Empty icon="shield" title={t('life.sharing.empty')} hint={t('life.sharing.emptyHint')} />
      ) : null}
      {rows.map((row) => {
        const choice = choices[row.id] ?? row.visibility
        const changed = choice !== row.visibility
        return (
          <div key={row.id} className={`lmv-row${changed ? ' lmv-row-on' : ''}`}>
            <span className="lmv-row-main">
              <span className="lmv-row-title" title={row.id}>{row.title}</span>
              <span className="lmv-meta">
                <span className="lmv-mono">{row.id}</span>
                {changed ? <span className="lmv-badge lmv-badge-warn">{t('life.sharing.pending')}</span> : null}
              </span>
            </span>
            <Select
              value={choice}
              ariaLabel={`${row.title} ${t('life.sharing.visibility')}`}
              options={VISIBILITY_OPTIONS}
              onChange={(v) => { setChoices((current) => ({ ...current, [row.id]: v })) }}
            />
            <Button
              disabled={apply.busy || !changed}
              onClick={() => {
                void apply.run(row.id, choice).then(() => { state.reload(); props.onChanged() })
              }}
            >{t('life.sharing.apply')}</Button>
          </div>
        )
      })}
    </Card>
  )
}

/** QQ candidate review: confirm with an explicit target scope. */
export function ReviewPane(props: { onChanged: () => void }): ReactElement {
  const t = useT()
  const state = useAsync(() => call('candidates', {}), [])
  const confirm = useMutation((id: string, visibility?: MemoryVisibility) =>
    call('confirm', visibility === undefined ? { id } : { id, visibility }))
  const reject = useMutation((id: string) => call('reject', { id }))
  const [shared, setShared] = useState<Record<string, boolean>>({})

  if (state.loading) return <Skeleton variant="rows" count={4} />
  if (state.error !== null) return <PaneError error={state.error} onRetry={state.reload} />
  const candidates = state.data?.candidates ?? []
  return (
    <Card
      title={<><Icon name="review" />{t('life.review.title')}</>}
      actions={candidates.length === 0 ? null : <span className="lmv-nav-count">{candidates.length}</span>}
    >
      <Notice kind="info">{t('life.review.hint')}</Notice>
      {confirm.error !== null ? <PaneError error={confirm.error} /> : null}
      {candidates.length === 0 ? (
        <Empty icon="review" title={t('life.review.empty')} hint={t('life.review.emptyHint')} />
      ) : null}
      {candidates.map((candidate) => (
        <div key={candidate.id} className="lmv-row">
          <span className="lmv-row-main">
            <span className="lmv-row-title">{candidate.title}</span>
            <span className="lmv-meta">
              <span className="lmv-mono">{candidate.id}</span>
            </span>
          </span>
          <Checkbox
            checked={shared[candidate.id] === true}
            label={t('life.review.shareOnConfirm')}
            onChange={(checked) => {
              setShared((current) => ({ ...current, [candidate.id]: checked }))
            }}
          />
          <Button variant="primary" disabled={confirm.busy} onClick={() => {
            const visibility = shared[candidate.id] === true ? 'shared' : undefined
            void confirm.run(candidate.id, visibility).then(() => { state.reload(); props.onChanged() })
          }}>{t('life.review.confirm')}</Button>
          <Button variant="danger" disabled={reject.busy} onClick={() => {
            void reject.run(candidate.id).then(() => { state.reload(); props.onChanged() })
          }}>{t('life.review.reject')}</Button>
        </div>
      ))}
    </Card>
  )
}

/**
 * Sticker library (design §八.2 / WP-6).
 *
 * The catalogue is owned by the QQ plugin; this page reaches it through the
 * `life-agent@v1` management bridge. Every mutation is per-id: there is no
 * bulk enable/disable/delete endpoint, by design.
 */
/**
 * Sticker send rhythm.
 *
 * The policy is what stops the bot from answering every message with a sticker.
 * It was already enforced by `sticker_pick`; without a control surface the user
 * could only discover the limit by hitting it. Values save explicitly (not on
 * every keystroke): a half-typed "1" for the gap would briefly mean "no gap".
 */

export function PrivacyPane(props: { onChanged: () => void }): ReactElement {
  const t = useT()
  const owner = useAsync(() => call('ownerBindingStatus', {}), [])
  const review = useAsync(() => call('visibilityReview', {}), [])
  const unbind = useMutation(() => call('ownerBindingUnbind', {}))
  const status = useAsync(() => call('status', {}), [])
  const save = useMutation((patch: Partial<PluginSettings>) => call('setSettings', patch))
  const trustLocal = status.data?.settings.trustLocalSessions === true
  return (
    <div className="lmv-stack">
    <Card title={t('life.privacy.title')}>
      <KvList items={[
        { key: t('life.overview.owner'), value: owner.data?.bound === true ? t('life.common.bound') : t('life.common.unbound') },
        { key: t('life.sharing.shared'), value: review.data?.byVisibility.shared ?? '—' },
      ]} />
      <Notice kind="warn">{t('life.privacy.unbindHint')}</Notice>
      {unbind.error !== null ? <PaneError error={unbind.error} /> : null}
      <Button variant="danger" disabled={owner.data?.bound !== true || unbind.busy} onClick={() => {
        void unbind.run().then(() => { owner.reload(); review.reload(); props.onChanged() })
      }}>{t('life.privacy.unbind')}</Button>
    </Card>

    {/* 桌面会话没有任何 live 来源，门禁默认拒绝；这个开关只补那一格。 */}
    <Card title={<><Icon name="privacy" />{t('life.privacy.localTitle')}</>}>
      <Checkbox
        checked={trustLocal}
        label={t('life.privacy.localTrust')}
        onChange={(checked) => {
          void save.run({ trustLocalSessions: checked })
            .then(() => { status.reload(); props.onChanged() })
            .catch(() => undefined)
        }}
      />
      <span className="lmv-subhead">{t('life.privacy.localHint')}</span>
      {save.error === null ? null : <PaneError error={save.error} />}
    </Card>
    </div>
  )
}

export function DiagnosticsPane(): ReactElement {
  const t = useT()
  const status = useAsync(() => call('status', {}), [])
  const linkage = useAsync(() => call('qqLinkage', {}), [])
  const companion = useAsync(() => call('companionStatus', {}), [])
  const caps = status.data?.capabilities
  return (
    <Card title={t('life.diagnostics.title')}>
      {status.loading ? <Loading label={t('common.loading')} /> : null}
      {status.error !== null ? <PaneError error={status.error} onRetry={status.reload} /> : null}
      <KvList items={[
        { key: 'webServer', value: caps?.webServer === true ? 'OK' : '—' },
        { key: 'systemPrompt', value: caps?.systemPrompt === true ? 'OK' : '—' },
        { key: 'tools', value: caps?.registeredTools?.length ?? '—' },
        { key: t('life.diagnostics.linkage'), value: linkage.data?.config?.mode ?? '—' },
        { key: t('life.diagnostics.personaProblems'), value: companion.data?.problems.join('; ') || '—' },
      ]} />
      {companion.data?.usingDefault === true ? <Notice kind="warn">{t('life.persona.usingDefault')}</Notice> : null}
    </Card>
  )
}
