'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import { fieldErrorsOf } from '../lib/errors';
import authStyles from './AuthLayout.module.css';
import { ErrorBanner, FieldError, SuccessBanner } from './Feedback';
import ui from './ui.module.css';

export function ResetPasswordForm() {
  const { i18n } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, '').trim();
    if (hash) {
      setToken(hash);
      // Remove token from URL immediately so it is never kept in history or leaks via referer.
      window.history.replaceState(null, '', window.location.pathname);
    }
    setReady(true);
  }, []);

  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !token) return;
    if (newPassword !== confirmPassword) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    setPending(true);
    setError(undefined);
    try {
      await apiRequest<void>('/auth/password-reset/confirm', {
        method: 'POST',
        body: { token, newPassword },
        anonymous: true,
      });
      setToken(null);
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <main className={authStyles.container}>
      <section className={authStyles.card}>
        <h1 className={authStyles.title}>{i18n.t('auth.resetTitle')}</h1>
        <ErrorBanner error={error} />
        {!ready ? (
          <p className={ui.muted}>{i18n.t('app.loading')}</p>
        ) : done ? (
          <SuccessBanner message={i18n.t('auth.resetSuccess')} />
        ) : !token ? (
          <ErrorBanner message={i18n.t('auth.missingToken')} />
        ) : (
          <form onSubmit={(e) => void submit(e)} className={ui.stack} noValidate>
            <p className={ui.muted}>{i18n.t('auth.passwordHint')}</p>
            <div className={ui.field}>
              <label htmlFor="reset-password">{i18n.t('auth.newPassword')}</label>
              <input
                id="reset-password"
                type="password"
                autoComplete="new-password"
                required
                className={ui.input}
                value={newPassword}
                disabled={pending}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <FieldError message={fields.newPassword} />
            </div>
            <div className={ui.field}>
              <label htmlFor="reset-confirm">{i18n.t('auth.confirmPassword')}</label>
              <input
                id="reset-confirm"
                type="password"
                autoComplete="new-password"
                required
                className={ui.input}
                value={confirmPassword}
                disabled={pending}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
              <FieldError message={mismatch ? i18n.t('auth.passwordMismatch') : undefined} />
            </div>
            <button
              type="submit"
              className={`${ui.button} ${ui.primary} ${authStyles.submitBtn}`}
              disabled={pending}
            >
              {pending ? i18n.t('action.saving') : i18n.t('auth.resetSubmit')}
            </button>
          </form>
        )}
        <div className={authStyles.links}>
          <Link href="/giris">{i18n.t('auth.backToSignIn')}</Link>
        </div>
      </section>
    </main>
  );
}
