import {createWalletPreview} from './wallet-preview.mjs';
import {checkSolBudget, createQuoteController, pairFor, QUOTE_MAX_AGE_MS} from './quote-core.mjs';
import {QUOTE_PAIRS,QUOTE_TOKENS,SOL,quotePairFromSearch} from './token-registry.mjs';

const MESSAGES = Object.freeze({idle: 'No quote requested. Trading is closed; wallet address preview is optional.',
  loading: 'Checking an indicative quote with Jupiter. No wallet or transaction is involved.',
  expired: 'The quote display expired after 30 seconds. Check again for a current indicative amount.',
  cancelled: 'Quote check cancelled. No trade was created.',
  timeout: 'The quote check timed out. No trade was created. You can try another check.',
  network: 'Your browser could not reach the quote service. A network, certificate, browser security rule or service issue may be responsible. This page cannot identify which. Do not bypass security warnings; try later on your personal device or ask your IT team.',
  unavailable: 'We could not verify a quote. The provider, route or browser connection may be unavailable. This does not prove GFOF cannot trade elsewhere.',
  rate: 'Please wait before checking again. Quotes are manual; this preview will not retry automatically.'});

export function formatPriceImpact(value) {
  if (value === null) return 'Not returned';
  if (value !== 0 && Math.abs(value) < 0.0001) return value < 0 ? 'Between -0.0001% and 0%' : 'Between 0% and 0.0001%';
  const rounded = Number(value.toFixed(4));
  return (rounded !== value ? '≈ ' : '') + rounded + '%';
}

export function mountSwapPage(doc, options = {}) {
  const $ = id => doc.getElementById(id);
  if (!$('swap-form')) return null;
  // The reviewed registry drives both selectors; no per-token markup edit is needed.
  for(const id of ['swap-from','swap-to']){
    const select=$(id),previous=select.value;select.replaceChildren();
    for(const token of QUOTE_TOKENS){const option=doc.createElement('option');option.value=token.id;option.textContent=token.symbol+' · '+token.name;select.append(option);}
    if(QUOTE_TOKENS.some(t=>t.id===previous))select.value=previous;
  }
  const handoff = quotePairFromSearch(options.search ?? doc.defaultView?.location?.search ?? '');
  if (handoff.state === 'selected') {
    $('swap-from').value = handoff.pair.input.id;
    $('swap-to').value = handoff.pair.output.id;
    $('swap-amount').value = '';
  }
  let disposed = false;
  const check = $('swap-check'), cancel = $('swap-cancel'), result = $('swap-result');
  const message = $('swap-message'), receiptTime = $('swap-time');
  const evidence = $('swap-evidence'), sourceDetails = $('swap-source-details');
  const coverage = $('swap-evidence-coverage'), coverageMarker = $('swap-evidence-marker');
  const budgetPanel = $('swap-budget-panel'), budgetInput = $('swap-budget-amount');
  const copyQuote = $('swap-copy-quote'), copyStatus = $('swap-copy-status'), copyFallback = $('swap-copy-fallback');
  const setCopyTimer = options.setTimer || setTimeout, clearCopyTimer = options.clearTimer || clearTimeout;
  const copyNow = options.now || Date.now;
  const copyElapsed = options.monotonic || (() => performance.now());
  let summaryReceivedAt, summaryReceivedElapsed;
  let quoteSummary = '', copyGeneration = 0, cancelCopy;
  function resetQuoteCopy() {
    ++copyGeneration;
    cancelCopy?.();
    quoteSummary = '';
    summaryReceivedAt = undefined;
    summaryReceivedElapsed = undefined;
    if (copyStatus) copyStatus.textContent = '';
    if (copyFallback) { copyFallback.value = ''; copyFallback.hidden = true; }
    copyQuote?.removeAttribute('aria-disabled');
  }
  const resultFields = ['swap-input', 'swap-output', 'swap-router', 'swap-fee', 'swap-time',
    'swap-impact', 'swap-minimum', 'swap-slippage', 'swap-review-notes',
    'swap-evidence-coverage', 'swap-evidence-description'];
  const selection = () => $('swap-from').value + ':' + $('swap-to').value;
  function renderBudget() {
    if (!budgetPanel || !budgetInput) return;
    const direction = selection();
    const solInput = QUOTE_PAIRS.some(pair => pair.id === direction && pair.input.id === SOL.id);
    const budget = solInput ? checkSolBudget($('swap-amount').value, budgetInput.value) : {state: 'unsupported'};
    const status = {
      unsupported: 'Choose SOL as the input token for this check. SOL fees for this pair remain unknown.',
      input: 'Enter a valid SOL amount above to begin.',
      budget: 'Enter a positive SOL budget with up to 9 decimal places.',
      over: 'The input alone exceeds your budget.',
      exact: 'The input alone uses your entire budget.',
      remainder: 'Some of your budget remains before fees and setup.',
    };
    budgetInput.disabled = budget.state === 'unsupported';
    budgetInput.setAttribute('aria-invalid', String(budget.state === 'budget' && budgetInput.value.trim() !== ''));
    $('swap-budget-figures').hidden = budget.difference === undefined;
    $('swap-budget-input').textContent = budget.input === undefined ? '' : budget.input + ' SOL';
    $('swap-budget-difference').textContent = budget.difference === undefined ? '' : budget.difference + ' SOL';
    $('swap-budget-difference-label').textContent = budget.state === 'over' ?
      'Input over budget' : 'Left before fees and setup';
    $('swap-budget-status').textContent = status[budget.state];
    budgetPanel.setAttribute('data-state', budget.state);
  }
  const updateLabels = () => {
    let pair;
    try { pair = pairFor(selection()); } catch { return false; }
    const {input, output} = pair;
    $('quote-title').textContent = input.symbol + ' → ' + output.symbol;
    $('swap-amount-label').textContent = input.symbol + ' amount to quote';
    $('swap-amount-help').textContent = 'Enter a positive ' + input.symbol + ' amount with up to ' + input.decimals + ' decimal places.';
    $('swap-amount').placeholder = input.symbol === 'SOL' ? 'For example, 0.01' : 'For example, 1000';
    for (const option of $('swap-from').options) option.disabled = !QUOTE_PAIRS.some(p => p.input.id === option.value && p.output.id === output.id);
    for (const option of $('swap-to').options) option.disabled = !QUOTE_PAIRS.some(p => p.input.id === input.id && p.output.id === option.value);
    $('swap-reverse').disabled = !QUOTE_PAIRS.some(p => p.input.id === output.id && p.output.id === input.id);
    for (const [side, token] of [['from', input], ['to', output]]) {
      $('swap-' + side + '-name').textContent = token.symbol + ' · ' + token.name;
      $('swap-' + side + '-mint').textContent = token.mint;
      $('swap-' + side + '-explorer').textContent = 'View ' + token.symbol + ' routing mint on Solscan ↗';
      $('swap-' + side + '-explorer').setAttribute('href', 'https://solscan.io/token/' + token.mint);
    }
    $('swap-research').setAttribute('href', 'https://dossiertrack.co/token-structure?mint=' + output.mint);
    $('swap-research-label').textContent = 'Research ' + output.symbol;
    return true;
  };
  function renderQuote(q) {
    const output = q.output + ' ' + q.outputSymbol;
    $('swap-input').textContent = q.input + ' ' + q.inputSymbol;
    $('swap-output').textContent = output;
    $('swap-router').textContent = ({metis: 'Metis', jupiterz: 'JupiterZ', dflow: 'Dflow', okx: 'OKX'})[q.router];
    $('swap-fee').textContent = q.feeBps === null ? 'Not returned · total costs not verified' : q.feeBps / 100 + '% · total costs not verified';
    $('swap-impact').textContent = formatPriceImpact(q.priceImpact);
    $('swap-minimum').textContent = q.minimumOutput === null ? 'Not returned' : q.minimumOutput + ' ' + q.outputSymbol + (q.minimumOutput === '0' ? ' · no positive minimum' : '');
    $('swap-slippage').textContent = q.slippageBps === null ? 'Not returned' : q.slippageBps / 100 + '%';
    $('swap-review-notes').textContent = q.reviewNotes.length ? q.reviewNotes.join(' ') + ' Trading is closed.' : 'Provider details returned. No protection is enforced in a transaction here; trading is closed.';
    const received = new Date(q.receivedAt);
    receiptTime.setAttribute('datetime', received.toISOString());
    receiptTime.textContent = received.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'long'});

    const returned = [q.feeBps, q.priceImpact, q.minimumOutput, q.slippageBps].filter(value => value !== null).length;
    const state = returned === 4 ? 'Recorded' : returned === 0 ? 'Unavailable' : 'Partial';
    const style = state.toLowerCase();
    coverage.className = 'state-label ' + style;
    coverageMarker.className = 'path-marker ' + style;
    coverage.textContent = state;
    $('swap-evidence-description').textContent = returned + ' of 4 details returned for provider fee, price impact, minimum output and slippage.';
    message.textContent = 'Indicative quote received. Estimated output ' + output + '. Trading is closed.';
    const pair = pairFor(q.direction);
    quoteSummary = [
      'Galactic Swap · indicative quote · trading closed',
      'Input · ' + q.input + ' ' + q.inputSymbol + ' · ' + pair.input.mint,
      'Estimated receive · ' + output + ' · ' + pair.output.mint,
      'Routing engine · ' + $('swap-router').textContent,
      'Reported provider fee · ' + $('swap-fee').textContent,
      'Reported price impact · ' + $('swap-impact').textContent,
      'Provider quoted minimum · ' + $('swap-minimum').textContent,
      'Reported slippage · ' + $('swap-slippage').textContent,
      'Received on this device · ' + received.toISOString(),
      'Total wallet debit, network fees and account setup · unknown.',
      'Browser receipt time only. A verified ledger slot is unavailable.',
      'Historical quote. Check again for current indicative amounts.',
      'https://galacticfederation.co/swap',
    ].join('\n');
    summaryReceivedAt = q.receivedAt;
    summaryReceivedElapsed = copyElapsed();
  }

  const controller = createQuoteController({...options, onState(state) {
    if (disposed) return;
    const loading = state.phase === 'loading';
    const ready = state.phase === 'ready';
    message.setAttribute('data-state', state.phase);
    check.textContent = loading ? 'Checking quote…' : 'Check indicative quote';
    const moveFocus = (!loading && doc.activeElement === cancel) || (!ready && result.contains(doc.activeElement));
    check.disabled = state.phase === 'invalidPair';
    check.setAttribute('aria-disabled', String(loading || check.disabled));
    cancel.hidden = !loading;
    result.setAttribute('aria-busy', String(loading));
    result.hidden = !ready;
    $('swap-amount').setAttribute('aria-invalid', String(state.phase === 'invalid'));
    for (const id of ['swap-from', 'swap-to']) $(id).setAttribute('aria-invalid', String(state.phase === 'invalidPair'));

    resetQuoteCopy();
    if (ready) renderQuote(state.quote);
    else {
      evidence.open = false;
      sourceDetails.open = false;
      resultFields.forEach(id => { $(id).textContent = '—'; });
      receiptTime.removeAttribute('datetime');
      coverage.className = 'state-label';
      coverageMarker.className = 'path-marker';
      if (state.phase === 'invalid') {
        const {input} = pairFor(selection());
        message.textContent = 'Enter a positive ' + input.symbol + ' amount using digits and up to ' + input.decimals + ' decimal places. No commas or exponent notation.';
      } else if (state.phase === 'invalidPair') message.textContent = 'Choose two different tokens from the reviewed list. No quote was requested.';
      else message.textContent = MESSAGES[state.phase] || MESSAGES.unavailable;
    }
    if (moveFocus) (check.disabled ? $('swap-from') : check).focus();
  }});
  let walletPreview = null;
  if ($('swap-wallet-select') && doc.createElement) {
    const messages = {idle: 'Optional: choose an installed wallet, then connect to display its address.', connecting: 'Check your wallet permission prompt. No signature is requested.', connected: 'Address shared with this page only. This is not proof of ownership or Federation sign-in.', disconnecting: 'Requesting wallet disconnect…', disconnected: 'Wallet confirmed disconnect. Trusted-app permission may remain in your wallet.', changed: 'Wallet or page context changed. Address cleared; disconnect before connecting again.', uncertain: 'Connection state is uncertain. Close any wallet prompt, revoke this site in your wallet if needed, and reload before reconnecting.'};
    try { walletPreview = createWalletPreview({...options.walletOptions, onState(state) {
      controller.invalidate();
      const select = $('swap-wallet-select'), previous = select.value;
      select.replaceChildren();
      const placeholder = doc.createElement('option'); placeholder.value = ''; placeholder.textContent = 'Choose your installed wallet'; select.append(placeholder);
      for (const wallet of state.wallets) { const option = doc.createElement('option'); option.value = String(wallet.index); option.textContent = wallet.name; select.append(option); }
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
      select.disabled = state.busy || state.phase === 'connected';
      $('swap-wallet-connect').disabled = state.busy || !select.value || !state.wallets.length || !['idle', 'disconnected'].includes(state.phase);
      select.onchange = () => { $('swap-wallet-connect').disabled = state.busy || !select.value || !['idle', 'disconnected'].includes(state.phase); };
      $('swap-wallet-disconnect').disabled = state.busy || ['idle', 'disconnected'].includes(state.phase);
      $('swap-wallet-address').textContent = state.address || 'No address displayed';
      $('swap-wallet-message').textContent = !state.wallets.length && state.phase === 'idle' ? 'No compatible installed wallet detected. Quotes still work without a wallet. Mobile wallet handoff is not available in this preview.' : messages[state.phase];
    }}); } catch {
      $('swap-wallet-message').textContent = 'Wallet discovery is unavailable. You can still check quotes without a wallet.';
      $('swap-wallet-connect').disabled = true; $('swap-wallet-disconnect').disabled = true; $('swap-wallet-select').disabled = true;
    }
  }
  const onWalletConnect = () => void walletPreview?.connect(Number($('swap-wallet-select').value));
  const onWalletDisconnect = () => void walletPreview?.disconnect();
  const onEdit = () => { controller.invalidate(); renderBudget(); };
  const onPairChange = () => {
    if ($('swap-handoff-note')) {
      $('swap-handoff-note').hidden = true;
      $('swap-handoff-note').textContent = '';
    }
    controller.invalidate(); $('swap-amount').value = '';
    renderBudget();
    if (!updateLabels()) { controller.invalidate('invalidPair'); return; }
    const {input, output} = pairFor(selection());
    $('swap-message').textContent = 'Quote pair changed to ' + input.symbol + ' → ' + output.symbol + '. Amount and previous quote cleared. Enter a new amount to check.';
  };
  const onReverse = () => {
    const from = $('swap-from').value;
    $('swap-from').value = $('swap-to').value; $('swap-to').value = from;
    onPairChange();
  };
  const onSubmit = event => {
    event.preventDefault();
    void controller.request(selection(), $('swap-amount').value);
    if ($('swap-amount').getAttribute('aria-invalid') === 'true') $('swap-amount').focus();
    else if ($('swap-from').getAttribute('aria-invalid') === 'true') $('swap-from').focus();
  };
  const onCancel = () => controller.invalidate('cancelled');
  const onClear = () => {
    controller.invalidate();
    $('swap-amount').value = '';
    if (budgetInput) budgetInput.value = '';
    renderBudget();
    $('swap-amount').focus();
  };
  const onVisibility = () => { controller.invalidate(); walletPreview?.invalidate(); };
  const onSourceDetails = event => {
    if (result.hidden) return;
    event.preventDefault();
    sourceDetails.open = true;
    $('swap-source-summary').focus();
  };
  const onSourceReturn = event => {
    if (result.hidden) return;
    event.preventDefault();
    evidence.open = true;
    $('swap-evidence-summary').focus();
  };
  const onCopyQuote = async () => {
    if (!quoteSummary || result.hidden || copyQuote.getAttribute('aria-disabled') === 'true') return;
    function hasFreshQuote() {
      const age = copyNow() - summaryReceivedAt;
      const elapsed = copyElapsed() - summaryReceivedElapsed;
      if (!Number.isFinite(age) || !Number.isFinite(elapsed) || age < 0 || elapsed < 0 ||
          age >= QUOTE_MAX_AGE_MS || elapsed >= QUOTE_MAX_AGE_MS) {
        controller.invalidate('expired');
        return false;
      }
      return true;
    }
    if (!hasFreshQuote()) return;
    const turn = copyGeneration, text = quoteSummary;
    const focusAtStart = doc.activeElement;
    let timer, interrupt;
    copyQuote.setAttribute('aria-disabled', 'true');
    copyStatus.textContent = 'Copying quote summary…';
    copyFallback.hidden = true;
    const current = () => !disposed && turn === copyGeneration && !result.hidden && hasFreshQuote();
    try {
      const clipboard = options.clipboard || doc.defaultView?.navigator?.clipboard;
      if (typeof clipboard?.writeText !== 'function') throw Error('Clipboard unavailable');
      const deadline = new Promise((_, reject) => {
        interrupt = () => reject(Error('Copy superseded'));
        cancelCopy = interrupt;
        timer = setCopyTimer(() => reject(Error('Copy timed out')), 5000);
      });
      await Promise.race([clipboard.writeText(text), deadline]);
      if (current()) copyStatus.textContent = 'Quote summary copied.';
    } catch {
      if (!current()) return;
      copyFallback.value = text;
      copyFallback.hidden = false;
      copyStatus.textContent = 'Select and copy the quote summary below.';
      if (doc.activeElement === focusAtStart && focusAtStart === copyQuote) {
        copyFallback.focus();
        copyFallback.select();
      }
    } finally {
      clearCopyTimer(timer);
      if (cancelCopy === interrupt) cancelCopy = undefined;
      if (current()) copyQuote.removeAttribute('aria-disabled');
    }
  };
  const bindings = [[$('swap-form'), 'submit', onSubmit], [$('swap-amount'), 'input', onEdit],
    [$('swap-from'), 'change', onPairChange], [$('swap-to'), 'change', onPairChange], [$('swap-reverse'), 'click', onReverse],
    [$('swap-cancel'), 'click', onCancel], [$('swap-clear'), 'click', onClear],
    [$('swap-source-link'), 'click', onSourceDetails], [$('swap-source-return'), 'click', onSourceReturn],
    [doc, 'visibilitychange', onVisibility]];
  if (walletPreview) bindings.push([$('swap-wallet-connect'), 'click', onWalletConnect], [$('swap-wallet-disconnect'), 'click', onWalletDisconnect]);
  if (budgetPanel && budgetInput) bindings.push([budgetInput, 'input', renderBudget]);
  if (copyQuote && copyStatus && copyFallback) bindings.push([copyQuote, 'click', onCopyQuote]);
  if (doc.defaultView) bindings.push([doc.defaultView, 'pagehide', onVisibility], [doc.defaultView, 'pageshow', onVisibility]);
  bindings.forEach(([node, event, handler]) => node.addEventListener(event, handler));
  updateLabels();
  const handoffNote = $('swap-handoff-note');
  if (handoffNote && handoff.state === 'selected') {
    handoffNote.hidden = false;
    handoffNote.textContent = handoff.pair.input.symbol + ' → ' + handoff.pair.output.symbol +
      ' selected from the link. Enter an amount, then choose Check indicative quote.';
  } else if (handoffNote && handoff.state === 'invalid') {
    handoffNote.hidden = false;
    handoffNote.textContent = 'The linked token pair is unavailable in this preview. Choose tokens from the reviewed list.';
  }
  if (budgetPanel && budgetInput) {
    renderBudget();
    budgetPanel.hidden = false;
  }
  return Object.freeze({dispose() { if (disposed) return; walletPreview?.dispose(); controller.dispose(); disposed = true;
    if (walletPreview) { $('swap-wallet-address').textContent = 'No address displayed'; $('swap-wallet-connect').disabled = true; $('swap-wallet-disconnect').disabled = true; $('swap-wallet-select').disabled = true; $('swap-wallet-select').onchange = null; }
    bindings.forEach(([node, event, handler]) => node.removeEventListener(event, handler)); $('swap-check').disabled = true; }});
}

if (typeof document !== 'undefined') mountSwapPage(document);
