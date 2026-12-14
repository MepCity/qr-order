'use client';

import { useCallback, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { useActionLock } from '../../lib/action-lock';
import { AdminApiError } from '../../lib/errors';

export interface OpsActionState {
  readonly busyId: string | null;
  readonly actionError: unknown;
  readonly notice: string | null;
  /**
   * Runs one screen action under a synchronous lock (a double tap runs it once), then reloads the
   * view and runs `after`. 412 shows "updated elsewhere" and reloads; other errors show.
   */
  readonly run: (
    id: string,
    fn: () => Promise<unknown>,
    after?: () => Promise<void>,
  ) => Promise<boolean>;
}

export function useOpsAction(reload: () => Promise<void>): OpsActionState {
  const { i18n } = useI18n();
  const lock = useActionLock();
  const [actionError, setActionError] = useState<unknown>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const run = lock.run;
  const runAction = useCallback(
    (id: string, fn: () => Promise<unknown>, after?: () => Promise<void>) =>
      run(id, async () => {
        setActionError(undefined);
        setNotice(null);
        try {
          await fn();
          await reload();
          await after?.();
        } catch (err) {
          if (err instanceof AdminApiError && err.status === 412) {
            setNotice(i18n.t('ops.updatedElsewhere'));
            await reload();
            await after?.();
          } else {
            setActionError(err);
          }
        }
      }),
    [run, reload, i18n],
  );
  return { busyId: lock.busyId, actionError, notice, run: runAction };
}
