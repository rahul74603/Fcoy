// ═══════════════════════════════════════════════════════════════════════
// CENTRAL ROLE PERMISSION POLICY (single source of truth, UI layer)
// ───────────────────────────────────────────────────────────────────────
// These are the CLIENT-side mirrors of the Firestore/Storage security
// rules. They drive UI affordances (show/hide controls, guard handlers).
// They are NOT the security boundary — the rules in firestore.rules are.
// Keeping them here lets the UI and tests agree with the documented role
// matrix.
// ═══════════════════════════════════════════════════════════════════════

export type Role = 'Company Commander' | 'Clerk' | 'Quarter Master' | 'Ustad' | string;

export const normalizeRoleInput = (r: unknown): string =>
  String(r ?? '').trim().toLowerCase();

/**
 * Canonical role name (M12 — single source of truth). Previously
 * AuthContext.normalizeRole, App.tsx, Sidebar.tsx and inspection.api.ts
 * each had their own alias table; they now delegate here. Behaviour is
 * identical to the old AuthContext mapping, including Trainee aliases.
 */
export const normalizeRole = (value: unknown): string => {
  const key = normalizeRoleInput(value);
  if (key === 'qm' || key === 'quartermaster') return 'Quarter Master';
  if (key === 'cc' || key === 'commander' || key === 'company commander') return 'Company Commander';
  if (key === 'clerk') return 'Clerk';
  if (key === 'ustad' || key === 'instructor') return 'Ustad';
  if (key === 'so' || key === 'senior officer' || key === 'inspector'
      || key === 'senior officer / inspector' || key === 'senior officer/inspector')
    return 'Senior Officer / Inspector';
  if (key === 'trainee' || key === 'trainee senior' || key === 'course trainee senior'
      || key === 'senior trainee' || key === 'course trainee' || key === 'cts')
    return 'Trainee';
  return String(value ?? 'Unassigned');
};

/** Canonical role names, for route/Sidebar gating. */
export const ROLE_COMPANY_COMMANDER = 'Company Commander' as const;
export const ROLE_QUARTER_MASTER = 'Quarter Master' as const;
export const ROLE_CLERK = 'Clerk' as const;
export const ROLE_USTAD = 'Ustad' as const;
export const ROLE_SENIOR_OFFICER = 'Senior Officer / Inspector' as const;
export const ROLE_TRAINEE = 'Trainee' as const;

/** Route role groups (M12/M13) — previously hardcoded in App.tsx. */
export const ALL_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_QUARTER_MASTER, ROLE_CLERK, ROLE_USTAD] as const;
export const QM_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_QUARTER_MASTER] as const;
export const CLERK_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_CLERK] as const;
export const WELFARE_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_CLERK, ROLE_QUARTER_MASTER] as const;
export const STAFF_MANAGE_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_CLERK] as const;
export const STAFF_VIEW_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_CLERK, ROLE_USTAD] as const;
export const USTAD_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_USTAD] as const;
export const SO_ROLES = [ROLE_COMPANY_COMMANDER, ROLE_SENIOR_OFFICER] as const;
export const SO_INSPECTIONS_ROLES = [
  ROLE_COMPANY_COMMANDER, ROLE_SENIOR_OFFICER, ROLE_CLERK, ROLE_QUARTER_MASTER, ROLE_USTAD,
] as const;
export const COMMANDER_ONLY_ROLES = [ROLE_COMPANY_COMMANDER] as const;
export const TRAINEE_ROLES = [ROLE_TRAINEE] as const;

/**
 * UI gating helper: CC bypasses every role list (same behaviour as
 * ProtectedRoute and the old Sidebar.hasAccess). Role strings are
 * normalised first, so 'cc'/'qm' aliases match too.
 */
export const hasRoleAccess = (role: string | null | undefined, allowedRoles: readonly string[]): boolean => {
  if (!role) return false;
  const canonical = normalizeRole(role);
  if (canonical === ROLE_COMPANY_COMMANDER) return true;
  return allowedRoles.some((r) => normalizeRole(r) === canonical);
};

export const isCompanyCommander = (role: string | null | undefined): boolean =>
  normalizeRole(role) === ROLE_COMPANY_COMMANDER;

/** Only Company Commander may approve / reject / return (finalize) leave. */
export const canApproveLeave = (role: Role): boolean =>
  normalizeRoleInput(role) === 'company commander';

/** Leave-type master administration = CC + Clerk. */
export const canManageLeaveTypes = (role: Role): boolean =>
  ['company commander', 'clerk'].includes(normalizeRoleInput(role));

/** Staff/training administration (attendance, duty, subjects, tests). */
export const canManageStaff = (role: Role): boolean =>
  ['company commander', 'clerk'].includes(normalizeRoleInput(role));

/** Finance / inventory / funds / vendors. */
export const canManageFinance = (role: Role): boolean =>
  ['company commander', 'quarter master'].includes(normalizeRoleInput(role));

/** User management (create users, roles, activation). */
export const canManageUsers = (role: Role): boolean =>
  normalizeRoleInput(role) === 'company commander';

/** Trainee registration / documents / medical. */
export const canManageTrainees = (role: Role): boolean =>
  ['company commander', 'clerk'].includes(normalizeRoleInput(role));

/** Cross-batch "All Batches" aggregate views (e.g. welfare demographics). */
export const canViewAllBatches = (role: Role): boolean =>
  normalizeRoleInput(role) === 'company commander';

/** Developer/test sandbox access. */
export const canUseDevSandbox = (role: Role, isDeveloper: boolean): boolean =>
  normalizeRoleInput(role) === 'company commander' || isDeveloper === true;

/**
 * Fields on staff_leave that only CC may change. If a non-CC changes any of
 * these on an existing leave document, the operation must be denied.
 */
export const LEAVE_APPROVAL_FIELDS = [
  'status',
  'approvedBy',
  'approvedByName',
  'approvalDate',
  'rejectionReason',
] as const;

/**
 * Pure decision: given a leave update, is the caller allowed?
 *  - CC may change anything.
 *  - Any other role may update a leave doc ONLY if no approval field changes.
 */
export const canUpdateLeave = (
  role: Role,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean => {
  if (canApproveLeave(role)) return true;
  return LEAVE_APPROVAL_FIELDS.every((f) => {
    const a = before?.[f];
    const b = after?.[f];
    // null/'' treated equivalently for approvalDate
    if (f === 'approvalDate') return (a ?? null) === (b ?? null);
    return a === b;
  });
};

/** Senior Officer / Inspector — supervisory inspection role. */
export const isSeniorOfficer = (role: Role): boolean =>
  normalizeRoleInput(role) === 'senior officer / inspector';

/**
 * SO may create/edit inspections, findings and corrective actions within
 * ASSIGNED batches, and verify/close findings. SO may NOT approve leave,
 * manage users, touch finance/inventory, or manage subscriptions.
 */
export const canManageInspections = (role: Role): boolean =>
  normalizeRoleInput(role) === 'company commander' || isSeniorOfficer(role);

/**
 * Assigned-batch scoping. Returns:
 *   - null  → unrestricted (Company Commander sees all batches)
 *   - string[] → the batch ids the user may operate on (SO assigned batches)
 * Other roles get an empty list for inspection data.
 */
export const inspectionBatchScope = (
  role: Role,
  assignedBatchIds?: string[] | null,
): string[] | null => {
  if (normalizeRoleInput(role) === 'company commander') return null;
  if (isSeniorOfficer(role)) {
    return Array.isArray(assignedBatchIds) ? assignedBatchIds : [];
  }
  return [];
};

/**
 * Fields on a user profile that a non-CC must never change on themselves or
 * others (privilege escalation protection).
 */
export const PROTECTED_USER_FIELDS = ['role', 'isDeveloper', 'isActive'] as const;

export const canUpdateUserProfile = (
  role: Role,
  targetUserId: string,
  selfUserId: string | null,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean => {
  if (normalizeRoleInput(role) === 'company commander') return true;
  // Non-CC may only touch their OWN profile, and never protected fields.
  if (selfUserId !== targetUserId) return false;
  return PROTECTED_USER_FIELDS.every((f) => before?.[f] === after?.[f]);
};
