/**
 * Lightweight, zero-dependency Cloudflare Workers & Node.js compatible
 * Google OAuth2 Service Account + Firebase Auth + Firestore REST v1 + FCM HTTP v1 client.
 * Replaces `firebase-admin` (and its gRPC/Node bloat) so the site fits cleanly
 * inside Cloudflare Workers Free plan limits with zero feature loss.
 */

export interface ServiceAccountCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

const FIRESTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const IDENTITY_SCOPE = 'https://www.googleapis.com/auth/identitytoolkit';
const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

const GOOGLE_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const tokenCache = new Map<string, { token: string; expiresAt: number }>();
const cryptoKeyCache = new Map<string, CryptoKey>();
let jwkCache: { keys: (JsonWebKey & { kid?: string })[]; expiresAt: number } | null = null;

function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  return fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
}

async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options?: { timeoutMs?: number; retries?: number }
): Promise<Response> {
  const timeoutMs = options?.timeoutMs ?? 8000;
  const maxRetries = options?.retries ?? 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const res = await fetchWithTimeout(url, init, timeoutMs);
      if (isTransientHttpStatus(res.status) && attempt < maxRetries) {
        await res.text().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 150 * Math.pow(2, attempt)));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 150 * Math.pow(2, attempt)));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function stringToBase64Url(input: string): string {
  return bytesToBase64Url(new TextEncoder().encode(input));
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function base64UrlToUtf8(input: string): string {
  return new TextDecoder().decode(base64UrlToBytes(input));
}

function pemToDerBytes(pem: string): Uint8Array {
  const cleaned = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function importServiceAccountKey(privateKeyPem: string): Promise<CryptoKey> {
  const normalized = privateKeyPem.replace(/\\n/g, '\n').trim();
  const cached = cryptoKeyCache.get(normalized);
  if (cached) return cached;

  const der = pemToDerBytes(normalized);
  const key = await crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(der),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  cryptoKeyCache.set(normalized, key);
  return key;
}

export async function getGoogleServiceAccountAccessToken(params: {
  clientEmail: string;
  privateKey: string;
  scopes: string[];
}): Promise<{ accessToken: string; expiresInSec: number }> {
  const scopeStr = [...params.scopes].sort().join(' ');
  const cacheKey = `${params.clientEmail}|${scopeStr}|${params.privateKey.slice(-24)}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return {
      accessToken: cached.token,
      expiresInSec: Math.max(60, Math.floor((cached.expiresAt - Date.now()) / 1000)),
    };
  }

  const now = Math.floor(Date.now() / 1000);
  const header = stringToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = stringToBase64Url(
    JSON.stringify({
      iss: params.clientEmail,
      scope: scopeStr,
      aud: 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    })
  );
  const unsigned = `${header}.${claim}`;
  const key = await importServiceAccountKey(params.privateKey);
  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned)
  );
  const jwt = `${unsigned}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;

  const res = await fetchWithRetry('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!res.ok) {
    throw new Error(`Google OAuth2 token error (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as { access_token: string; expires_in?: number };
  const expiresInSec = json.expires_in ?? 3600;
  tokenCache.set(cacheKey, {
    token: json.access_token,
    expiresAt: Date.now() + Math.max(60, expiresInSec - 120) * 1000,
  });
  return { accessToken: json.access_token, expiresInSec };
}

async function fetchGoogleJwks(forceRefresh = false): Promise<(JsonWebKey & { kid?: string })[]> {
  if (!forceRefresh && jwkCache && Date.now() < jwkCache.expiresAt) {
    return jwkCache.keys;
  }
  const res = await fetchWithRetry(GOOGLE_JWK_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase JWK keys (${res.status})`);
  }
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(21600, Math.max(300, Number(maxAgeMatch[1]))) : 3600;
  const json = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys = json.keys || [];
  jwkCache = { keys, expiresAt: Date.now() + ttlSec * 1000 };
  return keys;
}

export interface DecodedFirebaseIdToken extends Record<string, unknown> {
  uid: string;
  sub: string;
  email?: string;
  name?: string;
  picture?: string;
  role?: string;
  isAdmin?: boolean;
}

export class RestAuth {
  constructor(private readonly creds: ServiceAccountCredentials) {}

  async verifyIdToken(token: string): Promise<DecodedFirebaseIdToken> {
    if (!token || typeof token !== 'string') {
      throw new Error('Firebase ID token is required');
    }
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('Malformed Firebase ID token');
    }
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(base64UrlToUtf8(headerB64)) as { alg?: string; kid?: string };
    if (header.alg !== 'RS256' || !header.kid) {
      throw new Error('Invalid Firebase ID token algorithm or kid');
    }

    const payload = JSON.parse(base64UrlToUtf8(payloadB64)) as Record<string, unknown>;
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = Number(payload.exp || 0);
    const iat = Number(payload.iat || 0);
    const aud = String(payload.aud || '');
    const iss = String(payload.iss || '');
    const sub = String(payload.sub || '');

    if (!sub || sub.length > 128) throw new Error('Invalid token subject');
    if (aud !== this.creds.projectId) throw new Error('Invalid token audience');
    if (iss !== `https://securetoken.google.com/${this.creds.projectId}`) {
      throw new Error('Invalid token issuer');
    }
    if (!exp || exp <= nowSec) throw new Error('Firebase ID token has expired');
    if (iat && iat > nowSec + 60) throw new Error('Firebase ID token issued in the future');

    let keys = await fetchGoogleJwks(false);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await fetchGoogleJwks(true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) {
      throw new Error('Firebase public JWK not found for token kid');
    }

    const publicKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      toArrayBuffer(base64UrlToBytes(sigB64)),
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    );
    if (!valid) {
      throw new Error('Invalid Firebase ID token signature');
    }

    return {
      ...payload,
      uid: sub,
      sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      picture: typeof payload.picture === 'string' ? payload.picture : undefined,
    };
  }

  private async getToken(): Promise<string> {
    const { accessToken } = await getGoogleServiceAccountAccessToken({
      clientEmail: this.creds.clientEmail,
      privateKey: this.creds.privateKey,
      scopes: [CLOUD_PLATFORM_SCOPE, IDENTITY_SCOPE],
    });
    return accessToken;
  }

  async getUserByEmail(email: string): Promise<{ uid: string; email?: string; displayName?: string }> {
    const token = await this.getToken();
    const res = await fetchWithRetry(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(this.creds.projectId)}/accounts:lookup`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: [email] }),
      }
    );
    if (!res.ok) {
      throw new Error(`Firebase Auth lookup failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      users?: { localId: string; email?: string; displayName?: string }[];
    };
    const u = json.users?.[0];
    if (!u) {
      throw new Error(`auth/user-not-found: No user record found for ${email}`);
    }
    return {
      uid: u.localId,
      email: u.email,
      displayName: u.displayName,
    };
  }

  async setCustomUserClaims(uid: string, customUserClaims: Record<string, unknown> | null): Promise<void> {
    const token = await this.getToken();
    const cleaned: Record<string, unknown> = {};
    if (customUserClaims) {
      for (const [k, v] of Object.entries(customUserClaims)) {
        if (v !== undefined && v !== null) {
          cleaned[k] = v;
        }
      }
    }
    const res = await fetchWithTimeout(
      `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(this.creds.projectId)}/accounts:update`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          localId: uid,
          customAttributes: JSON.stringify(cleaned),
        }),
      }
    );
    if (!res.ok) {
      throw new Error(`Firebase Auth setCustomUserClaims failed (${res.status}): ${await res.text()}`);
    }
  }
}

// =============================================================================
// Firestore REST v1 Value Encoding / Decoding
// =============================================================================

type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

interface FirestoreDocument {
  name?: string;
  fields?: Record<string, FirestoreValue>;
  createTime?: string;
  updateTime?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') return { stringValue: value };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.filter((v) => v !== undefined).map((v) => toFirestoreValue(v)),
      },
    };
  }
  if (isPlainObject(value)) {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function toFirestoreFields(data: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return fields;
}

function fromFirestoreValue(value: FirestoreValue | undefined): unknown {
  if (!value) return undefined;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('stringValue' in value) return value.stringValue;
  if ('arrayValue' in value) {
    return (value.arrayValue.values || []).map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in value) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function fromFirestoreDoc(doc: FirestoreDocument | undefined): Record<string, unknown> | undefined {
  if (!doc) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function escapeFieldSegment(segment: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(segment)) return segment;
  return `\`${segment.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``;
}

function joinFieldPath(parts: string[]): string {
  return parts.map(escapeFieldSegment).join('.');
}

function collectLeafFieldPaths(data: Record<string, unknown>, prefix: string[] = []): string[] {
  const paths: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const next = [...prefix, k];
    if (isPlainObject(v) && Object.keys(v).some((ck) => v[ck] !== undefined)) {
      paths.push(...collectLeafFieldPaths(v, next));
    } else {
      paths.push(joinFieldPath(next));
    }
  }
  return paths;
}

function expandUpdateData(data: Record<string, unknown>): {
  fields: Record<string, FirestoreValue>;
  fieldPaths: string[];
} {
  const nested: Record<string, unknown> = {};
  const fieldPaths: string[] = [];

  for (const [rawKey, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (rawKey.includes('.')) {
      const segments = rawKey.split('.');
      let cursor = nested;
      for (let i = 0; i < segments.length - 1; i += 1) {
        const seg = segments[i];
        if (!isPlainObject(cursor[seg])) cursor[seg] = {};
        cursor = cursor[seg] as Record<string, unknown>;
      }
      cursor[segments[segments.length - 1]] = value;
      fieldPaths.push(joinFieldPath(segments));
    } else {
      nested[rawKey] = value;
      fieldPaths.push(escapeFieldSegment(rawKey));
    }
  }

  return {
    fields: toFirestoreFields(nested),
    fieldPaths: Array.from(new Set(fieldPaths)),
  };
}

function docIdFromPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

function parentPathFromCollectionPath(collectionPath: string): {
  parentSubpath: string;
  collectionId: string;
} {
  const parts = collectionPath.split('/').filter(Boolean);
  const collectionId = parts[parts.length - 1] || '';
  const parentParts = parts.slice(0, -1);
  return {
    parentSubpath: parentParts.join('/'),
    collectionId,
  };
}

function encodeDocPathSegments(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join('/');
}

function randomFirestoreId(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

type WhereOp =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'in'
  | 'not-in'
  | 'array-contains'
  | 'array-contains-any';

const OP_MAP: Record<WhereOp, string> = {
  '==': 'EQUAL',
  '!=': 'NOT_EQUAL',
  '<': 'LESS_THAN',
  '<=': 'LESS_THAN_OR_EQUAL',
  '>': 'GREATER_THAN',
  '>=': 'GREATER_THAN_OR_EQUAL',
  in: 'IN',
  'not-in': 'NOT_IN',
  'array-contains': 'ARRAY_CONTAINS',
  'array-contains-any': 'ARRAY_CONTAINS_ANY',
};

interface WhereClause {
  field: string;
  op: WhereOp;
  value: unknown;
}

interface OrderClause {
  field: string;
  direction: 'ASCENDING' | 'DESCENDING';
}

interface FirestoreWrite {
  update?: {
    name: string;
    fields: Record<string, FirestoreValue>;
  };
  updateMask?: {
    fieldPaths: string[];
  };
  currentDocument?: {
    exists?: boolean;
  };
  delete?: string;
}

export class RestDocumentSnapshot {
  readonly exists: boolean;
  readonly id: string;
  readonly ref: RestDocumentReference;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly rawData: any;

  constructor(ref: RestDocumentReference, doc?: FirestoreDocument) {
    this.ref = ref;
    this.id = ref.id;
    this.exists = Boolean(doc && doc.name);
    this.rawData = this.exists ? fromFirestoreDoc(doc) : undefined;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data(): any {
    return this.rawData;
  }
}

export class RestQuerySnapshot {
  readonly docs: RestDocumentSnapshot[];
  readonly size: number;
  readonly empty: boolean;

  constructor(docs: RestDocumentSnapshot[]) {
    this.docs = docs;
    this.size = docs.length;
    this.empty = docs.length === 0;
  }
}

export class RestDocumentReference {
  readonly id: string;
  readonly path: string;

  constructor(
    private readonly db: RestFirestore,
    path: string
  ) {
    this.path = path.replace(/^\/+|\/+$/g, '');
    this.id = docIdFromPath(this.path);
  }

  get fullName(): string {
    return `${this.db.documentsRootName}/${this.path}`;
  }

  collection(collectionPath: string): RestCollectionReference {
    const clean = collectionPath.replace(/^\/+|\/+$/g, '');
    return new RestCollectionReference(this.db, `${this.path}/${clean}`);
  }

  async get(transaction?: string): Promise<RestDocumentSnapshot> {
    return this.db._getDocument(this, transaction);
  }

  async set(data: object, options?: { merge?: boolean }): Promise<void> {
    return this.db._setDocument(this, data as Record<string, unknown>, options);
  }

  async update(data: object): Promise<void> {
    return this.db._updateDocument(this, data as Record<string, unknown>);
  }

  async delete(): Promise<void> {
    return this.db._deleteDocument(this);
  }
}

export class RestAggregateQuery {
  constructor(private readonly query: RestQuery) {}

  async get(): Promise<{ data: () => { count: number } }> {
    const count = await this.query._count();
    return {
      data: () => ({ count }),
    };
  }
}

export class RestQuery {
  constructor(
    protected readonly db: RestFirestore,
    readonly path: string,
    protected readonly filters: WhereClause[] = [],
    protected readonly orders: OrderClause[] = [],
    protected readonly limitCount?: number,
    protected readonly allDescendants = false
  ) {}

  where(field: string, op: WhereOp, value: unknown): RestQuery {
    return new RestQuery(
      this.db,
      this.path,
      [...this.filters, { field, op, value }],
      this.orders,
      this.limitCount,
      this.allDescendants
    );
  }

  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): RestQuery {
    return new RestQuery(
      this.db,
      this.path,
      this.filters,
      [
        ...this.orders,
        { field, direction: direction === 'desc' ? 'DESCENDING' : 'ASCENDING' },
      ],
      this.limitCount,
      this.allDescendants
    );
  }

  limit(n: number): RestQuery {
    return new RestQuery(
      this.db,
      this.path,
      this.filters,
      this.orders,
      n,
      this.allDescendants
    );
  }

  count(): RestAggregateQuery {
    return new RestAggregateQuery(this);
  }

  async get(transaction?: string): Promise<RestQuerySnapshot> {
    return this.db._runQuery(this, transaction);
  }

  async _count(): Promise<number> {
    return this.db._runCountQuery(this);
  }

  _isCollectionGroup(): boolean {
    return this.allDescendants;
  }

  _hasImpossibleFilter(): boolean {
    return this.filters.some(
      (f) => (f.op === 'in' || f.op === 'array-contains-any') && Array.isArray(f.value) && f.value.length === 0
    );
  }

  _toStructuredQuery(): Record<string, unknown> {
    const { collectionId } = parentPathFromCollectionPath(this.path);
    const structured: Record<string, unknown> = {
      from: [
        this.allDescendants
          ? { collectionId, allDescendants: true }
          : { collectionId },
      ],
    };

    const validFilters = this.filters.filter(
      (f) => !(f.op === 'not-in' && Array.isArray(f.value) && f.value.length === 0)
    );

    if (validFilters.length === 1) {
      const f = validFilters[0];
      structured.where = {
        fieldFilter: {
          field: { fieldPath: joinFieldPath(f.field.split('.')) },
          op: OP_MAP[f.op],
          value: toFirestoreValue(f.value),
        },
      };
    } else if (validFilters.length > 1) {
      structured.where = {
        compositeFilter: {
          op: 'AND',
          filters: validFilters.map((f) => ({
            fieldFilter: {
              field: { fieldPath: joinFieldPath(f.field.split('.')) },
              op: OP_MAP[f.op],
              value: toFirestoreValue(f.value),
            },
          })),
        },
      };
    }

    if (this.orders.length > 0) {
      structured.orderBy = this.orders.map((o) => ({
        field: { fieldPath: joinFieldPath(o.field.split('.')) },
        direction: o.direction,
      }));
    }

    if (typeof this.limitCount === 'number' && this.limitCount > 0) {
      structured.limit = this.limitCount;
    }

    return structured;
  }
}

export class RestCollectionReference extends RestQuery {
  readonly id: string;

  constructor(db: RestFirestore, path: string) {
    const clean = path.replace(/^\/+|\/+$/g, '');
    super(db, clean);
    this.id = docIdFromPath(clean);
  }

  doc(docId?: string): RestDocumentReference {
    const id = (docId || randomFirestoreId()).replace(/^\/+|\/+$/g, '');
    return new RestDocumentReference(this.db, `${this.path}/${id}`);
  }

  async add(data: object): Promise<RestDocumentReference> {
    const ref = this.doc();
    await ref.set(data);
    return ref;
  }
}

export class RestWriteBatch {
  protected writes: FirestoreWrite[] = [];

  constructor(protected readonly db: RestFirestore) {}

  set(
    ref: RestDocumentReference,
    data: object,
    options?: { merge?: boolean }
  ): this {
    const write: FirestoreWrite = {
      update: {
        name: ref.fullName,
        fields: toFirestoreFields(data as Record<string, unknown>),
      },
    };
    if (options?.merge) {
      const fieldPaths = collectLeafFieldPaths(data as Record<string, unknown>);
      write.updateMask = { fieldPaths };
    }
    this.writes.push(write);
    return this;
  }

  update(ref: RestDocumentReference, data: object): this {
    const { fields, fieldPaths } = expandUpdateData(data as Record<string, unknown>);
    this.writes.push({
      update: {
        name: ref.fullName,
        fields,
      },
      updateMask: { fieldPaths },
      currentDocument: { exists: true },
    });
    return this;
  }

  delete(ref: RestDocumentReference): this {
    this.writes.push({
      delete: ref.fullName,
    });
    return this;
  }

  async commit(): Promise<void> {
    if (this.writes.length === 0) return;
    await this.db._commit(this.writes);
    this.writes = [];
  }
}

export class RestTransaction extends RestWriteBatch {
  constructor(
    db: RestFirestore,
    private readonly transactionId: string
  ) {
    super(db);
  }

  async get(target: RestDocumentReference): Promise<RestDocumentSnapshot>;
  async get(target: RestQuery): Promise<RestQuerySnapshot>;
  async get(
    target: RestDocumentReference | RestQuery
  ): Promise<RestDocumentSnapshot | RestQuerySnapshot> {
    if (target instanceof RestDocumentReference) {
      return this.db._getDocument(target, this.transactionId);
    }
    return this.db._runQuery(target, this.transactionId);
  }

  _getWrites(): FirestoreWrite[] {
    return this.writes;
  }
}

export class RestFirestore {
  readonly documentsRootName: string;
  readonly baseUrl: string;

  constructor(private readonly creds: ServiceAccountCredentials) {
    this.documentsRootName = `projects/${creds.projectId}/databases/(default)/documents`;
    this.baseUrl = `https://firestore.googleapis.com/v1/${this.documentsRootName}`;
  }

  settings(_opts?: Record<string, unknown>): void {
    // No-op: REST client always strips undefined properties.
  }

  collection(collectionPath: string): RestCollectionReference {
    return new RestCollectionReference(this, collectionPath);
  }

  collectionGroup(collectionId: string): RestQuery {
    return new RestQuery(this, collectionId, [], [], undefined, true);
  }

  doc(docPath: string): RestDocumentReference {
    return new RestDocumentReference(this, docPath);
  }

  async getAll(...refs: RestDocumentReference[]): Promise<RestDocumentSnapshot[]> {
    if (refs.length === 0) return [];
    const headers = await this._authHeaders();
    const res = await fetchWithRetry(`${this.baseUrl}:batchGet`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        documents: refs.map((r) => r.fullName),
      }),
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Firestore batchGet failed (${res.status}): ${await res.text()}`);
    }
    const rows = (await res.json()) as {
      found?: FirestoreDocument;
      missing?: string;
    }[];
    const byName = new Map<string, FirestoreDocument>();
    for (const row of rows) {
      if (row.found?.name) {
        byName.set(row.found.name, row.found);
      }
    }
    return refs.map((ref) => new RestDocumentSnapshot(ref, byName.get(ref.fullName)));
  }

  batch(): RestWriteBatch {
    return new RestWriteBatch(this);
  }

  async runTransaction<T>(fn: (tx: RestTransaction) => Promise<T>): Promise<T> {
    const maxAttempts = 3;
    let lastError: unknown;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const txId = await this._beginTransaction();
      const tx = new RestTransaction(this, txId);
      try {
        const result = await fn(tx);
        await this._commit(tx._getWrites(), txId);
        return result;
      } catch (err) {
        lastError = err;
        await this._rollback(txId).catch(() => {});
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < maxAttempts - 1 && (msg.includes('ABORTED') || msg.includes('(409)'))) {
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  private async _authHeaders(): Promise<Record<string, string>> {
    const { accessToken } = await getGoogleServiceAccountAccessToken({
      clientEmail: this.creds.clientEmail,
      privateKey: this.creds.privateKey,
      scopes: [FIRESTORE_SCOPE],
    });
    return {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  async _getDocument(
    ref: RestDocumentReference,
    transaction?: string
  ): Promise<RestDocumentSnapshot> {
    const headers = await this._authHeaders();
    const qs = transaction ? `?transaction=${encodeURIComponent(transaction)}` : '';
    const res = await fetchWithRetry(`${this.baseUrl}/${encodeDocPathSegments(ref.path)}${qs}`, {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
    if (res.status === 404) {
      return new RestDocumentSnapshot(ref, undefined);
    }
    if (!res.ok) {
      throw new Error(`Firestore GET failed (${res.status}): ${await res.text()}`);
    }
    const doc = (await res.json()) as FirestoreDocument;
    return new RestDocumentSnapshot(ref, doc);
  }

  async _setDocument(
    ref: RestDocumentReference,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ): Promise<void> {
    const headers = await this._authHeaders();
    const params = new URLSearchParams();
    if (options?.merge) {
      const paths = collectLeafFieldPaths(data);
      for (const fp of paths) {
        params.append('updateMask.fieldPaths', fp);
      }
      if (paths.length === 0) {
        return;
      }
    }
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetchWithTimeout(`${this.baseUrl}/${encodeDocPathSegments(ref.path)}${qs}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    });
    if (!res.ok) {
      throw new Error(`Firestore SET failed (${res.status}): ${await res.text()}`);
    }
  }

  async _updateDocument(ref: RestDocumentReference, data: Record<string, unknown>): Promise<void> {
    const { fields, fieldPaths } = expandUpdateData(data);
    if (fieldPaths.length === 0) return;

    const headers = await this._authHeaders();
    const params = new URLSearchParams();
    params.set('currentDocument.exists', 'true');
    for (const fp of fieldPaths) {
      params.append('updateMask.fieldPaths', fp);
    }
    const res = await fetchWithTimeout(
      `${this.baseUrl}/${encodeDocPathSegments(ref.path)}?${params.toString()}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ fields }),
      }
    );
    if (!res.ok) {
      throw new Error(`Firestore UPDATE failed (${res.status}): ${await res.text()}`);
    }
  }

  async _deleteDocument(ref: RestDocumentReference): Promise<void> {
    const headers = await this._authHeaders();
    const res = await fetchWithTimeout(`${this.baseUrl}/${encodeDocPathSegments(ref.path)}`, {
      method: 'DELETE',
      headers,
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Firestore DELETE failed (${res.status}): ${await res.text()}`);
    }
  }

  async _runQuery(query: RestQuery, transaction?: string): Promise<RestQuerySnapshot> {
    if (query._hasImpossibleFilter()) {
      return new RestQuerySnapshot([]);
    }
    const headers = await this._authHeaders();
    const { parentSubpath } = query._isCollectionGroup()
      ? { parentSubpath: '' }
      : parentPathFromCollectionPath(query.path);
    const parentUrl = parentSubpath
      ? `${this.baseUrl}/${encodeDocPathSegments(parentSubpath)}:runQuery`
      : `${this.baseUrl}:runQuery`;

    const res = await fetchWithRetry(parentUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        structuredQuery: query._toStructuredQuery(),
        ...(transaction ? { transaction } : {}),
      }),
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Firestore runQuery failed (${res.status}): ${await res.text()}`);
    }
    const rows = (await res.json()) as { document?: FirestoreDocument }[];
    const docs: RestDocumentSnapshot[] = [];
    for (const row of rows) {
      if (!row.document?.name) continue;
      const prefix = `${this.documentsRootName}/`;
      const relPath = row.document.name.startsWith(prefix)
        ? row.document.name.slice(prefix.length)
        : row.document.name;
      docs.push(new RestDocumentSnapshot(new RestDocumentReference(this, relPath), row.document));
    }
    return new RestQuerySnapshot(docs);
  }

  async _runCountQuery(query: RestQuery): Promise<number> {
    if (query._hasImpossibleFilter()) return 0;
    const headers = await this._authHeaders();
    const { parentSubpath } = query._isCollectionGroup()
      ? { parentSubpath: '' }
      : parentPathFromCollectionPath(query.path);
    const parentUrl = parentSubpath
      ? `${this.baseUrl}/${encodeDocPathSegments(parentSubpath)}:runAggregationQuery`
      : `${this.baseUrl}:runAggregationQuery`;

    const res = await fetchWithRetry(parentUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        structuredAggregationQuery: {
          structuredQuery: query._toStructuredQuery(),
          aggregations: [{ alias: 'count', count: {} }],
        },
      }),
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Firestore count query failed (${res.status}): ${await res.text()}`);
    }
    const rows = (await res.json()) as {
      result?: { aggregateFields?: { count?: { integerValue?: string } } };
    }[];
    const countStr = rows[0]?.result?.aggregateFields?.count?.integerValue;
    return Number(countStr || 0);
  }

  async _commit(writes: FirestoreWrite[], transaction?: string): Promise<void> {
    const headers = await this._authHeaders();
    // Firestore commit limit is 500 writes per request
    const chunkSize = 450;
    for (let i = 0; i < writes.length; i += chunkSize) {
      const chunk = writes.slice(i, i + chunkSize);
      const res = await fetchWithTimeout(`${this.baseUrl}:commit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          writes: chunk,
          ...(transaction ? { transaction } : {}),
        }),
      });
      if (!res.ok) {
        throw new Error(`Firestore commit failed (${res.status}): ${await res.text()}`);
      }
    }
  }

  private async _beginTransaction(): Promise<string> {
    const headers = await this._authHeaders();
    const res = await fetchWithTimeout(`${this.baseUrl}:beginTransaction`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ options: { readWrite: {} } }),
    });
    if (!res.ok) {
      throw new Error(`Firestore beginTransaction failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { transaction?: string };
    if (!json.transaction) {
      throw new Error('Firestore beginTransaction returned no transaction token');
    }
    return json.transaction;
  }

  private async _rollback(transaction: string): Promise<void> {
    const headers = await this._authHeaders();
    await fetchWithTimeout(`${this.baseUrl}:rollback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ transaction }),
    }, 5000);
  }
}

// =============================================================================
// FCM HTTP v1 REST API
// =============================================================================

export interface FcmMulticastResponse {
  successCount: number;
  failureCount: number;
  responses: { success: boolean; error?: { code?: string; message?: string } }[];
}

export async function sendFcmMulticastRest(
  creds: ServiceAccountCredentials,
  params: {
    tokens: string[];
    title: string;
    body: string;
    link: string;
  }
): Promise<FcmMulticastResponse> {
  const { accessToken } = await getGoogleServiceAccountAccessToken({
    clientEmail: creds.clientEmail,
    privateKey: creds.privateKey,
    scopes: [FCM_SCOPE],
  });

  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/messages:send`;
  const results = await Promise.all(
    params.tokens.map(async (token) => {
      try {
        const res = await fetchWithTimeout(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: {
              token,
              notification: {
                title: params.title,
                body: params.body,
              },
              data: {
                link: params.link,
                title: params.title,
                body: params.body,
              },
              android: {
                priority: 'HIGH',
                notification: {
                  channel_id: 'rca_admin_alerts',
                  sound: 'default',
                  default_vibrate_timings: true,
                },
              },
              apns: {
                payload: {
                  aps: {
                    sound: 'default',
                  },
                },
              },
              webpush: {
                headers: {
                  Urgency: 'high',
                },
                fcm_options: {
                  link: params.link,
                },
              },
            },
          }),
        });
        if (res.ok) {
          return { success: true };
        }
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: { status?: string; message?: string };
        };
        return {
          success: false,
          error: {
            code: errJson.error?.status || String(res.status),
            message: errJson.error?.message || `HTTP ${res.status}`,
          },
        };
      } catch (err) {
        return {
          success: false,
          error: {
            code: 'NETWORK_ERROR',
            message: err instanceof Error ? err.message : 'FCM request failed',
          },
        };
      }
    })
  );

  const successCount = results.filter((r) => r.success).length;
  return {
    successCount,
    failureCount: results.length - successCount,
    responses: results,
  };
}
