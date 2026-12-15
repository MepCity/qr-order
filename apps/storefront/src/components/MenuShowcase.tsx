'use client';
import type { RefObject } from 'react';
import styles from '@qr/guest-theme/Showcase.module.css';
import type { I18n, PickedLabel } from '../i18n';
import { upperName, upperUi } from '../i18n/uppercase';
import type { Product } from '../types';

export interface MenuShowcaseProps {
  product: Product;
  photo: string | undefined;
  tag: PickedLabel | undefined;
  copy: PickedLabel | undefined;
  latinWords?: readonly string[] | undefined;
  i18n: I18n;
  imgRef: RefObject<HTMLImageElement | null>;
  onSelect: (product: Product) => void;
}

function splitTitle(title: string): [string | undefined, string] {
  const space = title.indexOf(' ');
  if (space <= 0) return [undefined, title];
  return [title.slice(0, space), title.slice(space + 1)];
}

export default function MenuShowcase({
  product,
  photo,
  tag,
  copy,
  latinWords,
  i18n,
  imgRef,
  onSelect,
}: MenuShowcaseProps) {
  const [first, second] = splitTitle(upperName(product.name, i18n.locale, latinWords));
  return (
    <section className={styles.showcase} data-testid="showcase">
      {photo && (
        <img
          ref={imgRef}
          className={styles.showcaseImg}
          src={photo}
          width={1200}
          height={675}
          fetchPriority="high"
          alt=""
          draggable={false}
        />
      )}
      <div className={styles.showcaseInner}>
        {tag?.text && (
          <div className={styles.showcaseTag} lang={tag.lang}>
            {upperName(tag.text, tag.lang ?? i18n.ui, latinWords)}
          </div>
        )}
        <h2 className={styles.showcaseTitle} lang={i18n.locale} aria-label={product.name}>
          {first && <>{first} </>}
          <b>{second}</b>
        </h2>
        {copy?.text && (
          <p className={styles.showcaseCopy} lang={copy.lang}>
            {copy.text}
          </p>
        )}
        <button
          type="button"
          className={styles.showcaseCta}
          data-testid="showcase-order"
          onClick={() => onSelect(product)}
        >
          {upperUi(i18n.t('menu.orderNow'), i18n.ui)}
        </button>
      </div>
    </section>
  );
}
