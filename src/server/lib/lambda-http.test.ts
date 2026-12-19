import { describe, it, expect } from 'vitest';
import express from 'express';
import serverlessHttp from 'serverless-http';
import { LAMBDA_HTTP_OPTIONS } from './aws-runtime';

function event(method: string, path: string, body: string, contentType: string) {
  return {
    version: '2.0', rawPath: path, rawQueryString: '', headers: { 'content-type': contentType, host: 'x.test' },
    requestContext: { http: { method, path, sourceIp: '1.2.3.4' }, stage: '$default' },
    body, isBase64Encoded: false,
  };
}

const app = express();
app.post('/raw', express.raw({ type: '*/*' }), (req, res) => { res.json({ isBuffer: Buffer.isBuffer(req.body), text: Buffer.from(req.body).toString() }); });
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.post('/echo', (req, res) => { res.json({ body: req.body, isBuffer: Buffer.isBuffer(req.body) }); });
app.get('/audio', (_req, res) => { res.setHeader('Content-Type', 'audio/mpeg'); res.end(Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x80])); });
const handler = serverlessHttp(app, LAMBDA_HTTP_OPTIONS) as (e: unknown, c: unknown) => Promise<{ statusCode: number; body: string; isBase64Encoded: boolean }>;

describe('Lambda HTTP adapter', () => {
  it('JSON bodies arrive parsed, not as a Buffer', async () => {
    const r = await handler(event('POST', '/echo', JSON.stringify({ text: 'hello', n: 2 }), 'application/json'), {});
    expect(JSON.parse(r.body)).toEqual({ body: { text: 'hello', n: 2 }, isBuffer: false });
  });
  it('form bodies arrive parsed', async () => {
    const r = await handler(event('POST', '/echo', 'a=1&b=two', 'application/x-www-form-urlencoded'), {});
    expect(JSON.parse(r.body).body).toEqual({ a: '1', b: 'two' });
  });
  it('raw routes (Stripe webhook) still get the exact bytes', async () => {
    const payload = '{"id":"evt_1","x": 1}';
    const r = await handler(event('POST', '/raw', payload, 'application/json'), {});
    expect(JSON.parse(r.body)).toEqual({ isBuffer: true, text: payload });
  });
  it('audio is returned base64 so the MP3 bytes survive', async () => {
    const r = await handler(event('GET', '/audio', '', 'text/plain'), {});
    expect(r.isBase64Encoded).toBe(true);
    expect([...Buffer.from(r.body, 'base64')]).toEqual([0xff, 0xfb, 0x90, 0x00, 0x80]);
  });
});
