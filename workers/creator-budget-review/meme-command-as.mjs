export const MEME_COMMAND_AS_PATH = '/private/meme-command-as';

export function mountMemeCommandAs(form, useGeneratedImage, requestPath = MEME_COMMAND_AS_PATH) {
  const concept = form.elements.namedItem('concept');
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');
  let busy = false;
  let opened = false;
  let requestDigest;

  async function post(step, input, timeout) {
    const response = await fetch(requestPath + '/' + step, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(input),
    });
    if (!response.ok) throw Error('Image request unavailable');
    return response;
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
        const prepared = await response.json();
        if (!/^[a-f0-9]{64}$/.test(prepared.requestDigest)) throw Error('Image request unavailable');
        requestDigest = prepared.requestDigest;
        if (prepared.state === 'reserved') {
          status.textContent = 'Creating your image.';
          await post('generate', {...input, requestDigest}, 75_000);
        }
      }
      status.textContent = 'Opening your image.';
      const image = await post('image', {requestDigest}, 15_000);
      if (image.headers.get('Content-Type') !== 'image/png' || !await useGeneratedImage(await image.blob())) {
        throw Error('Image could not be opened');
      }
      opened = true;
      status.textContent = 'Image ready in the meme editor. Add a caption or save it.';
    } catch {
      status.textContent = requestDigest
        ? 'The image is unavailable. Check for your image again or keep editing.'
        : 'The request is unavailable. Check your concept or keep editing.';
      if (requestDigest) button.textContent = 'Check for image';
    } finally {
      busy = false;
      if (!opened) button.removeAttribute('aria-disabled');
      if (!requestDigest) concept.readOnly = false;
    }
  });
  form.hidden = false;
}
