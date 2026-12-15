'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';
import { apiRequest } from '../lib/client';
import { fieldErrorsOf } from '../lib/errors';
import type { InvitationView, Me } from '../lib/types';
import authStyles from './AuthLayout.module.css';
import { ErrorBanner, FieldError, SuccessBanner } from './Feedback';
import ui from './ui.module.css';

export function AcceptInvitationForm() {
  const { i18n } = useI18n();
  const [token, setToken] = useState<string | null>(null);
  const [view, setView] = useState<InvitationView | null>(null);
  const [signedInUser, setSignedInUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [doneKind, setDoneKind] = useState<'accepted' | 'joined' | null>(null);
  const [error, setError] = useState<unknown>(undefined);

  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, '').trim();
    if (!hash) {
      setLoading(false);
      return;
    }
    setToken(hash);
    window.history.replaceState(null, '', window.location.pathname);

    void (async () => {
      try {
        const [{ data: info }, meResult] = await Promise.all([
          apiRequest<InvitationView>('/auth/invitations/inspect', {
            method: 'POST',
            body: { token: hash },
            anonymous: true,
          }),
          apiRequest<Me>('/auth/me', { anonymous: true }).catch(() => null),
        ]);
        setView(info);
        setSignedInUser(meResult?.data ?? null);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const fields = fieldErrorsOf(error, i18n.t);

  const acceptNew = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !token) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest('/auth/invitations/accept', {
        method: 'POST',
        body: { token, displayName, password },
        anonymous: true,
      });
      setToken(null);
      setDoneKind('accepted');
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const signInAndStay = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      const { data } = await apiRequest<Me>('/auth/login', {
        method: 'POST',
        body: { email, password: loginPassword },
        anonymous: true,
      });
      setSignedInUser(data);
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const joinExisting = async () => {
    if (pending || !token) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest('/invitations/join', {
        method: 'POST',
        body: { token },
        anonymous: true,
      });
      setToken(null);
      setDoneKind('joined');
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  return (
    <main className={authStyles.container}>
      <section className={authStyles.card}>
        <h1 className={authStyles.title}>{i18n.t('auth.inviteTitle')}</h1>
        <ErrorBanner error={error} />
        {loading ? (
          <p className={ui.muted}>{i18n.t('app.loading')}</p>
        ) : doneKind === 'accepted' ? (
          <div className={ui.stack}>
            <SuccessBanner message={i18n.t('auth.inviteAccepted')} />
            <Link href="/giris">{i18n.t('auth.backToSignIn')}</Link>
          </div>
        ) : doneKind === 'joined' ? (
          <div className={ui.stack}>
            <SuccessBanner message={i18n.t('auth.inviteJoined')} />
            <Link href="/">{i18n.t('auth.goToPanel')}</Link>
          </div>
        ) : !view ? (
          <div className={ui.stack}>
            {!error && <ErrorBanner message={i18n.t('auth.missingToken')} />}
            <Link href="/giris">{i18n.t('auth.backToSignIn')}</Link>
          </div>
        ) : (
          <div className={ui.stack}>
            <p className={ui.muted}>
              {i18n.t('auth.inviteDetails', {
                role: i18n.t(`role.${view.role}`),
                expires: i18n.dateTime(view.expiresAt),
              })}
            </p>
            {!view.signInRequired ? (
              <form onSubmit={(e) => void acceptNew(e)} className={ui.stack} noValidate>
                <div className={ui.field}>
                  <label htmlFor="inv-name">{i18n.t('auth.displayName')}</label>
                  <input
                    id="inv-name"
                    type="text"
                    required
                    className={ui.input}
                    value={displayName}
                    disabled={pending}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                  <FieldError message={fields.displayName} />
                </div>
                <div className={ui.field}>
                  <label htmlFor="inv-pass">{i18n.t('auth.password')}</label>
                  <input
                    id="inv-pass"
                    type="password"
                    autoComplete="new-password"
                    required
                    className={ui.input}
                    value={password}
                    disabled={pending}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <span className={ui.muted}>{i18n.t('auth.passwordHint')}</span>
                  <FieldError message={fields.password} />
                </div>
                <button
                  type="submit"
                  className={`${ui.button} ${ui.primary} ${authStyles.submitBtn}`}
                  disabled={pending}
                >
                  {pending ? i18n.t('action.saving') : i18n.t('auth.inviteCreateAccount')}
                </button>
              </form>
            ) : signedInUser ? (
              <div className={ui.stack}>
                <p>
                  {signedInUser.user.displayName} ({signedInUser.user.email})
                </p>
                <button
                  type="button"
                  className={`${ui.button} ${ui.primary} ${authStyles.submitBtn}`}
                  disabled={pending}
                  onClick={() => void joinExisting()}
                >
                  {pending ? i18n.t('action.saving') : i18n.t('auth.inviteJoinExisting')}
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void signInAndStay(e)} className={ui.stack} noValidate>
                <p className={ui.muted}>{i18n.t('auth.inviteSignInFirst')}</p>
                <div className={ui.field}>
                  <label htmlFor="join-email">{i18n.t('auth.email')}</label>
                  <input
                    id="join-email"
                    type="email"
                    autoComplete="username"
                    required
                    className={ui.input}
                    value={email}
                    disabled={pending}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className={ui.field}>
                  <label htmlFor="join-pass">{i18n.t('auth.password')}</label>
                  <input
                    id="join-pass"
                    type="password"
                    autoComplete="current-password"
                    required
                    className={ui.input}
                    value={loginPassword}
                    disabled={pending}
                    onChange={(e) => setLoginPassword(e.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  className={`${ui.button} ${ui.primary} ${authStyles.submitBtn}`}
                  disabled={pending}
                >
                  {pending ? i18n.t('auth.signingIn') : i18n.t('auth.signIn')}
                </button>
              </form>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
