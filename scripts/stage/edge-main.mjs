import { builtHookHeaderAllowList, closeEdge, startHookEdge, startPageEdge } from './edges.mjs';

// One edge as a supervised process of `pnpm stage up` (scripts/stage/up.mjs). Settings come from
// the environment the supervisor builds (scripts/stage/env.mjs); nothing here prints a value.
const env = process.env;
const kind = env.QR_STAGE_EDGE;
const port = Number(env.QR_STAGE_EDGE_PORT);
const target = env.QR_STAGE_EDGE_TARGET;
if (
  !['page', 'hook'].includes(kind) ||
  !Number.isInteger(port) ||
  !target ||
  (kind === 'page' ? !env.QR_CLIENT_ADDRESS_HEADER : !env.QR_PROXY_SECRET)
) {
  console.error('edge: incomplete settings (QR_STAGE_EDGE*, QR_CLIENT_ADDRESS_HEADER or secret)');
  process.exit(2);
}
let server;
if (kind === 'page') {
  server = await startPageEdge({ port, target, header: env.QR_CLIENT_ADDRESS_HEADER ?? '' });
} else {
  const allowList = await builtHookHeaderAllowList();
  server = await startHookEdge({ port, target, secret: env.QR_PROXY_SECRET ?? '', allowList });
  console.log('hook edge forwards headers: ' + allowList.join(', '));
}
console.log(kind + ' edge listening on 127.0.0.1:' + port + ' -> ' + target);
const stop = () => closeEdge(server).then(() => process.exit(0));
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
