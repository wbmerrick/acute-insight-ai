import type { Request, Response } from 'express';
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { db } from '../../../../db/client.js';
import { practiceInvites, practiceMembers, user } from '../../../../db/schema.js';
import { requirePractice } from '../../../../lib/tenancy.js';
import { canManage } from '../../../../lib/practice.js';
import { logErr } from '../../../../lib/dispatch.js';

/** Members (everyone in the practice may see who else is) + pending invites (managers only). */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'member');
    if (!ctx) return;
    const members = await db
      .select({ userId: user.id, name: user.name, email: user.email, role: practiceMembers.role, mfa: user.twoFactorEnabled, joinedAt: practiceMembers.createdAt })
      .from(practiceMembers)
      .innerJoin(user, eq(user.id, practiceMembers.userId))
      .where(eq(practiceMembers.practiceId, ctx.practice.id))
      .orderBy(asc(practiceMembers.createdAt));
    const invites = canManage(ctx.role)
      ? await db
          .select({ id: practiceInvites.id, email: practiceInvites.email, role: practiceInvites.role, expiresAt: practiceInvites.expiresAt, createdAt: practiceInvites.createdAt })
          .from(practiceInvites)
          .where(and(eq(practiceInvites.practiceId, ctx.practice.id), isNull(practiceInvites.acceptedAt), gt(practiceInvites.expiresAt, new Date())))
          .orderBy(desc(practiceInvites.createdAt))
      : [];
    res.json({
      members: members.map((m) => ({ ...m, mfa: !!m.mfa, joinedAt: m.joinedAt ? m.joinedAt.toISOString() : null, you: m.userId === ctx.session.userId })),
      invites: invites.map((i) => ({ ...i, expiresAt: i.expiresAt.toISOString(), createdAt: i.createdAt ? i.createdAt.toISOString() : null })),
      role: ctx.role,
    });
  } catch (error) {
    logErr('practice.team.error', error);
    res.status(500).json({ error: 'Failed to load team' });
  }
}
