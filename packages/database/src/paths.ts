import { fileURLToPath } from 'node:url';

/** packages/database/migrations, resolved from the compiled dist/ folder. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
