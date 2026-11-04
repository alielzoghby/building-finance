import { Hono } from 'hono';
import {
  CreatePaymentRequestSchema,
  LedgerQuerySchema,
  ManualOperationRequestSchema,
  PaymentPreviewRequestSchema,
  ReverseWithOverdraftRequestSchema,
  SetAccountOpeningRequestSchema,
  TransferRequestSchema,
} from '@bfm/contracts';
import { adminOnly, canOperate, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { runIdempotent, validateIdempotencyKey } from '../../platform/idempotency';
import { parseJson, parseQuery, uuidParam } from '../../platform/validation';
import { loadPersons } from '../expenses/shared';
import * as treasury from '../treasury/service';
import * as expensePayments from './expense-payments.service';
import * as payments from './service';

export const paymentRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  /** Outstanding months of a person (for the collection screen). */
  .get('/outstanding/:personId', async (c) => {
    const personId = uuidParam(c, 'personId');
    await loadPersons(c.var.db, c.var.user.buildingId, [personId]);
    return c.json(await payments.outstandingMonths(c.var.db, personId));
  })
  .post('/preview', canOperate, async (c) => {
    const input = await parseJson(c, PaymentPreviewRequestSchema);
    return c.json(await payments.previewPayment(c.var.db, c.var.user.buildingId, input));
  })
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, CreatePaymentRequestSchema);
    // A payment must never be recorded twice: the key is mandatory.
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'payments.create', requestBody: input },
      async (trx) => {
        const id = await payments.createPayment(trx, c.var.user, input);
        return { status: 201, body: await payments.getPayment(trx, c.var.user.buildingId, id) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .get('/:id', async (c) => c.json(await payments.getPayment(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .post('/:id/reverse', adminOnly, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ReverseWithOverdraftRequestSchema);
    await payments.reversePayment(c.var.db, c.var.user, id, input);
    return c.json(await payments.getPayment(c.var.db, c.var.user.buildingId, id));
  });

export const expensePaymentRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .post('/:id/reverse', adminOnly, async (c) => {
    const input = await parseJson(c, ReverseWithOverdraftRequestSchema);
    await expensePayments.reverseExpensePayment(c.var.db, c.var.user, uuidParam(c, 'id'), input);
    return c.body(null, 204);
  });

export const treasuryRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => c.json(await treasury.getTreasury(c.var.db, c.var.user.buildingId)))
  .get('/ledger', async (c) => c.json(await treasury.getLedger(c.var.db, c.var.user.buildingId, parseQuery(c, LedgerQuerySchema))))
  .post('/operations', adminOnly, async (c) => {
    const input = await parseJson(c, ManualOperationRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    await runIdempotent(c.var.db, { userId: c.var.user.id, key, operation: 'treasury.operation', requestBody: input }, async (trx) => {
      await treasury.manualOperation(trx, c.var.user, input);
      return { status: 201, body: null };
    });
    return c.json(await treasury.getTreasury(c.var.db, c.var.user.buildingId), 201);
  })
  .post('/transfers', adminOnly, async (c) => {
    const input = await parseJson(c, TransferRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    await runIdempotent(c.var.db, { userId: c.var.user.id, key, operation: 'treasury.transfer', requestBody: input }, async (trx) => {
      await treasury.transfer(trx, c.var.user, input);
      return { status: 201, body: null };
    });
    return c.json(await treasury.getTreasury(c.var.db, c.var.user.buildingId), 201);
  })
  .put('/opening/:account', adminOnly, async (c) => {
    const account = c.req.param('account');
    if (account !== 'OPERATING' && account !== 'RESERVE') throw Errors.validation([{ path: 'account', message: 'invalid account' }]);
    const input = await parseJson(c, SetAccountOpeningRequestSchema);
    await treasury.setAccountOpening(c.var.db, c.var.user, account, input);
    return c.json(await treasury.getTreasury(c.var.db, c.var.user.buildingId));
  });
