'use client';

import type { Currency, ResolvedSettings, SettingsDocument } from '@qr/domain';
import { useI18n } from '../../i18n/context';
import ui from '../ui.module.css';
import styles from './Settings.module.css';
import { localSettingsFlags } from './settings-draft';

export function EffectiveSettingsCard({
  document,
  effective,
  effectiveVersion,
  currency,
}: {
  document: SettingsDocument;
  effective: ResolvedSettings;
  effectiveVersion: string;
  currency: Currency;
}) {
  const { i18n } = useI18n();
  const boolText = (val: boolean) => (val ? i18n.t('settings.yes') : i18n.t('settings.no'));
  const local = localSettingsFlags(document);
  const badge = (key: string, isLocal: boolean) => (
    <span
      className={`${ui.badge} ${isLocal ? ui.badgeOk : ''}`}
      data-testid={`effective-source-${key}`}
    >
      {isLocal ? i18n.t('settings.sourceLocal') : i18n.t('settings.sourceInherited')}
    </span>
  );

  return (
    <aside className={ui.card} data-testid="effective-settings">
      <h2 className={ui.sectionTitle}>{i18n.t('settings.effectiveTitle')}</h2>
      <p className={ui.muted}>
        {i18n.t('settings.effectiveVersion', { version: effectiveVersion.slice(0, 12) })}
      </p>
      <dl className={styles.dl}>
        <dt>{i18n.t('settings.orderingEnabled')}</dt>
        <dd className={ui.inlineActions}>
          <span>{boolText(effective.ordering.enabled)}</span>
          {badge('orderingEnabled', local.orderingEnabled)}
        </dd>

        <dt>{i18n.t('settings.staffApproval')}</dt>
        <dd className={ui.inlineActions}>
          <span>{boolText(effective.ordering.staffApproval)}</span>
          {badge('staffApproval', local.staffApproval)}
        </dd>

        <dt>{i18n.t('settings.notes')}</dt>
        <dd className={ui.inlineActions}>
          <span>{boolText(effective.ordering.notes)}</span>
          {badge('notes', local.notes)}
        </dd>

        <dt>{i18n.t('settings.spendLimitMode')}</dt>
        <dd className={ui.inlineActions}>
          <span>
            {effective.ordering.spendLimitMinor === null
              ? i18n.t('settings.spendLimitNone')
              : i18n.money(effective.ordering.spendLimitMinor, currency)}
          </span>
          {badge('spendLimit', local.spendLimit)}
        </dd>

        <dt>{i18n.t('settings.serviceHours')}</dt>
        <dd className={ui.inlineActions}>
          <span>
            {effective.ordering.serviceHours === null
              ? i18n.t('settings.serviceHoursAlways')
              : effective.ordering.serviceHours
                  .map(
                    (w) =>
                      `${w.days.map((d) => i18n.t(`settings.day.${d}`)).join(', ')} ${w.open}–${w.close}`,
                  )
                  .join(' · ')}
          </span>
          {badge('serviceHours', local.serviceHours)}
        </dd>

        <dt>{i18n.t('settings.paymentMethods')}</dt>
        <dd className={ui.inlineActions}>
          <span>
            {effective.payment.methods.length === 0
              ? '—'
              : effective.payment.methods.map((m) => i18n.t(`settings.payment.${m}`)).join(', ')}
          </span>
          {badge('paymentMethods', local.paymentMethods)}
        </dd>

        <dt>{i18n.t('settings.visitMode')}</dt>
        <dd className={ui.inlineActions}>
          <span>{i18n.t(`settings.visitMode.${effective.visit.mode}`)}</span>
          {badge('visitMode', local.visitMode)}
        </dd>

        <dt>{i18n.t('settings.idleMinutes')}</dt>
        <dd className={ui.inlineActions}>
          <span>{i18n.number(effective.visit.idleMinutes)}</span>
          {badge('idleMinutes', local.idleMinutes)}
        </dd>

        <dt>{i18n.t('settings.callWaiter')}</dt>
        <dd className={ui.inlineActions}>
          <span>{boolText(effective.service.callWaiter)}</span>
          {badge('callWaiter', local.callWaiter)}
        </dd>
      </dl>
    </aside>
  );
}
