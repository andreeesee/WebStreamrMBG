import * as cheerio from 'cheerio';
import { ContentType } from 'stremio-addon-sdk';
import { Context, CountryCode, Meta } from '../types';
import { DEAD_HUBCLOUD_HOSTS, Fetcher, findCountryCodes, getImdbId, getTmdbId, getTmdbNameAndYear, HUB_HOST_PATTERN, Id, ImdbId } from '../utils';
import { resolveRedirectUrl } from './hd-hub-helper';
import { Source, SourceResult } from './Source';

interface CdnHostResponse {
  h?: string;
  c?: string;
  t?: number;
}

interface SearchResponsePartial {
  hits: {
    document: {
      imdb_id: string;
      permalink: string;
      post_title: string;
    };
  }[];
}

const CDN_HOST_URLS = [
  'https://h4.suncdn.org/host/',
  'https://ml.theapii.org/host/',
  'https://points.topapii.com/host/',
  'https://dns.pingora.fyi/v2/host',
];
const CDN_HOST_TTL = 4 * 60 * 60 * 1000;

let cdnDiscoveredUrl: string | null = null;
let cdnDiscoveryTs = 0;

export function resetCdnCache(): void {
  cdnDiscoveredUrl = null;
  cdnDiscoveryTs = 0;
}

const EXCLUDED_HREF_PATTERNS = ['gadgetsweb', '4khdhub', 'linksly', 'shareus', 'dood', 'desiupload', 'megaup', 'filepress', 'mediashore', 'ninjastream', 'hubstream'];

/** Canonical identity key for a hub URL — strips ephemeral query params for HubCloud, keeps full href otherwise. */
const getCanonicalKey = (url: URL): string => {
  if (/hubcloud/.test(url.hostname)) {
    const u = new URL(url);
    u.search = '';
    return u.href;
  }
  return url.href;
};

/** Deduplicate SourceResults by canonical URL. */
const deduplicateSourceResults = (results: SourceResult[]): SourceResult[] => {
  const seen = new Set<string>();
  return results.filter((r) => {
    const key = getCanonicalKey(r.url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export class HDHub4u extends Source {
  public readonly id = 'hdhub4u';

  public readonly label = 'HDHub4u';

  public readonly contentTypes: ContentType[] = ['movie', 'series'];

  public readonly countryCodes: CountryCode[] = [CountryCode.multi, CountryCode.gu, CountryCode.hi, CountryCode.ml, CountryCode.pa, CountryCode.ta, CountryCode.te];

  public readonly baseUrl = 'https://new17.hdhub4u.cl';

  protected override readonly domainKey = 'hdhub';

  private readonly FALLBACK_CANDIDATES = [
    'https://new17.hdhub4u.cl',
    'https://new1.hdhub4u.cl',
    'https://new2.hdhub4u.cl',
    'https://new3.hdhub4u.fo',
    'https://new1.hdhub4u.limo',
    'https://new1.hdhub4u.fo',
    'https://new2.hdhub4u.fo',
    'https://new4.hdhub4u.fo',
    'https://new5.hdhub4u.fo',
  ];

  private readonly searchUrl = 'https://search.pingora.fyi/collections/post/documents/search';

  private readonly fetcher: Fetcher;

  public constructor(fetcher: Fetcher) {
    super();

    this.fetcher = fetcher;
  }

  public async handleInternal(ctx: Context, _type: string, id: Id): Promise<SourceResult[]> {
    const imdbId = await getImdbId(ctx, this.fetcher, id);

    const pageUrls = await this.fetchPageUrls(ctx, imdbId);

    return deduplicateSourceResults(
      (await Promise.all(
        pageUrls.map(async (pageUrl) => {
          return await this.handlePage(ctx, pageUrl, imdbId);
        }),
      )).flat(),
    );
  };

  private readonly handlePage = async (ctx: Context, pageUrl: URL, imdbId: ImdbId): Promise<SourceResult[]> => {
    const html = await this.fetcher.text(ctx, pageUrl);

    const $ = cheerio.load(html);

    const meta = {
      countryCodes: [CountryCode.multi, ...findCountryCodes($('div:contains("Language"):not(:has(div)):first').text())],
    };

    if (!imdbId.episode) {
      return [
        ...this.extractHubDriveUrlResults(html, meta),
        ...(await Promise.all(
          $('a[href*="gadgetsweb"]').map((_i, el) => this.handleHubLinks(ctx, new URL($(el).attr('href') as string), pageUrl, meta)),
        )).flat(),
      ];
    }

    const ep = imdbId.episode;
    const epPadded = String(ep).padStart(2, '0');
    const episodeSelector = [
      `h4:contains("EPiSODE ${ep}")`,
      `h4:contains("E${epPadded} ")`,
      `h4:contains("E${ep} ")`,
      `h4:contains("EPiSODE ${epPadded}")`,
      `h4:contains("Episode ${ep}")`,
      `h4:contains("Episode ${epPadded}")`,
      `h2:contains("EPiSODE ${ep}")`,
      `h2:contains("EPiSODE ${epPadded}")`,
      `h2:contains("Episode ${ep}")`,
      `h2:contains("Episode ${epPadded}")`,
    ].join(', ');

    const heading = $(episodeSelector).first();
    const headingAndAfterHtml = $.html(heading)
      + heading.nextUntil('hr').map((_i, el) => $.html(el)).get().join('');

    return [
      ...this.extractHubDriveUrlResults(headingAndAfterHtml, meta),
    ];
  };

  private readonly handleHubLinks = async (ctx: Context, redirectUrl: URL, refererUrl: URL, meta: Meta): Promise<SourceResult[]> => {
    let resolvedUrl: URL;
    try {
      resolvedUrl = await resolveRedirectUrl(ctx, this.fetcher, redirectUrl);
    } catch {
      return [];
    }

    if (!resolvedUrl) {
      return [];
    }

    if (HUB_HOST_PATTERN.test(resolvedUrl.hostname)) {
      if (!DEAD_HUBCLOUD_HOSTS.has(resolvedUrl.hostname)) {
        return [{ url: resolvedUrl, meta: { ...meta, referer: refererUrl.href } }];
      }
      return [];
    }

    const hubLinksHtml = await this.fetcher.text(ctx, resolvedUrl, { headers: { Referer: refererUrl.href } });

    return [
      ...this.extractHubDriveUrlResults(hubLinksHtml, { ...meta, referer: resolvedUrl.href }),
    ];
  };

  private readonly extractHubDriveUrlResults = (html: string, meta: Meta): SourceResult[] => {
    const $ = cheerio.load(html);
    const allLinks = $('a').filter((_i, el) => {
      const href = ($(el).attr('href') ?? '').toLowerCase();
      if (!href) return false;
      if (EXCLUDED_HREF_PATTERNS.some(p => href.includes(p))) return false;
      return HUB_HOST_PATTERN.test(href);
    });
    const filteredLinks = allLinks.not(':contains("⚡")');

    return filteredLinks
      .map((_i, el) => {
        try {
          const url = new URL($(el).attr('href') as string);
          if (DEAD_HUBCLOUD_HOSTS.has(url.hostname)) return null;
          return { url, meta };
        } catch {
          return null;
        }
      })
      .toArray()
      .filter((r): r is SourceResult => r !== null);
  };

  private readonly fetchPageUrls = async (ctx: Context, imdbId: ImdbId): Promise<URL[]> => {
    const baseUrl = await this.getBaseUrl(ctx);

    const results = await this.fetchPageUrlsFromSearch(ctx, imdbId, baseUrl);
    if (results.length > 0) {
      return results;
    }

    return this.fetchPageUrlsFromSiteSearch(ctx, imdbId, baseUrl);
  };

  private readonly fetchPageUrlsFromSearch = async (ctx: Context, imdbId: ImdbId, baseUrl: URL): Promise<URL[]> => {
    try {
      const searchUrl = new URL(this.searchUrl);
      searchUrl.searchParams.set('q', imdbId.id);
      searchUrl.searchParams.set('query_by', 'post_title,category,stars,director,imdb_id');
      searchUrl.searchParams.set('query_by_weights', '4,2,2,2,4');
      searchUrl.searchParams.set('sort_by', 'sort_by_date:desc');
      searchUrl.searchParams.set('limit', '15');
      searchUrl.searchParams.set('highlight_fields', 'none');
      searchUrl.searchParams.set('use_cache', 'true');

      const searchResponse = await this.fetcher.json(ctx, searchUrl, { headers: { Referer: baseUrl.href } }) as SearchResponsePartial;

      let hits = searchResponse.hits?.filter(hit =>
        hit.document.imdb_id === imdbId.id
        && (
          !imdbId.season
          || hit.document.post_title.includes(`Season ${imdbId.season}`)
          || hit.document.post_title.includes(`S${String(imdbId.season)}`)
          || hit.document.post_title.includes(`S${String(imdbId.season).padStart(2, '0')}`)
        ),
      ) ?? [];

      if (hits.length === 0) {
        // Fallback: search by title
        try {
          const tmdbId = await getTmdbId(ctx, this.fetcher, imdbId);
          const [name] = await getTmdbNameAndYear(ctx, this.fetcher, tmdbId);
          if (name) {
            const titleSearchUrl = new URL(this.searchUrl);
            titleSearchUrl.searchParams.set('q', name);
            titleSearchUrl.searchParams.set('query_by', 'post_title');
            titleSearchUrl.searchParams.set('sort_by', 'sort_by_date:desc');
            titleSearchUrl.searchParams.set('limit', '10');
            titleSearchUrl.searchParams.set('highlight_fields', 'none');
            titleSearchUrl.searchParams.set('use_cache', 'true');

            const titleResponse = await this.fetcher.json(ctx, titleSearchUrl, { headers: { Referer: baseUrl.href } }) as SearchResponsePartial;
            hits = titleResponse.hits?.filter(hit =>
              hit.document.post_title.toLowerCase().includes(name.toLowerCase())
              && (
                !imdbId.season
                || hit.document.post_title.includes(`Season ${imdbId.season}`)
                || hit.document.post_title.includes(`S${String(imdbId.season)}`)
                || hit.document.post_title.includes(`S${String(imdbId.season).padStart(2, '0')}`)
              ),
            ) ?? [];
          }
        } catch { /* ignore title fallback error */ }
      }

      return hits.map((hit) => {
        const pathname = hit.document.permalink.startsWith('http')
          ? new URL(hit.document.permalink).pathname
          : hit.document.permalink;
        return new URL(pathname, baseUrl);
      });
    } catch {
      return [];
    }
  };

  private readonly fetchPageUrlsFromSiteSearch = async (ctx: Context, imdbId: ImdbId, baseUrl: URL): Promise<URL[]> => {
    try {
      const siteSearchUrl = new URL(`/?s=${encodeURIComponent(imdbId.id)}`, baseUrl);
      const html = await this.fetcher.text(ctx, siteSearchUrl);
      const $ = cheerio.load(html);

      return $('a')
        .filter((_i, el) => {
          const href = $(el).attr('href') ?? '';
          const text = $(el).text();
          return href.startsWith(baseUrl.origin)
            && (text.includes(imdbId.id) || href.includes(imdbId.id));
        })
        .map((_i, el) => new URL($(el).attr('href') as string))
        .toArray();
    } catch {
      return [];
    }
  };

  private async discoverFromCdn(ctx: Context): Promise<string | null> {
    if (cdnDiscoveredUrl && Date.now() - cdnDiscoveryTs < CDN_HOST_TTL) {
      return cdnDiscoveredUrl;
    }

    const d = new Date();
    const seed = (d.getFullYear() * 1000000) + ((d.getMonth() + 1) * 10000) + (d.getDate() * 100) + d.getHours() + 1;

    for (const cdnHost of CDN_HOST_URLS) {
      try {
        const url = new URL(`?v=1a${seed}`, cdnHost);
        const response = await this.fetcher.json(ctx, url) as CdnHostResponse;

        if (response.c) {
          const decoded = atob(response.c.replace(/\/$/, ''));
          const baseUrl = decoded.replace(/[?&]utm=[^&]*/, '').replace(/\/$/, '');
          cdnDiscoveredUrl = baseUrl;
          cdnDiscoveryTs = Date.now();
          return baseUrl;
        }
      } catch {
        // try next CDN host
      }
    }

    return null;
  }

  private readonly getBaseUrl = async (ctx: Context) => {
    const cdnUrl = await this.discoverFromCdn(ctx);
    if (cdnUrl) {
      const hostname = (() => {
        try {
          return new URL(cdnUrl).hostname;
        } catch {
          return '';
        }
      })();
      const diedAt = hostname ? Source.deadDomains.get(hostname) : undefined;
      const isKnownDead = diedAt && Date.now() - diedAt < Source.DEAD_DOMAIN_TTL;

      if (!isKnownDead) {
        try {
          return new URL(cdnUrl);
        } catch {
          // invalid CDN URL, fall through to probeBaseUrl
        }
      }
    }

    return this.probeBaseUrl(ctx, this.fetcher, this.domainKey, this.FALLBACK_CANDIDATES);
  };
}
