export { MIGRATIONS_DIR } from './paths.js';
export {
  MIGRATION_FILE,
  MigrationError,
  checksumOf,
  migrationFile,
  normalizeSql,
  orderFiles,
  planMigrations,
  type AppliedMigration,
  type MigrationFile,
} from './migrations/plan.js';
export { forbiddenStatement, topLevelStatements } from './migrations/sql-scan.js';
export {
  MIGRATION_DEFAULTS,
  migrate,
  readMigrations,
  type MigrateOptions,
  type MigrateResult,
} from './migrations/runner.js';
export {
  MigrationWindowError,
  closeMigrationWindow,
  migrationWindowOpen,
  openMigrationWindow,
  provisionDatabase,
  provisionRoles,
  type RolePasswords,
} from './provision.js';
export { withTenant, type TenantContextOptions } from './tenant-context.js';
export { QR_TOKEN_PATTERN, generateQrToken, hashQrToken, isQrToken } from './qr-token.js';
export { createQrLink, revokeQrLink } from './qr-links.js';
export { lockNode, type NodeChain } from './node-lock.js';
export { SettingsWriteError, putSettings, type SettingsTarget } from './settings-writer.js';
export { closeVisit, openVisit } from './visit-writer.js';
export {
  STAFF_KDF_MAX_MEMORY,
  STAFF_KEY_BYTES,
  STAFF_SALT_BYTES,
  STAFF_TOKEN_PATTERN,
  deriveStaffKey,
  generateStaffToken,
  isStaffKdf,
  isStaffToken,
  newStaffSalt,
  readStaffKdf,
  type StaffKdf,
} from './staff-password.js';
export { WeakPasswordError, createFirstOwner, type FirstOwner } from './staff-accounts.js';
export * from './tenant-writer.js';
