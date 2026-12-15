import type { trPaymentsG3 } from './tr-payments-g3';

export const enPaymentsG3: Readonly<Record<keyof typeof trPaymentsG3, string>> = {
  'finding.kind.MISSING_PROVIDER': 'Missing at the provider',
  'finding.kind.MISSING_LOCAL': 'Missing in our records',
  'finding.kind.AMOUNT_MISMATCH': 'Amount mismatch',
  'finding.kind.CURRENCY_MISMATCH': 'Currency mismatch',
  'finding.kind.STATE_MISMATCH': 'State mismatch',
  'finding.kind.INVALID_EVENTS': 'Notifications failed verification',
  'finding.kind.REFERENCE_CONFLICT': 'Reference conflict',
  'finding.kind.REFUND_STUCK': 'Stuck refund',
  'finding.kind.ACCOUNT_UNUSABLE': 'Payment account unusable',
  'finding.kind.REFUND_UNRESOLVED': 'Refund with unknown outcome',
  'finding.kind.HOOK_BACKLOG': 'Notification backlog',
  'finding.kind.DUPLICATE_PROVIDER_REF': 'Multiple provider references for one transaction',
  'finding.kind.PROVIDER_PENDING_STALE': 'Stale pending transaction at provider',
  'finding.kind.RECONCILIATION_GAP': 'Unreconciled day gap',
  'finding.kind.PROVIDER_DATA_MISSING': 'Missing amount or currency in provider record',
  'finding.kind.PROVIDER_RECHECK_UNRESOLVED': 'Late provider check without an answer',
  'finding.resolveGone': 'This refund no longer needs resolving.',

  'finding.closed': 'Closed',
  'dayEnd.accountFindingsTitle': 'Payment account findings',
  'dayEnd.accountFindingsHint':
    'Findings that belong to no branch (e.g. a capture missing in our records, an unusable account). They do not depend on the day or branch chosen; newest first.',
  'dayEnd.accountFindingsEmpty': 'No findings for the payment account.',

  'payments.inProgress': 'In progress',
  'payments.today': 'Today',
  'payments.refundPartsTitle': 'How the refund is spread',
  'payments.refundPartUnallocated': 'Unallocated amount',
  'payments.refundBlocked.NOT_CAPTURED': 'Only captured payments can be refunded.',
  'payments.refundBlocked.REFUND_IN_PROGRESS': 'A refund of this payment is in progress.',
  'payments.refundBlocked.ACCOUNT_UNAVAILABLE':
    'Refunds are unavailable because the payment account cannot be used.',
  'payments.resolveTarget': 'Refund: {amount} · {created}',

  'dayEnd.csvDownloading': 'Downloading…',
  'dayEnd.csvInvalid': 'The report could not be downloaded: the server did not return a CSV file.',

  'ops.checks.forceSettleTarget': 'Records {amount} by hand for {round} at {point}.',
};
