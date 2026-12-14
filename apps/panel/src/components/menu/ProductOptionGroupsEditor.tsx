'use client';

import { localize } from '@qr/domain';
import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/context';
import { apiRequest } from '../../lib/client';
import { AdminApiError } from '../../lib/errors';
import { diffFields, type FieldDiff } from '../../lib/etag';
import { canMoveDown, canMoveUp, moveItem } from '../../lib/reorder';
import type { OptionGroupDto, ProductDto, ProductOptionGroupDto } from '../../lib/types';
import ui from '../ui.module.css';

export function ProductOptionGroupsEditor({
  product,
  locales,
  allGroups,
  canWrite,
  pending,
  onVersionUpdate,
  onSuccess,
  onConflict,
  onError,
  onPendingChange,
  onSaved,
}: {
  product: ProductDto;
  locales: readonly string[];
  allGroups: readonly OptionGroupDto[];
  canWrite: boolean;
  pending: boolean;
  onVersionUpdate: (next: ProductDto) => void;
  onSuccess: (msg: string) => void;
  onConflict: (diffs: readonly FieldDiff[]) => void;
  onError: (err: unknown) => void;
  onPendingChange: (p: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const { i18n } = useI18n();
  const [attachedIds, setAttachedIds] = useState<string[]>([]);
  const [addGroupId, setAddGroupId] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const { data } = await apiRequest<{ items: ProductOptionGroupDto[] }>(
          `/products/${product.id}/option-groups`,
        );
        setAttachedIds(data.items.map((item) => item.groupId));
      } catch {
        // Ignore secondary load error; mutation banner handles write errors.
      }
    })();
  }, [product.id]);

  const saveGroups = async () => {
    if (pending || !canWrite) return;
    onPendingChange(true);
    onError(undefined);
    try {
      const { etag } = await apiRequest<{ items: ProductOptionGroupDto[] }>(
        `/products/${product.id}/option-groups`,
        {
          method: 'PUT',
          ifMatch: product.version,
          body: { groupIds: attachedIds },
        },
      );
      if (etag !== null) onVersionUpdate({ ...product, version: etag });
      onSuccess(i18n.t('app.saved'));
      await onSaved();
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 412) {
        const [freshProd, freshGroups] = await Promise.all([
          apiRequest<ProductDto>(`/products/${product.id}`).catch(() => null),
          apiRequest<{ items: ProductOptionGroupDto[] }>(
            `/products/${product.id}/option-groups`,
          ).catch(() => null),
        ]);
        if (freshProd && freshGroups) {
          const remoteIds = freshGroups.data.items.map((g) => g.groupId);
          onConflict(diffFields({ groupIds: attachedIds }, { groupIds: remoteIds }, ['groupIds']));
          onVersionUpdate(freshProd.data);
          setAttachedIds(remoteIds);
          return;
        }
      }
      onError(err);
    } finally {
      onPendingChange(false);
    }
  };

  const availableGroups = allGroups.filter((g) => !g.archivedAt && !attachedIds.includes(g.id));

  return (
    <div className={ui.stack}>
      <h3 className={ui.sectionTitle}>{i18n.t('menu.attachedGroups')}</h3>
      {attachedIds.length === 0 ? (
        <p className={ui.muted}>{i18n.t('app.empty')}</p>
      ) : (
        <div className={ui.stack}>
          {attachedIds.map((gid, idx) => {
            const group = allGroups.find((g) => g.id === gid);
            const label = group ? localize(group.name, i18n.ui, locales[0] ?? 'tr') : gid;
            return (
              <div key={gid} className={ui.inlineActions}>
                <strong>{label}</strong>
                <span className={ui.muted}>({gid})</span>
                {canWrite && (
                  <>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      disabled={pending || !canMoveUp(idx)}
                      onClick={() => setAttachedIds((list) => moveItem(list, idx, -1))}
                    >
                      {i18n.t('action.moveUp')}
                    </button>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn}`}
                      disabled={pending || !canMoveDown(idx, attachedIds.length)}
                      onClick={() => setAttachedIds((list) => moveItem(list, idx, 1))}
                    >
                      {i18n.t('action.moveDown')}
                    </button>
                    <button
                      type="button"
                      className={`${ui.button} ${ui.smallBtn} ${ui.danger}`}
                      disabled={pending}
                      onClick={() =>
                        setAttachedIds((list) => list.filter((entry) => entry !== gid))
                      }
                    >
                      {i18n.t('action.delete')}
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {canWrite && (
        <div className={ui.inlineActions}>
          <select
            aria-label={i18n.t('menu.addGroup')}
            className={ui.select}
            value={addGroupId}
            disabled={pending || availableGroups.length === 0}
            onChange={(e) => setAddGroupId(e.target.value)}
            data-testid="attach-group-select"
          >
            <option value="">{i18n.t('menu.addGroup')}</option>
            {availableGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {localize(g.name, i18n.ui, locales[0] ?? 'tr')} ({g.id})
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`${ui.button} ${ui.smallBtn}`}
            disabled={pending || !addGroupId}
            onClick={() => {
              if (!addGroupId) return;
              setAttachedIds((list) => [...list, addGroupId]);
              setAddGroupId('');
            }}
            data-testid="attach-group-add-btn"
          >
            {i18n.t('action.add')}
          </button>
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${ui.smallBtn}`}
            disabled={pending}
            onClick={() => void saveGroups()}
            data-testid="save-attached-groups-btn"
          >
            {i18n.t('menu.saveGroups')}
          </button>
        </div>
      )}
    </div>
  );
}
