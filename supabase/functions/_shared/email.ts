// Corporate email shell — wraps a staff-edited plain-text MESSAGE in the branded
// V. J. Desai & Co. layout (letterhead, details box, signature, footer, status
// pill). This is the single source of truth for what a sent email looks like;
// send-gst-email calls it at send time. Keep in sync with the mirror copy at
// src/lib/emailTemplate.ts (used only for the editor preview).

import { FIRM } from './firm.ts';

const escHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
import { docLinkOrigin, docLinkPath } from './docLink.ts';

type EmailVars = Record<string, string | null | undefined>;

// A stored file is linked by its short link, never by its storage address.
const docLink = (url: string): string => {
  const p = docLinkPath(url, (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get('SUPABASE_URL') ?? '');
  return p && docLinkOrigin() ? `${docLinkOrigin()}${p}` : url;
};

interface ShellMeta {
  accent: string;
  pill?: { text: string; bg: string; fg: string };
  box: { bg: string; border: string; label: string };
}

const SHELL: Record<string, ShellMeta> = {
  reminder_1: { accent: '#c9a227', box: { bg: '#f8fafc', border: '#e2e8f0', label: '#64748b' } },
  reminder_2: { accent: '#d97706', pill: { text: 'Data Pending', bg: '#fef3c7', fg: '#92400e' }, box: { bg: '#fffbeb', border: '#fde68a', label: '#78716c' } },
  reminder_final: { accent: '#dc2626', pill: { text: 'Urgent &middot; Final Reminder', bg: '#fee2e2', fg: '#b91c1c' }, box: { bg: '#fef2f2', border: '#fecaca', label: '#7f1d1d' } },
  confirmation: { accent: '#16a34a', pill: { text: '&#10003; Filed Successfully', bg: '#dcfce7', fg: '#166534' }, box: { bg: '#f0fdf4', border: '#bbf7d0', label: '#15803d' } },
  confirmation_nil: { accent: '#16a34a', pill: { text: '&#10003; Nil Return Filed', bg: '#dcfce7', fg: '#166534' }, box: { bg: '#f0fdf4', border: '#bbf7d0', label: '#15803d' } },
  notice_alert: { accent: '#7c3aed', pill: { text: 'Notice Alert', bg: '#ede9fe', fg: '#5b21b6' }, box: { bg: '#faf5ff', border: '#ddd6fe', label: '#6b21a8' } },
  notice_alert_soon: { accent: '#d97706', pill: { text: 'Due soon &middot; Notice Alert', bg: '#fef3c7', fg: '#92400e' }, box: { bg: '#fffbeb', border: '#fde68a', label: '#78716c' } },
  bills_not_in_books: { accent: '#d97706', pill: { text: 'Action needed &middot; Books update', bg: '#fef3c7', fg: '#92400e' }, box: { bg: '#fffbeb', border: '#fde68a', label: '#78716c' } },
  notice_alert_critical: { accent: '#dc2626', pill: { text: 'Urgent &middot; Notice Alert', bg: '#fee2e2', fg: '#b91c1c' }, box: { bg: '#fef2f2', border: '#fecaca', label: '#7f1d1d' } },
  client_password_reset: { accent: '#0f2b46', pill: { text: 'Password reset', bg: '#e0e7ff', fg: '#1e3a8a' }, box: { bg: '#f8fafc', border: '#e2e8f0', label: '#64748b' } },
  // The engagement letter for e-signature, its code and its signed copy (Edge Function engagement-letter).
  engagement_letter: { accent: '#c9a227', pill: { text: 'Engagement letter &middot; for your e-signature', bg: '#e0e7ff', fg: '#1e3a8a' }, box: { bg: '#f8fafc', border: '#e2e8f0', label: '#64748b' } },
  engagement_letter_code: { accent: '#0f2b46', pill: { text: 'Signing code', bg: '#e0e7ff', fg: '#1e3a8a' }, box: { bg: '#f8fafc', border: '#e2e8f0', label: '#64748b' } },
  engagement_letter_signed: { accent: '#16a34a', pill: { text: '&#10003; Engagement letter signed', bg: '#dcfce7', fg: '#166534' }, box: { bg: '#f0fdf4', border: '#bbf7d0', label: '#15803d' } },
};

export function buildEmailHtml(opts: { key: string; kind: string; message: string; vars: EmailVars }): string {
  const { key, kind, vars } = opts;
  // Notice alerts store their rule's own template key (an email_templates row); the
  // shell style comes from render_vars._shell (set by days left), defaulting to the
  // standard alert shell.
  const meta = SHELL[key]
    ?? (kind === 'notice_alert' ? SHELL[String(vars._shell ?? '')] ?? SHELL.notice_alert : SHELL.reminder_1);
  const g = (k: string) => (vars[k] ?? '').toString().trim();
  // Alerts to staff (render_vars._audience = 'internal'): no client greeting and no
  // signature; a headline, an "Open notice" button and the facts, once.
  const internal = kind === 'notice_alert' && g('_audience') === 'internal';
  // A client's password reset link (client-password-reset) gets the button too.
  const resetLink = kind === 'client_password_reset';
  // An engagement letter's e-mails: a button to its page and the letter's facts.
  const letter = kind === 'engagement_letter' || kind === 'engagement_letter_code' || kind === 'engagement_letter_signed';
  const tone = g('_tone');
  const toneColor = tone === 'urgent' ? '#b91c1c' : tone === 'soon' ? '#b45309' : '#0f2b46';

  const rows: Array<[string, string]> = [];
  if (internal) {
    // Lists (the morning list, the overdue list) have no single notice: no box.
    if (g('client_name') || g('reference_number')) {
      rows.push(['Client', g('client_name')]);
      rows.push(['GSTIN', g('gstin')]);
      rows.push(['Notice', g('notice_type')]);
      rows.push(['Reference', g('reference_number')]);
      rows.push(['Demand', g('amount')]);
      rows.push(['Stage', g('stage')]);
      rows.push(['Owner', g('owner_name') || (g('stage') ? 'Nobody yet' : '')]);
      if (g('due_date')) rows.push(['Reply due', [g('due_date'), g('due_words')].filter(Boolean).join(' &middot; ')]);
      rows.push(['Hearing', g('hearing_date')]);
      rows.push(['Priority', g('priority')]);
    }
  } else {
    rows.push(['GSTIN', g('gstin')]);
    if (resetLink) {
      rows.push(['User ID', g('user_id')]);
      rows.push(['Link valid for', g('valid_for')]);
    } else if (letter) {
      rows.push(['Letter', g('letter')]);
      rows.push(['Signed by', g('signed_by')]);
      rows.push(['Signed on', g('signed_on')]);
      rows.push(['Reference', g('letter_ref')]);
      rows.push(['Valid until', g('valid_until')]);
    } else if (kind === 'notice_alert') {
      rows.push(['Type', g('notice_type')]);
      rows.push(['Reference', g('reference_number')]);
      if (g('due_date')) rows.push(['Due Date', g('due_date')]);
      if (g('days_remaining')) rows.push(['Days Remaining', g('days_remaining')]);
      if (g('hearing_date')) rows.push(['Hearing Date', g('hearing_date')]);
      if (g('priority')) rows.push(['Priority', g('priority')]);
    } else if (kind === 'bills_not_in_books') {
      // Import 2B's bills not in books: the list itself is the attachment.
      rows.push(['Period', g('period')]);
      rows.push(['Documents', g('bill_count')]);
      rows.push(['ITC involved', g('itc_total')]);
      rows.push(['Reply by', g('reply_by')]);
    } else {
      rows.push(['Return', key === 'confirmation_nil' ? `NIL ${g('return_type')}`.trim() : g('return_type')]);
      rows.push(['Period', g('period')]);
      if (kind === 'confirmation') {
        rows.push(['ARN', g('arn')]);
        rows.push(['Filed on', g('filing_date')]);
      } else {
        rows.push(['Filing due', g('due_date')]);
      }
    }
  }
  const dueColor = key === 'reminder_final' ? '#dc2626' : '#b45309';
  const rowColor = (label: string) =>
    label === 'Filing due' || label === 'Reply by' ? `color:${dueColor};` : label === 'Reply due' && (tone === 'urgent' || tone === 'soon') ? `color:${toneColor};` : '';
  const detailRows = rows
    .filter(([, val]) => val && val !== '')
    .map(([label, val]) =>
      `<tr><td style="padding:3px 0;color:${meta.box.label};width:110px;">${label}</td><td style="padding:3px 0;font-weight:600;${rowColor(label)}">${val}</td></tr>`,
    )
    .join('');

  // The button replaces the template's own text link, so it is not said twice.
  let message = opts.message;
  if (internal && g('cta_url') && vars.link_html) message = message.split(String(vars.link_html)).join('');
  const paras = message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px;">${p.replace(/\n/g, '<br>')}</p>`)
    .join('');

  const pill = meta.pill
    ? `<span style="display:inline-block;background:${meta.pill.bg};color:${meta.pill.fg};font-size:11px;font-weight:700;letter-spacing:.5px;padding:4px 10px;border-radius:99px;text-transform:uppercase;margin-bottom:14px;">${meta.pill.text}</span>`
    : '';
  const headline = internal && g('headline')
    ? `<p style="margin:0 0 12px;font-size:16px;font-weight:700;color:${toneColor};">${g('headline')}</p>`
    : '';
  const cta = (internal || resetLink || letter) && g('cta_url')
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr>
<td style="background:#0f2b46;border-radius:6px;"><a href="${g('cta_url')}" style="display:inline-block;padding:10px 18px;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;">${g('cta_label') || 'Open in GST Keeper'}</a></td>
${g('pdf_url') ? `<td style="padding-left:16px;"><a href="${docLink(g('pdf_url'))}" style="color:#0f2b46;font-size:13px;">Notice PDF</a></td>` : ''}
</tr></table>`
    : '';

  const firmName = g('firm_name') || escHtml(FIRM.name);
  const firmEmail = g('firm_email') || escHtml(FIRM.email);
  const staff = g('staff_name') || escHtml(FIRM.team);
  const contact = g('contact_person') || g('client_name') || 'Sir/Madam';
  const greeting = internal ? '' : `<p style="margin:0 0 14px;">Dear ${contact},</p>`;
  const signature = internal ? '' : `<p style="margin:0 0 6px;">Warm regards,</p>
<p style="margin:0 0 1px;font-weight:600;color:#0f2b46;">${staff}</p>
<p style="margin:0 0 20px;color:#475569;font-size:13px;">${firmName}</p>`;
  const footer = internal
    ? `${firmName} &nbsp;&middot;&nbsp; Automated alert from GST Keeper.`
    : `${firmName} &nbsp;&middot;&nbsp; <a href="mailto:${firmEmail}" style="color:#0f2b46;text-decoration:none;">${firmEmail}</a><br>Automated message from our GST compliance desk.`;

  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f4;margin:0;padding:24px 0;font-family:'Segoe UI',Arial,sans-serif;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
<tr><td style="height:4px;background:${meta.accent};font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="background:#0f2b46;padding:22px 28px;">
<div style="color:#ffffff;font-size:20px;font-weight:700;letter-spacing:.3px;">${firmName}</div>
<div style="color:#9fb3c8;font-size:11px;letter-spacing:2px;text-transform:uppercase;margin-top:3px;">${escHtml(FIRM.designation)} &nbsp;&middot;&nbsp; GST Compliance Desk</div>
</td></tr>
<tr><td style="padding:28px 28px 6px 28px;color:#1f2937;font-size:14px;line-height:1.6;">
${pill}
${headline}
${greeting}
${cta}
${detailRows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${meta.box.bg};border:1px solid ${meta.box.border};border-radius:6px;margin:4px 0 18px;">
<tr><td style="padding:14px 16px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;color:#334155;">${detailRows}</table></td></tr>
</table>` : ''}
${paras}
${kind === 'bills_not_in_books' && vars.table_html ? String(vars.table_html) : ''}
${signature}
</td></tr>
<tr><td style="background:#f1f5f9;padding:15px 28px;border-top:1px solid #e2e8f0;">
<div style="font-size:12px;color:#64748b;line-height:1.5;">${footer}</div>
</td></tr>
</table>
</td></tr>
</table>`;
}
