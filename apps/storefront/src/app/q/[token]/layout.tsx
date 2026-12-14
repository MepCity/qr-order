import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import Storefront from '../../../components/Storefront';
import { requestPreferences } from '../../../i18n/request';
import { guestRuntime } from '../../../poll-config.mjs';
import { settledMenu } from '../../../server/request-menu';

/**
 * The guest page when the menu arrives within the first-byte budget (src/server/request-menu.ts),
 * which is the usual case. Rendered here, outside the page's loading boundary, so nothing is
 * streamed: the whole menu is in the first HTML, readable without scripts, and an unknown point
 * answers with a real 404 (app/q/not-found.tsx). Only a late menu falls through to `children`:
 * page.tsx under loading.tsx, which streams the loading notice first and the menu after it.
 */
export default async function PointLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const menu = await settledMenu(token);
  if (!menu) return children;
  if (menu.kind === 'invalid') notFound();
  const preferences = await requestPreferences();
  return (
    <Storefront
      key={token}
      token={token}
      preferences={preferences}
      initial={menu}
      runtime={guestRuntime(process.env)}
    />
  );
}
