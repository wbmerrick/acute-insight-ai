import { describe, it, expect } from 'vitest';
import { checkOrigin, cronHttpEvent, dbEnvFromRdsSecret, isCronEvent, isCronPath, isTaskEvent, mergeSecret, sqlForPg, CRON_PATHS } from './aws-runtime';
import { bedrockBody, bedrockConfigured, bedrockModels, deltaOf, textOf } from './bedrock';
import { emailTransport } from './email';

describe('event routing', () => {
  it('recognises cron and task events, and nothing else', () => {
    expect(isCronEvent({ source: 'acute-insight.cron', path: '/api/dispatch/sweep' })).toBe(true);
    expect(isTaskEvent({ source: 'acute-insight.task', task: 'migrate' })).toBe(true);
    expect(isCronEvent({ version: '2.0', rawPath: '/api/health' })).toBe(false);
    expect(isTaskEvent(null)).toBe(false);
  });
  it('cron paths are an allowlist mirroring the Vercel crons', () => {
    expect(CRON_PATHS).toEqual(['/api/dispatch/sweep', '/api/companion/run', '/api/practice/billing/sweep']);
    expect(isCronPath('/api/patient/delete')).toBe(false);
  });
  it('a cron becomes an authenticated GET through the same route', () => {
    const e = cronHttpEvent('/api/companion/run', 's3cret');
    expect(e.rawPath).toBe('/api/companion/run');
    expect(e.requestContext.http.method).toBe('GET');
    expect(e.headers.authorization).toBe('Bearer s3cret');
  });
});

describe('checkOrigin', () => {
  it('refuses requests that skipped CloudFront', () => {
    expect(checkOrigin({ host: 'abc.execute-api.us-east-2.amazonaws.com' }, 'secret')).toEqual({ ok: false });
    expect(checkOrigin({ 'x-origin-verify': 'wrong' }, 'secret')).toEqual({ ok: false });
  });
  it('strips the secret and restores the site host', () => {
    const r = checkOrigin({ 'x-origin-verify': 'secret', host: 'abc.execute-api.amazonaws.com', 'x-forwarded-host': 'acuteinsight.ai', 'x-real-ip': '1.2.3.4' }, 'secret');
    expect(r).toEqual({ ok: true, headers: { host: 'acuteinsight.ai', 'x-forwarded-host': 'acuteinsight.ai', 'x-real-ip': '1.2.3.4' } });
  });
  it('with no secret configured (local), passes through', () => {
    expect(checkOrigin({ host: 'localhost' }, undefined)).toEqual({ ok: true, headers: { host: 'localhost' } });
  });
});

describe('secrets', () => {
  it('merges a JSON secret, never overwriting protected keys or blanking values', () => {
    const env: Record<string, string | undefined> = { DB_PASS: 'keep', STRIPE_SECRET_KEY: 'old' };
    const set = mergeSecret(env, JSON.stringify({ DB_PASS: 'evil', STRIPE_SECRET_KEY: '', CRON_SECRET: 'c', bad_key: 'x', NUM: 5 }), ['DB_PASS']);
    expect(set).toEqual(['CRON_SECRET']);
    expect(env).toEqual({ DB_PASS: 'keep', STRIPE_SECRET_KEY: 'old', CRON_SECRET: 'c' });
  });
  it('ignores a malformed secret', () => {
    expect(mergeSecret({}, 'not json')).toEqual([]);
  });
  it('maps the RDS secret to DB_* variables', () => {
    expect(dbEnvFromRdsSecret(JSON.stringify({ username: 'postgres', password: 'p', host: 'db.x.rds.amazonaws.com', port: 5432, dbname: 'acute_insight' }))).toEqual({
      DB_USER: 'postgres', DB_PASS: 'p', DB_HOST: 'db.x.rds.amazonaws.com', DB_PORT: '5432', DB_NAME: 'acute_insight',
    });
    expect(dbEnvFromRdsSecret('{}')).toBeNull();
  });
});

describe('restore', () => {
  it('drops psql meta-commands from a plain pg_dump', () => {
    expect(sqlForPg('\\restrict abc\nSET x = 1;\n\\connect db\nINSERT INTO t VALUES (1);\n\\unrestrict abc')).toBe(
      'SET session_replication_role = replica;\nSET x = 1;\nINSERT INTO t VALUES (1);\nSET session_replication_role = DEFAULT;',
    );
  });
});

describe('bedrock', () => {
  it('is on only with the provider flag and both models', () => {
    expect(bedrockConfigured({ AI_PROVIDER: 'bedrock', BEDROCK_CHAT_MODEL: 'a' })).toBe(false);
    expect(bedrockConfigured({ AI_PROVIDER: 'bedrock', BEDROCK_CHAT_MODEL: 'a', BEDROCK_SUMMARY_MODEL: 'b' })).toBe(true);
    expect(bedrockConfigured({ BEDROCK_CHAT_MODEL: 'a', BEDROCK_SUMMARY_MODEL: 'b' })).toBe(false);
    expect(bedrockModels({ BEDROCK_CHAT_MODEL: ' a ', BEDROCK_SUMMARY_MODEL: 'b' })).toEqual({ chat: 'a', summary: 'b' });
  });
  it('builds the Bedrock body without temperature', () => {
    const b = JSON.parse(bedrockBody({ model: 'm', system: 's', messages: [{ role: 'user', content: 'hi' }], maxTokens: 400 }));
    expect(b).toEqual({ anthropic_version: 'bedrock-2023-05-31', system: 's', messages: [{ role: 'user', content: 'hi' }], max_tokens: 400 });
  });
  it('reads text and stream deltas', () => {
    expect(textOf({ content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }] })).toBe('ab');
    expect(deltaOf({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } })).toBe('x');
    expect(deltaOf({ type: 'message_stop' })).toBe('');
  });
});

describe('email transport', () => {
  it('chooses SES on AWS, Resend on Vercel, nothing without a sender', () => {
    expect(emailTransport({ EMAIL_PROVIDER: 'ses', EMAIL_FROM: 'a@b.c' })).toBe('ses');
    expect(emailTransport({ RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.c' })).toBe('resend');
    expect(emailTransport({ EMAIL_PROVIDER: 'ses' })).toBeNull();
    expect(emailTransport({})).toBeNull();
  });
});
