import { parseArgs } from 'node:util';
import {
  destroyCommand,
  iyzicoCommand,
  launchdCommand,
  linksCommand,
  statusCommand,
} from './stage/commands.mjs';
import { PORT_FLAGS } from './stage/config.mjs';
import { initCommand } from './stage/init.mjs';
import { stageDir } from './stage/state.mjs';
import { upCommand } from './stage/up.mjs';

// The long-running test install ("stage"): docs/deneme-ortami.md. A TEST environment in local
// mode, not production. Never prints a secret.

const USAGE = `Usage: pnpm stage <command>
  init --web-origin https://H --panel-origin https://H:8443 --hook-origin https://H:10000
       [--owner-email E] [--rate-limit-factor N] [--iyzico-reporting on|off]
       [--container-name N] [--volume-name N] [--<api|web|panel|hook|web-next|panel-next|postgres>-port P]
  init --resume          finish an init that stopped half-way
  up                     run and supervise everything (what launchd runs)
  status                 container, processes and health; exits 1 if anything is down
  links                  the QR links of the sample data and the panel URL
  iyzico on|off          the payments.iyzicoEnabled platform switch
  launchd --print        the launchd agent for this checkout, on stdout
  destroy --yes-delete-data   remove container, volume and state for good
State directory: QR_STAGE_DIR or .local/stage`;

const options = {
  resume: { type: 'boolean' },
  print: { type: 'boolean' },
  'yes-delete-data': { type: 'boolean' },
  'web-origin': { type: 'string' },
  'panel-origin': { type: 'string' },
  'hook-origin': { type: 'string' },
  'owner-email': { type: 'string' },
  'rate-limit-factor': { type: 'string' },
  'iyzico-reporting': { type: 'string' },
  'container-name': { type: 'string' },
  'volume-name': { type: 'string' },
  ...Object.fromEntries(Object.values(PORT_FLAGS).map((flag) => [flag, { type: 'string' }])),
  help: { type: 'boolean', short: 'h' },
};

async function main() {
  let parsed;
  try {
    parsed = parseArgs({ options, allowPositionals: true, strict: true });
  } catch (error) {
    console.error(error.message + '\n\n' + USAGE);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  const dir = stageDir();
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 2;
  }
  const extra = (allowed) => {
    if (rest.length > allowed) throw new Error('Unexpected arguments: ' + rest.join(' '));
  };
  switch (command) {
    case 'init':
      extra(0);
      await initCommand(dir, values);
      return 0;
    case 'up':
      extra(0);
      await upCommand(dir);
      return 0;
    case 'status':
      extra(0);
      return (await statusCommand(dir)) ? 0 : 1;
    case 'links':
      extra(0);
      linksCommand(dir);
      return 0;
    case 'iyzico':
      extra(1);
      iyzicoCommand(dir, rest[0]);
      return 0;
    case 'launchd':
      extra(0);
      launchdCommand(dir, values.print);
      return 0;
    case 'destroy':
      extra(0);
      await destroyCommand(dir, values['yes-delete-data'] === true);
      return 0;
    default:
      console.error('Unknown command ' + command + '\n\n' + USAGE);
      return 2;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  // Messages only (they never carry a value from state.json); no stack with paths and env.
  console.error('stage: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
}
