import type { Request, Response } from 'express';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db } from '../../../../db/client.js';
import { practiceInvites, practiceMembers, practices } from '../../../../db/schema.js';
import { requireSession } from '../../../../lib/session.js';
import { audit } from '../../../../lib/audit.js';
import { hashInviteToken } from '../../../../lib/practice.js';
import { logErr } from '../../../../lib/dispatch.js';

/**
 * Accept a practice invite. Body: { token }.
 * The signed-in account's email must match the invited address, so a forwarded
 * or leaked link can't be used by someone else. Single use, expires in 7 days.
 */
export default async function handler(req: Request, res: Response) {
  try {
    const session = await requireSession(req, res, 'clinical');
    if (!session) return;
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token || token.length > 200) return res.status(400).json({ error: 'Invalid invite link' });

    const result = await db.transaction(async (tx) => {
      const [inv] = await tx
        .select({ id: practiceInvites.id, practiceId: practiceInvites.practiceId, email: practiceInvites.email, role: practiceInvites.role })
        .from(practiceInvites)
        .where(and(eq(practiceInvites.tokenHash, hashInviteToken(token)), isNull(practiceInvites.acceptedAt), gt(practiceInvites.expiresAt, new Date())))
        .for('update')
        .limit(1);
      if (!inv) return { status: 404 as const, error: 'This invite has expired or was already used. Ask the practice to send a new one.' };
      if (inv.email.toLowerCase() !== session.email.toLowerCase()) {
        return { status: 403 as const, error: `This invite was sent to a different email address. Sign in with that address to accept it.` };
      }
      const [existing] = await tx
        .select({ role: practiceMembers.role })
        .from(practiceMembers)
        .where(and(eq(practiceMembers.practiceId, inv.practiceId), eq(practiceMembers.userId, session.userId)))
        .limit(1);
      if (!existing) await tx.insert(practiceMembers).values({ practiceId: inv.practiceId, userId: session.userId, role: inv.role });
      await tx.update(practiceInvites).set({ acceptedAt: new Date(), acceptedBy: session.userId }).where(eq(practiceInvites.id, inv.id));
      const [p] = await tx.select({ id: practices.id, name: practices.name }).from(practices).where(eq(practices.id, inv.practiceId)).limit(1);
      return { status: 200 as const, practice: p, role: existing?.role ?? inv.role, inviteId: inv.id };
    });

    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    audit(req, { action: 'practice.invite.accept', actorUserId: session.userId, actorRole: 'provider', resourceType: 'practice_invite', resourceId: result.inviteId, practiceId: result.practice?.id ?? null, meta: { role: result.role } });
    res.json({ ok: true, practice: result.practice, role: result.role });
  } catch (error) {
    logErr('practice.invite.accept.error', error);
    res.status(500).json({ error: 'Failed to accept invite' });
  }
}
