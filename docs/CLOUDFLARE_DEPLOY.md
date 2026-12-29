# Cloudflare Workers Hosting Guide — Richa Chandrawanshi Arts

This app is configured to run on **Cloudflare Workers** via **`@opennextjs/cloudflare`** with **zero feature loss** (Google Sign-In, Firestore, Admin Panel, Razorpay + UPI QR, Google Drive media proxy, AI Concierge, Brevo/Resend HTTP emails, FCM push notifications).

## What Was Changed for Cloudflare Compatibility

1. **Zero `firebase-admin` / gRPC bloat**: [restClient.ts](file:///D:/projects/RCAlive/src/lib/firebase/restClient.ts) replaces `firebase-admin` in [admin.ts](file:///D:/projects/RCAlive/src/lib/firebase/admin.ts) and [fcmAdmin.ts](file:///D:/projects/RCAlive/src/lib/firebase/fcmAdmin.ts) using Web Crypto (`crypto.subtle`) + REST APIs for:
   - Firebase Auth (`verifyIdToken` via Google JWKs, `getUserByEmail`, `setCustomUserClaims`)
   - Cloud Firestore REST v1 (queries, `count`, `batchGet`, `collectionGroup`, transactions, batches)
   - FCM HTTP v1 push notifications
2. **Email switched from SMTP (`nodemailer`) to HTTP API**: [welcome.ts](file:///D:/projects/RCAlive/src/lib/email/welcome.ts) now supports **Brevo HTTP API (`BREVO_API_KEY`)** (same Brevo account & sender `noreply@rcastudiodesigns.com`) and **Resend HTTP API (`RESEND_API_KEY`)**. Cloudflare Workers does not support raw SMTP TCP sockets.
3. **Google Drive media proxy RAM-safe**: [route.ts](file:///D:/projects/RCAlive/src/app/api/media/drive/%5BfileId%5D/route.ts) disables the 50 MB in-memory buffer cache on Cloudflare Workers and streams directly with `Cache-Control` headers so it never hits the 128 MB isolate RAM limit.
4. **Google Drive Service Account JWT uses Web Crypto**: [drive.ts](file:///D:/projects/RCAlive/src/lib/google/drive.ts) reuses `getGoogleServiceAccountAccessToken`.
5. **Dynamic runtime env reading**: [admin.ts](file:///D:/projects/RCAlive/src/lib/firebase/admin.ts), [razorpay.ts](file:///D:/projects/RCAlive/src/lib/payments/razorpay.ts), and [health route.ts](file:///D:/projects/RCAlive/src/app/api/health/route.ts) read secrets dynamically at runtime (not frozen at module load time).
6. **Images & OpenNext config**: [next.config.ts](file:///D:/projects/RCAlive/next.config.ts) sets `images: { unoptimized: true }`, plus [open-next.config.ts](file:///D:/projects/RCAlive/open-next.config.ts) and [wrangler.jsonc](file:///D:/projects/RCAlive/wrangler.jsonc) target the Free plan (no R2/D1 required).

> `public/video.mp4` is **17.61 MB**, which fits under Cloudflare Workers Static Assets' 25 MiB per-file limit.

---

## Step 1: Get Your `BREVO_API_KEY` (2 minutes)

1. Log in to your existing **Brevo** account (same account currently used for `smtp-relay.sendinblue.com`).
2. Go to **SMTP & API → API Keys → Generate a new API key**.
3. Copy the key (`xkeysib-...`) and save it as `BREVO_API_KEY`.
4. Keep `EMAIL_FROM=Richa Chandrawanshi Arts <noreply@rcastudiodesigns.com>`.

---

## Step 2: Deploy to Cloudflare Workers

### Option A — GitHub Auto-Deploy (Recommended, avoids Windows Node 23 issue)

1. Push these changes to your GitHub repository.
2. Open **Cloudflare Dashboard → Workers & Pages → Create → Import a repository** and select `RCAlive`.
3. Configure build settings:
   - **Build command:** `npx opennextjs-cloudflare build`
   - **Deploy command:** `npx opennextjs-cloudflare deploy`
   - **Node version:** Set build env var `NODE_VERSION=22` (ensures Node 22 LTS for `wrangler 4` / `undici 8`).
4. Add **Build Variables** (`NEXT_PUBLIC_*`) and **Runtime Secrets** (listed in Step 3 below).
5. Click **Save and Deploy**.

### Option B — Local Deploy via CLI

> Note: `wrangler 4.177.0` requires **Node 22.15+ LTS or Node 24+** (`undici` needs `zlib.createZstdDecompress`). This machine currently has EOL Node `v23.3.0`. After upgrading Node to 22 LTS or 24 (and WSL recommended by OpenNext on Windows):

```bash
npx wrangler login
npm run cf:build
npm run cf:deploy
```

Upload secrets via CLI:

```bash
npx wrangler secret put FIREBASE_ADMIN_PROJECT_ID
npx wrangler secret put FIREBASE_ADMIN_CLIENT_EMAIL
npx wrangler secret put FIREBASE_ADMIN_PRIVATE_KEY
npx wrangler secret put BREVO_API_KEY
npx wrangler secret put GROK_API_KEY
npx wrangler secret put MAIL_API_KEY
npx wrangler secret put ADMIN_EMAILS
# Optional (if not already stored in Firestore via /admin):
npx wrangler secret put RAZORPAY_KEY_ID
npx wrangler secret put RAZORPAY_KEY_SECRET
npx wrangler secret put RAZORPAY_WEBHOOK_SECRET
npx wrangler secret put GOOGLE_DRIVE_CLIENT_ID
npx wrangler secret put GOOGLE_DRIVE_CLIENT_SECRET
npx wrangler secret put GOOGLE_DRIVE_REFRESH_TOKEN
npx wrangler secret put GOOGLE_DRIVE_FOLDER_ID
```

---

## Step 3: Environment Variables Checklist

**Public / Build-time (`NEXT_PUBLIC_*` — set in Cloudflare Build Variables):**
- `NEXT_PUBLIC_SITE_URL` (`https://rcastudiodesigns.com`)
- `NEXT_PUBLIC_FIREBASE_API_KEY`
- `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`
- `NEXT_PUBLIC_FIREBASE_PROJECT_ID`
- `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`
- `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`
- `NEXT_PUBLIC_FIREBASE_APP_ID`
- `NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID`
- `NEXT_PUBLIC_GOOGLE_CLIENT_ID`
- `NEXT_PUBLIC_RCA_UPI_NAME`
- `NEXT_PUBLIC_RCA_WHATSAPP`
- `NEXT_PUBLIC_RCA_EMAIL`
- `NEXT_PUBLIC_RCA_UPI_VPA` (if used)
- `NEXT_PUBLIC_FIREBASE_VAPID_KEY` (if Web Push enabled)

**Server-side Secrets (set in Cloudflare Worker Variables & Secrets as *Secret*):**
- `FIREBASE_ADMIN_PROJECT_ID`
- `FIREBASE_ADMIN_CLIENT_EMAIL`
- `FIREBASE_ADMIN_PRIVATE_KEY`
- `ADMIN_EMAILS`
- `BREVO_API_KEY`
- `EMAIL_FROM` (`Richa Chandrawanshi Arts <noreply@rcastudiodesigns.com>`)
- `GROK_API_KEY`
- `MAIL_API_KEY`
- Optional: `AI_BASE_URL`, `AI_MODEL`, `RESEND_API_KEY`, `RAZORPAY_*`, `GOOGLE_DRIVE_*`, `EMAIL_API_ALLOWED_ORIGINS`

---

## Step 4: Connect Domain & Update External Callbacks

1. **Cloudflare Worker → Settings → Domains & Routes → Add custom domain:** `rcastudiodesigns.com` (and `www` if used).
   - Remove the custom domain from Vercel only after confirming the Cloudflare deploy works on `*.workers.dev`.
2. **Firebase Console → Authentication → Settings → Authorized domains:** ensure both `rcastudiodesigns.com` and your `*.workers.dev` preview domain are listed.
3. **Google Cloud Console → OAuth 2.0 Client:** ensure Authorized JavaScript origins include `https://rcastudiodesigns.com`, and redirect URI includes `https://rcastudiodesigns.com/api/admin/google-drive/callback`.
4. **Razorpay Dashboard → Webhooks:** confirm webhook URL points to `https://rcastudiodesigns.com/api/payments/razorpay/webhook`.
5. Verify live status by opening `https://rcastudiodesigns.com/api/health` — check `ok`, `firebaseAdmin`, `emailMailer`, `razorpay`, `googleDrive`.

---

## Free Plan Limits to Watch

- **Worker Bundle Size:** 3 MiB gzipped (Free) / 10 MiB gzipped (Paid $5/mo).
  - Removing `firebase-admin` and `nodemailer` drastically shrinks the bundle. If Cloudflare reports an upload size error during `cf:deploy` because of Next.js server runtime size, switch to the **$5/mo Workers Paid** plan.
- **CPU Time:** 10 ms per request (Free) / 30 s+ (Paid).
  - Network wait time (Firestore/Drive/Brevo/Razorpay `fetch`) does **not** count against CPU time, only JS execution does. If heavy SSR pages ever return `Error 1102`, upgrade to Workers Paid ($5/mo).
- **Static Assets:** 25 MiB max per file (your largest file `public/video.mp4` is 17.61 MB — OK).
