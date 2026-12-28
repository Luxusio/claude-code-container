# Work first: the page after the UI review

The page serves one loop: give work to several agents, see who needs you, check the change, commit.
Approved by the user on 2026-12-22. This file is the contract between the server and the page.

## 1. What an agent is doing

| State | Shown as | Set by |
| --- | --- | --- |
| `working` | 작업 중 (moving dot) | `UserPromptSubmit`; `PostToolUse` or `PostToolUseFailure` after `waiting` |
| `waiting` | 답변 필요 (yellow, first in every list) | `PermissionRequest`; Claude `Notification` of type `permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`; a question sent with `notify_operator` |
| `ready` | 확인하세요 (blue) | `Stop`, `StopFailure`, `Interrupt`, until the user has looked at the session |
| `idle` | 대기 (grey) | `ready` after the user looked |
| none | no claim beyond 실행 중 | Antigravity, shells, a CLI whose hooks did not run, any session before its first event |

- `sessionList` adds `activity?: {state, since}` to a session. The event is `agent.activity`. The page sends `sessionSeen {project, session}` when a session is on screen and the window is visible.
- Hooks report the event name and, for a notification, its type. Never text of tools, answers or prompts. A hook never blocks or slows the CLI (async where the CLI has it, otherwise 2 s) and never decides about a permission.
- A session that ended has no activity. After a server change the last state is kept if the session still runs, except `working`: its end may have been missed.
- The tab title starts with the number of sessions that are `waiting`, for example `(2) CCC`. Browser notices are off until the user turns them on in the page, come only for `waiting` and `ready` while the window is not visible, name session and project, and carry no content. A click opens the session. A notice goes away by itself as soon as the session no longer waits, was looked at or has ended, in whatever window that happened.

## 2. Names

- A session of an agent takes the first line of its first prompt as name, at most 60 characters, cleaned like other titles. The prompt itself is not stored. A line that looks like a secret (token, key, password, long random word) is not used; the next prompt gives the name then. The setting `sessions.nameFromPrompt` turns this off.
- `sessionRename {project, session, title}`; an empty title returns to the automatic name. A name of the user always wins. Names of rules and issues stay as they are.
- In the tree the name comes first; tool and number (`Claude 2`) are the second, quieter part.

## 3. Start

- Without a project the page shows a start screen instead of an empty 홈: choose a folder, then the first session, in one flow. Later the page opens at the last session, or at the project.
- `folderBrowse {path?}` lists folders only: `{path, parent?, entries: [{name, repository, project?}]}`, starts in the home folder, leaves out hidden folders, follows no link silently, at most 500 entries and says when it cut. Typing a path stays possible, also below `~/`.
- A folder that the system does not let CCC read is refused with `folder-unreadable`. `folder-invalid` is only for a path that names no folder.
- A folder that was clicked is the choice at once, before its list has arrived.

## 4. New session

- The first choice always works: Docker only if it is ready or can be prepared, otherwise this computer, with one line that says why. The saved default of the user stays the default if it works.
- The main button says what happens: 시작, or 컨테이너 준비하고 시작. A start that cannot work is disabled with its reason beside it.
- `pageOptions` names in `missing` the tools that a start on this computer would not find. They are marked, are not the first choice, and cannot be started there.
- The dialog opens at once and loads its choices inside. There is one at a time.
- Tool and place are visible. Profile, account, working copy and further folders are under 고급, open if one of them differs from its usual value.

## 5. Input

- Reloading a tab keeps its input. A new tab takes the input by itself if the holder is gone: no open tab of this browser has it, and the terminal has heard nothing from it for 20 s. Otherwise the button stays. Nobody loses input while typing.

## 6. The rest of the page

- Git: a commit in 기록 opens its details below the list in a narrow panel and beside it in a wide one. The tab stays 기록. A late answer never changes the tab. The Git tool shows the number of changed files, and `?` when it cannot be read.
- Tools have names. Git, 파일 and 터미널 are always there; the others are under 더보기, which shows a mark if one has news. At 560 px and below only icons with labels for screen readers.
- ⌘K opens a command list: go to a session or project, new session, open a tool or page, settings. Keyboard only, Korean composition safe. The filter of the sidebar stays.
- 메시지: conversation first. Children, links and permissions are closed sections.
- Plain settings apply at once with 되돌리기. The review step stays for files, imports and layouts.
- The usage line appears only if it says something.

## 7. One language and one look

- Words: 프로필, 계정, 이 컴퓨터, Docker 컨테이너, 실행 위치 (of a session), 실행 환경 (the settings section), 세션, 작업 사본, 알림 (instead of Inbox), 세션 관계 (instead of Graph), 대시보드, 자동화, 플러그인 (instead of Extension). Git, Fetch, Pull, Push, Stash and names of products stay.
- `web/ui/tokens/tokens.css` holds all colors, sizes and radii, dark and light. Panels use tokens only; a test refuses new color values outside it. `화면 테마`: system (default), dark, light. The terminal, the editor and the diff follow.
- One main button per view, the same everywhere; destructive ones are set apart and never beside the main one. Text at least 12 px, contrast 4.5:1 in both themes, targets at least 28 px, visible focus.
