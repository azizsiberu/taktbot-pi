import crypto from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AuthStatusResponse, AuthUser } from '@takt/shared';
import type { ServerConfig } from '../config.js';
import type { TaktDb } from '../db/index.js';
import { appMeta, users, type UserRow } from '../db/schema.js';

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

function signSessionToken(userId: string, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, v: 1 })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string, secret: string): string | null {
  const dot = token.indexOf('.');
  if (dot === -1) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
    };
    return typeof parsed.uid === 'string' ? parsed.uid : null;
  } catch {
    return null;
  }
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
    const uid = verifySessionToken(cookieVal, sessionSecret);
    if (uid) {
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
      ((pathname === '/api/plugins/oauth/callback' || pathname === '/api/pi/oauth/callback') && c.req.method === 'GET')
    ) {
      return next();
    }

    // Allow live connection test during first-run onboarding before an Owner exists
    if (pathname === '/api/connection/test' && c.req.method === 'POST') {
      const hasEnvSecret = Boolean(config.authPassword.trim() || config.authToken.trim());
      if (getOwnerCount(db) === 0 && !hasEnvSecret) {
        return next();
      }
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

export function setAuthCookie(c: Context, userId: string, sessionSecret: string): void {
  setCookie(c, COOKIE_NAME, signSessionToken(userId, sessionSecret), {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isRequestHttps(c),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearAuthCookie(c: Context): void {
  deleteCookie(c, COOKIE_NAME, { path: '/' });
}
