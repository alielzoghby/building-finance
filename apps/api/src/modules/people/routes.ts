import { Hono } from 'hono';
import { todayInTimeZone } from '@bfm/domain';
import {
  ApplyCreditRequestSchema,
  AssignApartmentRequestSchema,
  RefundCreditRequestSchema,
  BulkCreateApartmentsRequestSchema,
  ChangeResponsibleRequestSchema,
  ChangeStatusRequestSchema,
  CreateApartmentRequestSchema,
  CreatePersonRequestSchema,
  EndAssignmentRequestSchema,
  LateJoinApplyRequestSchema,
  PaginationQuerySchema,
  UpdateApartmentRequestSchema,
  UpdateAssignmentRequestSchema,
  UpdatePersonRequestSchema,
} from '@bfm/contracts';
import * as dues from '../dues/service';
import * as lateJoin from '../expenses/late-join.service';
import { isDryRun, maybeDryRun } from '../../platform/dry-run';
import * as onBehalf from '../payments/on-behalf.service';
import * as setup from '../setup/service';
import { adminOnly, canOperate, requireAuth } from '../../platform/auth';
import type { AppContext, AppEnv } from '../../platform/context';
import { runIdempotent, validateIdempotencyKey } from '../../platform/idempotency';
import { parseJson, parseQuery, uuidParam } from '../../platform/validation';
import { getBuilding } from '../building/routes';
import { bulkCreateApartments } from './apartments.bulk';
import * as apartments from './apartments.service';
import * as persons from './persons.service';

async function today(c: AppContext): Promise<string> {
  const building = await getBuilding(c.var.db, c.var.user.buildingId);
  return todayInTimeZone(building.timezone);
}

export const personRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => {
    const filter = parseQuery(c, PaginationQuerySchema);
    return c.json(await persons.listPersons(c.var.db, c.var.user.buildingId, await today(c), filter));
  })
  .get('/:id', async (c) => {
    const id = uuidParam(c, 'id');
    return c.json(await persons.getPerson(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  .get('/:id/statement', async (c) =>
    c.json(await dues.getPersonStatement(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))),
  )
  // Resident credit (money the building owes them, from expenses they paid out of pocket)
  .get('/:id/credit', async (c) => c.json(await onBehalf.getResidentCredit(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .post('/:id/credit/apply', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ApplyCreditRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    await runIdempotent(c.var.db, { userId: c.var.user.id, key, operation: 'credit.apply', requestBody: { id, ...input } }, async (trx) => {
      await onBehalf.applyCredit(trx, c.var.user, id, input);
      return { status: 201, body: null };
    });
    return c.json(await onBehalf.getResidentCredit(c.var.db, c.var.user.buildingId, id), 201);
  })
  .post('/:id/credit/refund', adminOnly, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, RefundCreditRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), true);
    await runIdempotent(c.var.db, { userId: c.var.user.id, key, operation: 'credit.refund', requestBody: { id, ...input } }, async (trx) => {
      await onBehalf.refundCredit(trx, c.var.user, id, input);
      return { status: 201, body: null };
    });
    return c.json(await onBehalf.getResidentCredit(c.var.db, c.var.user.buildingId, id), 201);
  })
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, CreatePersonRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const t = await today(c);
    // The create and the response are stored together, so a double tap does not create two persons.
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'persons.create', requestBody: input },
      async (trx) => {
        const id = await persons.createPerson(trx, c.var.user, input);
        return { status: 201, body: await persons.getPerson(trx, c.var.user.buildingId, id, t) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .patch('/:id', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, UpdatePersonRequestSchema);
    await persons.updatePerson(c.var.db, c.var.user, id, input);
    return c.json(await persons.getPerson(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  .post('/:id/status', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ChangeStatusRequestSchema);
    const t = await today(c);
    await persons.changePersonStatus(c.var.db, c.var.user, id, input, t);
    return c.json(await persons.getPerson(c.var.db, c.var.user.buildingId, id, t));
  })
  // Setup mode only: permanent delete, no trace.
  .delete('/:id', canOperate, async (c) => {
    await setup.deletePerson(c.var.db, c.var.user, uuidParam(c, 'id'));
    return c.body(null, 204);
  });

export const apartmentRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => {
    const filter = parseQuery(c, PaginationQuerySchema);
    return c.json(await apartments.listApartments(c.var.db, c.var.user.buildingId, await today(c), filter));
  })
  .get('/:id', async (c) => {
    const id = uuidParam(c, 'id');
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  .post('/', canOperate, async (c) => {
    const input = await parseJson(c, CreateApartmentRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const t = await today(c);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'apartments.create', requestBody: input },
      async (trx) => {
        const id = await apartments.createApartment(trx, c.var.user, input);
        return { status: 201, body: await apartments.getApartment(trx, c.var.user.buildingId, id, t) };
      },
    );
    return c.json(result.body, result.status as 201);
  })
  .post('/bulk', canOperate, async (c) => {
    const input = await parseJson(c, BulkCreateApartmentsRequestSchema);
    const key = validateIdempotencyKey(c.req.header('Idempotency-Key'), false);
    const result = await runIdempotent(
      c.var.db,
      { userId: c.var.user.id, key, operation: 'apartments.bulk', requestBody: input },
      async (trx) => ({ status: 201, body: await bulkCreateApartments(trx, c.var.user, input) }),
    );
    return c.json(result.body, result.status as 201);
  })
  .patch('/:id', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, UpdateApartmentRequestSchema);
    await apartments.updateApartment(c.var.db, c.var.user, id, input);
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  .post('/:id/status', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ChangeStatusRequestSchema);
    const t = await today(c);
    await apartments.changeApartmentStatus(c.var.db, c.var.user, id, input, t);
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, t));
  })
  // Late responsibility for a vacant apartment: review, then re-allocate the month (approved 2026-11-04)
  .get('/:id/late-join', async (c) => c.json(await lateJoin.getLateJoin(c.var.db, c.var.user.buildingId, uuidParam(c, 'id'))))
  .post('/:id/late-join', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, LateJoinApplyRequestSchema);
    const dryRun = isDryRun(c.req.query('dryRun'));
    return c.json(await maybeDryRun(c.var.db, dryRun, (trx) => lateJoin.applyLateJoin(trx, c.var.user, id, input, dryRun)));
  })
  .post('/:id/assignments', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, AssignApartmentRequestSchema);
    await apartments.assignApartment(c.var.db, c.var.user, id, input);
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)), 201);
  })
  .post('/:id/assignments/change', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, ChangeResponsibleRequestSchema);
    await apartments.changeResponsible(c.var.db, c.var.user, id, input);
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  .post('/:id/assignments/end', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, EndAssignmentRequestSchema);
    await apartments.endAssignment(c.var.db, c.var.user, id, input);
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  // ---- Setup mode only ----
  .delete('/:id', canOperate, async (c) => {
    await setup.deleteApartment(c.var.db, c.var.user, uuidParam(c, 'id'));
    return c.body(null, 204);
  })
  .put('/:id/assignments/:assignmentId', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    const input = await parseJson(c, UpdateAssignmentRequestSchema);
    await setup.updateAssignment(c.var.db, c.var.user, id, uuidParam(c, 'assignmentId'), input);
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)));
  })
  .delete('/:id/assignments/:assignmentId', canOperate, async (c) => {
    const id = uuidParam(c, 'id');
    await setup.deleteAssignment(c.var.db, c.var.user, id, uuidParam(c, 'assignmentId'));
    return c.json(await apartments.getApartment(c.var.db, c.var.user.buildingId, id, await today(c)));
  });
