// ═══════════════════════════════════════════════════════════════
// PII REDACTION — never send Aadhaar / full mobile numbers to the LLM
// ───────────────────────────────────────────────────────────────────────
// Used by every AI data path (queryEngine rows, find_entity hits,
// trainee360 profiles, delete previews) BEFORE the data reaches a tool
// result / system prompt. Rule:
//   • Aadhaar (aadharNo / aadhaarNo / aadhaar) → dropped entirely.
//   • Mobile / phone numbers → last 4 digits only ("******1234").
//   • Anything else passes through untouched.
// ═══════════════════════════════════════════════════════════════════════

/** Field names that hold an Aadhaar number (dropped, never masked). */
const AADHAAR_FIELDS = new Set([
  'aadharNo', 'aadhaarNo', 'aadhaar', 'aadhar', 'aadhaarNumber', 'aadharNumber',
]);

/** Field names that hold a phone/mobile number (masked to last 4 digits). */
const PHONE_FIELDS = new Set([
  'mobileNo', 'mobile', 'phoneNo', 'phone', 'contactNo', 'contactNumber',
  'mobileNumber', 'phoneNumber', 'fatherMobile', 'motherMobile',
  'guardianMobile', 'emergencyContact',
]);

/** Mask a phone number to its last 4 digits ("******1234"). */
export function maskPhone(value: unknown): string {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 4) return '******';
  return `******${digits.slice(-4)}`;
}

/** True when a field name is an Aadhaar field (case-insensitive). */
export function isAadhaarField(field: string): boolean {
  return AADHAAR_FIELDS.has(field) || /aadha?ar/i.test(field);
}

/** True when a field name is a phone/mobile field (case-insensitive).
 * NOTE: deliberately narrow — a broad /^contact/" prefix would also match
 * a "contactPerson" NAME field and wipe it to ''. Only number-ish names. */
export function isPhoneField(field: string): boolean {
  return PHONE_FIELDS.has(field) || /^(mobile|phone)/i.test(field) || /^contact(no|number)/i.test(field);
}

/**
 * Return a copy of a row with PII redacted: Aadhaar fields removed,
 * phone fields masked to last 4 digits. Nested objects are redacted
 * one level deep (documents blobs etc. are never projected to the LLM
 * anyway); arrays of plain values are left as-is.
 */
export function redactPII<T extends Record<string, any>>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const out: Record<string, any> = Array.isArray(row) ? [...(row as any)] : { ...row };
  for (const key of Object.keys(out)) {
    if (isAadhaarField(key)) {
      delete out[key];
      continue;
    }
    if (isPhoneField(key)) {
      out[key] = maskPhone(out[key]);
      continue;
    }
    const v = out[key];
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as any).toDate !== 'function') {
      out[key] = redactPII(v as Record<string, any>);
    }
  }
  return out as T;
}
