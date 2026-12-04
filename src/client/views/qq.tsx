/**
 * 「聊天接入」一级 Tab 的页面（QQ / 微信两个外部通道）。
 *
 * 设计原则（与证据文档一致）：
 * - 只做「状态展示 + 导航指引 + 联动策略 + 诊断」，不重新实现任何聊天协议，
 *   不复制通道插件的连接/绑定代码，也不生成二维码；
 * - 接入状态只来自对通道只读路由的同源探测，五类结论都附真实依据，
 *   无法确认时就显示无法确认；微信桥接未配置时显示「未配置」而不是「未安装」；
 * - 页面上的策略开关与宿主端执行点共用 `src/shared/qq-linkage.ts` 的判定函数，
 *   因此「页面显示的结果」与「后端真正执行的结果」不会不一致；
 * - 私聊与群聊无法区分，界面如实说明并只提供通道级策略；
 * - 不读取、不保存、不回显任何凭据。
 *
 * @module dsh-longterm-memory/client/views/qq
 */

import { Fragment, useEffect, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'

import {
  CHANNEL_MODES,
  DEFAULT_BRIDGE,
  QQ_LINKAGE_MODES,
  QQ_WRITE_MODES,
  WECHAT_BRIDGE_PRESETS,
  normalizeQqLinkage,
} from '../../shared/qq-linkage.js'
import type {
  ChannelMode,
  ExternalChannel,
  QqLinkageConfig,
  QqLinkagePatch,
  QqLinkageMode,
  QqWriteMode,
  WechatBridgeConfig,
} from '../../shared/qq-linkage.js'
import type { QqLinkageReport, OwnerPairCodeWire } from '../../shared/protocol.js'
import type { VaultInfo } from '../../shared/types.js'
import { call, errMessage, useAsync, useMutation } from '../api.js'
import { useT } from '../i18n.js'
import type { Translate } from '../i18n.js'
import { usePage } from '../page-api.js'
import {
  OFFICIAL_BIND_ROUTE,
  OFFICIAL_CLIENT_SINCE,
  OFFICIAL_CORDIS_NAME,
  OFFICIAL_LATEST_KNOWN,
  OFFICIAL_PACKAGE,
  OFFICIAL_VERIFIED_RELEASES,
  REPO_HOST_COMPAT,
  REPO_HOST_ENGINE_RANGE,
  applyMarkerTexts,
  buildDiagnostics,
  buildIsolationSamples,
  credentialFilePath,
  installCommand,
  linkageMarkersToText,
  probeOfficialChannelDetailed,
  probeWechatChannelDetailed,
} from '../qq-channel.js'
import type {
  LinkageMarkerTexts,
  MarkerTexts,
  QqDiagState,
  QqDiagnosticRow,
  QqIsolationSample,
  QqProbeKind,
  QqProbeOutcome,
  WechatChannelProbe,
} from '../qq-channel.js'
import type { OfficialPresence } from '../host-inventory.js'
import { Badge, Button, Card, Checkbox, Empty, ErrorNotice, Field, Icon, KvList, Loading, Notice, Select, Stat, TextArea, TextInput } from '../ui.js'
import type { BadgeKind } from '../util.js'
import { formatTime, shortId } from '../util.js'

/** 标记编辑时的一组。 */
type MarkerGroup = 'qq' | 'wechat' | 'trusted'

/** 微信通道的局部更新形状（与宿主端 `QqLinkagePatch['wechat']` 一致）。 */
type WechatPatch = NonNullable<QqLinkagePatch['wechat']>

/** 两个外部通道在同一页面里的展示顺序。 */
const CHANNEL_ORDER: readonly ExternalChannel[] = ['qq', 'wechat']

/** 通道的中立名称 key；与 i18n 保持一致。 */
function channelTabKey(channel: ExternalChannel): string {
  return `qq.tab.${channel}`
}

/** 标记编辑时的一个字段。 */
type MarkerField = keyof MarkerTexts

/** 探测结论对应的徽标颜色。 */
function probeBadgeKind(kind: QqProbeKind): BadgeKind {
  if (kind === 'bound') return 'ok'
  if (kind === 'failed') return 'error'
  if (kind === 'unknown') return 'plain'
  return 'warn'
}

/** 探测结论对应的提示条颜色。 */
function probeNoticeKind(kind: QqProbeKind): 'info' | 'warn' | 'error' | 'ok' {
  if (kind === 'bound') return 'ok'
  if (kind === 'failed') return 'error'
  if (kind === 'unknown') return 'warn'
  return 'warn'
}

/** 会话通道对应的徽标颜色。 */
function channelKind(channel: string): BadgeKind {
  if (channel === 'qq' || channel === 'wechat') return 'warn'
  if (channel === 'trusted') return 'ok'
  return 'plain'
}

/** 会话通道的本地化名称；未知值原样显示，不猜测。 */
function channelText(translate: Translate, channel: string): string {
  if (channel === 'qq' || channel === 'wechat' || channel === 'trusted' || channel === 'unidentified') {
    return translate(`qq.channel.${channel}`)
  }
  return channel
}

/** 诊断状态对应的徽标颜色。 */
function diagBadgeKind(state: QqDiagState): BadgeKind {
  if (state === 'ok') return 'ok'
  if (state === 'error') return 'error'
  if (state === 'warn') return 'warn'
  return 'plain'
}

/**
 * 插件清单证据行。
 *
 * 只有在宿主暴露 `pluginInventory` Remote 时才出现；它证明的是「装没装 /
 * 启没启用 / 加载到哪个阶段」，**不是**连接状态，因此只作为接入状态的附加证据。
 */
function presenceRows(translate: Translate, presence: OfficialPresence | null): { key: string; value: ReactNode }[] {
  if (presence === null || !presence.available) return []
  const stateKey =
    presence.state === 'absent'
      ? 'qq.status.inventoryAbsent'
      : presence.state === 'disabled'
        ? 'qq.status.inventoryDisabled'
        : 'qq.status.inventoryInstalled'
  const rows: { key: string; value: ReactNode }[] = [{ key: translate('qq.status.inventory'), value: translate(stateKey) }]
  const phase = presence.row?.phase
  if (phase !== null && phase !== undefined && phase.length > 0) {
    rows.push({ key: translate('qq.status.inventoryPhase'), value: <span className="lmv-mono">{phase}</span> })
  }
  return rows
}

/** 第 1 张卡：接入状态（只读探测通道插件 + 插件清单交叉验证）。 */
function ProbeCard(props: {
  channel: ExternalChannel
  probe: WechatChannelProbe | { outcome: QqProbeOutcome; presence: OfficialPresence } | null
  loading: boolean
  error: unknown
  profile: string | null
  bridge: WechatBridgeConfig
  onRefresh: () => void
  onChannelChange: (channel: ExternalChannel) => void
}): ReactElement {
  const translate = useT()
  const probed = props.probe === null ? null : props.probe.outcome
  const presence = props.probe === null ? null : props.probe.presence
  const profile = props.profile
  const isWechat = props.channel === 'wechat'
  const bridgeConfigured = props.bridge.statusRoute.trim().length > 0

  return (
    <Card
      title={<><Icon name="qq" />{translate('qq.card.status')}</>}
      actions={
        <>
          <div className="lmv-wrap">
            {CHANNEL_ORDER.map((channel) => (
              <Button
                key={channel}
                variant={channel === props.channel ? 'primary' : 'ghost'}
                onClick={() => {
                  props.onChannelChange(channel)
                }}
              >
                {translate(channelTabKey(channel))}
              </Button>
            ))}
          </div>
          <Button variant="ghost" disabled={props.loading} onClick={props.onRefresh}>
            {translate('qq.status.refresh')}
          </Button>
        </>
      }
    >
      {props.loading && probed === null ? <Loading label={translate('qq.status.probing')} /> : null}
      {props.error === null ? null : <ErrorNotice error={props.error} onRetry={props.onRefresh} />}

      {probed === null ? (
        props.loading ? null : <Empty>{translate('qq.probe.meaning.unknown')}</Empty>
      ) : (
        <>
          <div className="lmv-wrap">
            <Badge kind={probeBadgeKind(probed.kind)}>{translate(`qq.probe.state.${probed.kind}`)}</Badge>
            <span className="lmv-meta">
              {translate('qq.status.route')}:{' '}
              <span className="lmv-mono">{probed.route.length === 0 ? translate('qq.wechat.notConfigured') : probed.route}</span>
            </span>
            <span className="lmv-meta">
              {translate('qq.status.at')}: {formatTime(probed.at)}
            </span>
          </div>

          <Notice kind={probeNoticeKind(probed.kind)}>
            {translate(probed.evidenceKey, probed.evidenceParams)}
          </Notice>
          <span className="lmv-prose-p">{translate(`qq.probe.meaning.${probed.kind}`)}</span>

          <KvList
            items={
              [
                {
                  key: translate('qq.status.phase'),
                  value:
                    probed.phase === null ? (
                      translate('common.unknown')
                    ) : (
                      <span className="lmv-mono">{probed.phase}</span>
                    ),
                },
                ...(probed.appId === null
                  ? []
                  : [
                      {
                        key: translate('qq.status.appId'),
                        value: <span className="lmv-mono">{probed.appId}</span>,
                      },
                    ]),
                ...presenceRows(translate, presence),
                {
                  key: translate('qq.status.profile'),
                  value:
                    profile === null ? (
                      translate('qq.status.profileUnknown')
                    ) : (
                      <span className="lmv-mono">{profile}</span>
                    ),
                },
              ] as { key: string; value: ReactNode }[]
            }
          />

          {probed.kind === 'not-loaded' ? (
            isWechat ? (
              <Notice kind="warn">{translate('qq.wechat.bridgeHint')}</Notice>
            ) : (
              <>
                <span className="lmv-prose-p">{translate('qq.status.installHint')}</span>
                <pre className="lmv-pre">{installCommand(profile)}</pre>
              </>
            )
          ) : probed.kind === 'bound' ? (
            // The evidence line above already reports `phase=bound`; a second
            // green bar saying the same thing only pushes the content down.
            <span className="lmv-prose-p">{translate('qq.status.boundHint')}</span>
          ) : probed.kind === 'unbound' ? (
            <Notice>{translate(isWechat ? 'qq.wechat.unboundHint' : 'qq.status.unboundHint')}</Notice>
          ) : probed.kind === 'failed' ? (
            <Notice kind="error">{translate('qq.status.failedHint')}</Notice>
          ) : (
            <Notice kind="warn">{isWechat && !bridgeConfigured ? translate('qq.wechat.notConfigured') : translate('qq.status.unknownHint')}</Notice>
          )}

          {isWechat ? (
            <Notice>
              {translate('qq.wechat.bridgeFacts', {
                preset: translate(`qq.wechat.preset.${props.probe !== null && 'resolved' in props.probe ? props.probe.resolved.presetId : 'manual'}`),
                pkg: props.bridge.packageName.trim().length === 0 ? translate('qq.wechat.notConfigured') : props.bridge.packageName,
                entry: props.bridge.entryId.trim().length === 0 ? translate('qq.wechat.notConfigured') : props.bridge.entryId,
                route: props.bridge.statusRoute.trim().length === 0 ? translate('qq.wechat.notConfigured') : props.bridge.statusRoute,
              })}
            </Notice>
          ) : (
            <Notice>
              {translate('qq.status.versionFacts', {
                latest: OFFICIAL_LATEST_KNOWN,
                clientSince: OFFICIAL_CLIENT_SINCE,
                cordis: OFFICIAL_CORDIS_NAME,
                route: OFFICIAL_BIND_ROUTE,
              })}
            </Notice>
          )}
          <Notice>{translate('qq.status.noSecrets')}</Notice>
        </>
      )}
    </Card>
  )
}

/** 一个外部通道的策略编辑块（模式 / 写回方式 / 工具开关）。 */
function ChannelPolicyFields(props: {
  channel: ExternalChannel
  mode: ChannelMode | QqLinkageMode
  writeMode: QqWriteMode
  allowTools: boolean
  modes: readonly string[]
  onMode: (mode: string) => void
  onWriteMode: (mode: QqWriteMode) => void
  onAllowTools: (allowed: boolean) => void
}): ReactElement {
  const translate = useT()
  return (
    <>
      <div className="lmv-toolbar">
        <Field label={translate('qq.linkage.mode')}>
          <Select<string>
            value={props.mode}
            options={props.modes.map((mode) => ({ value: mode, label: translate(`qq.mode.${props.channel}.${mode}`) }))}
            onChange={props.onMode}
          />
        </Field>
        <Field label={translate('qq.linkage.writeMode')}>
          <Select<QqWriteMode>
            value={props.writeMode}
            options={QQ_WRITE_MODES.map((mode) => ({ value: mode, label: translate(`qq.write.${mode}`) }))}
            onChange={props.onWriteMode}
          />
        </Field>
      </div>
      <Notice>{translate(`qq.modeHint.${props.channel}.${props.mode}`)}</Notice>
      <Checkbox
        checked={props.allowTools}
        label={translate('qq.linkage.allowTools')}
        onChange={props.onAllowTools}
      />
    </>
  )
}

/** 一组标记的三段输入。 */
function MarkerFields(props: {
  group: MarkerGroup
  texts: MarkerTexts
  onChange: (group: MarkerGroup, field: MarkerField, value: string) => void
}): ReactElement {
  const translate = useT()
  const fields: readonly { field: MarkerField; labelKey: string }[] = [
    { field: 'origins', labelKey: 'qq.linkage.origins' },
    { field: 'presets', labelKey: 'qq.linkage.presets' },
    { field: 'cwds', labelKey: 'qq.linkage.cwds' },
  ]
  return (
    <>
      {fields.map(({ field, labelKey }) => (
        <Field key={field} label={translate(labelKey)}>
          <TextArea
            value={props.texts[field]}
            rows={3}
            onChange={(value) => {
              props.onChange(props.group, field, value)
            }}
          />
        </Field>
      ))}
    </>
  )
}

/** 第 2 张卡：记忆联动配置与四个执行点的实际状态。 */
function LinkageCard(props: {
  report: QqLinkageReport
  draft: QqLinkageConfig
  texts: LinkageMarkerTexts
  dirty: boolean
  saving: boolean
  saveError: unknown
  onPatch: (changes: QqLinkagePatch) => void
  onMarkerChange: (group: MarkerGroup, field: MarkerField, value: string) => void
  onSave: () => void
  onReset: () => void
}): ReactElement {
  const translate = useT()
  const draft = props.draft
  const wechat = draft.wechat
  const enforcement = props.report.enforcement
  const points: readonly { id: string; labelKey: string; registered: boolean }[] = [
    { id: 'standing', labelKey: 'qq.point.standing', registered: enforcement.standing },
    { id: 'recall', labelKey: 'qq.point.recall', registered: enforcement.perStepRecall },
    { id: 'extraction', labelKey: 'qq.point.extraction', registered: enforcement.extraction },
    { id: 'tools', labelKey: 'qq.point.tools', registered: enforcement.tools },
  ]
  const runtimeNotes = props.report.runtime.notes
  const enforcementNotes = Object.entries(enforcement.notes)
  const patchWechat = (changes: WechatPatch): void => {
    props.onPatch({ wechat: changes })
  }

  return (
    <Card
      title={<><Icon name="sharing" />{translate('qq.card.linkage')}</>}
      actions={
        <>
          {props.dirty ? <span className="lmv-meta">{translate('qq.linkage.dirty')}</span> : null}
          <Button variant="ghost" disabled={props.saving || !props.dirty} onClick={props.onReset}>
            {translate('qq.linkage.reset')}
          </Button>
          <Button variant="primary" disabled={props.saving} onClick={props.onSave}>
            {translate('qq.linkage.save')}
          </Button>
        </>
      }
    >
      <span className="lmv-card-title">{translate('qq.linkage.qqPolicy')}</span>
      <ChannelPolicyFields
        channel="qq"
        mode={draft.mode}
        writeMode={draft.writeMode}
        allowTools={draft.allowTools}
        modes={QQ_LINKAGE_MODES}
        onMode={(mode) => {
          props.onPatch({ mode: mode as QqLinkageMode })
        }}
        onWriteMode={(writeMode) => {
          props.onPatch({ writeMode })
        }}
        onAllowTools={(allowTools) => {
          props.onPatch({ allowTools })
        }}
      />

      <hr className="lmv-hr" />
      <span className="lmv-card-title">{translate('qq.linkage.wechatPolicy')}</span>
      <ChannelPolicyFields
        channel="wechat"
        mode={wechat.mode}
        writeMode={wechat.writeMode}
        allowTools={wechat.allowTools}
        modes={CHANNEL_MODES}
        onMode={(mode) => {
          patchWechat({ mode: mode as ChannelMode })
        }}
        onWriteMode={(writeMode) => {
          patchWechat({ writeMode })
        }}
        onAllowTools={(allowTools) => {
          patchWechat({ allowTools })
        }}
      />

      <span className="lmv-field-label">{translate('qq.linkage.bridgeTitle')}</span>
      <span className="lmv-meta">{translate('qq.linkage.bridgeHint')}</span>
      <Field label={translate('qq.wechat.presetLabel')}>
        <Select<string>
          value={wechat.bridge.preset}
          options={[
            { value: 'auto', label: translate('qq.wechat.preset.auto') },
            ...WECHAT_BRIDGE_PRESETS.map((preset) => ({
              value: preset.id,
              label: translate(`qq.wechat.preset.${preset.id}`),
            })),
            { value: '', label: translate('qq.wechat.preset.manual') },
          ]}
          onChange={(preset) => {
            patchWechat({ bridge: { preset } })
          }}
        />
      </Field>

      {wechat.bridge.preset === '' ? (
        <>
          <div className="lmv-toolbar">
            <Field label={translate('qq.linkage.bridgePackage')}>
              <TextInput
                value={wechat.bridge.packageName}
                placeholder={translate('qq.linkage.bridgePackageHint')}
                onChange={(value) => {
                  patchWechat({ bridge: { packageName: value } })
                }}
              />
            </Field>
            <Field label={translate('qq.linkage.bridgeEntry')}>
              <TextInput
                value={wechat.bridge.entryId}
                placeholder={translate('qq.linkage.bridgeEntryHint')}
                onChange={(value) => {
                  patchWechat({ bridge: { entryId: value } })
                }}
              />
            </Field>
          </div>
          <Field label={translate('qq.linkage.bridgeRoute')}>
            <TextInput
              value={wechat.bridge.statusRoute}
              placeholder="/wechatbot/status"
              onChange={(value) => {
                patchWechat({ bridge: { statusRoute: value } })
              }}
            />
          </Field>
        </>
      ) : (
        <Notice>{translate('qq.wechat.presetHint')}</Notice>
      )}

      <Checkbox
        checked={wechat.trustMarkersAsOwner}
        label={translate('qq.wechat.trustMarkers')}
        onChange={(checked) => {
          patchWechat({ trustMarkersAsOwner: checked })
        }}
      />
      {wechat.trustMarkersAsOwner ? <Notice kind="warn">{translate('qq.wechat.trustWarn')}</Notice> : null}

      <hr className="lmv-hr" />
      <span className="lmv-field-label">{translate('qq.linkage.markersHint')}</span>
      <div className="lmv-grid-wide">
        <div className="lmv-qq-group">
          <span className="lmv-card-title">{translate('qq.linkage.qqMarkers')}</span>
          <MarkerFields group="qq" texts={props.texts.qq} onChange={props.onMarkerChange} />
        </div>
        <div className="lmv-qq-group">
          <span className="lmv-card-title">{translate('qq.linkage.wechatMarkers')}</span>
          <MarkerFields group="wechat" texts={props.texts.wechat} onChange={props.onMarkerChange} />
        </div>
        <div className="lmv-qq-group">
          <span className="lmv-card-title">{translate('qq.linkage.trustedMarkers')}</span>
          <MarkerFields group="trusted" texts={props.texts.trusted} onChange={props.onMarkerChange} />
        </div>
      </div>

      {props.saveError === null ? null : <ErrorNotice error={props.saveError} />}

      <hr className="lmv-hr" />
      <span className="lmv-card-title">{translate('qq.linkage.execution')}</span>
      <div className="lmv-wrap">
        {points.map((point) => (
          <Badge key={point.id} kind={point.registered ? 'ok' : 'plain'}>
            {translate(point.labelKey)}: {translate(point.registered ? 'qq.point.registered' : 'qq.point.notRegistered')}
          </Badge>
        ))}
      </div>
      <span className="lmv-meta">{translate('qq.point.standingCaveat')}</span>
      <KvList
        items={[
          {
            key: translate('qq.point.registeredTools'),
            value: (
              <span className="lmv-mono">
                {enforcement.registeredTools.length === 0
                  ? translate('common.none')
                  : enforcement.registeredTools.join(', ')}
              </span>
            ),
          },
        ]}
      />

      {runtimeNotes.length === 0 ? null : (
        <>
          <span className="lmv-field-label">{translate('qq.linkage.backendNotes')}</span>
          <div className="lmv-list">
            {runtimeNotes.map((note, index) => (
              <Notice key={`runtime-note-${String(index)}`} kind="warn">
                {note}
              </Notice>
            ))}
          </div>
        </>
      )}

      {enforcementNotes.length === 0 ? null : (
        <>
          <span className="lmv-field-label">{translate('qq.point.notes')}</span>
          <div className="lmv-list">
            {enforcementNotes.map(([key, note]) => (
              <Notice key={`enforcement-note-${key}`} kind="warn">
                {key}: {note}
              </Notice>
            ))}
          </div>
        </>
      )}
    </Card>
  )
}

/** 第 3 张卡：会话隔离与权限（含「私聊/群聊不可区分」的如实说明）。 */
function IsolationCard(props: { report: QqLinkageReport }): ReactElement {
  const translate = useT()
  const samples = buildIsolationSamples(props.report.config)
  const counters = props.report.counters
  const sessions = props.report.sessions
  const qqSample = samples.find((sample) => sample.id === 'qq')
  const wechatSample = samples.find((sample) => sample.id === 'wechat')
  const trustedSample = samples.find((sample) => sample.id === 'trusted')

  return (
    <Card title={<><Icon name="shield" />{translate('qq.card.isolation')}</>}>
      <Notice kind="warn">{translate('qq.isolation.warning')}</Notice>

      <span className="lmv-card-title">{translate('qq.isolation.table')}</span>
      <div className="lmv-qq-matrix-wrap">
        <div className="lmv-qq-matrix">
          <span className="lmv-qq-matrix-head">{translate('qq.isolation.channel')}</span>
          <span className="lmv-qq-matrix-head">{translate('qq.isolation.verdict')}</span>
          <span className="lmv-qq-matrix-head">{translate('qq.isolation.marker')}</span>
          <span className="lmv-qq-matrix-head">{translate('qq.isolation.read')}</span>
          <span className="lmv-qq-matrix-head">{translate('qq.isolation.write')}</span>
          <span className="lmv-qq-matrix-head">{translate('qq.isolation.tools')}</span>
          {samples.map((sample: QqIsolationSample) => (
            <Fragment key={sample.id}>
              <span className="lmv-qq-cell">{translate(`qq.isolation.sample.${sample.id}`)}</span>
              <span className="lmv-qq-cell">
                <Badge kind={channelKind(sample.provenance.channel)}>
                  {translate(`qq.channel.${sample.provenance.channel}`)}
                </Badge>
              </span>
              <span className="lmv-qq-cell lmv-mono">
                {sample.provenance.matchedBy === null || sample.provenance.marker === null
                  ? translate('qq.isolation.noMarker')
                  : `${sample.provenance.matchedBy}=${sample.provenance.marker}`}
              </span>
              <span className="lmv-qq-cell">
                <Badge kind={sample.read.allowed ? 'ok' : 'warn'}>
                  {translate(sample.read.allowed ? 'qq.isolation.allowed' : 'qq.isolation.blocked')}
                </Badge>
              </span>
              <span className="lmv-qq-cell">
                <Badge kind={sample.write.allowed ? 'ok' : 'plain'}>
                  {translate(sample.write.allowed ? 'qq.isolation.writeAllowed' : 'qq.isolation.writeInbox')}
                </Badge>
              </span>
              <span className="lmv-qq-cell">
                <Badge kind={sample.tools.allowed ? 'ok' : 'warn'}>
                  {translate(sample.tools.allowed ? 'qq.isolation.toolsAllowed' : 'qq.isolation.toolsBlocked')}
                </Badge>
              </span>
            </Fragment>
          ))}
        </div>
      </div>

      {qqSample !== undefined && !qqSample.configured ? (
        <Notice kind="warn">{translate('qq.isolation.qqNotConfigured')}</Notice>
      ) : null}
      {wechatSample !== undefined && !wechatSample.configured ? (
        <Notice kind="warn">{translate('qq.isolation.wechatNotConfigured')}</Notice>
      ) : null}
      {trustedSample !== undefined && !trustedSample.configured ? (
        <Notice kind="warn">{translate('qq.isolation.trustedNotConfigured')}</Notice>
      ) : null}

      <span className="lmv-field-label">{translate('qq.isolation.counters')}</span>
      <div className="lmv-grid">
        <Stat label={translate('qq.counter.standingBlocked')} value={counters.standingBlocked} />
        <Stat label={translate('qq.counter.recallBlocked')} value={counters.recallBlocked} />
        <Stat label={translate('qq.counter.writesForcedInbox')} value={counters.writesForcedInbox} />
        <Stat label={translate('qq.counter.toolsBlocked')} value={counters.toolsBlocked} />
      </div>

      <span className="lmv-card-title">{translate('qq.isolation.sessions')}</span>
      {sessions.length === 0 ? (
        <Empty>{translate('qq.isolation.sessionsEmpty')}</Empty>
      ) : (
        <div className="lmv-list">
          {sessions.map((session) => (
            <div key={`${session.sessionId}:${session.lastSeenAt}`} className="lmv-row">
              <span className="lmv-row-main">
                <span className="lmv-row-title lmv-mono">{shortId(session.sessionId, 30)}</span>
                <span className="lmv-meta">
                  <Badge kind={channelKind(session.channel)}>{channelText(translate, session.channel)}</Badge>
                  <span className="lmv-mono">
                    {session.matchedBy === null ? translate('qq.isolation.noMarker') : `${session.matchedBy}=${session.marker ?? '—'}`}
                  </span>
                  <span>
                    {translate('qq.isolation.lastSeen')}: {formatTime(session.lastSeenAt)}
                  </span>
                </span>
                <span className="lmv-meta">
                  {translate('qq.isolation.reason')}: {session.reason}
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

/** 第 4 张卡：记忆写入与收件箱。 */
function InboxCard(props: { report: QqLinkageReport; vault: VaultInfo; onOpenInbox: () => void }): ReactElement {
  const translate = useT()
  const config = props.report.config
  const enforcing = props.report.runtime.enforcing
  const qqIdentifiable = props.report.runtime.qqIdentifiable
  const directActive = config.writeMode === 'direct' && enforcing && qqIdentifiable
  const pending = props.vault.stats.pending

  return (
    <Card
      title={<><Icon name="inbox" />{translate('qq.card.inbox')}</>}
      actions={
        <Button variant="primary" onClick={props.onOpenInbox}>
          {translate('qq.inbox.open')}
        </Button>
      }
    >
      <span className="lmv-prose-p">{translate('qq.inbox.flow')}</span>
      <div className="lmv-grid">
        <Stat label={translate('qq.inbox.pending')} value={pending} />
      </div>
      <span className="lmv-meta">{translate('qq.inbox.pendingCount', { count: pending })}</span>
      <KvList
        items={[
          {
            key: translate('qq.inbox.writeModeQq'),
            value: translate(`qq.write.${config.writeMode}`),
          },
          {
            key: translate('qq.inbox.writeModeWechat'),
            value: translate(`qq.write.${config.wechat.writeMode}`),
          },
        ]}
      />
      {directActive ? (
        <Notice kind="warn">{translate('qq.inbox.directWarn')}</Notice>
      ) : (
        <Notice>{translate('qq.inbox.modeExplain')}</Notice>
      )}
      {enforcing ? null : <Notice kind="warn">{translate('qq.inbox.offModeExplain')}</Notice>}
    </Card>
  )
}

/** 第 5 张卡：诊断（五类真实结果 + 同一 Vault 与 Profile 的说明）。 */
function DiagnosticsCard(props: {
  channel: ExternalChannel
  probe: QqProbeOutcome | null
  presence: OfficialPresence | null
  probing: boolean
  report: QqLinkageReport | null
  rpcError: string | null
  onRerun: () => void
}): ReactElement {
  const translate = useT()
  const channelMode = props.report === null
    ? null
    : props.channel === 'wechat'
      ? props.report.config.wechat.mode
      : props.report.config.mode
  const modeLabel = channelMode === null ? '—' : translate(`qq.mode.${props.channel}.${channelMode}`)
  const rows: QqDiagnosticRow[] = buildDiagnostics({
    probe: props.probe,
    probing: props.probing,
    report: props.report,
    rpcError: props.rpcError,
    modeLabel,
    channel: props.channel,
  })
  // 插件清单是**附加**证据：只有宿主暴露 pluginInventory Remote 时才追加这一行。
  const presence = props.presence
  if (presence !== null && presence.available) {
    rows.push({
      id: 'inventory',
      state: presence.state === 'absent' || presence.state === 'disabled' ? 'warn' : 'ok',
      evidenceKey: 'qq.diag.inventoryEvidence',
      evidenceParams: { state: presence.state, phase: presence.row?.phase ?? '—' },
    })
  }
  const host = props.report === null ? null : props.report.host
  const hostItems: { key: string; value: ReactNode }[] = []
  if (host !== null) {
    hostItems.push({ key: translate('qq.diag.platform'), value: <span className="lmv-mono">{host.platform}</span> })
    hostItems.push({ key: translate('qq.diag.node'), value: <span className="lmv-mono">{host.nodeVersion}</span> })
    hostItems.push({
      key: translate('qq.status.profile'),
      value: <span className="lmv-mono">{host.profile ?? translate('common.unknown')}</span>,
    })
    hostItems.push({
      key: translate('qq.diag.profileSource'),
      value: translate(`qq.diag.profileSource.${host.profileSource}`),
    })
    hostItems.push({
      key: translate('qq.diag.dshHome'),
      value: <span className="lmv-mono">{host.dshHome ?? translate('common.unknown')}</span>,
    })
  }
  hostItems.push({
    key: translate('qq.diag.vault'),
    value: <span className="lmv-mono">{props.report === null ? translate('common.unknown') : (props.report.vaultPath ?? '—')}</span>,
  })

  return (
    <Card
      title={<><Icon name="diagnostics" />{translate('qq.card.diagnostics')}</>}
      actions={
        <Button variant="ghost" onClick={props.onRerun}>
          {translate('qq.diag.rerun')}
        </Button>
      }
    >
      <div className="lmv-list">
        {rows.map((row) => (
          <div key={row.id} className="lmv-row">
            <span className="lmv-row-main">
              <span className="lmv-row-title">{translate(`qq.diag.${row.id}`)}</span>
              <span className="lmv-meta">
                <Badge kind={diagBadgeKind(row.state)}>{translate(`qq.diag.state.${row.state}`)}</Badge>
                <span className="lmv-qq-evidence">{translate(row.evidenceKey, row.evidenceParams)}</span>
              </span>
            </span>
          </div>
        ))}
      </div>

      <span className="lmv-field-label">{translate('qq.diag.hostFacts')}</span>
      <KvList items={hostItems} />

      <span className="lmv-card-title">{translate('qq.diag.modes')}</span>
      <Notice>{translate('qq.diag.vaultSame')}</Notice>
      <Notice kind="warn">{translate('qq.diag.vaultSeparate')}</Notice>
      <Notice kind="warn">{translate('qq.diag.vaultDifferent')}</Notice>
    </Card>
  )
}

/** 第 6 张卡：安全与凭据。 */
function SecurityCard(props: { report: QqLinkageReport | null }): ReactElement {
  const translate = useT()
  const profileDir = props.report === null ? null : props.report.host.profileDir
  return (
    <Card title={<><Icon name="privacy" />{translate('qq.card.security')}</>}>
      <span className="lmv-card-title">{translate('qq.security.secretTitle')}</span>
      <Notice kind="warn">{translate('qq.security.secretBody')}</Notice>
      <KvList
        items={[
          {
            key: translate('qq.security.package'),
            value: (
              <span className="lmv-mono">
                {translate('qq.security.packageValue', {
                  pkg: OFFICIAL_PACKAGE,
                  cordis: OFFICIAL_CORDIS_NAME,
                  latest: OFFICIAL_LATEST_KNOWN,
                  clientSince: OFFICIAL_CLIENT_SINCE,
                })}
              </span>
            ),
          },
          {
            key: translate('qq.security.profilePath'),
            value: <span className="lmv-mono">{credentialFilePath(profileDir)}</span>,
          },
        ]}
      />
      <span className="lmv-card-title">{translate('qq.security.compatTitle')}</span>
      <Notice>{translate('qq.security.compatBody', { releases: OFFICIAL_VERIFIED_RELEASES.join(' / ') })}</Notice>
      <Notice>
        {translate('qq.security.compatHost', { range: REPO_HOST_COMPAT, engineRange: REPO_HOST_ENGINE_RANGE })}
      </Notice>
      <Notice>{translate('qq.security.noQr', { route: OFFICIAL_BIND_ROUTE })}</Notice>
      <Notice kind="warn">{translate('qq.security.wechatBridge')}</Notice>
      <Notice kind="warn">{translate('qq.security.community')}</Notice>
    </Card>
  )
}

/** 第 0 张卡：跨端身份绑定（一次性配对码 + 解绑）。 */
function OwnerBindingCard(props: { onChanged?: () => void }): ReactElement {
  const translate = useT()
  const page = usePage()
  const status = useAsync(() => call('ownerBindingStatus', {}), [])
  const createCode = useMutation(() => call('ownerBindingCreatePairCode', {}))
  const unbind = useMutation(() => call('ownerBindingUnbind', {}))
  const [issued, setIssued] = useState<OwnerPairCodeWire | null>(null)

  const refresh = (): void => {
    setIssued(null)
    status.reload()
    props.onChanged?.()
  }

  const doCreate = (): void => {
    void (async () => {
      const result = await createCode.run()
      if (result !== null && result !== undefined) {
        setIssued(result)
        if (result.code) page.toast(translate('qq.owner.pairShown'), 'ok')
        else page.toast(result.error ?? translate('qq.owner.codeEmpty'), 'error')
      }
    })()
  }

  const doUnbind = (): void => {
    void (async () => {
      const result = await unbind.run()
      if (result !== null && result !== undefined) {
        setIssued(null)
        page.toast(translate('qq.owner.unbindDone'), 'ok')
        status.reload()
        props.onChanged?.()
      }
    })()
  }

  const data = status.data

  return (
    <Card title={<><Icon name="persona" />{translate('qq.card.ownerBinding')}</>}>
      {status.error === null ? null : <ErrorNotice error={status.error} onRetry={status.reload} />}
      {status.loading && data === null ? <Loading label={translate('state.loadingPage')} /> : null}
      {data === null ? null : (
        <>
          {!data.available ? <Notice kind="warn">{translate('qq.owner.unavailable')}</Notice> : null}
          <div className="lmv-wrap">
            <Badge kind={data.bound ? 'ok' : 'plain'}>
              {translate(data.bound ? 'qq.owner.bound' : 'qq.owner.unbound')}
            </Badge>
          </div>
          <KvList
            items={[
              ...(data.ownerId
                ? [{ key: translate('qq.owner.ownerId'), value: <span className="lmv-mono">{data.ownerId}</span> }]
                : []),
              ...(data.account
                ? [
                    {
                      key: translate(data.account.channel === 'wechat' ? 'qq.owner.wechatAccount' : 'qq.owner.qqAccount'),
                      value: (
                        <span className="lmv-mono">
                          {data.account.appIdMasked} / {data.account.openidMasked}
                        </span>
                      ),
                    },
                    { key: translate('qq.owner.boundAt'), value: formatTime(data.account.boundAt) },
                  ]
                : []),
            ]}
          />
          <span className="lmv-prose-p">
            {translate(data.account?.channel === 'wechat' ? 'qq.owner.pairHintWechat' : 'qq.owner.pairHint')}
          </span>
          <span className="lmv-prose-p">{translate('qq.owner.privacy')}</span>

          {issued?.code ? (
            <Notice kind="ok">
              <div className="lmv-list">
                <div className="lmv-row">
                  <span className="lmv-row-main">
                    <span className="lmv-row-title">
                      {translate('qq.owner.pairCode')}: <span className="lmv-mono">{issued.code}</span>
                    </span>
                    <span className="lmv-meta">
                      {translate('qq.owner.pairExpires')}: {issued.expiresAt ? formatTime(issued.expiresAt) : '—'}
                    </span>
                  </span>
                </div>
              </div>
            </Notice>
          ) : null}

          <div className="lmv-wrap">
            <Button
              variant="primary"
              disabled={!data.available || createCode.busy}
              onClick={doCreate}
            >
              {createCode.busy ? '…' : translate('qq.owner.generate')}
            </Button>
            <Button variant="danger" disabled={!data.bound || unbind.busy} onClick={doUnbind}>
              {unbind.busy ? '…' : translate('qq.owner.unbind')}
            </Button>
            <Button variant="ghost" onClick={refresh}>
              {translate('qq.status.refresh')}
            </Button>
          </div>
          {createCode.error === null ? null : <ErrorNotice error={createCode.error} />}
          {unbind.error === null ? null : <ErrorNotice error={unbind.error} />}
          {data.bound ? (
            <Notice kind="warn">
              {translate(data.account?.channel === 'wechat' ? 'qq.owner.unbindConfirmWechat' : 'qq.owner.unbindConfirm')}
            </Notice>
          ) : null}
        </>
      )}
    </Card>
  )
}

/** 「聊天接入」页本体：只负责取数与编辑状态，具体分块交给上面的卡片。 */
export function QqView(props: { vault: VaultInfo }): ReactElement {
  const page = usePage()
  const translate = useT()
  const [channel, setChannel] = useState<ExternalChannel>('qq')
  const qqProbe = useAsync(() => probeOfficialChannelDetailed(), [])
  const report = useAsync(() => call('qqLinkage', {}), [])
  const save = useMutation((config: QqLinkagePatch) => call('setQqLinkage', { config }))
  const [updated, setUpdated] = useState<QqLinkageReport | null>(null)
  const [draft, setDraft] = useState<QqLinkageConfig | null>(null)
  const [texts, setTexts] = useState<LinkageMarkerTexts | null>(null)

  // 报告可能来自旧版宿主（没有 `wechat` 字段）：客户端先归一化再渲染，
  // 否则页面会在读 `config.wechat.bridge` 时崩掉，而旧宿主本来是可用的。
  const rawLive = updated ?? report.data
  const live = rawLive === null ? null : { ...rawLive, config: normalizeQqLinkage(rawLive.config) }
  const bridge = live === null ? DEFAULT_BRIDGE : live.config.wechat.bridge
  // 桥接配置变化后才重新探测：路由变了还沿用旧结论就是在骗用户。
  const bridgeKey = `${bridge.preset}|${bridge.packageName}|${bridge.entryId}|${bridge.statusRoute}`
  const wechatProbe = useAsync(
    () => probeWechatChannelDetailed(bridge),
    [bridgeKey],
    live !== null,
  )

  useEffect(() => {
    const loaded = report.data
    if (loaded === null) return
    const config = normalizeQqLinkage(loaded.config)
    setUpdated(null)
    setDraft(config)
    setTexts(linkageMarkersToText(config))
  }, [report.data])

  const patchConfig = (changes: QqLinkagePatch): void => {
    setDraft((previous) => {
      if (previous === null) return previous
      if (changes.wechat === undefined) {
        return { ...previous, ...changes, wechat: previous.wechat }
      }
      const { wechat, ...rest } = changes
      const next: QqLinkageConfig = {
        ...previous,
        ...rest,
        wechat: {
          ...previous.wechat,
          ...(wechat.mode === undefined ? {} : { mode: wechat.mode }),
          ...(wechat.writeMode === undefined ? {} : { writeMode: wechat.writeMode }),
          ...(wechat.allowTools === undefined ? {} : { allowTools: wechat.allowTools }),
          ...(wechat.markers === undefined ? {} : { markers: wechat.markers }),
          bridge: {
            preset: wechat.bridge?.preset ?? previous.wechat.bridge.preset,
            packageName: wechat.bridge?.packageName ?? previous.wechat.bridge.packageName,
            entryId: wechat.bridge?.entryId ?? previous.wechat.bridge.entryId,
            statusRoute: wechat.bridge?.statusRoute ?? previous.wechat.bridge.statusRoute,
          },
        },
      }
      return next
    })
  }

  const patchMarkers = (group: MarkerGroup, field: MarkerField, value: string): void => {
    if (texts === null) return
    const next: LinkageMarkerTexts = {
      qq: group === 'qq' ? { ...texts.qq, [field]: value } : texts.qq,
      wechat: group === 'wechat' ? { ...texts.wechat, [field]: value } : texts.wechat,
      trusted: group === 'trusted' ? { ...texts.trusted, [field]: value } : texts.trusted,
    }
    setTexts(next)
    setDraft((previous) => (previous === null ? previous : applyMarkerTexts(previous, next)))
  }

  const doSave = (): void => {
    if (draft === null) return
    void (async () => {
      try {
        const result = await save.run({
          mode: draft.mode,
          writeMode: draft.writeMode,
          allowTools: draft.allowTools,
          qqMarkers: draft.qqMarkers,
          trustedMarkers: draft.trustedMarkers,
          wechat: {
            mode: draft.wechat.mode,
            writeMode: draft.wechat.writeMode,
            allowTools: draft.wechat.allowTools,
            markers: draft.wechat.markers,
            bridge: draft.wechat.bridge,
          },
        })
        if (result !== undefined) {
          const config = normalizeQqLinkage(result.config)
          setUpdated(result)
          setDraft(config)
          setTexts(linkageMarkersToText(config))
          page.toast(translate('qq.linkage.saved'), 'ok')
        }
      } catch {
        /* rendered from the mutation state */
      }
    })()
  }

  const doReset = (): void => {
    if (live === null) return
    setDraft(live.config)
    setTexts(linkageMarkersToText(live.config))
  }

  const rerun = (): void => {
    qqProbe.reload()
    wechatProbe.reload()
    setUpdated(null)
    report.reload()
  }

  const onChannelChange = (next: ExternalChannel): void => {
    setChannel(next)
    if (next === 'wechat') wechatProbe.reload()
    else qqProbe.reload()
  }

  const probe = channel === 'wechat' ? wechatProbe : qqProbe
  const dirty = draft !== null && live !== null && JSON.stringify(draft) !== JSON.stringify(live.config)

  return (
    <div className="lmv-main">
      <OwnerBindingCard onChanged={rerun} />
      <ProbeCard
        channel={channel}
        probe={probe.data}
        loading={probe.loading}
        error={probe.error}
        profile={live === null ? null : live.host.profile}
        bridge={bridge}
        onRefresh={probe.reload}
        onChannelChange={onChannelChange}
      />

      {live === null ? (
        <Card title={<><Icon name="sharing" />{translate('qq.card.linkage')}</>}>
          {report.error === null ? (
            <Loading label={translate('state.loadingPage')} />
          ) : (
            <ErrorNotice error={report.error} onRetry={report.reload} />
          )}
        </Card>
      ) : draft === null || texts === null ? (
        <Card title={<><Icon name="sharing" />{translate('qq.card.linkage')}</>}>
          <Loading />
        </Card>
      ) : (
        <>
          <LinkageCard
            report={live}
            draft={draft}
            texts={texts}
            dirty={dirty}
            saving={save.busy}
            saveError={save.error}
            onPatch={patchConfig}
            onMarkerChange={patchMarkers}
            onSave={doSave}
            onReset={doReset}
          />
          <IsolationCard report={live} />
          <InboxCard report={live} vault={props.vault} onOpenInbox={page.openInbox} />
        </>
      )}

      <DiagnosticsCard
        channel={channel}
        probe={probe.data === null ? null : probe.data.outcome}
        presence={probe.data === null ? null : probe.data.presence}
        probing={probe.loading}
        report={live}
        rpcError={report.error === null ? null : errMessage(report.error)}
        onRerun={rerun}
      />
      <SecurityCard report={live} />
    </div>
  )
}
