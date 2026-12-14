import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { PanelShell } from '../../components/PanelShell';
import { getServerMe } from '../../server/session';

export default async function AuthenticatedLayout({ children }: { children: ReactNode }) {
  const me = await getServerMe();
  if (!me) redirect('/giris');
  return <PanelShell initialMe={me}>{children}</PanelShell>;
}
