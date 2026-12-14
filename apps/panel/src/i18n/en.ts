import { enAudit } from './en-audit';
import { enCommon } from './en-common';
import { enSections } from './en-sections';
import type { Catalog } from './messages';

export const en: Catalog = {
  ...enCommon,
  ...enSections,
  ...enAudit,
};
