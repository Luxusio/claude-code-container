# Dependency update

`npm audit` reported 27 vulnerable packages in the root lock file and 31 in `packages/device-lab/appium-runtime`. The second lock file is not part of `npm install`, so its report does not appear there, but the container image and the device broker install it with `npm ci`.

| Lock file | Before | After |
|---|---|---|
| Root, reaches installations | 9 (2 critical, 4 high) | 0 |
| Root, development only | 18 (1 critical, 4 high) | 0 |
| Appium runtime | 31 (3 critical, 15 high) | 0 |

- The root packages stayed inside their major version, except packages that `@modelcontextprotocol/sdk` brings along, such as `@hono/node-server` 2. `node-pty`, `@xterm/*`, `dockview-core` and `@a2a-js/sdk` were already the newest of their range and did not change.
- The Appium runtime moved from Appium 3 to 4, with `appium-uiautomator2-driver` 10 and `appium-xcuitest-driver` 13. Appium 3 holds `axios`, `ws`, `plist`, `glob`, `minimatch` and `semver` at affected versions, and version 11 of the iOS driver carries its own fixed list of dependencies. The breaking changes concern programs that import the drivers, and custom ChromeDriver files. CCC talks to Appium over HTTP and brings no ChromeDriver.
- The Appium lock file was written anew, because `npm install` on the old one left out the platform packages of `sharp` and `npm ci` refused the result. Check a change of this file with `npm ci`, not only with `npm audit`.

## Node.js

The supported versions are now `^24.15.0 || >=26.0.0`, before `>=20.19.0`. Node.js 20 has received no updates since April 2026, and the user decided on 2026-12-23 that it may go, because CCC will become a standalone app that brings its own Node.js.

- **Why 24 and not 22:** 22 ends in April 2027, 24 in April 2028. CI and releases already use 24, and an app can bundle 24 or 26.
- **Why not 25:** it ended in June 2026, and the Appium 4 server stops at the start with it. The range is the one of Appium, without 22.
- The installer refuses other versions, also in `npm install` of a source checkout. A program that is already installed does not check its version.
- The container image and the tools in it use Node.js 24. A container or tool volume from before gets it by itself: mise installs it on first use, and a launcher for Node.js 22 counts as missing, so the tool is installed again for 24.

Not updated, because no vulnerability asks for it: ESLint 10, TypeScript 7, `eslint-plugin-n` 18 and `dockview-core` 8.

Checked: a session of Appium 4 on Node.js 24.15 with an iOS 27.0 simulator, and its installation and start on Node.js 24 in a Linux container. Not checked: Android devices, physical iPhones and a complete build of the image.
