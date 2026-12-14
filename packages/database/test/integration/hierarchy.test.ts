import { randomUUID } from 'node:crypto';
import { STRUCTURE_LIMITS, THEME_PATTERN, TIME_ZONE_PATTERN } from '@qr/domain';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openVisit, withTenant, writeTenant, type TenantDefinition } from '../../src/index.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/** One brand, one branch, an area with point `<name>-1` and a branch-level point `<name>-0`. */
const definition = (name: string): TenantDefinition => ({
  name,
  capabilities: ['PAY_LATER'],
  settings: { payment: { methods: ['PAY_LATER'] } },
  products: [{ id: 'tea', name: { tr: 'Çay' }, taxRateBp: 1000, station: 'BAR' }],
  menus: [
    {
      key: 'main',
      name: 'Ana',
      sections: [
        { id: 'icecek', name: { tr: 'İçecek' }, items: [{ productId: 'tea', priceMinor: 100 }] },
      ],
    },
  ],
  brands: [
    {
      name: name + ' marka',
      theme: 'default',
      branches: [
        {
          name: 'Merkez',
          currency: 'TRY',
          timeZone: 'Europe/Istanbul',
          locales: ['tr'],
          defaultLocale: 'tr',
          menu: 'main',
          points: [{ alias: name + '-0', label: { tr: 'Bar' }, kind: 'TABLE' }],
          areas: [
            {
              name: 'Salon',
              points: [{ alias: name + '-1', label: { tr: 'Masa 1' }, kind: 'TABLE' }],
            },
          ],
        },
      ],
    },
  ],
});

let db: Scratch, owner: pg.Client;
beforeAll(async () => {
  db = await scratchDatabase();
  await migrateScratch(db);
  owner = await connect(db.owner);
});
afterAll(async () => {
  await owner?.end();
  await db?.drop();
});

type Failure = { code: string | undefined; constraint: string | undefined } | null;

/** Runs statements as the owner in `tenant`'s context; null, or the error's code and constraint. */
async function run(tenant: string, sql: string, params: unknown[] = []): Promise<Failure> {
  try {
    await withTenant(owner, tenant, () => owner.query(sql, params));
    return null;
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return { code, constraint };
  }
}

const refused = (constraint: string) => ({ code: '23514', constraint });

const LEVELS = ['service_points', 'areas', 'branches', 'brands'] as const;
type Level = (typeof LEVELS)[number];

/** A fresh tenant with its ids per level and no open visit. */
async function tenant(name: string) {
  const written = await writeTenant(owner, definition(name));
  const point = written.points[name + '-1']!;
  const loose = written.points[name + '-0']!;
  const { rows } = await withTenant(owner, written.tenantId, () =>
    owner.query<{ brand_id: string }>('SELECT brand_id FROM branches WHERE id = $1', [
      point.branchId,
    ]),
  );
  const ids: Record<Level, string> = {
    service_points: point.id,
    areas: point.areaId!,
    branches: point.branchId,
    brands: rows[0]!.brand_id,
  };
  const t = written.tenantId;
  await closeAll(t);
  return { t, ids, point, loose };
}

const closeAll = (t: string) =>
  run(t, 'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE closed_at IS NULL');
const archive = (t: string, level: Level, id: string) =>
  run(t, `UPDATE ${level} SET archived_at = now() WHERE id = $1`, [id]);
const restore = (t: string, level: Level, id: string) =>
  run(t, `UPDATE ${level} SET archived_at = NULL WHERE id = $1`, [id]);
const open = (t: string, point: string) =>
  run(t, 'INSERT INTO visits (tenant_id, id, point_id) VALUES ($1, $2, $3)', [
    t,
    randomUUID(),
    point,
  ]);

describe('archiving the hierarchy', () => {
  it.each(LEVELS)(
    'refuses %s while a visit under it is open, allows it once closed',
    async (level) => {
      const { t, ids, point } = await tenant('o' + LEVELS.indexOf(level));
      expect(await open(t, point.id)).toBeNull();
      expect(await archive(t, level, ids[level])).toEqual(refused(level + '_open_visit'));
      await closeAll(t);
      expect(await archive(t, level, ids[level])).toBeNull();
      // Restoring it needs no visit rule.
      expect(await restore(t, level, ids[level])).toBeNull();
    },
  );

  it('ignores open visits elsewhere: another point of the branch, or another tenant', async () => {
    const { t, ids, loose } = await tenant('e');
    const other = await tenant('f');
    expect(await open(t, loose.id)).toBeNull();
    expect(await open(other.t, other.point.id)).toBeNull();
    expect(await archive(t, 'service_points', ids.service_points)).toBeNull();
    expect(await archive(t, 'areas', ids.areas)).toBeNull();
    expect(await archive(t, 'branches', ids.branches)).toEqual(refused('branches_open_visit'));
  });

  it.each(LEVELS)('opens no visit at a point when its %s is archived', async (level) => {
    const { t, ids, point } = await tenant('v' + LEVELS.indexOf(level));
    expect(await archive(t, level, ids[level])).toBeNull();
    expect(await open(t, point.id)).toEqual(refused('visits_live_point'));
    expect(await restore(t, level, ids[level])).toBeNull();
    expect(await open(t, point.id)).toBeNull();
  });

  it('leaves an unknown or foreign point to the foreign key', async () => {
    const { t } = await tenant('k');
    const other = await tenant('l');
    expect(await open(t, other.point.id)).toMatchObject({ code: '23503' });
    expect(await open(t, randomUUID())).toMatchObject({ code: '23503' });
  });

  it('refuses archiving under any isolation level but READ COMMITTED', async () => {
    const { t, ids } = await tenant('i');
    const other = await connect(db.owner);
    try {
      for (const isolation of ['REPEATABLE READ', 'SERIALIZABLE']) {
        await other.query('BEGIN ISOLATION LEVEL ' + isolation);
        await other.query("SELECT set_config('qr.tenant', $1, true)", [t]);
        const result = await other
          .query('UPDATE areas SET archived_at = now() WHERE id = $1', [ids.areas])
          .then(
            () => null,
            (error: { code?: string; constraint?: string }) => ({
              code: error.code,
              constraint: error.constraint,
            }),
          );
        await other.query('ROLLBACK');
        expect(result).toEqual(refused('areas_archive_read_committed'));
      }
    } finally {
      await other.end();
    }
  });
});

describe('live parents', () => {
  it('refuse creating, restoring or moving a node under an archived parent', async () => {
    const { t, ids, point, loose } = await tenant('p');
    // A second area to move points into.
    const spare = randomUUID();
    expect(
      await run(t, 'INSERT INTO areas (tenant_id, id, branch_id, name) VALUES ($1, $2, $3, $4)', [
        t,
        spare,
        ids.branches,
        'Teras',
      ]),
    ).toBeNull();
    expect(await archive(t, 'areas', spare)).toBeNull();
    // Moving a point into an archived area, or creating one there.
    expect(
      await run(t, 'UPDATE service_points SET area_id = $2 WHERE id = $1', [loose.id, spare]),
    ).toEqual(refused('service_points_live_parent'));
    const insertPoint = (area: string | null) =>
      run(
        t,
        `INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label)
         VALUES ($1, $2, $3, $4, 'TABLE', '{"tr":"Yeni"}')`,
        [t, randomUUID(), ids.branches, area],
      );
    expect(await insertPoint(spare)).toEqual(refused('service_points_live_parent'));
    // An archived row may be written under an archived parent; it is not live.
    expect(
      await run(
        t,
        `INSERT INTO service_points (tenant_id, id, branch_id, area_id, kind, label, archived_at)
         VALUES ($1, $2, $3, $4, 'TABLE', '{"tr":"Eski"}', now())`,
        [t, randomUUID(), ids.branches, spare],
      ),
    ).toBeNull();
    // Restoring a point under an archived area.
    expect(await archive(t, 'service_points', point.id)).toBeNull();
    expect(await archive(t, 'areas', ids.areas)).toBeNull();
    expect(await restore(t, 'service_points', point.id)).toEqual(
      refused('service_points_live_parent'),
    );
    // Archiving the brand: nothing below becomes live, at any level.
    expect(await restore(t, 'areas', ids.areas)).toBeNull();
    expect(await archive(t, 'brands', ids.brands)).toBeNull();
    expect(await restore(t, 'service_points', point.id)).toEqual(
      refused('service_points_live_parent'),
    );
    expect(await insertPoint(null)).toEqual(refused('service_points_live_parent'));
    expect(
      await run(t, 'INSERT INTO areas (tenant_id, id, branch_id, name) VALUES ($1, $2, $3, $4)', [
        t,
        randomUUID(),
        ids.branches,
        'Bahçe',
      ]),
    ).toEqual(refused('areas_live_parent'));
    expect(
      await run(
        t,
        `INSERT INTO branches (tenant_id, id, brand_id, name, currency, time_zone, locales, default_locale)
         VALUES ($1, $2, $3, 'İkinci', 'TRY', 'Europe/Istanbul', '{tr}', 'tr')`,
        [t, randomUUID(), ids.brands],
      ),
    ).toEqual(refused('branches_live_parent'));
    expect(await archive(t, 'branches', ids.branches)).toBeNull();
    expect(await restore(t, 'branches', ids.branches)).toEqual(refused('branches_live_parent'));
    // Top down, everything comes back.
    expect(await restore(t, 'brands', ids.brands)).toBeNull();
    expect(await restore(t, 'branches', ids.branches)).toBeNull();
    expect(await restore(t, 'service_points', point.id)).toBeNull();
    // Writing the same area again is no move.
    expect(
      await run(t, 'UPDATE service_points SET area_id = area_id WHERE id = $1', [point.id]),
    ).toBeNull();
  });
});

describe('branch of a brand', () => {
  it('cannot change, even for the owner', async () => {
    const { t, ids } = await tenant('m');
    const brand = randomUUID();
    expect(
      await run(t, "INSERT INTO brands (tenant_id, id, name) VALUES ($1, $2, 'Diğer')", [t, brand]),
    ).toBeNull();
    expect(
      await run(t, 'UPDATE branches SET brand_id = $2 WHERE id = $1', [ids.branches, brand]),
    ).toEqual(refused('branches_brand_fixed'));
    expect(
      await run(t, 'UPDATE branches SET brand_id = brand_id WHERE id = $1', [ids.branches]),
    ).toBeNull();
  });
});

describe('a visit being opened and an archive at the same moment', () => {
  /** Resolves once `pid` waits for a lock, without sleeping on the wall clock. */
  const waiting = async (pid: number) => {
    for (let i = 0; i < 100; i++) {
      const { rows } = await owner.query(
        "SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'",
        [pid],
      );
      if (rows.length) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
  };
  const failure = (error: { code?: string; constraint?: string }) => ({
    code: error.code,
    constraint: error.constraint,
  });

  it.each(LEVELS)('cannot both succeed when %s is archived', async (level) => {
    const { t, ids, point } = await tenant('r' + LEVELS.indexOf(level));
    const [first, second] = [await connect(db.owner), await connect(db.owner)];
    const begin = async (client: pg.Client) => {
      await client.query('BEGIN');
      await client.query("SELECT set_config('qr.tenant', $1, true)", [t]);
    };
    const blocked = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
      .pid;
    const archiving = `UPDATE ${level} SET archived_at = now() WHERE id = $1`;
    try {
      // The archive first: the opening waits, then finds the chain archived.
      await begin(first);
      await first.query(archiving, [ids[level]]);
      await begin(second);
      const opening = openVisit(second, t, point.id).then(() => null, failure);
      expect(await waiting(blocked)).toBe(true);
      await first.query('COMMIT');
      expect(await opening).toEqual(refused('visits_live_point'));
      await second.query('ROLLBACK');
      expect(await restore(t, level, ids[level])).toBeNull();

      // The opening first: the archive waits, then sees the visit.
      await begin(first);
      await openVisit(first, t, point.id);
      await begin(second);
      const archived = second.query(archiving, [ids[level]]).then(() => null, failure);
      expect(await waiting(blocked)).toBe(true);
      await first.query('COMMIT');
      expect(await archived).toEqual(refused(level + '_open_visit'));
      await second.query('ROLLBACK');
    } finally {
      await first.end();
      await second.end();
    }
    // Exactly one open visit, and the node is live.
    const { rows } = await withTenant(owner, t, () =>
      owner.query(
        `SELECT (SELECT count(*)::int FROM visits WHERE closed_at IS NULL) AS open,
                (SELECT archived_at FROM ${level} WHERE id = $1) AS archived_at`,
        [ids[level]],
      ),
    );
    expect(rows).toEqual([{ open: 1, archived_at: null }]);
  });

  it('serialises restoring a point with archiving its area', async () => {
    const { t, ids, point } = await tenant('s');
    expect(await archive(t, 'service_points', point.id)).toBeNull();
    const [first, second] = [await connect(db.owner), await connect(db.owner)];
    const begin = async (client: pg.Client) => {
      await client.query('BEGIN');
      await client.query("SELECT set_config('qr.tenant', $1, true)", [t]);
    };
    const blocked = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
      .pid;
    try {
      await begin(first);
      await first.query('UPDATE areas SET archived_at = now() WHERE id = $1', [ids.areas]);
      await begin(second);
      const restoring = second
        .query('UPDATE service_points SET archived_at = NULL WHERE id = $1', [point.id])
        .then(() => null, failure);
      expect(await waiting(blocked)).toBe(true);
      await first.query('COMMIT');
      expect(await restoring).toEqual(refused('service_points_live_parent'));
      await second.query('ROLLBACK');
      expect(await restore(t, 'areas', ids.areas)).toBeNull();

      await begin(first);
      await first.query('UPDATE service_points SET archived_at = NULL WHERE id = $1', [point.id]);
      await begin(second);
      const archiving = second
        .query('UPDATE areas SET archived_at = now() WHERE id = $1', [ids.areas])
        .then(() => null, failure);
      // The restore holds the area: the archive waits, then succeeds. Archiving a parent leaves
      // its live children as they are; only a child becoming live needs a live parent.
      expect(await waiting(blocked)).toBe(true);
      await first.query('COMMIT');
      expect(await archiving).toBeNull();
      await second.query('COMMIT');
    } finally {
      await first.end();
      await second.end();
    }
  });
});

describe('structure limits', () => {
  /** The definition of the CHECK constraint `name` of `table`. */
  const check = async (table: string, name: string) => {
    const { rows } = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conrelid = $1::regclass AND conname = $2`,
      [table, name],
    );
    return rows[0]?.def ?? '';
  };

  it('match STRUCTURE_LIMITS, THEME_PATTERN and TIME_ZONE_PATTERN in @qr/domain', async () => {
    const max = STRUCTURE_LIMITS.maxNameLength;
    for (const table of ['brands', 'branches', 'areas'])
      expect(await check(table, table + '_name_check')).toContain(`char_length(name) <= ${max}`);
    expect(await check('brands', 'brands_theme_check')).toContain(`'${THEME_PATTERN.source}'`);
    const zone = await check('branches', 'branches_time_zone_check');
    expect(zone).toContain(`char_length(time_zone) <= ${STRUCTURE_LIMITS.maxTimeZoneLength}`);
    // The SQL pattern uses a plain group and an unescaped slash; otherwise the two are equal.
    expect(zone).toContain(
      `'${TIME_ZONE_PATTERN.source.replaceAll('(?:', '(').replaceAll('\\/', '/')}'`,
    );
    const { rows } = await owner.query<{ def: string }>(
      "SELECT pg_get_functiondef('is_locale_list(text[])'::regprocedure) AS def",
    );
    expect(rows[0]!.def).toContain(`BETWEEN 1 AND ${STRUCTURE_LIMITS.maxLocales}`);
  });

  it('refuse a name, time zone or locale list one past the limit', async () => {
    const { t, ids } = await tenant('n');
    const set = (table: string, column: string, value: unknown, id: string) =>
      run(t, `UPDATE ${table} SET ${column} = $2 WHERE id = $1`, [id, value]);
    const max = STRUCTURE_LIMITS.maxNameLength;
    for (const [table, id] of [
      ['brands', ids.brands],
      ['branches', ids.branches],
      ['areas', ids.areas],
    ] as const) {
      expect(await set(table, 'name', 'ş'.repeat(max), id)).toBeNull();
      expect(await set(table, 'name', 'ş'.repeat(max + 1), id)).toMatchObject({ code: '23514' });
    }
    const zone = 'A/' + 'b'.repeat(STRUCTURE_LIMITS.maxTimeZoneLength - 2);
    expect(TIME_ZONE_PATTERN.test(zone)).toBe(true);
    expect(await set('branches', 'time_zone', zone, ids.branches)).toBeNull();
    expect(await set('branches', 'time_zone', zone + 'c', ids.branches)).toMatchObject({
      code: '23514',
    });
    const locales = (n: number) =>
      Array.from({ length: n }, (_, i) => 'a' + String.fromCharCode(97 + i));
    expect(
      await set(
        'branches',
        'locales',
        ['tr', ...locales(STRUCTURE_LIMITS.maxLocales - 1)],
        ids.branches,
      ),
    ).toBeNull();
    expect(
      await set(
        'branches',
        'locales',
        ['tr', ...locales(STRUCTURE_LIMITS.maxLocales)],
        ids.branches,
      ),
    ).toMatchObject({ code: '23514' });
    for (const theme of ['luwi-dark', '0', 'a'.repeat(32), '-a', 'A', 'a'.repeat(33), 'a_b'])
      expect({ theme, ok: (await set('brands', 'theme', theme, ids.brands)) === null }).toEqual({
        theme,
        ok: THEME_PATTERN.test(theme),
      });
  });
});
