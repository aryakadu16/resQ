import { env } from '../config/env';

export interface SendInvitationEmailInput {
  to: string;
  businessName: string;
  role: string;
  inviterName: string;
  acceptUrl: string;
  expiresAt: Date;
}

export type EmailSendResult =
  | { status: 'sent'; providerId?: string }
  | { status: 'not_configured'; error: string }
  | { status: 'failed'; error: string };

export async function sendInvitationEmail(
  input: SendInvitationEmailInput
): Promise<EmailSendResult> {
  if (!env.RESEND_API_KEY || !env.INVITATION_FROM_EMAIL) {
    return {
      status: 'not_configured',
      error: 'Email delivery is not configured (missing RESEND_API_KEY or INVITATION_FROM_EMAIL).',
    };
  }

  const expiryStr = input.expiresAt.toISOString().slice(0, 10);
  const subject = `You're invited to join ${input.businessName} on RESQ`;
  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;color:#1F2E2A;line-height:1.5;">
      <h2 style="color:#263B36;">Join ${input.businessName} on RESQ</h2>
      <p><strong>${input.inviterName}</strong> has invited you as <strong>${input.role}</strong>.</p>
      <p style="margin:24px 0;">
        <a href="${input.acceptUrl}" style="background:#B66B4E;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block;">
          Accept Invitation
        </a>
      </p>
      <p style="font-size:13px;color:#556661;">
        This invitation expires on ${expiryStr}. If you did not expect this email, you can safely ignore it.
      </p>
    </div>
  `;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.INVITATION_FROM_EMAIL,
        to: [input.to],
        subject,
        html,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) {
      return {
        status: 'failed',
        error: data?.message || `Email provider rejected request (HTTP ${res.status}).`,
      };
    }
    return { status: 'sent', providerId: data?.id };
  } catch (err: any) {
    return {
      status: 'failed',
      error: err?.message || 'Network error while contacting email provider.',
    };
  }
}