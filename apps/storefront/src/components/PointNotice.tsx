import { QrCode } from 'lucide-react';
import type { ReactNode } from 'react';
import { translate, type MessageKey } from '../i18n/messages';

export type PointProblem = 'invalid' | 'unavailable' | 'busy' | 'tableBusy';

const copy: Record<PointProblem, { title: MessageKey; body: MessageKey }> = {
  invalid: { title: 'point.invalid.title', body: 'point.invalid.body' },
  busy: { title: 'point.busy.title', body: 'point.busy.body' },
  unavailable: { title: 'point.unavailable.title', body: 'point.unavailable.body' },
  tableBusy: { title: 'point.tableBusy.title', body: 'point.tableBusy.body' },
};

/**
 * Why a point shows no menu, in the guest's interface language `ui`. Rendered by the server
 * (app/q/not-found.tsx) and by Storefront, which adds the retry button.
 */
export default function PointNotice({
  problem,
  ui,
  children,
}: {
  problem: PointProblem;
  ui: string;
  children?: ReactNode;
}) {
  return (
    <main className="pointState" data-testid="point-error" data-problem={problem} lang={ui}>
      <QrCode size={40} aria-hidden="true" />
      <h1>{translate(ui, copy[problem].title)}</h1>
      <p>{translate(ui, copy[problem].body)}</p>
      {children}
    </main>
  );
}
