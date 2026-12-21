/**
 * CineFree — Source Engine (v3)
 * ------------------------------------------------------------------
 * Tầng cào dữ liệu phim đa nguồn, chạy được cả iOS / Android / Web.
 *
 * Vì sao phải viết lại:
 *  - `ophim1.com` đã CHẾT hoàn toàn (mọi endpoint /v1/api trả 404) -> app cũ
 *    coi như mất 1 nguồn, cào API hay fail.
 *  - Mỗi site phim đổi domain liên tục -> phải có REGISTRY ở một chỗ duy nhất
 *    (SOURCE_REGISTRY) + tự động thử nguồn khác khi 1 nguồn chết.
 *  - Nhiều phim có 2 luồng (Vietsub / Lồng tiếng - Thuyết minh) -> phải tách
 *    theo NGÔN NGỮ chứ không phải theo thứ tự server.
 *
 * Nguồn đang hỗ trợ:
 *  - phimapi.com      (JSON OPhim chuẩn)
 *  - motchill10.app   (Hub API riêng: /api/hub/...)
 *  - ophim.gt.tc      (WordPress OPhim theme + cookie challenge __test)
 *  - ghienphimz.lat   (OPhim JSON API hoặc WordPress OPhim theme)
 *  - phim.nguonc.com  (JSON NguonC)
 */

export type SourceId = 'phimapi' | 'motchill' | 'ophim' | 'ghienphimz' | 'nguonc';
export type AudioLang = 'vietsub' | 'dub' | 'other';

export interface SourceDef {
  id: SourceId;
  label: string;
  origin: string;
  kind: 'json' | 'hub' | 'wordpress';
}

/**
 * ⚠️ Khi một domain chết, CHỈ CẦN SỬA Ở ĐÂY (1 chỗ duy nhất).
 */
export const SOURCE_REGISTRY: Record<SourceId, SourceDef> = {
  phimapi: { id: 'phimapi', label: 'PhimAPI', origin: 'https://phimapi.com', kind: 'json' },
  motchill: { id: 'motchill', label: 'Motchill', origin: 'https://motchill10.app', kind: 'hub' },
  ophim: { id: 'ophim', label: 'OPhim', origin: 'https://ophim.gt.tc', kind: 'wordpress' },
  ghienphimz: { id: 'ghienphimz', label: 'GhienPhimz', origin: 'https://ghienphimz.lat', kind: 'wordpress' },
  nguonc: { id: 'nguonc', label: 'NguonC', origin: 'https://phim.nguonc.com', kind: 'json' },
};

/** Thứ tự ưu tiên khi cào. Nguồn đứng trước nhanh + ổn định hơn. */
export const SOURCE_PRIORITY: SourceId[] = ['phimapi', 'motchill', 'ophim', 'ghienphimz', 'nguonc'];

export const USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export interface Episode {
  label: string;
  m3u8: string;
  embed: string;
  serverName: string;
  lang: AudioLang;
  /** Trang xem của nguồn (dùng để bóc m3u8 khi cần - lazy resolve) */
  watchUrl?: string;
  index: number;
}

export interface DetailResult {
  source: SourceId;
  slug: string;
  title: string;
  originName?: string;
  image: string;
  banner?: string;
  year: string;
  duration?: string;
  rating?: string;
  description?: string;
  director?: string;
  cast?: string;
  country?: string;
  category?: string;
  trailerUrl?: string;
  episodes: Episode[];
  /** id thô của nguồn (motchill cần raw_movie_id) */
  rawId?: string;
}

export interface SearchItem {
  slug: string;
  title: string;
  image: string;
  year: string;
  source: SourceId;
  rawId?: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function normText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface HttpResult {
  ok: boolean;
  status: number;
  text: string;
}

const cookieJar = new Map<string, string>();

async function httpGet(
  url: string,
  opts: { timeout?: number; headers?: Record<string, string>; cookie?: string } = {},
): Promise<HttpResult> {
  const timeout = opts.timeout ?? 10000;
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, text/html, */*',
    'User-Agent': USER_AGENT,
    ...(opts.headers || {}),
  };
  if (opts.cookie) headers.Cookie = opts.cookie;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    } as any);
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch {
    return { ok: false, status: 0, text: '' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function httpJson<T = any>(url: string, opts: { timeout?: number; cookie?: string } = {}): Promise<T | null> {
  const res = await httpGet(url, opts);
  if (!res.ok || !res.text) return null;
  const head = res.text.trimStart().slice(0, 1);
  if (head !== '{' && head !== '[') return null;
  try {
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
}

function detectLang(serverName: string): AudioLang {
  const s = normText(serverName);
  if (/long\s*tieng|l\.?tieng|thuyet\s*minh|tm\b|lồng/.test(s)) return 'dub';
  if (/viet\s*sub|sub|phu\s*de/.test(s)) return 'vietsub';
  return 'other';
}

/** Chia danh sách tập thành 2 luồng Vietsub / Lồng tiếng để hiển thị tab. */
export function groupEpisodesByLang(episodes: Episode[]): { vietsub: Episode[]; dub: Episode[] } {
  const vietsub: Episode[] = [];
  const dub: Episode[] = [];
  const others: Episode[] = [];
  episodes.forEach((ep) => {
    if (ep.lang === 'dub') dub.push(ep);
    else if (ep.lang === 'vietsub') vietsub.push(ep);
    else others.push(ep);
  });
  // Không có server nào gắn nhãn -> coi như Vietsub (mặc định của phim Việt/Âu/Mỹ)
  if (vietsub.length === 0) vietsub.push(...others);
  else if (others.length > 0 && dub.length === 0) dub.push(...others);
  return { vietsub, dub };
}

/* ------------------------------------------------------------------ */
/* AES-128-CBC decrypt (giải cookie challenge __test của site WordPress) */
/* ------------------------------------------------------------------ */

function buildAesTables() {
  const gmul = (a: number, b: number) => {
    let p = 0;
    for (let i = 0; i < 8; i++) {
      if (b & 1) p ^= a;
      const hi = a & 0x80;
      a = (a << 1) & 0xff;
      if (hi) a ^= 0x1b;
      b >>= 1;
    }
    return p & 0xff;
  };
  const rotl8 = (x: number, n: number) => ((x << n) | (x >> (8 - n))) & 0xff;
  const inv = new Uint8Array(256);
  for (let a = 1; a < 256; a++) {
    for (let b = 1; b < 256; b++) {
      if (gmul(a, b) === 1) {
        inv[a] = b;
        break;
      }
    }
  }
  const sbox = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const x = inv[i];
    sbox[i] = (x ^ rotl8(x, 1) ^ rotl8(x, 2) ^ rotl8(x, 3) ^ rotl8(x, 4) ^ 0x63) & 0xff;
  }
  const invSbox = new Uint8Array(256);
  for (let i = 0; i < 256; i++) invSbox[sbox[i]] = i;
  return { sbox, invSbox, gmul };
}

const AES = buildAesTables();

function expandKey(key: Uint8Array): Uint8Array {
  const Nk = key.length / 4;
  const Nr = Nk + 6;
  const w = new Uint8Array(16 * (Nr + 1));
  w.set(key.subarray(0, 16));
  let rcon = 1;
  for (let i = Nk; i < 4 * (Nr + 1); i++) {
    let t = [w[(i - 1) * 4], w[(i - 1) * 4 + 1], w[(i - 1) * 4 + 2], w[(i - 1) * 4 + 3]];
    if (i % Nk === 0) {
      t = [t[1], t[2], t[3], t[0]].map((b) => AES.sbox[b]);
      t[0] ^= rcon;
      rcon = AES.gmul(rcon, 2);
    }
    for (let j = 0; j < 4; j++) w[i * 4 + j] = w[(i - Nk) * 4 + j] ^ t[j];
  }
  return w;
}

function decryptBlock(block: Uint8Array, w: Uint8Array): Uint8Array {
  const Nr = w.length / 16 - 1;
  const s = new Uint8Array(block);
  const addRoundKey = (round: number) => {
    for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
  };
  const invShiftRows = () => {
    const t = new Uint8Array(s);
    for (let r = 1; r < 4; r++) for (let c = 0; c < 4; c++) s[r + 4 * c] = t[r + 4 * ((c - r + 4) % 4)];
  };
  const invSubBytes = () => {
    for (let i = 0; i < 16; i++) s[i] = AES.invSbox[s[i]];
  };
  const invMixColumns = () => {
    for (let c = 0; c < 4; c++) {
      const i = c * 4;
      const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
      s[i] = AES.gmul(a0, 14) ^ AES.gmul(a1, 11) ^ AES.gmul(a2, 13) ^ AES.gmul(a3, 9);
      s[i + 1] = AES.gmul(a0, 9) ^ AES.gmul(a1, 14) ^ AES.gmul(a2, 11) ^ AES.gmul(a3, 13);
      s[i + 2] = AES.gmul(a0, 13) ^ AES.gmul(a1, 9) ^ AES.gmul(a2, 14) ^ AES.gmul(a3, 11);
      s[i + 3] = AES.gmul(a0, 11) ^ AES.gmul(a1, 13) ^ AES.gmul(a2, 9) ^ AES.gmul(a3, 14);
    }
  };

  addRoundKey(Nr);
  for (let round = Nr - 1; round >= 1; round--) {
    invShiftRows();
    invSubBytes();
    addRoundKey(round);
    invMixColumns();
  }
  invShiftRows();
  invSubBytes();
  addRoundKey(0);
  return s;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

/** Giải mã AES-128-CBC (không padding) -> hex, đúng như slowAES.decrypt(c, 2, a, b). */
export function aesCbcDecryptHex(cipherHex: string, keyHex: string, ivHex: string): string {
  const key = hexToBytes(keyHex.slice(0, 32));
  const iv = hexToBytes(ivHex.slice(0, 32));
  const data = hexToBytes(cipherHex);
  const w = expandKey(key);
  const out = new Uint8Array(data.length);
  let prev = iv;
  for (let off = 0; off < data.length; off += 16) {
    const block = data.subarray(off, off + 16);
    const dec = decryptBlock(block, w);
    for (let i = 0; i < 16; i++) out[off + i] = dec[i] ^ prev[i];
    prev = block;
  }
  return bytesToHex(out);
}

/** Vượt challenge cookie __test (site dùng aes.js). Trả về chuỗi Cookie để gửi kèm. */
async function ensureChallengeCookie(origin: string): Promise<string> {
  const cached = cookieJar.get(origin);
  if (cached !== undefined) return cached;
  const res = await httpGet(origin + '/', { timeout: 14000 });
  const m = res.text.match(
    /toNumbers\("([0-9a-fA-F]{16,})"\),b=toNumbers\("([0-9a-fA-F]{16,})"\),c=toNumbers\("([0-9a-fA-F]{16,})"\)/,
  );
  if (!m) {
    cookieJar.set(origin, '');
    return '';
  }
  const val = aesCbcDecryptHex(m[3], m[1], m[2]);
  const cookie = `__test=${val}`;
  cookieJar.set(origin, cookie);
  return cookie;
}

/** Reset toàn bộ cookie đã lưu (dùng khi nguồn trả 403/404 bất thường). */
export function resetSourceCookies() {
  cookieJar.clear();
}

/* ------------------------------------------------------------------ */
/* Adapter: OPhim JSON API (phimapi.com, và mọi site dùng CMS OPhim)   */
/* ------------------------------------------------------------------ */

export function mapOphimEpisodes(rawEpisodes: any[]): Episode[] {
  const out: Episode[] = [];
  (rawEpisodes || []).forEach((server: any) => {
    const serverName = String(server?.server_name || server?.serverName || 'Server 1');
    const lang = detectLang(serverName);
    const list = server?.server_data || server?.items || [];
    list.forEach((ep: any, i: number) => {
      const m3u8 = ep?.link_m3u8 || ep?.m3u8 || ep?.linkM3u8 || '';
      const embed = ep?.link_embed || ep?.embed || ep?.embed_url || '';
      if (!m3u8 && !embed) return;
      out.push({
        label: String(ep?.name || `Tập ${i + 1}`),
        m3u8,
        embed,
        serverName,
        lang,
        index: out.length,
      });
    });
  });
  return out;
}

async function phimapiSearch(query: string): Promise<SearchItem[]> {
  const o = SOURCE_REGISTRY.phimapi.origin;
  const data = await httpJson<any>(`${o}/v1/api/tim-kiem?keyword=${encodeURIComponent(query)}&limit=24`);
  const items: any[] = data?.data?.items || data?.items || [];
  return items.map((it: any) => {
    let poster = it?.poster_url || it?.thumb_url || '';
    if (poster && !poster.startsWith('http')) poster = `https://phimimg.com/${poster.replace(/^\/+/, '')}`;
    return {
      slug: String(it?.slug || ''),
      title: String(it?.name || ''),
      image: poster,
      year: String(it?.year || ''),
      source: 'phimapi' as SourceId,
    };
  }).filter((x) => x.slug);
}

async function phimapiDetail(slug: string): Promise<DetailResult | null> {
  const o = SOURCE_REGISTRY.phimapi.origin;
  const data = await httpJson<any>(`${o}/phim/${encodeURIComponent(slug)}?_t=${Date.now()}`);
  const movie = data?.movie || data?.data?.item;
  if (!movie) return null;
  const rawEps = data?.episodes || data?.data?.item?.episodes || [];
  const episodes = mapOphimEpisodes(rawEps);
  const toArr = (v: any) =>
    Array.isArray(v) ? v.map((x: any) => (typeof x === 'string' ? x : x?.name)).filter(Boolean).join(', ') : String(v || '');
  return {
    source: 'phimapi',
    slug,
    title: String(movie?.name || slug),
    originName: String(movie?.origin_name || ''),
    image: normalizeOphimImage(movie?.poster_url || movie?.thumb_url || ''),
    banner: normalizeOphimImage(movie?.thumb_url || movie?.poster_url || ''),
    year: String(movie?.year || ''),
    duration: movie?.time || '',
    rating: movie?.tmdb?.vote_average ? Number(movie.tmdb.vote_average).toFixed(1) : '',
    description: stripHtml(movie?.content || movie?.description || ''),
    director: toArr(movie?.director),
    cast: toArr(movie?.actor),
    country: toArr(movie?.country),
    category: toArr(movie?.category),
    trailerUrl: movie?.trailer_url || '',
    episodes,
  };
}

function normalizeOphimImage(url: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return `https://phimimg.com/${String(url).replace(/^\/+/, '')}`;
}

function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<[^>]*>?/gm, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ */
/* Adapter: NguonC                                                    */
/* ------------------------------------------------------------------ */

async function nguoncSearch(query: string): Promise<SearchItem[]> {
  const o = SOURCE_REGISTRY.nguonc.origin;
  const data = await httpJson<any>(`${o}/api/films/search?keyword=${encodeURIComponent(query)}`);
  const items: any[] = data?.items || [];
  return items
    .map((it: any) => ({
      slug: String(it?.slug || ''),
      title: String(it?.name || ''),
      image: String(it?.poster_url || it?.thumb_url || ''),
      year: String(it?.year || ''),
      source: 'nguonc' as SourceId,
    }))
    .filter((x) => x.slug);
}

async function nguoncDetail(slug: string): Promise<DetailResult | null> {
  const o = SOURCE_REGISTRY.nguonc.origin;
  const data = await httpJson<any>(`${o}/api/film/${encodeURIComponent(slug)}`);
  const movie = data?.movie;
  if (!movie) return null;
  const episodes: Episode[] = [];
  (data?.episodes || []).forEach((server: any) => {
    const serverName = String(server?.server_name || 'Server 1');
    const lang = detectLang(serverName);
    (server?.items || []).forEach((ep: any, i: number) => {
      const m3u8 = ep?.m3u8 || ep?.link_m3u8 || '';
      const embed = ep?.embed || ep?.link_embed || '';
      if (!m3u8 && !embed) return;
      episodes.push({
        label: String(ep?.name || `Tập ${i + 1}`),
        m3u8,
        embed,
        serverName,
        lang,
        index: episodes.length,
      });
    });
  });
  return {
    source: 'nguonc',
    slug,
    title: String(movie?.name || slug),
    originName: String(movie?.original_name || ''),
    image: String(movie?.poster_url || movie?.thumb_url || ''),
    banner: String(movie?.thumb_url || ''),
    year: String(movie?.year || ''),
    duration: movie?.duration || '',
    rating: movie?.rating ? String(movie.rating) : '',
    description: stripHtml(movie?.description || ''),
    director: String(movie?.director || ''),
    cast: String(movie?.casts || ''),
    country: String(movie?.country || ''),
    category: String(movie?.category || ''),
    episodes,
  };
}

/* ------------------------------------------------------------------ */
/* Adapter: Motchill (Hub API)                                        */
/* ------------------------------------------------------------------ */

async function motchillSearch(query: string): Promise<SearchItem[]> {
  const o = SOURCE_REGISTRY.motchill.origin;
  const data = await httpJson<any>(`${o}/api/hub/search?q=${encodeURIComponent(query)}`);
  const items: any[] = data?.items || [];
  return items
    .filter((it: any) => it?.item_type === 'movie' || it?.slug)
    .map((it: any) => ({
      slug: String(it?.slug || ''),
      title: String(it?.title || ''),
      image: String(it?.poster_url || it?.thumb_url || ''),
      year: String(it?.year || ''),
      source: 'motchill' as SourceId,
      rawId: it?.id ? String(it.id) : undefined,
    }))
    .filter((x) => x.slug);
}

async function motchillDetail(slug: string): Promise<DetailResult | null> {
  const o = SOURCE_REGISTRY.motchill.origin;
  const movie = await httpJson<any>(`${o}/api/hub/movies/${encodeURIComponent(slug)}`);
  if (!movie) return null;
  const rawId = movie?.raw_movie_id ? String(movie.raw_movie_id) : '';
  let episodes: Episode[] = [];
  if (rawId) {
    const eps = await httpJson<any[]>(`${o}/api/hub/movies/${rawId}/episodes`);
    if (Array.isArray(eps)) {
      eps.forEach((ep: any) => {
        const label = String(ep?.episode_label || ep?.slug || 'Tập');
        (ep?.sources || []).forEach((src: any) => {
          const lang = detectLang(String(src?.language_name || ''));
          const embed = String(src?.embed_url || '');
          const stream = String(src?.play_url || src?.m3u8 || '');
          if (!embed && !stream) return;
          episodes.push({
            label,
            m3u8: stream,
            embed,
            serverName: String(src?.language_name || 'Motchill'),
            lang,
            index: episodes.length,
          });
        });
      });
    }
  }
  return {
    source: 'motchill',
    slug,
    title: String(movie?.title || slug),
    originName: String(movie?.origin_name || ''),
    image: String(movie?.poster_url || movie?.thumb_url || ''),
    banner: String(movie?.backdrop_url || movie?.thumb_url || ''),
    year: String(movie?.year || ''),
    duration: String(movie?.duration || ''),
    rating: movie?.vote_average ? Number(movie.vote_average).toFixed(1) : '',
    description: stripHtml(movie?.description || ''),
    director: (movie?.directors || []).map((d: any) => d?.name).filter(Boolean).join(', '),
    cast: (movie?.actors || []).slice(0, 8).map((a: any) => a?.name).filter(Boolean).join(', '),
    country: (movie?.countries || []).map((c: any) => c?.name).filter(Boolean).join(', '),
    category: (movie?.genres || []).map((g: any) => g?.name).filter(Boolean).join(', '),
    trailerUrl: String(movie?.trailer_url || ''),
    episodes,
    rawId,
  };
}

/* ------------------------------------------------------------------ */
/* Adapter: WordPress OPhim theme (ophim.gt.tc, ghienphimz.lat)       */
/* ------------------------------------------------------------------ */

function parseWpSearch(html: string): SearchItem[] {
  const out: SearchItem[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b[^>]*href="([^"]+)"[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html))) {
    const href = m[1];
    const slugMatch = href.match(/\/(?:movie|phim)\/([A-Za-z0-9\-_]+)\/?$/);
    if (!slugMatch) continue;
    const slug = slugMatch[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const tag = m[0];
    const titleAttr = tag.match(/title="([^"]*)"/i);
    const window = html.slice(m.index, m.index + 900);
    const poster = window.match(/data-src="([^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
    const yearAttr = window.match(/\((\d{4})\)/);
    out.push({
      slug,
      title: stripHtml((titleAttr ? titleAttr[1] : slug.replace(/-/g, ' ')).replace(/^(Xem phim|Xem)\s+/i, '')),
      image: poster ? poster[1] : '',
      year: yearAttr ? yearAttr[1] : '',
      source: 'ophim',
    });
  }
  return out;
}

function parseWpDetail(html: string, origin: string, slug: string, sourceId: SourceId): DetailResult | null {
  const titleMatch =
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
  let title = titleMatch ? stripHtml(titleMatch[1]) : slug.replace(/-/g, ' ');
  title = title.replace(/^(Xem phim|Xem)\s+/i, '').replace(/\s*[-|]\s*(OPHIM|GhienPhimz).*$/i, '').trim();

  const desc = html.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i);
  const ogImage = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
  const poster = html.match(/data-src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
  const yearMatch = html.match(/\((\d{4})\)/) || html.match(/Năm[^>]*>?\s*(\d{4})/);
  const trailer = html.match(/href="(https?:\/\/(?:www\.)?youtube\.com\/embed\/[^"]+)"/i);

  // Tập phim: /xem-phim/{slug}/{tap}-sv-{n}
  const episodes: Episode[] = [];
  const seen = new Set<string>();
  const epRe = new RegExp(`href="([^"]*\\/xem-phim\\/([^"/]+)\\/([^"/]+))"`, 'gi');
  let em: RegExpExecArray | null;
  while ((em = epRe.exec(html))) {
    const path = em[1];
    const tapRaw = em[3];
    if (seen.has(path)) continue;
    seen.add(path);
    const svMatch = tapRaw.match(/^(.*?)-sv-(\d+)$/i);
    const tapSlug = svMatch ? svMatch[1] : tapRaw;
    const svIndex = svMatch ? parseInt(svMatch[2], 10) : 0;
    const label = /full/i.test(tapSlug) ? 'Full' : tapSlug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const serverName = svMatch ? `Server ${svIndex + 1}` : 'Server 1';
    episodes.push({
      label,
      m3u8: '',
      embed: '',
      serverName,
      lang: svIndex === 0 ? 'vietsub' : 'other',
      watchUrl: path.startsWith('http') ? path : `${origin}${path.startsWith('/') ? '' : '/'}${path}`,
      index: episodes.length,
    });
  }

  if (episodes.length === 0) return null;

  return {
    source: sourceId,
    slug,
    title: title || slug,
    originName: '',
    image: ogImage ? ogImage[1] : poster ? poster[1] : '',
    banner: poster ? poster[1] : '',
    year: yearMatch ? yearMatch[1] : '',
    duration: '',
    rating: '',
    description: desc ? stripHtml(desc[1]) : '',
    director: '',
    cast: '',
    trailerUrl: trailer ? trailer[1] : '',
    episodes,
  };
}

async function wordpressSearch(def: SourceDef, query: string): Promise<SearchItem[]> {
  const cookie = await ensureChallengeCookie(def.origin);
  const res = await httpGet(`${def.origin}/?s=${encodeURIComponent(query)}`, { cookie, timeout: 14000 });
  if (!res.ok || !res.text) return [];
  return parseWpSearch(res.text).map((it) => ({ ...it, source: def.id }));
}

async function wordpressDetail(def: SourceDef, slug: string): Promise<DetailResult | null> {
  const cookie = await ensureChallengeCookie(def.origin);
  const candidates = [`${def.origin}/movie/${encodeURIComponent(slug)}/`, `${def.origin}/phim/${encodeURIComponent(slug)}/`];
  for (const url of candidates) {
    const res = await httpGet(url, { cookie, timeout: 14000 });
    if (!res.ok || !res.text) continue;
    const parsed = parseWpDetail(res.text, def.origin, slug, def.id);
    if (parsed) return parsed;
  }
  return null;
}

/** Bóc m3u8 / embed từ trang xem phim của site WordPress. */
async function resolveWpWatchPage(def: SourceDef, watchUrl: string): Promise<{ stream: string; embed: string }> {
  const cookie = await ensureChallengeCookie(def.origin);
  const res = await httpGet(watchUrl, { cookie, timeout: 16000 });
  if (!res.ok || !res.text) return { stream: '', embed: '' };
  const m3u8 = res.text.match(/https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/i);
  const iframe = res.text.match(/<iframe[^>]+src="(https?:\/\/[^"]+)"/i);
  return { stream: m3u8 ? m3u8[0] : '', embed: iframe ? iframe[1] : watchUrl };
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export async function searchSource(source: SourceId, query: string): Promise<SearchItem[]> {
  const def = SOURCE_REGISTRY[source];
  if (!def || !query.trim()) return [];
  try {
    if (source === 'phimapi') return await phimapiSearch(query);
    if (source === 'motchill') return await motchillSearch(query);
    if (source === 'nguonc') return await nguoncSearch(query);
    return await wordpressSearch(def, query);
  } catch {
    return [];
  }
}

export async function getDetailFromSource(source: SourceId, slug: string): Promise<DetailResult | null> {
  const def = SOURCE_REGISTRY[source];
  if (!def || !slug) return null;
  try {
    if (source === 'phimapi') return await phimapiDetail(slug);
    if (source === 'motchill') return await motchillDetail(slug);
    if (source === 'nguonc') return await nguoncDetail(slug);
    return await wordpressDetail(def, slug);
  } catch {
    return null;
  }
}

/**
 * Tìm phim trên tất cả nguồn (song song, có giới hạn thời gian).
 * Trả về danh sách đã gộp trùng theo tên.
 */
export async function searchAllSources(
  query: string,
  opts: { timeout?: number; sources?: SourceId[] } = {},
): Promise<SearchItem[]> {
  const sources = opts.sources || SOURCE_PRIORITY;
  const timeout = opts.timeout ?? 12000;
  const tasks = sources.map((s) =>
    Promise.race([
      searchSource(s, query),
      sleep(timeout).then(() => [] as SearchItem[]),
    ]).catch(() => [] as SearchItem[]),
  );
  const settled = await Promise.all(tasks);
  const merged: SearchItem[] = [];
  const seen = new Set<string>();
  settled.flat().forEach((item) => {
    const key = normText(item.title);
    if (!key || seen.has(key)) return;
    seen.add(key);
    merged.push(item);
  });
  // Ưu tiên nguồn đứng trước trong SOURCE_PRIORITY
  merged.sort((a, b) => SOURCE_PRIORITY.indexOf(a.source) - SOURCE_PRIORITY.indexOf(b.source));
  return merged;
}

/**
 * Lấy chi tiết phim "thông minh": thử theo slug trên nguồn gốc trước,
 * nếu fail thì tìm theo TÊN trên toàn bộ nguồn. Đây là hàm thay thế cho
 * logic cũ chỉ gọi mỗi phimapi.com/ophim1.com (đã chết).
 */
export async function getMovieDetailSmart(input: {
  slug?: string;
  title?: string;
  year?: string;
  source?: SourceId;
  preferredSources?: SourceId[];
}): Promise<DetailResult | null> {
  const { slug, title, year } = input;
  const preferred = input.preferredSources || SOURCE_PRIORITY;
  const order = input.source ? [input.source, ...preferred.filter((s) => s !== input.source)] : preferred;

  // 1) Thử slug trực tiếp trên từng nguồn
  if (slug) {
    for (const s of order) {
      const d = await getDetailFromSource(s, slug);
      if (d && d.episodes.length > 0) return d;
    }
  }

  // 2) Tìm theo tên rồi lấy chi tiết của kết quả khớp nhất
  if (title) {
    const query = String(title).replace(/\(.*?\)/g, '').split(':')[0].trim();
    for (const s of order) {
      const items = await searchSource(s, query);
      if (items.length === 0) continue;
      const exact = pickBestMatch(items, query, year);
      if (!exact) continue;
      const d = await getDetailFromSource(s, exact.slug);
      if (d && d.episodes.length > 0) return d;
    }
  }
  return null;
}

/**
 * Chọn kết quả khớp CHẶT: chỉ nhận khi tên trùng khớp thật, tránh phát nhầm phim.
 * (Lỗi cũ: "Mưa Đỏ" bị khớp sang phim khác vì lấy items[0] khi không tìm thấy.)
 */
function pickBestMatch(items: SearchItem[], query: string, hintYear?: string): SearchItem | null {
  const q = normText(query);
  if (!q) return null;
  let best: SearchItem | null = null;
  let bestScore = 0;

  for (const it of items) {
    const t = normText(it.title);
    if (!t) continue;
    const ratio = Math.min(q.length, t.length) / Math.max(q.length, t.length);
    // Tên quá ngắn (<= 4 ký tự) phải trùng khít, tránh "Mai" khớp "Mai Cồ"
    const shortQuery = q.length <= 4;
    let score = 0;
    if (t === q) score = 100;
    else if (!shortQuery && ` ${t} `.includes(` ${q} `) && ratio >= 0.6) score = 80;
    else if (ratio >= 0.8 && (t.startsWith(q + ' ') || t.endsWith(' ' + q))) score = 70;
    else if (!shortQuery && t.length >= 4 && q.startsWith(t + ' ') && ratio >= 0.5) score = 50;

    // Năm sản xuất lệch nhau thì trừ điểm (tránh nhầm bản remake)
    if (score > 0 && hintYear && it.year && it.year !== hintYear) score -= 15;

    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return bestScore >= 50 ? best : null;
}

/**
 * Lấy link phát thật của 1 tập. Với nguồn WordPress (ophim.gt.tc / ghienphimz)
 * m3u8 chỉ có trong trang xem nên phải bóc khi bấm phát.
 */
export async function resolveEpisodePlay(
  detail: DetailResult,
  episode: Episode,
): Promise<{ stream: string; embed: string }> {
  if (episode?.m3u8 || episode?.embed) {
    return { stream: episode.m3u8 || '', embed: episode.embed || '' };
  }
  const def = SOURCE_REGISTRY[detail.source];
  if (def?.kind === 'wordpress' && episode?.watchUrl) {
    const resolved = await resolveWpWatchPage(def, episode.watchUrl);
    return { stream: resolved.stream || '', embed: resolved.embed || '' };
  }
  return { stream: '', embed: '' };
}

/** Kiểm tra nhanh nguồn nào còn sống. */
export async function checkSourceHealth(): Promise<Array<{ source: SourceId; label: string; ok: boolean; ms: number }>> {
  const probe: Record<SourceId, string> = {
    phimapi: `${SOURCE_REGISTRY.phimapi.origin}/v1/api/tim-kiem?keyword=mai&limit=1`,
    motchill: `${SOURCE_REGISTRY.motchill.origin}/api/hub/search?q=mai`,
    ophim: `${SOURCE_REGISTRY.ophim.origin}/`,
    ghienphimz: `${SOURCE_REGISTRY.ghienphimz.origin}/`,
    nguonc: `${SOURCE_REGISTRY.nguonc.origin}/api/films/search?keyword=mai`,
  };
  return Promise.all(
    SOURCE_PRIORITY.map(async (source) => {
      const t0 = Date.now();
      const res = await httpGet(probe[source], { timeout: 8000 });
      return {
        source,
        label: SOURCE_REGISTRY[source].label,
        ok: res.ok && res.text.length > 0,
        ms: Date.now() - t0,
      };
    }),
  );
}
