/**
 * Generates apartment numbers for a building layout (floors × apartments per floor).
 * Shared by the API (authoritative) and the mobile app (preview).
 *
 *  SEQUENTIAL:  floor 1 → 1, 2 · floor 2 → 3, 4 · ...          (starting at startNumber)
 *  FLOOR_BASED: floor 1 → 101, 102 · floor 2 → 201, 202 · ...  (floor × 100 + position)
 *
 * sortOrder follows the physical order (by floor, then position), which is also the order
 * used by the rounding rule.
 */

export const NumberingStyles = ['SEQUENTIAL', 'FLOOR_BASED'] as const;
export type NumberingStyle = (typeof NumberingStyles)[number];

export interface ApartmentLayoutInput {
  floors: number;
  perFloor: number;
  startFloor: number;
  numbering: NumberingStyle;
  /** SEQUENTIAL only (default 1). */
  startNumber?: number;
}

export interface GeneratedApartment {
  apartmentNumber: string;
  floorNumber: number;
  sortOrder: number;
}

export const MAX_GENERATED_APARTMENTS = 500;

export class ApartmentLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApartmentLayoutError';
  }
}

export function generateApartmentLayout(input: ApartmentLayoutInput): GeneratedApartment[] {
  const { floors, perFloor, startFloor, numbering } = input;
  const startNumber = input.startNumber ?? 1;
  const isInt = (n: number) => Number.isSafeInteger(n);

  if (!isInt(floors) || floors < 1 || floors > 200) throw new ApartmentLayoutError('floors must be between 1 and 200');
  if (!isInt(perFloor) || perFloor < 1 || perFloor > 50) throw new ApartmentLayoutError('apartments per floor must be between 1 and 50');
  if (!isInt(startFloor) || startFloor < 0 || startFloor > 200) throw new ApartmentLayoutError('start floor must be between 0 and 200');
  if (floors * perFloor > MAX_GENERATED_APARTMENTS) {
    throw new ApartmentLayoutError(`at most ${MAX_GENERATED_APARTMENTS} apartments at once`);
  }
  if (numbering === 'SEQUENTIAL' && (!isInt(startNumber) || startNumber < 1 || startNumber > 100_000)) {
    throw new ApartmentLayoutError('start number must be between 1 and 100000');
  }

  const result: GeneratedApartment[] = [];
  for (let f = 0; f < floors; f++) {
    const floorNumber = startFloor + f;
    for (let p = 1; p <= perFloor; p++) {
      const index = f * perFloor + p; // 1-based physical order
      const apartmentNumber =
        numbering === 'SEQUENTIAL' ? String(startNumber + index - 1) : String(floorNumber * 100 + p);
      result.push({ apartmentNumber, floorNumber, sortOrder: index });
    }
  }
  return result;
}
