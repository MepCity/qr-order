'use client';

import { useI18n } from '../i18n/context';
import { errorMessageSpec } from '../lib/errors';
import type { FieldDiff } from '../lib/etag';
import styles from './Feedback.module.css';
import ui from './ui.module.css';

export function ErrorBanner({
  error,
  message,
}: {
  error?: unknown;
  message?: string | null | undefined;
}) {
  const { i18n } = useI18n();
  if (error === undefined && !message) return null;
  const text =
    message ??
    (() => {
      const spec = errorMessageSpec(error);
      return i18n.t(spec.key, spec.params);
    })();
  return (
    <div className={styles.alert} role="alert" data-testid="error-banner">
      {text}
    </div>
  );
}

export function SuccessBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className={styles.success} role="status" data-testid="success-banner">
      {message}
    </div>
  );
}

export function FieldError({
  id,
  message,
}: {
  id?: string | undefined;
  message?: string | undefined;
}) {
  if (!message) return null;
  return (
    <span id={id} className={styles.fieldError} role="alert">
      {message}
    </span>
  );
}

export function ConflictBanner({
  diffs,
  onDismiss,
}: {
  diffs: readonly FieldDiff[] | null;
  onDismiss: () => void;
}) {
  const { i18n } = useI18n();
  if (!diffs) return null;
  return (
    <div className={styles.warning} role="alert" data-testid="conflict-banner">
      <strong>{i18n.t('conflict.title')}</strong>
      <p>{i18n.t('conflict.body')}</p>
      {diffs.length === 0 ? (
        <p>{i18n.t('conflict.none')}</p>
      ) : (
        <table className={styles.diffTable}>
          <thead>
            <tr>
              <th>{i18n.t('conflict.field')}</th>
              <th>{i18n.t('conflict.yours')}</th>
              <th>{i18n.t('conflict.server')}</th>
            </tr>
          </thead>
          <tbody>
            {diffs.map((diff) => (
              <tr key={diff.field}>
                <td>{diff.field}</td>
                <td>{diff.local}</td>
                <td>{diff.remote}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className={styles.actions}>
        <button type="button" className={`${ui.button} ${ui.smallBtn}`} onClick={onDismiss}>
          {i18n.t('conflict.dismiss')}
        </button>
      </div>
    </div>
  );
}

/** Shown when a reference list hit the fetch cap and selectors may be missing entries. */
export function TruncatedNotice({ truncated }: { truncated: boolean }) {
  const { i18n } = useI18n();
  if (!truncated) return null;
  return (
    <div className={styles.warning} role="status" data-testid="list-truncated">
      {i18n.t('list.truncated')}
    </div>
  );
}
