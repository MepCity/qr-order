import { trCommon } from './tr-common';
import { trSections } from './tr-sections';

export const tr = {
  ...trCommon,
  ...trSections,
} as const;
