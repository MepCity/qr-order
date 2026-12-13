import { Fragment, type ReactNode } from 'react';

/** Renders the pieces of a message (I18n.parts): text and elements, in order. */
export default function Pieces({ parts }: { parts: readonly ReactNode[] }) {
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>{part}</Fragment>
      ))}
    </>
  );
}
