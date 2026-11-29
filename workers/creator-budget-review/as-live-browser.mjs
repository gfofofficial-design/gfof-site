import {mountMemeCommandAs} from '/private/as-rehearsal/image-client.mjs';
import {moonEditor} from '/assets/federation/fed-alliance-wrong-moon.mjs';

const admit = document.getElementById('as-live-admit');
const close = document.getElementById('as-live-close');
const verify = document.getElementById('as-live-verify');
const image = document.getElementById('meme-command-as-form');
const status = document.getElementById('as-live-status');
const receipt = document.getElementById('as-live-receipt');
let active = false;

function bind(form, step, action) {
  const button = form.querySelector('button');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (active) return;
    active = true;
    button.setAttribute('aria-disabled', 'true');
    try {
      const response = await fetch(`/private/as-live-api/${step}`, {
        method: 'POST', body: '{}', headers: {'Content-Type': 'application/json'},
        cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(9_000),
      });
      if (!response.ok) throw Error('AS review unavailable');
      action(await response.json());
    } catch { status.textContent = 'The review request could not be confirmed.'; }
    finally {
      if (step === 'close') verify.hidden = false;
      active = false;
      button.removeAttribute('aria-disabled');
    }
  });
}

bind(admit, 'admit', data => {
  if (data.state !== 'admitted') throw Error('AS review unavailable');
  if (image.hidden) mountMemeCommandAs(image, moonEditor.useGeneratedImage);
  status.textContent = 'This browser is bound. Generate with AS is ready for the approved test window.';
  close.hidden = false;
});
bind(close, 'close', data => {
  if (data.state !== 'closed') throw Error('AS closure unconfirmed');
  image.hidden = true;
  status.textContent = 'Test closed. Verify closure before leaving.';
});
bind(verify, 'verify', data => {
  if (data.state !== 'closure_verified') throw Error('AS closure unconfirmed');
  image.hidden = true;
  status.textContent = 'Closure verified. The test image is unavailable.';
  receipt.textContent = JSON.stringify(data, null, 2);
  receipt.hidden = false;
});
