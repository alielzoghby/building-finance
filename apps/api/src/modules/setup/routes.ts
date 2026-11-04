import { Hono } from 'hono';
import { todayInTimeZone } from '@bfm/domain';
import { adminOnly, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { getBuilding } from '../building/routes';
import * as setup from './service';

// requireAuth is applied per route (not with '*') so it never touches the public /setup/bootstrap route.
export const setupRoutes = new Hono<AppEnv>()
  .get('/', requireAuth, async (c) => {
    const b = await getBuilding(c.var.db, c.var.user.buildingId);
    return c.json(await setup.getSetupState(c.var.db, b.id, todayInTimeZone(b.timezone)));
  })
  .post('/complete', requireAuth, adminOnly, async (c) => {
    await setup.completeSetup(c.var.db, c.var.user);
    const b = await getBuilding(c.var.db, c.var.user.buildingId);
    return c.json(await setup.getSetupState(c.var.db, b.id, todayInTimeZone(b.timezone)));
  })
  .post('/reopen', requireAuth, adminOnly, async (c) => {
    await setup.reopenSetup(c.var.db, c.var.user);
    const b = await getBuilding(c.var.db, c.var.user.buildingId);
    return c.json(await setup.getSetupState(c.var.db, b.id, todayInTimeZone(b.timezone)));
  });
