import { enAudit } from './en-audit';
import { enCommon } from './en-common';
import { enOps } from './en-ops';
import { enOpsErrors } from './en-ops-errors';
import { enSections } from './en-sections';
import type { Catalog } from './messages';

export const en: Catalog = {
  ...enCommon,
  ...enSections,
  ...enAudit,
  ...enOps,
  ...enOpsErrors,
};
