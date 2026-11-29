import {updateSocialLinks} from './fed-creator-social.mjs';

const FORMATS = Object.freeze({
  meme: 'meme', poster: 'community poster', story: 'short comic concept', caption: 'caption ideas',
});
const TONES = Object.freeze({
  playful: 'playful and welcoming', cinematic: 'cinematic and adventurous', clever: 'clever and understated',
});
const PLEDGES = Object.freeze({
  honor: 'Bragging rights', contribution: 'Community contribution',
  sponsor: 'Sponsor-funded prize proposal', matched: 'Matched crypto stake proposal',
});

function clean(value, limit, label) {
  if (typeof value !== 'string' || value.trim().length < 1 || value.length > limit ||
      /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw new Error('Check ' + label + '.');
  }
  return value.trim();
}

function choice(options, value, label) {
  if (!Object.hasOwn(options, value)) throw new Error('Choose ' + label + '.');
  return options[value];
}

export function buildAiBrief({concept, format, tone}) {
  const subject = clean(concept, 500, 'your creative concept');
  const medium = choice(FORMATS, format, 'a creative format');
  const voice = choice(TONES, tone, 'a tone');
  return [
    'Create an original ' + medium + ' for a Galactic Federation community activity.',
    'My concept',
    subject,
    '',
    'Use a ' + voice + ' tone. Keep the humor welcoming and suitable for a public community.',
    'For artwork, use dark cosmic blue, restrained cyan and teal, fine metallic gold, realistic space-station detail and clear focal points. Keep important subjects inside safe margins.',
    'Suggest three captions of at most 90 characters each. Put each on a separate line so I can choose one in the Federation editor.',
    'If making a comic, propose three panels with a concise setup, turn and payoff.',
    'Include a short accessible image description. Use original characters and artwork, and only use project logos I have permission to supply.',
    'Avoid investment promises, invented partnerships and misleading claims about token value.',
    'For image output, make a clean version without caption text so I can add my chosen caption in the meme editor.',
  ].join('\n');
}

function utcDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new Error('Choose ' + label + ' in UTC.');
  }
  const date = new Date(value + ':00.000Z');
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 16) !== value) {
    throw new Error('Choose a valid ' + label + '.');
  }
  return date.toISOString();
}

export function buildChallengeDraft(fields, now = new Date()) {
  const challenger = clean(fields.challenger, 70, 'your name or project');
  const opponent = clean(fields.opponent, 70, 'the opponent name');
  if (challenger.toLocaleLowerCase() === opponent.toLocaleLowerCase()) throw new Error('Choose a different opponent.');
  const kind = choice({member: 'Member', project: 'Project'}, fields.opponentKind, 'an opponent type');
  const format = choice(FORMATS, fields.format, 'a creative format');
  const theme = clean(fields.theme, 300, 'the challenge theme');
  const entriesClose = utcDate(fields.entriesClose, 'an entry deadline');
  const votingClose = utcDate(fields.votingClose, 'a voting deadline');
  if (!Number.isFinite(now.valueOf()) || Date.parse(entriesClose) <= now.valueOf()) {
    throw new Error('Choose an entry deadline in the future.');
  }
  if (entriesClose >= votingClose) throw new Error('Voting must close after the entry deadline.');
  const pledge = choice(PLEDGES, fields.pledgeKind, 'a pledge type');
  const detail = fields.pledgeDetail?.trim() ? clean(fields.pledgeDetail, 160, 'the proposed pledge') : '';
  if (fields.pledgeKind !== 'honor' && !detail) throw new Error('Describe the proposed contribution, prize or stake.');
  return [
    'FEDERATION CREATIVE CHALLENGE · PROPOSAL',
    challenger + ' challenges ' + opponent,
    kind + ' opponent · ' + format,
    '', 'Theme', theme,
    '', 'Proposed deadlines',
    'Entries close · ' + entriesClose,
    'Community voting closes · ' + votingClose,
    '', 'Proposed pledge', pledge + (detail ? ' · ' + detail : ''),
    '', 'Voting proposal',
    'One entry choice per eligible verified Federation account. Agree the eligibility cutoff before voting opens. Participant and organizer voting eligibility must be stated in the final rules.',
    'Publish counted and excluded votes with the result, plus an abuse-review window. Agree a tie-break, moderation, appeal and cancellation process before entries open.',
    '', 'Acceptance and funding',
    'Both participants must accept the same final rules and publication scope. This brief records no opponent acceptance, live ballot, funded prize or escrow.',
    ...(fields.pledgeKind === 'sponsor' || fields.pledgeKind === 'matched' ? [
      'Prize or stake terms remain subject to jurisdiction and age eligibility review, an agreed funding or escrow method, payout, tax, cancellation and refund terms, and independent dispute handling.',
    ] : []),
    'https://galacticfederation.co/alliance-wrong-moon',
  ].join('\n');
}

const AI_FIELDS = {concept:'creator-ai-concept',format:'creator-ai-format',tone:'creator-ai-tone'};
const CHALLENGE_FIELDS = {
  challenger:'creator-challenger',opponent:'creator-opponent',opponentKind:'creator-opponent-kind',
  format:'creator-challenge-format',theme:'creator-challenge-theme',entriesClose:'creator-entries-close',
  votingClose:'creator-voting-close',pledgeKind:'creator-pledge-kind',pledgeDetail:'creator-pledge-detail',
};

function connectBuilder(document, prefix, fields, build) {
  const get = suffix => document.getElementById(prefix + '-' + suffix);
  const form = get('form');
  if (!form) return;
  const result = get('result'), output = get('output'), status = get('status'), copy = get('copy');
  const download = get('download');
  let revision = 0, downloadUrl, cancelCopy;
  function clear() {
    revision++;
    cancelCopy?.();
    cancelCopy = undefined;
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = undefined;
    download?.removeAttribute('href');
    result.hidden = true;
    output.value = '';
    if(prefix==='creator-challenge')updateSocialLinks(document,'creator-challenge-social','');
    status.textContent = '';
    copy.removeAttribute('aria-disabled');
  }
  form.addEventListener('input', clear);
  form.addEventListener('change', clear);
  form.addEventListener('submit', event => {
    event.preventDefault();
    clear();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(Object.entries(fields).map(([key,id]) => [key,document.getElementById(id).value]));
    try {
      output.value = build(values);
      if (download) {
        downloadUrl = URL.createObjectURL(new Blob([output.value], {type:'text/plain;charset=utf-8'}));
        download.href = downloadUrl;
      }
      result.hidden = false;
      if(prefix==='creator-challenge')updateSocialLinks(document,'creator-challenge-social',output.value);
      status.textContent = prefix === 'creator-ai' ? 'Your AS prompt is ready. Copy it to use in ChatGPT or another image tool.' :
        'Challenge proposal ready. Share it to agree the rules.';
      output.focus();
      output.setSelectionRange(0, 0);
      output.scrollTop = 0;
    } catch (error) {
      status.textContent = error.message;
    }
  });
  copy.addEventListener('click', async () => {
    if (!output.value || result.hidden || copy.getAttribute('aria-disabled') === 'true') return;
    const turn = revision, text = output.value, focus = document.activeElement;
    const current = () => turn === revision && !result.hidden;
    let timeout;
    copy.setAttribute('aria-disabled','true');
    status.textContent = 'Copying…';
    try {
      const clipboard = document.defaultView.navigator.clipboard;
      if (typeof clipboard?.writeText !== 'function') throw new Error('Clipboard unavailable');
      const interrupted = new Promise((_,reject) => {
        cancelCopy = () => reject(new Error('Copy superseded'));
        timeout = setTimeout(() => reject(new Error('Copy timed out')),5000);
      });
      await Promise.race([clipboard.writeText(text),interrupted]);
      if (current()) status.textContent = prefix === 'creator-ai' ? 'AS prompt copied.' : 'Copied. Choose where to share it.';
    } catch {
      if (!current()) return;
      status.textContent = 'Select and copy the text below.';
      if (document.activeElement === focus) { output.focus(); output.select(); }
    } finally {
      clearTimeout(timeout);
      if (current()) { cancelCopy = undefined; copy.removeAttribute('aria-disabled'); }
    }
  });
  document.defaultView.addEventListener('pagehide',clear);
  form.hidden = false;
}

export function mountCreatorTools(document) {
  connectBuilder(document,'creator-ai',AI_FIELDS,buildAiBrief);
  connectBuilder(document,'creator-challenge',CHALLENGE_FIELDS,buildChallengeDraft);
}

if (typeof document !== 'undefined') mountCreatorTools(document);
