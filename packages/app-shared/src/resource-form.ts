// A vendor's cars, drivers, staff, artists and halls, and the papers EventSeva checks before a
// customer can book one. Which details are asked for is not decided here — the server sends them in
// `setup.resourceFields`, per kind — so this file is only the form arithmetic around them: what the
// boxes start as, what is wrong with them, and what to send.
//
// Shared by the Partner app and the vendor dashboard, so a car registered from either one is shaped
// and checked identically before the server checks it again. It used to live in
// apps/partner/src/lib/engine.ts, which now re-exports it.
import type { FieldDef, ResourceKind, ServiceSetup, VendorResource } from './types';

/** What the vendor lists for their category: cars and drivers, a hall, artists or staff. */
export function resourceKinds(setup: Pick<ServiceSetup, 'bookingType' | 'resourceKind' | 'staffKind'>): ResourceKind[] {
  if (setup.resourceKind === 'vehicle') return ['vehicle', 'driver'];
  if (setup.resourceKind === 'venue') return ['venue'];
  if (setup.resourceKind === 'artist') return ['artist'];
  if (setup.bookingType === 'staffing' || setup.staffKind) return ['staff'];
  return [];
}

/** Form state keeps numbers as typed text; booleans, choices and lists as they are. */
export type FieldValues = Record<string, unknown>;

export function initialValues(fields: FieldDef[], saved: Record<string, unknown> = {}): FieldValues {
  const out: FieldValues = {};
  for (const f of fields) {
    const v = saved[f.key];
    if (v === undefined || v === null) continue;
    out[f.key] = f.type === 'number' ? String(v) : v;
  }
  return out;
}

export type FieldError = 'required' | 'invalid';

/** Same checks as checkValues() on the server, so the vendor sees them before saving. */
export function fieldErrors(fields: FieldDef[], values: FieldValues): Record<string, FieldError> {
  const errors: Record<string, FieldError> = {};
  for (const f of fields) {
    const v = values[f.key];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (f.required) errors[f.key] = 'required';
      continue;
    }
    if (f.type === 'number') {
      const n = Number(String(v).trim());
      if (!Number.isFinite(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) errors[f.key] = 'invalid';
    } else if (f.type === 'text' && String(v).trim().length > (f.maxLength ?? 500)) {
      errors[f.key] = 'invalid';
    }
  }
  return errors;
}

/** The values to send: numbers as numbers, text trimmed, empty answers left out. */
export function toValues(fields: FieldDef[], values: FieldValues): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.key];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (f.type === 'number') out[f.key] = Number(String(v).trim());
    else if (f.type === 'text') {
      const s = String(v).trim();
      if (s) out[f.key] = f.key === 'registration' ? normaliseRegistration(s) : s;
    } else out[f.key] = v;
  }
  return out;
}

/** "up 70 ab-1234" → "UP70AB1234", as the server stores it. */
export const normaliseRegistration = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * A car with neither "with driver" nor "self-drive" ticked cannot be booked at all, which the
 * server refuses — the one rule about a resource that is not in its field definitions.
 */
export const noHireMode = (kind: ResourceKind, values: FieldValues) =>
  kind === 'vehicle' && values.with_driver !== true && values.self_drive !== true;

export const DOC_TYPES: Partial<Record<ResourceKind, { type: string; required: boolean }[]>> = {
  vehicle: [
    { type: 'vehicle_rc', required: true },
    { type: 'vehicle_insurance', required: true },
    { type: 'vehicle_permit', required: false },
    { type: 'vehicle_puc', required: false },
  ],
  driver: [
    { type: 'driver_licence', required: true },
    { type: 'police_verification', required: false },
  ],
};

/** Required documents not yet uploaded (or rejected), so the vendor knows what blocks verification. */
export const missingDocs = (r: Pick<VendorResource, 'kind' | 'documents'>) =>
  (DOC_TYPES[r.kind] ?? []).filter((d) => d.required && !r.documents.some((x) => x.docType === d.type && x.status !== 'rejected')).map((d) => d.type);

/** Vehicles and drivers need EventSeva's check before customers can book them. */
export const bookable = (r: Pick<VendorResource, 'status' | 'verification'>) => r.status === 'active' && (r.verification === 'approved' || r.verification === 'not_required');
