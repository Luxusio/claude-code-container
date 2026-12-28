import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync, execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { deviceLabContainerName } from '@ccc/device-lab/device-lab-owner.js'
import { normalizeProfile } from '../home-layout.js'
import { dockerFront } from '../../scripts/real-tests/docker-front.mjs'
import { deviceLabTestHomeEnvironment } from './helpers/device-lab-test-environment.js'

// Check Docker availability
function isDockerAvailable(): boolean {
    const result = spawnSync('docker', ['info'], { encoding: 'utf-8', timeout: 5000 })
    return result.status === 0
}

// These drive the real `ccc` CLI against a real daemon, so they need to run where that daemon
// resolves paths the same way this process does — i.e. on the Docker host.
//
// Run from inside a container and they fail rather than skip, which is how they read for a while as
// "Docker is missing" when Docker is reachable and the daemon is fine. The actual refusal comes from
// ccc's own safety check: it creates the container, verifies the bind mounts point where it asked,
// and finds "bind source changed for /home/ccc/.claude" — because the paths it passed are paths in
// THIS container and the daemon resolved them on the host. That check is doing its job; the tests
// simply cannot be satisfied from here.
//
// Demonstrated rather than reasoned, because "cannot be fixed" is the kind of claim that quietly
// turns a skip into a way of hiding a bug: write a marker into a fresh /tmp directory from inside
// this container, then `docker run -v <same path>:/probe alpine ls /probe` — the directory comes up
// EMPTY. The daemon mounted the host's path of that name, which is a different directory. There is
// no host path to pass instead that this process could know, so the verification cannot be
// satisfied, and disabling it to make the tests pass would delete the check that catches a real
// mount mismatch.
//
// Detected the way systemd conventions and Docker itself mark a container, both of which ccc already
// relies on elsewhere (`container=docker` is set into every ccc container; /.dockerenv is Docker's
// own marker).
function isInsideContainer(): boolean {
    return process.env.container === 'docker' || existsSync('/.dockerenv')
}

// Run ccc command from the project root
const CCC_PATH = join(__dirname, '../../dist/index.js')

function ensureBuilt(): void {
    if (existsSync(CCC_PATH) && process.env.CCC_E2E_SKIP_BUILD === '1') return
    execFileSync('npm', ['run', 'build'], {
        cwd: join(__dirname, '../..'),
        stdio: 'inherit',
    })
}

function runCcc(args: string[], options: { cwd?: string, timeout?: number, env?: Record<string, string> } = {}): { stdout: string, stderr: string, status: number | null } {
    const childEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
        if (v === undefined) continue
        if (k === 'VITEST' || k.startsWith('VITEST_')) continue
        childEnv[k] = v
    }
    childEnv.NODE_ENV = 'test'
    childEnv.CCC_RUNTIME = 'docker'
    if (dockerFrontDir) childEnv.PATH = dockerFrontDir + delimiter + childEnv.PATH
    Object.assign(childEnv, options.env ?? {})
    const fixtureHome = options.env?.HOME ?? options.env?.USERPROFILE ?? cccHomeDir
    if (fixtureHome) {
        Object.assign(childEnv, deviceLabTestHomeEnvironment(fixtureHome))
    }

    const result = spawnSync(process.execPath, [CCC_PATH, ...args], {
        encoding: 'utf-8',
        cwd: options.cwd ?? process.cwd(),
        timeout: options.timeout ?? 60000,
        env: childEnv,
    })
    return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        status: result.status
    }
}

// Every assertion below reads stdout, while the reason a ccc invocation failed is on stderr — so a
// failure printed the expected/received diff and nothing about the cause. Diagnosing one of these
// required reproducing the command by hand outside the suite; this makes the next one self-serving.
function cccDiagnostic(result: { stdout: string, stderr: string, status: number | null }): string {
    const stderr = result.stderr.trim()
    return [
        `ccc exited ${result.status}`,
        stderr ? `stderr:\n${stderr}` : 'stderr: (empty)',
    ].join('\n')
}

// Get test project path with unique hash
let testProjectDir: string
let cccHomeDir: string
let gitHomeDir: string
// The image of this checkout has a name of its own. `ccc` is what the user's own sessions start from.
const TEST_IMAGE = 'ccc-e2e-test'
let dockerFrontDir: string | undefined

function stopIsolatedTestBroker(): void {
    const runtimeFiles = [
        join(cccHomeDir, '.ccc', 'devices', 'broker', 'runtime.json'),
        join(gitHomeDir, '.ccc', 'devices', 'broker', 'runtime.json'),
    ]
    for (const runtimeFile of new Set(runtimeFiles)) {
        if (!existsSync(runtimeFile)) continue
        let runtime: { managedBy?: string, cwd?: string, pid?: number }
        try {
            runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'))
        } catch {
            continue
        }
        if (runtime.managedBy !== 'ccc-host' || runtime.cwd !== testProjectDir || !Number.isInteger(runtime.pid) || Number(runtime.pid) <= 0) continue
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/PID', String(runtime.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 })
        } else {
            try { process.kill(Number(runtime.pid), 'SIGTERM') } catch { /* already stopped */ }
        }
        rmSync(runtimeFile, { force: true })
    }
}

// Windows cannot start the front that keeps the image of the user out of this.
describe.skipIf(process.platform === 'win32' || !isDockerAvailable() || isInsideContainer())('E2E: Docker Integration', () => {

    beforeAll(() => {
        ensureBuilt()
        dockerFrontDir = mkdtempSync(join(tmpdir(), 'ccc-docker-'))
        writeFileSync(join(dockerFrontDir, 'image'), TEST_IMAGE)
        dockerFront(dockerFrontDir, { docker: spawnSync('which', ['docker'], { encoding: 'utf-8' }).stdout.trim(), image: join(dockerFrontDir, 'image'), builds: true })
        // Create a unique temp directory for test project
        testProjectDir = mkdtempSync(join(tmpdir(), 'ccc-test-'))
        cccHomeDir = mkdtempSync(join(tmpdir(), 'ccc-home-'))
        gitHomeDir = mkdtempSync(join(tmpdir(), 'ccc-git-home-'))
        // Create a minimal project structure
        writeFileSync(join(testProjectDir, 'package.json'), JSON.stringify({ name: 'test-project' }))
        writeFileSync(join(testProjectDir, 'mise.toml'), '[tools]\n')
        writeFileSync(join(gitHomeDir, '.gitconfig'), [
            '[user]',
            '\tname = CCC E2E User',
            '\temail = ccc-e2e@example.com',
            '',
        ].join('\n'))
    })

    afterAll(() => {
        // Cleanup: remove test containers and temp directory
        if (testProjectDir) {
            // Stop and remove any test containers
            const result = runCcc(['rm'], { cwd: testProjectDir, timeout: 30000 })
            stopIsolatedTestBroker()
            // Remove temp directory
            rmSync(testProjectDir, { recursive: true, force: true })
            rmSync(cccHomeDir, { recursive: true, force: true })
            rmSync(gitHomeDir, { recursive: true, force: true })
            spawnSync('docker', ['rmi', TEST_IMAGE], { stdio: 'ignore' })
            if (dockerFrontDir) rmSync(dockerFrontDir, { recursive: true, force: true })
        }
    })

    describe('Docker Image', () => {
        it('builds image successfully', { timeout: 300000 }, async () => {
            // Build should succeed (or image already exists)
            const result = spawnSync('docker', ['build', '-t', TEST_IMAGE, '-f', join(__dirname, '../..', 'Dockerfile'), join(__dirname, '../..')], {
                encoding: 'utf-8',
                timeout: 300000
            })
            expect(result.status).toBe(0)
        })

        it('image exists after build', () => {
            const result = spawnSync('docker', ['images', '-q', TEST_IMAGE], { encoding: 'utf-8' })
            expect(result.stdout?.trim()).not.toBe('')
        })
    })

    describe('ccc status', () => {
        it('shows image status', { timeout: 10000 }, () => {
            const result = runCcc(['status'], { cwd: testProjectDir })
            expect(result.stdout).toContain('Image:')
        })

        it('shows containers section', { timeout: 10000 }, () => {
            const result = runCcc(['status'], { cwd: testProjectDir })
            expect(result.stdout).toContain('Containers:')
        })
    })

    describe('ccc help', () => {
        it('shows help text', () => {
            const result = runCcc(['--help'], { cwd: testProjectDir })
            expect(result.stdout).toContain('ccc - Claude Code Container')
            expect(result.stdout).toContain('USAGE:')
        })
    })

    describe('Container Lifecycle', () => {
        it('creates container on command execution', { timeout: 120000 }, () => {
            // Run a simple command that creates container
            const result = runCcc(['echo', 'hello'], { cwd: testProjectDir, timeout: 120000 })
            // Container should be created (check with docker ps)
            const ps = spawnSync('docker', ['ps', '-a', '--filter', 'name=^ccc-ccc-test-', '--format', '{{.Names}}'], { encoding: 'utf-8' })
            expect(ps.stdout?.trim(), cccDiagnostic(result)).toMatch(/^ccc-ccc-test-/)
        })

        it('executes command and returns output', { timeout: 60000 }, () => {
            const result = runCcc(['echo', 'test-output'], { cwd: testProjectDir, timeout: 60000 })
            expect(result.stdout, cccDiagnostic(result)).toContain('test-output')
        })

        it('mounts host git identity into the container', { timeout: 120000 }, () => {
            // A container belongs to the home folder that made it.
            const removed = runCcc(['rm'], { cwd: testProjectDir, timeout: 30000 })
            expect(removed.status, cccDiagnostic(removed)).toBe(0)

            const result = runCcc(
                ['git', 'config', '--global', 'user.email'],
                { cwd: testProjectDir, timeout: 120000, env: { HOME: gitHomeDir } },
            )

            // The next tests use the other home folder again.
            const cleared = runCcc(['rm'], { cwd: testProjectDir, timeout: 30000, env: { HOME: gitHomeDir } })
            expect(result.status, cccDiagnostic(result)).toBe(0)
            expect(result.stdout.trim().split(/\r?\n/).at(-1)).toBe('ccc-e2e@example.com')
            expect(cleared.status, cccDiagnostic(cleared)).toBe(0)
        })

        it('ccc stop stops the container', { timeout: 120000 }, () => {
            const setup = runCcc(['echo', 'setup'], { cwd: testProjectDir, timeout: 60000 })
            expect(setup.status, cccDiagnostic(setup)).toBe(0)
            const result = runCcc(['stop'], { cwd: testProjectDir, timeout: 30000 })
            expect(result.stdout).toContain('Container stopped')
        })

        describe('Container removal', () => {
            beforeAll(() => {
                const setup = runCcc(['echo', 'setup'], { cwd: testProjectDir, timeout: 60000 })
                expect(setup.status, cccDiagnostic(setup)).toBe(0)
            }, 60000)

            it('ccc rm removes the container', { timeout: 30000 }, () => {
                const result = runCcc(['rm'], { cwd: testProjectDir, timeout: 30000 })
                expect(result.status, cccDiagnostic(result)).toBe(0)
                expect(result.stdout, cccDiagnostic(result)).toContain('Container removed')

                const ps = spawnSync('docker', ['ps', '-a', '--format', '{{.Names}}'], {
                    encoding: 'utf-8', timeout: 5000,
                })
                expect(ps.status, ps.stderr).toBe(0)
                const containerName = deviceLabContainerName(testProjectDir, normalizeProfile(process.env.CCC_PROFILE))
                expect(ps.stdout.trim().split(/\r?\n/)).not.toContain(containerName)
            })
        })
    })

})

it('says that Git is missing in a linked working tree, and shows no program error', () => {
    const home = mkdtempSync(join(tmpdir(), 'ccc-no-git-home-'))
    try {
        const git = (at: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: at, stdio: 'pipe' })
        const main = join(home, 'main'), linked = join(home, 'linked')
        mkdirSync(main)
        git(main, 'init', '-q')
        git(main, 'commit', '-q', '--allow-empty', '-m', 'first')
        git(main, 'worktree', 'add', '-q', '-b', 'other', linked)
        const result = runCcc(['status'], { cwd: linked, env: { HOME: home, PATH: home, CCC_RUNTIME: '' } })
        expect(result.stdout + result.stderr).toContain('git-scm.com/downloads')
        expect(result.stdout + result.stderr).not.toMatch(/^ {4}at /m)
        expect(result.status).toBe(1)
    } finally {
        rmSync(home, { recursive: true, force: true })
    }
})

it('says how to go on without Docker', () => {
    const home = mkdtempSync(join(tmpdir(), 'ccc-no-docker-home-'))
    try {
        const result = runCcc(['status'], { cwd: home, env: { HOME: home, PATH: home, CCC_RUNTIME: '' } })
        expect(result.stdout + result.stderr).toContain('Install podman or docker')
        expect(result.status).toBe(1)
    } finally {
        rmSync(home, { recursive: true, force: true })
    }
})
