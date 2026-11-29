import {AS_IMAGE_RESULT_HEADER, mountMemeCommandAs} from '../image-client.mjs';
import {moonEditor} from '/assets/federation/fed-alliance-wrong-moon.mjs';

const form = document.getElementById('meme-command-as-form');
const path = '/fictional-as-spoken-replay';
const concept = 'A tiny cat pilots a cardboard rocket.';
const requestDigest = 'a'.repeat(64);
const unavailable = () => new Response(null, {status: 404});
const beforeCutoff = form?.dataset.scenario === 'before-cutoff';
let prepared = false;
let attempted = false;

async function fictionalReply(url, {method, body}) {
  if (method !== 'POST') return unavailable();
  const request = JSON.parse(body);
  if (url === path + '/prepare' && request.concept === concept && !prepared) {
    prepared = true;
    return Response.json({state: 'reserved', requestDigest});
  }
  if (!prepared || request.requestDigest !== requestDigest) return unavailable();
  if (url === path + '/generate' && request.concept === concept && !attempted) {
    attempted = true;
    await new Promise(resolve => setTimeout(resolve, 1200));
    return new Response(null, {status: 503});
  }
  if (url !== path + '/image' || !attempted) return unavailable();
  if (!beforeCutoff) return new Response(null, {status: 404, headers: {[AS_IMAGE_RESULT_HEADER]: 'unconfirmed'}});

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const pixels = canvas.getContext('2d');
  pixels.fillStyle = '#174873';
  pixels.fillRect(0, 0, canvas.width, canvas.height);
  const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  return image ? new Response(image, {headers: {'Content-Type': 'image/png'}}) : unavailable();
}

if (beforeCutoff || form?.dataset.scenario === 'after-cutoff') {
  mountMemeCommandAs(form, moonEditor.useGeneratedImage, path, fictionalReply);
}
