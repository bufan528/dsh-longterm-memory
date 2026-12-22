/**
 * Persona editor and evolution-suggestion card for the Companion centre.
 *
 * @module dsh-longterm-memory/client/views/life/persona-pane
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { call, useAsync, useMutation } from '../../api.js'
import { useT } from '../../i18n.js'
import { usePage } from '../../page-api.js'
import {
  Button, Card, Collapse, DisclosureChevron, Field, Icon, Loading, Notice, Select, Skeleton, TextArea, TextInput,
} from '../../ui.js'
import type { CompanionWire, PersonaExampleWire, RpcResultMap } from '../../../shared/protocol.js'
import { isPersonaHealthy, lintPersona } from '../../persona-lint.js'
import type { PersonaIssue } from '../../persona-lint.js'
import { PERSONA_BUDGET, projectPersona } from '../../../shared/persona-projection.js'
import { PaneError, applyPersonaFile, initialOf, serializePersona, splitPhrases, withExample } from './shared.js'
export function PersonaPane(props: { onChanged: () => void }): ReactElement {
  const t = useT()
  const { toast } = usePage()
  const state = useAsync(() => call('companionStatus', {}), [])
  const presets = useAsync(() => call('companionPresets', {}), [])
  const save = useMutation((patch: Record<string, unknown>) => call('updateCompanion', patch))
  const applyPreset = useMutation((presetId: string) => call('companionApplyPreset', { presetId }))
  const fillAnchors = useMutation((presetId: string) => call('companionFillAnchors', { presetId }))
  const tryOnce = useMutation((text: string) => call('personaTry', { text }))
  const [fillPreset, setFillPreset] = useState('steady')
  const [draft, setDraft] = useState<CompanionWire['documents'] | null>(null)
  const [scenario, setScenario] = useState('')
  const [phrases, setPhrases] = useState('')
  const [avoid, setAvoid] = useState('')
  const [examples, setExamples] = useState<PersonaExampleWire[]>([])
  const [pendingPreset, setPendingPreset] = useState<string | null>(null)
  const [showAnchors, setShowAnchors] = useState(true)
  const importRef = useRef<HTMLInputElement | null>(null)
  const [importNote, setImportNote] = useState<string | null>(null)
  const [utterance, setUtterance] = useState('')
  const [tryResult, setTryResult] = useState<RpcResultMap['personaTry'] | null>(null)
  const [showPrompt, setShowPrompt] = useState(false)
  /** Serialized last-known-saved state; the draft is dirty when it diverges. */
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)

  useEffect(() => {
    if (state.data !== null && state.data !== undefined) {
      loadSaved(state.data.documents)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload the form whenever the host state changes
  }, [state.data])

  const loadSaved = (documents: CompanionWire['documents']): void => {
    const next = {
      draft: { ...documents },
      scenario: documents.scenario ?? '',
      phrases: (documents.catchphrases ?? []).join('，'),
      avoid: (documents.avoid ?? []).join('，'),
      examples: documents.examples ?? [],
    }
    setDraft(next.draft)
    setScenario(next.scenario)
    setPhrases(next.phrases)
    setAvoid(next.avoid)
    setExamples(next.examples)
    setSavedSnapshot(serializePersona(next.draft, next.scenario, next.phrases, next.avoid, next.examples))
  }

  const buildPayload = (): Record<string, unknown> => ({
    ...(draft ?? {}) as unknown as Record<string, unknown>,
    scenario,
    catchphrases: splitPhrases(phrases),
    avoid: splitPhrases(avoid),
    // Half-typed rows are dropped instead of blocking the whole save.
    examples: examples.filter((example) => example.user.trim() !== '' && example.assistant.trim() !== ''),
  })

  const saveNow = (): void => {
    if (draft === null || save.busy) return
    void save.run(buildPayload()).then(() => {
      state.reload()
      props.onChanged()
      toast(t('life.persona.savedToast'), 'ok')
    }).catch(() => undefined)
  }

  if (state.loading) return (<div className="lmv-stack"><Skeleton variant="card" /><Skeleton variant="card" /></div>)
  if (state.error !== null) return <PaneError error={state.error} onRetry={state.reload} />
  if (state.data === null || draft === null) return <Notice kind="warn">{t('life.persona.unavailable')}</Notice>
  const set = (key: keyof CompanionWire['documents'], value: string): void => {
    setDraft((current) => (current === null ? current : { ...current, [key]: value }))
  }
  // Only complete turns read as a conversation; a half-typed row would render as
  // an empty bubble and make the preview look broken.
  const previewExamples = examples
    .filter((example) => example.user.trim() !== '' && example.assistant.trim() !== '')
    .slice(0, 2)

  // The self-check reads the fields as they are typed, not as they were saved:
  // the whole point is to catch a contradiction before it reaches the model.
  // The projection is the *same* budget algorithm the QQ runtime uses, so a
  // field that will be cut before the model sees it is reported as an issue.
  const projection = projectPersona({
    name: draft.name,
    identity: draft.identity,
    temperament: draft.temperament,
    address: draft.address,
    languageHabits: draft.languageHabits,
    boundaries: draft.boundaries,
    scenario,
    catchphrases: splitPhrases(phrases),
    avoid: splitPhrases(avoid),
    examples,
    tone: draft.tone,
    notes: draft.notes,
  }, 'qq')
  const issues: PersonaIssue[] = lintPersona({
    name: draft.name,
    identity: draft.identity,
    address: draft.address,
    scenario,
    catchphrases: splitPhrases(phrases),
    avoid: splitPhrases(avoid),
    examples,
  }, projection.dropped, projection.hardTruncated)
  const healthy = isPersonaHealthy(issues)
  const anchorFields: readonly PersonaIssue['field'][] = ['avoid', 'catchphrases', 'scenario']
  /** Core budget actually used by the QQ runtime's projector. */
  const coreLimit = Math.max(PERSONA_BUDGET.minCore, PERSONA_BUDGET.textLimit - PERSONA_BUDGET.adaptationReserve)
  // Same fields the save serialises; a diff against the snapshot is the
  // honest "unsaved" signal, so leaving the panel can be trusted.
  const dirty = draft !== null &&
    savedSnapshot !== serializePersona(draft, scenario, phrases, avoid, examples)
  const budgetPct = Math.min(100, Math.round((projection.core.length / coreLimit) * 100))
  const budgetLevel = projection.core.length > coreLimit ? 'error' : budgetPct >= 85 ? 'warn' : 'ok'
  return (
    <div className="lmv-stack">
      {/* Staging: the current persona is the subject, the form below is the tool. */}
      <div className="lmv-persona-hero">
        <span className="lmv-avatar" aria-hidden="true">{initialOf(draft.name)}</span>
        <div className="lmv-persona-hero-main">
          <span className="lmv-persona-name">
            {draft.name.trim() === '' ? t('life.persona.name') : draft.name}
            <span className="lmv-badge lmv-badge-brand">{t(`life.tone.${draft.tone}`)}</span>
            {state.data.usingDefault ? <span className="lmv-badge lmv-badge-warn">{t('life.common.default')}</span> : null}
          </span>
          <span className="lmv-persona-line">
            {draft.identity.trim() === '' ? t('life.persona.hint') : draft.identity}
          </span>
          <span className="lmv-meta">
            <span>{t('life.persona.address')}：{draft.address.trim() === '' ? '—' : draft.address}</span>
            <span>{t('life.persona.temperament')}：{draft.temperament.trim() === '' ? '—' : draft.temperament}</span>
            <span>{t('life.persona.examples')}：{examples.filter((item) => item.user.trim() !== '').length}</span>
          </span>
        </div>
        {dirty ? <span className="lmv-badge lmv-badge-warn">{t('life.persona.dirtyBadge')}</span> : null}
        <Button
          variant="primary"
          disabled={save.busy}
          onClick={saveNow}
        >
          <Icon name="check" />{t('life.common.save')}
        </Button>
      </div>
      {state.data.usingDefault ? <Notice kind="warn">{t('life.persona.usingDefault')}</Notice> : null}
      {save.error !== null ? <PaneError error={save.error} /> : null}
      {applyPreset.error !== null ? <PaneError error={applyPreset.error} /> : null}
      {fillAnchors.error !== null ? <PaneError error={fillAnchors.error} /> : null}

      {/* Suggestions come from the user's own memories and are applied one by
          one — the engine never rewrites the persona on its own. */}
      <EvolutionCard onApplied={() => { state.reload(); props.onChanged() }} />

      {/* The check runs on the draft, so a contradiction is caught while typing
          rather than after it has been written into Persona.md. */}
      <Card
        title={<><Icon name="shield" />{t('life.persona.check')}</>}
        actions={
          <div className="lmv-wrap">
            <span
              className={`lmv-badge${projection.dropped.length > 0 ? ' lmv-badge-warn' : ''}`}
              title={t('life.persona.budgetHint')}
            >
              {t('life.persona.budget', { used: projection.core.length, limit: coreLimit })}
            </span>
            {healthy ? (
              <span className="lmv-badge lmv-badge-ok">{t('life.persona.checkOk')}</span>
            ) : (
              <span className="lmv-badge lmv-badge-warn">{issues.length}</span>
            )}
          </div>
        }
      >
        {/* A bar reads at a glance; the number next to it is for precision.
            Thresholds: >85% warns to trim, >100% means fields are being cut. */}
        <div
          className={`lmv-budget lmv-budget-${budgetLevel}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={coreLimit}
          aria-valuenow={projection.core.length}
          title={t('life.persona.budgetHint')}
        >
          <div className="lmv-budget-fill" style={{ width: `${String(budgetPct)}%` }} />
        </div>
        {healthy ? (
          <p className="lmv-subhead">{t('life.persona.checkOkHint')}</p>
        ) : (
          <div className="lmv-stack">
            {issues.map((issue) => (
              <div key={issue.code} className={`lmv-check-row lmv-check-${issue.severity}`}>
                <span className="lmv-check-dot" aria-hidden="true" />
                <span className="lmv-grow">
                  <span className="lmv-check-title">{t(`life.check.${issue.code}`)}</span>
                  <span className="lmv-check-hint">
                    {t(`life.check.${issue.code}.hint`, { sample: issue.sample })}
                  </span>
                </span>
                {anchorFields.includes(issue.field) ? (
                  <Button variant="ghost" onClick={() => { setShowAnchors(true) }}>
                    {t('life.persona.checkFix')}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>

      {presets.data?.available === true && presets.data.items.length > 0 ? (
        <Card
          title={<><Icon name="spark" />{t('life.persona.presets')}</>}
          actions={
            <div className="lmv-wrap">
              <Button
                variant="ghost"
                onClick={() => {
                  const payload = {
                    product: 'dsh-longterm-memory.persona',
                    version: 1,
                    exportedAt: new Date().toISOString(),
                    persona: {
                      ...draft,
                      scenario,
                      catchphrases: splitPhrases(phrases),
                      avoid: splitPhrases(avoid),
                      examples,
                    },
                  }
                  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
                  const url = URL.createObjectURL(blob)
                  const anchor = document.createElement('a')
                  anchor.href = url
                  anchor.download = `persona-${draft.name.trim() === '' ? 'companion' : draft.name.trim()}.json`
                  anchor.click()
                  URL.revokeObjectURL(url)
                }}
              >
                <Icon name="upload" size={13} />
                {t('life.persona.export')}
              </Button>
              <Button variant="ghost" onClick={() => { importRef.current?.click() }}>
                <Icon name="plus" size={13} />
                {t('life.persona.import')}
              </Button>
            </div>
          }
        >
          <p className="lmv-subhead">{t('life.persona.presetHint')}</p>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            aria-label={t('life.persona.import')}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file === undefined) return
              void file.text().then((text) => {
                const applied = applyPersonaFile(text, {
                  setDraftField: set,
                  setScenario,
                  setPhrases,
                  setAvoid,
                  setExamples,
                })
                setImportNote(applied === null ? 'bad' : String(applied))
                if (applied !== null) setShowAnchors(true)
              }).catch(() => { setImportNote('bad') })
            }}
          />
          {importNote === null ? null : (
            <Notice kind={importNote === 'bad' ? 'warn' : 'ok'}>
              {importNote === 'bad'
                ? t('life.persona.importBad')
                : t('life.persona.importDone', { count: importNote })}
            </Notice>
          )}
          <div className="lmv-preset-grid">
            {presets.data.items.map((preset) => {
              const armed = pendingPreset === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`lmv-preset${armed ? ' lmv-preset-armed' : ''}`}
                  disabled={applyPreset.busy}
                  title={t(`life.preset.${preset.id}.tagline`)}
                  onClick={() => {
                    // Two-step: applying a preset overwrites every field, including
                    // the user's own edits, so it never happens on a single click.
                    if (pendingPreset !== preset.id) { setPendingPreset(preset.id); return }
                    setPendingPreset(null)
                    void applyPreset.run(preset.id)
                      .then(() => { state.reload(); props.onChanged() })
                      .catch(() => undefined)
                  }}
                >
                  <span className="lmv-preset-name">{t(`life.preset.${preset.id}.label`)}</span>
                  <span className="lmv-preset-tag">{t(`life.preset.${preset.id}.tagline`)}</span>
                  {armed ? <span className="lmv-preset-flag">{t('life.persona.presetConfirm')}</span> : null}
                </button>
              )
            })}
          </div>
        </Card>
      ) : null}

      {/* One real call: the only honest answer to "does this persona sound right". */}
      <Card
        title={<><Icon name="bolt" />{t('life.persona.try')}</>}
        actions={<span className="lmv-meta">{t('life.persona.tryCost')}</span>}
      >
        <p className="lmv-subhead">{t('life.persona.tryHint')}</p>
        <div className="lmv-capture">
          <TextInput
            value={utterance}
            placeholder={t('life.persona.tryPlaceholder')}
            ariaLabel={t('life.persona.try')}
            onChange={setUtterance}
            onEnter={() => {
              if (tryOnce.busy || utterance.trim().length === 0) return
              void (async () => {
                try {
                  const result = await tryOnce.run(utterance)
                  if (result !== undefined) {
                    setTryResult(result)
                    setShowPrompt(false)
                  }
                } catch {
                  /* rendered from the mutation state */
                }
              })()
            }}
          />
          <Button
            variant="primary"
            disabled={tryOnce.busy || utterance.trim().length === 0}
            onClick={() => {
              void (async () => {
                try {
                  const result = await tryOnce.run(utterance)
                  if (result !== undefined) {
                    setTryResult(result)
                    setShowPrompt(false)
                  }
                } catch {
                  /* rendered from the mutation state */
                }
              })()
            }}
          >
            <Icon name="bolt" size={13} />
            {t('life.persona.tryRun')}
          </Button>
        </div>

        {tryOnce.busy ? <Loading label={t('life.persona.tryWorking')} /> : null}
        {tryOnce.error === null ? null : <PaneError error={tryOnce.error} />}

        {tryResult === null ? null : (
          <>
            {(tryResult.droppedLayers ?? []).length > 0 ? (
              <Notice kind="warn">
                {t('life.persona.tryDropped', {
                  fields: (tryResult.droppedLayers ?? []).map((layer) => layer.label).join('、'),
                })}
              </Notice>
            ) : null}
            {tryResult.reply === null ? (
              <Notice kind="warn">{tryResult.reason ?? t('life.persona.tryEmpty')}</Notice>
            ) : (
              <div className="lmv-chat">
                <div className="lmv-chat-turn">
                  <span className="lmv-bubble lmv-bubble-user">{tryResult.utterance}</span>
                  <span className="lmv-bubble lmv-bubble-assistant">{tryResult.reply}</span>
                </div>
              </div>
            )}
            <div className="lmv-wrap">
              {tryResult.provider === null ? null : (
                <span className="lmv-meta">{`${tryResult.provider} · ${tryResult.model ?? ''}`}</span>
              )}
              <Button variant="ghost" onClick={() => { setShowPrompt((open) => !open) }}>
                <Icon name="review" size={13} />
                {showPrompt ? t('life.persona.tryHidePrompt') : t('life.persona.tryShowPrompt')}
              </Button>
            </div>
            <Collapse open={showPrompt}>
              <pre className="lmv-pre">{tryResult.systemPrompt}</pre>
            </Collapse>          </>
        )}
      </Card>

      {/* The persona as a conversation, not as a form: this is what the voice
          actually sounds like, built from the same fields the form edits. */}
      <Card
        title={<><Icon name="spark" />{t('life.persona.preview')}</>}
        actions={
          <span className="lmv-meta">
            {t(`life.tone.${draft.tone}`)} · {draft.address.trim() === '' ? '—' : draft.address}
          </span>
        }
      >
        <p className="lmv-subhead">{t('life.persona.previewHint')}</p>
        {previewExamples.length === 0 ? (
          <Notice kind="warn">{t('life.persona.previewEmpty')}</Notice>
        ) : (
          <div className="lmv-chat">
            {previewExamples.map((example, index) => (
              <div key={`chat-${String(index)}`} className="lmv-chat-turn">
                <span className="lmv-bubble lmv-bubble-user">{example.user}</span>
                <span className="lmv-bubble lmv-bubble-assistant">{example.assistant}</span>
              </div>
            ))}
          </div>
        )}
        {splitPhrases(phrases).length === 0 && splitPhrases(avoid).length === 0 ? null : (
          <div className="lmv-chipbar">
            {splitPhrases(phrases).slice(0, 5).map((phrase) => (
              <span key={`p-${phrase}`} className="lmv-chip">{phrase}</span>
            ))}
            {splitPhrases(avoid).slice(0, 5).map((phrase) => (
              <span key={`a-${phrase}`} className="lmv-chip lmv-chip-warn">{`× ${phrase}`}</span>
            ))}
          </div>
        )}
      </Card>

      <Card title={t('life.persona.title')}>
        <Field label={t('life.persona.name')}>
          <TextInput value={draft.name} onChange={(v) => { set('name', v) }} />
        </Field>
        <Field label={t('life.persona.identity')}>
          <TextArea value={draft.identity} onChange={(v) => { set('identity', v) }} />
        </Field>
        <div className="lmv-wrap" style={{ alignItems: 'flex-start' }}>
          <Field label={t('life.persona.temperament')}>
            <TextInput value={draft.temperament} onChange={(v) => { set('temperament', v) }} />
          </Field>
          <Field label={t('life.persona.address')}>
            <TextInput value={draft.address} onChange={(v) => { set('address', v) }} />
          </Field>
          <Field label={t('life.persona.tone')}>
            <Select value={draft.tone}
              options={[
                { value: 'gentle', label: t('life.tone.gentle') },
                { value: 'lively', label: t('life.tone.lively') },
                { value: 'rational', label: t('life.tone.rational') },
                { value: 'humorous', label: t('life.tone.humorous') },
              ]}
              onChange={(v) => { set('tone', v) }} />
          </Field>
        </div>
        <Field label={t('life.persona.language')}>
          <TextArea value={draft.languageHabits} onChange={(v) => { set('languageHabits', v) }} />
        </Field>
        <Notice kind="info">{t('life.persona.boundaries')}</Notice>
      </Card>

      <Card
        title={<><Icon name="bolt" />{t('life.persona.anchors')}</>}
        actions={
          <Button
            variant="ghost"
            ariaExpanded={showAnchors}
            onClick={() => { setShowAnchors((current) => !current) }}
          >
            <DisclosureChevron open={showAnchors} />
            {showAnchors ? t('common.less') : t('common.more')}
          </Button>
        }
      >
        <p className="lmv-subhead">{t('life.persona.anchorsHint')}</p>
        <Collapse open={showAnchors}>
          <div className="lmv-anchors">
            <Field label={t('life.persona.scenario')}>
              <TextInput value={scenario} onChange={setScenario} placeholder={t('life.persona.scenarioPlaceholder')} />
            </Field>
            <Field label={t('life.persona.catchphrases')}>
              <TextInput value={phrases} onChange={setPhrases} placeholder={t('life.persona.catchphrasesPlaceholder')} />
            </Field>
            <Field label={t('life.persona.avoid')}>
              <TextInput value={avoid} onChange={setAvoid} placeholder={t('life.persona.avoidPlaceholder')} />
            </Field>
          </div>
        </Collapse>
      </Card>

      <Card title={t('life.persona.examples')}>
        <p className="lmv-subhead">{t('life.persona.examplesHint')}</p>
        {examples.length === 0 || examples.every((item) => item.user.trim() === '') ? (
          <div className="lmv-wrap">
            <Notice kind="warn">{t('life.persona.noExamples')}</Notice>
            <Select
              value={fillPreset}
              options={(presets.data?.items ?? []).map((preset) => ({
                value: preset.id,
                label: t(`life.preset.${preset.id}.label`),
              }))}
              onChange={setFillPreset}
            />
            <Button
              disabled={fillAnchors.busy}
              onClick={() => {
                void fillAnchors.run(fillPreset)
                  .then(() => { state.reload(); props.onChanged() })
                  .catch(() => undefined)
              }}
            >{t('life.persona.fillFromPreset')}</Button>
          </div>
        ) : null}
        {[0, 1, 2].map((index) => {
          const example = examples[index] ?? { user: '', assistant: '' }
          return (
            <div key={index} className="lmv-example">
              <span className="lmv-example-index">{`#${String(index + 1)}`}</span>
              <TextArea
                rows={2}
                value={example.user}
                placeholder={t('life.persona.exampleUser')}
                ariaLabel={`${t('life.persona.exampleUser')} ${String(index + 1)}`}
                onChange={(v) => { setExamples(withExample(examples, index, 'user', v)) }}
              />
              <TextArea
                rows={2}
                value={example.assistant}
                placeholder={t('life.persona.exampleAssistant')}
                ariaLabel={`${t('life.persona.exampleAssistant')} ${String(index + 1)}`}
                onChange={(v) => { setExamples(withExample(examples, index, 'assistant', v)) }}
              />
            </div>
          )
        })}
      </Card>

      {/* The save action follows the edits: edits live at the bottom of a long
          page, so the savebar appears there exactly when there is something to
          save, instead of the user scrolling back up to find the hero button. */}
      {dirty ? (
        <div className="lmv-savebar">
          <span className="lmv-grow">{t('life.persona.dirtyHint')}</span>
          <Button variant="ghost" onClick={() => { if (state.data !== null) loadSaved(state.data.documents) }}>
            {t('life.persona.revert')}
          </Button>
          <Button variant="primary" disabled={save.busy} onClick={saveNow}>
            <Icon name="check" />{t('life.common.save')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Persona evolution: a reviewable queue, never an automatic rewrite.
 *
 * The engine reads the user's memories and proposes a handful of small changes
 * (how to address them, a habitual phrase, something they said they dislike, a
 * tone shift). Each row shows its evidence count and confidence; applying is a
 * click, and applying writes `Persona.md` through the normal validated path.
 */
function EvolutionCard(props: { onApplied: () => void }): ReactElement {
  const t = useT()
  const { toast } = usePage()
  const state = useAsync(() => call('evolutionList', {}), [])
  const scan = useMutation(() => call('evolutionScan', {}))
  const apply = useMutation((id: string) => call('evolutionApply', { id }))
  const dismiss = useMutation((id: string) => call('evolutionDismiss', { id }))
  const revert = useMutation((id: string) => call('evolutionRevert', { id }))

  const all = state.data?.items ?? []
  const items = all.filter((item) => item.status === 'pending')
  // Applied rows stay visible: accepting something is a decision worth being
  // able to undo a week later, and hiding it would make the undo impossible.
  const applied = all.filter((item) => item.status === 'applied').slice(-5).reverse()

  const fieldLabel = (field: 'address' | 'catchphrases' | 'avoid' | 'tone'): string => {
    if (field === 'address') return t('life.persona.address')
    if (field === 'catchphrases') return t('life.persona.catchphrases')
    if (field === 'avoid') return t('life.persona.avoid')
    return t('life.persona.tone')
  }

  return (
    <Card
      title={<><Icon name="spark" />{t('life.persona.evolution.title')}</>}
      actions={
        <div className="lmv-wrap">
          {items.length === 0 ? null : <span className="lmv-badge lmv-badge-brand">{items.length}</span>}
          <Button
            variant="ghost"
            disabled={scan.busy}
            onClick={() => {
              void scan.run()
                .then((result) => {
                  const count = result === undefined ? 0 : result.items.length
                  toast(t('life.persona.evolution.scanToast', { count }), 'ok')
                })
                .catch(() => undefined)
            }}
          >
            <Icon name="refresh" size={13} />
            {scan.busy ? t('life.persona.evolution.scanning') : t('life.persona.evolution.scan')}
          </Button>
        </div>
      }
    >
      <p className="lmv-subhead">{t('life.persona.evolution.hint')}</p>
      {state.loading ? <Loading label={t('common.loading')} /> : null}
      {state.error !== null ? <PaneError error={state.error} onRetry={state.reload} /> : null}
      {state.data !== null && state.data !== undefined && !state.data.available ? (
        <Notice kind="warn">{state.data.reason ?? t('life.persona.evolution.unavailable')}</Notice>
      ) : null}
      {state.data?.available === true && items.length === 0 ? (
        <span className="lmv-subhead">{t('life.persona.evolution.empty')}</span>
      ) : null}

      {items.map((item) => (
        <div key={item.id} className="lmv-check-row lmv-check-tip">
          <span className="lmv-check-dot" aria-hidden="true" />
          <span className="lmv-grow">
            <span className="lmv-check-title">
              {`${fieldLabel(item.field)} → ${item.proposed}`}
            </span>
            <span className="lmv-check-hint">
              {item.reason}
              {item.evidence.length === 0 ? '' : ` · ${t('life.persona.evolution.evidence', { count: item.evidence.length })}`}
              {` · ${t(`life.persona.evolution.confidence.${item.confidence}`)}`}
            </span>
          </span>
          <div className="lmv-wrap">
            <Button
              variant="primary"
              size="sm"
              disabled={apply.busy}
              onClick={() => {
                void apply.run(item.id)
                  .then(() => { state.reload(); props.onApplied(); toast(t('life.persona.evolution.appliedToast'), 'ok') })
                  .catch(() => undefined)
              }}
            >{t('life.persona.evolution.apply')}</Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={dismiss.busy}
              onClick={() => {
                void dismiss.run(item.id).then(() => { state.reload() }).catch(() => undefined)
              }}
            >{t('life.persona.evolution.dismiss')}</Button>
          </div>
        </div>
      ))}
      {applied.length === 0 ? null : (
        <div className="lmv-stack">
          <span className="lmv-kicker">{t('life.persona.evolution.appliedTitle')}</span>
          {applied.map((item) => (
            <div key={item.id} className="lmv-check-row">
              <span className="lmv-check-dot lmv-check-dot-ok" aria-hidden="true" />
              <span className="lmv-grow">
                <span className="lmv-check-title">{`${fieldLabel(item.field)} → ${item.proposed}`}</span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={revert.busy}
                onClick={() => {
                  void revert.run(item.id)
                    .then(() => { state.reload(); props.onApplied(); toast(t('life.persona.evolution.revertedToast'), 'ok') })
                    .catch(() => undefined)
                }}
              >{t('life.persona.evolution.revert')}</Button>
            </div>
          ))}
        </div>
      )}
      {apply.error === null ? null : <PaneError error={apply.error} />}
      {revert.error === null ? null : <PaneError error={revert.error} />}
      {scan.error === null ? null : <PaneError error={scan.error} />}
    </Card>
  )
}

/**
 * Migration wizard. One row, one explicit decision, one RPC call. There is no
 * "select all" and no bulk endpoint (§六 / §十一).
 */
