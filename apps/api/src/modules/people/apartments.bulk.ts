import { ApartmentLayoutError, generateApartmentLayout } from '@bfm/domain';
import { ErrorCodes, type BulkCreateApartmentsRequest, type BulkCreateApartmentsResultDto } from '@bfm/contracts';
import type { Database } from '../../db/client';
import { writeAudit } from '../../platform/audit';
import type { CurrentUser } from '../../platform/context';
import { Errors } from '../../platform/errors';
import { inTransaction } from '../../platform/tx';

/**
 * Creates floors × perFloor apartments in one transaction (all-or-nothing).
 * If any generated number already exists, nothing is created and the duplicates are reported.
 * Responsible persons are assigned afterwards, per apartment.
 */
export async function bulkCreateApartments(
  db: Database,
  me: CurrentUser,
  input: BulkCreateApartmentsRequest,
): Promise<BulkCreateApartmentsResultDto> {
  let layout;
  try {
    layout = generateApartmentLayout(input);
  } catch (err) {
    if (err instanceof ApartmentLayoutError) throw Errors.validation([{ path: '', message: err.message }]);
    throw err;
  }

  return inTransaction(db, async (trx) => {
    const numbers = layout.map((a) => a.apartmentNumber);
    const existing = await trx
      .selectFrom('apartments')
      .select('apartment_number')
      .where('building_id', '=', me.buildingId)
      .where('apartment_number', 'in', numbers)
      .execute();
    if (existing.length) {
      throw Errors.conflict(ErrorCodes.APARTMENT_NUMBERS_TAKEN, 'Some apartment numbers already exist', {
        apartmentNumbers: existing.map((r) => r.apartment_number),
      });
    }

    const rows = await trx
      .insertInto('apartments')
      .values(
        layout.map((a) => ({
          building_id: me.buildingId,
          apartment_number: a.apartmentNumber,
          floor_number: a.floorNumber,
          sort_order: a.sortOrder,
          created_by: me.id,
        })),
      )
      .returning(['id', 'apartment_number', 'floor_number', 'sort_order'])
      .execute();

    for (const r of rows) {
      await writeAudit(trx, {
        buildingId: me.buildingId,
        userId: me.id,
        entityType: 'apartment',
        entityId: r.id,
        action: 'CREATE',
        newValues: { apartmentNumber: r.apartment_number, floorNumber: r.floor_number, sortOrder: r.sort_order, bulk: true },
      });
    }
    return { created: rows.length, apartmentNumbers: numbers };
  });
}
