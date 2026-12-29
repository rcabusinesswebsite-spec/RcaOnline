'use client';

import React from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#FAF8F4',
          color: '#111111',
          fontFamily: 'Georgia, serif',
          padding: '24px',
        }}
      >
        <div
          style={{
            maxWidth: '520px',
            width: '100%',
            background: '#FFFFFF',
            border: '1px solid #E6E2DA',
            padding: '40px',
            textAlign: 'center',
          }}
        >
          <p
            style={{
              margin: '0 0 12px',
              fontFamily: 'sans-serif',
              fontSize: '11px',
              letterSpacing: '0.2em',
              textTransform: 'uppercase',
              color: '#84681F',
            }}
          >
            Richa Chandrawanshi Arts · Studio Recovery
          </p>
          <h1 style={{ margin: '0 0 12px', fontSize: '30px', fontWeight: 400 }}>
            Page temporarily unavailable
          </h1>
          <p
            style={{
              margin: '0 0 24px',
              fontFamily: 'sans-serif',
              fontSize: '14px',
              lineHeight: 1.6,
              color: '#4A4843',
            }}
          >
            {error?.message || 'A temporary loading issue occurred. Please retry to continue.'}
          </p>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                background: '#111111',
                color: '#FFFFFF',
                border: 'none',
                padding: '12px 24px',
                fontFamily: 'sans-serif',
                fontSize: '12px',
                letterSpacing: '0.14em',
                textTransform: 'uppercase',
                cursor: 'pointer',
              }}
            >
              Try Again
            </button>
            <a
              href="/"
              style={{
                background: 'transparent',
                color: '#111111',
                border: '1px solid #C9C3B7',
                padding: '12px 24px',
                fontFamily: 'sans-serif',
                fontSize: '12px',
                letterSpacing: '0.14em',
                textTransform: 'uppercase',
                textDecoration: 'none',
              }}
            >
              Return Home
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
