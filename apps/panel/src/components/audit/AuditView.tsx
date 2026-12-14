'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import {
  EMPTY_AUDIT_FILTERS,
  buildAuditParams,
  type AuditEntryDto,
  type AuditFilterDraft,
} from '../../lib/audit-diff';
import { apiRequest } from '../../lib/client';
import type { MemberDto } from '../../lib/types';
import { usePaginatedList } from '../../lib/use-paginated-list';
import { ErrorBanner } from '../Feedback';
import { LoadMoreBar } from '../ListPrimitives';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { AuditFiltersForm } from './AuditFiltersForm';
import { AuditTable } from './AuditTable';

export function AuditView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canRead = hasPermission('audit.read');

  const [members, setMembers] = useState<MemberDto[]>([]);
  const [draft, setDraft] = useState<AuditFilterDraft>(EMPTY_AUDIT_FILTERS);
  const [applied, setApplied] = useState<AuditFilterDraft>(EMPTY_AUDIT_FILTERS);

  useEffect(() => {
    if (!canRead) return;
    void (async () => {
      try {
        const { data } = await apiRequest<{ items: MemberDto[] }>('/staff');
        setMembers([...data.items]);
      } catch {
        // Optional actor filter options; audit log itself works without them.
      }
    })();
  }, [canRead]);

  const params = useMemo(() => buildAuditParams(applied), [applied]);
  const byId = useCallback((entry: AuditEntryDto) => entry.id, []);
  const list = usePaginatedList<AuditEntryDto>('/audit', params, byId, {
    enabled: canRead,
    limit: 50,
  });

  if (!canRead) {
    return (
      <div className={ui.stack}>
        <h1 className={ui.pageTitle}>{i18n.t('audit.title')}</h1>
        <ErrorBanner message={i18n.t('audit.ownerOnly')} />
      </div>
    );
  }

  const handleApply = (e: FormEvent) => {
    e.preventDefault();
    setApplied(draft);
  };

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('audit.title')}</h1>
      <AuditFiltersForm
        draft={draft}
        members={members}
        onChange={setDraft}
        onApply={handleApply}
        onClear={() => setApplied(EMPTY_AUDIT_FILTERS)}
      />
      <ErrorBanner error={list.error} />
      {list.loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : list.items.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <AuditTable entries={list.items} />
      )}
      <LoadMoreBar
        count={list.items.length}
        hasMore={list.nextCursor !== null}
        loadingMore={list.loadingMore}
        onLoadMore={() => void list.loadMore()}
      />
    </div>
  );
}
