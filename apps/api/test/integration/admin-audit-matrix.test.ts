import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  caseOf,
  isWrite,
  makeTenant,
  memberOf,
  methodOf,
  servedAdminRoutes,
  type Actor,
  type ExpectedAudit,
  type ExpectedAuthEvent,
  type TrailContext,
} from './admin-route-matrix.js';
import { adminCall, useAdminApi } from './admin-support.js';

const { api, su } = useAdminApi();

const SECRET_KEY = /(token|hash|password|secret|verifier|salt)/i;

function keysOf(value: unknown, keys: string[] = []): string[] {
  if (Array.isArray(value)) for (const v of value) keysOf(v, keys);
  else if (value !== null && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      keys.push(k);
      keysOf(v, keys);
    }
  return keys;
}

const byAudit = (a: ExpectedAudit, b: ExpectedAudit) =>
  `${a.tenant}|${a.entity}|${a.entityId}|${a.action}`.localeCompare(
    `${b.tenant}|${b.entity}|${b.entityId}|${b.action}`,
  );
const byEvent = (a: ExpectedAuthEvent, b: ExpectedAuthEvent) =>
  `${a.kind}|${a.userId}`.localeCompare(`${b.kind}|${b.userId}`);

interface AuditLogRow {
  tenant_id: string;
  actor_id: string | null;
  session_id: string | null;
  action: ExpectedAudit['action'];
  entity: string;
  entity_id: string;
  before: unknown;
  after: unknown;
  correlation_id: string | null;
}

interface AuthEventRow {
  kind: string;
  user_id: string;
  tenant_id: string | null;
  session_id: string | null;
  email_hash: Buffer | null;
}

const maxId = async (table: 'audit_log' | 'auth_events') =>
  (await su.query<{ n: string }>(`SELECT coalesce(max(id), 0)::text AS n FROM identity.${table}`))
    .rows[0]?.n ?? '0';

describe('the trail of every admin write route (admin-route-matrix.ts)', () => {
  it('names a trail, or why there is none, for exactly the served write routes', () => {
    const writes = servedAdminRoutes().filter(isWrite);
    expect(writes.length).toBeGreaterThan(60);
    for (const key of writes) {
      const { trail } = caseOf(key);
      expect({ key, trail: trail !== undefined }).toEqual({ key, trail: true });
    }
  });

  it('leaves exactly the expected audit_log and auth_events rows, by the caller, without secrets', async () => {
    const t = await makeTenant(api, su);
    const tenants = [t.fx.tenant, t.inviter.fx.tenant];
    for (const key of servedAdminRoutes().filter(isWrite)) {
      const c = caseOf(key);
      const trail = c.trail;
      if (!trail) throw new Error('no trail for ' + key);
      // Session routes act on the caller's own account: a fresh OWNER, so ending its sessions or
      // changing its password disturbs nothing else.
      const actor: Actor | undefined =
        c.access.kind === 'anonymous'
          ? undefined
          : c.access.kind === 'session'
            ? await memberOf(t, 'OWNER')
            : t.owner;
      const prepared = await c.prepare(t, actor);
      const requestId = 'audit-matrix-' + randomUUID().slice(0, 8);
      const auditFrom = await maxId('audit_log');
      const authFrom = await maxId('auth_events');

      const r = await adminCall(api, methodOf(key), prepared.path, {
        cookie: actor?.cookie,
        body: prepared.body,
        headers: { ...prepared.headers, 'X-Request-Id': requestId },
      });
      expect({ key, status: r.status, text: r.status === c.ok ? '' : r.text }).toEqual({
        key,
        status: c.ok,
        text: '',
      });

      const context: TrailContext = { t, actor, prepared, response: r };
      const expectedAudit = [...((await trail.audit?.(context)) ?? [])].sort(byAudit);
      const expectedEvents = [...((await trail.authEvents?.(context)) ?? [])].sort(byEvent);
      if (expectedAudit.length === 0 && expectedEvents.length === 0)
        expect({ key, reason: (trail.none ?? '').length > 0 }).toEqual({ key, reason: true });

      const { rows: audit } = await su.query<AuditLogRow>(
        `SELECT tenant_id, actor_id, session_id, action, entity, entity_id, before, after,
                correlation_id
         FROM identity.audit_log WHERE id > $1::bigint AND tenant_id = ANY($2::uuid[])
         ORDER BY id`,
        [auditFrom, tenants],
      );
      const { rows: events } = await su.query<AuthEventRow>(
        `SELECT kind, user_id, tenant_id, session_id, email_hash
         FROM identity.auth_events
         WHERE id > $1::bigint AND (user_id = ANY($2::uuid[]) OR tenant_id = ANY($3::uuid[]))
         ORDER BY id`,
        [authFrom, [...t.users], tenants],
      );

      expect({
        key,
        audit: audit
          .map((a) => ({
            tenant: a.tenant_id,
            entity: a.entity,
            entityId: a.entity_id,
            action: a.action,
          }))
          .sort(byAudit),
      }).toEqual({ key, audit: expectedAudit });
      expect({
        key,
        events: events
          .map((e) => ({ kind: e.kind, userId: e.user_id, tenantId: e.tenant_id }))
          .sort(byEvent),
      }).toEqual({ key, events: expectedEvents });

      // The trail names the caller, its session and the request; anonymous calls have neither.
      for (const a of audit)
        expect({
          key,
          actor: a.actor_id,
          session: a.session_id !== null,
          correlation: a.correlation_id,
        }).toEqual({
          key,
          actor: actor?.account.id ?? null,
          session: actor !== undefined,
          correlation: actor === undefined ? null : requestId,
        });
      for (const e of events) expect({ key, hash: e.email_hash }).toEqual({ key, hash: null });

      // Nothing secret: no secret-like key, no token, password or cookie value.
      const stored = JSON.stringify({ audit, events });
      expect({ key, keys: keysOf(audit).filter((k) => SECRET_KEY.test(k)) }).toEqual({
        key,
        keys: [],
      });
      const token: unknown = r.data?.token;
      for (const secret of [
        ...(prepared.secrets ?? []),
        ...(actor ? [actor.cookie, actor.account.password] : []),
        ...(typeof token === 'string' ? [token] : []),
      ])
        expect({ key, leaks: stored.includes(secret) }).toEqual({ key, leaks: false });
    }
  }, 120_000);
});
