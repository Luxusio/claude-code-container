// Runs the page checks of scripts/real-tests one after the other: real server, real Chromium, stand-ins for the CLIs. Linux.
//   PW=<playwright-core> BIN=<chromium> node scripts/page-checks.mjs [--part 2/6] [name…]
// Not in the list: checks that need a real Claude (plugin-agents, skill-screen, tasks-agents), Docker (live-page, live-screen, *-container)
// or a Mac (system-install, system-panel, terminal-recovery).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const all = `account-page account-panel assistant-page assistant-repeat automation-ask automation-blocks automation-page automation-panel automation-setup automation-share
automation-slow automation-start boards borrow-page dashboard-changes dashboard-failures dashboard-page dashboard-panels dashboard-widgets environment-page environment-panel failure-page
first-question git-copies git-direct git-faults git-page git-panel git-review git-simple git-trust hidden-child-processes home-apps home-page homes messages-delegation
messages-folders messages-page messages-panel messages-projects messages-unsaved page-faults page-moves page-steady panel-connection panel-late past-talks plugin-cards
plugin-install plugin-page repository-lists repository-panel repository-removal session-close session-loose session-talk sessiontree-page system-page-build system-slow-git
system-state system-unconfirmed system-waiting tasks-page terminal-input terminal-long terminal-session ui-parts web-attention web-docker web-ending web-faults
web-files-late web-files web-first-address web-list web-local web-moves web-panels web-plugins web-return web-room web-terminal web-theme web-unsent work-first-faults work-first-page`.split(/\s+/);
const words = process.argv.slice(2), at = words.indexOf("--part"), [part,parts] = at < 0 ? [1,1] : words.splice(at,2)[1].split("/").map(Number);
const chosen = words.length ? words : all.filter((_,i) => i % parts === part - 1), folder = join(import.meta.dirname,"real-tests"), failed = [];
for (const name of chosen) {
    const file = [".cjs",".mjs"].map(ending => join(folder,name + ending)).find(existsSync);
    if (!file) { failed.push(name + ": no such check"); continue; }
    const from = Date.now(), run = () => spawnSync(process.execPath,[...(name === "account-panel" ? ["--import","tsx"] : []),file],{encoding:"utf8",timeout:600_000,killSignal:"SIGKILL",maxBuffer:64 * 1024 * 1024});
    let result = run(), again = false;
    // A busy computer makes some of them late. One that fails twice is wrong.
    if (result.status !== 0) { console.log(name + " failed, once more\n" + (result.stdout + result.stderr).slice(-3000)); again = true; result = run(); }
    console.log((result.status === 0 ? "PASS " : "FAIL ") + name + (again ? " (second try)" : "") + " " + Math.round((Date.now() - from) / 1000) + " s");
    if (result.status !== 0) { failed.push(name); console.log((result.stdout + result.stderr).slice(-6000)); }
}
console.log(failed.length ? "Failed: " + failed.join(", ") : "All " + chosen.length + " passed.");
process.exitCode = failed.length ? 1 : 0;
