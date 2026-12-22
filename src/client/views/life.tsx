/**
 * Life Agent management centre (design WP-6 / §九.B).
 *
 * Eight panes. The existing Memory Vault manage/search/inbox pages remain the
 * sole authority for Markdown content and index management; this page owns
 * *product configuration* only: persona, sharing scope, review, binding and
 * diagnostics. It deliberately reuses the existing UI primitives.
 *
 * Hard rule (§六): the sharing pane has NO select-all and NO bulk apply. Every
 * historical memory stays `desktop-private` until one explicit per-id decision.
 */
import { useRef, useState } from 'react'
import type { ReactElement } from 'react'

import { useT } from '../i18n.js'
import { Icon } from '../ui.js'
import type { IconName } from '../ui.js'
import { DiagnosticsPane, OverviewPane, PrivacyPane, ReviewPane, SharingPane } from './life/basic-panes.js'
import { PersonaPane } from './life/persona-pane.js'
import { RemindersPane } from './life/reminders-pane.js'
import { StickersPane } from './life/stickers-pane.js'

type LifeTab = 'overview' | 'persona' | 'sharing' | 'review' | 'stickers' | 'reminders' | 'privacy' | 'diagnostics'

const TABS: readonly { key: LifeTab; labelKey: string; icon: IconName }[] = [
  { key: 'overview', labelKey: 'life.tab.overview', icon: 'overview' },
  { key: 'persona', labelKey: 'life.tab.persona', icon: 'persona' },
  { key: 'sharing', labelKey: 'life.tab.sharing', icon: 'sharing' },
  { key: 'review', labelKey: 'life.tab.review', icon: 'review' },
  { key: 'stickers', labelKey: 'life.tab.stickers', icon: 'stickers' },
  { key: 'reminders', labelKey: 'life.tab.reminders', icon: 'reminders' },
  { key: 'privacy', labelKey: 'life.tab.privacy', icon: 'privacy' },
  { key: 'diagnostics', labelKey: 'life.tab.diagnostics', icon: 'diagnostics' },
]

export function LifeView(props: { onChanged: () => void }): ReactElement {
  const t = useT()
  const [tab, setTab] = useState<LifeTab>('overview')
  const active = TABS.find((entry) => entry.key === tab) ?? TABS[0]!
  const tabRank = TABS.findIndex((entry) => entry.key === tab)
  const lastRank = useRef(tabRank)
  const dir = useRef<'forward' | 'back'>('forward')
  if (lastRank.current !== tabRank) {
    dir.current = tabRank >= lastRank.current ? 'forward' : 'back'
    lastRank.current = tabRank
  }

  return (
    <div className="lmv-life">
      <nav className="lmv-life-nav" role="tablist" aria-label={t('nav.life')}>
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            aria-selected={tab === entry.key}
            className={`lmv-nav-btn${tab === entry.key ? ' lmv-nav-btn-on' : ''}`}
            onClick={() => { setTab(entry.key) }}
          >
            <Icon name={entry.icon} />
            <span>{t(entry.labelKey)}</span>
          </button>
        ))}
      </nav>
      <div className="lmv-life-body" data-dir={dir.current} key={tab} role="tabpanel" aria-label={t(active.labelKey)}>
        <div className="lmv-life-lead">
          <span className="lmv-life-lead-icon" aria-hidden="true">
            <Icon name={active.icon} size={16} />
          </span>
          <div>
            <h2>{t(active.labelKey)}</h2>
            <p>{t(`life.lead.${active.key}`)}</p>
          </div>
        </div>
        {tab === 'overview' ? <OverviewPane />
          : tab === 'persona' ? <PersonaPane onChanged={props.onChanged} />
            : tab === 'sharing' ? <SharingPane onChanged={props.onChanged} />
              : tab === 'review' ? <ReviewPane onChanged={props.onChanged} />
                : tab === 'stickers' ? <StickersPane />
                  : tab === 'reminders' ? <RemindersPane />
                    : tab === 'privacy' ? <PrivacyPane onChanged={props.onChanged} />
                      : <DiagnosticsPane />}
      </div>
    </div>
  )
}
