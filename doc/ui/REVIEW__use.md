# One hour of use, 2026-12-22

Used like by somebody with three projects and up to 26 sessions, in the built server with a real Chromium, real Git and shells, and
stand-in CLIs. Defects found on the way are repaired. This is the rest: nothing here is wrong, but it costs a click or a thought.
Most useful first. Nothing of it is in the code.

1. **A new working copy has no way to start in it.** After 작업 사본 만들기 the user has to press ＋ at the project, open 고급 and choose the
   copy by its whole path. A button 여기서 새 세션 at every copy in 저장소 would do it in one click.
   ![The dialog with the choice under 고급](use/new-session-copy.png)
2. **The limit of eight running sessions in a project comes as a surprise.** The start is refused with "열린 터미널이 너무 많습니다", which names
   no number and offers no list of the ones that wait for nothing. It could say "이 프로젝트에서 8개가 실행 중입니다". The same text stands
   for the limit of 64 over all projects, so the server has to say which one it was.
   ![The refusal](use/limit.png)
3. **With many sessions the name is cut first.** 확인하세요 takes a third of the row, although the blue dot says the same. Sessions that want
   the user are spread over the list; ⌘K shows no state either.
   ![Three projects](use/many-sessions.png)
4. **보관 on a running session hides it and says nothing.** The program goes on, which only the tooltip tells. A line "보관했습니다. 세션은
   계속 실행됩니다." with 실행 취소 would do. No row of the list is marked then, although the session is still open.
   ![An archived session that is running](use/archived-running.png)
5. **Connected values in an automation have technical names**: `← 1. session-start › session`. "1. 터미널 세션 열기 › 세션" is known from the
   titles.
   ![A connected value](use/automation-value.png)
6. **이벤트 대기 for a run that waits for a session.** 세션을 기다리는 중 with the name of the session says what the user can do.
   ![A run that waits](use/automation-waits.png)
7. **A lost server is told six times** on the dashboard: once above, once in each widget, and in the line at the bottom (the words in the
   picture have changed since). One is enough.
   ![The dashboard without a server](use/server-gone.png)
8. **세션을 종료할까요? has six sentences.** The first two are about this moment. The rule about 16 records matters only when the list is full.
   ![The question](use/end-session.png)
9. **A fork has the name of its original**, so two rows read the same until the user renames one. "… (포크)" would tell them apart.
10. **적용하고 켜기 stays the dark main button when nothing is left to apply**, and 직접 시작 opens a question whose button is 실행.
11. **보관한 프로젝트 is indented like a session of the last project.**
    ![Below api](use/archived-project.png)
12. **Enter in the answer field of 알림 makes a new line.** Sending needs the mouse or Tab. ⌘Enter could send.
13. **"이 창에는 아직 입력권이 없습니다" also after another window took it away.** Then "다른 창이 입력권을 가져갔습니다" is known.
