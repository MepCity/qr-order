import type { Message } from './messages';
import type { trOpsErrors } from './tr-ops-errors';

export const enOpsErrors: Readonly<Record<keyof typeof trOpsErrors, Message>> = {
  'error.STREAM_LIMIT': 'Concurrent live stream limit reached. Falling back to 15 s polling.',
  'error.METHOD_NOT_ALLOWED': 'This HTTP method is not allowed on this endpoint.',
  'error.CALLS_DISABLED': 'Service calls are disabled at this point.',
  'error.INVALID_TRANSITION': 'This transition is not allowed from the current state.',
  'error.ROOM_CHARGE': 'A room-charge round cannot be manually settled at the till.',
  'error.AMOUNT_MISMATCH': 'Settlement amount must match the round due amount.',
  'error.NOTHING_DUE': 'Nothing is left to pay on this round.',
  'error.PAYMENT_IN_PROGRESS':
    'An online payment of this round is in progress. Wait for its outcome or record by force.',
  'error.ALREADY_VOIDED': 'This item has already been voided.',
  'error.VISIT_BUSY': 'Cannot close while rounds are awaiting or tickets are unfinished.',
  'error.VISIT_CLOSED': 'This check is already closed.',
  'error.VISIT_OPEN': 'An open check already exists at this service point.',
  'error.NAME_TAKEN': 'An active station with this name already exists in this branch.',
  'error.STATION_LIMIT': 'A branch can have at most 20 active stations.',
  'error.STATION_ROUTED': 'Cannot archive a station that still has routing rules pointing to it.',
  'error.STATION_BUSY': 'Cannot archive a station while it has live tickets.',
  'error.DEFAULT_ROUTE': 'The branch default station route cannot be deleted.',
  'error.REASON_REQUIRED': 'A reason is required for this action.',
  'error.REASON_TOO_LONG': 'Reason must be at most 200 characters.',
  'error.INVALID_REFERENCE': 'Reference must be between 1 and 64 characters.',
  'error.INVALID_METHOD': 'Invalid settlement method.',
  'error.VERSION_REQUIRED': 'Version precondition is required. Reload and try again.',
};
