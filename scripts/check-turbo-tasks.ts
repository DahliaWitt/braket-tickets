// Fails when a Turborepo task that validate.sh asks for has no package
// script. `turbo run` treats a task declared in turbo.json but missing from
// package.json as a no-op and exits 0, so a renamed or deleted script would
// silently drop that check from validation.
//
// Usage: tsx scripts/check-turbo-tasks.ts <task>...
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

// Hash-only tasks in turbo.json. They have no script on purpose.
const HASH_ONLY_TASKS = new Set(['sources', 'transit']);

const NONEXISTENT_COMMAND = '<NONEXISTENT>';

interface DryRunTask {
  taskId: string;
  task: string;
  command: string;
}

function isDryRunTask(value: unknown): value is DryRunTask {
  if (value === null || typeof value !== 'object') return false;
  const task = value as Record<string, unknown>;
  return (
    typeof task['taskId'] === 'string' &&
    typeof task['task'] === 'string' &&
    typeof task['command'] === 'string'
  );
}

/** Returns the ids of requested tasks that would run no command. */
export function findTasksWithoutScripts(dryRun: unknown): string[] {
  if (dryRun === null || typeof dryRun !== 'object') {
    throw new Error('turbo --dry=json output is not an object');
  }
  const tasks = (dryRun as Record<string, unknown>)['tasks'];
  if (!Array.isArray(tasks)) {
    throw new Error('turbo --dry=json output has no tasks array');
  }

  return tasks
    .filter(isDryRunTask)
    .filter(
      (task) =>
        task.command === NONEXISTENT_COMMAND && !HASH_ONLY_TASKS.has(task.task),
    )
    .map((task) => task.taskId)
    .sort();
}

/** Parses `turbo run --dry=json` stdout, which can start with log lines. */
export function parseDryRunOutput(stdout: string): unknown {
  const start = stdout.indexOf('{');
  if (start === -1) {
    throw new Error('turbo --dry=json printed no JSON');
  }
  return JSON.parse(stdout.slice(start));
}

function main(): void {
  const tasks = process.argv.slice(2);
  if (tasks.length === 0) {
    process.stderr.write('Usage: tsx scripts/check-turbo-tasks.ts <task>...\n');
    process.exit(1);
  }

  const stdout = execFileSync(
    'pnpm',
    ['exec', 'turbo', 'run', ...tasks, '--dry=json'],
    {
      encoding: 'utf8',
      // The dry run lists every input file hash; the full validate set is
      // several MB.
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const missing = findTasksWithoutScripts(parseDryRunOutput(stdout));

  if (missing.length > 0) {
    process.stderr.write(
      `These Turborepo tasks have no package script, so they would not run:\n${missing
        .map((id) => `  ${id}`)
        .join(
          '\n',
        )}\nAdd the script to the package's package.json, or remove the task from scripts/validate.sh.\n`,
    );
    process.exit(1);
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
