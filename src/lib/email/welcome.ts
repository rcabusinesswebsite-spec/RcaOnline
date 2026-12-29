export type EmailMailerProvider = 'brevo' | 'resend' | 'none';

function cleanEnv(value: string | undefined): string {
  return (value || '').trim().replace(/^["']|["']$/g, '').trim();
}

function parseFromHeader(rawFrom: string): { name?: string; email: string } {
  const cleaned = cleanEnv(rawFrom);
  const match = cleaned.match(/^(.*?)<([^>]+)>$/);
  if (match) {
    const name = match[1].trim().replace(/^["']|["']$/g, '').trim();
    const email = match[2].trim();
    if (email) {
      return name ? { name, email } : { email };
    }
  }
  return { email: cleaned || 'noreply@rcastudiodesigns.com' };
}

function getBrevoApiKey(): string {
  return cleanEnv(process.env.BREVO_API_KEY);
}

function isBrevoSmtpKeyInApiEnv(): boolean {
  const key = getBrevoApiKey();
  return key.startsWith('xsmtpsib-');
}

function getResendApiKey(): string {
  return cleanEnv(process.env.RESEND_API_KEY);
}

function hasLegacySmtpEnv(): boolean {
  return Boolean(cleanEnv(process.env.SMTP_USER) && cleanEnv(process.env.SMTP_PASS));
}

export function getEmailMailerSetupHint(): string {
  if (isBrevoSmtpKeyInApiEnv()) {
    return 'BREVO_API_KEY contains a Brevo SMTP key (xsmtpsib-...). Replace it with a Brevo HTTP API key (xkeysib-...) from Brevo → SMTP & API → API Keys.';
  }
  if (hasLegacySmtpEnv()) {
    return 'Brevo SMTP vars (SMTP_USER/SMTP_PASS) are set, but Cloudflare Workers does not support raw SMTP sockets. Add BREVO_API_KEY (xkeysib-... from Brevo → SMTP & API → API Keys) or RESEND_API_KEY in Cloudflare env and .env.local.';
  }
  return 'BREVO_API_KEY (recommended) or RESEND_API_KEY is not configured.';
}

export function getEmailMailerProvider(): EmailMailerProvider {
  const brevoKey = getBrevoApiKey();
  if (brevoKey && !brevoKey.startsWith('xsmtpsib-')) return 'brevo';
  if (getResendApiKey()) return 'resend';
  return 'none';
}

export function isEmailMailerConfigured(): boolean {
  return getEmailMailerProvider() !== 'none';
}

function wrapRcaEmailLayout(heading: string, bodyHtml: string, siteUrl: string): string {
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#FAF8F4;font-family:Georgia,serif;color:#111111;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:40px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#FFFFFF;border:1px solid #E6E2DA;padding:40px;">
          <tr>
            <td style="border-bottom:1px solid #E6E2DA;padding-bottom:20px;">
              <p style="margin:0;font-family:sans-serif;font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#84681F;">
                Richa Chandrawanshi Arts · India
              </p>
              <h1 style="margin:10px 0 0;font-size:30px;font-weight:400;color:#111111;">
                ${heading}
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 0;font-family:sans-serif;font-size:15px;line-height:1.7;color:#4A4843;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="border-top:1px solid #E6E2DA;padding-top:18px;font-family:sans-serif;font-size:11px;color:#68655E;">
              Richa Chandrawanshi Arts · Resin &amp; Mixed-Media Studio · <a href="${siteUrl}" style="color:#84681F;">${siteUrl}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildWelcomeHtml(displayName: string, siteUrl: string): string {
  const safeName = displayName || 'Collector';
  return wrapRcaEmailLayout(
    `Welcome to the Studio, ${safeName}`,
    `<p style="margin:0 0 16px;">
      Thank you for signing in to <strong>Richa Chandrawanshi Arts</strong>. Your collector profile is now active.
    </p>
    <p style="margin:0 0 16px;">
      Explore our handcrafted resin and mixed-media wall works, sculptural lighting, functional furniture, and spatial commissions. Every piece is crafted to order with a standard 8–10 week studio timeline.
    </p>
    <p style="margin:24px 0;">
      <a href="${siteUrl}/collections/artworks" style="display:inline-block;background:#111111;color:#FFFFFF;text-decoration:none;padding:14px 28px;font-size:12px;letter-spacing:2px;text-transform:uppercase;">
        Explore Collections
      </a>
    </p>
    <p style="margin:0;font-size:13px;color:#68655E;">
      For bespoke commissions or private studio visits, reply directly to this email or write on WhatsApp at +91 86606 93683.
    </p>`,
    siteUrl
  );
}

async function sendEmailViaHttp(params: {
  toEmail: string;
  subject: string;
  heading: string;
  messageBody: string;
  rawHtml?: string;
  replyTo?: string;
}): Promise<{ sent: boolean; status: string; error?: string }> {
  const siteUrl = cleanEnv(process.env.NEXT_PUBLIC_SITE_URL) || 'http://localhost:3000';
  const from =
    cleanEnv(process.env.EMAIL_FROM) ||
    'Richa Chandrawanshi Arts <noreply@rcastudiodesigns.com>';
  const replyTo = params.replyTo?.trim() || undefined;

  const escapedBody = params.messageBody
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px;">${p.replace(/\n/g, '<br/>')}</p>`)
    .join('');

  const html = params.rawHtml || wrapRcaEmailLayout(params.heading, escapedBody, siteUrl);

  const brevoKey = getBrevoApiKey();
  if (brevoKey && !brevoKey.startsWith('xsmtpsib-')) {
    try {
      const sender = parseFromHeader(from);
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': brevoKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          sender,
          to: [{ email: params.toEmail }],
          subject: params.subject,
          htmlContent: html,
          ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return { sent: true, status: 'sent_via_brevo_api' };
      const errText = await res.text().catch(() => '');
      return {
        sent: false,
        status: `brevo_error_${res.status}`,
        error: errText.slice(0, 220) || `Brevo API returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        sent: false,
        status: 'brevo_network_error',
        error: err instanceof Error ? err.message : 'Brevo network error',
      };
    }
  }

  const resendKey = getResendApiKey();
  if (resendKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [params.toEmail],
          subject: params.subject,
          html,
          ...(replyTo ? { reply_to: replyTo } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) return { sent: true, status: 'sent_via_resend' };
      const errText = await res.text().catch(() => '');
      return {
        sent: false,
        status: `resend_error_${res.status}`,
        error: errText.slice(0, 220) || `Resend returned HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        sent: false,
        status: 'resend_network_error',
        error: err instanceof Error ? err.message : 'Resend network error',
      };
    }
  }

  return {
    sent: false,
    status: 'skipped_mailer_not_configured',
    error: getEmailMailerSetupHint(),
  };
}

export async function sendStudioEmail(params: {
  toEmail: string;
  subject: string;
  heading: string;
  messageBody: string;
  rawHtml?: string;
  replyTo?: string;
}): Promise<{ sent: boolean; status: string; error?: string }> {
  return sendEmailViaHttp(params);
}

export async function sendBulkStudioEmails(params: {
  recipients: string[];
  subject: string;
  heading: string;
  messageBody: string;
  rawHtml?: string;
  replyTo?: string;
}): Promise<{ sentCount: number; failedCount: number; status: string; error?: string }> {
  const unique = Array.from(
    new Set(params.recipients.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))
  ).slice(0, 200);

  let sentCount = 0;
  let failedCount = 0;
  let lastStatus = 'skipped_mailer_not_configured';
  let lastError: string | undefined;

  if (getEmailMailerProvider() === 'none') {
    return {
      sentCount: 0,
      failedCount: unique.length,
      status: 'skipped_mailer_not_configured',
      error: getEmailMailerSetupHint(),
    };
  }

  const concurrency = 5;
  for (let i = 0; i < unique.length; i += concurrency) {
    const batch = unique.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((toEmail) =>
        sendEmailViaHttp({
          toEmail,
          subject: params.subject,
          heading: params.heading,
          messageBody: params.messageBody,
          rawHtml: params.rawHtml,
          replyTo: params.replyTo,
        })
      )
    );
    for (const res of results) {
      lastStatus = res.status;
      if (res.sent) {
        sentCount += 1;
      } else {
        failedCount += 1;
        if (res.error) lastError = res.error;
      }
    }
  }

  return {
    sentCount,
    failedCount,
    status: lastStatus,
    ...(lastError ? { error: lastError } : {}),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendOrderPaymentLinkEmail(params: {
  toEmail: string;
  customerName: string;
  orderRef: string;
  itemsSummary: string;
  totalAmountInr: number;
  payableAmountInr: number;
  purpose: string;
  paymentUrl: string;
  portalUrl: string;
}): Promise<{ sent: boolean; status: string }> {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';
  const safeName = escapeHtml(params.customerName || 'Collector');
  const safeRef = escapeHtml(params.orderRef);
  const safeItems = escapeHtml(params.itemsSummary || 'Studio Order');
  const safePurpose = escapeHtml(params.purpose);
  const safePayUrl = escapeHtml(params.paymentUrl);
  const safePortalUrl = escapeHtml(params.portalUrl);

  const html = wrapRcaEmailLayout(
    `Payment Request · ${safeRef}`,
    `<p style="margin:0 0 16px;">Namaste ${safeName},</p>
    <p style="margin:0 0 16px;">
      Your booking/order <strong>${safeRef}</strong> with <strong>Richa Chandrawanshi Arts</strong> has been confirmed and your payment link is ready.
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E6E2DA;background:#FAF8F4;margin:18px 0;padding:16px;">
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Reference:</strong> ${safeRef}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Details:</strong> ${safeItems}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Order Total:</strong> ₹${params.totalAmountInr.toLocaleString('en-IN')}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Amount Due Now (${safePurpose}):</strong> <span style="color:#84681F;font-weight:700;">₹${params.payableAmountInr.toLocaleString('en-IN')}</span></td></tr>
    </table>
    <p style="margin:24px 0;">
      <a href="${safePayUrl}" style="display:inline-block;background:#111111;color:#FFFFFF;text-decoration:none;padding:14px 28px;font-size:12px;letter-spacing:2px;text-transform:uppercase;">
        Pay ₹${params.payableAmountInr.toLocaleString('en-IN')} Now
      </a>
    </p>
    <p style="margin:0 0 10px;font-size:13px;color:#4A4843;">
      Direct Payment Link: <a href="${safePayUrl}" style="color:#84681F;word-break:break-all;">${safePayUrl}</a>
    </p>
    <p style="margin:0 0 16px;font-size:13px;color:#68655E;">
      Order &amp; UPI Portal: <a href="${safePortalUrl}" style="color:#84681F;word-break:break-all;">${safePortalUrl}</a>
    </p>
    <p style="margin:0;font-size:13px;color:#68655E;">
      Once paid, your order status updates automatically in your collector dashboard. For any help, message us on WhatsApp at +91 86606 93683.
    </p>`,
    siteUrl
  );

  return sendStudioEmail({
    toEmail: params.toEmail,
    subject: `Payment Link Ready (${safeRef}) — Richa Chandrawanshi Arts`,
    heading: `Payment Request · ${safeRef}`,
    messageBody: '',
    rawHtml: html,
  });
}

export function getAdminNotificationRecipients(): string[] {
  const raw = [
    process.env.ADMIN_EMAILS || '',
    process.env.NEXT_PUBLIC_RCA_EMAIL || '',
    'richa.chandrawanshi.arts@gmail.com',
  ].join(',');
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@'))
    )
  );
}

export async function sendAdminPaymentAlertEmail(params: {
  orderRef: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  amountInr: number;
  purpose: string;
  method: 'manual_upi' | 'razorpay_link' | 'razorpay_qr' | string;
  status: 'manual_review' | 'paid';
  utrOrPaymentId?: string;
  screenshotUrl?: string | null;
  siteUrl?: string;
}): Promise<{ sentCount: number; status: string }> {
  const siteUrl = (
    params.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    'http://localhost:3000'
  ).replace(/\/$/, '');
  const recipients = getAdminNotificationRecipients();
  const isPaid = params.status === 'paid';
  const safeRef = escapeHtml(params.orderRef);
  const safeName = escapeHtml(params.customerName || 'Customer');
  const safeEmail = escapeHtml(params.customerEmail || 'N/A');
  const safePhone = escapeHtml(params.customerPhone || 'N/A');
  const safeRefCode = escapeHtml(params.utrOrPaymentId || 'N/A');
  const safeMethod = escapeHtml(params.method.replace(/_/g, ' ').toUpperCase());
  const safePurpose = escapeHtml(params.purpose);
  const safeScreenshot = params.screenshotUrl ? escapeHtml(params.screenshotUrl) : null;

  const heading = isPaid
    ? `Payment Auto-Verified (${safeRef}) · ₹${params.amountInr.toLocaleString('en-IN')}`
    : `UPI Transaction Submitted (${safeRef}) · Needs Verification`;
  const subject = isPaid
    ? `Payment Verified (${safeRef}) — ₹${params.amountInr.toLocaleString('en-IN')}`
    : `UPI Payment Proof Submitted (${safeRef}) — UTR ${safeRefCode}`;

  const html = wrapRcaEmailLayout(
    heading,
    `<p style="margin:0 0 14px;">
      ${
        isPaid
          ? 'Razorpay has automatically verified a completed payment for the studio order below.'
          : 'A collector has submitted a UPI QR Transaction ID / UTR payment proof for manual review.'
      }
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E6E2DA;background:#FAF8F4;margin:16px 0;padding:16px;">
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Order Ref:</strong> ${safeRef}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Customer:</strong> ${safeName} (${safeEmail} · ${safePhone})</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Amount (${safePurpose}):</strong> ₹${params.amountInr.toLocaleString('en-IN')}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Method:</strong> ${safeMethod}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>${isPaid ? 'Razorpay Payment ID' : 'UPI Transaction ID / UTR'}:</strong> <span style="color:#84681F;font-weight:700;">${safeRefCode}</span></td></tr>
      ${
        safeScreenshot
          ? `<tr><td style="padding:4px 0;font-size:13px;"><strong>Screenshot:</strong> <a href="${safeScreenshot}" style="color:#84681F;">View Proof</a></td></tr>`
          : ''
      }
    </table>
    <p style="margin:22px 0;">
      <a href="${escapeHtml(siteUrl)}/admin" style="display:inline-block;background:#111111;color:#FFFFFF;text-decoration:none;padding:12px 24px;font-size:12px;letter-spacing:2px;text-transform:uppercase;">
        ${isPaid ? 'View Order in Admin' : 'Review & Approve in Admin'}
      </a>
    </p>`,
    siteUrl
  );

  let sentCount = 0;
  let lastStatus = 'skipped_mailer_not_configured';
  for (const toEmail of recipients) {
    const res = await sendStudioEmail({
      toEmail,
      subject,
      heading,
      messageBody: '',
      rawHtml: html,
    });
    lastStatus = res.status;
    if (res.sent) sentCount += 1;
  }
  return { sentCount, status: lastStatus };
}

export async function sendCustomerPaymentVerifiedEmail(params: {
  toEmail: string;
  customerName: string;
  orderRef: string;
  amountInr: number;
  totalInr: number;
  outstandingInr: number;
  utrOrPaymentId?: string;
  siteUrl?: string;
}): Promise<{ sent: boolean; status: string }> {
  const siteUrl = (
    params.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    'http://localhost:3000'
  ).replace(/\/$/, '');
  const safeRef = escapeHtml(params.orderRef);
  const safeName = escapeHtml(params.customerName || 'Collector');
  const safeCode = escapeHtml(params.utrOrPaymentId || 'Verified');

  const html = wrapRcaEmailLayout(
    `Payment Verified · ${safeRef}`,
    `<p style="margin:0 0 16px;">Namaste ${safeName},</p>
    <p style="margin:0 0 16px;">
      Thank you! We have verified your payment of <strong>₹${params.amountInr.toLocaleString('en-IN')}</strong> for order <strong>${safeRef}</strong>.
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E6E2DA;background:#FAF8F4;margin:16px 0;padding:16px;">
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Reference:</strong> ${safeRef}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Payment Ref:</strong> ${safeCode}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Order Total:</strong> ₹${params.totalInr.toLocaleString('en-IN')}</td></tr>
      <tr><td style="padding:4px 0;font-size:13px;"><strong>Remaining Balance:</strong> ₹${params.outstandingInr.toLocaleString('en-IN')}</td></tr>
    </table>
    <p style="margin:22px 0;">
      <a href="${escapeHtml(siteUrl)}/pay/${safeRef}" style="display:inline-block;background:#111111;color:#FFFFFF;text-decoration:none;padding:12px 24px;font-size:12px;letter-spacing:2px;text-transform:uppercase;">
        View Receipt &amp; Order Status
      </a>
    </p>`,
    siteUrl
  );

  return sendStudioEmail({
    toEmail: params.toEmail,
    subject: `Payment Receipt (${safeRef}) — Richa Chandrawanshi Arts`,
    heading: `Payment Verified · ${safeRef}`,
    messageBody: '',
    rawHtml: html,
  });
}

export async function sendNewUserWelcomeEmail(params: {
  toEmail: string;
  displayName: string;
  siteUrl?: string;
}): Promise<{ sent: boolean; status: string }> {
  const siteUrl = (
    params.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    'http://localhost:3000'
  ).replace(/\/$/, '');
  return sendStudioEmail({
    toEmail: params.toEmail,
    subject: 'Welcome to Richa Chandrawanshi Arts',
    heading: `Welcome to the Studio, ${params.displayName || 'Collector'}`,
    messageBody: '',
    rawHtml: buildWelcomeHtml(params.displayName, siteUrl),
  });
}
