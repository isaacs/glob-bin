import { spawn, type SpawnOptions } from 'child_process'
import { readFileSync } from 'fs'
import { sep } from 'path'
import {
  assert,
  beforeEach,
  cleanup,
  env,
  mockImport,
  spyOn,
  stub,
  test,
  testdir,
} from 'ubqtest'
import { fileURLToPath } from 'url'
import type { foregroundChild } from 'foreground-child'
const { version: cliVersion } = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../package.json', import.meta.url)),
    'utf8',
  ),
)

const {
  default: { version: libVersion },
} = await import('glob/package.json', { with: { type: 'json' } })

const bin = fileURLToPath(new URL('../src/bin.mts', import.meta.url))

const foregroundChildCalls: [string, string[]][] = []
let mockForegroundChildAwaiting: undefined | Promise<void> = undefined
let resolveMockForegroundChildAwaiting: undefined | (() => void) =
  undefined
const expectForegroundChild = () =>
  new Promise<void>(res => (resolveMockForegroundChildAwaiting = res))
const mockForegroundChild = {
  foregroundChild: (async (
    cmd: string,
    args: string[],
    options?: SpawnOptions,
  ) => {
    resolveMockForegroundChildAwaiting?.()
    resolveMockForegroundChildAwaiting = undefined
    mockForegroundChildAwaiting = undefined
    if (options !== undefined) {
      throw new Error('should not pass in spawn opts')
    }
    foregroundChildCalls.push([cmd, args.map(a => a.replace(/\\/g, '/'))])
  }) as unknown as typeof foregroundChild,
}
beforeEach(() => (foregroundChildCalls.length = 0))

const chdir = (dir: string) => {
  const cwd = process.cwd()
  process.chdir(dir)
  cleanup(() => process.chdir(cwd))
}

const clean = (res: Result): Result => ({
  ...res,
  stdout: res.stdout
    .split(cliVersion)
    .join('{CLIVERSION}')
    .split(libVersion)
    .join('{LIBVERSION}'),
})

interface Result {
  args: string[]
  options: SpawnOptions
  stdout: string
  stderr: string
  code: number | null
  signal: NodeJS.Signals | null
}

const run = async (args: string[], options = {}) => {
  const proc = spawn(
    process.execPath,
    ['--enable-source-maps', bin, ...args],
    options,
  )
  const out: Buffer[] = []
  const err: Buffer[] = []
  proc.stdout.on('data', c => out.push(c))
  proc.stderr.on('data', c => err.push(c))
  const outend = new Promise(res => proc.stdout.on('end', res))
  const errend = new Promise(res => proc.stdout.on('end', res))
  return new Promise<Result>(res => {
    proc.on('close', async (code, signal) => {
      await Promise.all([outend, errend])
      res({
        args,
        options,
        stdout: Buffer.concat(out).toString(),
        stderr: Buffer.concat(err).toString(),
        code,
        signal,
      })
    })
  })
}

test('usage', async () => {
  assert.snapshot(clean(await run(['-h'])), '-h shows usage')
  const res = await run([])
  assert.equal(res.code, 1, 'exit with code 1 when no args')
  assert.contains(res.stderr, 'No patterns provided')
  assert.match(res.stderr, /-h --help +Show this usage information$/m)
  const badp = await run(['--platform=glorb'])
  assert.equal(badp.code, 1, 'exit with code 1 on bad platform arg')
  assert.contains(
    badp.stderr,
    'Invalid value provided for --platform: "glorb"\n',
  )
})

test('version', async () => {
  assert.snapshot(clean(await run(['-V'])), '-V shows version')
  assert.snapshot(
    clean(await run(['--version'])),
    '--version shows version',
  )
})

// On a known Unix shell, the command with spaces exercises the "safely
// add cmd args to shell cmd" path. Windows has no known shell, and cannot
// spawn a command with spaces, so it gets the same command with -g args.
test('finds matches for a pattern', async () => {
  const cwd = testdir({
    a: {
      'x.y': '',
      'x.a': '',
      b: {
        'z.y': '',
        'z.a': '',
      },
    },
  })
  const res = await run(['**/*.y'], { cwd })
  assert.contains(res.stdout, `a${sep}x.y\n`)
  assert.contains(res.stdout, `a${sep}b${sep}z.y\n`)

  const expr = 'process.argv.map(s=>s.toUpperCase())'
  const cmdArgs =
    process.platform === 'win32'
      ? ['-c', 'node', '-g-p', '-g', expr]
      : ['-c', `node -p "${expr}"`]
  const cmd = await run(['**/*.y', ...cmdArgs], { cwd })
  assert.contains(
    cmd.stdout,
    `'a${sep.replace(/\\/g, '\\\\')}x.y'`.toUpperCase(),
  )
  assert.contains(
    cmd.stdout,
    `'a${sep.replace(/\\/g, '\\\\')}b${sep.replace(
      /\\/g,
      '\\\\',
    )}z.y'`.toUpperCase(),
  )
})

test('append positional args safely to shell in bash', async () => {
  const cwd = testdir({
    a: {
      'x.y': '',
      'x.a': '',
      b: {
        'z.y': '',
        'z.a': '',
      },
    },
  })
  env({ SHELL: '/usr/local/bin/bash' })
  const p = expectForegroundChild()
  chdir(cwd)
  const c = `node -p "process.argv.map(s=>s.toUpperCase())"`
  stub(process, 'argv', [process.execPath, 'glob', '**/*.y', '-c', c])

  await mockImport(
    () => import('../src/bin.mjs'),
    [[() => import('foreground-child'), mockForegroundChild]],
  )
  await p
  assert.deepEqual(foregroundChildCalls, [
    [
      '/usr/local/bin/bash',
      [
        '-c',
        'node -p "process.argv.map(s=>s.toUpperCase())" "$@"',
        '/usr/local/bin/bash',
        'a/x.y',
        'a/b/z.y',
      ],
    ],
  ])
})

test('append positional args safely to shell in fish', async () => {
  const cwd = testdir({
    a: {
      'x.y': '',
      'x.a': '',
      b: {
        'z.y': '',
        'z.a': '',
      },
    },
  })
  env({ SHELL: '/usr/local/bin/fish' })
  const p = expectForegroundChild()
  chdir(cwd)
  const c = `node -p "process.argv.map(s=>s.toUpperCase())"`
  stub(process, 'argv', [process.execPath, 'glob', '**/*.y', '-c', c])

  await mockImport(
    () => import('../src/bin.mjs'),
    [[() => import('foreground-child'), mockForegroundChild]],
  )
  await p
  assert.deepEqual(foregroundChildCalls, [
    [
      '/usr/local/bin/fish',
      [
        '-c',
        'node -p "process.argv.map(s=>s.toUpperCase())" "$argv"',
        'a/x.y',
        'a/b/z.y',
      ],
    ],
  ])
})

test('UNSAFE positional args with --shell', async () => {
  const cwd = testdir({
    a: {
      'x.y': '',
      'x.a': '',
      b: {
        'z.y': '',
        'z.a': '',
      },
    },
  })
  env({ SHELL: '/some/unknown/thing' })

  const p = expectForegroundChild()
  chdir(cwd)
  const c = `node -p "process.argv.map(s=>s.toUpperCase())"`
  stub(process, 'argv', [
    process.execPath,
    'glob',
    '--shell',
    '**/*.y',
    '-c',
    c,
  ])
  const emitWarning = spyOn(process, 'emitWarning', () => {})

  await mockImport(
    () => import('../src/bin.mjs'),
    [[() => import('foreground-child'), mockForegroundChild]],
  )
  await p
  assert.deepEqual(foregroundChildCalls, [[c, ['a/x.y', 'a/b/z.y']]])
  assert.deepEqual(
    emitWarning.calls.map(c => c.args),
    [
      [
        'The --shell option is not supported on this system. To pass ' +
          'positional arguments to the subprocess, use -g/--cmd-arg instead.',
        'UnsupportedWarning',
        'GLOB_SHELL',
      ],
    ],
  )
})

test('safe positional args with --cmd-arg/-g', async () => {
  const cwd = testdir({
    a: {
      'x.y': '',
      'x.a': '',
      b: {
        'z.y': '',
        'z.a': '',
      },
    },
  })
  env({ SHELL: '/some/unknown/thing' })

  const p = expectForegroundChild()
  chdir(cwd)
  const c = 'node'
  stub(process, 'argv', [
    process.execPath,
    'glob',
    '**/*.y',
    '-c',
    c,
    '-g-p',
    '--cmd-arg',
    'process.argv.map(s=>s.toUpperCase())',
  ])
  const emitWarning = spyOn(process, 'emitWarning', () => {})

  await mockImport(
    () => import('../src/bin.mjs'),
    [[() => import('foreground-child'), mockForegroundChild]],
  )
  await p
  assert.deepEqual(foregroundChildCalls, [
    [
      c,
      ['-p', 'process.argv.map(s=>s.toUpperCase())', 'a/x.y', 'a/b/z.y'],
    ],
  ])
  assert.deepEqual(
    emitWarning.calls.map(c => c.args),
    [],
  )
})

test('prioritizes exact match if exists, unless --all', async () => {
  const cwd = testdir({
    routes: {
      '[id].tsx': '',
      'i.tsx': '',
      'd.tsx': '',
    },
  })
  const res = await run(['routes/[id].tsx'], { cwd })
  assert.equal(res.stdout, `routes${sep}[id].tsx\n`)

  const all = await run(['routes/[id].tsx', '--all'], { cwd })
  assert.contains(all.stdout, `routes${sep}i.tsx\n`)
  assert.contains(all.stdout, `routes${sep}d.tsx\n`)
})

test('uses default pattern if none provided', async () => {
  const cwd = testdir({
    a: {
      'x.y': '',
      'x.a': '',
      b: {
        'z.y': '',
        'z.a': '',
      },
    },
  })

  const def = await run(['-p', '**/*.y'], { cwd })
  assert.contains(def.stdout, `a${sep}x.y\n`)
  assert.contains(def.stdout, `a${sep}b${sep}z.y\n`)

  const exp = await run(['-p', '**/*.y', '**/*.a'], { cwd })
  assert.contains(exp.stdout, `a${sep}x.a\n`)
  assert.contains(exp.stdout, `a${sep}b${sep}z.a\n`)
})
