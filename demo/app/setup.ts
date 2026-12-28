import './demo.css';
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios';
import { z } from 'zod';
import { ApiError, createState, handle, savePhoto, STORAGE_URL, type State } from './backend';

// Runs before the app. Every request the app makes goes through axios, and ends here instead of at a server.

const KEY = 'civicpulse-demo';

// A browser that blocks storage throws as soon as anyone touches it, the app included
try {
  window.localStorage.getItem(KEY);
} catch {
  const memory = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    value: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
      removeItem: (key: string) => void memory.delete(key),
    },
  });
}

let state: State | undefined;
let full = false;

/** Read every time: Blue and Green may be open side by side */
function load(): State {
  if (state && full) return state;
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved) return (state = JSON.parse(saved) as State);
  } catch {
    // Damaged. Start again below
  }
  return (state = createState());
}

function save(current: State): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
    full = false;
  } catch {
    full = true; // too many photos: from here on it lasts until the page is closed
  }
}

export function resetDemo(): void {
  window.localStorage.removeItem(KEY);
  window.location.assign(`${import.meta.env.BASE_URL}login`);
}

/** Smaller and without the hidden camera details, as media-service does it */
async function shrink(file: Blob): Promise<string> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 900 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}

const links = new Map<string, string>();
/** Browsers do not open data: links in a new tab, but they do open blob: ones */
function link(url: string): string {
  if (!url.startsWith('data:')) return url;
  let blob = links.get(url);
  if (!blob) {
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
    blob = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    links.set(url, blob);
  }
  return blob;
}

const network = axios.getAdapter(['fetch']);

const adapter: AxiosAdapter = async (config) => {
  const url = `${config.baseURL ?? ''}${config.url ?? ''}`;
  // The only requests that leave the browser: address search, through api/geo.mjs
  if (url.startsWith('/geo/')) return network({ ...config, url: '/api/geo', adapter: undefined });

  const respond = (status: number, data: unknown): AxiosResponse => ({ status, data, statusText: '', headers: {}, config });
  let response: AxiosResponse;
  try {
    if (url === STORAGE_URL) {
      const form = config.data as FormData;
      const photo = await shrink(form.get('file') as File);
      const current = load();
      savePhoto(current, String(form.get('key')), photo);
      save(current);
      config.onUploadProgress?.({ loaded: 1, total: 1, bytes: 1, lengthComputable: true });
      return respond(204, '');
    }
    await new Promise((resolve) => setTimeout(resolve, 120)); // long enough to see that something is loading
    const current = load();
    const { status, data } = handle(current, {
      method: config.method ?? 'get',
      path: url.replace(/^\/api\/v1/, ''),
      params: config.params as Record<string, unknown> | undefined,
      body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      token: /^Bearer (.+)$/.exec(String(config.headers.get('Authorization') ?? ''))?.[1],
    });
    save(current);
    // A copy, as from a server
    response = respond(status, JSON.parse(JSON.stringify(data), (_key, value: unknown) => (typeof value === 'string' ? link(value) : value)));
  } catch (error) {
    if (error instanceof ApiError) response = respond(error.status, { error: error.message, code: error.code });
    else if (error instanceof z.ZodError) {
      response = respond(400, { error: 'Validation failed', code: 'VALIDATION_ERROR', details: z.flattenError(error).fieldErrors });
    } else response = respond(url === STORAGE_URL ? 400 : 500, { error: 'The demo could not do this', code: 'DEMO_ERROR' });
  }
  if (response.status < 400) return response;
  throw new AxiosError(`Request failed with status code ${response.status}`, undefined, config, undefined, response);
};

axios.defaults.adapter = adapter; // taken over by every axios.create()
axios.interceptors.request.use((config) => ({ ...config, adapter })); // and for a request that names its own
