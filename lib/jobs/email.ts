export const RELAY_EMAIL_V2 = 2;

export function escapeEmailHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]!));
}

type Presentation = {
  subject: string;
  body: string;
  preview?: string;
  actionUrl?: string;
  actionLabel?: string;
};

function validActionUrl(value?: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? value : null;
  } catch { return null; }
}

export function renderFormattedEmail({ subject, body, preview, actionUrl, actionLabel }: Presentation) {
  const href = actionLabel?.trim() ? validActionUrl(actionUrl) : null;
  const escape = escapeEmailHtml;
  const wrapping = 'overflow-wrap:anywhere;word-break:break-word';
  const action = href && actionLabel ? `
    <p style="margin:24px 0 0"><a class="relay-action" href="${escape(href)}" style="display:inline-block;background:#226d52;color:#ffffff;padding:12px 18px;border-radius:6px;font-size:16px;line-height:24px;font-weight:700;text-decoration:none;${wrapping}">${escape(actionLabel)}</a></p>` : '';
  const textAction = href && actionLabel ? `\n\n${actionLabel}: ${href}` : '';
  const message = escape(body).replace(/\r\n|[\r\n]/g, '<br>');

  return {
    text: `Neander IT Service Desk\n\n${subject}\n\n${body}${textAction}`,
    html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(subject)}</title>
<style>.relay-action:focus{outline:3px solid #182225;outline-offset:3px}.relay-action:hover{text-decoration:underline!important}</style></head>
<body style="margin:0;background:#f7f8f5;color:#182225;font:16px/1.5 Arial,sans-serif">
<div aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escape(preview || subject)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;background:#f7f8f5;table-layout:fixed">
  <tr><td align="center" style="padding:24px 14px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:584px;table-layout:fixed;background:#ffffff;border:1px solid #d9dfd9;border-radius:12px">
      <tr><td style="padding:20px 22px;border-bottom:1px solid #d9dfd9;background:#eef5ef;color:#226d52">
        <span style="font-size:22px;line-height:28px;font-weight:700">Neander IT Service Desk</span>
        <span style="display:block;color:#485b53;font-size:13px;line-height:20px">Service desk</span>
      </td></tr>
      <tr><td style="padding:26px 22px 30px;${wrapping}">
        <h1 style="margin:0 0 16px;color:#182225;font-size:26px;line-height:1.25;${wrapping}">${escape(subject)}</h1>
        <div style="color:#283630;font-size:16px;line-height:1.6;white-space:pre-wrap;${wrapping}">${message}</div>${action}
      </td></tr>
      <tr><td style="padding:15px 22px;border-top:1px solid #d9dfd9;color:#485b53;font-size:13px;line-height:20px">Sent by Neander IT Service Desk.</td></tr>
    </table>
  </td></tr>
</table>
</body></html>`,
  };
}
