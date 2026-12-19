import type { Request, Response } from 'express';
import { asc, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { practiceMembers, practices } from '../../db/schema.js';
import { requireSession } from '../../lib/session.js';
import { logErr } from '../../lib/dispatch.js';

/** The practices the signed-in user belongs to (platform admins: every practice). */
export default async function handler(req: Request, res: Response) {
  try {
    const session = await requireSession(req, res, 'clinical');
    if (!session) return;
    const cols = { id: practices.id, slug: practices.slug, name: practices.name, status: practices.status, isDemo: practices.isDemo };
    const rows = session.isAdmin
      ? (await db.select(cols).from(practices).orderBy(asc(practices.name))).map((p) => ({ ...p, role: 'owner' as const, platformAdmin: true }))
      : (
          await db
            .select({ ...cols, role: practiceMembers.role })
            .from(practiceMembers)
            .innerJoin(practices, eq(practices.id, practiceMembers.practiceId))
            .where(eq(practiceMembers.userId, session.userId))
            .orderBy(asc(practices.name))
        ).map((p) => ({ ...p, platformAdmin: false }));
    res.json({ practices: rows });
  } catch (error) {
    logErr('practice.list.error', error);
    res.status(500).json({ error: 'Failed to load practices' });
  }
}
