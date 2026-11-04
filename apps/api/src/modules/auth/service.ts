import { sql } from 'kysely';
import { todayInTimeZone } from '@bfm/domain';
import { ErrorCodes, type AuthTokensResponse, type BootstrapRequest } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { AppUserRow } from '../../db/types';
import { writeAudit } from '../../platform/audit';
import { signAccessToken } from '../../platform/auth';
import type { AppConfig } from '../../platform/config';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from '../../platform/crypto';
import { AppError, Errors } from '../../platform/errors';

// Used to keep login timing similar whether or not the email exists.
let dummyHashPromise: Promise<string> | null = null;
function dummyHash(iterations: number) {
  dummyHashPromise ??= hashPassword('dummy-password-for-timing', iterations);
  return dummyHashPromise;
}

async function issueTokens(db: Database, config: AppConfig, user: AppUserRow): Promise<AuthTokensResponse> {
  const access = await signAccessToken(
    { id: user.id, buildingId: user.building_id },
    config.jwtSecret,
    config.accessTokenTtlSeconds,
  );
  const refreshToken = randomToken(32);
  const refreshExpiresAt = new Date(Date.now() + config.refreshTokenTtlSeconds * 1000);
  await db
    .insertInto('user_sessions')
    .values({
      user_id: user.id,
      refresh_token_hash: await sha256Hex(refreshToken),
      expires_at: refreshExpiresAt,
    })
    .execute();
  return {
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt.toISOString(),
    refreshToken,
    refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
    user: {
      id: user.id,
      buildingId: user.building_id,
      fullName: user.full_name,
      email: user.email,
      role: user.role,
    },
  };
}

export async function login(
  db: Database,
  config: AppConfig,
  email: string,
  password: string,
): Promise<AuthTokensResponse> {
  const user = await db.selectFrom('app_users').selectAll().where('email', '=', email).executeTakeFirst();
  if (user?.locked_until && user.locked_until.getTime() > Date.now()) throw lockedError(user.locked_until);
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash(config.pbkdf2Iterations)));
  if (user && !ok) await recordFailedLogin(db, config, user);
  if (!user || !ok) {
    throw new AppError(ErrorCodes.INVALID_CREDENTIALS, 401, 'Invalid email or password');
  }
  if (!user.is_active) throw new AppError(ErrorCodes.USER_INACTIVE, 401, 'User is inactive');

  return db.transaction().execute(async (trx) => {
    await trx
      .updateTable('app_users')
      .set({ last_login_at: new Date(), failed_login_count: 0, locked_until: null })
      .where('id', '=', user.id)
      .execute();
    await writeAudit(trx, {
      buildingId: user.building_id,
      userId: user.id,
      entityType: 'app_user',
      entityId: user.id,
      action: 'LOGIN',
    });
    return issueTokens(trx, config, user);
  });
}

function lockedError(until: Date) {
  return new AppError(ErrorCodes.ACCOUNT_LOCKED, 429, 'Too many wrong passwords; try again later', {
    lockedUntil: until.toISOString(),
    retryAfterSeconds: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
  });
}

/**
 * Counts a wrong password (atomically). Reaching the limit locks the account for a while
 * (approved 2026-11-04: 5 attempts → 15 minutes) and the attempt is answered with ACCOUNT_LOCKED.
 */
async function recordFailedLogin(db: Database, config: AppConfig, user: AppUserRow) {
  const row = await db
    .updateTable('app_users')
    .set({
      failed_login_count: sql<number>`CASE WHEN failed_login_count + 1 >= ${config.loginMaxAttempts} THEN 0 ELSE failed_login_count + 1 END`,
      locked_until: sql<Date | null>`CASE WHEN failed_login_count + 1 >= ${config.loginMaxAttempts}
        THEN now() + make_interval(mins => ${config.loginLockMinutes}) ELSE locked_until END`,
    })
    .where('id', '=', user.id)
    .returning(['locked_until'])
    .executeTakeFirstOrThrow();
  if (row.locked_until && row.locked_until.getTime() > Date.now()) {
    await writeAudit(db, {
      buildingId: user.building_id,
      userId: user.id,
      entityType: 'app_user',
      entityId: user.id,
      action: 'STATUS_CHANGE',
      newValues: { lockedUntil: row.locked_until.toISOString() },
      reason: 'كلمة سر غلط أكتر من المسموح',
    });
    throw lockedError(row.locked_until);
  }
}

/**
 * Changes the caller's password: every session (all devices) is signed out, older access tokens stop
 * working, and fresh tokens are returned for this device.
 */
export async function changePassword(
  db: Database,
  config: AppConfig,
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<AuthTokensResponse> {
  const user = await db.selectFrom('app_users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
  if (!(await verifyPassword(currentPassword, user.password_hash))) {
    throw Errors.unprocessable(ErrorCodes.WRONG_PASSWORD, 'The current password is wrong');
  }
  const hash = await hashPassword(newPassword, config.pbkdf2Iterations);
  return db.transaction().execute(async (trx) => {
    // Whole seconds: a token issued in the same second (JWT iat) must stay valid.
    const changedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    await trx.updateTable('app_users').set({ password_hash: hash, password_changed_at: changedAt, updated_at: new Date() }).where('id', '=', userId).execute();
    await trx.updateTable('user_sessions').set({ revoked_at: new Date() }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
    await writeAudit(trx, { buildingId: user.building_id, userId, entityType: 'app_user', entityId: userId, action: 'UPDATE', newValues: { password: 'changed' } });
    return issueTokens(trx, config, user);
  });
}

/**
 * Rotates the refresh token. Reusing an already-revoked token is treated as theft:
 * all of the user's sessions are revoked.
 */
export async function refresh(db: Database, config: AppConfig, refreshToken: string): Promise<AuthTokensResponse> {
  const hash = await sha256Hex(refreshToken);
  return db.transaction().execute(async (trx) => {
    const session = await trx
      .selectFrom('user_sessions')
      .selectAll()
      .where('refresh_token_hash', '=', hash)
      .forUpdate()
      .executeTakeFirst();
    if (!session) throw Errors.unauthenticated();

    if (session.revoked_at) {
      await trx
        .updateTable('user_sessions')
        .set({ revoked_at: new Date() })
        .where('user_id', '=', session.user_id)
        .where('revoked_at', 'is', null)
        .execute();
      return { reused: true as const };
    }
    if (session.expires_at.getTime() <= Date.now()) throw Errors.unauthenticated();

    const user = await trx.selectFrom('app_users').selectAll().where('id', '=', session.user_id).executeTakeFirst();
    if (!user || !user.is_active) throw Errors.unauthenticated();

    await trx.updateTable('user_sessions').set({ revoked_at: new Date() }).where('id', '=', session.id).execute();
    return issueTokens(trx, config, user);
  }).then((result) => {
    // Throw outside the transaction so the mass revocation above is committed.
    if ('reused' in result) throw Errors.unauthenticated();
    return result;
  });
}

export async function logout(db: Database, refreshToken: string): Promise<void> {
  await db
    .updateTable('user_sessions')
    .set({ revoked_at: new Date() })
    .where('refresh_token_hash', '=', await sha256Hex(refreshToken))
    .where('revoked_at', 'is', null)
    .execute();
}

/** One-time setup: creates the building and its first ADMIN. Fails if a building already exists. */
export async function bootstrap(db: Database, config: AppConfig, input: BootstrapRequest) {
  const passwordHash = await hashPassword(input.admin.password, config.pbkdf2Iterations);
  return db.transaction().execute(async (trx) => {
    // Serialise concurrent bootstrap attempts.
    await sql`LOCK TABLE buildings IN EXCLUSIVE MODE`.execute(trx);
    const existing = await trx.selectFrom('buildings').select('id').executeTakeFirst();
    if (existing) {
      throw Errors.conflict(ErrorCodes.ALREADY_BOOTSTRAPPED, 'The building is already set up');
    }
    const building = await trx
      .insertInto('buildings')
      .values({
        name: input.building.name,
        address: input.building.address ?? null,
        floors_count: input.building.floorsCount ?? null,
        // Default: the current month in the building timezone (buildings.timezone defaults to Africa/Cairo).
        system_start_date: input.building.systemStartDate ?? `${todayInTimeZone('Africa/Cairo').slice(0, 8)}01`,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('financial_accounts')
      .values([
        { building_id: building.id, account_type: 'OPERATING', name: 'الرصيد التشغيلي' },
        { building_id: building.id, account_type: 'RESERVE', name: 'الحصالة الاحتياطية' },
      ])
      .execute();
    const admin = await trx
      .insertInto('app_users')
      .values({
        building_id: building.id,
        full_name: input.admin.fullName,
        email: input.admin.email,
        password_hash: passwordHash,
        role: 'ADMIN',
        created_by: null,
      })
      .returning(['id', 'email', 'full_name', 'role'])
      .executeTakeFirstOrThrow();
    await writeAudit(trx, {
      buildingId: building.id,
      userId: admin.id,
      entityType: 'building',
      entityId: building.id,
      action: 'CREATE',
      newValues: { name: building.name, systemStartDate: building.system_start_date, adminEmail: admin.email },
    });
    return { buildingId: building.id, adminId: admin.id };
  });
}
