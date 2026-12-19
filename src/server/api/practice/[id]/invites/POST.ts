import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { db } from '../../../../db/client.js';
import { practiceInvites } from '../../../../db/schema.js';
import { requirePractice } from '../../../../lib/tenancy.js';
import { canGrant, isPracticeRole, hashInviteToken } from '../../../../lib/practice.js';
import { requireRecentAuth } from '../../../../lib/reauth.js';
import { sendEmail, emailAvailable, practiceInviteTemplate } from '../../../../lib/email.js';
import { audit } from '../../../../lib/audit.js';
import { logErr, publicBaseUrl } from '../../../../lib/dispatch.js';

const INVITE_DAYS = 7;

/**
 * Invite someone to the practice. Body: { email, role }.
 * The link is emailed when email is configured; it is always returned to the
 * inviter too, so a practice can share it another way. Granting access to
 * patient records is sensitive → step-up password confirmation.
 */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'manage');
    if (!ctx) return;
    if (!(await requireRecentAuth(req, res))) return;

    const { email, role } = (req.body ?? {}) as { email?: unknown; role?: unknown };
    const addr = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) || addr.length > 255) return res.status(400).json({ error: 'Enter a valid email' });
    if (!isPracticeRole(role)) return res.status(400).json({ error: 'Choose a role' });
    if (!canGrant(ctx.role, role)) return res.status(403).json({ error: 'Only an owner can add another owner' });

    const token = randomBytes(32).toString('base64url');
    const [invite] = await db
      .insert(practiceInvites)
      .values({
        practiceId: ctx.practice.id,
        email: addr,
        role,
        tokenHash: hashInviteToken(token),
        invitedBy: ctx.session.userId,
        expiresAt: new Date(Date.now() + INVITE_DAYS * 86400_000),
      })
      .returning({ id: practiceInvites.id });

    const url = `${publicBaseUrl(req)}/practice/join?token=${encodeURIComponent(token)}`;
    let emailed = false;
    if (emailAvailable()) {
      const t = practiceInviteTemplate(ctx.session.name, ctx.practice.name, role, url);
      emailed = await sendEmail(addr, t.subject, t.html, t.text);
    }
    audit(req, {
      action: 'practice.invite.create',
      actorUserId: ctx.session.userId,
      actorRole: ctx.session.isAdmin ? 'admin' : 'provider',
      resourceType: 'practice_invite',
      resourceId: invite.id,
      practiceId: ctx.practice.id,
      meta: { role, emailed },
    });
    res.status(201).json({ id: invite.id, url, emailed });
  } catch (error) {
    logErr('practice.invite.error', error);
    res.status(500).json({ error: 'Failed to create invite' });
  }
}
