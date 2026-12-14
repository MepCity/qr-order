import { describe, expect, it } from 'vitest';
import { adminCall, createOwner, loginStaff, useAdminApi } from './admin-support.js';
import { fixture } from './support.js';

const { api, su } = useAdminApi();

/**
 * A guest order references option choices (line_selections) and a menu item its section through
 * foreign keys; inserting one takes FOR KEY SHARE on the referenced rows until the order commits.
 * Admin writes that only change non-key columns must not conflict with that lock (FOR NO KEY
 * UPDATE, not FOR UPDATE). Lock compatibility is symmetric: a reorder that is not blocked by a
 * held KEY SHARE does not block a guest order while it is itself open either.
 */
describe('admin locks against the guest ordering path', () => {
  it('reorders choices and sections while an order holds FOR KEY SHARE on them', async () => {
    const fx = await fixture(api);
    const boss = await createOwner(api, fx.tenant);
    const { token } = await loginStaff(api, boss);
    const call = (method: string, path: string, body?: unknown) =>
      adminCall(api, method, path, { cookie: token, body });
    expect(
      (await call('POST', 'option-groups', { id: 'boy', name: { tr: 'Boy' }, min: 0, max: 1 }))
        .status,
    ).toBe(201);
    for (const id of ['kucuk', 'buyuk'])
      expect(
        (
          await call('POST', 'option-groups/boy/choices', {
            id,
            name: { tr: id },
            priceDeltaMinor: 0,
          })
        ).status,
      ).toBe(201);
    const menu = await call('POST', 'menus', { name: 'Kilit' });
    for (const id of ['ilk', 'son'])
      expect(
        (await call('POST', `menus/${menu.data.id}/sections`, { id, name: { tr: id } })).status,
      ).toBe(201);

    await su.query('BEGIN');
    try {
      // What the foreign key checks of an open guest order hold.
      await su.query(
        "SELECT 1 FROM option_choices WHERE tenant_id = $1 AND group_id = 'boy' FOR KEY SHARE",
        [fx.tenant],
      );
      await su.query(
        'SELECT 1 FROM menu_sections WHERE tenant_id = $1 AND menu_id = $2 FOR KEY SHARE',
        [fx.tenant, menu.data.id],
      );
      const started = Date.now();
      const choices = await call('PUT', 'option-groups/boy/choices/order', {
        choiceIds: ['kucuk', 'buyuk'],
      });
      const sections = await call('PUT', `menus/${menu.data.id}/sections/order`, {
        sectionIds: ['son', 'ilk'],
      });
      expect([choices.status, sections.status]).toEqual([200, 200]);
      // Not even a wait: well under the pool's 2 s lock timeout.
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      await su.query('ROLLBACK');
    }
  });
});
