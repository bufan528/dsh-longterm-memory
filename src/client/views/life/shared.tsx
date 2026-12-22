/**
 * Shared constants, error banner, small widgets, and formatting helpers for Life panes.
 *
 * @module dsh-longterm-memory/client/views/life/shared
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { call, errCode } from '../../api.js'
import { useT } from '../../i18n.js'
import { Button, ErrorNotice, Icon } from '../../ui.js'
import { ERROR_CODES } from '../../../shared/protocol.js'
import type { CompanionWire, PersonaExampleWire } from '../../../shared/protocol.js'
import type { MemoryVisibility } from '../../../shared/types.js'
export const VISIBILITY_OPTIONS: readonly { value: MemoryVisibility; label: string }[] = [
  { value: 'shared', label: '两端共享 · shared' },
  { value: 'desktop-private', label: '仅 PC · desktop-private' },
  { value: 'qq-private', label: '仅 QQ · qq-private' },
  { value: 'wechat-private', label: '仅微信 · wechat-private' },
]

/** Sticker tray filters. Kept out of the component so the type stays literal. */
export const STICKER_FILTERS: readonly { key: 'all' | 'enabled' | 'favorite' | 'frequent' | 'unused'; labelKey: string }[] = [
  { key: 'all', labelKey: 'life.stickers.filterAll' },
  { key: 'enabled', labelKey: 'life.stickers.filterEnabled' },
  { key: 'favorite', labelKey: 'life.stickers.filterFavorite' },
  { key: 'frequent', labelKey: 'life.stickers.filterFrequent' },
  { key: 'unused', labelKey: 'life.stickers.filterUnused' },
]

/**
 * The emotion vocabulary offered as one-click chips.
 *
 * The QQ side picks a sticker by emotion, and free-typed tags from memory tend
 * to fragment one mood into `开心 / 高兴 / happy`, none of which match the
 * others. A fixed palette is not a limitation — it is what keeps the tray
 * searchable. Users can still type anything else.
 */
export const EMOTION_TAGS = [
  '开心', '晚安', '早安', '加油', '累了', '委屈', '无语',
  '害羞', '生气', '思考', '谢谢', '好的', '惊喜', '抱抱',
] as const

/**
 * The store silently slices tags to its own limit (`STICKER_TAG_LIMIT = 12`).
 * Offering more chips than the store accepts would drop the last ones without
 * telling anyone, so the panel refuses the click instead.
 */
export const MAX_STICKER_TAGS = 12

/**
 * A `not-found` from a Life pane is almost never "the data is missing".
 *
 * The client bundle is fetched when the panel opens, while the Host keeps its
 * host-side modules in memory until the application is restarted. After a
 * rebuild that means a new panel can call RPCs the running Host never heard of,
 * and every one of them comes back as `not-found`. Show an actionable message
 * instead of the generic "未找到目标", which reads like lost data.
 */
export function PaneError(props: { error: unknown; onRetry?: () => void }): ReactElement {
  const t = useT()
  if (errCode(props.error) === ERROR_CODES.notFound) {
    return (
      <div className="lmv-notice lmv-notice-error" role="alert">
        <span className="lmv-notice-icon" aria-hidden="true">!</span>
        <span className="lmv-grow">
          <span>{t('life.error.staleBackendTitle')}</span>
          <span className="lmv-meta">{t('life.error.staleBackend')}</span>
        </span>
        {props.onRetry === undefined ? null : (
          <Button variant="ghost" onClick={props.onRetry}>{t('common.retry')}</Button>
        )}
      </div>
    )
  }
  return <ErrorNotice error={props.error} onRetry={props.onRetry} />
}

export function deliveryLabel(t: ReturnType<typeof useT>, item: { status: string; delivery: string }): string {
  if (item.status === 'done') return t('life.reminders.delivered')
  if (item.status === 'cancelled') return t('life.reminders.cancelled')
  return item.delivery === 'deferred' ? t('life.reminders.deferred')
    : item.delivery === 'delivered' ? t('life.reminders.delivered') : t('life.reminders.waiting')
}

/** `YYYY-MM-DDTHH:mm` in local time, one hour from now — the `datetime-local` shape. */
export function defaultDueLocal(): string {
  return toLocalInput(new Date(Date.now() + 60 * 60_000).toISOString())
}

/**
 * Next 21:00 local. "This evening" is a distinct answer from "tomorrow": two
 * tasks due today rarely carry the same urgency, and a priority flag is a more
 * technical way of saying the same thing (Things 3 ships exactly this split).
 */
export function nextEveningIso(): string {
  const at = new Date()
  at.setHours(21, 0, 0, 0)
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
  return at.toISOString()
}

/** Next 09:00 local — "tomorrow morning", not "in eight hours". */
export function nextMorningIso(): string {
  const at = new Date()
  at.setHours(9, 0, 0, 0)
  if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
  return at.toISOString()
}

/** ISO instant → the `datetime-local` value Obsidian/Chrome expects (local time). */
export function toLocalInput(iso: string): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function formatInstant(iso: string): string {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? iso : at.toLocaleString()
}

/**
 * The one-click emotion palette, shared by the upload area and the inline
 * meta editor so retagging is exactly as cheap as tagging.
 *
 * The store silently slices tags to its own limit, so chips past the cap
 * refuse the click (with a title) instead of vanishing later.
 */
export function EmotionChipBar(props: { tags: string; onChange: (next: string) => void }): ReactElement {
  const t = useT()
  const current = props.tags.split(/[,，\s]+/).map((tag) => tag.trim()).filter((tag) => tag.length > 0)
  return (
    <div className="lmv-chipbar lmv-chipbar-scroll">
      <span className="lmv-kicker">{t('life.stickers.emotionTags')}</span>
      {EMOTION_TAGS.map((emotion) => {
        const on = current.includes(emotion)
        const full = !on && current.length >= MAX_STICKER_TAGS
        return (
          <button
            key={emotion}
            type="button"
            disabled={full}
            title={full ? t('life.stickers.tagLimit', { count: MAX_STICKER_TAGS }) : undefined}
            className={`lmv-tag${on ? ' lmv-tag-on' : ''}`}
            onClick={() => {
              props.onChange(
                on
                  ? current.filter((tag) => tag !== emotion).join('，')
                  : [...current, emotion].join('，'),
              )
            }}
          >{emotion}</button>
        )
      })}
    </div>
  )
}

/**
 * One sticker preview.
 *
 * The host returns the bytes as a data URL (ids are SHA-256 hashes, so a cached
 * preview cannot go stale). Previews are fetched lazily per tile and memoised at
 * module scope: re-opening the pane or re-sorting the grid costs nothing.
 */
const THUMB_CACHE = new Map<string, string>()

export function StickerThumb(props: { id: string }): ReactElement {
  const [src, setSrc] = useState<string | null>(() => THUMB_CACHE.get(props.id) ?? null)

  useEffect(() => {
    if (src !== null) return
    let alive = true
    void call('stickerThumb', { id: props.id })
      .then((result) => {
        if (!alive || result.dataUrl === null) return
        THUMB_CACHE.set(props.id, result.dataUrl)
        setSrc(result.dataUrl)
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [props.id, src])

  if (src === null) return <Icon name="image" size={22} />
  return <img src={src} alt="" loading="lazy" decoding="async" />
}

/** First visible character of a name, used as the avatar glyph. */
export function initialOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '·'
  return [...trimmed][0] ?? '·'
}

/** Uppercase extension without the dot; a neutral tag when there is none. */
export function extensionOf(file: string): string {
  const index = file.lastIndexOf('.')
  if (index < 0 || index === file.length - 1) return 'img'
  return file.slice(index + 1).toLowerCase()
}

/**
 * `晚安_warm_01.png` → `['晚安', 'warm']`.
 *
 * Sticker packs are conventionally named `emotion_variant_index`, so the file
 * name already carries the tag the QQ side will select on. Pure numbers and very
 * long fragments are dropped: they are pack indices, not emotions.
 */
export function tagsFromFileName(file: string): string[] {
  const base = file.replace(/\.[^.]+$/, '')
  return base
    .split(/[_\-\s.]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.length <= 12 && !/^\d+$/.test(part))
    .slice(0, 4)
}

/**
 * "2 小时后" / "已过期 3 小时" — a due time is only useful relative to now.
 *
 * Absolute timestamps force the user to do the subtraction on every glance,
 * and the whole point of the list is to answer "what needs attention first".
 */
export function formatRelative(iso: string): string {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return iso
  const minutes = Math.round((at - Date.now()) / 60_000)
  const magnitude = (value: number): string => {
    if (value < 60) return `${value} 分钟`
    if (value < 60 * 24) return `${Math.round(value / 60)} 小时`
    return `${Math.round(value / 1440)} 天`
  }
  if (minutes < 0) return `已过期 ${magnitude(-minutes)}`
  if (minutes < 1) return '即将到期'
  return `${magnitude(minutes)}后`
}

/**
 * Comma/、/； separated phrase list.
 *
 * `catchphrases` and `avoid` are edited as one line each because they are
 * short by nature; a row-per-item editor would cost more clicks than the
 * content is worth.
 */
export function splitPhrases(value: string): string[] {
  return value.split(/[,，、;；\n]+/).map((item) => item.trim()).filter((item) => item.length > 0)
}

/** Write one side of example `index`, growing the list with empty rows as needed. */
export function withExample(
  list: readonly PersonaExampleWire[],
  index: number,
  side: 'user' | 'assistant',
  value: string,
): PersonaExampleWire[] {
  const next = list.map((entry) => ({ ...entry }))
  while (next.length <= index) next.push({ user: '', assistant: '' })
  next[index] = { ...next[index]!, [side]: value }
  return next
}

/**
 * Deterministic fingerprint of the editable persona state.
 *
 * Both sides go through the same serialiser, so "dirty" means the fields the
 * user actually sees differ — not that React re-rendered or the host resharded
 * whitespace. `examples` is normalised the same way the save normalises it
 * (half-typed rows are dropped on save, so they must not count as a change).
 */
export function serializePersona(
  draft: CompanionWire['documents'],
  scenario: string,
  phrases: string,
  avoid: string,
  examples: readonly PersonaExampleWire[],
): string {
  const savedExamples = examples
    .filter((example) => example.user.trim() !== '' && example.assistant.trim() !== '')
  return JSON.stringify([draft, scenario, phrases, avoid, savedExamples])
}

/**
 * Apply an exported persona file back into the draft.
 *
 * Returns how many fields were filled, or `null` when the file is not one of
 * ours. Only allow-listed string fields are copied, and each is length-capped:
 * a file must not be able to smuggle arbitrary keys — or an unbounded blob —
 * into the document that is later written to `Persona.md`.
 */
export function applyPersonaFile(
  text: string,
  sink: {
    setDraftField: (key: keyof CompanionWire['documents'], value: string) => void
    setScenario: (value: string) => void
    setPhrases: (value: string) => void
    setAvoid: (value: string) => void
    setExamples: (value: PersonaExampleWire[]) => void
  },
): number | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const raw = (parsed as Record<string, unknown>)['persona']
  if (raw === null || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const read = (key: string): string | null => (typeof source[key] === 'string' ? (source[key] as string) : null)

  let applied = 0
  // Caps mirror `LIMITS` in the Host's document model, so an over-long field
  // from a hand-edited file is trimmed here instead of failing the save later.
  const caps: Partial<Record<keyof CompanionWire['documents'], number>> = {
    name: 40, identity: 400, temperament: 200, address: 40, languageHabits: 300,
  }
  const textFields: readonly (keyof CompanionWire['documents'])[] = [
    'name', 'identity', 'temperament', 'address', 'languageHabits',
  ]
  for (const key of textFields) {
    const value = read(key)
    if (value === null) continue
    sink.setDraftField(key, value.slice(0, caps[key] ?? 400))
    applied += 1
  }
  const tone = read('tone')
  if (tone !== null && ['gentle', 'lively', 'rational', 'humorous'].includes(tone)) {
    sink.setDraftField('tone', tone)
    applied += 1
  }

  const scenario = read('scenario')
  if (scenario !== null) {
    sink.setScenario(scenario.slice(0, 200))
    applied += 1
  }

  const phraseList = (value: unknown): string | null =>
    Array.isArray(value) ? value.filter((item) => typeof item === 'string').slice(0, 6).join('，') : null
  const phrases = phraseList(source['catchphrases'])
  if (phrases !== null) {
    sink.setPhrases(phrases)
    applied += 1
  }
  const avoid = phraseList(source['avoid'])
  if (avoid !== null) {
    sink.setAvoid(avoid)
    applied += 1
  }

  if (Array.isArray(source['examples'])) {
    const list: PersonaExampleWire[] = []
    for (const entry of (source['examples'] as unknown[]).slice(0, 3)) {
      if (entry === null || typeof entry !== 'object') continue
      const pair = entry as Record<string, unknown>
      const user = typeof pair['user'] === 'string' ? pair['user'] : ''
      const assistant = typeof pair['assistant'] === 'string' ? pair['assistant'] : ''
      if (user === '' && assistant === '') continue
      list.push({ user, assistant })
    }
    sink.setExamples(list)
    applied += 1
  }

  return applied === 0 ? null : applied
}

export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}
