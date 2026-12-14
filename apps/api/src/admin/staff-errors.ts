import { can, type StaffAction } from '@qr/domain';
import { ApiError, forbidden, notFound } from '../errors.js';
import { paymentApiErrors } from '../payment-errors.js';
import type { StaffContext } from './staff-database.js';

/**
 * The permission check every admin route makes before its first statement: a selected tenant
 * (403 TENANT_REQUIRED) and a role that may perform `action` there (403 PERMISSION_DENIED). The
 * database checks again with its own policies; this gives the caller a clear answer first.
 */
export function requirePermission(context: StaffContext, action: StaffAction): void {
  if (context.tenantId === null) throw forbidden('TENANT_REQUIRED');
  if (!can(context.role, action)) throw forbidden('PERMISSION_DENIED');
}

/** Constraint names the staff API turns into specific answers. */
const KNOWN_CONSTRAINTS: Readonly<Record<string, ApiError>> = {
  ...paymentApiErrors(),
  // Service-only payment errors stay 500 INTERNAL (docs/tahsilat.md "Hata eşlemesi").
  payments_claim: new ApiError(500, 'INTERNAL'),
  payments_window: new ApiError(500, 'INTERNAL'),
  payments_outcome: new ApiError(500, 'INTERNAL'),
  payments_event: new ApiError(500, 'INTERNAL'),
  refunds_outcome: new ApiError(500, 'INTERNAL'),
  payments_platform_switch: new ApiError(500, 'INTERNAL'),
  payment_events_outcome: new ApiError(500, 'INTERNAL'),
  payment_events_transition: new ApiError(500, 'INTERNAL'),
  payment_events_immutable: new ApiError(500, 'INTERNAL'),
  memberships_last_owner: new ApiError(409, 'LAST_OWNER'),
  memberships_not_self: new ApiError(403, 'PERMISSION_DENIED'),
  memberships_owner_by_owner: new ApiError(403, 'PERMISSION_DENIED'),
  memberships_version: new ApiError(412, 'VERSION_MISMATCH'),
  memberships_owner_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  // Invitations and accounts (0007_staff_admin.sql).
  invitations_member: new ApiError(409, 'ALREADY_MEMBER'),
  memberships_active: new ApiError(409, 'ALREADY_MEMBER'),
  invitations_open: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  invitations_sign_in_required: new ApiError(409, 'SIGN_IN_REQUIRED'),
  invitations_password_required: new ApiError(422, 'PASSWORD_REQUIRED'),
  invitations_limit: new ApiError(409, 'INVITATION_LIMIT'),
  staff_users_email_exists: new ApiError(409, 'ACCOUNT_EXISTS'),
  branches_brand_fixed: new ApiError(409, 'BRAND_FIXED'),
  areas_branch_fixed: new ApiError(409, 'BRANCH_FIXED'),
  service_points_branch_fixed: new ApiError(409, 'BRANCH_FIXED'),
  service_points_tenant_id_branch_id_area_id_fkey: new ApiError(409, 'AREA_BRANCH_MISMATCH'),
  branches_currency_open_visit: new ApiError(409, 'CURRENCY_LOCKED'),
  branches_currency_unsettled: new ApiError(409, 'CURRENCY_UNSETTLED'),
  branches_currency_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  // hierarchy_archive_guard (0004_ordering.sql): an open visit under the row being archived.
  brands_open_visit: new ApiError(409, 'OPEN_VISITS'),
  branches_open_visit: new ApiError(409, 'OPEN_VISITS'),
  areas_open_visit: new ApiError(409, 'OPEN_VISITS'),
  service_points_open_visit: new ApiError(409, 'OPEN_VISITS'),
  brands_archive_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  branches_archive_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  areas_archive_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  service_points_archive_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  // hierarchy_live_parent (0002_hierarchy.sql): created, restored or moved under an archived node.
  branches_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  areas_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  service_points_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  // menu constraints (0003_menu.sql).
  option_groups_select_range: new ApiError(409, 'OPTION_RANGE_INVALID'),
  menu_choice_overrides_some: new ApiError(400, 'INVALID_REQUEST'),
  // Menu guards (0003_menu.sql): becoming live under an archived parent.
  menu_sections_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  menu_items_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  option_choices_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  option_choices_live_product: new ApiError(409, 'PARENT_ARCHIVED'),
  product_option_groups_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  menu_choice_overrides_live_parent: new ApiError(409, 'PARENT_ARCHIVED'),
  menu_bindings_live_menu: new ApiError(409, 'PARENT_ARCHIVED'),
  menu_bindings_live_node: new ApiError(409, 'PARENT_ARCHIVED'),
  // OPTION_LIMITS: groups per product, live choices per group, selections per line.
  product_option_groups_limit: new ApiError(409, 'OPTION_LIMIT'),
  option_choices_limit: new ApiError(409, 'OPTION_LIMIT'),
  product_option_groups_selections: new ApiError(409, 'OPTION_LIMIT'),
  option_groups_selections: new ApiError(409, 'OPTION_LIMIT'),
  // A set menu containing itself.
  option_choices_self_reference: new ApiError(409, 'OPTION_SELF_REFERENCE'),
  product_option_groups_self_reference: new ApiError(409, 'OPTION_SELF_REFERENCE'),
  menus_bound: new ApiError(409, 'MENU_BOUND'),
  menus_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  option_choices_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  option_groups_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  product_option_groups_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  // Operations (0009_operations.sql, 0010_operations_api.sql).
  rounds_version: new ApiError(412, 'VERSION_MISMATCH'),
  tickets_version: new ApiError(412, 'VERSION_MISMATCH'),
  service_calls_version: new ApiError(412, 'VERSION_MISMATCH'),
  visits_version: new ApiError(412, 'VERSION_MISMATCH'),
  stations_version: new ApiError(412, 'VERSION_MISMATCH'),
  rounds_transition: new ApiError(409, 'INVALID_TRANSITION'),
  tickets_transition: new ApiError(409, 'INVALID_TRANSITION'),
  service_calls_transition: new ApiError(409, 'INVALID_TRANSITION'),
  operations_read_committed: new ApiError(409, 'TRY_AGAIN', undefined, 1),
  operations_version_required: new ApiError(428, 'VERSION_REQUIRED'),
  operations_reason_required: new ApiError(422, 'REASON_REQUIRED'),
  operations_reason_length: new ApiError(422, 'REASON_TOO_LONG'),
  operations_reference: new ApiError(422, 'INVALID_REFERENCE'),
  round_settlements_method: new ApiError(422, 'INVALID_METHOD'),
  round_settlements_room_charge: new ApiError(409, 'ROOM_CHARGE'),
  round_settlements_amount: new ApiError(409, 'AMOUNT_MISMATCH'),
  // Stage G (0010 as amended): nothing left to collect, or an online payment holds the round.
  round_settlements_nothing_due: new ApiError(409, 'NOTHING_DUE'),
  round_settlements_payment_in_progress: new ApiError(409, 'PAYMENT_IN_PROGRESS'),
  ticket_items_voided: new ApiError(409, 'ALREADY_VOIDED'),
  visits_busy: new ApiError(409, 'VISIT_BUSY'),
  visits_closed: new ApiError(409, 'VISIT_CLOSED'),
  visits_close_reason: new ApiError(422, 'REASON_REQUIRED'),
  visits_staff_mode: new ApiError(400, 'INVALID_REQUEST'),
  visits_one_open: new ApiError(409, 'VISIT_OPEN'),
  visits_live_point: new ApiError(409, 'PARENT_ARCHIVED'),
  branch_stock_outs_until: new ApiError(400, 'INVALID_REQUEST'),
  stations_name: new ApiError(409, 'NAME_TAKEN'),
  stations_limit: new ApiError(409, 'STATION_LIMIT'),
  stations_name_text: new ApiError(400, 'INVALID_REQUEST'),
  stations_position: new ApiError(400, 'INVALID_REQUEST'),
  station_routes_routing_key: new ApiError(400, 'INVALID_REQUEST'),
  rounds_released_without_lines: new ApiError(500, 'INTERNAL'),
  stations_live_branch: new ApiError(409, 'PARENT_ARCHIVED'),
  stations_routed: new ApiError(409, 'STATION_ROUTED'),
  stations_busy: new ApiError(409, 'STATION_BUSY'),
  stations_branch_fixed: new ApiError(409, 'BRANCH_FIXED'),
  station_routes_default: new ApiError(409, 'DEFAULT_ROUTE'),
  station_routes_live_station: new ApiError(409, 'PARENT_ARCHIVED'),
  feed_read_range: new ApiError(400, 'INVALID_REQUEST'),
};

interface DatabaseError {
  readonly code: string;
  readonly constraint?: string;
}

const isDatabaseError = (error: unknown): error is DatabaseError =>
  typeof error === 'object' &&
  error !== null &&
  typeof (error as { code?: unknown }).code === 'string' &&
  /^[0-9A-Z]{5}$/.test((error as { code: string }).code);

/**
 * The single SQLSTATE → HTTP mapping of the staff pool (StaffDatabase.withStaff applies it):
 * - a known constraint name: its own answer (KNOWN_CONSTRAINTS);
 * - 42501 insufficient_privilege, which row policies and missing grants raise: 403;
 * - 23502 not_null_violation, a required value sent as NULL: 400 INVALID_REQUEST;
 * - other integrity violations (class 23: unique, check, foreign key, exclusion): 409 CONFLICT;
 * - data exceptions (class 22: bad value, out of range): 400 INVALID_REQUEST;
 * - serialization failure, deadlock, lock not available: 409 TRY_AGAIN with Retry-After 1;
 * - statement timeout (57014, a statement that waited or ran past the pool's limit): 503
 *   TRY_AGAIN with Retry-After 1; the transaction rolled back, so repeating it is safe.
 * Anything else stays as it is and becomes 500 INTERNAL.
 */
export function staffError(error: unknown): unknown {
  if (!isDatabaseError(error)) return error;
  const known = error.constraint === undefined ? undefined : KNOWN_CONSTRAINTS[error.constraint];
  if (known) return new ApiError(known.status, known.code, known.details, known.retryAfterSeconds);
  if (error.code === '42501') return forbidden('PERMISSION_DENIED');
  if (error.code === '23502') return new ApiError(400, 'INVALID_REQUEST');
  if (error.code.startsWith('23')) return new ApiError(409, 'CONFLICT');
  if (error.code.startsWith('22')) return new ApiError(400, 'INVALID_REQUEST');
  if (['40001', '40P01', '55P03'].includes(error.code))
    return new ApiError(409, 'TRY_AGAIN', undefined, 1);
  if (error.code === '57014') return new ApiError(503, 'TRY_AGAIN', undefined, 1);
  return error;
}

/**
 * The answer to a write that names a row and its version (`UPDATE … WHERE id = $1 AND version =
 * $2`): nothing to do when one row changed; otherwise 412 VERSION_MISMATCH when the row is still
 * there (`exists`, checked by the caller in the same transaction), else 404 NOT_FOUND.
 */
export function expectOneRow(rowCount: number | null, exists: boolean): void {
  if (rowCount === 1) return;
  throw exists ? new ApiError(412, 'VERSION_MISMATCH') : notFound('NOT_FOUND');
}
