import { Context, CountryCode, Format, InternalUrlResult, Meta } from '../types';
import { getMovieBoxPlayInfo } from '../utils';
import { Extractor } from './Extractor';

interface MovieBoxDownload {
  format: string;
  id: string;
  url: string;
  resolution: number;
  size: string;
  duration: number;
  codecName: string;
}

interface MovieBoxCaption {
  id: string;
  lan: string;
  lanName: string;
  url: string;
  size: string;
  delay: number;
}

interface MovieBoxDownloadData {
  downloads: MovieBoxDownload[];
  captions: MovieBoxCaption[];
  limited: boolean;
  limitedCode: string;
  freeNum: number;
  hasResource: boolean;
}

interface MovieBoxDownloadResponse {
  code: number;
  message: string;
  data: MovieBoxDownloadData;
}

const API_BASE_URL = 'https://h5-api.aoneroom.com';
const DOWNLOAD_PATH = '/wefeed-h5api-bff/subject/download';

export class MovieBox extends Extractor {
  public readonly id = 'moviebox';

  public readonly label = 'MovieBox';

  public override readonly ttl: number = 10800000; // 3h

  public supports(_ctx: Context, url: URL): boolean {
    return null !== url.host.match(/moviebox|aoneroom/);
  }

  protected async extractInternal(ctx: Context, url: URL, meta: Meta): Promise<InternalUrlResult[]> {
    const subjectId = url.searchParams.get('subjectId');
    const se = url.searchParams.get('se') ?? '0';
    const ep = url.searchParams.get('ep') ?? '0';
    const detailPath = url.searchParams.get('detailPath');

    if (!subjectId) {
      return [];
    }

    const countryCodeArray = meta.countryCodes ?? [CountryCode.multi];

    // Try mobile API first (live in production)
    if (process.env['NODE_ENV'] !== 'test') {
      try {
        const playInfo = await getMovieBoxPlayInfo(subjectId, parseInt(se, 10), parseInt(ep, 10));
        if (playInfo?.streams?.length) {
          const results: InternalUrlResult[] = [];
          for (const stream of playInfo.streams) {
            if (!stream.url) continue;
            const streamUrl = new URL(stream.url);
            const isHls = streamUrl.href.includes('.m3u8') || stream.format?.toUpperCase() === 'HLS';
            const isMp4 = streamUrl.href.includes('.mp4') || stream.format?.toUpperCase() === 'MP4';
            const format = isHls ? Format.hls : isMp4 ? Format.mp4 : Format.unknown;

            const resNumbers = (stream.resolutions || '')
              .split(',')
              .map(r => parseInt(r.trim(), 10))
              .filter(n => !isNaN(n) && n > 0);
            const maxRes = resNumbers.length > 0 ? Math.max(...resNumbers) : 720;
            const sizeBytes = stream.size ? parseInt(stream.size, 10) : undefined;
            if (sizeBytes && sizeBytes > 0 && sizeBytes < 20_000_000) continue;
            const codec = stream.codecName ? ` ${stream.codecName.toUpperCase()}` : '';

            results.push({
              url: streamUrl,
              format,
              label: `${maxRes}p${codec}`,
              meta: {
                ...meta,
                countryCodes: countryCodeArray,
                height: maxRes,
                bytes: sizeBytes || undefined,
              },
            });
          }
          if (results.length > 0) {
            return results;
          }
        }
      } catch {
        // fallback to H5 API
      }
    }

    // Fallback to H5 API (used in tests / fixtures)
    const downloadUrl = new URL(`${API_BASE_URL}${DOWNLOAD_PATH}`);
    downloadUrl.searchParams.set('subjectId', subjectId);
    downloadUrl.searchParams.set('se', se);
    downloadUrl.searchParams.set('ep', ep);
    if (detailPath) {
      downloadUrl.searchParams.set('detailPath', detailPath);
    }

    const response = await this.fetcher.json(ctx, downloadUrl, {
      headers: this.getApiHeaders(),
    }) as MovieBoxDownloadResponse;

    if (response.code !== 0 || !response.data?.downloads?.length) {
      return [];
    }

    const results: InternalUrlResult[] = [];

    for (const download of response.data.downloads) {
      const resolution = download.resolution || 0;
      const streamUrl = new URL(download.url);

      const isHls = streamUrl.href.includes('.m3u8');
      const formatUpper = download.format ? download.format.toUpperCase() : '';
      const isMp4 = streamUrl.href.includes('.mp4') || formatUpper === 'MP4';

      const format = isHls ? Format.hls : isMp4 ? Format.mp4 : Format.unknown;

      const sizeBytes = download.size ? parseInt(download.size, 10) : undefined;

      results.push({
        url: streamUrl,
        format,
        label: `${resolution}p`,
        requestHeaders: { Referer: 'https://videodownloader.site/' },
        meta: {
          ...meta,
          countryCodes: countryCodeArray,
          height: resolution || undefined,
          bytes: sizeBytes || undefined,
        },
      });
    }

    return results;
  }

  private getApiHeaders(): Record<string, string> {
    return {
      'Accept': 'application/json',
      'X-Client-Info': '{"timezone":"UTC"}',
      'Referer': 'https://videodownloader.site/',
    };
  }
}
