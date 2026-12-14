import { trAudit } from './tr-audit';
import { trCommon } from './tr-common';
import { trOps } from './tr-ops';
import { trOpsErrors } from './tr-ops-errors';
import { trPayments } from './tr-payments';
import { trPaymentsExtra } from './tr-payments-extra';
import { trPaymentsG3 } from './tr-payments-g3';
import { trSections } from './tr-sections';

export const tr = {
  ...trCommon,
  ...trSections,
  ...trAudit,
  ...trOps,
  ...trOpsErrors,
  ...trPayments,
  ...trPaymentsExtra,
  ...trPaymentsG3,
} as const;
