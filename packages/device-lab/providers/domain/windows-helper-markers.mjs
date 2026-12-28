/** What the helper of a Windows Sandbox and its starter leave in the shared download folder to describe one
 * run of the sandbox. The folder outlives the sandbox, so every start removes them first: otherwise the ready
 * marker of the last run speaks for a helper that does not run. */
export const WINDOWS_HELPER_RUN_MARKERS = Object.freeze([
    "ccc-guest-helper.ready.txt",
    "ccc-guest-helper.heartbeat.txt",
    "ccc-guest-helper.stdout.txt",
    "ccc-guest-helper.stderr.txt",
    "ccc-guest-helper-bootstrap.ready.txt",
    "ccc-guest-helper-bootstrap-phase.json",
    "ccc-guest-helper-bootstrap-phase.json.tmp",
    "ccc-guest-helper-bootstrap.stdout.txt",
    "ccc-guest-helper-bootstrap.stderr.txt",
    "ccc-minimize-watchdog.cancel",
    "ccc-minimize-watchdog.result.txt",
]);
