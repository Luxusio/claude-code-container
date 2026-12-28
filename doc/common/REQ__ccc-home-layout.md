---
type: REQ
status: active
created: 2026-09-27
source: user request ("그리고 .ccc폴더 구조도 싹 한번 정리했으면 좋겠어", "전부다 그냥 프로필 폴더 안으로 넣는건 어때 코덱스랑 클 자체도", "default profile이런식이면 좋지 않겠나"); per-profile codex chosen (option A)
---

# ~/.ccc home layout

The host-side `~/.ccc` directory keeps each account's credentials in one profile
folder, keeps disposable runtime files in one place, and keeps settings in one file.

## Layout

```
~/.ccc/
├── config.json            # settings
├── profiles/
│   ├── default/           # the account used without CCC_PROFILE
│   │   ├── claude/        # mounted at /home/ccc/.claude
│   │   ├── claude.json    # mounted at /home/ccc/.claude.json
│   │   └── codex/         # mounted at /home/ccc/.codex
│   │                      # CCC Web writes only `ccc-link/` into claude/ and codex/: programs that carry messages of the page
│   └── <name>/            # same three entries per named profile
│       └── shared/        # .agents, .omx, .gemini of a profile with separate settings
├── tools/<profile>/       # home/: what containers have in the place of ~/.gemini, ~/.agents, ~/.omx and the folders of OpenCode,
│                          # except the logins and conversations; copied/: which files of the user were copied
├── run/                   # disposable: locks/, clipboard.port, clipboard.starting.v2,
│                          # clipboard.<12hex>.port, clipboard.<12hex>.starting,
│                          # clipboard-files/, bin/,
│                          # setup/ (for each container, the start whose setup was finished),
│                          # container-notes.json (what was told once about a container),
│                          # image-accounts.json (the user ID in each of the last images),
│                          # failures.log (all about failures that CCC told in a sentence)
├── server/                # CCC Web, see doc/terminal/REQ__session-server.md
├── repositories/          # repositories that CCC Web cloned
├── projects/              # folders of projects that began empty in CCC Web
├── sessions/              # folders of sessions without a project, by day
├── devices/               # device lab state of the host; a container only reads its project's part
├── container-devices/     # by owner id: what the container of a project writes about devices itself
│                          # (mounted at /home/ccc/.ccc/own-devices); nothing on the host acts on it
└── device-broker-private/ # host-only broker state (unchanged)
```

`projects/` and `sessions/` hold files of the user. CCC never deletes or empties them: not with the project, the session,
`ccc profile rm`, `ccc rm`, or when CCC is uninstalled.

Paths inside the container do not change.

## Observable behaviors

1. The account used without `CCC_PROFILE` is the profile `default`.
   - `ccc profile list` shows it.
   - `CCC_PROFILE=default` is the same as passing no profile, so the container
     name and `claude --continue` history stay the same.
   - `ccc profile add default` and `ccc profile rm default` are refused.
2. Every profile has its own `codex/`. A named profile that existed before this
   change starts without a codex login and asks for one the first time codex runs.
   The default profile keeps the existing codex login.
3. Session locks, the clipboard bridge port file, clipboard file transfers and the
   macOS clipboard helper live under `run/`. Do not remove mounted runtime files while any running or stopped container
   still references them.
   - Known current clipboard policies use `clipboard.<12hex>.port` with an
     independent `clipboard.<12hex>.starting` slot. These are private siblings
     of the legacy `clipboard.port`; adding a generation neither moves nor
     replaces an older publication. The legacy schema and migration rules stay
     intact. See [generation ownership](../clipboard/REQ__clipboard-generation-coexistence.md).
   - Darwin helpers live at
     `run/bin/clipboard-helper-darwin-<source-sha256-first-16-hex>`. A new helper
     is staged and published without replacing an older binary. A code update
     or rollback does not authorize deleting files used by an existing daemon.
4. CCC no longer has `ccc remote`. It neither reads nor changes what that command left:
   `remote` in `config.json`, `remote/<project-hash>.json`, and `remote-runtime/` on a
   computer that it connected to.

5. Profile names contain 1..64 ASCII characters: a lowercase letter or digit
   first, then lowercase letters, digits, `.`, `_`, or `-`. Names are never
   trimmed, normalized, or interpreted as filesystem paths.
   - Invalid names make existence and built-in membership queries return false
     without reading the filesystem or built-in settings.
   - Creating, ensuring, or removing an invalid name fails before any filesystem
     access or settings evaluation. This also refuses `..` and aliases such as
     `./default`; the reserved account cannot be removed through a path alias.
   - `ccc profile rm <name>` exits nonzero with an invalid-name error for a
     nonempty invalid name. A missing or empty CLI name prints usage and exits
     nonzero. Valid named profiles and the reserved `default` rules stay unchanged.

## Migration of an existing ~/.ccc

Ccc moves the old entries on a host-side start, but only when it can prove that no container uses the old paths. For
a home older than ccc's record of containers it cannot, so that home normally stays at its old paths and keeps
working ([retained bind users](../changes/2026-10-19-global-bind-user-authority.md)). What moves:

| old | new |
|---|---|
| `claude/` | `profiles/default/claude/` |
| `claude.json` | `profiles/default/claude.json` |
| `codex/` | `profiles/default/codex/` |
| `locks/`, `clipboard-files/`, `bin/` | `run/…` |
| `clipboard.port` | renamed to `run/clipboard.port`, retaining its inode |
| `clipboard.starting`, `clipboard.starting.v2` | active ownership defers migration; never removed by migration |

- The migration runs only when no ccc session is running, counting sessions of an
  older ccc that still uses `~/.ccc/locks`. If one is, ccc skips
  it and tries again on a later start. Until then the old paths keep working.
- Migration also waits while any running or stopped container references legacy
  managed mount paths. Failed or unavailable mount inspection is not proof that
  migration is safe. Credentials and clipboard files stay at their original paths.
- Both legacy and v2 clipboard startup locks, in both old and new runtime
  directories, are honored and held during migration. Existing locks defer the
  move; migration never reclaims another startup's ownership.
- The clipboard port file is renamed before other entries, preserving its inode
  and contents. If a different destination port file exists, migration defers
  without replacing either file or moving credentials. Normal clipboard startup
  performs authenticated reuse or serialized retirement; migration does not
  issue asynchronous shutdown. A failed port move defers the remaining moves.
- Each other entry moves on its own. If one move fails (for example Windows refuses to
  rename a folder that a running container still uses), ccc prints one warning
  naming it, keeps using the old path for that entry, and retries later. No
  credential is copied or deleted; entries are renamed.
- If both the old and the new entry exist, ccc uses the new one, leaves the old one
  untouched, and says so once. Such notices are recorded in
  `~/.ccc/run/layout-conflicts`; deleting it shows them one more time.
- A profile the user had named `default` before this layout is not the no-profile
  account. ccc renames it to `default-pre-layout` (or `default-pre-layout-2`, …),
  says so, and then moves the no-profile login into `profiles/default`. Until that
  happens, the no-profile account keeps using the older `~/.ccc/claude`,
  `claude.json` and `codex`. ccc marks the folder
  it owns with `profiles/default/.ccc-default-profile`.
- If `config.json` is not valid JSON, ccc never overwrites it. `ccc --default <tool>`
  fails with an error naming the file until the file is fixed or removed.
- Two ccc starts at the same time do not both migrate: one holds
  `~/.ccc/.layout-migration.lock`.
- Existing containers keep their credential mount sources. Migration waits until
  those references are removed through the normal container lifecycle; it never
  forces running or stopped containers to lose their backing paths.
- An older ccc binary run after the migration no longer finds `~/.ccc/claude` and
  asks for a login. The migration is one-way.

## Verification cues

### Derived admission across runtime changes

These implementation rules derive from observable behavior 3 and the migration
preservation rules above. The captured-runtime requirement and the
global-bind-user-authority task plan provide their technical basis; a particular
history schema or lock protocol is not a user-prescribed requirement.

Migration and automatic clipboard retirement keep the same global guard as
controlled bind creation through final admission and mutation. Admission includes
retained native runtime authorities and stopped containers. Current-context
emptiness, missing old history or a timed-out creation never proves absence of
users. A truly fresh, exclusively created home can establish controlled coverage;
an existing home cannot retroactively establish it from missing files.

Interrupted or uncertain native creation retains its pending-effect veto. Remote
receiving-host writes without captured native authority retain incomplete
coverage. Unknown coverage keeps credentials, port-file identity and the current
bridge intact. An automatic bridge replacement requires a positive shared-writer
retirement witness; health failure or an HTTP response alone is insufficient.

A separate current-generation publication is a distinct creation, not authority
to replace an older bridge. It requires complete, nonpending runtime history,
safe existing parents, exclusive owned staging and a successful no-replace
publication under the global guard. Ancestor binds, an unresolvable retained
source, unknown inventory or a changed successor retain their vetoes. A new
session can use this endpoint while a reused container preserves its verified
legacy file bind; no general mount-source substitution is allowed.

### Layout checks

- After one start, `~/.ccc` contains `config.json`, `profiles/`, `run/`, and the
  device folders, and no `claude/`, `claude.json`, `codex/` or `locks/`.
- `ccc profile list` includes `default`.
- `docker inspect <container>` shows `/home/ccc/.codex` mounted from
  `~/.ccc/profiles/<profile>/codex`.
- Invalid profile deletion preserves the default credentials and parent
  directory contents. Direct profile APIs enforce the same admission as the CLI.
