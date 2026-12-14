'use client';

import { useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import { fieldErrorsOf } from '../lib/errors';
import { ErrorBanner, SuccessBanner } from './Feedback';
import { SubmitBar, TextField } from './FormPrimitives';
import ui from './ui.module.css';

export function ChangePasswordCard({ onChanged }: { onChanged: () => Promise<void> }) {
  const { i18n } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (newPassword !== confirmPassword) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    setPending(true);
    setError(undefined);
    setSuccess(null);
    try {
      await apiRequest<void>('/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess(i18n.t('account.passwordChanged'));
      await onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const fields = fieldErrorsOf(error, i18n.t);

  return (
    <section className={ui.card}>
      <h2 className={ui.sectionTitle}>{i18n.t('account.changePasswordTitle')}</h2>
      <ErrorBanner error={error} />
      <SuccessBanner message={success} />
      <form onSubmit={(e) => void submit(e)} className={ui.stack} noValidate>
        <p className={ui.muted}>{i18n.t('auth.passwordHint')}</p>
        <div className={ui.row}>
          <TextField
            id="acc-current-pass"
            label={i18n.t('account.currentPassword')}
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            disabled={pending}
            error={fields.currentPassword}
            onChange={setCurrentPassword}
          />
          <TextField
            id="acc-new-pass"
            label={i18n.t('auth.newPassword')}
            type="password"
            autoComplete="new-password"
            required
            value={newPassword}
            disabled={pending}
            error={fields.newPassword}
            onChange={setNewPassword}
          />
          <TextField
            id="acc-confirm-pass"
            label={i18n.t('auth.confirmPassword')}
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            disabled={pending}
            error={mismatch ? i18n.t('auth.passwordMismatch') : undefined}
            onChange={setConfirmPassword}
          />
        </div>
        <SubmitBar pending={pending} />
      </form>
    </section>
  );
}
