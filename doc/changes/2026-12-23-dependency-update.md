# Dependency update

`npm audit` reported 27 vulnerable packages in the root lock file and 31 in `packages/device-lab/appium-runtime`. The second lock file is not part of `npm install`, so its report does not appear there, but the container image and the device broker install it with `npm ci`.

| Lock file | Before | After |
|---|---|---|
| Root, reaches installations | 9 (2 critical, 4 high) | 0 |
| Root, development only | 18 (1 critical, 4 high) | 0 |
| Appium runtime | 31 (3 critical, 15 high) | 26 (0 critical, 21 high) |

- The root packages stayed inside their major version, except packages that `@modelcontextprotocol/sdk` brings along, such as `@hono/node-server` 2. `node-pty`, `@xterm/*`, `dockview-core` and `@a2a-js/sdk` were already the newest of their range and did not change.
- `appium-xcuitest-driver` moved from 11 to 12. Version 11 carries its own fixed list of dependencies with the three critical ones, which no update of ours can change. The breaking changes of version 12 concern programs that import the driver. CCC talks to it over HTTP.
- The Appium lock file was written anew, because `npm install` on the old one left out the platform packages of `sharp` and `npm ci` refused the result. Check a change of this file with `npm ci`, not only with `npm audit`.

## What is left

The 26 entries in the Appium runtime come from `axios`, `ws`, `plist`, `glob`, `minimatch` and `semver`, which Appium 3 holds at affected versions. Appium 4 updates them, but needs Node.js 22.22.2 or newer, while CCC supports 20.19.

Not updated, because no vulnerability asks for it: ESLint 10, TypeScript 7, `eslint-plugin-n` 18 and `dockview-core` 8.
