const createHttpError = require('../utils/httpError');

const RESEND_API_URL = 'https://api.resend.com/emails';
const DEFAULT_FROM = 'Degustazione di Vino <noreply@degustazione.app>';
const SUPPORTED_EMAIL_LANGS = new Set(['uk', 'en', 'it']);

const escapeHtml = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const resolveEmailLang = (lang) => {
  const normalized = String(lang || '').toLowerCase();
  return SUPPORTED_EMAIL_LANGS.has(normalized) ? normalized : 'en';
};

const isEmailConfigured = () => Boolean(process.env.RESEND_API_KEY?.trim());

const getFromAddress = () =>
  process.env.RESEND_FROM?.trim() || DEFAULT_FROM;

const sendEmail = async ({ to, subject, html, text }) => {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw createHttpError(503, 'Email service is not configured');
  }

  const response = await fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: getFromAddress(),
      to: Array.isArray(to) ? to : [to],
      subject,
      html,
      text,
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerMessage =
      typeof payload?.message === 'string' && payload.message.trim()
        ? payload.message.trim()
        : `Resend request failed with status ${response.status}`;
    console.error('Resend email error:', {
      status: response.status,
      message: providerMessage,
    });
    throw createHttpError(502, 'Failed to send email');
  }

  return payload;
};

const RESET_COPY = {
  uk: {
    subject: 'Відновлення пароля — Degustazione di Vino',
    greeting: (name) => `Вітаємо${name ? `, ${name}` : ''}!`,
    intro:
      'Ми отримали запит на відновлення пароля для вашого акаунту в Degustazione di Vino.',
    cta: 'Скинути пароль',
    ttlNote: (minutes) => `Посилання дійсне протягом ${minutes} хвилин.`,
    fallback: 'Якщо кнопка не працює, скопіюйте та вставте це посилання в браузер:',
    ignore:
      'Якщо ви не надсилали цей запит, просто проігноруйте лист — ваш пароль залишиться без змін.',
  },
  en: {
    subject: 'Reset your password — Degustazione di Vino',
    greeting: (name) => `Hello${name ? `, ${name}` : ''}!`,
    intro:
      'We received a request to reset the password for your Degustazione di Vino account.',
    cta: 'Reset password',
    ttlNote: (minutes) => `This link is valid for ${minutes} minutes.`,
    fallback: 'If the button does not work, copy and paste this link into your browser:',
    ignore:
      'If you did not request a password reset, you can safely ignore this email.',
  },
  it: {
    subject: 'Reimposta la tua password — Degustazione di Vino',
    greeting: (name) => `Ciao${name ? `, ${name}` : ''}!`,
    intro:
      'Abbiamo ricevuto una richiesta per reimpostare la password del tuo account Degustazione di Vino.',
    cta: 'Reimposta password',
    ttlNote: (minutes) => `Questo link è valido per ${minutes} minuti.`,
    fallback: 'Se il pulsante non funziona, copia e incolla questo link nel browser:',
    ignore:
      'Se non hai richiesto il ripristino della password, puoi ignorare questa email.',
  },
};

const CHANGED_COPY = {
  uk: {
    subject: 'Пароль змінено — Degustazione di Vino',
    greeting: (name) => `Вітаємо${name ? `, ${name}` : ''}!`,
    body: 'Пароль до вашого акаунту Degustazione di Vino щойно було успішно змінено.',
    security:
      'Якщо це були не ви, негайно скористайтеся відновленням пароля на сторінці входу.',
  },
  en: {
    subject: 'Your password was changed — Degustazione di Vino',
    greeting: (name) => `Hello${name ? `, ${name}` : ''}!`,
    body: 'The password for your Degustazione di Vino account was just changed successfully.',
    security:
      'If this was not you, please reset your password immediately from the sign-in page.',
  },
  it: {
    subject: 'Password modificata — Degustazione di Vino',
    greeting: (name) => `Ciao${name ? `, ${name}` : ''}!`,
    body: 'La password del tuo account Degustazione di Vino è stata appena modificata con successo.',
    security:
      'Se non sei stato tu, reimposta subito la password dalla pagina di accesso.',
  },
};

const wrapHtmlTemplate = ({ title, bodyHtml }) => `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background-color:#fdf4f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#3f1218;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px;border:1px solid #f5d0d6;overflow:hidden;">
      <tr>
        <td style="padding:24px 28px;background:linear-gradient(135deg,#881337,#9f1239);color:#ffffff;">
          <h1 style="margin:0;font-size:20px;font-weight:700;">🍷 Degustazione di Vino</h1>
          <p style="margin:6px 0 0;font-size:13px;color:#ffe4e6;">${escapeHtml(title)}</p>
        </td>
      </tr>
      <tr>
        <td style="padding:28px;font-size:15px;line-height:1.6;">
          ${bodyHtml}
        </td>
      </tr>
    </table>
  </body>
</html>`;

const sendPasswordResetEmail = async ({
  to,
  name,
  resetUrl,
  lang = 'en',
  ttlMinutes = 60,
}) => {
  const safeLang = resolveEmailLang(lang);
  const copy = RESET_COPY[safeLang];
  const safeName = name ? String(name).trim() : '';
  const safeUrl = escapeHtml(resetUrl);

  const html = wrapHtmlTemplate({
    title: copy.subject,
    bodyHtml: `
      <p style="margin:0 0 14px;font-weight:600;">${escapeHtml(copy.greeting(safeName))}</p>
      <p style="margin:0 0 18px;">${escapeHtml(copy.intro)}</p>
      <p style="margin:0 0 22px;text-align:center;">
        <a href="${safeUrl}" style="display:inline-block;padding:12px 24px;border-radius:9999px;background-color:#9f1239;color:#ffffff;text-decoration:none;font-weight:600;">${escapeHtml(copy.cta)}</a>
      </p>
      <p style="margin:0 0 12px;font-size:13px;color:#6b7280;">${escapeHtml(copy.ttlNote(ttlMinutes))}</p>
      <p style="margin:0 0 8px;font-size:13px;color:#6b7280;">${escapeHtml(copy.fallback)}</p>
      <p style="margin:0 0 18px;font-size:12px;word-break:break-all;color:#881337;">${safeUrl}</p>
      <p style="margin:0;font-size:13px;color:#6b7280;">${escapeHtml(copy.ignore)}</p>
    `,
  });

  const text = [
    copy.greeting(safeName),
    '',
    copy.intro,
    `${copy.cta}: ${resetUrl}`,
    copy.ttlNote(ttlMinutes),
    '',
    copy.ignore,
  ].join('\n');

  return sendEmail({
    to,
    subject: copy.subject,
    html,
    text,
  });
};

const sendPasswordChangedEmail = async ({ to, name, lang = 'en' }) => {
  const safeLang = resolveEmailLang(lang);
  const copy = CHANGED_COPY[safeLang];
  const safeName = name ? String(name).trim() : '';

  const html = wrapHtmlTemplate({
    title: copy.subject,
    bodyHtml: `
      <p style="margin:0 0 14px;font-weight:600;">${escapeHtml(copy.greeting(safeName))}</p>
      <p style="margin:0 0 14px;">${escapeHtml(copy.body)}</p>
      <p style="margin:0;font-size:13px;color:#6b7280;">${escapeHtml(copy.security)}</p>
    `,
  });

  const text = [
    copy.greeting(safeName),
    '',
    copy.body,
    copy.security,
  ].join('\n');

  return sendEmail({
    to,
    subject: copy.subject,
    html,
    text,
  });
};

module.exports = {
  isEmailConfigured,
  sendEmail,
  sendPasswordResetEmail,
  sendPasswordChangedEmail,
};
