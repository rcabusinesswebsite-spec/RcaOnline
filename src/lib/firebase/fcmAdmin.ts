import {
  getAdminDb,
  getAllowlistedAdminEmails,
  getFirebaseAdminCredentials,
} from '@/lib/firebase/admin';
import { sendFcmMulticastRest } from '@/lib/firebase/restClient';
import { getSiteSettings, listAdminUsers } from '@/lib/firebase/repository';

export async function sendAdminFcmPushNotification(params: {
  title: string;
  body: string;
  link?: string;
}): Promise<{ sent: number; failed: number; skipped?: string }> {
  try {
    const creds = getFirebaseAdminCredentials();
    if (!creds) {
      console.warn('[FCM] Skipped: Firebase Admin SDK not configured.');
      return { sent: 0, failed: 0, skipped: 'firebase_admin_not_configured' };
    }

    const settings = await getSiteSettings();
    if (settings.notificationSettings?.fcmEnabled === false) {
      return { sent: 0, failed: 0, skipped: 'fcm_disabled_by_admin' };
    }

    // Read fresh admin accounts so newly registered device tokens receive alerts immediately.
    const adminUsers = await listAdminUsers({ bypassCache: true });
    const tokenSet = new Set<string>();

    for (const user of adminUsers) {
      for (const token of user.fcmTokens || []) {
        if (typeof token === 'string' && token.trim().length > 10) {
          tokenSet.add(token.trim());
        }
      }
    }

    if (tokenSet.size === 0) {
      const db = getAdminDb();
      if (db) {
        const allowlisted = getAllowlistedAdminEmails();
        const ownerSnap = await db.collection('users').where('role', '==', 'owner').get();
        for (const doc of ownerSnap.docs) {
          const data = doc.data() as { fcmTokens?: string[] };
          for (const token of data.fcmTokens || []) {
            if (typeof token === 'string' && token.trim().length > 10) {
              tokenSet.add(token.trim());
            }
          }
        }
        if (tokenSet.size === 0 && allowlisted.length > 0) {
          const emailSnap = await db
            .collection('users')
            .where('email', 'in', allowlisted.slice(0, 10))
            .get();
          for (const doc of emailSnap.docs) {
            const data = doc.data() as { fcmTokens?: string[] };
            for (const token of data.fcmTokens || []) {
              if (typeof token === 'string' && token.trim().length > 10) {
                tokenSet.add(token.trim());
              }
            }
          }
        }
      }
    }

    const tokens = Array.from(tokenSet);
    if (tokens.length === 0) {
      console.warn('[FCM] Skipped: No registered admin device tokens found.');
      return { sent: 0, failed: 0, skipped: 'no_admin_fcm_tokens' };
    }

    const link = params.link || '/admin';
    const response = await sendFcmMulticastRest(creds, {
      tokens,
      title: params.title,
      body: params.body,
      link,
    });

    if (response.failureCount > 0) {
      response.responses.forEach((resp, idx) => {
        if (!resp.success) {
          console.warn(
            `[FCM] Token[${idx}] failed:`,
            resp.error?.code,
            resp.error?.message
          );
        }
      });
    }

    return {
      sent: response.successCount,
      failed: response.failureCount,
    };
  } catch (err) {
    console.warn('[FCM] Admin push skipped/failed:', err);
    return { sent: 0, failed: 0, skipped: 'push_error' };
  }
}
