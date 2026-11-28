import crypto from 'crypto';

const KEY_B64_DEFAULT = 'NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw==';
const SECRET_BYTES = Buffer.from(Buffer.from(KEY_B64_DEFAULT, 'base64').toString('utf8'), 'base64');

const TOKEN_URL = 'https://apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=4516404531735022304&page=1&perPage=1';
export const MOVIEBOX_API_BASE = 'https://api3.aoneroom.com';

let cachedToken: string | null = null;
let tokenExpiresAt = 0;

function md5(str: string | Buffer): string {
  return crypto.createHash('md5').update(str).digest('hex');
}

function hmacMd5(key: Buffer, data: string): string {
  return crypto.createHmac('md5', key).update(data).digest('base64');
}

function generateXClientToken(timestamp: number): string {
  const ts = timestamp.toString();
  const reversed = ts.split('').reverse().join('');
  return `${ts},${md5(reversed)}`;
}

function buildCanonical(method: string, accept: string, contentType: string, url: string, body: string | null, timestamp: number): string {
  const u = new URL(url);
  const path = u.pathname;
  const params = Array.from(u.searchParams.keys()).sort();
  let query = '';
  if (params.length > 0) {
    query = params.map(k => {
      const vals = u.searchParams.getAll(k);
      return vals.map(v => `${k}=${v}`).join('&');
    }).join('&');
  }
  const canonicalUrl = query ? `${path}?${query}` : path;
  let bodyHash = '';
  let bodyLength = '';
  if (body) {
    const buf = Buffer.from(body, 'utf8');
    bodyHash = md5(buf);
    bodyLength = buf.length.toString();
  }
  return [
    method,
    accept,
    contentType || '',
    bodyLength,
    timestamp.toString(),
    bodyHash
  ].join('\n') + '\n' + canonicalUrl;
}

function generateSignature(method: string, accept: string, contentType: string, url: string, body: string | null, timestamp: number): string {
  const canonical = buildCanonical(method, accept, contentType, url, body, timestamp);
  const sig = hmacMd5(SECRET_BYTES, canonical);
  return `${timestamp}|2|${sig}`;
}

export function getMovieBoxHeaders(method: string, url: string, body: string | null = null, token: string | null = null): Record<string, string> {
  const timestamp = Date.now();
  const accept = 'application/json';
  const contentType = body ? 'application/json; charset=utf-8' : 'application/json';
  const xClientToken = generateXClientToken(timestamp);
  const xTrSignature = generateSignature(method, accept, contentType, url, body, timestamp);

  const headers: Record<string, string> = {
    'Accept': accept,
    'Content-Type': contentType,
    'x-client-token': xClientToken,
    'x-tr-signature': xTrSignature,
    'User-Agent': 'com.community.mbox.in/50020130 (Linux; U; Android 14; en_IN; SM-S918B; Build/UD1A.230803.041; Cronet/145.0.7582.0)',
    'x-client-info': JSON.stringify({
      os: 'android',
      os_version: '14',
      device_id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      install_store: 'official',
      gaid: '1b2212c1-dadf-43c3-a0c8-bd6ce48ae22d',
      brand: 'samsung',
      model: 'SM-S918B',
      system_language: 'en',
      net: 'NETWORK_WIFI',
      region: 'IN',
      timezone: 'Asia/Calcutta',
      sp_code: ''
    }),
    'x-client-status': '0'
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  return headers;
}

export async function getMovieBoxToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiresAt - 60000) {
    return cachedToken;
  }

  const headers = getMovieBoxHeaders('GET', TOKEN_URL);
  const res = await fetch(TOKEN_URL, { headers });
  const xUser = res.headers.get('x-user');
  if (xUser) {
    try {
      const parsed = JSON.parse(xUser);
      cachedToken = parsed.token;
      // JWT expiry
      const parts = parsed.token.split('.');
      if (parts.length > 1) {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
        if (payload.exp) {
          tokenExpiresAt = payload.exp * 1000;
        }
      }
      if (!tokenExpiresAt) {
        tokenExpiresAt = Date.now() + 24 * 3600 * 1000;
      }
      return cachedToken as string;
    } catch {
      // ignore parse error
    }
  }

  throw new Error('[MovieBox] Failed to retrieve anonymous auth token');
}

export interface MovieBoxSubject {
  subjectId: string;
  title: string;
  releaseDate?: string;
  subjectType: number; // 1 = movie, 2 = tv
  hasResource?: boolean;
  season?: number;
}

export async function searchMovieBoxSubjects(name: string): Promise<MovieBoxSubject[]> {
  const token = await getMovieBoxToken();
  const searchUrl = `${MOVIEBOX_API_BASE}/wefeed-mobile-bff/subject-api/search/v2`;
  const body = JSON.stringify({ page: 1, perPage: 20, keyword: name, restrictKid: 1 });
  const headers = getMovieBoxHeaders('POST', searchUrl, body, token);

  const res = await fetch(searchUrl, { method: 'POST', headers, body });
  if (!res.ok) return [];
  const json = await res.json() as { code: number; data?: { results?: { subjects?: MovieBoxSubject[] }[] } };
  if (json.code !== 0 || !json.data?.results) return [];

  const subjects: MovieBoxSubject[] = [];
  for (const group of json.data.results) {
    if (group.subjects) {
      subjects.push(...group.subjects);
    }
  }
  return subjects;
}

export interface MovieBoxStream {
  format: string;
  id: string;
  url: string;
  resolutions: string;
  size?: string;
  duration?: number;
  codecName?: string;
}

export async function getMovieBoxPlayInfo(subjectId: string, se: number = 0, ep: number = 0): Promise<{ streams: MovieBoxStream[]; title?: string | undefined } | null> {
  const token = await getMovieBoxToken();
  const playParams = new URLSearchParams({
    subjectId,
    se: se.toString(),
    ep: ep.toString(),
    streamSignType: '1'
  });
  playParams.set('supportCodecs[hevc]', '1');
  playParams.set('supportCodecs[h264]', '1');

  const playUrl = `${MOVIEBOX_API_BASE}/wefeed-mobile-bff/subject-api/play-info?${playParams.toString()}`;
  const headers = getMovieBoxHeaders('GET', playUrl, null, token);

  const res = await fetch(playUrl, { headers });
  if (!res.ok) return null;
  const json = await res.json() as { code: number; data?: { streams?: MovieBoxStream[]; title?: string } };
  if (json.code !== 0 || !json.data?.streams) return null;

  return {
    streams: json.data.streams,
    title: json.data.title
  };
}
