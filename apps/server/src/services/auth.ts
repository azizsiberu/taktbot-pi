import crypto from 'node:crypto';
import { and, count, eq, lt } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AuthSessionInfo, AuthStatusResponse, AuthUser } from '@takt/shared';
import type { ServerConfig } from '../config.js';
import type { TaktDb } from '../db/index.js';
import { appMeta, authSessions, users, type UserRow } from '../db/schema.js';

const COOKIE_NAME = 'takt_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derivedHex = crypto.scryptSync(password, salt, 64).toString('hex');
  return safeEqual(derivedHex, expectedHex);
}

export function mapUserRow(row: UserRow): AuthUser {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    role: 'owner',
    createdAt: row.createdAt,
  };
}

export function getOrCreateSessionSecret(db: TaktDb, config: ServerConfig): string {
  if (config.sessionSecret && config.sessionSecret.trim().length >= 16) {
    return config.sessionSecret.trim();
  }
  const existing = db.select().from(appMeta).where(eq(appMeta.key, 'session_secret')).get();
  if (existing?.value) {
    return existing.value;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  db.insert(appMeta)
    .values({ key: 'session_secret', value: generated })
    .onConflictDoNothing()
    .run();
  return generated;
}

function signSessionToken(userId: string, sid: string | null, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, sid, v: 1 })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(
  token: string,
  secret: string
): { uid: string; sid: string | null } | null {
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      sid?: string | null;
    };
    if (typeof parsed.uid !== 'string') return null;
    return { uid: parsed.uid, sid: typeof parsed.sid === 'string' ? parsed.sid : null };
  } catch {
    return null;
  }
}

export function getCurrentSessionId(c: Context, sessionSecret: string): string | null {
  const cookieVal = getCookie(c, COOKIE_NAME);
  if (!cookieVal) return null;
  const parsed = verifySessionToken(cookieVal, sessionSecret);
  return parsed?.sid ?? null;
}

function createSession(db: TaktDb, userId: string, userAgent: string): string {
  const id = `ses_${crypto.randomUUID().slice(0, 16)}`;
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - SESSION_TTL_SECONDS * 1000).toISOString();
  db.delete(authSessions).where(lt(authSessions.createdAt, cutoff)).run();
  db.insert(authSessions)
    .values({ id, userId, userAgent: userAgent.slice(0, 240), createdAt: now, lastSeenAt: now })
    .run();
  return id;
}

export function listUserSessions(
  db: TaktDb,
  userId: string,
  currentSessionId: string | null
): AuthSessionInfo[] {
  const rows = db.select().from(authSessions).where(eq(authSessions.userId, userId)).all();
  return rows
    .map((row) => ({
      id: row.id,
      userAgent: row.userAgent,
      createdAt: row.createdAt,
      lastSeenAt: row.lastSeenAt,
      current: Boolean(currentSessionId && row.id === currentSessionId),
    }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export function revokeUserSession(db: TaktDb, userId: string, sessionId: string): void {
  db.delete(authSessions)
    .where(and(eq(authSessions.userId, userId), eq(authSessions.id, sessionId)))
    .run();
}

export function revokeOtherUserSessions(
  db: TaktDb,
  userId: string,
  keepSessionId: string | null
): void {
  const rows = db.select().from(authSessions).where(eq(authSessions.userId, userId)).all();
  for (const row of rows) {
    if (row.id !== keepSessionId) {
      db.delete(authSessions).where(eq(authSessions.id, row.id)).run();
    }
  }
}

export function verifyUserPassword(
  c: Context,
  db: TaktDb,
  config: ServerConfig,
  sessionSecret: string,
  password: string
): boolean {
  const { authenticated, user } = resolveAuthenticatedUser(c, db, config, sessionSecret);
  if (!authenticated || !user) return false;
  if (user.id === 'env-owner') {
    return Boolean(
      (config.authPassword && safeEqual(password, config.authPassword)) ||
        (config.authToken && safeEqual(password, config.authToken))
    );
  }
  const row = db.select().from(users).where(eq(users.id, user.id)).get();
  if (!row) return false;
  return verifyPassword(password, row.passwordHash);
}

export function getOwnerCount(db: TaktDb): number {
  const row = db.select({ total: count() }).from(users).get();
  return Number(row?.total ?? 0);
}

export function isAuthEnabled(config: ServerConfig): boolean {
  return !config.disableAuth;
}

export function isRequestHttps(c: Context): boolean {
  const fwdProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (fwdProto) return fwdProto === 'https';
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function resolveAuthenticatedUser(
  c: Context,
  db: TaktDb,
  config: ServerConfig,
  sessionSecret: string
): { authenticated: boolean; user: AuthUser | null } {
  if (!isAuthEnabled(config)) {
    const owner = db.select().from(users).limit(1).get();
    return { authenticated: true, user: owner ? mapUserRow(owner) : null };
  }

  // 1. Bearer header (internal @chief MCP token OR env TAKT_AUTH_TOKEN / TAKT_AUTH_PASSWORD)
  const authHeader = c.req.header('authorization') ?? '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    if (
      (config.internalToken && safeEqual(token, config.internalToken)) ||
      (config.authToken && safeEqual(token, config.authToken)) ||
      (config.authPassword && safeEqual(token, config.authPassword))
    ) {
      const owner = db.select().from(users).limit(1).get();
      return { authenticated: true, user: owner ? mapUserRow(owner) : null };
    }
  }

  // 2. Signed HttpOnly session cookie
  const cookieVal = getCookie(c, COOKIE_NAME);
  if (cookieVal) {
    const parsedToken = verifySessionToken(cookieVal, sessionSecret);
    const uid = parsedToken?.uid ?? null;
    if (uid) {
      if (parsedToken?.sid) {
        const sessionRow = db
          .select()
          .from(authSessions)
          .where(eq(authSessions.id, parsedToken.sid))
          .get();
        if (!sessionRow || sessionRow.userId !== uid) {
          return { authenticated: false, user: null };
        }
        const lastSeenMs = Date.parse(sessionRow.lastSeenAt);
        if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs > 60_000) {
          db.update(authSessions)
            .set({ lastSeenAt: new Date().toISOString() })
            .where(eq(authSessions.id, parsedToken.sid))
            .run();
        }
      }
      if (uid === 'env-owner') {
        return {
          authenticated: true,
          user: {
            id: 'env-owner',
            name: 'Owner',
            username: 'owner',
            role: 'owner',
            createdAt: new Date(0).toISOString(),
          },
        };
      }
      const userRow = db.select().from(users).where(eq(users.id, uid)).get();
      if (userRow) {
        return { authenticated: true, user: mapUserRow(userRow) };
      }
    }
  }

  return { authenticated: false, user: null };
}

export function getAuthStatus(
  c: Context,
  db: TaktDb,
  config: ServerConfig,
  sessionSecret: string
): AuthStatusResponse {
  const authRequired = isAuthEnabled(config);
  const ownerCount = getOwnerCount(db);
  const hasEnvSecret = Boolean(config.authPassword.trim() || config.authToken.trim());
  const needsSetup = authRequired && ownerCount === 0 && !hasEnvSecret;
  const { authenticated, user } = resolveAuthenticatedUser(c, db, config, sessionSecret);

  return {
    needsSetup,
    authRequired,
    authenticated,
    user,
  };
}

export function createAuthMiddleware(
  db: TaktDb,
  config: ServerConfig,
  sessionSecret: string
): MiddlewareHandler {
  return async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === '/api/health' ||
      pathname === '/api/auth/status' ||
      pathname === '/api/auth/setup' ||
      pathname === '/api/auth/login' ||
      pathname === '/api/auth/logout' ||
      ((pathname === '/api/branding' ||
        pathname === '/api/branding/favicon' ||
        pathname === '/api/branding/icon-192.png' ||
        pathname === '/api/branding/icon-512.png') &&
        c.req.method === 'GET') ||
      (pathname === '/api/pi/oauth/callback' && c.req.method === 'GET') ||
      (pathname === '/api/mcp/oauth/callback' && c.req.method === 'GET')
    ) {
      return next();
    }

    const { authenticated } = resolveAuthenticatedUser(c, db, config, sessionSecret);
    if (!authenticated) {
      return c.json({ error: 'Authentication required' }, 401);
    }

    return next();
  };
}

export function registerFirstOwner(
  db: TaktDb,
  input: { name: string; username: string; password: string }
): AuthUser {
  const name = input.name.trim();
  const username = input.username.trim().toLowerCase().replace(/[^a-z0-9._@-]+/g, '');
  const password = input.password;

  if (!name || name.length < 2) {
    throw new Error('Nama minimal 2 karakter');
  }
  if (!username || username.length < 2) {
    throw new Error('Username minimal 2 karakter (huruf/angka)');
  }
  if (!password || password.length < 6) {
    throw new Error('Password minimal 6 karakter');
  }

  // Atomic check-and-insert to prevent concurrent duplicate registration
  const existingCount = getOwnerCount(db);
  if (existingCount > 0) {
    const err = new Error('Registration is closed. Owner account already exists.');
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }

  const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  const passwordHash = hashPassword(password);

  db.insert(users)
    .values({
      id,
      name,
      username,
      passwordHash,
      role: 'owner',
      createdAt: now,
    })
    .run();

  return {
    id,
    name,
    username,
    role: 'owner',
    createdAt: now,
  };
}

export function authenticateLogin(
  db: TaktDb,
  config: ServerConfig,
  input: { username?: string; password: string }
): AuthUser | null {
  const password = input.password ?? '';
  const username = (input.username ?? '').trim().toLowerCase();

  // Check database owner account first
  if (getOwnerCount(db) > 0) {
    const candidate = username
      ? db.select().from(users).where(eq(users.username, username)).get()
      : db.select().from(users).limit(1).get();
    if (candidate && verifyPassword(password, candidate.passwordHash)) {
      return mapUserRow(candidate);
    }
  }

  // Fallback to env password/token if configured
  if (config.authPassword && safeEqual(password, config.authPassword)) {
    return {
      id: 'env-owner',
      name: 'Owner',
      username: 'owner',
      role: 'owner',
      createdAt: new Date(0).toISOString(),
    };
  }
  if (config.authToken && safeEqual(password, config.authToken)) {
    return {
      id: 'env-owner',
      name: 'Owner',
      username: 'owner',
      role: 'owner',
      createdAt: new Date(0).toISOString(),
    };
  }

  return null;
}

export function setAuthCookie(
  c: Context,
  db: TaktDb,
  userId: string,
  sessionSecret: string,
  userAgent = ''
): string {
  const sid = createSession(db, userId, userAgent);
  setCookie(c, COOKIE_NAME, signSessionToken(userId, sid, sessionSecret), {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isRequestHttps(c),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  return sid;
}

export function clearAuthCookie(c: Context, db?: TaktDb, sessionSecret?: string): void {
  if (db && sessionSecret) {
    const sid = getCurrentSessionId(c, sessionSecret);
    if (sid) {
      db.delete(authSessions).where(eq(authSessions.id, sid)).run();
    }
  }
  deleteCookie(c, COOKIE_NAME, { path: '/' });
}
