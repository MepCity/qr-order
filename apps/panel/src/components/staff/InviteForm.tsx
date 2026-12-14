'use client';

import { STAFF_ROLES, type StaffRole } from '@qr/domain';
import { useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { fieldErrorsOf } from '../../lib/errors';
import { createIdempotencyKey } from '../../lib/idempotency';
import type { InvitationDto } from '../../lib/types';
import { SelectField, TextField } from '../FormPrimitives';
import ui from '../ui.module.css';

export function InviteForm({
  onCreated,
  onError,
}: {
  onCreated: () => Promise<void>;
  onError: (err: unknown) => void;
}) {
  const { i18n } = useI18n();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<StaffRole>('STAFF');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const idemKey = useRef(createIdempotencyKey());

  const updateEmail = (value: string) => {
    setEmail(value);
    idemKey.current = createIdempotencyKey();
  };

  const updateRole = (value: string) => {
    setRole(value as StaffRole);
    idemKey.current = createIdempotencyKey();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(undefined);
    onError(undefined);
    try {
      await apiRequest<InvitationDto>('/invitations', {
        method: 'POST',
        idempotencyKey: idemKey.current,
        body: { email, role },
      });
      idemKey.current = createIdempotencyKey();
      setEmail('');
      await onCreated();
    } catch (err) {
      setError(err);
      onError(err);
    } finally {
      setPending(false);
    }
  };

  const fields = fieldErrorsOf(error);

  return (
    <section className={`${ui.card} ${ui.stack}`}>
      <h2 className={ui.sectionTitle}>{i18n.t('staff.inviteTitle')}</h2>
      <form onSubmit={(e) => void submit(e)} className={ui.row} noValidate>
        <TextField
          id="invite-email"
          label={i18n.t('auth.email')}
          type="email"
          required
          value={email}
          disabled={pending}
          error={fields.email}
          onChange={updateEmail}
        />
        <SelectField
          id="invite-role"
          label={i18n.t('staff.role')}
          value={role}
          disabled={pending}
          error={fields.role}
          onChange={updateRole}
        >
          {STAFF_ROLES.map((r) => (
            <option key={r} value={r}>
              {i18n.t(`role.${r}`)}
            </option>
          ))}
        </SelectField>
        <button
          type="submit"
          className={`${ui.button} ${ui.primary}`}
          disabled={pending}
          data-testid="invite-submit-btn"
        >
          {pending ? i18n.t('action.saving') : i18n.t('staff.inviteSubmit')}
        </button>
      </form>
    </section>
  );
}
