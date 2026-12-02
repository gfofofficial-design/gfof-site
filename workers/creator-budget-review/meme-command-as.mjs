export const MEME_COMMAND_AS_PATH = '/private/meme-command-as';
export const AS_IMAGE_RESULT_HEADER = 'X-Federation-Image-Result';

export function mountMemeCommandAs(form, useGeneratedImage, requestPath = MEME_COMMAND_AS_PATH, fetcher = fetch) {
  const concept = form.elements.namedItem('concept');
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');
  let busy = false;
  let opened = false;
  let requestDigest;

  function post(step, input, timeout) {
    return fetcher(requestPath + '/' + step, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(input),
    });
  }

  function announceRecovery(message) {
    button.textContent = 'Check for image';
    status.textContent = message + ' Check for image only looks for a saved result. You can keep editing.';
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || opened) return;
    busy = true;
    button.setAttribute('aria-disabled', 'true');
    concept.readOnly = true;
    try {
      if (!requestDigest) {
        status.textContent = 'Checking your image request.';
        const input = {concept: concept.value.trim()};
        const response = await post('prepare', input, 8_000);
        if (!response.ok) throw Error('Image request unavailable');
        const prepared = await response.json();
        if (!/^[a-f0-9]{64}$/.test(prepared.requestDigest)) throw Error('Image request unavailable');
        requestDigest = prepared.requestDigest;
        if (prepared.state === 'reserved') {
          status.textContent = 'Creating your image.';
          const generation = await post('generate', {...input, requestDigest}, 75_000);
          if (!generation.ok) throw Error('Image request unavailable');
        }
      }
      status.textContent = 'Looking for a saved image.';
      const image = await post('image', {requestDigest}, 15_000);
      if (image.status === 404 && image.headers.get(AS_IMAGE_RESULT_HEADER) === 'unconfirmed') {
        announceRecovery('This request ended without a confirmed image.');
        return;
      }
      if (!image.ok || image.headers.get('Content-Type') !== 'image/png' || !await useGeneratedImage(await image.blob())) {
        throw Error('Image could not be opened');
      }
      opened = true;
      status.textContent = 'Image ready in the meme editor. Add a caption or save it.';
    } catch (error) {
      if (requestDigest) {
        announceRecovery(error?.name === 'TimeoutError'
          ? 'The wait ended before we could confirm your image.'
          : 'We couldn’t confirm your image yet.');
      } else {
        status.textContent = 'The request is unavailable. Check your idea or keep editing.';
      }
    } finally {
      busy = false;
      if (!opened) button.removeAttribute('aria-disabled');
      if (!requestDigest) concept.readOnly = false;
    }
  });
  form.hidden = false;
}
