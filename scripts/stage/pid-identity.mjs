import { execFileSync } from 'node:child_process';

/** The command line of a process, or '' when it does not exist (or ps fails). No shell. */
export function psCommand(pid) {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return '';
  }
}

/**
 * True only if `pid` is a live `stage.mjs up` process. A pid that merely exists (recycled after a
 * reboot, or owned by another user) does not count. Any error means false.
 */
export function isStageUp(pid, ps = psCommand) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const command = String(ps(pid) ?? '').trim();
    return command.includes('stage.mjs') && /\sup(\s|$)/.test(command);
  } catch {
    return false;
  }
}
