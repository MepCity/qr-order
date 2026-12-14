'use client';

import type { Currency, ResolvedSettings } from '@qr/domain';
import { useI18n } from '../../i18n/context';
import ui from '../ui.module.css';
import styles from './Settings.module.css';

export function EffectiveSettingsCard({
  effective,
  effectiveVersion,
  currency,
}: {
  effective: ResolvedSettings;
  effectiveVersion: string;
  currency: Currency;
}) {
  const { i18n } = useI18n();
  const boolText = (val: boolean) => (val ? i18n.t('settings.yes') : i18n.t('settings.no'));

  return (
    <aside className={ui.card} data-testid="effective-settings">
      <h2 className={ui.sectionTitle}>{i18n.t('settings.effectiveTitle')}</h2>
      <p className={ui.muted}>
        {i18n.t('settings.effectiveVersion', { version: effectiveVersion.slice(0, 12) })}
      </p>
      <dl className={styles.dl}>
        <dt>{i18n.t('settings.orderingEnabled')}</dt>
        <dd>{boolText(effective.ordering.enabled)}</dd>

        <dt>{i18n.t('settings.staffApproval')}</dt>
        <dd>{boolText(effective.ordering.staffApproval)}</dd>

        <dt>{i18n.t('settings.notes')}</dt>
        <dd>{boolText(effective.ordering.notes)}</dd>

        <dt>{i18n.t('settings.spendLimitMode')}</dt>
        <dd>
          {effective.ordering.spendLimitMinor === null
            ? i18n.t('settings.spendLimitNone')
            : i18n.money(effective.ordering.spendLimitMinor, currency)}
        </dd>

        <dt>{i18n.t('settings.serviceHours')}</dt>
        <dd>
          {effective.ordering.serviceHours === null
            ? i18n.t('settings.serviceHoursAlways')
            : effective.ordering.serviceHours
                .map(
                  (w) =>
                    `${w.days.map((d) => i18n.t(`settings.day.${d}`)).join(', ')} ${w.open}–${w.close}`,
                )
                .join(' · ')}
        </dd>

        <dt>{i18n.t('settings.paymentMethods')}</dt>
        <dd>
          {effective.payment.methods.length === 0
            ? '—'
            : effective.payment.methods.map((m) => i18n.t(`settings.payment.${m}`)).join(', ')}
        </dd>

        <dt>{i18n.t('settings.visitMode')}</dt>
        <dd>{i18n.t(`settings.visitMode.${effective.visit.mode}`)}</dd>

        <dt>{i18n.t('settings.idleMinutes')}</dt>
        <dd>{i18n.number(effective.visit.idleMinutes)}</dd>

        <dt>{i18n.t('settings.callWaiter')}</dt>
        <dd>{boolText(effective.service.callWaiter)}</dd>
      </dl>
    </aside>
  );
}
