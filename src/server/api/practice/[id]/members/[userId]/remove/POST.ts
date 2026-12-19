import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../../../../../db/client.js';
import { practiceInvites, practiceMembers } from '../../../../../../db/schema.js';
import { requirePractice } from '../../../../../../lib/tenancy.js';
import { requireRecentAuth } from '../../../../../../lib/reauth.js';
import { audit } from '../../../../../../lib/audit.js';
import { logErr } from '../../../../../../lib/dispatch.js';

/**
 * Remove a member (or, with userId = "invite-<id>", revoke a pending invite).
 * An admin cannot remove an owner, and the last owner can never be removed.
 */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'manage');
    if (!ctx) return;
    if (!(await requireRecentAuth(req, res))) return;
    const target = String(req.params.userId ?? '');

    if (target.startsWith('invite-')) {
      const inviteId = Number(target.slice('invite-'.length));
      if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'Invalid invite' });
      const [gone] = await db
        .update(practiceInvites)
        .set({ expiresAt: new Date() })
        .where(and(eq(practiceInvites.id, inviteId), eq(practiceInvites.practiceId, ctx.practice.id)))
        .returning({ id: practiceInvites.id });
      if (!gone) return res.status(404).json({ error: 'Invite not found' });
      audit(req, { action: 'practice.invite.revoke', actorUserId: ctx.session.userId, actorRole: 'provider', resourceType: 'practice_invite', resourceId: inviteId, practiceId: ctx.practice.id });
      return res.json({ ok: true });
    }

    const removed = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ userId: practiceMembers.userId, role: practiceMembers.role })
        .from(practiceMembers)
        .where(eq(practiceMembers.practiceId, ctx.practice.id))
        .for('update');
      const t = rows.find((r) => r.userId === target);
      if (!t) return { status: 404 as const, error: 'Member not found' };
      if (t.role === 'owner' && ctx.role !== 'owner') return { status: 403 as const, error: 'Only an owner can remove an owner' };
      if (t.role === 'owner' && rows.filter((r) => r.role === 'owner').length <= 1) return { status: 409 as const, error: 'A practice needs at least one owner' };
      await tx.delete(practiceMembers).where(and(eq(practiceMembers.practiceId, ctx.practice.id), eq(practiceMembers.userId, target)));
      return { status: 200 as const, role: t.role };
    });
    if (removed.status !== 200) return res.status(removed.status).json({ error: removed.error });

    // Signed-in sessions of the removed member lose access on their next request:
    // every practice read re-checks membership. Nothing is cached.
    audit(req, { action: 'practice.member.remove', actorUserId: ctx.session.userId, actorRole: ctx.session.isAdmin ? 'admin' : 'provider', resourceType: 'user', resourceId: target, practiceId: ctx.practice.id, meta: { role: removed.role } });
    res.json({ ok: true });
  } catch (error) {
    logErr('practice.member.remove.error', error);
    res.status(500).json({ error: 'Failed to remove member' });
  }
}
