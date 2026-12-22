/**
 * Sticker library and send-rhythm controls for the Companion centre.
 *
 * @module dsh-longterm-memory/client/views/life/stickers-pane
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { call, useAsync, useMutation } from '../../api.js'
import { useT } from '../../i18n.js'
import { usePage } from '../../page-api.js'
import {
  Button, Card, Empty, Field, Icon, KvList, Notice, NumberInput, Skeleton, TextInput,
} from '../../ui.js'
import type { StickerImportRequest, StickerWire } from '../../../shared/protocol.js'
import {
  EmotionChipBar, PaneError, STICKER_FILTERS, StickerThumb,
  extensionOf, fileToBase64, tagsFromFileName,
} from './shared.js'
function StickerRhythmCard(): ReactElement | null {
  const t = useT()
  const { toast } = usePage()
  const state = useAsync(() => call('stickerPolicy', {}), [])
  const save = useMutation((patch: { minGapMinutes: number; maxPer24h: number; probability: number; quietTags: string[] }) =>
    call('stickerPolicyUpdate', patch))
  const [gap, setGap] = useState('4')
  const [cap, setCap] = useState('40')
  const [chance, setChance] = useState('100')
  const [quiet, setQuiet] = useState('')

  const data = state.data
  // Seed the form once per load, not on every render: the user may be mid-edit.
  const seeded = useRef<string | null>(null)
  useEffect(() => {
    if (data === null || data === undefined || !data.available) return
    const stamp = `${data.policy.minGapMinutes}/${data.policy.maxPer24h}/${data.policy.probability}/${data.policy.quietTags.join(',')}`
    if (seeded.current === stamp) return
    seeded.current = stamp
    setGap(String(data.policy.minGapMinutes))
    setCap(String(data.policy.maxPer24h))
    setChance(String(Math.round(data.policy.probability * 100)))
    setQuiet(data.policy.quietTags.join('，'))
  }, [data])

  if (state.loading) return null
  // Absent on a bridge without a policy: the library itself still works.
  if (data === null || data === undefined || !data.available) return null

  const dirty =
    Number(gap) !== data.policy.minGapMinutes
    || Number(cap) !== data.policy.maxPer24h
    || Math.round(data.policy.probability * 100) !== Number(chance)
    || quiet !== data.policy.quietTags.join('，')

  const commit = (): void => {
    void save.run({
      minGapMinutes: Math.max(0, Math.min(720, Number(gap) || 0)),
      maxPer24h: Math.max(0, Math.min(500, Number(cap) || 0)),
      probability: Math.max(0, Math.min(100, Number(chance) || 0)) / 100,
      quietTags: quiet.split(/[,，\s]+/).map((tag) => tag.trim()).filter((tag) => tag.length > 0),
    })
      .then((result) => {
        if (result === undefined) return
        seeded.current = null
        state.reload()
        toast(t('life.stickers.rhythmSaved'), 'ok')
      })
      .catch(() => undefined)
  }

  const lastSent = data.state.lastSentAt === null
    ? t('life.stickers.rhythmNever')
    : new Date(data.state.lastSentAt).toLocaleString()

  return (
    <Card
      title={<><Icon name="clock" />{t('life.stickers.rhythmTitle')}</>}
      actions={<span className="lmv-meta">{t('life.stickers.rhythmSent', { count: data.state.sentLast24h })}</span>}
    >
      <p className="lmv-subhead">{t('life.stickers.rhythmHint')}</p>
      <div className="lmv-form-4">
        <Field label={t('life.stickers.rhythmGap')}>
          <NumberInput value={Number(gap)} min={0} max={720} ariaLabel={t('life.stickers.rhythmGap')} onChange={(value) => { setGap(String(value)) }} />
        </Field>
        <Field label={t('life.stickers.rhythmCap')}>
          <NumberInput value={Number(cap)} min={0} max={500} ariaLabel={t('life.stickers.rhythmCap')} onChange={(value) => { setCap(String(value)) }} />
        </Field>
        <Field label={t('life.stickers.rhythmChance')}>
          <NumberInput value={Number(chance)} min={0} max={100} ariaLabel={t('life.stickers.rhythmChance')} onChange={(value) => { setChance(String(value)) }} />
        </Field>
        <Field label={t('life.stickers.rhythmQuiet')}>
          <TextInput value={quiet} placeholder={t('life.stickers.rhythmQuietPlaceholder')} ariaLabel={t('life.stickers.rhythmQuiet')} onChange={setQuiet} />
        </Field>
      </div>
      <div className="lmv-wrap">
        <Button variant={dirty ? 'primary' : 'default'} disabled={!dirty || save.busy} onClick={commit}>
          {save.busy ? t('common.saving') : t('life.common.save')}
        </Button>
        <span className="lmv-meta">{t('life.stickers.rhythmLast', { at: lastSent })}</span>
      </div>
      {save.error === null ? null : <PaneError error={save.error} />}
    </Card>
  )
}

export function StickersPane(): ReactElement {
  const t = useT()
  const { toast } = usePage()
  const state = useAsync(() => call('stickerLibrary', {}), [])
  const imported = useMutation((payload: StickerImportRequest) => call('stickerImport', payload))
  const update = useMutation((id: string, patch: { enabled?: boolean; favorite?: boolean; description?: string; tags?: string[] }) =>
    call('stickerUpdate', { id, ...patch }))
  const remove = useMutation((id: string) => call('stickerDelete', { id, confirm: true }))
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [metaEdit, setMetaEdit] = useState<{ id: string; description: string; tags: string } | null>(null)
  const [description, setDescription] = useState('')
  const [tags, setTags] = useState('')
  const [importError, setImportError] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'enabled' | 'favorite' | 'frequent' | 'unused'>('all')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [dragging, setDragging] = useState(false)
  /** Per-file progress: a five-file batch is ~5 RPCs, and silence reads as a hang. */
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const refresh = (): void => { state.reload() }

  if (state.loading) return (<div className="lmv-stack"><Skeleton variant="card" /><Skeleton variant="grid" count={6} /></div>)
  if (state.error !== null) return <PaneError error={state.error} onRetry={state.reload} />
  const library = state.data
  if (library === null || library === undefined) return <Notice kind="warn">{t('life.stickers.unavailable')}</Notice>
  if (!library.available) {
    return (
      <Card title={t('life.stickers.title')}>
        <Notice kind="warn">{library.reason ?? t('life.stickers.unavailable')}</Notice>
        <KvList items={[{ key: t('life.common.contract'), value: 'sticker-library@v1' }]} />
      </Card>
    )
  }

  /**
   * Multi-select upload, one request per file.
   *
   * There is deliberately no batch endpoint (§八.2: per-id operations only), so
   * the page loops and reports per-file failures instead of failing the whole
   * selection. The description/tags currently typed apply to every file in this
   * batch — that is what a user filling them in before picking files expects.
   */
  const onPick = (files: FileList | null): void => {
    if (files === null || files.length === 0) return
    setImportError(null)
    void (async () => {
      const picked = [...files]
      // The QQ side selects stickers by tag, and the usual pack convention puts
      // the emotion in the file name (`晚安_warm_01.png`). When the field is
      // empty, seed it from the first file instead of importing untagged.
      const typedTags = tags.split(/[,，\s]+/).filter((tag) => tag.length > 0)
      const inferred = typedTags.length === 0 ? tagsFromFileName(picked[0]?.name ?? '') : []
      const tagsForUpload = typedTags.length > 0 ? typedTags : inferred
      if (inferred.length > 0) setTags(inferred.join('，'))
      const problems: string[] = []
      let accepted = 0
      setImportProgress({ done: 0, total: picked.length })
      for (const [index, file] of picked.entries()) {
        try {
          const dataBase64 = await fileToBase64(file)
          const result = await imported.run({
            fileName: file.name,
            dataBase64,
            ...(description.trim() === '' ? {} : { description: description.trim() }),
            ...(tagsForUpload.length === 0 ? {} : { tags: tagsForUpload }),
          })
          if (result !== undefined && result.reason !== null) problems.push(`${file.name}: ${result.reason}`)
          else if (result !== undefined && result.id !== null) accepted += 1
        } catch {
          // `imported.error` already carries the message for the notice below.
        }
        setImportProgress({ done: index + 1, total: picked.length })
      }
      setImportProgress(null)
      if (accepted > 0) { setDescription(''); setTags('') }
      refresh()
      // Immediate summary toast; the detail stays inline for anything failed.
      if (accepted > 0) toast(t('life.stickers.importDoneToast', { count: accepted }), 'ok')
      if (problems.length > 0) {
        setImportError(problems.join('；'))
        toast(t('life.stickers.importFailedToast', { count: problems.length }), 'error')
      }
    })()
  }

  // Favourites first, then most-used: the tray should open on the ones that
  // actually get sent. Filtering is client-side because the catalogue is small
  // and every keystroke must not cost a round-trip.
  const visible: StickerWire[] = library.items
    .filter((item) =>
      filter === 'enabled'
        ? item.enabled
        : filter === 'favorite'
          ? item.favorite
          : filter === 'unused'
            ? item.usedCount === 0
            : filter === 'frequent'
              // "Frequently used" is the tray most people actually want: the ones
              // the bot has already reached for, most-used first.
              ? item.usedCount > 0
              : true,
    )
    .filter((item) => (tagFilter === null ? true : item.tags.includes(tagFilter)))
    .filter((item) => {
      const needle = query.trim().toLowerCase()
      if (needle === '') return true
      return `${item.description} ${item.tags.join(' ')} ${item.file}`.toLowerCase().includes(needle)
    })
    .slice()
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.usedCount - a.usedCount)

  // Emotion tags are the dimension the QQ side actually selects on, so they get
  // a one-click filter instead of being buried in the search box.
  const tagCounts = new Map<string, number>()
  for (const item of library.items) {
    for (const tag of item.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
  }
  const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10)
  const neverUsed = library.items.filter((item) => item.usedCount === 0).length

  const picker = (
    <input
      ref={fileRef}
      type="file"
      accept="image/*"
      multiple
      hidden
      aria-label={t('life.stickers.import')}
      onClick={(event) => { event.stopPropagation() }}
      onChange={(event) => { onPick(event.target.files); event.target.value = '' }}
    />
  )

  return (
    <div className="lmv-stack">
      {/* Rhythm sits above the library: it decides whether anything gets sent. */}
      <StickerRhythmCard />
      <Card
        title={<><Icon name="image" />{t('life.stickers.title')}</>}
        actions={<span className="lmv-meta">{library.source === 'vault' ? t('life.stickers.sourceVault') : t('life.stickers.sourcePlugin')}</span>}
      >
        <div className="lmv-wrap">
          <span className="lmv-badge">{t('life.stickers.total')}: {library.total}</span>
          <span className="lmv-badge lmv-badge-ok">{t('life.stickers.enabledCount')}: {library.enabledCount}</span>
          <span className="lmv-badge">{t('life.stickers.storage')}: <span className="lmv-mono">{library.storagePath ?? '—'}</span></span>
        </div>
        <p className="lmv-subhead">{t('life.stickers.owner')}</p>

        <div
          className={`lmv-drop${dragging ? ' lmv-drop-on' : ''}${library.total > 0 ? ' lmv-drop-compact' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => { fileRef.current?.click() }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              fileRef.current?.click()
            }
          }}
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => { setDragging(false) }}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            onPick(event.dataTransfer.files)
          }}
        >
          <Icon name="upload" size={20} />
          <span className="lmv-drop-title">{t('life.stickers.dropTitle')}</span>
          <span className="lmv-drop-hint">{t('life.stickers.importHint')}</span>
          {picker}
        </div>

        <div className="lmv-toolbar">
          <Field label={t('life.stickers.descPlaceholder')}>
            <TextInput
              value={description}
              onChange={setDescription}
              placeholder={t('life.stickers.descPlaceholder')}
              ariaLabel={t('life.stickers.descPlaceholder')}
            />
          </Field>
          <Field label={t('life.stickers.tags')}>
            <TextInput
              value={tags}
              onChange={setTags}
              placeholder={t('life.stickers.tagsPlaceholder')}
              ariaLabel={t('life.stickers.tagsPlaceholder')}
            />
          </Field>
        </div>

        <EmotionChipBar tags={tags} onChange={setTags} />

        {importProgress === null ? null : (
          <span className="lmv-meta" role="status">
            {t('life.stickers.importProgress', { done: importProgress.done, total: importProgress.total })}
          </span>
        )}

        {imported.error !== null ? <PaneError error={imported.error} /> : null}
        {importError !== null ? <Notice kind="warn">{importError}</Notice> : null}
        {update.error !== null ? <PaneError error={update.error} /> : null}
        {remove.error !== null ? <PaneError error={remove.error} /> : null}
        <Notice kind="info">{t('life.stickers.boundary')}</Notice>
      </Card>

      <Card
        title={<><Icon name="stickers" />{t('life.stickers.library')}</>}
        actions={
          <div className="lmv-seg" role="group" aria-label={t('life.stickers.library')}>
            {STICKER_FILTERS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={`lmv-seg-btn${filter === entry.key ? ' lmv-seg-btn-on' : ''}`}
                aria-pressed={filter === entry.key}
                onClick={() => { setFilter(entry.key) }}
              >{t(entry.labelKey)}</button>
            ))}
          </div>
        }
      >
        <TextInput
          value={query}
          onChange={setQuery}
          type="search"
          block
          placeholder={t('life.stickers.search')}
          ariaLabel={t('life.stickers.search')}
        />

        {library.items.length === 0 ? null : (
          <div className="lmv-chipbar">
            {topTags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                className={`lmv-tag${tagFilter === tag ? ' lmv-tag-on' : ''}`}
                onClick={() => { setTagFilter(tagFilter === tag ? null : tag) }}
              >
                {`#${tag}`}
                <span className="lmv-sep">{` ${String(count)}`}</span>
              </button>
            ))}
            {neverUsed === 0 ? null : (
              <button
                type="button"
                className={`lmv-tag${filter === 'unused' ? ' lmv-tag-on' : ''}`}
                onClick={() => { setFilter(filter === 'unused' ? 'all' : 'unused') }}
              >
                {t('life.stickers.filterUnused')}
                <span className="lmv-sep">{` ${String(neverUsed)}`}</span>
              </button>
            )}
            {tagFilter === null ? null : (
              <Button variant="ghost" onClick={() => { setTagFilter(null) }}>{t('common.reset')}</Button>
            )}
          </div>
        )}

        {library.items.length === 0 ? (
          <Empty
            icon="stickers"
            title={t('life.stickers.empty')}
            hint={t('life.stickers.emptyHint')}
            action={<Button onClick={() => { fileRef.current?.click() }}><Icon name="plus" />{t('life.stickers.import')}</Button>}
          />
        ) : visible.length === 0 ? (
          <Empty icon="search" title={t('life.stickers.noMatch')} />
        ) : (
          <div className="lmv-sticker-grid">
            {visible.map((item) => (
              <div key={item.id} className={`lmv-sticker${item.enabled ? '' : ' lmv-sticker-off'}`}>
                <div className="lmv-sticker-art">
                  <StickerThumb id={item.id} />
                  <span className="lmv-sticker-ext">{extensionOf(item.file)}</span>
                </div>
                {metaEdit !== null && metaEdit.id === item.id ? (
                  <div className="lmv-sticker-edit">
                    <TextInput
                      value={metaEdit.description}
                      placeholder={t('life.stickers.descPlaceholder')}
                      ariaLabel={t('life.stickers.descPlaceholder')}
                      onChange={(value) => { setMetaEdit({ ...metaEdit, description: value }) }}
                    />
                    <TextInput
                      value={metaEdit.tags}
                      placeholder={t('life.stickers.tagsPlaceholder')}
                      ariaLabel={t('life.stickers.tagsPlaceholder')}
                      onChange={(value) => { setMetaEdit({ ...metaEdit, tags: value }) }}
                    />
                    {/* Same one-click palette as the upload area: retagging an
                        existing sticker must not be harder than creating one. */}
                    <EmotionChipBar tags={metaEdit.tags} onChange={(value) => { setMetaEdit({ ...metaEdit, tags: value }) }} />
                    <div className="lmv-sticker-foot">
                      <div className="lmv-sticker-actions">
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={update.busy}
                          onClick={() => {
                            void update
                              .run(item.id, {
                                description: metaEdit.description.trim(),
                                tags: metaEdit.tags.split(/[,，\s]+/).map((tag) => tag.trim()).filter((tag) => tag.length > 0),
                              })
                              .then(() => { setMetaEdit(null); refresh() })
                              .catch(() => undefined)
                          }}
                        >{t('common.save')}</Button>
                        <Button variant="ghost" size="sm" onClick={() => { setMetaEdit(null) }}>
                          {t('common.cancel')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <span className="lmv-sticker-name" title={item.description === '' ? item.file : item.description}>
                      {item.description === '' ? item.file : item.description}
                    </span>
                    <span className="lmv-sticker-tags">
                      {item.source === undefined ? null : (
                        <span className={`lmv-src lmv-src-${item.source}`}>{t(`life.stickers.source.${item.source}`)}</span>
                      )}
                      {item.tags.length === 0
                        ? `${t('life.stickers.used')} ${String(item.usedCount)}`
                        : `${item.tags.map((tag) => `#${tag}`).join(' ')} · ${String(item.usedCount)}`}
                    </span>
                    <div className="lmv-sticker-foot">
                      <div className="lmv-sticker-actions">
                        <Button
                          variant="ghost"
                          title={t('life.stickers.editMeta')}
                          ariaLabel={t('life.stickers.editMeta')}
                          onClick={() => {
                            setMetaEdit({ id: item.id, description: item.description, tags: item.tags.join('，') })
                          }}
                        >
                          <Icon name="edit" size={13} />
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={update.busy}
                          title={t('life.stickers.favorite')}
                          ariaLabel={t('life.stickers.favorite')}
                          onClick={() => {
                            void update.run(item.id, { favorite: !item.favorite }).then(refresh).catch(() => undefined)
                          }}
                        >
                          <Icon name={item.favorite ? 'starOn' : 'star'} size={13} />
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={update.busy}
                          onClick={() => {
                            void update.run(item.id, { enabled: !item.enabled }).then(refresh).catch(() => undefined)
                          }}
                        >{item.enabled ? t('life.stickers.disable') : t('life.stickers.enable')}</Button>
                      </div>
                      <Button
                        variant="danger"
                        disabled={remove.busy}
                        title={pendingDelete === item.id ? t('life.stickers.deleteConfirm') : t('common.delete')}
                        ariaLabel={t('common.delete')}
                        onClick={() => {
                          if (pendingDelete !== item.id) { setPendingDelete(item.id); return }
                          setPendingDelete(null)
                          void remove.run(item.id).then(refresh).catch(() => undefined)
                        }}
                      >
                        <Icon name={pendingDelete === item.id ? 'check' : 'trash'} size={13} />
                      </Button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        {library.rejected > 0 ? (
          <Notice kind="warn">{`${t('life.stickers.rejected')}: ${String(library.rejected)}`}</Notice>
        ) : null}
      </Card>
    </div>
  )
}

/**
 * Reminder centre (design §八.3 / WP-5 / WP-6).
 *
 * Shows the *real* reminder rows plus the passive-window state, so a user can
 * see why a due reminder has not been delivered yet instead of assuming the
 * system forgot.
 */
/**
 * Reminder delivery rhythm.
 *
 * Only this side can decide "not at night, and not every five minutes" — the
 * chat plugin sends, but it has no idea what time it is for the user. Values
 * save explicitly so a half-typed hour cannot briefly silence everything.
 */
