'use client';

import { useI18n } from '../i18n/context';
import { canMoveDown, canMoveUp } from '../lib/reorder';
import ui from './ui.module.css';

export function ReorderButtons({
  index,
  length,
  disabled,
  onMove,
  testIdPrefix,
}: {
  index: number;
  length: number;
  disabled?: boolean;
  onMove: (delta: -1 | 1) => void;
  testIdPrefix?: string;
}) {
  const { i18n } = useI18n();
  return (
    <>
      <button
        type="button"
        className={`${ui.button} ${ui.smallBtn}`}
        disabled={disabled || !canMoveUp(index)}
        onClick={() => onMove(-1)}
        data-testid={testIdPrefix ? `${testIdPrefix}-up` : undefined}
      >
        {i18n.t('action.moveUp')}
      </button>
      <button
        type="button"
        className={`${ui.button} ${ui.smallBtn}`}
        disabled={disabled || !canMoveDown(index, length)}
        onClick={() => onMove(1)}
        data-testid={testIdPrefix ? `${testIdPrefix}-down` : undefined}
      >
        {i18n.t('action.moveDown')}
      </button>
    </>
  );
}
