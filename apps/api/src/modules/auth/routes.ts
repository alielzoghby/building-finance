import { Hono } from 'hono';
import {
  BootstrapRequestSchema,
  ChangePasswordRequestSchema,
  LoginRequestSchema,
  RefreshRequestSchema,
  type AuthUser,
} from '@bfm/contracts';
import type { AppEnv } from '../../platform/context';
import { requireAuth } from '../../platform/auth';
import { timingSafeEqual } from '../../platform/crypto';
import { Errors } from '../../platform/errors';
import { parseJson } from '../../platform/validation';
import * as service from './service';

const encoder = new TextEncoder();

export const authRoutes = new Hono<AppEnv>()
  .post('/setup/bootstrap', async (c) => {
    const expected = c.var.config.bootstrapToken;
    if (!expected) throw Errors.notFound('Route');
    const provided = c.req.header('X-Bootstrap-Token') ?? '';
    if (!timingSafeEqual(encoder.encode(provided), encoder.encode(expected))) throw Errors.forbidden();
    const input = await parseJson(c, BootstrapRequestSchema);
    const result = await service.bootstrap(c.var.db, c.var.config, input);
    return c.json(result, 201);
  })
  .post('/auth/login', async (c) => {
    const input = await parseJson(c, LoginRequestSchema);
    return c.json(await service.login(c.var.db, c.var.config, input.email, input.password));
  })
  .post('/auth/refresh', async (c) => {
    const input = await parseJson(c, RefreshRequestSchema);
    return c.json(await service.refresh(c.var.db, c.var.config, input.refreshToken));
  })
  .post('/auth/logout', async (c) => {
    const input = await parseJson(c, RefreshRequestSchema);
    await service.logout(c.var.db, input.refreshToken);
    return c.body(null, 204);
  })
  .post('/auth/change-password', requireAuth, async (c) => {
    const input = await parseJson(c, ChangePasswordRequestSchema);
    return c.json(await service.changePassword(c.var.db, c.var.config, c.var.user.id, input.currentPassword, input.newPassword));
  })
  .get('/auth/me', requireAuth, (c) => {
    const u = c.var.user;
    const me: AuthUser = { id: u.id, buildingId: u.buildingId, fullName: u.fullName, email: u.email, role: u.role };
    return c.json(me);
  });
