import bytes from 'bytes';
import * as cheerio from 'cheerio';
import { BasicAcceptedElems, CheerioAPI } from 'cheerio';
import { AnyNode } from 'domhandler';
import Fuse from 'fuse.js';
import { ContentType } from 'stremio-addon-sdk';
import { Context, CountryCode, Meta } from '../types';
import { DEAD_HUBCLOUD_HOSTS, Fetcher, findCountryCodes, getTmdbId, getTmdbNameAndYear, HUB_HOST_PATTERN, Id, TmdbId } from '../utils';
import { resolveRedirectUrl } from './hd-hub-helper';
import { Source, SourceResult } from './Source';

const PIXEL_PATTERNS = /pixel\.(hubcdn|rohitkiskk)/;
const EXCLUDED_HREF_PATTERNS = ['telegram', 't.me', 'tinyurl', 'how-to', 'google.com', 'whatsapp', 'facebook', 'twitter'];

export class FourKHDHub extends Source {
  public readonly id = '4khdhub';

  public readonly label = '4KHDHub';

  public readonly contentTypes: ContentType[] = ['movie', 'series'];

  public readonly countryCodes: CountryCode[] = [CountryCode.multi, CountryCode.hi, CountryCode.ta, CountryCode.te];

  public readonly baseUrl = 'https://4khdhub.one';

  public override readonly priority = 1;

  protected override readonly domainKey = '4kHDHub';

  private readonly FALLBACK_CANDIDATES = [
    'https://4khdhub.one',
    'https://4khdhub.link',
    'https://4khdhub.to',
    'https://4khdhub.cc',
    'https://4khdhub.click',
    'https://4khdhub.ink',
  ];

  private readonly fetcher: Fetcher;

  public constructor(fetcher: Fetcher) {
    super();

    this.fetcher = fetcher;
  }

  public async handleInternal(ctx: Context, _type: string, id: Id): Promise<SourceResult[]> {
    const tmdbId = await getTmdbId(ctx, this.fetcher, id);

    const pageUrl = await this.fetchPageUrl(ctx, tmdbId);
    if (!pageUrl) {
      return [];
    }

    const html = await this.fetcher.text(ctx, pageUrl);
    const $ = cheerio.load(html);

    if (tmdbId.season) {
      const results = await Promise.all(
        $(`.episode-item`)
          .filter((_i, el) => $('.episode-title', el).text().includes(`S${String(tmdbId.season).padStart(2, '0')}`))
          .map((_i, el) => ({
            countryCodes: [CountryCode.multi, ...findCountryCodes($(el).html() as string)],
            downloadItem: $('.episode-download-item', el)
              .filter((_i, el) => $(el).text().includes(`Episode-${String(tmdbId.episode).padStart(2, '0')}`))
              .get(0),
          })).filter((_i, { downloadItem }) => downloadItem !== undefined)
          .map(async (_id, { countryCodes, downloadItem }) => await this.extractSourceResults(ctx, $, downloadItem as BasicAcceptedElems<AnyNode>, countryCodes))
          .toArray(),
      );
      return results.flat();
    }

    const results = await Promise.all(
      $(`.download-item`)
        .map(async (_i, el) => await this.extractSourceResults(ctx, $, el, [CountryCode.multi, ...findCountryCodes($(el).html() as string)]))
        .toArray(),
    );
    return results.flat();
  };

  private readonly fetchPageUrl = async (ctx: Context, tmdbId: TmdbId): Promise<URL | undefined> => {
    const [name, year] = await getTmdbNameAndYear(ctx, this.fetcher, tmdbId);
    const baseUrl = await this.getBaseUrl(ctx);

    const typeSlug = tmdbId.season ? '-series-' : '-movie-';

    // 1. Try search with name and year
    if (year) {
      const searchUrlWithYear = new URL(`/?s=${encodeURIComponent(`${name} ${year}`)}`, baseUrl);
      try {
        const html = await this.fetcher.text(ctx, searchUrlWithYear);
        const $ = cheerio.load(html);
        const cardUrl = this.findMatchingCard($, name, year, typeSlug, baseUrl);
        if (cardUrl) return cardUrl;
      } catch {
        // fall through to search with name only
      }
    }

    // 2. Fallback search with name only
    const searchUrl = new URL(`/?s=${encodeURIComponent(name)}`, baseUrl);
    const html = await this.fetcher.text(ctx, searchUrl);
    const $ = cheerio.load(html);

    return this.findMatchingCard($, name, year, typeSlug, baseUrl);
  };

  private readonly findMatchingCard = ($: cheerio.CheerioAPI, name: string, year: number, typeSlug: string, baseUrl: URL): URL | undefined => {
    return $(`.movie-card`)
      .filter((_i, el) => {
        const href = String($(el).attr('href'));
        return href.includes(typeSlug);
      })
      .filter((_i, el) => {
        const movieCardYear = parseInt($('.movie-card-meta', el).text());

        return !year || isNaN(movieCardYear) || Math.abs(movieCardYear - year) <= 1;
      })
      .filter((_i, el) => {
        const movieCardTitle = $('.movie-card-title', el)
          .text()
          .replace(/\[.*?]/, '')
          .trim();

        const fuse = new Fuse([movieCardTitle], { threshold: 0.3 });
        return fuse.search(name).length > 0;
      })
      .map((_i, el) => new URL($(el).attr('href') as string, baseUrl))
      .get(0);
  };

  private readonly extractSourceResults = async (ctx: Context, $: CheerioAPI, el: BasicAcceptedElems<AnyNode>, countryCodes: CountryCode[]): Promise<SourceResult[]> => {
    const localHtml = $(el).html() as string;

    const sizeMatch = localHtml.match(/([\d.]+ ?[GM]B)/);
    const heightMatch = localHtml.match(/\d{3,}p/) as string[];

    const meta: Meta = {
      countryCodes: [...new Set([...countryCodes, ...findCountryCodes(localHtml)])],
      height: parseInt(heightMatch[0] as string),
      title: $('.file-title, .episode-file-title', el).text().trim(),
      ...(sizeMatch && { bytes: bytes.parse(sizeMatch[1] as string) as number }),
    };

    const urls: URL[] = [];
    const seenUrls = new Set<string>();

    $('a', el)
      .filter((_i, a) => {
        const href = $(a).attr('href');
        if (!href) return false;
        const lower = href.toLowerCase();
        if (EXCLUDED_HREF_PATTERNS.some(pat => lower.includes(pat))) return false;
        return HUB_HOST_PATTERN.test(lower) || /greenmotors|gadgetsweb|gamerxyt|hblinks/.test(lower) || lower.includes('?id=');
      })
      .each((_i, a) => {
        const href = $(a).attr('href') as string;
        try {
          const url = new URL(href);
          if (seenUrls.has(url.href)) return;
          seenUrls.add(url.href);

          if (DEAD_HUBCLOUD_HOSTS.has(url.hostname)) return;
          if (PIXEL_PATTERNS.test(url.href)) return;

          urls.push(url);
        } catch {
          // skip invalid URLs
        }
      });

    return Promise.all(urls.map(async url => ({
      url: await this.resolveIfRedirect(ctx, url),
      meta,
    })));
  };

  private readonly resolveIfRedirect = async (ctx: Context, url: URL): Promise<URL> => {
    if (HUB_HOST_PATTERN.test(url.hostname) && !/greenmotors|gadgetsweb|gamerxyt|hblinks/.test(url.hostname)) {
      return url;
    }

    try {
      return await resolveRedirectUrl(ctx, this.fetcher, url);
    } catch {
      return url;
    }
  };

  private readonly getBaseUrl = async (ctx: Context): Promise<URL> => {
    return this.probeBaseUrl(ctx, this.fetcher, this.domainKey, this.FALLBACK_CANDIDATES);
  };
}
