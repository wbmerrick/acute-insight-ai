/**
 * AWS Lambda entry. `npm run build:lambda` bundles this into dist/lambda/index.mjs;
 * infra/ deploys it behind API Gateway + CloudFront. (Vercel keeps using vercel-entry.ts.)
 *
 * Cold start: secrets are read from Secrets Manager into process.env BEFORE the
 * app is imported, so every module sees a complete environment.
 */
import type { APIGatewayProxyEventV2, Context } from 'aws-lambda';
import serverlessHttp from 'serverless-http';
import { randomBytes } from 'node:crypto';
import {
  checkOrigin,
  cronHttpEvent,
  dbEnvFromRdsSecret,
  isCronEvent,
  isCronPath,
  isTaskEvent,
  mergeSecret,
  sqlForPg,
  TASKS,
  type TaskEvent,
} from './lib/aws-runtime';

let ready: Promise<ReturnType<typeof serverlessHttp>> | null = null;

async function readSecret(arn: string): Promise<string> {
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: arn }));
  return out.SecretString ?? '';
}

/**
 * Two functions share this bundle (infra sets LAMBDA_ROLE):
 *   api — serves HTTP + hourly jobs, connects as the restricted acute_app role (APP_DB_SECRET_ARN)
 *   ops — runs admin tasks only, connects as the database owner (DB_SECRET_ARN); never on the internet
 */
async function boot() {
  const env = process.env as Record<string, string | undefined>;
  if (env.APP_DB_SECRET_ARN) {
    const s = JSON.parse(await readSecret(env.APP_DB_SECRET_ARN)) as { password?: string };
    if (!s.password) throw new Error('App database secret is missing its password');
    Object.assign(env, { DB_USER: 'acute_app', DB_PASS: s.password });
  }
  if (env.LAMBDA_ROLE === 'ops' && env.DB_SECRET_ARN) {
    const db = dbEnvFromRdsSecret(await readSecret(env.DB_SECRET_ARN));
    if (!db) throw new Error('Database secret is missing fields');
    Object.assign(env, db);
  }
  if (env.APP_SECRET_ARN) mergeSecret(env, await readSecret(env.APP_SECRET_ARN), ['DB_USER', 'DB_PASS', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'ORIGIN_VERIFY', 'LAMBDA_ROLE']);
  // Hourly jobs arrive in-process (EventBridge → this function), so the cron bearer
  // only has to match itself; a random per-instance value keeps the routes closed to the internet.
  if (!env.CRON_SECRET) env.CRON_SECRET = randomBytes(32).toString('hex');
  const { default: app } = await import('./app');
  return serverlessHttp(app, { binary: ['image/*', 'font/*', 'application/pdf', 'application/octet-stream'] });
}

function app() {
  if (!ready) ready = boot().catch((err) => { ready = null; throw err; });
  return ready;
}

async function runTask(e: TaskEvent): Promise<unknown> {
  if (process.env.LAMBDA_ROLE !== 'ops') return { ok: false, error: 'admin tasks run only on the ops function' };
  if (!(TASKS as readonly string[]).includes(e.task)) return { ok: false, error: `unknown task ${e.task}` };
  await app(); // environment loaded
  const { getDatabaseCredentials } = await import('./db/config');
  const pg = (await import('pg')).default;
  const cfg = getDatabaseCredentials();
  const client = new pg.Client({ host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database, ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined });
  await client.connect();
  try {
    if (e.task === 'health') {
      const r = await client.query('select now() as now, current_database() as db');
      return { ok: true, ...r.rows[0] };
    }
    if (e.task === 'migrate' || e.task === 'baseline') {
      const { readMigrationFiles } = await import('drizzle-orm/migrator');
      const migrations = readMigrationFiles({ migrationsFolder: new URL('./drizzle', import.meta.url).pathname });
      await client.query('create schema if not exists drizzle');
      await client.query('create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
      const last = await client.query('select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1');
      const lastAt = Number(last.rows[0]?.created_at ?? 0);
      if (e.task === 'baseline') {
        // A database restored from Supabase already has the schema: record migrations up to `arg` as applied.
        const { readFileSync } = await import('node:fs');
        const journal = JSON.parse(readFileSync(new URL('./drizzle/meta/_journal.json', import.meta.url), 'utf8')) as { entries: { idx: number; tag: string; when: number }[] };
        const upTo = journal.entries.find((j) => j.tag === e.arg);
        if (!upTo) return { ok: false, error: `no migration tagged ${e.arg}` };
        const mark = migrations.filter((m) => m.folderMillis <= upTo.when && m.folderMillis > lastAt);
        for (const m of mark) await client.query('insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)', [m.hash, m.folderMillis]);
        return { ok: true, marked: mark.length };
      }
      const pending = migrations.filter((m) => m.folderMillis > lastAt);
      for (const m of pending) {
        await client.query('begin');
        try {
          for (const stmt of m.sql) if (stmt.trim()) await client.query(stmt);
          await client.query('insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)', [m.hash, m.folderMillis]);
          await client.query('commit');
        } catch (err) {
          await client.query('rollback');
          throw err;
        }
      }
      // Roles + row-level security, idempotent (db/roles-and-rls.sql, bundled beside this file).
      const { readFileSync } = await import('node:fs');
      await client.query(readFileSync(new URL('./roles-and-rls.sql', import.meta.url), 'utf8'));
      // The api function logs in as acute_app with the generated password in APP_DB_SECRET_ARN.
      if (process.env.APP_DB_SECRET_ARN) {
        const appPass = (JSON.parse(await readSecret(process.env.APP_DB_SECRET_ARN)) as { password?: string }).password;
        if (appPass) await client.query(`alter role acute_app password ${client.escapeLiteral(appPass)}`);
      }
      return { ok: true, applied: pending.length };
    }
    if (e.task === 'counts') {
      const tables = await client.query(`select tablename from pg_tables where schemaname = 'public' order by tablename`);
      const counts: Record<string, number> = {};
      for (const { tablename } of tables.rows as { tablename: string }[]) {
        const r = await client.query(`select count(*)::int as n from public.${client.escapeIdentifier(tablename)}`);
        counts[tablename] = r.rows[0].n;
      }
      return { ok: true, counts };
    }
    if (e.task === 'make-admin') {
      // Grants Acute Insight platform-admin rights to an existing account (sign up first).
      const email = (e.arg ?? '').trim().toLowerCase();
      if (!email.includes('@')) return { ok: false, error: 'make-admin needs arg = the account email' };
      const r = await client.query(`update "user" set is_admin = true where lower(email) = $1 returning id`, [email]);
      if (r.rowCount === 0) return { ok: false, error: `no account with email ${email}; sign up on the site first` };
      return { ok: true, admin: email };
    }
    if (e.task === 'run-sql') {
      // Restore: a data-only pg_dump (--data-only --column-inserts) uploaded to the ops bucket,
      // loaded into the schema `migrate` built. Refuses a database that already has accounts.
      if (!e.arg || !process.env.OPS_BUCKET) return { ok: false, error: 'arg (S3 key) and OPS_BUCKET required' };
      // Only into an empty database: restored ids would collide with any rows already there
      // (test sign-ups, or the demo clinic — run seed-demo AFTER the restore).
      const existing = await client.query(`select (select count(*) from "user")::int as users, (select count(*) from intake_sessions)::int as intakes`);
      const { users, intakes } = existing.rows[0] as { users: number; intakes: number };
      if (users > 0 || intakes > 0) return { ok: false, error: `refusing to load into a non-empty database (${users} accounts, ${intakes} intakes). Restore first, then seed-demo and testing.` };
      const { S3Client, GetObjectCommand } = await import('@aws-sdk/client-s3');
      const obj = await new S3Client({}).send(new GetObjectCommand({ Bucket: process.env.OPS_BUCKET, Key: e.arg }));
      const sql = sqlForPg((await obj.Body?.transformToString('utf8')) ?? '');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      }
      return { ok: true, bytes: sql.length };
    }
    if (e.task === 'seed-demo') {
      const { seedDemo } = await import('./lib/demo-seed');
      return { ok: true, ...(await seedDemo(e.arg)) };
    }
    return { ok: false, error: 'unreachable' };
  } finally {
    await client.end();
  }
}

export const handler = async (event: unknown, context: Context) => {
  if (isTaskEvent(event)) {
    try {
      return await runTask(event);
    } catch (err) {
      console.error(JSON.stringify({ event: 'task.error', task: event.task, error: err instanceof Error ? err.message : String(err) }));
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  if (process.env.LAMBDA_ROLE === 'ops') return { ok: false, error: 'the ops function takes admin tasks only' };
  const run = await app();
  if (isCronEvent(event)) {
    if (!isCronPath(event.path) || !process.env.CRON_SECRET) return { ok: false, error: 'bad cron path or no CRON_SECRET' };
    const res = (await run(cronHttpEvent(event.path, process.env.CRON_SECRET), context)) as { statusCode?: number; body?: string };
    console.log(JSON.stringify({ event: 'cron.run', path: event.path, status: res.statusCode }));
    return { ok: (res.statusCode ?? 500) < 400, status: res.statusCode };
  }
  const http = event as APIGatewayProxyEventV2;
  const origin = checkOrigin(http.headers, process.env.ORIGIN_VERIFY);
  if (!origin.ok) return { statusCode: 403, headers: { 'content-type': 'application/json' }, body: '{"error":"Forbidden"}' };
  return run({ ...http, headers: origin.headers }, context);
};
