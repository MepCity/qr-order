import type { Message } from './messages';
import type { trAudit } from './tr-audit';

export const enAudit: Readonly<Record<keyof typeof trAudit, Message>> = {
  'nav.audit': 'Audit log',
  'action.loadMore': 'Load more',
  'action.loadingMore': 'Loading…',
  'action.confirm': 'Confirm',
  'action.clearFilters': 'Clear filters',
  'list.shownCount': {
    one: 'Showing {count} record',
    other: 'Showing {count} records',
  },
  'qr.replayedNoToken':
    'This QR link was already created; the raw token is never shown a second time.',
  'settings.sourceInherited': 'Inherited',
  'settings.sourceLocal': 'Set at this scope',
  'staff.confirmRevokeTitle': 'Revoke membership',
  'staff.confirmRevokeBody': 'This permanently removes {email} from this tenant.',
  'account.confirmRevokeOthersTitle': 'Revoke other sessions',
  'account.confirmRevokeOthersBody': 'All open sessions except this one will be signed out.',

  'audit.title': 'Audit log',
  'audit.ownerOnly': 'The audit log is restricted to tenant owners (OWNER).',
  'audit.entity': 'Entity',
  'audit.entityAll': 'All',
  'audit.entityId': 'Entity ID',
  'audit.actor': 'Actor',
  'audit.actorAll': 'All',
  'audit.actorSystem': 'System',
  'audit.action': 'Action',
  'audit.actionAll': 'All',
  'audit.action.INSERT': 'Created',
  'audit.action.UPDATE': 'Updated',
  'audit.action.DELETE': 'Deleted',
  'audit.from': 'From',
  'audit.to': 'To',
  'audit.occurredAt': 'Time',
  'audit.changes': 'Changes',
  'audit.noChanges': 'No field changes',
  'audit.applyFilters': 'Filter',
};
