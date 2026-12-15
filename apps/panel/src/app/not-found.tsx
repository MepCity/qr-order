import Link from 'next/link';
import { guessUi, translate } from '../i18n/messages';
import { requestPanelPreferences } from '../i18n/request';
import styles from '../components/AuthLayout.module.css';

export default async function NotFound() {
  const ui = guessUi(await requestPanelPreferences());
  return (
    <main id="main" className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>{translate(ui, 'notFound.title')}</h1>
        <p>{translate(ui, 'notFound.body')}</p>
        <p className={styles.links}>
          <Link href="/">{translate(ui, 'notFound.back')}</Link>
        </p>
      </div>
    </main>
  );
}
