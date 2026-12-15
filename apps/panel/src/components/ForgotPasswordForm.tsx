'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import { fieldErrorsOf } from '../lib/errors';
import authStyles from './AuthLayout.module.css';
import { ErrorBanner, FieldError, SuccessBanner } from './Feedback';
import ui from './ui.module.css';

export function ForgotPasswordForm() {
  const { i18n } = useI18n();
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest<Record<string, never>>('/auth/password-reset/request', {
        method: 'POST',
        body: { email },
        anonymous: true,
      });
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <main className={authStyles.container}>
      <section className={authStyles.card}>
        <h1 className={authStyles.title}>{i18n.t('auth.forgotTitle')}</h1>
        <ErrorBanner error={error} />
        {sent ? (
          <SuccessBanner message={i18n.t('auth.forgotSent')} />
        ) : (
          <form onSubmit={(e) => void submit(e)} className={ui.stack} noValidate>
            <div className={ui.field}>
              <label htmlFor="forgot-email">{i18n.t('auth.email')}</label>
              <input
                id="forgot-email"
                type="email"
                autoComplete="username"
                required
                className={ui.input}
                value={email}
                disabled={pending}
                onChange={(e) => setEmail(e.target.value)}
              />
              <FieldError message={fields.email} />
            </div>
            <button
              type="submit"
              className={`${ui.button} ${ui.primary} ${authStyles.submitBtn}`}
              disabled={pending}
            >
              {pending ? i18n.t('action.saving') : i18n.t('auth.forgotSubmit')}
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
