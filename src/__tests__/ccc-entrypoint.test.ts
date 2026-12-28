// Bash-level test for scripts/ccc-entrypoint.sh.
//
// We drive the script through spawnSync against a per-test PATH that
// contains mock `iptables`, `id`, and `setpriv` shims. Each shim logs its
// invocation to a state file we can assert on, and reads its desired exit
// code from env vars the test sets — no real binaries are invoked.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import { once } from 'events';
import { createServer, type AddressInfo } from 'net';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, chmodSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

const ENTRYPOINT = resolve(__dirname, '../../scripts/ccc-entrypoint.sh');
// This executes the Linux container entrypoint and POSIX executable fixtures.
// Windows host orchestration contracts are exercised without a host shell elsewhere.
const canRunContainerBash = process.platform !== 'win32' && existsSync('/bin/bash');

interface Fixture {
    dir: string;
    bin: string;
    stateFile: string;
    cleanup: () => void;
}

function makeFixture(): Fixture {
    const dir = mkdtempSync(join(tmpdir(), 'ccc-entrypoint-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const stateFile = join(dir, 'state.txt');
    writeFileSync(stateFile, '');

    // The container uses Bash 5's EPOCHREALTIME. macOS Bash 3 reaches the
    // GNU-date fallback, so provide that clock leaf inside the owned PATH.
    writeFileSync(join(bin, 'date'), `#!${process.execPath}\nif (process.argv[2] !== '+%s%3N') process.exit(1);\nconsole.log(Date.now());\n`);
    chmodSync(join(bin, 'date'), 0o755);

    // Mock iptables — exit codes come from env. -C (check) returns
    // MOCK_CHECK_EXIT (default 1, meaning "rule not present"); -A (add)
    // returns the n-th entry of MOCK_ADD_EXITS (space-separated).
    writeFileSync(
        join(bin, 'iptables'),
        `#!/bin/bash
echo "iptables $*" >> "$MOCK_STATE"
is_check=false
for a in "$@"; do [ "$a" = "-C" ] && is_check=true && break; done
if [ "$is_check" = true ]; then exit "\${MOCK_CHECK_EXIT:-1}"; fi
add_count=$(grep -c -- ' -A ' "$MOCK_STATE" || true)
read -ra exits <<< "$MOCK_ADD_EXITS"
idx=$(( add_count - 1 ))
if [ "$idx" -ge "\${#exits[@]}" ]; then idx=$(( \${#exits[@]} - 1 )); fi
exit "\${exits[$idx]:-0}"
`,
    );
    chmodSync(join(bin, 'iptables'), 0o755);

    // Mock id — succeeds for ccc-proxy lookup unless MOCK_ID_FAIL=1.
    writeFileSync(
        join(bin, 'id'),
        `#!/bin/bash
if [ "\${MOCK_ID_FAIL:-0}" = "1" ]; then exit 1; fi
if [ "$1" = "-u" ] && [ "$2" = "ccc-proxy" ]; then echo 999; exit 0; fi
exit 1
`,
    );
    chmodSync(join(bin, 'id'), 0o755);

    // Mock sudo — strips -n / -u <user> flags and execs the rest. The real
    // sudo is what we'd use in-container; tests skip the privilege transition
    // because the container's iptables/daemon are stand-ins anyway.
    writeFileSync(
        join(bin, 'sudo'),
        `#!/bin/bash
while [ $# -gt 0 ]; do
    case "$1" in
        -n) shift;;
        -u) shift 2;;
        --) shift; break;;
        *) break;;
    esac
done
exec "$@"
`,
    );
    chmodSync(join(bin, 'sudo'), 0o755);

    // Dummy proxy daemon — exits immediately, just so the script has
    // something to fork.
    writeFileSync(join(bin, 'fake-proxy'), `#!/bin/bash\nexit 0\n`);
    chmodSync(join(bin, 'fake-proxy'), 0o755);

    // Mock git — logs every invocation to MOCK_STATE so tests can assert on
    // exactly which `git config --global ...` calls the entrypoint made.
    writeFileSync(
        join(bin, 'git'),
        `#!/bin/bash
echo "git $*" >> "$MOCK_STATE"
exit 0
`,
    );
    chmodSync(join(bin, 'git'), 0o755);

    return {
        dir,
        bin,
        stateFile,
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
    };
}

function runEntrypoint(
    fx: Fixture,
    env: Record<string, string>,
    args: string[] = ['echo', 'CMD_RAN'],
) {
    const result = spawnSync(
        '/bin/bash',
        [ENTRYPOINT, ...args],
        {
            env: {
                PATH: `${fx.bin}:/usr/bin:/bin`,
                MOCK_STATE: fx.stateFile,
                CCC_PROXY_DAEMON: join(fx.bin, 'fake-proxy'),
                CCC_IPTABLES_INITIAL_BACKOFF_MS: '1',
                // Tests run on a real host where port 19999 may or may not be
                // taken. Pin the listening check to a known answer per case.
                CCC_TEST_PROXY_LISTENING: 'force-absent',
                // Pin gitconfig staging/target into the fixture so tests are
                // hermetic. By default the staging file is absent (setup_host_gitconfig
                // no-ops); tests that exercise the copy path create the file.
                CCC_HOST_GITCONFIG_STAGE: join(fx.dir, 'staged-gitconfig'),
                CCC_GITCONFIG_TARGET: join(fx.dir, 'home-gitconfig'),
                ...env,
            },
            encoding: 'utf-8',
            timeout: 10_000,
        },
    );
    if (result.error) throw result.error;
    return result;
}

describe.skipIf(!canRunContainerBash)('ccc-entrypoint.sh', () => {
    let fx: Fixture;

    it('detects only the exact Linux loopback listener without opening a connection', () => {
        const probe = readFileSync(ENTRYPOINT, 'utf8').match(/^is_proxy_listening\(\) \{[^]*?^\}/m)?.[0];
        expect(probe).toContain('/proc/net/tcp');
        expect(probe).not.toContain('/dev/tcp');
        const bash = probe!.replace('/proc/net/tcp', '-') + '\nPROXY_PORT=19999; is_proxy_listening';
        const check = (input: string) => spawnSync('/bin/bash', ['-c', bash], {
            env: { PATH: '/usr/bin:/bin' }, input,
        }).status;
        const noise = [
            '0: 0100007F:4E1F 00000000:0000 06',
            '1: 0100007F:4E20 00000000:0000 0A',
            '2: 0200007F:4E1F 00000000:0000 0A',
        ].join('\n');
        expect(check(noise)).toBe(1);
        expect(check(noise + '\n3: 0100007F:4E1F 00000000:0000 0A\n')).toBe(0);
    });

    beforeEach(() => {
        fx = makeFixture();
    });

    afterEach(() => {
        fx.cleanup();
    });

    it('skips iptables setup when CCC_PROXY_ENABLED is unset and execs the command', () => {
        const result = runEntrypoint(fx, {});

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('CMD_RAN');
        expect(result.stderr).toContain('skipping proxy setup');
        // No iptables calls.
        expect(readFileSync(fx.stateFile, 'utf-8')).not.toContain('iptables ');
    });

    it('adds iptables rule on first try and execs the command', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '1', // rule absent
            MOCK_ADD_EXITS: '0',
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('CMD_RAN');
        const state = readFileSync(fx.stateFile, 'utf-8');
        expect(state).toContain(' -A ');
        expect(state).toContain('REDIRECT');
        expect(result.stderr).toContain('iptables NAT rule added (attempt 1)');
    });

    it('skips add when rule is already present (idempotent restart)', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '0', // rule already present
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('CMD_RAN');
        const state = readFileSync(fx.stateFile, 'utf-8');
        expect(state).toContain(' -C ');
        expect(state).not.toContain(' -A '); // no add attempted
        expect(result.stderr).toContain('iptables NAT rule already present');
    });

    it('retries on lock-busy (exit 4) and succeeds on a later attempt', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '1',
            MOCK_ADD_EXITS: '4 4 0', // fail twice, then succeed
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('CMD_RAN');
        const state = readFileSync(fx.stateFile, 'utf-8');
        const addCount = (state.match(/ -A /g) ?? []).length;
        expect(addCount).toBe(3);
        expect(result.stderr).toContain('attempt 1 failed (exit 4)');
        expect(result.stderr).toContain('attempt 2 failed (exit 4)');
        expect(result.stderr).toContain('iptables NAT rule added (attempt 3)');
    });

    it('exits non-zero (container start fails) when iptables exhausts retries', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '1',
            MOCK_ADD_EXITS: '4 4 4',
        });

        expect(result.status).toBe(1);
        expect(result.stdout).not.toContain('CMD_RAN');
        expect(result.stderr).toContain('iptables setup failed after 3 attempts');
    });

    it('exits non-zero when ccc-proxy user is missing', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_ID_FAIL: '1',
        });

        expect(result.status).toBe(1);
        expect(result.stdout).not.toContain('CMD_RAN');
        expect(result.stderr).toMatch(/user missing/);
    });

    it('always emits a one-line summary when proxy setup uses the legacy clock', () => {
        const legacyClock = join(fx.dir, 'legacy-clock.sh');
        writeFileSync(legacyClock, 'unset EPOCHREALTIME\n');
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '1',
            MOCK_ADD_EXITS: '0',
            BASH_ENV: legacyClock,
        });

        expect(result.status).toBe(0);
        // Per-phase timing is gated on CCC_DEBUG_TIMING and stays quiet here.
        expect(result.stderr).not.toMatch(/\[timing\]/);
        // Summary is always shown so a regressing hang is immediately visible.
        expect(result.stderr).toMatch(/proxy setup complete in (\d+ms|\d+\.\d+s)/);
    });

    it('emits per-phase timing only when CCC_DEBUG_TIMING=1', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            CCC_DEBUG_TIMING: '1',
            MOCK_CHECK_EXIT: '1',
            MOCK_ADD_EXITS: '0',
        });

        expect(result.status).toBe(0);
        expect(result.stderr).toMatch(/\[timing\] iptables_setup=/);
        expect(result.stderr).toMatch(/\[timing\] proxy_daemon=/);
    });

    it('starts no daemon while another container already holds the proxy port', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '0', // iptables rule already present too
            CCC_TEST_PROXY_LISTENING: '1', // simulate another container's daemon
        });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('CMD_RAN');
        expect(result.stderr).toMatch(/proxy already listening.*taking over when it ends/i);
        // No sudo invocation of the daemon — the fake-proxy was not exec'd.
        const state = readFileSync(fx.stateFile, 'utf-8');
        expect(state).not.toContain('fake-proxy');
    });

    it('does fork the daemon when no one is listening yet (first container)', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            MOCK_CHECK_EXIT: '1',
            MOCK_ADD_EXITS: '0',
            CCC_TEST_PROXY_LISTENING: 'force-absent',
        });

        expect(result.status).toBe(0);
        expect(result.stderr).toContain('ccc-proxy daemon started');
        expect(result.stderr).not.toMatch(/already listening/);
    });

    it.skipIf(process.platform !== 'linux')('takes the proxy over when the container that ran it ends, for as long as its own command runs', async () => {
        // The first container of a shared network.
        const owner = createServer();
        owner.listen(0, '127.0.0.1');
        await once(owner, 'listening');
        const port = (owner.address() as AddressInfo).port;
        // Ends at once, as after EADDRINUSE. The next look starts it again.
        writeFileSync(join(fx.bin, 'fake-proxy'), '#!/bin/bash\necho proxy-started >> "$MOCK_STATE"\n');
        const starts = () => readFileSync(fx.stateFile, 'utf-8').split('proxy-started').length - 1;
        const child = spawn('/bin/bash', [ENTRYPOINT, '/bin/sh', '-c', 'echo CMD_RAN; exec sleep 60'], {
            env: {
                PATH: `${fx.bin}:/usr/bin:/bin`, MOCK_STATE: fx.stateFile, MOCK_CHECK_EXIT: '0',
                CCC_PROXY_ENABLED: '1', CCC_PROXY_PORT: String(port), CCC_PROXY_DAEMON: join(fx.bin, 'fake-proxy'),
                CCC_PROXY_WATCH_SEC: '0.1', CCC_HOST_GITCONFIG_STAGE: join(fx.dir, 'none'),
            },
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        try {
            // The command does not wait for the port.
            expect(String((await once(child.stdout, 'data'))[0])).toBe('CMD_RAN\n');
            await new Promise(done => setTimeout(done, 500));
            expect(starts()).toBe(0);
            await new Promise(done => owner.close(done));
            await vi.waitFor(() => expect(starts()).toBeGreaterThan(1), 5000);
            // The entrypoint became the command, so a signal reaches it, and nothing holds its output open.
            const ended = once(child, 'close');
            child.kill('SIGTERM');
            expect((await ended)[1]).toBe('SIGTERM');
            await new Promise(done => setTimeout(done, 500));
            const last = starts();
            await new Promise(done => setTimeout(done, 500));
            expect(starts()).toBe(last);
        } finally {
            owner.close();
            child.kill('SIGKILL');
        }
    });

    it('copies staged host gitconfig into HOME and re-applies safe.directory baseline', () => {
        const stage = join(fx.dir, 'staged-gitconfig');
        const target = join(fx.dir, 'home-gitconfig');
        writeFileSync(stage, '[user]\n\tname = Foo\n\temail = foo@bar.com\n');

        const result = runEntrypoint(fx, {
            CCC_HOST_GITCONFIG_STAGE: stage,
            CCC_GITCONFIG_TARGET: target,
        });

        expect(result.status).toBe(0);
        // Target now contains the staged content verbatim.
        expect(readFileSync(target, 'utf-8')).toContain('foo@bar.com');
        // safe.directory='*' baseline re-applied AFTER copy via git config.
        const state = readFileSync(fx.stateFile, 'utf-8');
        expect(state).toContain("git config --global --add safe.directory *");
        expect(result.stderr).toMatch(/host gitconfig copied/i);
    });

    it('no-ops the gitconfig phase when the staged file is absent', () => {
        const result = runEntrypoint(fx, {});

        expect(result.status).toBe(0);
        // No copy, no git invocation in the gitconfig phase.
        const state = readFileSync(fx.stateFile, 'utf-8');
        expect(state).not.toContain('git config --global --add safe.directory');
        expect(result.stderr).toMatch(/no host gitconfig staged/i);
        // Target was not created either.
        expect(existsSync(join(fx.dir, 'home-gitconfig'))).toBe(false);
    });

    it('invokes safe.directory re-application exactly once per startup', () => {
        const stage = join(fx.dir, 'staged-gitconfig');
        writeFileSync(stage, '[user]\n\tname = Foo\n');

        const result = runEntrypoint(fx, {
            CCC_HOST_GITCONFIG_STAGE: stage,
            CCC_GITCONFIG_TARGET: join(fx.dir, 'home-gitconfig'),
        });

        expect(result.status).toBe(0);
        const state = readFileSync(fx.stateFile, 'utf-8');
        const safeDirCalls = (state.match(/git config --global --add safe\.directory \*/g) ?? []).length;
        expect(safeDirCalls).toBe(1);
    });

    it('runs the gitconfig phase even when CCC_PROXY_ENABLED is unset', () => {
        // The gitconfig fix matters on every platform, not just the ones that
        // need the proxy. Confirm it runs in the default (proxy-disabled) path.
        const stage = join(fx.dir, 'staged-gitconfig');
        writeFileSync(stage, '[user]\n\tname = Foo\n');

        const result = runEntrypoint(fx, {
            CCC_HOST_GITCONFIG_STAGE: stage,
            CCC_GITCONFIG_TARGET: join(fx.dir, 'home-gitconfig'),
            // CCC_PROXY_ENABLED intentionally unset
        });

        expect(result.status).toBe(0);
        expect(result.stderr).toMatch(/host gitconfig copied/i);
        expect(result.stderr).toContain('skipping proxy setup');
    });

    it('every log line carries the [ccc-entrypoint] prefix for grep', () => {
        const result = runEntrypoint(fx, {
            CCC_PROXY_ENABLED: '1',
            CCC_DEBUG_TIMING: '1',
            MOCK_CHECK_EXIT: '1',
            MOCK_ADD_EXITS: '0',
        });

        const ourLines = result.stderr
            .split('\n')
            .filter((l) => l.trim().length > 0)
            // The mock daemon doesn't emit anything, but defensive filtering
            // here keeps the assertion stable if future scripts append output.
            .filter((l) => !l.startsWith('+ ') && !l.startsWith('CMD_RAN'));
        expect(ourLines.length).toBeGreaterThan(0);
        for (const line of ourLines) {
            expect(line.startsWith('[ccc-entrypoint]')).toBe(true);
        }
    });

});
