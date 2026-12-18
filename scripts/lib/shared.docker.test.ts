// @vitest-environment node

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  execSync: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFileSync: mocks.execFileSync,
  execSync: mocks.execSync,
  spawn: mocks.spawn,
}));

vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('os')>()),
  platform: () => 'linux',
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    // No /.dockerenv or /etc/ssl/certs, so the run takes the plain host path.
    existsSync: (p: string) =>
      p === '/.dockerenv' || p === '/etc/ssl/certs'
        ? false
        : actual.existsSync(p),
    createWriteStream: () => ({}),
  };
});

const {PROJECT_ROOT, startWithDocker} = await import('./shared');

const HOSTILE_ARGS = [
  '--local-storage',
  '/tmp/dir with space/$(touch /tmp/pwned)',
  'db;rm -rf ~.sqlite3',
];

function dockerCalls(subcommand: string): unknown[][] {
  return mocks.execFileSync.mock.calls.filter(
    ([cmd, argv]) =>
      cmd === 'docker' && Array.isArray(argv) && argv[0] === subcommand,
  );
}

describe('startWithDocker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.execFileSync.mockImplementation((cmd: string, argv: string[]) => {
      // `docker inspect` failing means the old container is gone.
      if (cmd === 'docker' && argv[0] === 'inspect') {
        throw new Error('No such container');
      }
      return cmd === 'which' ? '' : Buffer.alloc(0);
    });
    mocks.spawn.mockReturnValue({stdout: null, stderr: null});
  });

  it('passes the container name and backend args to docker as separate argv entries', () => {
    const name = 'convex-local-backend-3210-runner.ci';

    startWithDocker('/bin/backend', HOSTILE_ARGS, name, '/tmp/backend.log');

    expect(dockerCalls('rm')).toEqual([
      ['docker', ['rm', '-f', name], expect.anything()],
    ]);
    expect(dockerCalls('create')).toEqual([
      [
        'docker',
        [
          'create',
          '--name',
          name,
          '--network',
          'host',
          '--user',
          expect.stringMatching(/^\d+:\d+$/),
          '-v',
          `${PROJECT_ROOT}/.convex-local:/workspace`,
          '--tmpfs',
          '/data:rw,exec,size=1g',
          '-w',
          '/data',
          'ubuntu:24.04',
          '/opt/convex-local-backend',
          ...HOSTILE_ARGS,
        ],
        expect.anything(),
      ],
    ]);
    // The only shell command left is the fixed cleanup run, which carries
    // neither the container name nor the backend args.
    for (const [command] of mocks.execSync.mock.calls) {
      expect(command).not.toContain(name);
      for (const arg of HOSTILE_ARGS) expect(command).not.toContain(arg);
    }
  });

  it('rejects an unsafe container name before running docker', () => {
    expect(() =>
      startWithDocker('/bin/backend', [], 'x; id', '/tmp/backend.log'),
    ).toThrow(/Invalid Docker container name/);
    expect(mocks.execFileSync).not.toHaveBeenCalled();
    expect(mocks.execSync).not.toHaveBeenCalled();
  });
});
