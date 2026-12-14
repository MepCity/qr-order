import { enAudit } from './en-audit';
import { enCommon } from './en-common';
import { enOps } from './en-ops';
import { enOpsErrors } from './en-ops-errors';
import { enPayments } from './en-payments';
import { enPaymentsExtra } from './en-payments-extra';
import { enPaymentsG3 } from './en-payments-g3';
import { enSections } from './en-sections';
import type { Catalog } from './messages';

export const en: Catalog = {
  ...enCommon,
  ...enSections,
  ...enAudit,
  ...enOps,
  ...enOpsErrors,
  ...enPayments,
  ...enPaymentsExtra,
  ...enPaymentsG3,
};
