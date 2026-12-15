'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { languageName } from '../i18n';
import { useI18n } from '../i18n/context';
import { UI_LOCALES } from '../i18n/messages';
import { apiRequest } from '../lib/client';
import { fieldErrorsOf } from '../lib/errors';
import type { Me } from '../lib/types';
import authStyles from './AuthLayout.module.css';
import { ErrorBanner, FieldError } from './Feedback';
import ui from './ui.module.css';

export function SignInForm() {
  const router = useRouter();
  const { i18n, setLocale } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);

  const fields = fieldErrorsOf(error, i18n.t);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest<Me>('/auth/login', {
        method: 'POST',
        body: { email, password },
        anonymous: true,
      });
      router.replace('/');
      router.refresh();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <main className={authStyles.container}>
      <div className={authStyles.topBar}>
        <strong className={authStyles.brandTitle}>{i18n.t('app.title')}</strong>
        <select
          aria-label={i18n.t('app.language')}
          className={authStyles.langSelect}
          value={i18n.ui}
          onChange={(e) => setLocale(e.target.value)}
        >
          {UI_LOCALES.map((loc) => (
            <option key={loc} value={loc}>
              {languageName(loc)}
            </option>
          ))}
        </select>
      </div>
      <section className={authStyles.card}>
        <h1 className={authStyles.title}>{i18n.t('auth.signInTitle')}</h1>
        <ErrorBanner error={error} />
        <form onSubmit={(e) => void submit(e)} className={ui.stack} noValidate>
          <div className={ui.field}>
            <label htmlFor="signin-email">{i18n.t('auth.email')}</label>
            <input
              id="signin-email"
              name="email"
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
          <div className={ui.field}>
            <label htmlFor="signin-password">{i18n.t('auth.password')}</label>
            <input
              id="signin-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              className={ui.input}
              value={password}
              disabled={pending}
              onChange={(e) => setPassword(e.target.value)}
            />
            <FieldError message={fields.password} />
          </div>
          <button
            type="submit"
            className={`${ui.button} ${ui.primary} ${authStyles.submitBtn}`}
            disabled={pending}
            data-testid="signin-submit"
          >
            {pending ? i18n.t('auth.signingIn') : i18n.t('auth.signIn')}
          </button>
        </form>
        <div className={authStyles.links}>
          <Link href="/sifre-unuttum">{i18n.t('auth.forgotLink')}</Link>
        </div>
      </section>
    </main>
  );
}
