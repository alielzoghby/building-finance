import { Hono } from 'hono';
import { CreateAdjustmentRequestSchema, ReverseWithOverdraftRequestSchema, SetOpeningBalanceRequestSchema } from '@bfm/contracts';
import { adminOnly, canOperate, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { isDryRun, maybeDryRun } from '../../platform/dry-run';
import { runIdempotent, validateIdempotencyKey } from '../../platform/idempotency';
import { parseJson, uuidParam } from '../../platform/validation';
import * as dues from './service';

// `?dryRun=1` returns the re-allocations that would happen, without saving anything.
export const adjustmentRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/:id', async (c) => c.json(await dues.getAdjustment(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, CreateAdjustmentRequestSchema);
    if (isDryRun(c.req.query('dryRun'))) {
      const r = await maybeDryRun(c.var.db, true, (trx) => dues.createAdjustment(trx, c.var.user, input));
      return c.json({ dryRun: true, reallocations: r.reallocations });
    }
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'adjustments.create', requestBody: input },
      async (trx) => {
        const { id, reallocations } = await dues.createAdjustment(trx, c.var.user, input);
        return { status: 201, body: { ...(await dues.getAdjustment(trx, c.var.user.buildingId, id)), reallocations } };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .post('/:id/reverse', adminOnly, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ReverseWithOverdraftRequestSchema);
    const dryRun = isDryRun(c.req.query('dryRun'));
    const reallocations = await maybeDryRun(c.var.db, dryRun, (trx) => dues.reverseAdjustment(trx, c.var.user, id, input.reason, input));
    if (dryRun) return c.json({ dryRun: true, reallocations });
    return c.json({ ...(await dues.getAdjustment(c.var.db, c.var.user.buildingId, id)), reallocations });
  });

export const openingBalanceRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => c.json(await dues.getOpeningBalances(c.var.db, c.var.user.buildingId)))
  .put('/:personId', canOperate, async (c) => {
    const input = await parseJson(c, SetOpeningBalanceRequestSchema);
    const dryRun = isDryRun(c.req.query('dryRun'));
    const reallocations = await maybeDryRun(c.var.db, dryRun, (trx) =>
      dues.setOpeningBalance(trx, c.var.user, uuidParam(c, 'personId'), input),
    );
    if (dryRun) return c.json({ dryRun: true, reallocations });
    return c.json({ ...(await dues.getOpeningBalances(c.var.db, c.var.user.buildingId)), reallocations });
  });
