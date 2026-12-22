# The complete safe regression

```bash
node scripts/test-regression.mjs                    # everything
node scripts/test-regression.mjs --workers=6        # more files at the same time, default 2
node scripts/test-regression.mjs clipboard remote-  # only files whose name contains one of these
```

It builds first and then runs, one after the other:

1. The tests that use the test runner of Node: `scripts/tests`, `packages/*/test`, `device-lab-mcp/test`.
2. Every Vitest file of `src/__tests__` and `scripts/real-tests` in parts of 40 files, so that a part that hangs or crashes takes no other result with it.

`src/__tests__/e2e*.test.ts` never runs here. These files build the image `ccc:latest` of the user again. For the same reason do not run plain `npx vitest run`.

The answer is one short summary with every failure, and exit code 1 if there is one. All output stays in `results/regression/<time>/`, which Git ignores:

| File | Content |
|---|---|
| `summary.txt` | Totals and every failure: file, test, first line of the reason |
| `skipped.txt` | What this computer could not test, by file |
| `part-01.log`, `part-01.json` | Output and report of one part |
| `part-01.outside.json` | Errors outside of every test: unhandled ones and workers that died |
| `build.log`, `scripts.log` | Output of the build and of the tests of step 1 |

A file without a result counts as a failure. So do a test that never finished, for example because its worker died, and every error outside of the tests, also next to other failures.

## What it cannot touch

- `HOME` is a new folder in `/tmp`, and each test file gets another one of its own. The path has no link in it, because CCC refuses private folders behind one, and it is short, because a Unix socket allows about 100 characters.
- `DOCKER_HOST` and `CONTAINER_HOST` name a socket that does not exist.
- Only a few named variables of the shell are passed on, so no secret reaches a test and no setting changes a result.
- On macOS a sandbox also denies writes to the user's `~/.ccc`, `~/.claude` and `~/.codex` and connections to the socket folders of Docker, Colima and OrbStack, even where a test sets its own environment. Other systems have only the first three protections.

## The same answer on a busy and on a quiet computer

A failure should mean a defect. These rules keep it that way:

- **Wait for a fact, not for a time.** Use `vi.waitFor`, a file that the other process writes, or a stand-in that holds its answer until the test releases it. A pause before an assertion guesses how fast the computer is.
- **A limit only ends a hang.** One test may take 180 s and one hook 120 s (`vitest.config.ts`), a `vi.waitFor` at least 60 s (`scripts/test-waits.mjs`). Give a test no shorter limit of its own. A program that a test starts gets 120 s.
- **Do not measure the clock to show that something is fast.** `work()` in `src/__tests__/helpers/limits.ts` measures the computing time of this process. To show that a limit was used, let the other side wait far longer than the limit, and compare with that.
- **A limit that the test is about must begin at the right step.** If a child has to write something before it is stopped, check that it did, and try again with twice the limit if it was stopped before (`device-lab-ios-wait-budget.test.ts`).
- **Give a test of a short limit its own clock.** With fake timers and a stand-in for `fetch`, as `delayedBrokerStatusFixture` in `device-lab-broker.test.ts` has them, a limit of 100 ms ends after exactly 100 ms on every computer.
- **A pause is right** where a test shows that nothing more happens. It cannot fail falsely.

If a test needs something that not every computer has, skip it by a check of that fact, for example `it.skipIf(!canBindMount)`, so that it appears in `skipped.txt`.

## State on 2026-12-22

The run of commit `f0efbfa3` with 6 workers and a load of 11 to 29 on 32 cores: 18869 passed, 0 failed, 689 skipped, 32 minutes. An earlier one of `ad357eae` at a load of 65 to 90 also had no failure. The skipped tests need Linux, Windows, bind mounts, an X11 server, a container image or a real virtual machine or device.

No known failure is left. These tests already failed at `d3587b7c`, before this work, on the same busy Mac, and were repaired here:

| Test | Cause |
|---|---|
| `remote-bind-authority.integration` | Limits of 3 to 10 seconds for real shells |
| `remote-lifecycle-lock`, replaced runtime | Guessed when the other process waits for the lock |
| `clipboard-native-helper`, missing helper | Limit for the real compiler |
| `device-lab-ios-wait-budget`, partial output | The child was stopped before it wrote |
| `device-lab-hyper-v-setup`, VMMS only | A `HOME` with a link in its path |
