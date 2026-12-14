import { randomUUID } from 'node:crypto';
import { MENU_LIMITS, OPTION_LIMITS, STRUCTURE_LIMITS } from '@qr/domain';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, writeTenant, type TenantDefinition } from '../../src/index.js';
import { connect, migrateScratch, scratchDatabase, type Scratch } from './support.js';

/**
 * Menu invariants kept by the database (0003_menu.sql): live parents, option limits, no set menu
 * containing itself, no archived bound menu, bounded texts and the product name search index.
 */
const definition = (name: string): TenantDefinition => ({
  name,
  capabilities: ['PAY_LATER'],
  settings: { payment: { methods: ['PAY_LATER'] } },
  products: [
    { id: 'tea', name: { tr: 'Çay' }, taxRateBp: 1000, station: 'BAR', optionGroups: ['seker'] },
    { id: 'kola', name: { tr: 'Kola' }, taxRateBp: 1000, station: 'BAR' },
    { id: 'menu', name: { tr: 'Menü' }, taxRateBp: 1000, station: 'KITCHEN' },
  ],
  optionGroups: [
    {
      id: 'seker',
      name: { tr: 'Şeker' },
      min: 0,
      max: 1,
      choices: [{ id: 'az', name: { tr: 'Az' } }],
    },
    {
      id: 'icecek',
      name: { tr: 'İçecek' },
      min: 1,
      max: 1,
      choices: [{ id: 'kola', name: { tr: 'Kola' }, productId: 'kola' }],
    },
  ],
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
const failure = (error: unknown): Failure => {
  const { code, constraint } = error as { code?: string; constraint?: string };
  return { code, constraint };
};
const refused = (constraint: string) => ({ code: '23514', constraint });

/** Runs one statement as the owner in `tenant`'s context: null, or its code and constraint. */
async function run(tenant: string, sql: string, params: unknown[] = []): Promise<Failure> {
  try {
    await withTenant(owner, tenant, () => owner.query(sql, params));
    return null;
  } catch (error) {
    return failure(error);
  }
}

async function tenant(name: string) {
  const written = await writeTenant(owner, definition(name));
  const point = written.points[name + '-1']!;
  return { t: written.tenantId, menu: written.menus.main!, point };
}

const addMenu = async (t: string) => {
  const id = randomUUID();
  expect(
    await run(t, "INSERT INTO menus (tenant_id, id, name) VALUES ($1, $2, 'X')", [t, id]),
  ).toBeNull();
  return id;
};
const addGroup = (t: string, id: string, max = 1) =>
  run(
    t,
    `INSERT INTO option_groups (tenant_id, id, name, min_select, max_select) VALUES ($1, $2, '{"tr":"G"}', 0, $3)`,
    [t, id, max],
  );
const addChoice = (t: string, group: string, id: string, product: string | null = null) =>
  run(
    t,
    `INSERT INTO option_choices (tenant_id, group_id, id, name, position, product_id)
     VALUES ($1, $2, $3, '{"tr":"C"}', 0, $4)`,
    [t, group, id, product],
  );
const link = (t: string, product: string, group: string) =>
  run(
    t,
    'INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, $2, $3, 0)',
    [t, product, group],
  );
const setArchived = (
  t: string,
  table: string,
  where: string,
  archived: boolean,
  params: unknown[],
) =>
  run(t, `UPDATE ${table} SET archived_at = ${archived ? 'now()' : 'NULL'} WHERE ${where}`, params);

describe('bounds', () => {
  /** The definition of `name` (a constraint of `table`, or a function when table is null). */
  const definitionOf = async (table: string | null, name: string) => {
    const { rows } = await owner.query<{ def: string }>(
      table === null
        ? 'SELECT pg_get_functiondef($2::regprocedure) AS def WHERE $1::text IS NULL'
        : `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
           WHERE conrelid = $1::regclass AND conname = $2`,
      [table, name],
    );
    return rows[0]?.def ?? '';
  };

  it('match MENU_LIMITS, STRUCTURE_LIMITS and OPTION_LIMITS in @qr/domain', async () => {
    expect(MENU_LIMITS.maxLocales).toBe(STRUCTURE_LIMITS.maxLocales);
    const within = await definitionOf(null, 'is_localized_text_within(jsonb, integer)');
    expect(within).toContain(`count(*) <= ${MENU_LIMITS.maxLocales}`);
    const name = `is_localized_text_within(name, ${MENU_LIMITS.maxNameLength})`;
    for (const table of ['products', 'menu_sections', 'option_groups', 'option_choices'])
      expect(await definitionOf(table, table + '_name_check')).toContain(name);
    expect(await definitionOf('products', 'products_description_check')).toContain(
      `is_localized_text_within(description, ${MENU_LIMITS.maxDescriptionLength})`,
    );
    expect(await definitionOf('menus', 'menus_name_check')).toContain(
      `char_length(name) <= ${MENU_LIMITS.maxNameLength}`,
    );
    expect(await definitionOf('service_points', 'service_points_label_check')).toContain(
      `is_localized_text_within(label, ${STRUCTURE_LIMITS.maxNameLength})`,
    );
    const { maxGroupsPerProduct, maxChoicesPerGroup, maxSelectionsPerLine } = OPTION_LIMITS;
    expect(await definitionOf(null, 'option_choices_guard()')).toContain(
      `>= ${maxChoicesPerGroup}`,
    );
    const links = await definitionOf(null, 'product_option_groups_guard()');
    expect(links).toContain(`>= ${maxGroupsPerProduct}`);
    expect(links).toContain(`> ${maxSelectionsPerLine}`);
    expect(await definitionOf(null, 'option_groups_selections_guard()')).toContain(
      `> ${maxSelectionsPerLine}`,
    );
  });

  it('refuse a name, description, label or language list one past the limit', async () => {
    const { t, menu, point } = await tenant('b');
    const text = (length: number, locales = 1) =>
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: locales }, (_, i) => [
            i === 0 ? 'tr' : 'a' + String.fromCharCode(97 + i),
            'ş'.repeat(length),
          ]),
        ),
      );
    const { maxNameLength, maxDescriptionLength, maxLocales } = MENU_LIMITS;
    const cases = [
      ['products', 'name', "id = 'tea'", maxNameLength],
      ['products', 'description', "id = 'tea'", maxDescriptionLength],
      ['menu_sections', 'name', "id = 'icecek'", maxNameLength],
      ['option_groups', 'name', "id = 'seker'", maxNameLength],
      ['option_choices', 'name', "id = 'az'", maxNameLength],
      ['service_points', 'label', `id = '${point.id}'`, STRUCTURE_LIMITS.maxNameLength],
    ] as const;
    for (const [table, column, where, max] of cases) {
      const set = (value: string) =>
        run(t, `UPDATE ${table} SET ${column} = $1 WHERE ${where}`, [value]);
      expect({ table, column, ok: await set(text(max)) }).toEqual({ table, column, ok: null });
      expect({ table, column, ok: await set(text(max + 1)) }).toEqual({
        table,
        column,
        ok: { code: '23514', constraint: `${table}_${column}_check` },
      });
      expect(await set(text(1, maxLocales))).toBeNull();
      expect(await set(text(1, maxLocales + 1))).toMatchObject({ code: '23514' });
    }
    const rename = (value: string) =>
      run(t, 'UPDATE menus SET name = $1 WHERE id = $2', [value, menu]);
    expect(await rename('ş'.repeat(maxNameLength))).toBeNull();
    expect(await rename('ş'.repeat(maxNameLength + 1))).toEqual(refused('menus_name_check'));
  });
});

describe('live parents', () => {
  it('refuse a section, item, choice, link, override or binding becoming live under an archived parent', async () => {
    const { t, menu, point } = await tenant('l');
    // Sections: created or restored in an archived menu.
    const other = await addMenu(t);
    expect(
      await run(
        t,
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name) VALUES ($1, $2, 'a', 0, '{"tr":"A"}')`,
        [t, other],
      ),
    ).toBeNull();
    expect(
      await setArchived(t, 'menu_sections', "id = 'a' AND menu_id = $1", true, [other]),
    ).toBeNull();
    expect(await setArchived(t, 'menus', 'id = $1', true, [other])).toBeNull();
    expect(
      await run(
        t,
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name) VALUES ($1, $2, 'b', 0, '{"tr":"B"}')`,
        [t, other],
      ),
    ).toEqual(refused('menu_sections_live_parent'));
    expect(
      await setArchived(t, 'menu_sections', "id = 'a' AND menu_id = $1", false, [other]),
    ).toEqual(refused('menu_sections_live_parent'));
    // An archived section may still be created in an archived menu (nothing becomes live).
    expect(
      await run(
        t,
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name, archived_at) VALUES ($1, $2, 'c', 0, '{"tr":"C"}', now())`,
        [t, other],
      ),
    ).toBeNull();

    // Items: archived menu, archived section, archived product; restore and moves too.
    const item = (product: string, section: string, menuId = menu) =>
      run(
        t,
        'INSERT INTO menu_items (tenant_id, menu_id, product_id, section_id, position, price_minor) VALUES ($1, $2, $3, $4, 0, 100)',
        [t, menuId, product, section],
      );
    expect(await item('kola', 'c', other)).toEqual(refused('menu_items_live_parent'));
    expect(
      await run(
        t,
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name, archived_at) VALUES ($1, $2, 'eski', 1, '{"tr":"E"}', now())`,
        [t, menu],
      ),
    ).toBeNull();
    expect(await item('kola', 'eski')).toEqual(refused('menu_items_live_parent'));
    expect(await setArchived(t, 'products', "id = 'kola'", true, [])).toBeNull();
    expect(await item('kola', 'icecek')).toEqual(refused('menu_items_live_parent'));
    expect(await setArchived(t, 'products', "id = 'kola'", false, [])).toBeNull();
    expect(await item('kola', 'icecek')).toBeNull();
    expect(
      await run(t, "UPDATE menu_items SET section_id = 'eski' WHERE product_id = 'kola'"),
    ).toEqual(refused('menu_items_live_parent'));
    expect(await setArchived(t, 'menu_items', "product_id = 'kola'", true, [])).toBeNull();
    expect(await setArchived(t, 'products', "id = 'kola'", true, [])).toBeNull();
    expect(await setArchived(t, 'menu_items', "product_id = 'kola'", false, [])).toEqual(
      refused('menu_items_live_parent'),
    );
    expect(await setArchived(t, 'products', "id = 'kola'", false, [])).toBeNull();
    expect(await setArchived(t, 'menu_items', "product_id = 'kola'", false, [])).toBeNull();
    // A live item whose product was archived since can still move: only becoming live needs it.
    expect(
      await run(
        t,
        `INSERT INTO menu_sections (tenant_id, menu_id, id, position, name) VALUES ($1, $2, 'yeni', 2, '{"tr":"Y"}')`,
        [t, menu],
      ),
    ).toBeNull();
    expect(await setArchived(t, 'products', "id = 'kola'", true, [])).toBeNull();
    expect(
      await run(t, "UPDATE menu_items SET section_id = 'yeni' WHERE product_id = 'kola'"),
    ).toBeNull();
    expect(await setArchived(t, 'products', "id = 'kola'", false, [])).toBeNull();

    // Choices: archived group, archived component product.
    expect(await setArchived(t, 'option_groups', "id = 'seker'", true, [])).toBeNull();
    expect(await addChoice(t, 'seker', 'cok')).toEqual(refused('option_choices_live_parent'));
    expect(await setArchived(t, 'option_choices', "id = 'az'", true, [])).toBeNull();
    expect(await setArchived(t, 'option_choices', "id = 'az'", false, [])).toEqual(
      refused('option_choices_live_parent'),
    );
    // Links: archived group or product.
    expect(await link(t, 'kola', 'seker')).toEqual(refused('product_option_groups_live_parent'));
    expect(await setArchived(t, 'option_groups', "id = 'seker'", false, [])).toBeNull();
    expect(await setArchived(t, 'option_choices', "id = 'az'", false, [])).toBeNull();
    expect(await setArchived(t, 'products', "id = 'menu'", true, [])).toBeNull();
    expect(await link(t, 'menu', 'seker')).toEqual(refused('product_option_groups_live_parent'));
    expect(await addChoice(t, 'seker', 'menulu', 'menu')).toEqual(
      refused('option_choices_live_product'),
    );
    expect(await run(t, "UPDATE option_choices SET product_id = 'menu' WHERE id = 'az'")).toEqual(
      refused('option_choices_live_product'),
    );
    expect(await setArchived(t, 'products', "id = 'menu'", false, [])).toBeNull();

    // Overrides: archived menu or choice, on insert and on update.
    const override = (menuId: string) =>
      run(
        t,
        "INSERT INTO menu_choice_overrides (tenant_id, menu_id, group_id, choice_id, available) VALUES ($1, $2, 'seker', 'az', false)",
        [t, menuId],
      );
    expect(await override(other)).toEqual(refused('menu_choice_overrides_live_parent'));
    expect(await override(menu)).toBeNull();
    expect(await setArchived(t, 'option_choices', "id = 'az'", true, [])).toBeNull();
    expect(await run(t, 'UPDATE menu_choice_overrides SET available = true')).toEqual(
      refused('menu_choice_overrides_live_parent'),
    );
    expect(await run(t, 'DELETE FROM menu_choice_overrides')).toBeNull();
    expect(await setArchived(t, 'option_choices', "id = 'az'", false, [])).toBeNull();

    // Bindings: archived menu, archived node or ancestor.
    const bind = (scope: string, id: string, menuId: string) =>
      run(
        t,
        'INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id) VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, scope_type, scope_id) DO UPDATE SET menu_id = EXCLUDED.menu_id',
        [t, scope, id, menuId],
      );
    expect(await bind('POINT', point.id, other)).toEqual(refused('menu_bindings_live_menu'));
    expect(await bind('BRANCH', point.branchId, other)).toEqual(refused('menu_bindings_live_menu'));
    await run(
      t,
      'UPDATE visits SET closed_at = greatest(now(), last_activity_at) WHERE closed_at IS NULL',
    );
    expect(await setArchived(t, 'areas', 'id = $1', true, [point.areaId])).toBeNull();
    expect(await bind('AREA', point.areaId!, menu)).toEqual(refused('menu_bindings_live_node'));
    expect(await bind('POINT', point.id, menu)).toEqual(refused('menu_bindings_live_node'));
    expect(await setArchived(t, 'areas', 'id = $1', false, [point.areaId])).toBeNull();
    expect(await bind('POINT', point.id, menu)).toBeNull();
    expect(await bind('AREA', point.areaId!, menu)).toBeNull();
  });

  it('refuse archiving a bound menu, and allow it once unbound', async () => {
    const { t, menu, point } = await tenant('m');
    expect(await setArchived(t, 'menus', 'id = $1', true, [menu])).toEqual(refused('menus_bound'));
    const other = await addMenu(t);
    expect(
      await run(
        t,
        "INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id) VALUES ($1, 'POINT', $2, $3)",
        [t, point.id, other],
      ),
    ).toBeNull();
    expect(await setArchived(t, 'menus', 'id = $1', true, [other])).toEqual(refused('menus_bound'));
    expect(
      await run(t, "UPDATE menu_bindings SET menu_id = $1 WHERE scope_type = 'POINT'", [menu]),
    ).toBeNull();
    expect(await setArchived(t, 'menus', 'id = $1', true, [other])).toBeNull();
  });
});

describe('option limits', () => {
  it('cap links per product, live choices per group and selections per line', async () => {
    const { t } = await tenant('o');
    // tea offers seker (max 1): nine more groups fit, the eleventh does not.
    for (let i = 0; i < 10; i++) expect(await addGroup(t, 'g' + i)).toBeNull();
    for (let i = 0; i < 9; i++) expect(await link(t, 'tea', 'g' + i)).toBeNull();
    expect(await link(t, 'tea', 'g9')).toEqual(refused('product_option_groups_limit'));
    // An archived group's link still counts: a link is not archived.
    expect(await setArchived(t, 'option_groups', "id = 'g0'", true, [])).toBeNull();
    expect(await link(t, 'tea', 'g9')).toEqual(refused('product_option_groups_limit'));

    // Selections: kola offers groups whose max_select add up to 20 at most.
    expect(await addGroup(t, 'on', 10)).toBeNull();
    expect(await addGroup(t, 'dokuz', 9)).toBeNull();
    expect(await addGroup(t, 'iki', 2)).toBeNull();
    expect(await link(t, 'kola', 'on')).toBeNull();
    expect(await link(t, 'kola', 'dokuz')).toBeNull();
    expect(await link(t, 'kola', 'iki')).toEqual(refused('product_option_groups_selections'));
    expect(await link(t, 'kola', 'g9')).toBeNull();
    expect(await run(t, "UPDATE option_groups SET max_select = 2 WHERE id = 'g9'")).toEqual(
      refused('option_groups_selections'),
    );
    expect(await run(t, "UPDATE option_groups SET max_select = 8 WHERE id = 'dokuz'")).toBeNull();
    expect(await run(t, "UPDATE option_groups SET max_select = 2 WHERE id = 'g9'")).toBeNull();

    // Choices: 30 live ones per group; archived ones do not count, restoring one does.
    for (let i = 1; i < OPTION_LIMITS.maxChoicesPerGroup; i++)
      expect(await addChoice(t, 'seker', 'c' + i)).toBeNull();
    expect(await addChoice(t, 'seker', 'fazla')).toEqual(refused('option_choices_limit'));
    expect(await setArchived(t, 'option_choices', "id = 'c1'", true, [])).toBeNull();
    expect(await addChoice(t, 'seker', 'fazla')).toBeNull();
    expect(await setArchived(t, 'option_choices', "id = 'c1'", false, [])).toEqual(
      refused('option_choices_limit'),
    );
    expect(
      await run(
        t,
        `INSERT INTO option_choices (tenant_id, group_id, id, name, position, archived_at) VALUES ($1, 'seker', 'arsiv', '{"tr":"A"}', 0, now())`,
        [t],
      ),
    ).toBeNull();
  });

  it('refuse a set menu containing itself, from either side', async () => {
    const { t } = await tenant('s');
    // icecek's choice contains kola: kola may not offer icecek.
    expect(await link(t, 'kola', 'icecek')).toEqual(
      refused('product_option_groups_self_reference'),
    );
    expect(await link(t, 'menu', 'icecek')).toBeNull();
    // menu offers icecek: no choice of icecek may contain menu, by insert or by update.
    expect(await addChoice(t, 'icecek', 'kendi', 'menu')).toEqual(
      refused('option_choices_self_reference'),
    );
    expect(await run(t, "UPDATE option_choices SET product_id = 'menu' WHERE id = 'kola'")).toEqual(
      refused('option_choices_self_reference'),
    );
    // An archived choice is no obstacle; restoring it is checked again.
    expect(
      await setArchived(t, 'option_choices', "group_id = 'icecek' AND id = 'kola'", true, []),
    ).toBeNull();
    expect(await link(t, 'kola', 'icecek')).toBeNull();
    expect(
      await setArchived(t, 'option_choices', "group_id = 'icecek' AND id = 'kola'", false, []),
    ).toEqual(refused('option_choices_self_reference'));
    // Depth one only: tea's group may contain menu, which offers icecek containing kola.
    expect(await addChoice(t, 'seker', 'menulu', 'menu')).toBeNull();
  });

  it('are kept under READ COMMITTED only', async () => {
    const { t } = await tenant('i');
    for (const sql of [
      "INSERT INTO option_choices (tenant_id, group_id, id, name, position) VALUES ($1, 'seker', 'rr', '{\"tr\":\"R\"}', 0)",
      "INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'kola', 'seker', 0)",
    ]) {
      await owner.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      try {
        await owner.query("SELECT set_config('qr.tenant', $1, true)", [t]);
        await expect(owner.query(sql, [t])).rejects.toMatchObject({
          code: '23514',
          constraint: expect.stringMatching(/_read_committed$/),
        });
      } finally {
        await owner.query('ROLLBACK');
      }
    }
  });
});

describe('races', () => {
  /** Two owner connections in `t`'s context; the second one's pid, to see it wait. */
  async function pair(t: string) {
    const [first, second] = [await connect(db.owner), await connect(db.owner)];
    const pid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
      .pid;
    const begin = async (client: pg.Client) => {
      await client.query('BEGIN');
      await client.query("SELECT set_config('qr.tenant', $1, true)", [t]);
    };
    const waiting = async () => {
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
    const end = async () => {
      await first.end();
      await second.end();
    };
    return { first, second, begin, waiting, end };
  }

  /** Runs `firstSql` in a held transaction, then `secondSql` that must wait; the second's outcome. */
  async function race(t: string, firstSql: string, secondSql: string, params: unknown[] = []) {
    const { first, second, begin, waiting, end } = await pair(t);
    try {
      await begin(first);
      await first.query(firstSql, params);
      await begin(second);
      const outcome = second.query(secondSql, params).then(() => null, failure);
      expect(await waiting()).toBe(true);
      await first.query('COMMIT');
      const result = await outcome;
      await second.query(result === null ? 'COMMIT' : 'ROLLBACK');
      return result;
    } finally {
      await end();
    }
  }

  it('let exactly one of two links fill the last slot of a product', async () => {
    const { t } = await tenant('ra');
    for (let i = 0; i < 10; i++) expect(await addGroup(t, 'g' + i)).toBeNull();
    for (let i = 0; i < 8; i++) expect(await link(t, 'tea', 'g' + i)).toBeNull();
    const insert = (group: string) =>
      `INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'tea', '${group}', 0)`;
    expect(await race(t, insert('g8'), insert('g9'), [t])).toEqual(
      refused('product_option_groups_limit'),
    );
    const { rows } = await withTenant(owner, t, () =>
      owner.query("SELECT count(*)::int AS n FROM product_option_groups WHERE product_id = 'tea'"),
    );
    expect(rows[0].n).toBe(OPTION_LIMITS.maxGroupsPerProduct);
  });

  it('let exactly one of two choices fill the last place of a group', async () => {
    const { t } = await tenant('rb');
    for (let i = 1; i < OPTION_LIMITS.maxChoicesPerGroup - 1; i++)
      expect(await addChoice(t, 'seker', 'c' + i)).toBeNull();
    const insert = (id: string) =>
      `INSERT INTO option_choices (tenant_id, group_id, id, name, position) VALUES ($1, 'seker', '${id}', '{"tr":"C"}', 0)`;
    expect(await race(t, insert('x'), insert('y'), [t])).toEqual(refused('option_choices_limit'));
  });

  it('let a raised max_select and a new link not both exceed the line limit', async () => {
    const { t } = await tenant('rc');
    expect(await addGroup(t, 'on', 10)).toBeNull();
    expect(await addGroup(t, 'bes', 5)).toBeNull();
    expect(await link(t, 'kola', 'on')).toBeNull();
    // kola: on (10). The link adds bes (5) = 15; the raise makes on 16: 21 together.
    expect(
      await race(
        t,
        "INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'kola', 'bes', 1)",
        "UPDATE option_groups SET max_select = 16 WHERE id = 'on' AND tenant_id = $1",
        [t],
      ),
    ).toEqual(refused('option_groups_selections'));
  });

  it('let a link and a choice not form a set menu containing itself', async () => {
    const { t } = await tenant('rd');
    expect(
      await race(
        t,
        "INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'menu', 'icecek', 0)",
        "INSERT INTO option_choices (tenant_id, group_id, id, name, position, product_id) VALUES ($1, 'icecek', 'kendi', '{\"tr\":\"K\"}', 1, 'menu')",
        [t],
      ),
    ).toEqual(refused('option_choices_self_reference'));
    expect(
      await race(
        t,
        "INSERT INTO option_choices (tenant_id, group_id, id, name, position, product_id) VALUES ($1, 'seker', 'kendi', '{\"tr\":\"K\"}', 1, 'kola')",
        "INSERT INTO product_option_groups (tenant_id, product_id, group_id, position) VALUES ($1, 'kola', 'seker', 0)",
        [t],
      ),
    ).toEqual(refused('product_option_groups_self_reference'));
  });

  it('let an archive and a child becoming live not both succeed', async () => {
    const { t, menu, point } = await tenant('re');
    const other = await addMenu(t);
    // Archive first: the section waits, then finds the menu archived.
    expect(
      await race(
        t,
        'UPDATE menus SET archived_at = now() WHERE id = $1',
        'INSERT INTO menu_sections (tenant_id, menu_id, id, position, name) SELECT tenant_id, id, \'x\', 0, \'{"tr":"X"}\' FROM menus WHERE id = $1',
        [other],
      ),
    ).toEqual(refused('menu_sections_live_parent'));
    expect(await setArchived(t, 'menus', 'id = $1', false, [other])).toBeNull();
    // Binding first: the archive waits, then finds the menu bound.
    expect(
      await race(
        t,
        `INSERT INTO menu_bindings (tenant_id, scope_type, scope_id, menu_id) VALUES (current_tenant(), 'POINT', '${point.id}', $1)`,
        'UPDATE menus SET archived_at = now() WHERE id = $1',
        [other],
      ),
    ).toEqual(refused('menus_bound'));
    // Product archive first: the item waits, then finds the product archived.
    expect(
      await race(
        t,
        "UPDATE products SET archived_at = now() WHERE id = 'kola'",
        `INSERT INTO menu_items (tenant_id, menu_id, product_id, section_id, position, price_minor) VALUES (current_tenant(), '${menu}', 'kola', 'icecek', 1, 100)`,
      ),
    ).toEqual(refused('menu_items_live_parent'));
  });
});

describe('product name search', () => {
  it('stays within the tenant prefix of the primary key on a large tenant', async () => {
    const { t } = await tenant('q');
    await withTenant(owner, t, () =>
      owner.query(
        `INSERT INTO products (tenant_id, id, name, tax_rate_bp, station)
         SELECT $1, 'p' || g, jsonb_build_object('tr', 'Ürün ' || g, 'en', 'Item ' || g), 1000, 'BAR'
         FROM generate_series(1, 3000) AS g`,
        [t],
      ),
    );
    // Another large tenant: its rows are never scanned for this one.
    const other = await tenant('q2');
    await withTenant(owner, other.t, () =>
      owner.query(
        `INSERT INTO products (tenant_id, id, name, tax_rate_bp, station)
         SELECT $1, 'p' || g, '{"tr":"Kola"}', 1000, 'BAR' FROM generate_series(1, 3000) AS g`,
        [other.t],
      ),
    );
    await owner.query('ANALYZE products');
    // The filter of the admin API (products.service.ts).
    const search = `SELECT id FROM products
      WHERE EXISTS (SELECT 1 FROM jsonb_each_text(name) AS e
                    WHERE strpos(lower(e.value), lower($1)) > 0)`;
    const found = await withTenant(owner, t, async () => {
      const plan = await owner.query<{ 'QUERY PLAN': string }>(
        'EXPLAIN ' + search.replace('$1', "'kol'"),
      );
      const rows = (await owner.query<{ id: string }>(search, ['OL'])).rows.map((r) => r.id);
      const turkish = (await owner.query<{ id: string }>(search, ['ÇA'])).rows.map((r) => r.id);
      return { plan: plan.rows.map((r) => r['QUERY PLAN']).join('\n'), rows, turkish };
    });
    expect(found.plan).toContain('products_pkey');
    expect(found.plan).not.toContain('Seq Scan on products');
    expect(found.rows).toEqual(['kola']);
    expect(found.turkish).toEqual(['tea']);
    // 6000 inserts through the product triggers: slow on a small CI runner.
  }, 60_000);
});
