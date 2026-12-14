'use client';

import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/context';
import ui from './ui.module.css';

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  pending,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel?: string;
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { i18n } = useI18n();
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className={`${ui.card} ${ui.stack}`}
      data-testid="confirm-dialog"
    >
      <strong id="confirm-dialog-title">{title}</strong>
      <p className={ui.muted}>{body}</p>
      <div className={ui.inlineActions}>
        <button
          ref={confirmRef}
          type="button"
          className={`${ui.button} ${ui.danger}`}
          disabled={pending}
          onClick={onConfirm}
          data-testid="confirm-dialog-accept"
        >
          {confirmLabel ?? i18n.t('action.confirm')}
        </button>
        <button
          type="button"
          className={ui.button}
          disabled={pending}
          onClick={onCancel}
          data-testid="confirm-dialog-cancel"
        >
          {i18n.t('action.cancel')}
        </button>
      </div>
    </div>
  );
}

export function LoadMoreBar({
  count,
  hasMore,
  loadingMore,
  onLoadMore,
  label,
  testId = 'load-more-btn',
}: {
  count: number;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  label?: string;
  testId?: string;
}) {
  const { i18n } = useI18n();
  const statusRef = useRef<HTMLSpanElement>(null);
  const hadFocusRef = useRef(false);

  useEffect(() => {
    if (!hasMore && hadFocusRef.current) {
      hadFocusRef.current = false;
      statusRef.current?.focus();
    }
  }, [hasMore]);

  if (count === 0 && !hasMore) return null;
  return (
    <div className={ui.inlineActions}>
      <span ref={statusRef} tabIndex={-1} className={ui.muted}>
        {i18n.t('list.shownCount', { count })}
      </span>
      {hasMore && (
        <button
          type="button"
          className={`${ui.button} ${ui.smallBtn}`}
          disabled={loadingMore}
          onClick={() => {
            hadFocusRef.current = true;
            onLoadMore();
          }}
          data-testid={testId}
        >
          {loadingMore ? i18n.t('action.loadingMore') : (label ?? i18n.t('action.loadMore'))}
        </button>
      )}
    </div>
  );
}
