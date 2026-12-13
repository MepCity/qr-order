import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { catalog } from '@qr/catalog';
import pg from 'pg';
const owner = new URL(process.env.QR_TEST_OWNER);
const runtime = new URL(process.env.QR_DEMO_DATABASE);
if (
  owner.hostname !== '127.0.0.1' ||
  owner.pathname !== '/qr_demo' ||
  runtime.host !== owner.host ||
  !/^[a-f0-9]{48}$/.test(runtime.password) ||
  process.env.QR_MODE !== 'local'
)
  throw Error('Temporary local database required');
const db = new pg.Client({ connectionString: owner.href });
await db.connect();
try {
  await db.query(
    "CREATE ROLE qr_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '" + runtime.password + "'",
  );
  await db.query(await readFile(new URL('./sql/001_init.sql', import.meta.url), 'utf8'));
  await db.query('BEGIN');
  for (const alt of [false, true]) {
    const tenant = randomUUID();
    await db.query("INSERT INTO venues VALUES ($1,$2,'TRY')", [
      tenant,
      alt ? 'Örnek Kahve' : 'Luwi Ataşehir',
    ]);
    const items = alt
      ? [{ ...catalog.items.find((x) => x.id === 'iced-latte'), priceMinor: 9000 }]
      : catalog.items;
    const cats = catalog.categories.filter((cat) => items.some((i) => i.categoryId === cat.id));
    for (const [pos, cat] of cats.entries())
      await db.query('INSERT INTO categories VALUES($1,$2,$3,$4,$5)', [
        tenant,
        cat.id,
        pos,
        cat.name,
        cat.nameEn,
      ]);
    for (const item of items)
      await db.query(
        'INSERT INTO products (tenant_id,id,category_id,name,name_en,price_minor) VALUES($1,$2,$3,$4,$5,$6)',
        [tenant, item.id, item.categoryId, item.name, item.nameEn, item.priceMinor],
      );
    const points = alt
      ? [['diger-1', 'Masa 1', 'CAFE', ['ONLINE']]]
      : [
          ['salon-12', 'Salon • Masa 12', 'CAFE', ['PAY_LATER']],
          ['oda-204', 'Oda 204', 'ROOM', ['ONLINE', 'ROOM_CHARGE']],
          ['bahce-7', 'Bahçe • Masa 7', 'CAFE', ['ONLINE']],
        ];
    for (const [code, label, channel, methods] of points) {
      const id = randomUUID();
      await db.query('INSERT INTO points VALUES($1,$2,$3,$4,$5,$6,$6,1)', [
        tenant,
        id,
        code,
        label,
        channel,
        methods,
      ]);
      await db.query('INSERT INTO visits(tenant_id,id,point_id) VALUES($1,$2,$3)', [
        tenant,
        randomUUID(),
        id,
      ]);
    }
  }
  await db.query('COMMIT');
} finally {
  await db.end();
}
