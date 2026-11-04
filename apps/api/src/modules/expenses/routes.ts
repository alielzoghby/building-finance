import { Hono } from 'hono';
import {
  ChangeMonthStatusRequestSchema,
  CreateExpenseRequestSchema,
  CreateMonthRequestSchema,
  ExpenseTemplateRequestSchema,
  ReasonRequestSchema,
  UpdateExpenseRequestSchema,
} from '@bfm/contracts';
import { adminOnly, canOperate, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { runIdempotent, validateIdempotencyKey } from '../../platform/idempotency';
import { parseJson, uuidParam } from '../../platform/validation';
import { ExpensePaymentRequestSchema, OnBehalfPaymentRequestSchema, ReverseWithOverdraftRequestSchema } from '@bfm/contracts';
import * as onBehalf from '../payments/on-behalf.service';
import { isDryRun, maybeDryRun } from '../../platform/dry-run';
import { CloseMonthRequestSchema } from '@bfm/contracts';
import * as closing from '../closing/service';
import * as dues from '../dues/service';
import * as expensePayments from '../payments/expense-payments.service';
import * as expenses from './expenses.service';
import * as months from './months.service';
import * as templates from './templates.service';

export const monthRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => c.json(await months.listMonths(c.var.db, c.var.user.buildingId)))
  .get('/next', async (c) => c.json(await months.nextMonth(c.var.db, c.var.user.buildingId)))
  .get('/:id', async (c) => c.json(await months.getMonthDto(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .get('/:id/expenses', async (c) =>
    c.json(await expenses.listExpenses(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))),
  )
  .get('/:id/dues', async (c) => c.json(await dues.getMonthDues(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .get('/:id/participant-options', async (c) =>
    c.json(await months.monthParticipantOptions(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))),
  )
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, CreateMonthRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'months.create', requestBody: input },
      async (trx) => {
        const id = await months.createMonth(trx, c.var.user, input);
        return { status: 201, body: await months.getMonthDto(trx, c.var.user.buildingId, id) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  // ---- Monthly closing (BRD §7, §9) ----
  .get('/:id/closing-preview', async (c) =>
    c.json(await closing.getClosingPreview(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))),
  )
  .get('/:id/closure', async (c) => c.json(await closing.getClosure(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .post('/:id/close', adminOnly, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, CloseMonthRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    await runIdempotent(c.var.db, { userId: c.var.user.id, key, operation: 'months.close', requestBody: { id, ...input } }, async (trx) => {
      await closing.closeMonth(trx, c.var.user, id, input);
      return { status: 200, body: null };
    });
    return c.json(await closing.getClosure(c.var.db, c.var.user.buildingId, id));
  })
  .delete('/:id', adminOnly, async (c) => {
    await months.deleteMonth(c.var.db, c.var.user, uuidParam(c, 'id'));
    return c.body(null, 204);
  })
  .post('/:id/status', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ChangeMonthStatusRequestSchema);
    await months.changeMonthStatus(c.var.db, c.var.user, id, input);
    return c.json(await months.getMonthDto(c.var.db, c.var.user.buildingId, id));
  })
  .post('/:id/generate-recurring', canOperate, async (c) =>
    c.json(await months.generateRecurring(c.var.db, c.var.user, uuidParam(c, 'id'))),
  )
  .post('/:id/approve-drafts', canOperate, async (c) =>
    c.json(await expenses.approveAllDrafts(c.var.db, c.var.user, uuidParam(c, 'id'))),
  );

export const templateRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => c.json(await templates.listTemplates(c.var.db, c.var.user.buildingId)))
  .get('/:id', async (c) => c.json(await templates.getTemplate(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, ExpenseTemplateRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'templates.create', requestBody: input },
      async (trx) => {
        const id = await templates.createTemplate(trx, c.var.user, input);
        return { status: 201, body: await templates.getTemplate(trx, c.var.user.buildingId, id) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .put('/:id', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ExpenseTemplateRequestSchema);
    await templates.updateTemplate(c.var.db, c.var.user, id, input);
    return c.json(await templates.getTemplate(c.var.db, c.var.user.buildingId, id));
  });

export const expenseRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/:id', async (c) => c.json(await expenses.getExpense(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .get('/:id/preview', async (c) =>
    c.json(await expenses.previewExpense(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))),
  )
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, CreateExpenseRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'expenses.create', requestBody: input },
      async (trx) => {
        const id = await expenses.createExpense(trx, c.var.user, input);
        return { status: 201, body: await expenses.getExpense(trx, c.var.user.buildingId, id) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .put('/:id', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, UpdateExpenseRequestSchema);
    const dryRun = isDryRun(c.req.query('dryRun'));
    const reallocations = await maybeDryRun(c.var.db, dryRun, (trx) => expenses.updateExpense(trx, c.var.user, id, input));
    if (dryRun) return c.json({ dryRun: true, reallocations });
    return c.json({ ...(await expenses.getExpense(c.var.db, c.var.user.buildingId, id)), reallocations });
  })
  .post('/:id/approve', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    await expenses.approveExpense(c.var.db, c.var.user, id);
    return c.json(await expenses.getExpense(c.var.db, c.var.user.buildingId, id));
  })
  .post('/:id/cancel', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const { reason } = await parseJson(c, ReasonRequestSchema);
    await expenses.cancelExpense(c.var.db, c.var.user, id, reason);
    return c.json(await expenses.getExpense(c.var.db, c.var.user.buildingId, id));
  })
  .post('/:id/reverse', adminOnly, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ReverseWithOverdraftRequestSchema);
    const dryRun = isDryRun(c.req.query('dryRun'));
    const reallocations = await maybeDryRun(c.var.db, dryRun, (trx) =>
      expenses.reverseExpense(trx, c.var.user, id, input.reason, input),
    );
    if (dryRun) return c.json({ dryRun: true, reallocations });
    return c.json({ ...(await expenses.getExpense(c.var.db, c.var.user.buildingId, id)), reallocations });
  })
  // A resident paid this expense out of pocket. `?dryRun=1` shows how it would be applied.
  .post('/:id/on-behalf', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, OnBehalfPaymentRequestSchema);
    if (isDryRun(c.req.query('dryRun'))) {
      return c.json({ dryRun: true, ...(await maybeDryRun(c.var.db, true, (trx) => onBehalf.payOnBehalf(trx, c.var.user, id, input))) });
    }
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'expenses.on-behalf', requestBody: { id, ...input } },
      async (trx) => ({ status: 201, body: await onBehalf.payOnBehalf(trx, c.var.user, id, input) }),
    );
    return c.json(result.body, result.status as 201);
  })
  // ---- Supplier payments (BRD v1.1 §8) ----
  .get('/:id/payments', async (c) =>
    c.json(await expensePayments.getExpensePayments(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))),
  )
  .post('/:id/payments', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ExpensePaymentRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'expense-payments.create', requestBody: { id, ...input } },
      async (trx) => {
        await expensePayments.payExpense(trx, c.var.user, id, input);
        return { status: 201, body: await expensePayments.getExpensePayments(trx, c.var.user.buildingId, id) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .post('/:id/apply-to-template', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const templateId = await expenses.applyToTemplate(c.var.db, c.var.user, id);
    return c.json(await templates.getTemplate(c.var.db, c.var.user.buildingId, templateId));
  });
