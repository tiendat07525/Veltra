import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errorMessage } from '../common/error-message';
import { TURN_REQUEST_TIMEOUT_MS } from './call.constants';

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

const NOT_CONFIGURED = 'Chức năng gọi chưa được cấu hình';
const UNAVAILABLE = 'Không thể kết nối máy chủ cuộc gọi, hãy thử lại';

// Browsers block port 53: a URL on it only times out
const isBlockedPort = (url: string) => /:53(\?|$)/.test(url);

/**
 * TURN credentials from Metered (METERED_DOMAIN + METERED_API_KEY), one fetch per call party.
 * The API key stays on the server; without it calls answer 503.
 */
@Injectable()
export class TurnService {
  private readonly logger = new Logger(TurnService.name);

  constructor(private readonly configService: ConfigService) {}

  isConfigured(): boolean {
    return !!(this.domain() && this.apiKey());
  }

  async iceServers(): Promise<IceServer[]> {
    const domain = this.domain();
    const apiKey = this.apiKey();
    if (!domain || !apiKey)
      throw new ServiceUnavailableException(NOT_CONFIGURED);

    let body: unknown;
    try {
      const res = await fetch(
        `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(TURN_REQUEST_TIMEOUT_MS) },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (err: unknown) {
      // Never log the URL: the API key is in its query string
      this.logger.warn(`[TURN] Metered lỗi: ${errorMessage(err)}`);
      throw new ServiceUnavailableException(UNAVAILABLE);
    }

    const servers = TurnService.parse(body);
    if (servers.length === 0) {
      this.logger.warn('[TURN] Metered trả về danh sách rỗng');
      throw new ServiceUnavailableException(UNAVAILABLE);
    }
    return servers;
  }

  // Metered answers a top-level array ({ iceServers } also accepted). Only the known fields;
  // URLs as an array, port 53 dropped, entries left without URLs dropped
  static parse(body: unknown): IceServer[] {
    const list = Array.isArray(body)
      ? body
      : (body as { iceServers?: unknown })?.iceServers;
    const entries = Array.isArray(list) ? list : list ? [list] : [];
    const servers: IceServer[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      const { urls, username, credential } = entry as Record<string, unknown>;
      const all = (Array.isArray(urls) ? urls : [urls]).filter(
        (u): u is string => typeof u === 'string',
      );
      const usable = all.filter((u) => !isBlockedPort(u));
      if (usable.length === 0) continue;
      servers.push({
        urls: usable,
        ...(typeof username === 'string' ? { username } : {}),
        ...(typeof credential === 'string' ? { credential } : {}),
      });
    }
    return servers;
  }

  // "veltra-dat.metered.live", tolerating a pasted "https://" or trailing "/"
  private domain() {
    return this.configService
      .get<string>('METERED_DOMAIN')
      ?.trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
  }

  private apiKey() {
    return this.configService.get<string>('METERED_API_KEY')?.trim();
  }
}
