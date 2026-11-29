// ═══════════════════════════════════════════════════════════════════════
// CENTRAL BUSINESS CONSTANTS
// ───────────────────────────────────────────────────────────────────────
// Single source of truth for current official default values.
// HISTORICAL records keep whatever value was stored when they were
// created — never rewrite them. Only NEW defaults use these constants.
// ═══════════════════════════════════════════════════════════════════════

/**
 * Official monthly mess collection per trainee (rupees).
 *
 * History (do NOT use these for new records):
 *   • ₹3500 — very old default (see legacy StudentForm.messBill)
 *   • ₹4650 — intermediate rate used during data migration window
 *   • ₹4680 — CURRENT official rate (used by Mess Fund collection form)
 */
export const MESS_COLLECTION_PER_HEAD = 4680;

/** Legacy rates — kept for reference/migration only; not for new writes. */
export const LEGACY_MESS_RATES = {
  veryOld: 3500,
  migration: 4650,
} as const;

// ── Centralised business data (M8) ──────────────────────────────────────
// Previously duplicated in CompanyCommanderDashboard, AbsentManagement,
// ClerkDashboard, TraineeProfileScreen, InventoryIssueScreen,
// TrainingFundScreen and CompanyAssetsFundScreen. Import from here;
// do not re-declare locally. Values are the existing ones, unchanged.

/** Shirt sizes used by kit-issue screens. */
export const SHIRT_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'] as const;

/** Document keys every trainee must submit (in display order). */
export const REQUIRED_DOCS = [
  'aadharCard', 'domicileCertificate', 'marksheet10th',
  'characterCertificate', 'medicalFitnessCert', 'eyeTestReport',
  'bloodGroupReport', 'policeVerification', 'noCriminalRecord',
  'passportPhoto', 'fullBodyPhoto', 'bankPassbook',
  'recruitmentAdmitCard', 'offerLetter',
] as const;

/** Absence marker codes (single source; ClerkDashboard used this list). */
export const ABSENT_TYPE_CODES: string[] = ['A', 'L', 'S', 'H', 'R'];

/** Absence types with labels/colours (was duplicated in AbsentManagement). */
export const ABSENT_TYPES = [
  { value: 'A', label: 'Absent (\u092c\u093f\u0928\u093e \u092c\u0924\u093e\u092f\u0947)', color: 'bg-red-100 text-red-800 border-red-300' },
  { value: 'L', label: 'Leave (\u091b\u0941\u091f\u094d\u091f\u0940 \u092a\u0930)', color: 'bg-amber-100 text-amber-800 border-amber-300' },
  { value: 'S', label: 'Sick / MI Room (\u092c\u0940\u092e\u093e\u0930)', color: 'bg-orange-100 text-orange-800 border-orange-300' },
  { value: 'H', label: 'Hospitalized (\u0905\u0938\u094d\u092a\u0924\u093e\u0932)', color: 'bg-purple-100 text-purple-800 border-purple-300' },
  { value: 'R', label: 'Rest / Excused (\u0906\u0930\u093e\u092e)', color: 'bg-blue-100 text-blue-800 border-blue-300' },
  { value: 'M', label: 'Medical Appointment', color: 'bg-teal-100 text-teal-800 border-teal-300' },
] as const;

export interface FixedTrainingItem {
  name: string; emoji: string; category: string; hasSizes?: boolean;
}

/** Fixed 14-item training-kit catalog (was duplicated in 4 screens). */
export const FIXED_TRAINING_ITEMS: FixedTrainingItem[] = [
  { name: 'DM Shoes', emoji: '\u{1F45E}', category: 'Footwear', hasSizes: true },
  { name: 'PT Shoes', emoji: '\u{1F45F}', category: 'Footwear', hasSizes: true },
  { name: 'Ankle Shoes', emoji: '\u{1F97E}', category: 'Footwear', hasSizes: true },
  { name: 'PT T-Shirt', emoji: '\u{1F455}', category: 'Uniform', hasSizes: true },
  { name: 'Ground Sheet', emoji: '\u{1F6CF}\uFE0F', category: 'Bedding' },
  { name: 'Plate', emoji: '\u{1F37D}\uFE0F', category: 'Mess Item' },
  { name: 'Glass', emoji: '\u{1F964}', category: 'Mess Item' },
  { name: 'Bucket', emoji: '\u{1FAA3}', category: 'Equipment' },
  { name: 'Mug', emoji: '\u{2615}', category: 'Mess Item' },
  { name: 'Mess Tin', emoji: '\u{1F96B}', category: 'Mess Item' },
  { name: 'Mosquito Net', emoji: '\u{1F99F}', category: 'Bedding' },
  { name: 'Water Bottle', emoji: '\u{1F4A7}', category: 'Equipment' },
  { name: 'Towel', emoji: '\u{1F9FB}', category: 'Equipment' },
  { name: 'Lock', emoji: '\u{1F512}', category: 'Equipment' },
];

export interface FixedAssetItem { name: string; emoji: string; hint: string; }

/** Fixed company-asset catalog (was local to CompanyAssetsFundScreen). */
export const FIXED_ASSET_ITEMS: FixedAssetItem[] = [
  { name: 'Tent', emoji: '\u26FA', hint: 'Training / camping tent' },
  { name: 'Chair', emoji: '\u{1FA91}', hint: 'Plastic / folding chairs' },
  { name: 'Bench', emoji: '\u{1FA91}', hint: 'Wooden / metal benches' },
  { name: 'Dining Table', emoji: '\u{1F37D}\uFE0F', hint: 'Mess dining tables' },
  { name: 'Cooler', emoji: '\u2744\uFE0F', hint: 'Air / desert cooler' },
  { name: 'Pankha / Fan', emoji: '\u{1F300}', hint: 'Ceiling / table fan' },
  { name: 'Glass Cutter Machine', emoji: '\u{1F527}', hint: 'Industrial glass cutter' },
  { name: 'Almirah', emoji: '\u{1F5C4}\uFE0F', hint: 'Steel / wooden almirah' },
  { name: 'Trunk', emoji: '\u{1F4E6}', hint: 'Storage trunk / box' },
  { name: 'Lantern', emoji: '\u{1F3EE}', hint: 'Emergency lantern' },
  { name: 'Generator', emoji: '\u26A1', hint: 'Power generator' },
  { name: 'Water Tank', emoji: '\u{1F4A7}', hint: 'Plastic / metal water tank' },
  { name: 'Heater', emoji: '\u{1F525}', hint: 'Room / water heater' },
  { name: 'Washing Machine', emoji: '\u{1FAE7}', hint: 'Clothes washing machine' },
  { name: 'TV / Display', emoji: '\u{1F4FA}', hint: 'Television / display screen' },
  { name: 'Speaker / PA System', emoji: '\u{1F50A}', hint: 'Public address / parade speaker' },
];
