import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { adminCall, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

async function owner() {
  const fx = await fixture(api);
  const boss = await createOwner(api, fx.tenant);
  const { token } = await loginStaff(api, boss);
  return { fx, cookie: token };
}

const product = (id: string, name = 'Çay') => ({
  id,
  name: { tr: name },
  taxRateBp: 1000,
  station: 'BAR',
});

describe('admin Idempotency-Key (admin_requests)', () => {
  it('never answers 201 with an existing row for a new key: a taken slug is 409 CONFLICT', async () => {
    const { cookie } = await owner();
    const slug = 'cay-' + randomUUID().slice(0, 6);
    const plain = await adminCall(api, 'POST', 'products', { cookie, body: product(slug) });
    expect(plain.status).toBe(201);
    // The same body under a fresh key once came back 201 with the row above.
    const keyed = await adminCall(api, 'POST', 'products', {
      cookie,
      headers: { 'Idempotency-Key': randomUUID() },
      body: product(slug),
    });
    expect([keyed.status, keyed.data.message]).toEqual([409, 'CONFLICT']);
    // Sections and choices with caller-chosen ids alike.
    const menu = await adminCall(api, 'POST', 'menus', { cookie, body: { name: 'M' } });
    const section = { id: 'sicak', name: { tr: 'Sıcak' } };
    const path = `menus/${menu.data.id}/sections`;
    expect((await adminCall(api, 'POST', path, { cookie, body: section })).status).toBe(201);
    const again = await adminCall(api, 'POST', path, {
      cookie,
      headers: { 'Idempotency-Key': randomUUID() },
      body: section,
    });
    expect([again.status, again.data.message]).toEqual([409, 'CONFLICT']);
  });

  it('replays the recorded row for the same request, even after it changed, and refuses any other', async () => {
    const { fx, cookie } = await owner();
    const key = randomUUID();
    const body = { name: 'Idem', theme: 'luwi' };
    const first = await adminCall(api, 'POST', 'brands', {
      cookie,
      headers: { 'Idempotency-Key': key },
      body,
    });
    expect(first.status).toBe(201);
    const recorded = await su.query(
      'SELECT resource, resource_id, octet_length(digest) AS bytes FROM admin_requests WHERE tenant_id = $1 AND key = $2',
      [fx.tenant, key],
    );
    expect(recorded.rows).toEqual([{ resource: 'brands', resource_id: first.data.id, bytes: 32 }]);
    const renamed = await adminCall(api, 'PATCH', `brands/${first.data.id}`, {
      cookie,
      headers: { 'If-Match': '"1"' },
      body: { name: 'Yeni ad' },
    });
    expect(renamed.status).toBe(200);
    // The replay names the row the key made, as it is now; no second row.
    const replay = await adminCall(api, 'POST', 'brands', {
      cookie,
      headers: { 'Idempotency-Key': key },
      body,
    });
    expect([replay.status, replay.data.id, replay.data.version]).toEqual([201, first.data.id, 2]);
    const count = await su.query(
      'SELECT count(*)::int AS n FROM brands WHERE tenant_id = $1 AND name = $2',
      [fx.tenant, 'Idem'],
    );
    expect(count.rows).toEqual([{ n: 0 }]);
    // Another body, or another resource, under the same key.
    for (const [path, other] of [
      ['brands', { name: 'Başka', theme: 'luwi' }],
      ['menus', { name: 'Idem' }],
    ] as const) {
      const reused = await adminCall(api, 'POST', path, {
        cookie,
        headers: { 'Idempotency-Key': key },
        body: other,
      });
      expect([path, reused.status, reused.data.message]).toEqual([path, 409, 'REQUEST_KEY_REUSED']);
    }
    // Another tenant's key space is its own.
    const b = await owner();
    const elsewhere = await adminCall(api, 'POST', 'brands', {
      cookie: b.cookie,
      headers: { 'Idempotency-Key': key },
      body,
    });
    expect(elsewhere.status).toBe(201);
    expect(elsewhere.data.id).not.toBe(first.data.id);
  });

  it('keys child creates by their route parameters too', async () => {
    const { cookie } = await owner();
    const key = randomUUID();
    const one = await adminCall(api, 'POST', 'menus', { cookie, body: { name: 'Bir' } });
    const two = await adminCall(api, 'POST', 'menus', { cookie, body: { name: 'Iki' } });
    const section = { name: { tr: 'Bölüm' } };
    const first = await adminCall(api, 'POST', `menus/${one.data.id}/sections`, {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: section,
    });
    expect(first.status).toBe(201);
    const replay = await adminCall(api, 'POST', `menus/${one.data.id}/sections`, {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: section,
    });
    expect([replay.status, replay.data]).toEqual([201, first.data]);
    const otherMenu = await adminCall(api, 'POST', `menus/${two.data.id}/sections`, {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: section,
    });
    expect([otherMenu.status, otherMenu.data.message]).toEqual([409, 'REQUEST_KEY_REUSED']);
  });

  it('supports Idempotency-Key on QR links: replay omits the raw token and concurrent duplicates create one link', async () => {
    const { fx, cookie } = await owner();
    const otherPoint = (
      await adminCall(api, 'POST', 'points', {
        cookie,
        body: { branchId: fx.branchId, kind: 'TABLE', label: { tr: 'Masa 99' } },
      })
    ).data;

    const key = randomUUID();
    const first = await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, {
      cookie,
      headers: { 'Idempotency-Key': key.toUpperCase() },
    });
    expect(first.status).toBe(201);
    expect(first.data.tokenShown).toBe(true);
    expect(typeof first.data.token).toBe('string');
    const rawToken = first.data.token as string;

    // Replay returns the same link without the raw token and sets tokenShown: false.
    const replay = await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, {
      cookie,
      headers: { 'Idempotency-Key': key.toLowerCase() },
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get('etag')).toBe('"1"');
    expect(replay.data).toEqual({
      id: first.data.id,
      pointId: fx.pointId,
      state: 'ACTIVE',
      createdAt: first.data.createdAt,
      revokedAt: null,
      version: 1,
      tokenShown: false,
    });
    expect(replay.text).not.toContain(rawToken);

    // Same key on another point or another resource is refused.
    expect(
      await adminCall(api, 'POST', `points/${otherPoint.id}/qr-links`, {
        cookie,
        headers: { 'Idempotency-Key': key },
      }),
    ).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });

    // After revoke, replay reflects the updated state and ETag without leaking token.
    await adminCall(api, 'POST', `qr-links/${first.data.id}/revoke`, {
      cookie,
      headers: { 'If-Match': '"1"' },
    });
    const afterRevoke = await adminCall(api, 'POST', `points/${fx.pointId}/qr-links`, {
      cookie,
      headers: { 'Idempotency-Key': key },
    });
    expect(afterRevoke.status).toBe(201);
    expect(afterRevoke.headers.get('etag')).toBe('"2"');
    expect(afterRevoke.data).toMatchObject({
      id: first.data.id,
      state: 'REVOKED',
      version: 2,
      tokenShown: false,
    });
    expect('token' in afterRevoke.data).toBe(false);

    // Concurrent duplicate QR link creates: exactly one link row is inserted.
    const beforeCount = (
      await su.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM qr_links WHERE tenant_id = $1 AND point_id = $2',
        [fx.tenant, otherPoint.id],
      )
    ).rows[0]!.n;
    const raceKey = randomUUID();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        adminCall(api, 'POST', `points/${otherPoint.id}/qr-links`, {
          cookie,
          headers: { 'Idempotency-Key': raceKey },
        }),
      ),
    );
    const afterCount = (
      await su.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM qr_links WHERE tenant_id = $1 AND point_id = $2',
        [fx.tenant, otherPoint.id],
      )
    ).rows[0]!.n;
    expect(afterCount - beforeCount).toBe(1);
    const shown = results.filter((r) => r.status === 201 && r.data.tokenShown === true);
    expect(shown).toHaveLength(1);
    for (const r of results) {
      if (r.status === 201) {
        expect(r.data.id).toBe(shown[0]!.data.id);
      } else {
        expect(r.status).toBe(409);
        expect(r.data.message).toBe('IN_PROGRESS');
        expect(r.headers.get('retry-after')).toBe('1');
      }
    }

    // Deterministic IN_PROGRESS when an earlier transaction still holds the key lock.
    const lockedKey = randomUUID();
    await su.query('BEGIN');
    try {
      await su.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `admin-create:${fx.tenant}:${lockedKey}`,
      ]);
      const busy = await adminCall(api, 'POST', `points/${otherPoint.id}/qr-links`, {
        cookie,
        headers: { 'Idempotency-Key': lockedKey },
      });
      expect(busy).toMatchObject({ status: 409, data: { message: 'IN_PROGRESS' } });
      expect(busy.headers.get('retry-after')).toBe('1');
    } finally {
      await su.query('ROLLBACK');
    }
  });

  it('supports Idempotency-Key on invitations: replay creates no second invitation or mail, including concurrent duplicates', async () => {
    const { fx, cookie } = await owner();
    const email = `idem-inv-${randomUUID().slice(0, 8)}@example.com`;
    const key = randomUUID();

    const first = await adminCall(api, 'POST', 'invitations', {
      cookie,
      headers: { 'Idempotency-Key': key.toUpperCase() },
      body: { email: `  ${email.toUpperCase()}  `, role: 'MANAGER' },
    });
    expect(first.status).toBe(201);

    const replay = await adminCall(api, 'POST', 'invitations', {
      cookie,
      headers: { 'Idempotency-Key': key.toLowerCase() },
      body: { email, role: 'MANAGER' },
    });
    expect(replay.status).toBe(201);
    expect(replay.data).toEqual(first.data);

    const invCount = await su.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM identity.invitations WHERE tenant_id = $1 AND email = $2',
      [fx.tenant, email],
    );
    const mailCount = await su.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM identity.mail_outbox WHERE recipient = $1 AND kind = 'INVITATION'",
      [email],
    );
    expect(invCount.rows).toEqual([{ n: 1 }]);
    expect(mailCount.rows).toEqual([{ n: 1 }]);

    // Same key with different role or email -> 409 REQUEST_KEY_REUSED.
    for (const badBody of [
      { email, role: 'STAFF' },
      { email: `other-${randomUUID().slice(0, 8)}@example.com`, role: 'MANAGER' },
    ]) {
      const reused = await adminCall(api, 'POST', 'invitations', {
        cookie,
        headers: { 'Idempotency-Key': key },
        body: badBody,
      });
      expect(reused).toMatchObject({ status: 409, data: { message: 'REQUEST_KEY_REUSED' } });
    }

    // Concurrent duplicate invitations with one key create exactly one invitation and one mail.
    const raceEmail = `race-inv-${randomUUID().slice(0, 8)}@example.com`;
    const raceKey = randomUUID();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        adminCall(api, 'POST', 'invitations', {
          cookie,
          headers: { 'Idempotency-Key': raceKey },
          body: { email: raceEmail, role: 'STAFF' },
        }),
      ),
    );
    const created = results.filter((r) => r.status === 201);
    expect(created.length).toBeGreaterThanOrEqual(1);
    const createdId = created[0]!.data.id as string;
    for (const r of results) {
      if (r.status === 201) {
        expect(r.data.id).toBe(createdId);
      } else {
        expect(r.status).toBe(409);
        expect(r.data.message).toBe('IN_PROGRESS');
        expect(r.headers.get('retry-after')).toBe('1');
      }
    }
    expect(
      (
        await su.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM identity.invitations WHERE tenant_id = $1 AND email = $2',
          [fx.tenant, raceEmail],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
    expect(
      (
        await su.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM identity.mail_outbox WHERE recipient = $1 AND kind = 'INVITATION'",
          [raceEmail],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });

  it('replays an invitation older than the 200 latest of the tenant', async () => {
    const { fx, cookie } = await owner();
    const email = `old-inv-${randomUUID().slice(0, 8)}@example.com`;
    const key = randomUUID();
    const request = {
      cookie,
      headers: { 'Idempotency-Key': key },
      body: { email, role: 'STAFF' },
    };
    const first = await adminCall(api, 'POST', 'invitations', request);
    expect(first.status).toBe(201);
    // 200 later invitations of the tenant. Fixture rows written by the superuser: the API allows
    // 50 an hour (identity.create_invitation), a limit the production code keeps as it is. They
    // are revoked, so none counts as pending; the replay below creates nothing either way.
    const { rows: me } = await su.query<{ id: string }>(
      "SELECT user_id AS id FROM identity.memberships WHERE tenant_id = $1 AND role = 'OWNER'",
      [fx.tenant],
    );
    await su.query(
      `INSERT INTO identity.invitations (tenant_id, email, role, invited_by, token_hash,
         created_at, expires_at, revoked_at)
       SELECT $1, 'later-' || n || '-' || $3 || '@example.com', 'STAFF', $2,
         sha256(convert_to(gen_random_uuid()::text, 'UTF8')),
         now() + make_interval(secs => n), now() + make_interval(secs => n) + interval '1 hour',
         now() + make_interval(secs => n)
       FROM generate_series(1, 200) AS n`,
      [fx.tenant, me[0]!.id, key.slice(0, 8)],
    );
    const listed = await adminCall(api, 'GET', 'invitations', { cookie });
    expect(listed.status).toBe(200);
    expect(listed.data.items).toHaveLength(200);
    expect(listed.data.items.some((i: { id: string }) => i.id === first.data.id)).toBe(false);

    const replay = await adminCall(api, 'POST', 'invitations', request);
    expect(replay).toMatchObject({ status: 201, data: first.data });
    expect(
      (
        await su.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM identity.invitations WHERE tenant_id = $1 AND email = $2',
          [fx.tenant, email],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });
});
