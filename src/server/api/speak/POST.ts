import type { Request, Response } from 'express';

/**
 * Text-to-speech for the intake assistant's spoken replies, via Amazon Polly.
 *
 * Polly is HIPAA-eligible and covered by the AWS BAA, so Ace's replies (which can
 * repeat what the patient said) stay inside the same signed agreement as the rest
 * of the app. Stateless — text is never stored.
 *
 * On by SERVER_TTS=polly (the AWS stack sets it). Anywhere else, or on any failure,
 * this answers 502 and the client falls back to the browser's built-in voice, so
 * voice always works and nothing leaves the device.
 */

const VOICE = process.env.ACE_POLLY_VOICE || 'Ruth';
const MAX_CHARS = 900;

export function sanitize(text: unknown): string {
  return String(text || '')
    .replace(/\s*\[(EMERGENCY|READY)\]\s*/gi, ' ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/[_`#]/g, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CHARS);
}

async function synthesize(text: string): Promise<Buffer> {
  // Lazy import: only the AWS runtime needs the SDK (it ships in Lambda's Node runtime).
  const { PollyClient, SynthesizeSpeechCommand } = await import('@aws-sdk/client-polly');
  const client = new PollyClient({});
  // Generative voices sound most natural; fall back to neural if the region lacks them.
  for (const Engine of ['generative', 'neural'] as const) {
    try {
      const out = await client.send(new SynthesizeSpeechCommand({ Text: text, VoiceId: VOICE as never, Engine, OutputFormat: 'mp3', LanguageCode: 'en-US' }));
      const bytes = await out.AudioStream?.transformToByteArray();
      if (bytes && bytes.length > 0) return Buffer.from(bytes);
    } catch {
      /* try the next engine */
    }
  }
  throw new Error('polly_unavailable');
}

export default async function handler(req: Request, res: Response) {
  const text = sanitize((req.body as { text?: unknown })?.text);
  if (!text) return res.status(400).json({ error: 'empty' });
  if (process.env.SERVER_TTS !== 'polly') return res.status(502).json({ error: 'tts_unavailable', reason: 'server_tts_off' });
  try {
    const buf = await synthesize(text);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    return res.end(buf);
  } catch (error) {
    console.error(JSON.stringify({ event: 'speak.error', error: error instanceof Error ? error.message : String(error) }));
    return res.status(502).json({ error: 'tts_unavailable' });
  }
}
