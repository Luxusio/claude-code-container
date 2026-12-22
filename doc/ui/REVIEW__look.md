# The look of the whole page, reviewed on 2026-12-22

Looked at: every page, tool, settings section, the usual dialogs and menus, empty lists and a failed reading, at 1440, 1024 and 390 px, dark and
light, with nothing, with three sessions and with 33 (long Korean names). Pictures are named `<theme>-<width>/<name>`; the report of the
review names their folder. Containers, the usage line and cards of extensions were not in these pictures: the first two need a real Docker
or login, the last one is checked by `scripts/real-tests/extension-page.mjs`.

## Repaired in the shared parts

- Korean words are no longer cut in the middle (`body`).
- A blocked button is flat and grey. The dashed edge was louder than the buttons beside it, and nothing said that it stands for a reason.
  The reason comes with the pointer (a question mark), the focus or a press, as before.
- All sections of the settings have the same heading, margin and width. On a phone all of them can be seen; 서버 was outside of the page.
- A list row and the command list keep the name. A long project name had replaced it completely at 390 px.
- A select has the same arrow and margin everywhere, and a long project name does not push a bar to a second line.
- 새 세션, 이름 변경 and 보관 have the size of the other buttons. The menu button on a phone keeps its 28 px.
- A button without an edge starts below the text above it, for example 오류 정보 복사 and ← 목록.
- 설정 › 서버 shows the names of the sessions that the list on the left shows, not `Claude 1`.

## Left to the owners, most disturbing first

| What | Owner | Picture |
| --- | --- | --- |
| 연동 is a dark block in the light page, without the heading of the other sections. With the shared parts it can leave `staysDark` and `frameless` | integrations | `light-1440/41-integrations` |
| The main button is blue in 연동 and white everywhere else | integrations | `dark-1440/41-integrations` |
| 이 컴퓨터 · 사용자 권한 전체 is the brightest thing in the bar of a session, on every session and also after it ended. Plain text with a tone only on the first start would do | uxpage (`web/sessions/view.css`, `.badge.local`) | `dark-1440/20-many` |
| At 1024 px the last action of an ended session (제거) falls to a line of its own. At 390 px the folder is cut to `sho…` while the badge keeps its full width | uxpage | `light-1024/20-many`, `light-390/09-session` |
| Tabs in Git have a blue line and share the whole width. `ui-tabs` has a line in the main color and the width of its words | git | `dark-1440/12-git-history` |
| Blocked buttons in Git (Fetch, Pull, Push, 커밋) are half transparent, and give no reason with the keyboard. The shared button does | git | `light-1440/11-git` |
| Chosen filters in Git are blue (그래프), in the session relations and the dashboard grey | git | `dark-1440/12-git-history` |
| The main button 커밋… stands between the check box and Stash…, not at the end | git | `light-1440/11-git` |
| ＋ 새 셸 and ＋ 폴더 연결 draw the plus as a letter, 새 자동화 and 확장 추가 as an icon | uxpage (`web/sessions`) | `dark-1440/11-terminal` |
| While the dashboard is edited, the session relations stand on a darker ground than their widget | panel-accounts | `dark-1440/35-dashboard-edit` |
| Recent sessions name the project behind the name, so long names hide it | panel-accounts | `light-390/30-dashboard` |
| On the start screen 알림 is marked as the open page | uxpage | `dark-1440/01-first-run` |
| The first view is 37.7 KB, the limit of `web-panels.cjs` is 32.6 KB. It was already above it before this review, which added about 0.1 KB | uxpage | |

## For the user to decide

1. **대시보드 / 화면 배치** are two views, but look like switches in a bar. They could be the tabs of 자동화. This moves the bar below them by
   one line. Picture: `dark-1440/30-dashboard`.
2. **Empty 세션 관계** says that sessions will appear here, but offers no way to start one, because a session needs a project. It could offer
   the choice of a project and then 새 세션. Picture: `dark-1440/02-empty-graph`.
3. **Ended sessions in the list on the left** stay between the running ones. With many sessions half of the list is over. They could be
   folded per project like 보관한 세션. Picture: `dark-1440/20-many`.
