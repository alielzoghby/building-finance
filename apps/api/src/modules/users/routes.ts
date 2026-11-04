import { Hono } from 'hono';
import {
  CreateUserRequestSchema,
  ErrorCodes,
  UpdateUserRequestSchema,
  type UserDto,
} from '@bfm/contracts';
import type { AppUserRow } from '../../db/types';
import { diff, writeAudit } from '../../platform/audit';
import { adminOnly, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { hashPassword } from '../../platform/crypto';
import { AppError, Errors } from '../../platform/errors';
import { parseJson, uuidParam } from '../../platform/validation';

function toDto(u: AppUserRow): UserDto {
  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    role: u.role,
    isActive: u.is_active,
    lastLoginAt: u.last_login_at ? u.last_login_at.toISOString() : null,
    createdAt: u.created_at.toISOString(),
  };
}

export const userRoutes = new Hono<AppEnv>()
  .use('*', requireAuth, adminOnly)
  .get('/', async (c) => {
    const rows = await c.var.db
      .selectFrom('app_users')
      .selectAll()
      .where('building_id', '=', c.var.user.buildingId)
      .orderBy('full_name')
      .execute();
    return c.json(rows.map(toDto));
  })
  .post('/', async (c) => {
    const input = await parseJson(c, CreateUserRequestSchema);
    const me = c.var.user;
    const passwordHash = await hashPassword(input.password, c.var.config.pbkdf2Iterations);
    const row = await c.var.db.transaction().execute(async (trx) => {
      const created = await trx
        .insertInto('app_users')
        .values({
          building_id: me.buildingId,
          full_name: input.fullName,
          email: input.email,
          password_hash: passwordHash,
          role: input.role,
          created_by: me.id,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await writeAudit(trx, {
        buildingId: me.buildingId,
        userId: me.id,
        entityType: 'app_user',
        entityId: created.id,
        action: 'CREATE',
        newValues: { fullName: created.full_name, email: created.email, role: created.role },
      });
      return created;
    });
    return c.json(toDto(row), 201);
  })
  .patch('/:id', async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, UpdateUserRequestSchema);
    const me = c.var.user;
    if (id === me.id && (input.role !== undefined || input.isActive === false)) {
      throw new AppError(ErrorCodes.CANNOT_MODIFY_SELF, 422, 'You cannot change your own role or deactivate yourself');
    }
    const passwordHash = input.password ? await hashPassword(input.password, c.var.config.pbkdf2Iterations) : undefined;

    const row = await c.var.db.transaction().execute(async (trx) => {
      const before = await trx
        .selectFrom('app_users')
        .selectAll()
        .where('id', '=', id)
        .where('building_id', '=', me.buildingId)
        .forUpdate()
        .executeTakeFirst();
      if (!before) throw Errors.notFound('User');

      const updated = await trx
        .updateTable('app_users')
        .set({
          ...(input.fullName !== undefined ? { full_name: input.fullName } : {}),
          ...(input.role !== undefined ? { role: input.role } : {}),
          ...(input.isActive !== undefined ? { is_active: input.isActive } : {}),
          // A reset password also unlocks the account and invalidates older access tokens.
          ...(passwordHash
            ? { password_hash: passwordHash, password_changed_at: new Date(Math.floor(Date.now() / 1000) * 1000), failed_login_count: 0, locked_until: null }
            : {}),
        })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();

      // Deactivation or password change ends all existing sessions.
      if (passwordHash || input.isActive === false) {
        await trx
          .updateTable('user_sessions')
          .set({ revoked_at: new Date() })
          .where('user_id', '=', id)
          .where('revoked_at', 'is', null)
          .execute();
      }

      const changes = diff(
        { fullName: before.full_name, role: before.role, isActive: before.is_active } as Record<string, unknown>,
        { fullName: input.fullName, role: input.role, isActive: input.isActive },
      );
      await writeAudit(trx, {
        buildingId: me.buildingId,
        userId: me.id,
        entityType: 'app_user',
        entityId: id,
        action: 'UPDATE',
        oldValues: changes?.old ?? {},
        newValues: { ...(changes?.new ?? {}), ...(passwordHash ? { passwordChanged: true } : {}) },
      });
      return updated;
    });
    return c.json(toDto(row));
  });
