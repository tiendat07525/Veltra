import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errorMessage } from '../common/error-message';
import {
  EMOTION_GLOBAL_LIMIT,
  EMOTION_GLOBAL_WINDOW_MS,
  EMOTION_LABELS,
  EMOTION_REQUEST_TIMEOUT_MS,
  FRAME_QUEUE_MAX,
} from './call.constants';
import type { EmotionResult } from './call.constants';
import { CallStateService } from './call-state.service';

export type AnalyzeResult =
  | { ok: true; result: EmotionResult }
  // DISABLED: not configured; BUSY: a limit was reached (try the next frame); UNAVAILABLE: the
  // inference API failed or answered something unexpected
  | { ok: false; code: 'DISABLED' | 'BUSY' | 'UNAVAILABLE' };

const STATUSES = ['ok', 'uncertain', 'no_face'] as const;

/**
 * Client of the facial-emotion-viz inference API (EMOTION_API_URL + EMOTION_API_SECRET; the
 * Python process runs on the same host, operations.md). Frames are sent as they are, never
 * stored or logged; neither are the secret and the answers.
 */
@Injectable()
export class EmotionService {
  private readonly logger = new Logger(EmotionService.name);
  // The API runs one inference at a time: requests from this instance wait for each other
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;

  constructor(
    private readonly configService: ConfigService,
    private readonly callState: CallStateService,
  ) {}

  isConfigured(): boolean {
    return !!(this.url() && this.secret());
  }

  async analyze(jpeg: Buffer): Promise<AnalyzeResult> {
    const url = this.url();
    const secret = this.secret();
    if (!url || !secret) return { ok: false, code: 'DISABLED' };
    if (this.waiting >= FRAME_QUEUE_MAX) return { ok: false, code: 'BUSY' };

    this.waiting++;
    const run = this.tail.then(() => this.request(url, secret, jpeg));
    this.tail = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      this.waiting--;
    }
  }

  private async request(
    url: string,
    secret: string,
    jpeg: Buffer,
  ): Promise<AnalyzeResult> {
    let taken: boolean;
    try {
      taken = await this.callState.takeEmotionSlot(
        EMOTION_GLOBAL_LIMIT,
        EMOTION_GLOBAL_WINDOW_MS,
      );
    } catch (err: unknown) {
      this.logger.warn(`[Emotion] Redis lỗi: ${errorMessage(err)}`);
      return { ok: false, code: 'UNAVAILABLE' };
    }
    if (!taken) return { ok: false, code: 'BUSY' };

    let res: Response;
    try {
      res = await fetch(`${url}/infer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/jpeg',
          Authorization: `Bearer ${secret}`,
        },
        body: new Uint8Array(jpeg),
        signal: AbortSignal.timeout(EMOTION_REQUEST_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      this.logger.warn(`[Emotion] inference API lỗi: ${errorMessage(err)}`);
      return { ok: false, code: 'UNAVAILABLE' };
    }
    // 429 / 503: its own rate limit or another inference running
    if (res.status === 429 || res.status === 503) {
      return { ok: false, code: 'BUSY' };
    }
    if (!res.ok) {
      this.logger.warn(`[Emotion] inference API HTTP ${res.status}`);
      return { ok: false, code: 'UNAVAILABLE' };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    const result = EmotionService.parse(body);
    if (!result) {
      this.logger.warn('[Emotion] inference API trả về dữ liệu không hợp lệ');
      return { ok: false, code: 'UNAVAILABLE' };
    }
    return { ok: true, result };
  }

  // Only the documented shape: no_face without label / confidence, else a known label and 0..1
  static parse(body: unknown): EmotionResult | null {
    if (!body || typeof body !== 'object') return null;
    const { status, label, confidence } = body as Record<string, unknown>;
    if (!STATUSES.includes(status as (typeof STATUSES)[number])) return null;
    if (status === 'no_face') {
      return { status, label: null, confidence: null };
    }
    const known = EMOTION_LABELS.find((l) => l === label);
    if (
      !known ||
      typeof confidence !== 'number' ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1
    ) {
      return null;
    }
    return {
      status: status as 'ok' | 'uncertain',
      label: known,
      confidence: Math.round(confidence * 100) / 100,
    };
  }

  // Trailing slashes dropped; only http(s)
  private url(): string | undefined {
    const raw = this.configService.get<string>('EMOTION_API_URL')?.trim();
    if (!raw || !/^https?:\/\//.test(raw)) return undefined;
    return raw.replace(/\/+$/, '');
  }

  private secret(): string | undefined {
    return (
      this.configService.get<string>('EMOTION_API_SECRET')?.trim() || undefined
    );
  }
}
