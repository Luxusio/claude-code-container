# Mac login and account routing

## User decisions

Reuse a Mac login from CCC without asking the user to log in again at token
expiry. A profile identifies credentials. It is not the owner of a workspace.
Start with Claude and Codex. Drop profile binds only for verified login paths.

**Changed on 2026-12-23 by the user: CCC leaves Claude logins to Claude.** Everything below is about Codex
and Antigravity. What holds for Claude: [Claude logins](../account/GUIDE__profiles-and-accounts.md#claude-logins).

## Implementation

The optional pools in [README](../../README.md#optional-account-routing) compare
active routed CLI processes by account identity. Explicit CCC_PROFILE wins.
A session stays on the chosen account even if the Mac login changes.
Use the native host CLI to renew, serialized by login. Pass access material
through stdin to a private in-memory guest directory and remove it on exit, also
when CCC is killed. The web page connects accounts to profiles and keeps the profile
mounted for settings: [Profiles and accounts](../account/GUIDE__profiles-and-accounts.md).
Keep the refresh credential with the host. The Mac route drops the profile
directories and Claude onboarding bind. Other provider and asset binds remain.
Existing CCC profiles still own native renewal and retain their binds, except a Codex
login that is connected on the web page. CCC holds that one on the host.

## Evidence and limits

On macOS both default logins were recognized by the installed Linux CLIs in an
isolated container without profile binds. The [rotation test](../../scripts/test-login-rotation.py)
uses real CLI processes and a synthetic OAuth service. Both second turns
succeeded in the same processes. Its Claude half shows a route that CCC no longer has. In a separate probe Codex usage reads could
return 401 before its next model turn reloaded the login. Requesting forced
refresh on an expired Codex token could trigger a second rotation, so use
account/read with refreshToken false.

This does not establish natural expiry of live accounts or guarantee recovery
from revocation. Pools balance session counts, not provider quotas. Guest-local
settings and history can be lost on container replacement. The Mac path currently
skips profile MCP forwarding and Codex harness provisioning. Gemini is out of
scope for this change.

## Antigravity CLI 1.6.1

Set `CCC_AGY_ACCOUNTS=mac` for the default macOS Antigravity login. CCC reads the
unified Keychain item and uses `agy --no-server usage --json` on the Mac for
renewal under the provider lock. It polls every minute, starting renewal attempts
6½ minutes before expiry. Tokens with five minutes or less remaining are
ineligible because the embedded CLI already attempts refresh at that point.

All sessions of an account share one HOME in the container:
[The home of an Antigravity account](../account/GUIDE__profiles-and-accounts.md#the-home-of-an-antigravity-account).

A live Linux test shortened only the guest expiry to 315 seconds. The first
turn succeeded. After atomic token-file replacement the same stream-json
process still reported expiry on its next turn. The embedded server cached the
original credential. CCC warns when the host token changes and leaves pending
work alone. Use `ccc agy --conversation <id>` to continue a specific chat, or
`ccc agy --continue` for the most recent one. Both commands recovered the same
conversation ID and response across three isolated guest HOME directories.
These checks did not exercise natural expiry of the Mac credential.
