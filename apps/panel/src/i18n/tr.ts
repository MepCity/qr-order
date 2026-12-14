import { trAudit } from './tr-audit';
import { trCommon } from './tr-common';
import { trOps } from './tr-ops';
import { trOpsErrors } from './tr-ops-errors';
import { trSections } from './tr-sections';

export const tr = {
  ...trCommon,
  ...trSections,
  ...trAudit,
  ...trOps,
  ...trOpsErrors,
} as const;
