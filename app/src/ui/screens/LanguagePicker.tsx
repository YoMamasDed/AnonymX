import { useMemo, useState } from 'preact/hooks';

import { Badge, Button, Logo } from '../components';
import {
  FEATURED_LANGUAGE_CODES,
  WORLD_LANGUAGES,
  findLanguage,
  hasNativeDictionary,
  translate,
  type LanguageEntry,
} from '../i18n';
import { Icon } from '../icons';
import { closeLanguagePicker, language, notify, setLanguage } from '../state';

function matchesLang(l: LanguageEntry, q: string): boolean {
  if (!q) return true;
  const n = q.toLocaleLowerCase();
  return (
    l.native.toLocaleLowerCase().includes(n) ||
    l.english.toLocaleLowerCase().includes(n) ||
    l.code.toLocaleLowerCase().includes(n)
  );
}

interface SelectorBodyProps {
  selected: string;
  onSelect: (code: string) => void;
}

function LanguageSelectorBody({ selected, onSelect }: SelectorBodyProps) {
  const [query, setQuery] = useState('');
  const q = query.trim();

  const featured = useMemo(() => {
    const byCode = new Map(WORLD_LANGUAGES.map((l) => [l.code, l]));
    return FEATURED_LANGUAGE_CODES.map((c) => byCode.get(c)).filter((x): x is LanguageEntry => !!x);
  }, []);

  const filtered = useMemo(() => WORLD_LANGUAGES.filter((l) => matchesLang(l, q)), [q]);
  const activeEntry = findLanguage(selected);
  const nativeDict = hasNativeDictionary(activeEntry.code);

  return (
    <div class="stack" style={{ gap: '14px' }}>
      <div class="lang-search">
        <Icon name="search" size={16} class="lang-search-icon" />
        <input
          class="input lang-search-input"
          type="search"
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          placeholder={translate(selected, 'lang.search')}
          aria-label={translate(selected, 'lang.search')}
          autocomplete="off"
          spellcheck={false}
        />
      </div>

      {!nativeDict ? (
        <div class="callout">
          <Icon name="globe" size={18} />
          <span>{translate(selected, 'lang.fallbackNote')}</span>
        </div>
      ) : null}

      {q === '' ? (
        <div class="stack" style={{ gap: '8px' }}>
          <div class="section-label">{translate(selected, 'lang.popular')}</div>
          <div class="lang-featured">
            {featured.map((l) => {
              const isSel = l.code.toLowerCase() === activeEntry.code.toLowerCase();
              return (
                <button
                  type="button"
                  key={l.code}
                  class={`lang-chip${isSel ? ' is-active' : ''}`}
                  aria-pressed={isSel}
                  onClick={() => onSelect(l.code)}
                >
                  <span class="lang-chip-native">{l.native}</span>
                  <span class="lang-chip-en">{l.english}</span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div class="stack" style={{ gap: '8px' }}>
        <div class="section-label">
          {translate(selected, 'lang.all')} ({filtered.length})
        </div>
        <div class="lang-list" role="listbox" aria-label={translate(selected, 'lang.all')}>
          {filtered.map((l) => {
            const isSel = l.code.toLowerCase() === activeEntry.code.toLowerCase();
            return (
              <button
                type="button"
                role="option"
                aria-selected={isSel}
                key={l.code}
                class={`lang-row${isSel ? ' is-active' : ''}`}
                onClick={() => onSelect(l.code)}
              >
                <span class="lang-row-main">
                  <span class="lang-row-native">{l.native}</span>
                  <span class="lang-row-en">{l.english}</span>
                </span>
                <span class="lang-row-meta">
                  {l.rtl ? <Badge>RTL</Badge> : null}
                  <span class="lang-code">{l.code}</span>
                  {isSel ? <Icon name="check" size={16} class="ok-icon" /> : null}
                </span>
              </button>
            );
          })}
          {filtered.length === 0 ? (
            <div class="muted" style={{ padding: '18px', textAlign: 'center', fontSize: '13.5px' }}>
              —
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Schermata di scelta lingua mostrata al primo avvio (e apribile da Disclaimer/Auth). */
export function LanguagePicker() {
  const existing = language.value;
  const [selected, setSelected] = useState<string>(existing ?? 'en');
  const current = findLanguage(selected);

  return (
    <main class="splash">
      <div class="panel panel-wide">
        <div class="brand">
          <Logo />
          <div>
            <div class="brand-name">
              Anonym<b>X</b>
            </div>
            <p class="tagline">{translate(selected, 'lang.changeAnytime')}</p>
          </div>
        </div>

        <div>
          <h1>{translate(selected, 'lang.title')}</h1>
          <p class="muted" style={{ marginTop: '6px' }}>
            {translate(selected, 'lang.subtitle')}
          </p>
        </div>

        <LanguageSelectorBody selected={selected} onSelect={setSelected} />

        <div class="row" style={{ gap: '8px' }}>
          {existing ? (
            <Button variant="secondary" onClick={closeLanguagePicker}>
              <Icon name="back" size={16} />
            </Button>
          ) : null}
          <Button variant="primary" block onClick={() => setLanguage(selected)}>
            {translate(selected, 'lang.continue')} · {current.native}
          </Button>
        </div>
      </div>
    </main>
  );
}

/** Pannello Impostazioni → Lingua: cambia la lingua dell'app in qualsiasi momento. */
export function LanguageSettings() {
  const current = findLanguage(language.value);

  const pick = (code: string) => {
    setLanguage(code);
    const chosen = findLanguage(code);
    notify(`${chosen.native} (${chosen.english})`, 'ok', 2500);
  };

  return (
    <div class="stack" style={{ gap: '16px' }}>
      <div class="callout">
        <Icon name="globe" size={18} />
        <div>
          <strong>{current.native}</strong> ({current.english} · <code>{current.code}</code>). {translate(current.code, 'lang.changeAnytime')}
        </div>
      </div>
      <LanguageSelectorBody selected={current.code} onSelect={pick} />
    </div>
  );
}
