'use client';

import { localize, type Currency } from '@qr/domain';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError, fieldErrorsOf } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { createIdempotencyKey } from '../../lib/idempotency';
import type { BranchDto, OptionGroupDto, PageDto, ProductDto } from '../../lib/types';
import { ConflictBanner, ErrorBanner, FieldError, SuccessBanner } from '../Feedback';
import { LocalizedInputs, cleanLocalized } from '../LocalizedInputs';
import { useSession } from '../PanelShell';
import ui from '../ui.module.css';
import { MenuTabs } from './MenuTabs';
import { OptionChoicesPanel } from './OptionChoicesPanel';

export function OptionGroupsView() {
  const { i18n } = useI18n();
  const { hasPermission } = useSession();
  const canWrite = hasPermission('menu.write');

  const [groups, setGroups] = useState<OptionGroupDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [locales, setLocales] = useState<string[]>(['tr', 'en']);
  const [currency, setCurrency] = useState<Currency>('TRY');
  const [archived, setArchived] = useState<'exclude' | 'include' | 'only'>('exclude');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | OptionGroupDto | null>(null);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState<Record<string, string>>({});
  const [min, setMin] = useState('0');
  const [max, setMax] = useState('1');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [success, setSuccess] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<readonly FieldDiff[] | null>(null);
  const idemKey = useRef(createIdempotencyKey());

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [grps, prods, branches] = await Promise.all([
        apiRequest<PageDto<OptionGroupDto>>(`/option-groups?archived=${archived}&limit=100`),
        apiRequest<PageDto<ProductDto>>('/products?archived=include&limit=100'),
        apiRequest<PageDto<BranchDto>>('/branches?limit=100'),
      ]);
      setGroups([...grps.data.items]);
      setProducts([...prods.data.items]);
      const branchLocales = [...new Set(branches.data.items.flatMap((b) => [...b.locales]))];
      if (branchLocales.length > 0) setLocales(branchLocales);
      if (branches.data.items[0]) setCurrency(branches.data.items[0].currency);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [archived]);

  useEffect(() => {
    void load();
  }, [load]);

  const startNew = () => {
    setEditing('new');
    setSlug('');
    setName({});
    setMin('0');
    setMax('1');
    setDiffs(null);
    setError(undefined);
    idemKey.current = createIdempotencyKey();
  };

  const startEdit = (group: OptionGroupDto) => {
    setEditing(group);
    setSlug(group.id);
    setName({ ...group.name });
    setMin(String(group.min));
    setMax(String(group.max));
    setDiffs(null);
    setError(undefined);
  };

  const saveGroup = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !canWrite || !editing) return;
    setPending(true);
    setError(undefined);
    setSuccess(null);
    setDiffs(null);
    const payload = {
      name: cleanLocalized(name),
      min: Number.parseInt(min, 10),
      max: Number.parseInt(max, 10),
    };
    try {
      if (editing === 'new') {
        await apiRequest<OptionGroupDto>('/option-groups', {
          method: 'POST',
          idempotencyKey: idemKey.current,
          body: { ...(slug.trim() ? { id: slug.trim() } : {}), ...payload },
        });
        idemKey.current = createIdempotencyKey();
      } else {
        await apiRequest<OptionGroupDto>(`/option-groups/${editing.id}`, {
          method: 'PATCH',
          ifMatch: editing.version,
          body: payload,
        });
      }
      setEditing(null);
      setSuccess(i18n.t('app.saved'));
      await load();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412 && editing !== 'new') {
        const fresh = await apiRequest<OptionGroupDto>(`/option-groups/${editing.id}`).catch(
          () => null,
        );
        if (fresh) {
          setDiffs(
            diffFields(
              payload,
              { name: fresh.data.name, min: fresh.data.min, max: fresh.data.max },
              ['name', 'min', 'max'],
            ),
          );
          startEdit(fresh.data);
          return;
        }
      }
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const toggleArchive = async (group: OptionGroupDto) => {
    if (pending || !canWrite) return;
    setPending(true);
    setError(undefined);
    try {
      await apiRequest(`/option-groups/${group.id}/${group.archivedAt ? 'restore' : 'archive'}`, {
        method: 'POST',
        ifMatch: group.version,
      });
      await load();
    } catch (err) {
      setError(err);
    } finally {
      setPending(false);
    }
  };

  const selectedGroup = groups.find((g) => g.id === selectedId) ?? null;
  const fields = fieldErrorsOf(error);

  return (
    <div className={ui.stack}>
      <h1 className={ui.pageTitle}>{i18n.t('menu.title')}</h1>
      <MenuTabs />

      <div className={`${ui.card} ${ui.row}`}>
        <div className={ui.field}>
          <label htmlFor="opt-archived">{i18n.t('filter.archived')}</label>
          <select
            id="opt-archived"
            className={ui.select}
            value={archived}
            onChange={(e) => setArchived(e.target.value as 'exclude' | 'include' | 'only')}
          >
            <option value="exclude">{i18n.t('filter.archived.exclude')}</option>
            <option value="include">{i18n.t('filter.archived.include')}</option>
            <option value="only">{i18n.t('filter.archived.only')}</option>
          </select>
        </div>
        {canWrite && (
          <button type="button" className={`${ui.button} ${ui.primary}`} onClick={startNew}>
            {i18n.t('menu.newOptionGroup')}
          </button>
        )}
      </div>

      <ErrorBanner error={error} />
      <SuccessBanner message={success} />
      <ConflictBanner diffs={diffs} onDismiss={() => setDiffs(null)} />

      {editing && (
        <form onSubmit={(e) => void saveGroup(e)} className={`${ui.card} ${ui.stack}`} noValidate>
          <h2 className={ui.sectionTitle}>
            {editing === 'new' ? i18n.t('menu.newOptionGroup') : i18n.t('action.edit')}
          </h2>
          {editing === 'new' && (
            <div className={ui.field}>
              <label htmlFor="grp-id">{i18n.t('menu.productId')}</label>
              <input
                id="grp-id"
                type="text"
                className={ui.input}
                value={slug}
                disabled={pending}
                onChange={(e) => setSlug(e.target.value)}
              />
              <FieldError message={fields.id} />
            </div>
          )}
          <LocalizedInputs
            idPrefix="grp-name"
            labelKey="menu.productName"
            locales={locales}
            value={name}
            onChange={setName}
            disabled={pending}
            error={fields.name}
          />
          <div className={ui.row}>
            <div className={ui.field}>
              <label htmlFor="grp-min">{i18n.t('menu.minSelect')}</label>
              <input
                id="grp-min"
                type="number"
                className={ui.input}
                value={min}
                disabled={pending}
                onChange={(e) => setMin(e.target.value)}
              />
              <FieldError message={fields.min} />
            </div>
            <div className={ui.field}>
              <label htmlFor="grp-max">{i18n.t('menu.maxSelect')}</label>
              <input
                id="grp-max"
                type="number"
                className={ui.input}
                value={max}
                disabled={pending}
                onChange={(e) => setMax(e.target.value)}
              />
              <FieldError message={fields.max} />
            </div>
          </div>
          <div className={ui.inlineActions}>
            <button type="submit" className={`${ui.button} ${ui.primary}`} disabled={pending}>
              {pending ? i18n.t('action.saving') : i18n.t('action.save')}
            </button>
            <button
              type="button"
              className={ui.button}
              onClick={() => setEditing(null)}
              disabled={pending}
            >
              {i18n.t('action.cancel')}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className={ui.muted}>{i18n.t('app.loading')}</p>
      ) : groups.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={`${ui.card} ${ui.tableWrap}`}>
          <table className={ui.table}>
            <thead>
              <tr>
                <th>{i18n.t('structure.name')}</th>
                <th>
                  {i18n.t('menu.minSelect')} / {i18n.t('menu.maxSelect')}
                </th>
                <th>{i18n.t('qr.state')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <tr key={group.id}>
                  <td>
                    <strong>{localize(group.name, i18n.ui, locales[0] ?? 'tr')}</strong>
                    <div className={ui.muted}>{group.id}</div>
                  </td>
                  <td>
                    {group.min}–{group.max}
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      {group.archivedAt && (
                        <span className={ui.badge}>{i18n.t('status.archived')}</span>
                      )}
                      {group.sellableChoices !== undefined && (
                        <span className={ui.badge}>
                          {i18n.t('menu.sellableChoices', { count: group.sellableChoices })}
                        </span>
                      )}
                      {group.satisfiable === false && (
                        <span className={`${ui.badge} ${ui.badgeWarn}`}>
                          {i18n.t('menu.unsatisfiable')}
                        </span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className={ui.inlineActions}>
                      <button
                        type="button"
                        className={`${ui.button} ${ui.smallBtn}`}
                        onClick={() => setSelectedId(group.id)}
                      >
                        {i18n.t('menu.choices')}
                      </button>
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            onClick={() => startEdit(group)}
                          >
                            {i18n.t('action.edit')}
                          </button>
                          <button
                            type="button"
                            className={`${ui.button} ${ui.smallBtn}`}
                            disabled={pending}
                            onClick={() => void toggleArchive(group)}
                          >
                            {group.archivedAt ? i18n.t('action.restore') : i18n.t('action.archive')}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selectedGroup && (
        <OptionChoicesPanel
          key={selectedGroup.id}
          group={selectedGroup}
          locales={locales}
          currency={currency}
          products={products}
          canWrite={canWrite}
          onChanged={load}
        />
      )}
    </div>
  );
}
