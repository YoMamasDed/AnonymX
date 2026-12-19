import { describe, expect, it } from 'vitest';

import { decodeUserId, encodeUserId, generateIdentity } from '../src/core/identity';
import { inviteLink, parseInviteId } from '../src/core/invite';
import { qrMatrix, qrPath } from '../src/core/qr';
import { detectBrowserLanguage, matchLanguageTag } from '../src/ui/i18n';

describe('link d\'invito', () => {
  const alice = generateIdentity();
  const bob = generateIdentity();
  const aliceId = encodeUserId(alice.publicKey);
  const bobId = encodeUserId(bob.publicKey);

  it('costruisce il link con il percorso dell\'app e la rotta add', () => {
    expect(inviteLink('https://yomamasded.github.io/AnonymX/', aliceId)).toBe(`https://yomamasded.github.io/AnonymX/#/add/${aliceId}`);
    expect(inviteLink('https://esempio.test/app/?x=1#/chat/old', aliceId)).toBe(`https://esempio.test/app/#/add/${aliceId}`);
  });

  it('riconosce ID, ID senza trattini, link, schema anonymx e testo con il link dentro', () => {
    const link = inviteLink('https://yomamasded.github.io/AnonymX/', aliceId);
    expect(parseInviteId(aliceId)).toBe(aliceId);
    expect(parseInviteId(aliceId.replace(/-/g, '').toLowerCase())).toBe(aliceId);
    expect(parseInviteId(`  ${aliceId.toLowerCase()}  `)).toBe(aliceId);
    expect(parseInviteId(link)).toBe(aliceId);
    expect(parseInviteId(`Aggiungimi su AnonymX: ${link}`)).toBe(aliceId);
    expect(parseInviteId(`anonymx://add/${aliceId}`)).toBe(aliceId);
    expect(parseInviteId(`#add=${aliceId}`)).toBe(aliceId);
  });

  it('in un testo con più ID sceglie il primo valido e ignora quelli spezzati', () => {
    expect(parseInviteId(`Prima ${aliceId} poi ${bobId}`)).toBe(aliceId);
    expect(parseInviteId(`${bobId} ${inviteLink('https://x.test/', aliceId)}`)).toBe(bobId);
    expect(parseInviteId(`https://x.test/#/add/${aliceId} (non ${'B'.repeat(58)})`)).toBe(aliceId);
  });

  it('rifiuta testo senza un ID valido o con checksum sbagliato', () => {
    expect(parseInviteId('')).toBeNull();
    expect(parseInviteId('https://yomamasded.github.io/AnonymX/#/add/')).toBeNull();
    expect(parseInviteId('A'.repeat(58))).toBeNull();
    const broken = aliceId.slice(0, -1) + (aliceId.endsWith('A') ? 'B' : 'A');
    expect(parseInviteId(broken)).toBeNull();
    expect(parseInviteId(inviteLink('https://x.test/', bobId).replace(bobId, 'B'.repeat(58)))).toBeNull();
  });

  it('l\'impronta dell\'ID ritrovato corrisponde a quella dell\'identità', () => {
    const parsed = parseInviteId(inviteLink('https://x.test/', aliceId));
    expect(parsed).not.toBeNull();
    expect(decodeUserId(parsed!)?.fingerprint).toBe(alice.fingerprint);
  });
});

describe('codice QR', () => {
  it('produce una matrice quadrata con i motivi di posizionamento agli angoli', () => {
    const m = qrMatrix('https://yomamasded.github.io/AnonymX/#/add/' + 'A'.repeat(68));
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect((m.length - 21) % 4).toBe(0);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    for (const [r0, c0] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]] as const) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          expect(m[r0 + r]![c0 + c]).toBe(border || core);
        }
      }
    }
  });

  it('lo stesso testo dà sempre la stessa matrice e testi diversi cambiano il codice', () => {
    const a = qrMatrix('anonymx uno');
    const b = qrMatrix('anonymx uno');
    const c = qrMatrix('anonymx due');
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('il tracciato SVG copre esattamente i moduli scuri, con il bordo bianco', () => {
    const m = qrMatrix('anonymx');
    const d = qrPath(m, 4);
    let dark = 0;
    for (const row of m) for (const v of row) if (v) dark++;
    const runs = [...d.matchAll(/h(\d+)v1/g)].reduce((n, x) => n + Number(x[1]), 0);
    expect(runs).toBe(dark);
    expect(d.startsWith('M4 4')).toBe(true);
    expect(d).not.toMatch(/M\d+\.\d/);
  });
});

describe('lingua dal browser', () => {
  it('sceglie la prima lingua supportata tra quelle del browser', () => {
    expect(detectBrowserLanguage(['it-IT', 'it', 'en-US'])).toBe('it');
    expect(detectBrowserLanguage(['en-GB', 'it'])).toBe('en');
    expect(detectBrowserLanguage(['de-AT', 'de'])).toBe('de');
    expect(detectBrowserLanguage(['fr-CA'])).toBe('fr');
    expect(detectBrowserLanguage(['pt-BR', 'en'])).toBe('pt-BR');
    expect(detectBrowserLanguage(['zh', 'en'])).toBe('zh-CN');
    expect(detectBrowserLanguage(['zh-TW'])).toBe('zh-TW');
    expect(detectBrowserLanguage(['es_419', 'es'])).toBe('es');
  });

  it('salta le lingue senza dizionario e ripiega sull\'inglese', () => {
    expect(detectBrowserLanguage(['sw-KE', 'it'])).toBe('it');
    expect(detectBrowserLanguage(['sw-KE'])).toBe('en');
    expect(detectBrowserLanguage([])).toBe('en');
    expect(detectBrowserLanguage(null)).toBe('en');
  });

  it('normalizza i tag e distingue le varianti regionali', () => {
    expect(matchLanguageTag(' IT_it ')).toBe('it');
    expect(matchLanguageTag('en_US')).toBe('en');
    expect(matchLanguageTag('pt-PT')).toBe('pt');
    expect(matchLanguageTag('')).toBeNull();
    expect(matchLanguageTag('xx-YY')).toBeNull();
  });
});
