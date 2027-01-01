export const MAX_CREATOR_PNG_BYTES = 4 * 1024 * 1024;
export const MAX_CREATOR_IMAGE_PIXELS = 4_194_304;

// Check the expected source format and re-encode without the original metadata.
export async function normalizeCreatorPng(bytes, {width, height, format = 'png'}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CREATOR_PNG_BYTES) {
    throw new Error('openai_image_bytes_unproved');
  }
  const {default: sharp} = await import('sharp');
  const image = sharp(Buffer.from(bytes), {
    failOn: 'warning',
    limitInputPixels: MAX_CREATOR_IMAGE_PIXELS,
    limitInputChannels: 4,
    sequentialRead: true,
  });
  const metadata = await image.metadata();
  if (metadata.format !== format || metadata.width !== width || metadata.height !== height ||
      (metadata.pages ?? 1) !== 1) throw new Error('openai_image_shape_unproved');
  // Sharp drops original metadata unless it is explicitly retained.
  const {data, info} = await image.png({palette: false}).timeout({seconds: 4})
    .toBuffer({resolveWithObject: true});
  if (info.width !== width || info.height !== height || data.byteLength > MAX_CREATOR_PNG_BYTES) {
    throw new Error('openai_image_shape_unproved');
  }
  return data;
}
