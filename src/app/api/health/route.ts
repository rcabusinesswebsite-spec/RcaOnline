import { NextResponse } from 'next/server';
import { isFirebaseAdminConfiguredRuntime } from '@/lib/firebase/admin';
import { isRazorpayConfiguredAsync } from '@/lib/payments/razorpay';
import { isGoogleDriveConfigured } from '@/lib/google/drive';
import { isEmailMailerConfigured } from '@/lib/email/welcome';

export async function GET() {
  const razorpay = await isRazorpayConfiguredAsync();
  return NextResponse.json({
    ok: true,
    firebaseAdmin: isFirebaseAdminConfiguredRuntime(),
    googleDrive: isGoogleDriveConfigured(),
    razorpay,
    emailMailer: isEmailMailerConfigured(),
    timestamp: new Date().toISOString(),
  });
}
