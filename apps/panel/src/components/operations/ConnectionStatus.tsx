'use client';

import { useI18n } from '../../i18n/context';
import type { LiveStreamState } from '../../lib/live-stream';
import { formatClockTime } from '../../lib/ops-helpers';
import styles from './Operations.module.css';

/**
 * Always-visible connection status indicator (`role="status"`, icon + text, never colour-only).
 */
export function ConnectionStatus({ stream }: { readonly stream: LiveStreamState }) {
  const { i18n } = useI18n();

  let tone: string | undefined;
  let icon = '…';
  let text = i18n.t('ops.conn.connecting');

  if (stream.mode === 'live') {
    tone = styles.connLive;
    icon = '●';
    text = i18n.t('ops.conn.live');
  } else if (stream.mode === 'reconnecting') {
    tone = styles.connWarn;
    icon = '↻';
    text = i18n.t('ops.conn.reconnecting');
  } else if (stream.mode === 'polling') {
    tone = styles.connWarn;
    icon = '⏱';
    text = i18n.t('ops.conn.polling');
  } else if (stream.mode === 'offline') {
    tone = styles.connError;
    icon = '✕';
    text =
      stream.lastUpdatedAt !== null
        ? i18n.t('ops.conn.offlineWithTime', { time: formatClockTime(stream.lastUpdatedAt) })
        : i18n.t('ops.conn.offline');
  } else if (stream.mode === 'error') {
    tone = styles.connError;
    icon = '!';
    text = i18n.t('ops.conn.error');
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${styles.connBadge} ${tone ?? ''}`}
      data-testid="connection-status"
      data-mode={stream.mode}
    >
      <span aria-hidden="true">{icon}</span>
      <span>{text}</span>
    </div>
  );
}
