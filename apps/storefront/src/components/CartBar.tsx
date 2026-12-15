'use client';
import { useEffect, useRef, useState } from 'react';
import styles from '@qr/guest-theme/CartBar.module.css';
import type { I18n } from '../i18n';
import { upperUi } from '../i18n/uppercase';

export interface CartBarProps {
  count: number;
  totalMinor: number;
  i18n: I18n;
  onCart: () => void;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function CartBar({ count, totalMinor, i18n, onCart }: CartBarProps) {
  const { t, money: price } = i18n;
  const [shown, setShown] = useState(count > 0);
  const [leaving, setLeaving] = useState(false);
  const [pulse, setPulse] = useState(0);
  const [snapshot, setSnapshot] = useState({ count, totalMinor });
  const prevCount = useRef(count);

  useEffect(() => {
    if (count > 0) {
      setSnapshot({ count, totalMinor });
      setShown(true);
      setLeaving(false);
      if (count > prevCount.current && prevCount.current > 0) {
        setPulse((n) => (n === 1 ? 2 : 1));
      }
    } else if (prevCount.current > 0) {
      setPulse(0);
      if (prefersReducedMotion()) {
        setShown(false);
        setLeaving(false);
      } else {
        setLeaving(true);
      }
    }
    prevCount.current = count;
  }, [count, totalMinor]);

  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => {
      setShown(false);
      setLeaving(false);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  if (count === 0 && (!shown || prefersReducedMotion())) return null;

  const displayCount = count > 0 ? count : snapshot.count;
  const displayTotal = count > 0 ? totalMinor : snapshot.totalMinor;
  const pulseClass =
    !leaving && pulse === 1 ? styles.cartPulseA : !leaving && pulse === 2 ? styles.cartPulseB : '';

  return (
    <button
      type="button"
      className={`${styles.cartBar} ${leaving ? styles.cartBarLeaving : pulseClass}`}
      data-testid="view-cart"
      aria-hidden={leaving || undefined}
      tabIndex={leaving ? -1 : undefined}
      onClick={leaving ? undefined : onCart}
      onAnimationEnd={() => {
        if (leaving) {
          setShown(false);
          setLeaving(false);
        }
      }}
    >
      <span>{upperUi(t('menu.viewBag'), i18n.ui)}</span>
      <b className={styles.cartBadge}>{i18n.number(displayCount)}</b>
      <strong className={styles.cartTotal}>{price(displayTotal)}</strong>
    </button>
  );
}
