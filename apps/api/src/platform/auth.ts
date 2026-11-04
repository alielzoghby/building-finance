import { createMiddleware } from 'hono/factory';
import { sign, verify } from 'hono/jwt';
import { ErrorCodes, type Role } from '@bfm/contracts';
import type { AppEnv, CurrentUser } from './context';
import { AppError, Errors } from './errors';

interface AccessTokenPayload {
  sub: string;
  bid: string;
  iat: number;
  exp: number;
  typ: 'access';
  [key: string]: unknown;
}

export async function signAccessToken(
  user: { id: string; buildingId: string },
  secret: string,
  ttlSeconds: number,
  now = Date.now(),
): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(now / 1000);
  const exp = iat + ttlSeconds;
  const payload: AccessTokenPayload = { sub: user.id, bid: user.buildingId, iat, exp, typ: 'access' };
  return { token: await sign(payload, secret, 'HS256'), expiresAt: new Date(exp * 1000) };
}

/**
 * Verifies the bearer token, then loads the user from the DB on every request so that
 * deactivation and role changes take effect immediately (not only after token expiry).
 */
export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('Authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) throw Errors.unauthenticated();

  let payload: AccessTokenPayload;
  try {
    payload = (await verify(token, c.var.config.jwtSecret, 'HS256')) as AccessTokenPayload;
  } catch {
    throw Errors.unauthenticated();
  }
  if (payload.typ !== 'access' || typeof payload.sub !== 'string') throw Errors.unauthenticated();

  const row = await c.var.db
    .selectFrom('app_users')
    .select(['id', 'building_id', 'role', 'full_name', 'email', 'is_active', 'password_changed_at'])
    .where('id', '=', payload.sub)
    .executeTakeFirst();
  if (!row) throw Errors.unauthenticated();
  if (!row.is_active) throw new AppError(ErrorCodes.USER_INACTIVE, 401, 'User is inactive');
  // Tokens issued before a password change are no longer valid.
  if (row.password_changed_at && payload.iat * 1000 < row.password_changed_at.getTime()) throw Errors.unauthenticated();

  const user: CurrentUser = {
    id: row.id,
    buildingId: row.building_id,
    role: row.role,
    fullName: row.full_name,
    email: row.email,
  };
  c.set('user', user);
  await next();
});

export const requireRole = (...roles: Role[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!roles.includes(c.var.user.role)) throw Errors.forbidden();
    await next();
  });

/** Write access for daily operations (BRD v1.1 §11 permission matrix). */
export const canOperate = requireRole('ADMIN', 'ACCOUNTANT');
export const adminOnly = requireRole('ADMIN');
