/**
 * Management (记忆管理): index maintenance, storage location, vault switching,
 * bulk status changes over the shared selection, and the vault-wide journal.
 *
 * Order follows "what you press often" → "what you press rarely": index
 * maintenance and the bulk actions on the current selection come first, while
 * moving the vault (a once-in-a-project operation) hides behind a disclosure so
 * it cannot be triggered by muscle memory.
 *
 * @module dsh-longterm-memory/client/views/manage
 */

import { useRef, useState } from 'react'
import type { ReactElement } from 'react'

import type { BackupImportPreview, MarkdownImportPreview, RebuildIndexResponse, SyncIndexResponse } from '../../shared/protocol.js'
import type { JournalChangeSet, MemoryStatus, VaultInfo } from '../../shared/types.js'
import { call, useAsync, useMutation } from '../api.js'
import { useT } from '../i18n.js'
import { usePage } from '../page-api.js'
import { Badge, Button, Card, Empty, ErrorNotice, Field, HistoryItem, Icon, KvList, Loading, Notice, Select, TextInput } from '../ui.js'
import { formatTime, statusLabel } from '../util.js'
import { MergeDialog } from './merge.js'

/** Render a compact, grouped timeline of journal change sets. */
function JournalTimeline(props: {
  sets: JournalChangeSet[]
  openKey: string | null
  onToggle: (key: string) => void
  onOpenMemory: (id: string) => void
  translate: (key: string, params?: Record<string, unknown>) => string
}): ReactElement {
  if (props.sets.length === 0) return <Empty icon="clock" title={props.translate('manage.journalEmpty')} />
  return (
    <div className="lmv-journal-timeline">
      {props.sets.map((set) => {
        const open = props.openKey === set.key
        return (
          <div key={set.key} className="lmv-journal-set">
            <button type="button" className="lmv-journal-set-head" onClick={() => props.onToggle(set.key)}>
              <span className="lmv-journal-dot" />
              <span className="lmv-journal-set-main">
                <span className="lmv-wrap">
                  {set.ops.map((op) => <Badge key={op} kind="brand">{op}</Badge>)}
                  <span>{set.reason}</span>
                </span>
                <span className="lmv-meta">
                  <span>{formatTime(set.at)}</span>
                  <span>{set.relatedIds.length === 0 ? props.translate('manage.journalOneMemory') : props.translate('manage.journalRelated', { count: set.relatedIds.length })}</span>
                  {set.source === undefined ? null : <span className="lmv-mono">{set.source.slice(0, 26)}</span>}
                </span>
              </span>
              <span className="lmv-journal-set-count">{String(set.entries.length)}</span>
            </button>
            {!open ? null : (
              <div className="lmv-journal-set-body">
                <Button size="sm" variant="ghost" onClick={() => props.onOpenMemory(set.id)}>
                  <Icon name="search" size={13} />
                  {props.translate('manage.journalOpenMemory')}
                </Button>
                {set.relatedIds.map((id) => (
                  <Button key={id} size="sm" variant="ghost" onClick={() => props.onOpenMemory(id)}>
                    <Icon name="links" size={13} />
                    <span className="lmv-mono">{id.slice(0, 26)}</span>
                  </Button>
                ))}
                {set.entries.map((entry, index) => (
                  <HistoryItem
                    key={entry.at + ':' + entry.id + ':' + entry.op + ':' + String(index)}
                    at={entry.at}
                    op={entry.op}
                    reason={entry.reason}
                    {...(entry.source === undefined ? {} : { source: entry.source })}
                    {...(entry.before === undefined ? {} : { before: entry.before })}
                    {...(entry.after === undefined ? {} : { after: entry.after })}
                  />
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** Render the management pane. */
export function ManageView(props: { vault: VaultInfo; onVaultChanged: () => void }): ReactElement {
  const page = usePage()
  const translate = useT()
  const overview = useAsync(() => call('overview', {}), [])
  const journal = useAsync(() => call('history', { limit: 50 }), [])
  const rebuild = useMutation(() => call('rebuildIndex', {}))
  const sync = useMutation(() => call('syncIndex', {}))
  const openVault = useMutation(() => call('openVault', {}))
  const chooseVault = useMutation((path: string) => call('chooseVault', { path }))
  const bulkStatus = useMutation(async (status: MemoryStatus) => {
    for (const id of page.selection) await call('setStatus', { id, status })
  })
  const bulkPin = useMutation(async (pinned: boolean) => {
    for (const id of page.selection) await call('setPinned', { id, pinned })
  })

  const [openNotice, setOpenNotice] = useState<{ opened: boolean; detail: string } | null>(null)
  const [vaultPath, setVaultPath] = useState('')
  const [rebuildResult, setRebuildResult] = useState<RebuildIndexResponse | null>(null)
  const [syncResult, setSyncResult] = useState<SyncIndexResponse | null>(null)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [switchOpen, setSwitchOpen] = useState(false)
  const [backupPreview, setBackupPreview] = useState<BackupImportPreview | null>(null)
  const [backupPayload, setBackupPayload] = useState('')
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupResult, setBackupResult] = useState<{ added: number; skipped: number } | null>(null)
  const [markdownFilesState, setMarkdownFilesState] = useState<{ name: string; content: string }[]>([])
  const [markdownPreview, setMarkdownPreview] = useState<MarkdownImportPreview | null>(null)
  const [markdownSelected, setMarkdownSelected] = useState(false)
  const [duplicatePolicy, setDuplicatePolicy] = useState<'skip' | 'update-inbox'>('skip')
  const [markdownProject, setMarkdownProject] = useState('')
  const markdownPreviewRef = useRef<MarkdownImportPreview | null>(null)
  const markdownFilesRef = useRef<{ name: string; content: string }[]>([])
  const [markdownBusy, setMarkdownBusy] = useState(false)
  const [markdownResult, setMarkdownResult] = useState<{ added: number; updated: number; skipped: number } | null>(null)
  const [journalOp, setJournalOp] = useState('all')
  const [journalOpen, setJournalOpen] = useState<string | null>(null)

  const refresh = (): void => {
    overview.reload()
    journal.reload()
    page.refreshStatus()
    props.onVaultChanged()
  }

  const exportBackup = async (): Promise<void> => {
    setBackupBusy(true)
    try {
      const backup = await call('exportBackup', {})
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'dsh-memory-backup-' + new Date().toISOString().slice(0, 10) + '.json'
      anchor.click()
      URL.revokeObjectURL(url)
      page.toast(translate('manage.backupExportDone', { total: backup.counts.total }), 'ok')
    } catch {
      page.toast(translate('common.error'), 'error')
    } finally {
      setBackupBusy(false)
    }
  }

  /**
   * Preview a backup file.
   *
   * `releaseInput` runs *after* the read, never before it: clearing a file input
   * drops the handles it produced, and `File.text()` on a handle from a cleared
   * input never settles in Chromium — the panel then spins forever with no error
   * and no way back except re-picking the file.
   */
  const previewBackup = async (file: File, releaseInput: () => void): Promise<void> => {
    setBackupBusy(true)
    try {
      const payload = await file.text()
      const preview = await call('importBackup', { payload })
      setBackupPayload(payload)
      setBackupPreview(preview)
    } catch {
      page.toast(translate('common.error'), 'error')
    } finally {
      releaseInput()
      setBackupBusy(false)
    }
  }

  const previewMarkdown = async (picked: File[], releaseInput: () => void): Promise<void> => {
    setMarkdownBusy(true)
    setMarkdownSelected(true)
    setMarkdownPreview(null)
    setMarkdownResult(null)
    try {
      const loaded: { name: string; content: string }[] = []
      // Read first, release the input second (see `previewBackup`).
      for (const file of picked.slice(0, 40)) loaded.push({ name: file.name, content: await file.text() })
      const preview = await call('previewMarkdownImport', {
        files: loaded,
        ...(markdownProject.trim().length === 0 ? {} : { project: markdownProject.trim() }),
      })
      markdownFilesRef.current = loaded
      markdownPreviewRef.current = preview
      setMarkdownFilesState(loaded)
      setMarkdownPreview(preview)
    } catch {
      page.toast(translate('common.error'), 'error')
      setMarkdownPreview(null)
      // Drop the placeholder: a spinner with no result and no retry is a dead end,
      // and the import button is the retry.
      setMarkdownSelected(false)
    } finally {
      releaseInput()
      setMarkdownBusy(false)
    }
  }

  const commitMarkdown = async (): Promise<void> => {
    const files = markdownFilesRef.current.length > 0 ? markdownFilesRef.current : markdownFilesState
    if (files.length === 0) return
    if (markdownPreviewRef.current === null) return
    setMarkdownBusy(true)
    try {
      const result = await call('commitMarkdownImport', {
        files,
        ...(markdownProject.trim().length === 0 ? {} : { project: markdownProject.trim() }),
        duplicatePolicy,
      })
      setMarkdownResult({ added: result.added, updated: result.updated, skipped: result.skipped })
      page.toast(translate('manage.markdownCommitDone', {
        added: result.added,
        updated: result.updated,
        skipped: result.skipped,
      }), 'ok')
      page.refreshStatus()
    } catch {
      page.toast(translate('common.error'), 'error')
    } finally {
      setMarkdownBusy(false)
    }
  }

  const commitBackup = async (): Promise<void> => {
    if (backupPayload.length === 0) return
    setBackupBusy(true)
    try {
      const result = await call('importBackupCommit', { payload: backupPayload })
      setBackupResult({ added: result.added, skipped: result.skipped })
      page.toast(translate('manage.backupCommitDone', { added: result.added, skipped: result.skipped }), 'ok')
      page.refreshStatus()
    } catch {
      page.toast(translate('common.error'), 'error')
    } finally {
      setBackupBusy(false)
    }
  }

  const runRebuild = async (): Promise<void> => {
    try {
      const result = await rebuild.run()
      if (result !== undefined) setRebuildResult(result)
      refresh()
    } catch {
      /* rendered from the mutation state */
    }
  }

  const runSync = async (): Promise<void> => {
    try {
      const result = await sync.run()
      if (result !== undefined) setSyncResult(result)
      refresh()
    } catch {
      /* rendered from the mutation state */
    }
  }

  const runBulk = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work()
      page.toast(translate('action.done'), 'ok')
      refresh()
    } catch {
      /* rendered from the mutation state */
    }
  }

  const selected = page.selection
  const busyIndex = overview.data?.busy === true || rebuild.busy || sync.busy

  return (
    <div className="lmv-main">
      <Card
        title={
          <>
            <Icon name="refresh" />
            {translate('manage.index')}
          </>
        }
        actions={
          <>
            <Button variant="primary" disabled={busyIndex} onClick={() => void runSync()}>
              {translate('manage.sync')}
            </Button>
            <Button disabled={busyIndex} onClick={() => void runRebuild()}>
              {translate('manage.rebuild')}
            </Button>
          </>
        }
      >
        {busyIndex ? <Loading label={translate('overview.busy')} /> : null}
        <KvList
          items={[
            { key: translate('overview.indexBuiltAt'), value: formatTime(props.vault.index.builtAt) },
            { key: translate('overview.indexCount'), value: String(props.vault.index.count) },
            {
              key: translate('overview.indexHealthy'),
              value: (
                <Badge kind={props.vault.index.healthy ? 'ok' : 'warn'}>
                  {props.vault.index.healthy
                    ? translate('overview.indexHealthyYes')
                    : translate('overview.indexHealthyNo')}
                </Badge>
              ),
            },
          ]}
        />

        {rebuildResult === null ? null : (
          <Notice kind="ok">
            {translate('overview.rebuildDone', {
              records: rebuildResult.records,
              repaired: rebuildResult.repairedFiles,
              ms: rebuildResult.tookMs,
            })}
            {rebuildResult.quarantined.length === 0
              ? ''
              : ` · ${translate('manage.quarantined')}: ${rebuildResult.quarantined
                  .map((entry) => `${entry.path} (${entry.reason})`)
                  .join('; ')}`}
          </Notice>
        )}
        {syncResult === null ? null : (
          <Notice kind="ok">
            {translate('overview.syncDone', {
              added: syncResult.added.length,
              updated: syncResult.updated.length,
              removed: syncResult.removed.length,
              unchanged: syncResult.unchanged,
            })}
          </Notice>
        )}
        {rebuild.error === null ? null : <ErrorNotice error={rebuild.error} />}
        {sync.error === null ? null : <ErrorNotice error={sync.error} />}
      </Card>

      <Card
        title={
          <>
            <Icon name="review" />
            {translate('manage.selection')}
          </>
        }
        actions={
          selected.length === 0 ? null : (
            <>
              <Badge kind="brand">{translate('common.selected', { count: selected.length })}</Badge>
              <Button variant="primary" disabled={selected.length < 2} onClick={() => setMergeOpen(true)}>
                {translate('manage.bulkMerge')}
              </Button>
              <Button variant="ghost" onClick={page.clearSelection}>
                {translate('search.clearSelection')}
              </Button>
            </>
          )
        }
      >
        {selected.length === 0 ? (
          // A one-line fact, not a hero: a full Empty state inside this card
          // reserved ~170px for a sentence and made the page look broken.
          <div className="lmv-inline-empty">
            <Icon name="manage" size={15} />
            <span>
              <strong>{translate('manage.selectionEmpty')}</strong>
              {translate('manage.selectionHint')}
            </span>
          </div>
        ) : (
          <>
            <div className="lmv-chips lmv-chips-scroll">
              {selected.map((id) => (
                <span key={id} className="lmv-mono lmv-badge">
                  {id}
                </span>
              ))}
            </div>
            <div className="lmv-wrap">
              <Button disabled={bulkStatus.busy} onClick={() => void runBulk(() => bulkStatus.run('archived'))}>
                {translate('manage.bulkArchive')}
              </Button>
              <Button disabled={bulkStatus.busy} onClick={() => void runBulk(() => bulkStatus.run('stale'))}>
                {translate('manage.bulkStale')}
              </Button>
              <Button disabled={bulkStatus.busy} onClick={() => void runBulk(() => bulkStatus.run('active'))}>
                {translate('manage.bulkRestore')}
              </Button>
              <Button disabled={bulkPin.busy} onClick={() => void runBulk(() => bulkPin.run(true))}>
                {translate('manage.bulkPin')}
              </Button>
              <Button disabled={bulkPin.busy} onClick={() => void runBulk(() => bulkPin.run(false))}>
                {translate('manage.bulkUnpin')}
              </Button>
            </div>
            <span className="lmv-meta">
              {translate('search.statuses')}: {statusLabel('active')} / {statusLabel('stale')} / {statusLabel('archived')}
            </span>
          </>
        )}
        {bulkStatus.error === null ? null : <ErrorNotice error={bulkStatus.error} />}
        {bulkPin.error === null ? null : <ErrorNotice error={bulkPin.error} />}
      </Card>

      <Card
        title={
          <>
            <Icon name="shield" />
            {translate('manage.storage')}
          </>
        }
        actions={
          <>
            <Button
              disabled={openVault.busy}
              onClick={() => {
                void (async () => {
                  try {
                    const result = await openVault.run()
                    if (result !== undefined) setOpenNotice(result)
                  } catch {
                    /* rendered from the mutation state */
                  }
                })()
              }}
            >
              {translate('manage.openVault')}
            </Button>
            <Button variant="ghost" onClick={() => setSwitchOpen((open) => !open)}>
              <Icon name={switchOpen ? 'close' : 'settings'} size={13} />
              {translate('manage.switchVault')}
            </Button>
            <Button variant="ghost" disabled={backupBusy} onClick={() => void exportBackup()}>
              {translate('manage.backupExport')}
            </Button>
            <label className="lmv-btn lmv-btn-ghost" title={translate('manage.backupImportHint')}>
              {translate('manage.backupImport')}
              <input
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(event) => {
                  const input = event.target
                  const file = input.files?.[0]
                  if (file !== undefined) void previewBackup(file, () => { input.value = '' })
                }}
              />
            </label>
            <label className="lmv-btn lmv-btn-ghost" title={translate('manage.markdownImportHint')}>
              {translate('manage.markdownImport')}
              <input
                type="file"
                accept="text/markdown,.md,.markdown"
                multiple
                hidden
                onChange={(event) => {
                  const input = event.target
                  const picked = input.files === null ? [] : [...input.files]
                  if (picked.length > 0) void previewMarkdown(picked, () => { input.value = '' })
                }}
              />
            </label>
          </>
        }
      >
        <KvList
          items={[
            { key: translate('manage.vaultPath'), value: <span className="lmv-mono">{props.vault.path}</span> },
            { key: translate('manage.indexPath'), value: <span className="lmv-mono">{props.vault.index.path}</span> },
            { key: translate('manage.records'), value: String(props.vault.stats.total) },
            { key: translate('manage.repaired'), value: String(props.vault.stats.outOfSync) },
            { key: translate('settings.lastIndexRebuild'), value: formatTime(props.vault.index.builtAt) },
          ]}
        />
        {openNotice === null ? null : <Notice kind={openNotice.opened ? 'ok' : 'warn'}>{openNotice.detail}</Notice>}
        {openVault.error === null ? null : <ErrorNotice error={openVault.error} />}

        {markdownSelected ? (
          <div className="lmv-anchors lmv-fade">
            <span className="lmv-anchors-head">
              <Icon name="review" size={13} />
              {translate('manage.markdownPreview')}
            </span>
            {markdownPreview === null ? (
              <Loading label={translate('manage.markdownLoading')} />
            ) : (
              <>
            <span className="lmv-anchors-head">
              <Icon name="review" size={13} />
              {translate('manage.markdownPreview')}
            </span>
            <Field label={translate('manage.markdownProject')}>
              <TextInput
                value={markdownProject}
                block
                placeholder={translate('manage.markdownProjectPlaceholder')}
                onChange={setMarkdownProject}
              />
            </Field>
            <Field label={translate('manage.markdownDuplicatePolicy')}>
              <Select<'skip' | 'update-inbox'>
                value={duplicatePolicy}
                options={[
                  { value: 'skip', label: translate('manage.markdownDuplicateSkip') },
                  { value: 'update-inbox', label: translate('manage.markdownDuplicateUpdate') },
                ]}
                onChange={setDuplicatePolicy}
              />
            </Field>
            <span className="lmv-subhead">{translate('manage.markdownDuplicateHint')}</span>
            <div className="lmv-wrap">
              <Badge kind="ok">{translate('manage.markdownValid', { valid: markdownPreview.valid })}</Badge>
              <Badge kind={markdownPreview.invalid > 0 ? 'warn' : 'plain'}>
                {translate('manage.markdownInvalid', { invalid: markdownPreview.invalid })}
              </Badge>
            </div>
            {markdownPreview.problems.length === 0 ? null : (
              <div className="lmv-list">
                {markdownPreview.problems.map((problem) => (
                  <Notice key={problem.source + problem.reason} kind="warn">{problem.source}: {problem.reason}</Notice>
                ))}
              </div>
            )}
            {markdownPreview.candidates.length === 0 ? null : (
              <div className="lmv-list">
                {markdownPreview.candidates.slice(0, 12).map((candidate) => (
                  <div key={candidate.key} className="lmv-row">
                    <span className="lmv-row-main">
                      <span className="lmv-row-title">{candidate.title}</span>
                      <span className="lmv-row-preview">{candidate.summary}</span>
                      <span className="lmv-meta">
                        <Badge kind={candidate.instruction ? 'warn' : 'brand'}>
                          {candidate.instruction ? translate('manage.markdownInstruction') : translate('manage.markdownNote')}
                        </Badge>
                        <span className="lmv-mono">{candidate.source}</span>
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="lmv-wrap">
              <Button
                variant="primary"
                disabled={markdownBusy || markdownPreview.valid === 0}
                onClick={() => void commitMarkdown()}
              >
                {translate('manage.markdownCommit')}
              </Button>
              <span className="lmv-meta">{translate('manage.markdownCommitHint')}</span>
            </div>
            {markdownResult === null ? null : (
              <div className="lmv-wrap">
                <Badge kind="ok">{translate('manage.markdownCommitDone', markdownResult)}</Badge>
                <Button variant="ghost" onClick={() => page.openInbox()}>{translate('manage.backupOpenInbox')}</Button>
              </div>
            )}
              </>
            )}
          </div>
        ) : null}

        {backupPreview === null ? null : (
          <div className="lmv-anchors lmv-fade">
            <span className="lmv-anchors-head">
              <Icon name="review" size={13} />
              {translate('manage.backupPreview')}
            </span>
            <div className="lmv-wrap">
              <Badge kind="ok">{translate('manage.backupValid', { valid: backupPreview.valid })}</Badge>
              <Badge kind={backupPreview.invalid > 0 ? 'warn' : 'plain'}>
                {translate('manage.backupInvalid', { invalid: backupPreview.invalid })}
              </Badge>
            </div>
            {backupPreview.problems.length === 0 ? (
              <Notice kind="ok">{translate('manage.backupNoProblems')}</Notice>
            ) : (
              <div className="lmv-list">
                <span className="lmv-field-label">{translate('manage.backupProblems')}</span>
                {backupPreview.problems.map((problem) => <Notice key={problem} kind="warn">{problem}</Notice>)}
              </div>
            )}
            {backupPreview.candidates.length === 0 ? null : (
              <div className="lmv-list">
                <span className="lmv-field-label">{translate('manage.backupCandidates')}</span>
                {backupPreview.candidates.slice(0, 12).map((candidate) => (
                  <div key={candidate.id || candidate.title} className="lmv-row">
                    <span className="lmv-row-main">
                      <span className="lmv-row-title">{candidate.title}</span>
                      <span className="lmv-row-preview">{candidate.summary}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="lmv-wrap">
              <Button variant="primary" disabled={backupBusy || backupPreview.valid === 0} onClick={() => void commitBackup()}>
                {translate('manage.backupCommit')}
              </Button>
              <span className="lmv-meta">{translate('manage.backupCommitHint')}</span>
            </div>
            {backupResult === null ? null : (
              <div className="lmv-wrap">
                <Badge kind="ok">{translate('manage.backupCommitDone', backupResult)}</Badge>
                <Button variant="ghost" onClick={() => page.openInbox()}>{translate('manage.backupOpenInbox')}</Button>
              </div>
            )}
          </div>
        )}

        {switchOpen ? (
          <div className="lmv-anchors lmv-fade">
            <span className="lmv-anchors-head">
              <Icon name="settings" size={13} />
              {translate('manage.switchVault')}
            </span>
            <Field label={translate('manage.vaultPath')}>
              <TextInput value={vaultPath} block placeholder={translate('init.manualPlaceholder')} onChange={setVaultPath} />
            </Field>
            {chooseVault.error === null ? null : <ErrorNotice error={chooseVault.error} />}
            <div className="lmv-wrap">
              <Button
                variant="primary"
                disabled={chooseVault.busy || vaultPath.trim().length === 0}
                onClick={() => {
                  void (async () => {
                    try {
                      await chooseVault.run(vaultPath.trim())
                      page.toast(translate('init.done'), 'ok')
                      setVaultPath('')
                      refresh()
                    } catch {
                      /* rendered from the mutation state */
                    }
                  })()
                }}
              >
                {translate('manage.chooseVault')}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setVaultPath('')
                  setSwitchOpen(false)
                }}
              >
                {translate('common.cancel')}
              </Button>
            </div>
          </div>
        ) : null}
      </Card>

      <Card
        title={
          <>
            <Icon name="clock" />
            {translate('manage.journal')}
          </>
        }
        actions={
          <>
            <Badge kind="plain">{String(journal.data?.changeSets?.length ?? journal.data?.entries.length ?? 0)}</Badge>
            <Button variant="ghost" onClick={journal.reload}>
              <Icon name="refresh" size={13} />
              {translate('common.refresh')}
            </Button>
          </>
        }
      >
        {journal.loading ? <Loading /> : null}
        {journal.error === null ? null : <ErrorNotice error={journal.error} onRetry={journal.reload} />}
        {journal.data === null || journal.data.entries.length === 0 ? (
          <Empty icon="clock" title={translate('manage.journalEmpty')} hint={translate('manage.journalHint')} />
        ) : (
          <div className="lmv-stack">
            <div className="lmv-wrap">
              <Field label={translate('manage.journalFilter')}>
                <Select
                  value={journalOp}
                  options={['all', 'create', 'update', 'archive', 'delete', 'merge', 'confirm', 'index-rebuild'].map((value) => ({
                    value,
                    label: value === 'all' ? translate('common.all') : value,
                  }))}
                  onChange={setJournalOp}
                />
              </Field>
              <span className="lmv-meta">{translate('manage.journalGroupHint')}</span>
            </div>
            <JournalTimeline
              sets={(journal.data.changeSets ?? journal.data.entries.map((entry) => ({
                key: entry.at + ':' + entry.id + ':' + entry.op,
                at: entry.at,
                ops: [entry.op],
                id: entry.id,
                relatedIds: entry.related ?? [],
                reason: entry.reason,
                ...(entry.source === undefined ? {} : { source: entry.source }),
                entries: [entry],
              }))).filter((set) => journalOp === 'all' || set.ops.includes(journalOp as never))}
              openKey={journalOpen}
              onToggle={(key) => setJournalOpen((current) => current === key ? null : key)}
              onOpenMemory={(memoryId) => page.openMemory(memoryId)}
              translate={translate}
            />
          </div>
        )}
      </Card>

      {mergeOpen ? (
        <MergeDialog
          ids={selected}
          onClose={() => setMergeOpen(false)}
          onDone={(id) => {
            setMergeOpen(false)
            page.clearSelection()
            page.toast(translate('merge.done', { id }), 'ok')
            refresh()
          }}
        />
      ) : null}
    </div>
  )
}
