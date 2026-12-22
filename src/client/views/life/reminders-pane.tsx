/**
 * Reminders pane and delivery-rhythm controls for the Companion centre.
 *
 * @module dsh-longterm-memory/client/views/life/reminders-pane
 */
import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { call, useAsync, useMutation } from '../../api.js'
import { useT } from '../../i18n.js'
import { usePage } from '../../page-api.js'
import {
  Button, Card, Checkbox, Collapse, DisclosureChevron, Empty, Field, Icon, KvList, Notice, NumberInput, Select, Skeleton, TextInput,
} from '../../ui.js'
import type { ReminderCreateRequest } from '../../../shared/protocol.js'
import { parseReminderInput } from '../../reminder-parse.js'
import {
  PaneError, defaultDueLocal, deliveryLabel, formatInstant, formatRelative, nextEveningIso, nextMorningIso, toLocalInput,
} from './shared.js'
function ReminderRhythmCard(): ReactElement | null {
  const t = useT()
  const { toast } = usePage()
  const state = useAsync(() => call('reminderPolicy', {}), [])
  const save = useMutation((patch: { quietHours: { start: number; end: number } | null; backoffBase: number; backoffMinutes: number; maxAttempts: number }) =>
    call('reminderPolicyUpdate', patch))
  const data = state.data
  const [start, setStart] = useState('22')
  const [end, setEnd] = useState('8')
  const [base, setBase] = useState('1.6')
  const [minutes, setMinutes] = useState('15')
  const [attempts, setAttempts] = useState('5')
  const [quietOn, setQuietOn] = useState(true)
  const seeded = useRef<string | null>(null)

  useEffect(() => {
    if (data === null || data === undefined || !data.available) return
    const p = data.policy
    const stamp = `${p.quietHours === null ? 'off' : `${String(p.quietHours.start)}-${String(p.quietHours.end)}`}/${p.backoffBase}/${p.backoffMinutes}/${p.maxAttempts}`
    if (seeded.current === stamp) return
    seeded.current = stamp
    setQuietOn(p.quietHours !== null)
    if (p.quietHours !== null) {
      setStart(String(p.quietHours.start))
      setEnd(String(p.quietHours.end))
    }
    setBase(String(p.backoffBase))
    setMinutes(String(p.backoffMinutes))
    setAttempts(String(p.maxAttempts))
  }, [data])

  if (state.loading) return null
  if (data === null || data === undefined || !data.available) return null

  return (
    <Card
      title={<><Icon name="clock" />{t('life.reminders.rhythmTitle')}</>}
      actions={<span className="lmv-meta">{data.due.summary}</span>}
    >
      <p className="lmv-subhead">{t('life.reminders.rhythmHint')}</p>
      <div className="lmv-form-3">
        <Field label={t('life.reminders.rhythmQuiet')}>
          <Checkbox checked={quietOn} label={t('life.reminders.rhythmQuietOn')} onChange={setQuietOn} />
        </Field>
        <Field label={t('life.reminders.rhythmStart')}>
          <NumberInput value={Number(start)} min={0} max={23} ariaLabel={t('life.reminders.rhythmStart')} onChange={(value) => { setStart(String(value)) }} />
        </Field>
        <Field label={t('life.reminders.rhythmEnd')}>
          <NumberInput value={Number(end)} min={0} max={23} ariaLabel={t('life.reminders.rhythmEnd')} onChange={(value) => { setEnd(String(value)) }} />
        </Field>
        <Field label={t('life.reminders.rhythmBase')}>
          <NumberInput value={Number(base)} min={1} max={3} ariaLabel={t('life.reminders.rhythmBase')} onChange={(value) => { setBase(String(value)) }} />
        </Field>
        <Field label={t('life.reminders.rhythmFirst')}>
          <NumberInput value={Number(minutes)} min={1} max={720} ariaLabel={t('life.reminders.rhythmFirst')} onChange={(value) => { setMinutes(String(value)) }} />
        </Field>
        <Field label={t('life.reminders.rhythmAttempts')}>
          <NumberInput value={Number(attempts)} min={1} max={20} ariaLabel={t('life.reminders.rhythmAttempts')} onChange={(value) => { setAttempts(String(value)) }} />
        </Field>
      </div>
      <div className="lmv-wrap">
        <Button
          variant="primary"
          disabled={save.busy}
          onClick={() => {
            void save.run({
              quietHours: quietOn ? { start: Math.max(0, Math.min(23, Number(start) || 0)), end: Math.max(0, Math.min(23, Number(end) || 0)) } : null,
              backoffBase: Math.max(1, Math.min(3, Number(base) || 1.6)),
              backoffMinutes: Math.max(1, Math.min(720, Number(minutes) || 15)),
              maxAttempts: Math.max(1, Math.min(20, Number(attempts) || 5)),
            })
              .then(() => { seeded.current = null; state.reload(); toast(t('life.reminders.rhythmSaved'), 'ok') })
              .catch(() => undefined)
          }}
        >{save.busy ? t('common.saving') : t('life.common.save')}</Button>
        <span className="lmv-meta">{t('life.reminders.rhythmTakesEffect')}</span>
      </div>
      {save.error === null ? null : <PaneError error={save.error} />}
    </Card>
  )
}

export function RemindersPane(): ReactElement {
  const t = useT()
  const { toast } = usePage()
  const state = useAsync(() => call('reminderList', {}), [])
  const create = useMutation((input: { title: string; dueAt: string; note: string; repeat: ReminderCreateRequest['repeat'] }) =>
    call('reminderCreate', {
      title: input.title,
      dueAt: input.dueAt,
      ...(input.note.trim() === '' ? {} : { note: input.note.trim() }),
      repeat: input.repeat,
    }))
  const cancel = useMutation((id: string) => call('reminderCancel', { id }))
  const complete = useMutation((id: string) => call('reminderComplete', { id }))
  const reschedule = useMutation((id: string, dueAt: string) => call('reminderReschedule', { id, dueAt }))
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [quick, setQuick] = useState('')
  const [title, setTitle] = useState('')
  const [due, setDue] = useState(() => defaultDueLocal())
  const [note, setNote] = useState('')
  const [lead, setLead] = useState('0')
  const [repeatUnit, setRepeatUnit] = useState<'none' | 'day' | 'week' | 'month'>('none')
  const [showOptions, setShowOptions] = useState(false)
  const [snoozeAllArmed, setSnoozeAllArmed] = useState(false)
  // Relative due times ("2 小时后") are computed at render; without this tick
  // a panel left open silently shows stale times — "即将到期" that isn't.
  const [, setTick] = useState(0)
  const [showSettled, setShowSettled] = useState(false)
  useEffect(() => {
    // Bare timer functions: this scope has a local `window` (the delivery
    // window string) that shadows the DOM global.
    const timer = setInterval(() => { setTick((n) => n + 1) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])
  const parsed = parseReminderInput(quick)

  if (state.loading) return <Skeleton variant="rows" count={4} />
  if (state.error !== null) return <PaneError error={state.error} onRetry={state.reload} />
  const list = state.data
  if (list === null || list === undefined) return <Notice kind="warn">{t('life.reminders.unavailable')}</Notice>
  if (!list.available) {
    return (
      <Card title={t('life.reminders.title')}>
        <Notice kind="warn">{list.reason ?? t('life.reminders.unavailable')}</Notice>
        <KvList items={[{ key: t('life.common.contract'), value: 'reminder-service@v1' }]} />
      </Card>
    )
  }

  const window = list.delivery === null
    ? '—'
    : list.delivery.windowOpen
      ? t('life.reminders.windowOpen', { count: list.delivery.remainingReplies })
      : t('life.reminders.windowClosed')

  /**
   * Create from the already-resolved `due` + `lead`.
   *
   * `due` is the *deadline* the user is thinking about; the reminder itself
   * fires `lead` minutes earlier. Only the reminder instant is stored, because
   * the shared record shape has no second date field — so the lead is applied
   * here, at capture time, and the chip says so explicitly.
   */
  const submit = (): void => {
    const deadline = new Date(due)
    if (Number.isNaN(deadline.getTime()) || title.trim() === '') return
    const remindAt = new Date(deadline.getTime() - Number(lead) * 60_000)
    const at = remindAt.getTime() <= Date.now() ? deadline : remindAt
    void create.run({
      title: title.trim(),
      dueAt: at.toISOString(),
      note,
      repeat: repeatUnit === 'none' ? null : { unit: repeatUnit, interval: 1 },
    }).then(() => {
      setQuick('')
      setTitle('')
      setNote('')
      setDue(defaultDueLocal())
      setRepeatUnit('none')
      state.reload()
      toast(t('life.reminders.createdToast', { title: title.trim() }), 'ok')
    }).catch(() => undefined)
  }

  const pending = list.items.filter((item) => item.status === 'pending')
    .slice()
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
  const settled = list.items.filter((item) => item.status !== 'pending')

  /*
   * A flat chronological list of twelve reminders answers "what is next" but not
   * "what is today". Bucketing by the user's own day boundary and prefixing each
   * bucket with a count keeps the list scannable without hiding anything: the
   * buckets are just headings in the same list, not tabs.
   */
  const nowMs = Date.now()
  const dayMs = 86_400_000
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const dayStart = midnight.getTime()
  const dayEnd = dayStart + dayMs
  const weekEnd = dayStart + 7 * dayMs
  const dueOf = (item: (typeof pending)[number]): number => Date.parse(item.dueAt)
  const buckets: readonly { key: string; label: string; items: (typeof pending)[number][] }[] = [
    { key: 'overdue', label: t('life.reminders.groupOverdue'), items: pending.filter((item) => dueOf(item) <= nowMs) },
    {
      key: 'today',
      label: t('life.reminders.groupToday'),
      items: pending.filter((item) => dueOf(item) > nowMs && dueOf(item) < dayEnd),
    },
    {
      key: 'week',
      label: t('life.reminders.groupWeek'),
      items: pending.filter((item) => dueOf(item) >= dayEnd && dueOf(item) < weekEnd),
    },
    { key: 'later', label: t('life.reminders.groupLater'), items: pending.filter((item) => dueOf(item) >= weekEnd) },
    { key: 'settled', label: t('life.reminders.groupSettled'), items: settled },
  ]
  type ReminderRow =
    | { kind: 'head'; id: string; label: string; count: number; collapsible?: boolean; collapsed?: boolean }
    | { kind: 'item'; item: (typeof pending)[number] }
  const rows: ReminderRow[] = []
  for (const bucket of buckets) {
    if (bucket.items.length === 0) continue
    // Settled rows are history: they stay reachable but collapsed by default,
    // so the pending list keeps its signal-to-noise ratio as history grows.
    const collapsed = bucket.key === 'settled' && !showSettled
    rows.push({
      kind: 'head', id: bucket.key, label: bucket.label, count: bucket.items.length,
      collapsible: bucket.key === 'settled', collapsed,
    })
    if (collapsed) continue
    for (const item of bucket.items) rows.push({ kind: 'item', item })
  }
  const todayBucket = buckets.find((bucket) => bucket.key === 'today')
  const todayCount = todayBucket === undefined ? 0 : todayBucket.items.length
  const overdueBucket = buckets.find((bucket) => bucket.key === 'overdue')
  const overdueItems = overdueBucket === undefined ? [] : overdueBucket.items

  return (
    <div className="lmv-stack">
      <ReminderRhythmCard />
      <Card
        title={<><Icon name="plus" />{t('life.reminders.quick')}</>}
        actions={
          <Button
            variant="ghost"
            ariaExpanded={showOptions}
            onClick={() => { setShowOptions((current) => !current) }}
          >
            <Icon name="settings" size={13} />
            <DisclosureChevron open={showOptions} />
            {showOptions ? t('common.less') : t('common.more')}
          </Button>
        }
      >
        <div className="lmv-capture">
          <TextInput
            value={quick}
            placeholder={t('life.reminders.quickPlaceholder')}
            ariaLabel={t('life.reminders.quick')}
            onChange={(value) => {
              setQuick(value)
              const guess = parseReminderInput(value)
              if (guess.dueAt !== null) {
                setDue(toLocalInput(guess.dueAt))
                if (guess.title !== '') setTitle(guess.title)
              } else if (guess.title !== value) {
                setTitle(value.trim())
              }
            }}
            onEnter={submit}
          />
          <Button
            variant="primary"
            disabled={create.busy || title.trim() === '' || due === ''}
            onClick={submit}
          >
            <Icon name="check" />{t('life.reminders.add')}
          </Button>
        </div>

        <div className="lmv-chipbar">
          {quick.trim() === ''
            ? <span className="lmv-meta">{t('life.reminders.quickHint')}</span>
            : parsed.dueAt === null
              ? <span className="lmv-chip lmv-chip-warn">{t('life.reminders.parseMiss')}</span>
              : (
                <>
                  <span className="lmv-chip"><Icon name="clock" size={12} />{parsed.label}</span>
                  <span className="lmv-meta">{t('life.reminders.willCreate', { title: title.trim() === '' ? '—' : title.trim() })}</span>
                </>
              )}
        </div>

        {/* Always mounted: the toolbar slides open/closed instead of popping. */}
        <Collapse open={showOptions || (quick.trim() !== '' && parsed.dueAt === null)}>
          <div className="lmv-toolbar">
            <Field label={t('life.reminders.titleField')}>
              <TextInput
                value={title}
                onChange={setTitle}
                placeholder={t('life.reminders.titleField')}
                ariaLabel={t('life.reminders.titleField')}
              />
            </Field>
            <Field label={t('life.reminders.dueField')}>
              <input
                type="datetime-local"
                aria-label={t('life.reminders.dueField')}
                value={due}
                onChange={(event) => { setDue(event.target.value) }}
              />
            </Field>
            <Field label={t('life.reminders.lead')}>
              <Select
                value={lead}
                ariaLabel={t('life.reminders.lead')}
                options={[
                  { value: '0', label: t('life.reminders.leadOnTime') },
                  { value: '10', label: t('life.reminders.lead10') },
                  { value: '30', label: t('life.reminders.lead30') },
                  { value: '60', label: t('life.reminders.lead60') },
                  { value: '1440', label: t('life.reminders.leadDay') },
                ]}
                onChange={setLead}
              />
            </Field>
            <Field label={t('life.reminders.repeat')}>
              <Select
                value={repeatUnit}
                ariaLabel={t('life.reminders.repeat')}
                options={[
                  { value: 'none', label: t('life.reminders.repeatNone') },
                  { value: 'day', label: t('life.reminders.repeatDay') },
                  { value: 'week', label: t('life.reminders.repeatWeek') },
                  { value: 'month', label: t('life.reminders.repeatMonth') },
                ]}
                onChange={(value) => { setRepeatUnit(value as typeof repeatUnit) }}
              />
            </Field>
            <Field label={t('life.reminders.noteField')}>
              <TextInput
                value={note}
                onChange={setNote}
                placeholder={t('life.reminders.noteField')}
                ariaLabel={t('life.reminders.noteField')}
              />
            </Field>
          </div>
        </Collapse>

        <p className="lmv-subhead">{t('life.reminders.leadHint')}</p>
        {create.error !== null ? <PaneError error={create.error} /> : null}
      </Card>

      <Card
        title={<><Icon name="reminders" />{t('life.reminders.list')}</>}
        actions={
          <div className="lmv-wrap">
            <span className="lmv-badge">{t('life.reminders.queue')}: {list.queueSize}</span>
            <span className={`lmv-badge${todayCount > 0 ? ' lmv-badge-brand' : ''}`}>
              {t('life.reminders.todayBadge', { count: todayCount })}
            </span>
            <span className="lmv-badge lmv-badge-quiet">{window}</span>
            {/* One decision per overdue backlog beats fifteen identical clicks. */}
            {overdueItems.length === 0 ? null : (
              <Button
                variant={snoozeAllArmed ? 'primary' : 'ghost'}
                disabled={reschedule.busy}
                onClick={() => {
                  if (!snoozeAllArmed) {
                    setSnoozeAllArmed(true)
                    return
                  }
                  setSnoozeAllArmed(false)
                  const target = nextEveningIso()
                  void (async () => {
                    for (const item of overdueItems) {
                      await reschedule.run(item.id, target).catch(() => undefined)
                    }
                    state.reload()
                  })()
                }}
              >
                {snoozeAllArmed
                  ? t('life.reminders.snoozeAllConfirm', { count: overdueItems.length })
                  : t('life.reminders.snoozeAll', { count: overdueItems.length })}
              </Button>
            )}
          </div>
        }
      >
        <Notice kind="info">{t('life.reminders.boundary')}</Notice>
        {cancel.error !== null ? <PaneError error={cancel.error} /> : null}
        {complete.error !== null ? <PaneError error={complete.error} /> : null}
        {reschedule.error !== null ? <PaneError error={reschedule.error} /> : null}

        {list.items.length === 0 ? (
          <Empty
            icon="reminders"
            title={t('life.reminders.empty')}
            hint={t('life.reminders.emptyHint')}
          />
        ) : null}
        {rows.map((row) => {
          if (row.kind === 'head') {
            const chevron = row.collapsible === true
              ? <DisclosureChevron open={row.collapsed !== true} />
              : null
            return (
              <button
                key={`head-${row.id}`}
                type="button"
                disabled={row.collapsible !== true}
                className={`lmv-kicker lmv-kicker-row${row.id === 'overdue' ? ' lmv-kicker-warn' : ''}${row.collapsible === true ? ' lmv-kicker-toggle' : ''}`}
                aria-expanded={row.collapsible === true ? row.collapsed !== true : undefined}
                onClick={() => { if (row.collapsible === true) setShowSettled((open) => !open) }}
              >
                {row.label}
                <span className="lmv-kicker-count">{row.count}</span>
                {chevron}
              </button>
            )
          }
          const item = row.item
          const overdue = item.status === 'pending' && Date.parse(item.dueAt) <= Date.now()
          const soon = !overdue && item.status === 'pending' && Date.parse(item.dueAt) - Date.now() < 60 * 60_000
          const repeatKey = item.repeat === null
            ? null
            : item.repeat.unit === 'day' ? 'life.reminders.repeatDay'
              : item.repeat.unit === 'week' ? 'life.reminders.repeatWeek' : 'life.reminders.repeatMonth'
          return (
            <div
              key={item.id}
              className={`lmv-reminder${overdue ? ' lmv-reminder-overdue' : soon ? ' lmv-reminder-soon' : ''}${item.status === 'pending' ? '' : ' lmv-reminder-done'}`}
            >
              <span className="lmv-reminder-dot" aria-hidden="true" />
              <div className="lmv-reminder-main">
                <span className="lmv-reminder-title">{item.title}</span>
                <span className="lmv-reminder-when">
                  <span className="lmv-reminder-due" title={formatInstant(item.dueAt)}>
                    {item.status === 'pending' ? formatRelative(item.dueAt) : formatInstant(item.dueAt)}
                  </span>
                  <span>{deliveryLabel(t, item)}</span>
                  {/* "Why has it not arrived" is answered here, not by a guess. */}
                  {item.delivery === 'deferred' && item.attempts > 0 ? (
                    <span title={item.lastAttemptAt === null ? '' : formatInstant(item.lastAttemptAt)}>
                      {t('life.reminders.attempts', { count: item.attempts })}
                    </span>
                  ) : null}
                  {overdue && Math.floor((Date.now() - Date.parse(item.dueAt)) / 86_400_000) >= 1 ? (
                    <span className="lmv-reminder-late">
                      {t('life.reminders.lateDays', {
                        days: Math.floor((Date.now() - Date.parse(item.dueAt)) / 86_400_000),
                      })}
                    </span>
                  ) : null}
                  {repeatKey === null ? null : <span>{`${t('life.reminders.repeat')} · ${t(repeatKey)}`}</span>}
                  {item.note.trim() === '' ? null : <span title={item.note}>{item.note}</span>}
                </span>
              </div>
              <div className="lmv-reminder-actions">
                {editing !== null && editing.id === item.id ? (
                  <>
                    <input
                      type="datetime-local"
                      aria-label={t('life.reminders.dueField')}
                      value={editing.value}
                      onChange={(event) => { setEditing({ id: item.id, value: event.target.value }) }}
                    />
                    <Button
                      variant="primary"
                      disabled={reschedule.busy || editing.value === ''}
                      onClick={() => {
                        const parsedValue = new Date(editing.value)
                        if (Number.isNaN(parsedValue.getTime())) return
                        void reschedule.run(item.id, parsedValue.toISOString())
                          .then(() => { setEditing(null); state.reload() })
                          .catch(() => undefined)
                      }}
                    >{t('common.save')}</Button>
                    <Button variant="ghost" onClick={() => { setEditing(null) }}>{t('common.cancel')}</Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      title={t('life.reminders.snooze10')}
                      ariaLabel={t('life.reminders.snooze10')}
                      disabled={item.status !== 'pending' || reschedule.busy}
                      onClick={() => {
                        void reschedule.run(item.id, new Date(Date.now() + 10 * 60_000).toISOString())
                          .then(state.reload).catch(() => undefined)
                      }}
                    >+10m</Button>
                    <Button
                      variant="ghost"
                      title={t('life.reminders.snooze60')}
                      ariaLabel={t('life.reminders.snooze60')}
                      disabled={item.status !== 'pending' || reschedule.busy}
                      onClick={() => {
                        void reschedule.run(item.id, new Date(Date.now() + 60 * 60_000).toISOString())
                          .then(state.reload).catch(() => undefined)
                      }}
                    >+1h</Button>
                    {/* Overdue is the one case where "later today" and "tomorrow
                        morning" are the only two answers a user actually wants. */}
                    {overdue ? (
                      <>
                        <Button
                          variant="ghost"
                          title={t('life.reminders.snoozeEvening')}
                          ariaLabel={t('life.reminders.snoozeEvening')}
                          disabled={reschedule.busy}
                          onClick={() => {
                            void reschedule.run(item.id, nextEveningIso()).then(state.reload).catch(() => undefined)
                          }}
                        >{t('life.reminders.snoozeEvening')}</Button>
                        <Button
                          variant="ghost"
                          title={t('life.reminders.snoozeMorning')}
                          ariaLabel={t('life.reminders.snoozeMorning')}
                          disabled={reschedule.busy}
                          onClick={() => {
                            void reschedule.run(item.id, nextMorningIso()).then(state.reload).catch(() => undefined)
                          }}
                        >{t('life.reminders.snoozeMorning')}</Button>
                      </>
                    ) : null}
                    <Button
                      variant="ghost"
                      title={t('life.reminders.reschedule')}
                      ariaLabel={t('life.reminders.reschedule')}
                      disabled={item.status !== 'pending'}
                      onClick={() => { setEditing({ id: item.id, value: toLocalInput(item.dueAt) }) }}
                    ><Icon name="clock" size={13} /></Button>
                    <Button
                      variant="ghost"
                      title={t('life.reminders.complete')}
                      ariaLabel={t('life.reminders.complete')}
                      disabled={item.status !== 'pending' || complete.busy}
                      onClick={() => {
                        void complete.run(item.id)
                          .then(() => { state.reload(); toast(t('life.reminders.doneToast', { title: item.title }), 'ok') })
                          .catch(() => undefined)
                      }}
                    ><Icon name="check" size={13} /></Button>
                    <Button
                      variant="danger"
                      title={t('life.reminders.cancel')}
                      ariaLabel={t('life.reminders.cancel')}
                      disabled={item.status !== 'pending' || cancel.busy}
                      onClick={() => { void cancel.run(item.id).then(state.reload).catch(() => undefined) }}
                    ><Icon name="close" size={13} /></Button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </Card>
    </div>
  )
}

