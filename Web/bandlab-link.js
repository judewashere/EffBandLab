import { bandLabToken } from './bandlab.js';

export const bandLabLimit = 262144;

// A share URL is an identifier, never a fetch destination. No tokens from
// other services, referrer, browser credentials or track data are sent.
export async function fetchBandLab(input, signal) {
  const token = bandLabToken(input);
  if (!token) throw new Error('Copy the full FX preset link from BandLab’s Share menu.');
  const endpoint = 'https://www.bandlab.com/api/v1.3/effect-presets/' + token;
  let response;
  try {
    response = await fetch(endpoint, {
      method:'GET', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
      cache:'no-store', mode:'cors', headers:{Accept:'application/json'}, signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Couldn’t reach BandLab. Check your connection or paste the preset JSON.');
  }
  if (!response.ok) {
    if (response.status === 429) throw new Error('BandLab is busy. Wait a moment before trying again.');
    if ([400,401,403,404,410].includes(response.status))
      throw new Error('This share link is unavailable. Ask for a current, public FX preset link.');
    throw new Error('BandLab didn’t return a preset. Try again later or import JSON.');
  }
  const large = () => new Error('That preset exceeds 256 KiB.');
  if (Number(response.headers.get('content-length')) > bandLabLimit) throw large();
  const reader = response.body?.getReader();
  if (!reader) throw new Error('This browser cannot open preset links. Import the JSON file instead.');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > bandLabLimit) throw large();
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let start = 0;
  for (const data of chunks) { bytes.set(data, start); start += data.byteLength; }
  const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  if (!text.trim().startsWith('{')) throw new Error('BandLab did not return preset settings. Check the link.');
  return text;
}
