/**
 * Settings (设置) and the recall preview.
 *
 * Every toggle maps to a real `setSettings` field. The LLM-extraction toggle
 * carries an explicit privacy note, because turning it on makes the plugin spend
 * an extra model request against the user's own configured provider.
 *
 * Fourteen controls in one card is a wall; they are grouped by what they affect
 * (look / injection / extraction / privacy) and the save action follows you to
 * the bottom of the page so editing card four never means scrolling back to one.
 *
 * @module dsh-longterm-memory/client/views/settings-view
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import type { PluginSettings, RpcResultMap } from '../../shared/protocol.js'
import type { VaultInfo } from '../../shared/types.js'
import { call, useAsync, useMutation } from '../api.js'
import { setLanguage, useT } from '../i18n.js'
import { usePage } from '../page-api.js'
import { Badge, Button, Card, Checkbox, Collapse, DisclosureChevron, ErrorNotice, Field, Icon, KvList, Loading, Notice, NumberInput, Select, TextInput } from '../ui.js'
import { formatTime } from '../util.js'

type RecallPreset = 'economy' | 'balanced' | 'deep'

const PRESETS: Record<RecallPreset, Pick<PluginSettings,
  | 'standingBudgetTokens'
  | 'standingMaxItems'
  | 'recallBudgetTokens'
  | 'recallMaxItems'
  | 'enablePerStepRecall'
  | 'enableAutoExtraction'
  | 'enableLlmExtraction'
  | 'maxCandidatesPerTurn'
>> = {
  economy: {
    standingBudgetTokens: 350,
    standingMaxItems: 6,
    recallBudgetTokens: 350,
    recallMaxItems: 4,
    enablePerStepRecall: false,
    enableAutoExtraction: true,
    enableLlmExtraction: false,
    maxCandidatesPerTurn: 3,
  },
  balanced: {
    standingBudgetTokens: 700,
    standingMaxItems: 12,
    recallBudgetTokens: 600,
    recallMaxItems: 8,
    enablePerStepRecall: false,
    enableAutoExtraction: true,
    enableLlmExtraction: false,
    maxCandidatesPerTurn: 5,
  },
  deep: {
    standingBudgetTokens: 1200,
    standingMaxItems: 20,
    recallBudgetTokens: 1000,
    recallMaxItems: 12,
    enablePerStepRecall: true,
    enableAutoExtraction: true,
    enableLlmExtraction: false,
    maxCandidatesPerTurn: 8,
  },
}

function matchingPreset(settings: PluginSettings): RecallPreset | 'custom' {
  for (const [key, preset] of Object.entries(PRESETS) as [RecallPreset, typeof PRESETS.balanced][]) {
    if (Object.entries(preset).every(([field, value]) => settings[field as keyof PluginSettings] === value)) return key
  }
  return 'custom'
}

/** Render the settings pane. */
export function SettingsView(props: { vault: VaultInfo | null; onChanged: () => void }): ReactElement {
  const page = usePage()
  const translate = useT()
  const settings = useAsync(() => call('getSettings', {}), [])
  const save = useMutation((partial: Partial<PluginSettings>) => call('setSettings', partial))
  const preview = useMutation((query: string) => call('previewRecall', query.trim().length > 0 ? { query: query.trim() } : {}))
  const git = useAsync(() => call('gitSyncStatus', {}), [])
  const [gitResult, setGitResult] = useState<RpcResultMap['gitSyncRun'] | null>(null)
  const [gitBusy, setGitBusy] = useState(false)
  const [draft, setDraft] = useState<PluginSettings | null>(null)
  const [previewQuery, setPreviewQuery] = useState('')
  const [previewResult, setPreviewResult] = useState<RpcResultMap['previewRecall'] | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  useEffect(() => {
    const loaded = settings.data
    if (loaded === null) return
    setDraft(loaded)
    setLanguage(loaded.language)
  }, [settings.data])

  const patch = (changes: Partial<PluginSettings>): void => {
    setDraft((current) => (current === null ? current : { ...current, ...changes }))
  }

  // The "unsaved changes" hint must reflect reality: it used to be rendered
  // unconditionally, so the settings card always claimed there were changes.
  const dirty = draft !== null && settings.data !== null && JSON.stringify(draft) !== JSON.stringify(settings.data)

  const activePreset = draft === null ? 'custom' : matchingPreset(draft)
  const applyPreset = (preset: RecallPreset): void => {
    patch(PRESETS[preset])
    page.toast(
      translate('settings.modeApplied', {
        mode: translate(
          preset === 'economy' ? 'settings.modeEconomy' : preset === 'balanced' ? 'settings.modeBalanced' : 'settings.modeDeep',
        ),
      }),
      'ok',
    )
  }

  const doSave = async (): Promise<void> => {
    if (draft === null) return
    const payload: Partial<PluginSettings> = {
      language: draft.language,
      enableTools: draft.enableTools,
      enablePromptSection: draft.enablePromptSection,
      standingBudgetTokens: draft.standingBudgetTokens,
      standingMaxItems: draft.standingMaxItems,
      recallBudgetTokens: draft.recallBudgetTokens,
      recallMaxItems: draft.recallMaxItems,
      enablePerStepRecall: draft.enablePerStepRecall,
      semanticSearch: draft.semanticSearch === true,
      embeddingEndpoint: draft.embeddingEndpoint ?? '',
      embeddingModel: draft.embeddingModel ?? '',
      gitSyncRemote: draft.gitSyncRemote ?? 'origin',
      enableAutoExtraction: draft.enableAutoExtraction,
      enableLlmExtraction: draft.enableLlmExtraction,
      redactSecrets: draft.redactSecrets,
      sensitiveNeedsConfirmation: draft.sensitiveNeedsConfirmation,
      maxCandidatesPerTurn: draft.maxCandidatesPerTurn,
      enableStickerAutoCollect: draft.enableStickerAutoCollect !== false,
    }
    try {
      const result = await save.run(payload)
      if (result !== null && result !== undefined) {
        setDraft(result)
        setLanguage(result.language)
      }
      page.toast(translate('settings.saved'), 'ok')
      props.onChanged()
      settings.reload()
    } catch {
      /* rendered from the mutation state */
    }
  }

  if (settings.loading && draft === null) {
    return (
      <div className="lmv-main">
        <Loading />
      </div>
    )
  }

  if (settings.error !== null || draft === null) {
    return (
      <div className="lmv-main">
        <ErrorNotice error={settings.error} onRetry={settings.reload} />
      </div>
    )
  }

  return (
    <div className="lmv-main">
      <Card
        title={
          <>
            <Icon name="settings" />
            {translate('settings.title')}
          </>
        }
        actions={
          dirty ? <Badge kind="warn">{translate('settings.dirty')}</Badge> : <Badge kind="ok">{translate('settings.clean')}</Badge>
        }
      >
      <div className="lmv-settings-intro">
        <Field label={translate('settings.language')}>
          <Select<'zh' | 'en'>
            value={draft.language}
            options={[
              { value: 'zh', label: translate('settings.languageZh') },
              { value: 'en', label: translate('settings.languageEn') },
            ]}
            onChange={(value) => {
              patch({ language: value })
              setLanguage(value)
            }}
          />
        </Field>
      </div>

        <KvList
          items={[
            {
              key: translate('settings.vault'),
              value: <span className="lmv-mono">{props.vault === null ? translate('common.none') : props.vault.path}</span>,
            },
            { key: translate('settings.lastIndexRebuild'), value: formatTime(draft.lastIndexRebuild) },
            {
              key: translate('overview.indexCount'),
              value: String(props.vault === null ? 0 : props.vault.index.count),
            },
          ]}
        />
      </Card>

      <Card
        title={
          <>
            <Icon name="spark" />
            {translate('settings.modeTitle')}
          </>
        }
        actions={<Badge kind={activePreset === 'custom' ? 'plain' : 'brand'}>{translate(activePreset === 'custom' ? 'settings.modeCustom' : 'settings.modeActive')}</Badge>}
      >
        <span className="lmv-subhead">{translate('settings.modeHint')}</span>
        <div className="lmv-preset-grid">
          {(Object.keys(PRESETS) as RecallPreset[]).map((preset) => {
            const label = translate(
              preset === 'economy' ? 'settings.modeEconomy' : preset === 'balanced' ? 'settings.modeBalanced' : 'settings.modeDeep',
            )
            const hint = translate(
              preset === 'economy' ? 'settings.modeEconomyHint' : preset === 'balanced' ? 'settings.modeBalancedHint' : 'settings.modeDeepHint',
            )
            const selected = activePreset === preset
            return (
              <button
                key={preset}
                type="button"
                className={'lmv-preset' + (selected ? ' lmv-preset-on' : '')}
                aria-pressed={selected}
                onClick={() => applyPreset(preset)}
              >
                <span className="lmv-preset-head">
                  <span className="lmv-preset-name">{label}</span>
                  {selected ? <Badge kind="brand">{translate('settings.modeActive')}</Badge> : null}
                </span>
                <span className="lmv-preset-hint">{hint}</span>
                <span className="lmv-preset-metrics">
                  {translate('settings.modeMetrics', {
                    standing: PRESETS[preset].standingBudgetTokens,
                    recall: PRESETS[preset].recallBudgetTokens,
                    candidates: PRESETS[preset].maxCandidatesPerTurn,
                  })}
                </span>
              </button>
            )
          })}
        </div>
        {activePreset === 'custom' ? <Notice>{translate('settings.modeCustomHint')}</Notice> : null}
        <div className="lmv-wrap">
          <Button variant="ghost" ariaExpanded={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}>
            <DisclosureChevron open={advancedOpen} />
            {translate('settings.advanced')}
          </Button>
          <span className="lmv-meta">{translate('settings.advancedHint')}</span>
        </div>
      </Card>

      <Collapse open={advancedOpen}>
      <Card
        title={
          <>
            <Icon name="bolt" />
            {translate('settings.groupRecall')}
          </>
        }
      >
        <Checkbox
          checked={draft.enableTools}
          label={translate('settings.enableTools')}
          onChange={(checked) => {
            patch({ enableTools: checked })
          }}
        />
        <Checkbox
          checked={draft.enablePromptSection}
          label={translate('settings.enablePromptSection')}
          onChange={(checked) => {
            patch({ enablePromptSection: checked })
          }}
        />
        <Checkbox
          checked={draft.enablePerStepRecall}
          label={translate('settings.enablePerStepRecall')}
          onChange={(checked) => {
            patch({ enablePerStepRecall: checked })
          }}
        />
        <div className="lmv-toolbar">
          <Field label={translate('settings.standingBudgetTokens')}>
            <NumberInput
              value={draft.standingBudgetTokens}
              min={0}
              onChange={(value) => {
                patch({ standingBudgetTokens: value })
              }}
            />
          </Field>
          <Field label={translate('settings.standingMaxItems')}>
            <NumberInput
              value={draft.standingMaxItems}
              min={0}
              onChange={(value) => {
                patch({ standingMaxItems: value })
              }}
            />
          </Field>
          <Field label={translate('settings.recallBudgetTokens')}>
            <NumberInput
              value={draft.recallBudgetTokens}
              min={0}
              onChange={(value) => {
                patch({ recallBudgetTokens: value })
              }}
            />
          </Field>
          <Field label={translate('settings.recallMaxItems')}>
            <NumberInput
              value={draft.recallMaxItems}
              min={0}
              onChange={(value) => {
                patch({ recallMaxItems: value })
              }}
            />
          </Field>
        </div>
        <Checkbox
          checked={draft.semanticSearch === true}
          label={translate('settings.semanticSearch')}
          onChange={(checked) => {
            patch({ semanticSearch: checked })
          }}
        />
        <span className="lmv-subhead">{translate('settings.semanticHint')}</span>
        {draft.semanticSearch === true ? (
          <div className="lmv-toolbar">
            <Field label={translate('settings.embeddingEndpoint')}>
              <TextInput
                value={draft.embeddingEndpoint ?? ''}
                placeholder="http://127.0.0.1:11434/api/embed"
                onChange={(value) => {
                  patch({ embeddingEndpoint: value })
                }}
              />
            </Field>
            <Field label={translate('settings.embeddingModel')}>
              <TextInput
                value={draft.embeddingModel ?? ''}
                placeholder="bge-m3"
                onChange={(value) => {
                  patch({ embeddingModel: value })
                }}
              />
            </Field>
          </div>
        ) : null}
      </Card>
      </Collapse>

      <Card
        title={
          <>
            <Icon name="spark" />
            {translate('settings.groupExtract')}
          </>
        }
      >
        <Checkbox
          checked={draft.enableAutoExtraction}
          label={translate('settings.enableAutoExtraction')}
          onChange={(checked) => {
            patch({ enableAutoExtraction: checked })
          }}
        />
        <Checkbox
          checked={draft.enableLlmExtraction}
          label={translate('settings.enableLlmExtraction')}
          onChange={(checked) => {
            patch({ enableLlmExtraction: checked })
          }}
        />
        <Checkbox
          checked={draft.enableStickerAutoCollect !== false}
          label={translate('settings.enableStickerAutoCollect')}
          onChange={(checked) => {
            patch({ enableStickerAutoCollect: checked })
          }}
        />
        <span className="lmv-subhead">{translate('settings.enableStickerAutoCollectHint')}</span>
        <Notice kind="warn">{translate('settings.llmPrivacy')}</Notice>
        <Field label={translate('settings.maxCandidatesPerTurn')}>
          <NumberInput
            value={draft.maxCandidatesPerTurn}
            min={0}
            onChange={(value) => {
              patch({ maxCandidatesPerTurn: value })
            }}
          />
        </Field>
      </Card>

      <Card
        title={
          <>
            <Icon name="shield" />
            {translate('settings.groupPrivacy')}
          </>
        }
      >
        <Checkbox
          checked={draft.redactSecrets}
          label={translate('settings.redactSecrets')}
          onChange={(checked) => {
            patch({ redactSecrets: checked })
          }}
        />
        <Checkbox
          checked={draft.sensitiveNeedsConfirmation}
          label={translate('settings.sensitiveNeedsConfirmation')}
          onChange={(checked) => {
            patch({ sensitiveNeedsConfirmation: checked })
          }}
        />
      </Card>

      {dirty ? (
        <div className="lmv-savebar">
          <Icon name="spark" size={15} />
          <span className="lmv-grow">{translate('settings.dirty')}</span>
          <Button variant="primary" disabled={save.busy} onClick={() => void doSave()}>
            {translate('common.save')}
          </Button>
          <Button
            variant="ghost"
            disabled={save.busy}
            onClick={() => {
              setDraft(settings.data)
              setLanguage(settings.data?.language ?? draft.language)
            }}
          >
            {translate('common.reset')}
          </Button>
        </div>
      ) : (
        <div className="lmv-savebar lmv-savebar-idle">
          <span className="lmv-grow">{translate('settings.clean')}</span>
          <Button variant="ghost" disabled={save.busy} onClick={settings.reload}>
            <Icon name="refresh" size={13} />
            {translate('common.reload')}
          </Button>
        </div>
      )}

      {save.error === null ? null : <ErrorNotice error={save.error} />}

      <Card
        title={
          <>
            <Icon name="route" />
            {translate('settings.gitTitle')}
          </>
        }
        actions={
          <>
            {git.data === null || git.data === undefined ? null : (
              <Badge kind={git.data.dirty ? 'warn' : 'ok'}>
                {translate(git.data.dirty ? 'settings.gitDirty' : 'settings.gitClean')}
              </Badge>
            )}
            <Button
              variant="primary"
              disabled={gitBusy}
              onClick={() => {
                void (async () => {
                  setGitBusy(true)
                  try {
                    const result = await call('gitSyncRun', {})
                    setGitResult(result)
                    page.toast(
                      translate(result.ok ? 'settings.gitDone' : 'settings.gitStopped'),
                      result.ok ? 'ok' : 'error',
                    )
                    git.reload()
                  } catch {
                    /* status card reload below will show the tree state */
                  } finally {
                    setGitBusy(false)
                  }
                })()
              }}
            >
              <Icon name="refresh" size={13} />
              {gitBusy ? translate('settings.gitRunning') : translate('settings.gitRun')}
            </Button>
          </>
        }
      >
        <span className="lmv-subhead">{translate('settings.gitHint')}</span>
        <Field label={translate('settings.gitRemote')}>
          <TextInput
            value={draft.gitSyncRemote ?? 'origin'}
            placeholder="origin"
            onChange={(value) => {
              patch({ gitSyncRemote: value })
            }}
          />
        </Field>
        {git.error === null ? null : <ErrorNotice error={git.error} />}
        {git.data === null || git.data === undefined ? null : (
          <KvList
            items={[
              { key: translate('settings.gitRepo'), value: git.data.isRepo ? translate('common.yes') : translate('common.no') },
              { key: translate('settings.gitBranch'), value: <span className="lmv-mono">{git.data.branch || '—'}</span> },
              { key: translate('settings.gitRemoteState'), value: git.data.remote || '—' },
              {
                key: translate('settings.gitLastCommit'),
                value: git.data.lastCommit === null ? '—' : <span className="lmv-mono">{git.data.lastCommit.slice(0, 10)}</span>,
              },
            ]}
          />
        )}
        {gitResult === null ? null : (
          <Notice kind={gitResult.ok ? 'info' : 'warn'}>
            {gitResult.detail}
            {gitResult.conflicted.length === 0 ? '' : ` (${gitResult.conflicted.join(', ')})`}
          </Notice>
        )}
      </Card>

      <Card
        title={
          <>
            <Icon name="search" />
            {translate('settings.preview')}
          </>
        }
        actions={
          <Button
            variant="primary"
            disabled={preview.busy}
            onClick={() => {
              void (async () => {
                try {
                  const result = await preview.run(previewQuery)
                  if (result !== undefined) setPreviewResult(result)
                } catch {
                  setPreviewResult(null)
                }
              })()
            }}
          >
            {translate('settings.previewRun')}
          </Button>
        }
      >
        <span className="lmv-subhead">{translate('settings.previewHint')}</span>
        <Field label={translate('settings.previewQuery')}>
          <TextInput value={previewQuery} block onChange={setPreviewQuery} />
        </Field>

        {preview.busy ? <Loading /> : null}
        {preview.error === null ? null : <ErrorNotice error={preview.error} />}
        {previewResult === null ? null : (
          <>
            <div className="lmv-wrap">
              <Badge kind="plain">{translate('settings.previewTokens', { tokens: previewResult.usedTokens })}</Badge>
              <Badge kind="plain">
                {translate('settings.previewIncluded', { count: previewResult.includedIds.length })}
              </Badge>
              <Badge kind="plain">{translate('settings.previewOmitted', { count: previewResult.omitted })}</Badge>
            </div>
            {previewResult.text.trim().length === 0 ? (
              <Notice>{translate('settings.previewEmpty')}</Notice>
            ) : (
              <pre className="lmv-pre">{previewResult.text}</pre>
            )}
            <KvList
              items={[
                {
                  key: translate('settings.previewIncluded'),
                  value: <span className="lmv-mono">{previewResult.includedIds.join(', ')}</span>,
                },
              ]}
            />
          </>
        )}
      </Card>

    </div>
  )
}
