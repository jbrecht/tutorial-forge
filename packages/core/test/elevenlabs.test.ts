import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ElevenLabs } from '../src/tts/elevenlabs.js';

const key = (opts: Partial<Parameters<typeof ElevenLabs>[0]> = {}) =>
  ElevenLabs({ voiceId: 'v', apiKey: 'k', ...opts }).cacheKey;

describe('ElevenLabs cacheKey (#97)', () => {
  it('changes when stability alone changes', () => {
    expect(key({ stability: 0.3 })).not.toBe(key());
    expect(key({ stability: 0.3 })).not.toBe(key({ stability: 0.4 }));
  });

  it('changes when similarityBoost alone changes', () => {
    expect(key({ similarityBoost: 0.9 })).not.toBe(key());
    expect(key({ similarityBoost: 0.9 })).not.toBe(key({ similarityBoost: 0.8 }));
  });

  it('does not confuse the two settings', () => {
    expect(key({ stability: 0.3, similarityBoost: 0.9 })).not.toBe(key({ stability: 0.9, similarityBoost: 0.3 }));
    expect(key({ stability: 0.3, similarityBoost: 0.75 })).not.toBe(key({ stability: 0.5, similarityBoost: 0.3 }));
  });

  it('gives explicit defaults the same key as unset ones', () => {
    expect(key({ stability: 0.5 })).toBe(key());
    expect(key({ similarityBoost: 0.75 })).toBe(key());
    expect(key({ stability: 0.5, similarityBoost: 0.75 })).toBe(key());
  });

  it('fills in the other default when only one setting is given', () => {
    expect(key({ stability: 0.3 })).toBe(key({ stability: 0.3, similarityBoost: 0.75 }));
    expect(key({ similarityBoost: 0.9 })).toBe(key({ stability: 0.5, similarityBoost: 0.9 }));
  });

  it('keys a setting of 0 apart from the default', () => {
    expect(key({ stability: 0 })).not.toBe(key());
    expect(key({ similarityBoost: 0 })).not.toBe(key());
  });

  it('keeps the pre-#97 key at default settings, so existing cache entries stay valid', () => {
    expect(key()).toBe('elevenlabs:v:eleven_turbo_v2_5');
    expect(key({ modelId: 'eleven_multilingual_v2' })).toBe('elevenlabs:v:eleven_multilingual_v2');
  });
});

describe('ElevenLabs request (#97)', () => {
  let dir: string | undefined;
  afterEach(() => {
    vi.unstubAllGlobals();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const sentSettings = async (opts: Partial<Parameters<typeof ElevenLabs>[0]> = {}) => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal('fetch', fetchMock);
    dir = mkdtempSync(join(tmpdir(), 'tf-elevenlabs-'));
    await ElevenLabs({ voiceId: 'v', apiKey: 'k', ...opts }).synthesize('hi', join(dir, 'a.mp3'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    return JSON.parse(String(fetchMock.mock.calls[0][1].body));
  };

  it('sends the default voice settings explicitly, matching the default key', async () => {
    const body = await sentSettings();
    expect(body.voice_settings).toEqual({ stability: 0.5, similarity_boost: 0.75 });
    expect(body.model_id).toBe('eleven_turbo_v2_5');
  });

  it('sends the configured voice settings, the same values the key holds', async () => {
    const body = await sentSettings({ stability: 0.3, similarityBoost: 0.9 });
    expect(body.voice_settings).toEqual({ stability: 0.3, similarity_boost: 0.9 });
    expect(key({ stability: 0.3, similarityBoost: 0.9 })).toBe('elevenlabs:v:eleven_turbo_v2_5:s0.3:b0.9');
  });

  it('sends a setting of 0 rather than the default', async () => {
    const body = await sentSettings({ stability: 0, similarityBoost: 0 });
    expect(body.voice_settings).toEqual({ stability: 0, similarity_boost: 0 });
  });
});
