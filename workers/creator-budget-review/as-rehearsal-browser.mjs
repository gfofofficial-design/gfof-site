import {mountMemeCommandAs, MEME_COMMAND_AS_PATH} from './image-client.mjs';
import {moonEditor} from '/assets/federation/fed-alliance-wrong-moon.mjs';

const sessionForm = document.getElementById('as-start');
const closeForm = document.getElementById('as-close');
const status = document.getElementById('as-rehearsal-status');
const records = document.getElementById('as-rehearsal-result');
const forms = ['normal', 'lost'].map(scenario => [scenario, document.getElementById(scenario + '-as-form')]);
const ready = new Set();

async function action(operation) {
  const response = await fetch('/private/as-rehearsal-api/' + operation, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw Error('Test request unavailable');
  return response.json();
}

sessionForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = sessionForm.querySelector('button');
  if (button.getAttribute('aria-disabled') === 'true') return;
  button.setAttribute('aria-disabled', 'true');
  status.textContent = 'Checking the two test sessions and isolated storage.';
  try {
    if ((await action('start')).state !== 'started' || (await action('verify')).state !== 'isolated') throw Error();
    status.textContent = 'Two independent test sessions and preview storage verified.';
    for (const [scenario, form] of forms) {
      mountMemeCommandAs(form, async image => {
        if (!await moonEditor.useGeneratedImage(image)) return false;
        ready.add(scenario);
        if (ready.size === forms.length) closeForm.hidden = false;
        return true;
      }, MEME_COMMAND_AS_PATH + '/' + scenario);
    }
  } catch {
    status.textContent = 'The isolation check stopped. The simulated image test is unavailable.';
  }
});
closeForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = closeForm.querySelector('button');
  if (ready.size !== forms.length || button.getAttribute('aria-disabled') === 'true') return;
  button.setAttribute('aria-disabled', 'true');
  try {
    const result = await action('close');
    if (result.state !== 'verified_closed') throw Error();
    status.textContent = 'Test passed. Private test images removed.';
    records.textContent = JSON.stringify(result, null, 2);
    records.hidden = false;
  } catch {
    status.textContent = 'Final verification stopped. Keep this preview open for review.';
  }
});
