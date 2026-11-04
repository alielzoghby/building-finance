import { Hono } from 'hono';
import { ErrorCodes, UpdateBuildingRequestSchema, type BuildingDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import type { BuildingRow } from '../../db/types';
import { diff, writeAudit } from '../../platform/audit';
import { adminOnly, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { parseJson } from '../../platform/validation';

/** The OPENING period is the calendar month before the system start month. */
export function openingPeriodFor(systemStartDate: string): { year: number; month: number } {
  const y = Number(systemStartDate.slice(0, 4));
  const m = Number(systemStartDate.slice(5, 7));
  return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
}

export function toBuildingDto(b: BuildingRow): BuildingDto {
  return {
    id: b.id,
    name: b.name,
    address: b.address,
    floorsCount: b.floors_count,
    currency: b.currency,
    timezone: b.timezone,
    systemStartDate: b.system_start_date,
    setupStatus: b.setup_status,
    lateJoinCutoffDay: b.late_join_cutoff_day,
  };
}

export async function getBuilding(db: Database, buildingId: string): Promise<BuildingRow> {
  const b = await db.selectFrom('buildings').selectAll().where('id', '=', buildingId).executeTakeFirst();
  if (!b) throw Errors.notFound('Building');
  return b;
}

export const buildingRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/', async (c) => c.json(toBuildingDto(await getBuilding(c.var.db, c.var.user.buildingId))))
  .patch('/', adminOnly, async (c) => {
    const input = await parseJson(c, UpdateBuildingRequestSchema);
    const me = c.var.user;
    const row = await c.var.db.transaction().execute(async (trx) => {
      const before = await trx
        .selectFrom('buildings')
        .selectAll()
        .where('id', '=', me.buildingId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (input.systemStartDate !== undefined && input.systemStartDate !== before.system_start_date) {
        // Month creation locks the building row too, so this check cannot race with it.
        const month = await trx.selectFrom('accounting_months').select('id').where('building_id', '=', me.buildingId).where('period_type', '=', 'REGULAR').executeTakeFirst();
        if (month) {
          throw Errors.unprocessable(ErrorCodes.START_DATE_LOCKED, 'The start month cannot change after the first month was created');
        }
        // The OPENING period is always the month before the start month: move it along.
        const prev = openingPeriodFor(input.systemStartDate);
        await trx
          .updateTable('accounting_months')
          .set({ year: prev.year, month: prev.month })
          .where('building_id', '=', me.buildingId)
          .where('period_type', '=', 'OPENING')
          .execute();
      }
      const updated = await trx
        .updateTable('buildings')
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.address !== undefined ? { address: input.address } : {}),
          ...(input.floorsCount !== undefined ? { floors_count: input.floorsCount } : {}),
          ...(input.systemStartDate !== undefined ? { system_start_date: input.systemStartDate } : {}),
          ...(input.lateJoinCutoffDay !== undefined ? { late_join_cutoff_day: input.lateJoinCutoffDay } : {}),
        })
        .where('id', '=', me.buildingId)
        .returningAll()
        .executeTakeFirstOrThrow();
      const changes = diff(
        {
          name: before.name,
          address: before.address,
          floorsCount: before.floors_count,
          systemStartDate: before.system_start_date,
          lateJoinCutoffDay: before.late_join_cutoff_day,
        } as Record<string, unknown>,
        { name: input.name, address: input.address, floorsCount: input.floorsCount, systemStartDate: input.systemStartDate, lateJoinCutoffDay: input.lateJoinCutoffDay },
      );
      if (changes) {
        await writeAudit(trx, {
          buildingId: me.buildingId,
          userId: me.id,
          entityType: 'building',
          entityId: me.buildingId,
          action: 'UPDATE',
          oldValues: changes.old,
          newValues: changes.new,
        });
      }
      return updated;
    });
    return c.json(toBuildingDto(row));
  });
