/**
 * Search-hit explanations, localised.
 *
 * The host builds `reasons` as human sentences — some in Chinese, one legacy
 * token in English (`filter match`) — because the retrieval layer has no i18n.
 * The panel is the only place that can translate them without changing the
 * ranking code, so the mapping lives here: known shapes become dictionary keys,
 * anything unrecognised is shown verbatim rather than guessed at.
 *
 * @module dsh-longterm-memory/client/reasons
 */

import type { Translate } from './i18n.js'

const EXACT = '精确匹配记忆 ID 或标题'
const LINKED = '互相链接'
const TERMS = /^关键词匹配：(.*)$/
const TAGS = /^标签匹配：(.*)$/

/** Translate one reason string. Unknown shapes are returned unchanged. */
export function reasonText(translate: Translate, reason: string): string {
  if (reason === 'filter match') return translate('search.reason.filterMatch')
  if (reason === EXACT) return translate('search.reason.exact')
  if (reason === LINKED) return translate('search.reason.linked')
  const terms = TERMS.exec(reason)
  if (terms !== null) return translate('search.reason.terms', { terms: terms[1] ?? '' })
  const tags = TAGS.exec(reason)
  if (tags !== null) return translate('search.reason.tags', { tags: tags[1] ?? '' })
  return reason
}

/** Translate a whole list and join it with the locale's separator. */
export function reasonList(translate: Translate, reasons: readonly string[]): string {
  return reasons.map((reason) => reasonText(translate, reason)).join(translate('common.listSep'))
}
