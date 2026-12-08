import { writeFile } from 'node:fs/promises';
import type { TTSProvider } from '../types.js';

export interface ElevenLabsOptions {
  voiceId: string;
  apiKey?: string;
  modelId?: string;
  /** 0..1, provider default 0.5 */
  stability?: number;
  /** 0..1, provider default 0.75 */
  similarityBoost?: number;
}

const DEFAULT_STABILITY = 0.5;
const DEFAULT_SIMILARITY_BOOST = 0.75;

export function ElevenLabs(opts: ElevenLabsOptions): TTSProvider {
  const apiKey = opts.apiKey ?? process.env.ELEVENLABS_API_KEY;
  const modelId = opts.modelId ?? 'eleven_turbo_v2_5';
  const stability = opts.stability ?? DEFAULT_STABILITY;
  const similarityBoost = opts.similarityBoost ?? DEFAULT_SIMILARITY_BOOST;
  // Default settings keep the original key so caches made before voice settings were keyed stay valid.
  const settingsKey =
    stability === DEFAULT_STABILITY && similarityBoost === DEFAULT_SIMILARITY_BOOST
      ? ''
      : `:s${stability}:b${similarityBoost}`;
  return {
    cacheKey: `elevenlabs:${opts.voiceId}:${modelId}${settingsKey}`,
    async synthesize(text: string, outPath: string): Promise<void> {
      if (!apiKey) throw new Error('ElevenLabs: missing apiKey (set ELEVENLABS_API_KEY)');
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(opts.voiceId)}`,
        {
          method: 'POST',
          headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            model_id: modelId,
            voice_settings: {
              stability,
              similarity_boost: similarityBoost,
            },
          }),
        },
      );
      if (!res.ok) {
        throw new Error(`ElevenLabs: HTTP ${res.status} ${await safeBody(res)}`);
      }
      await writeFile(outPath, Buffer.from(await res.arrayBuffer()));
    },
  };
}

async function safeBody(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return '';
  }
}
