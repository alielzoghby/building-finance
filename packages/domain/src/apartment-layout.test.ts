import { describe, expect, it } from 'vitest';
import { ApartmentLayoutError, generateApartmentLayout } from './apartment-layout';

describe('generateApartmentLayout', () => {
  it('12 floors × 2, sequential → 1..24', () => {
    const r = generateApartmentLayout({ floors: 12, perFloor: 2, startFloor: 1, numbering: 'SEQUENTIAL' });
    expect(r).toHaveLength(24);
    expect(r.slice(0, 4)).toEqual([
      { apartmentNumber: '1', floorNumber: 1, sortOrder: 1 },
      { apartmentNumber: '2', floorNumber: 1, sortOrder: 2 },
      { apartmentNumber: '3', floorNumber: 2, sortOrder: 3 },
      { apartmentNumber: '4', floorNumber: 2, sortOrder: 4 },
    ]);
    expect(r.at(-1)).toEqual({ apartmentNumber: '24', floorNumber: 12, sortOrder: 24 });
  });

  it('12 floors × 2, floor-based → 101, 102 ... 1201, 1202', () => {
    const r = generateApartmentLayout({ floors: 12, perFloor: 2, startFloor: 1, numbering: 'FLOOR_BASED' });
    expect(r.map((a) => a.apartmentNumber).slice(0, 4)).toEqual(['101', '102', '201', '202']);
    expect(r.at(-1)).toEqual({ apartmentNumber: '1202', floorNumber: 12, sortOrder: 24 });
  });

  it('supports a ground floor and a custom start number', () => {
    const r = generateApartmentLayout({ floors: 2, perFloor: 3, startFloor: 0, numbering: 'SEQUENTIAL', startNumber: 10 });
    expect(r.map((a) => [a.apartmentNumber, a.floorNumber])).toEqual([
      ['10', 0], ['11', 0], ['12', 0], ['13', 1], ['14', 1], ['15', 1],
    ]);
  });

  it('produces unique numbers', () => {
    const r = generateApartmentLayout({ floors: 20, perFloor: 10, startFloor: 0, numbering: 'FLOOR_BASED' });
    expect(new Set(r.map((a) => a.apartmentNumber)).size).toBe(r.length);
  });

  it.each([
    { floors: 0, perFloor: 2, startFloor: 1 },
    { floors: 2, perFloor: 0, startFloor: 1 },
    { floors: 2, perFloor: 2, startFloor: -1 },
    { floors: 100, perFloor: 10, startFloor: 1 },
    { floors: 1.5, perFloor: 2, startFloor: 1 },
  ])('rejects invalid input %o', (input) => {
    expect(() => generateApartmentLayout({ ...input, numbering: 'SEQUENTIAL' })).toThrow(ApartmentLayoutError);
  });
});
