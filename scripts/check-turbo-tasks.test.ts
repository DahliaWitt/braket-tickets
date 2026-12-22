import {describe, expect, it} from 'vitest';

import {findTasksWithoutScripts, parseDryRunOutput} from './check-turbo-tasks';

function dryRun(
  tasks: {taskId: string; task: string; command: string}[],
): unknown {
  return {tasks};
}

describe('findTasksWithoutScripts', () => {
  it('reports requested tasks whose package has no script', () => {
    expect(
      findTasksWithoutScripts(
        dryRun([
          {
            taskId: 'frontend#typecheck',
            task: 'typecheck',
            command: 'tsc --noEmit',
          },
          {
            taskId: 'frontend#check:realtime',
            task: 'check:realtime',
            command: '<NONEXISTENT>',
          },
          {
            taskId: '//#lint:other',
            task: 'lint:other',
            command: '<NONEXISTENT>',
          },
        ]),
      ),
    ).toEqual(['//#lint:other', 'frontend#check:realtime']);
  });

  it('ignores the hash-only sources and transit tasks', () => {
    expect(
      findTasksWithoutScripts(
        dryRun([
          {
            taskId: 'backend#transit',
            task: 'transit',
            command: '<NONEXISTENT>',
          },
          {
            taskId: 'frontend#sources',
            task: 'sources',
            command: '<NONEXISTENT>',
          },
        ]),
      ),
    ).toEqual([]);
  });

  it('rejects output without a tasks array', () => {
    expect(() => findTasksWithoutScripts({})).toThrow(/no tasks array/);
    expect(() => findTasksWithoutScripts(null)).toThrow(/not an object/);
  });
});

describe('parseDryRunOutput', () => {
  it('skips log lines before the JSON document', () => {
    expect(parseDryRunOutput('turbo 2.11.16\n\n{"tasks": []}\n')).toEqual({
      tasks: [],
    });
  });

  it('fails when no JSON was printed', () => {
    expect(() => parseDryRunOutput('turbo 2.11.16\n')).toThrow(/no JSON/);
  });
});
