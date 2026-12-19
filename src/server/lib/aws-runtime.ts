/**
 * AWS Lambda runtime helpers — pure where possible (tested in aws-runtime.test.ts).
 *
 * The Lambda receives three kinds of events:
 *   1. HTTP, from API Gateway (behind CloudFront)        → the Express app
 *   2. { source: 'acute-insight.cron', path }            → an hourly job, from EventBridge
 *   3. { source: 'acute-insight.task', task, ... }       → a one-off admin task (migrate, restore),
 *                                                          invoked directly with IAM — never reachable over HTTP
 */

/** The hourly jobs, and the only paths a cron event may hit. */
export const CRON_PATHS = ['/api/dispatch/sweep', '/api/companion/run', '/api/practice/billing/sweep'] as const;
export type CronPath = (typeof CRON_PATHS)[number];

export const TASKS = ['migrate', 'baseline', 'run-sql', 'seed-demo', 'health', 'counts', 'make-admin'] as const;
export type TaskName = (typeof TASKS)[number];

export interface CronEvent {
  source: 'acute-insight.cron';
  path: string;
}

export interface TaskEvent {
  source: 'acute-insight.task';
  task: string;
  /** run-sql: S3 key in OPS_BUCKET. baseline: last migration tag already in the database. seed-demo: owner email. */
  arg?: string;
}

export function isCronEvent(e: unknown): e is CronEvent {
  return !!e && typeof e === 'object' && (e as { source?: unknown }).source === 'acute-insight.cron';
}

export function isTaskEvent(e: unknown): e is TaskEvent {
  return !!e && typeof e === 'object' && (e as { source?: unknown }).source === 'acute-insight.task';
}

export function isCronPath(p: unknown): p is CronPath {
  return typeof p === 'string' && (CRON_PATHS as readonly string[]).includes(p);
}

/** An API Gateway v2 (HTTP API) event for a cron GET, so the job runs through the same Express route and auth as before. */
export function cronHttpEvent(path: CronPath, cronSecret: string) {
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: path,
    rawQueryString: '',
    headers: { authorization: `Bearer ${cronSecret}`, host: 'internal.cron', 'x-forwarded-proto': 'https' },
    requestContext: {
      http: { method: 'GET', path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'eventbridge-cron' },
      requestId: `cron-${Date.now()}`,
      stage: '$default',
      timeEpoch: Date.now(),
    },
    isBase64Encoded: false,
  };
}

type Headers = Record<string, string | undefined>;

export type OriginCheck = { ok: true; headers: Headers } | { ok: false };

/**
 * HTTP events must have come through CloudFront: it adds a shared secret header
 * (x-origin-verify), the viewer's real address (x-real-ip) and the site's host
 * (x-forwarded-host). A request straight to the API Gateway URL has no secret
 * and is refused, so x-real-ip can be trusted for rate limiting. The secret is
 * stripped before the app sees the request, and Host is restored so the app's
 * same-origin (CSRF) check compares against the real site.
 */
export function checkOrigin(headers: Headers | undefined, expected: string | undefined): OriginCheck {
  const h: Headers = { ...(headers ?? {}) };
  if (expected) {
    if (h['x-origin-verify'] !== expected) return { ok: false };
  }
  delete h['x-origin-verify'];
  if (h['x-forwarded-host']) h.host = h['x-forwarded-host'];
  return { ok: true, headers: h };
}

/**
 * Merge a JSON secret into the environment. DB_* keys the stack sets are never
 * overwritten by the app secret; empty strings are ignored so a half-filled
 * secret can't blank a value.
 */
export function mergeSecret(env: Record<string, string | undefined>, json: string, protect: string[] = []): string[] {
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  } catch {
    return [];
  }
  if (!obj || typeof obj !== 'object') return [];
  const set: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(k) || protect.includes(k)) continue;
    if (typeof v !== 'string' || v === '') continue;
    env[k] = v;
    set.push(k);
  }
  return set;
}

/** The RDS-generated secret → the discrete DB_* variables the app's config reads. */
export function dbEnvFromRdsSecret(json: string): Record<string, string> | null {
  try {
    const s = JSON.parse(json) as { username?: string; password?: string; host?: string; port?: number | string; dbname?: string };
    if (!s.username || !s.password || !s.host) return null;
    return { DB_USER: s.username, DB_PASS: s.password, DB_HOST: s.host, DB_PORT: String(s.port ?? 5432), DB_NAME: s.dbname ?? 'acute_insight' };
  } catch {
    return null;
  }
}

/**
 * A data-only pg_dump (--data-only --column-inserts) → statements node-postgres can run:
 * psql meta-commands (\connect, \restrict) dropped, and foreign-key triggers paused for
 * the load (session_replication_role, allowed for the RDS owner) so table order can't fail it.
 */
export function sqlForPg(dump: string): string {
  const body = dump
    .split('\n')
    .filter((l) => !l.startsWith('\\'))
    .join('\n');
  return `SET session_replication_role = replica;\n${body}\nSET session_replication_role = DEFAULT;`;
}

/**
 * serverless-http settings for the Express app.
 *
 * - binary: response types sent base64 so API Gateway delivers the bytes intact
 *   (Ace's Polly voice is audio/mpeg).
 * - request: serverless-http builds a request whose fake socket is unreadable and
 *   pre-fills req.body with the raw Buffer. Express 5's body parsers take that as
 *   "already read" and skip, so JSON would reach handlers as a Buffer. Reopening
 *   the socket and clearing body lets express.json()/raw() read the stream (which
 *   replays the exact bytes — Stripe's signature check still sees them raw).
 */
export const LAMBDA_HTTP_OPTIONS = {
  binary: ['image/*', 'font/*', 'audio/*', 'application/pdf', 'application/octet-stream'],
  request(req: unknown) {
    const r = req as { socket?: { readable?: boolean }; body?: unknown };
    if (r.socket) r.socket.readable = true;
    delete r.body;
  },
};
