import { keepFocus } from "../app/dom";
import { startTheme } from "../app/theme";
import "../ui/tokens/tokens.css";
import "../ui/tokens/work-tokens.css";
import "../app/app.css";
import "../ui/motion.css";
import "../ui/contrast.css";
import "./gallery.css";
import { profilePicker } from "../accounts/parts/profile";
import { accountRow } from "../accounts/parts/row";
import { remainingUsage, usageProblems, type UsageState } from "../accounts/parts/usage";
import { runBadge, runRow } from "../automation/parts/run";
import { containerStates, containerStatus, type ContainerState } from "../environments/parts/container";
import { noticeHead, noticeKinds, noticeProgress, type NoticeKind, type NoticeState } from "../inbox/parts/notice";
import { folderPlace } from "../repositories/parts/folder";
import { orphansRow, sessionRow } from "../sessions/parts/session";
import { wrapped } from "../talk/wrapped";
import "../assistant/panel.css";
import "../talk/view.css";
import { helperCard, pathBack, subtaskCard, workToggle } from "../sessions/parts/work";
import type { ShownSession } from "../sessions/parts/state";
import "../app/icons";
import "../dashboard/icons";
import "../git/icons";
import "../graph/icons";
import "../home/icons";
import { badge, bare, button, checkbox, choice, clock, code, confirm, details, dialog, dot, effects, empty, field, fileField, form, h, icon, iconButton, input, lateDrawing, loading, working, menu, meter, notice, row, section,
    select, setButton, setTip, suggest, table, tabs, textarea, time, toast, toggle,
    type Child, type NoticeContent, type Tone } from "../ui";
import { contextMenu } from "../ui/context";

// Every part in every state, by layer. Only for development: `node scripts/ui-gallery.mjs`.
startTheme();
const wait = (ms = 1500) => new Promise<void>(done => setTimeout(done,ms));
const line = (...children: Child[]) => h("div",{class:"gallery-line"},...children);
const wide = (...children: Child[]) => h("div",{class:"gallery-wide"},...children);
const part = (name: string, ...children: Child[]) => h("section",{class:"gallery-part",data:{part:name}},h("h3",{},name),...children);
const tones: [Tone,string][] = [["good","실행 중"],["wait","확인 필요"],["new","확인하세요"],["bad","실패"],["off","종료됨"]];
const long = "아주 긴 이름 ".repeat(12) + "끝";

const kinds = ["main","plain","danger","quiet"] as const, icons = ["brand","search","home","graph","dashboard","automation","account","folder","git",
    "repositories","editor","terminal","layout","sidebar","plus","minus","fit","undo","redo","close","usage","messages","plugin","up","down","more","refresh","menu"];
const changing = button("실행 환경 준비",undefined,{kind:"main",blocked:"먼저 프로젝트를 고르세요."});
/** The reason becomes another one while the pointer rests on it, as when the page has just read the state. */
const learning = button("원격으로 보내기",undefined,{blocked:"아직 읽는 중입니다."});
learning.addEventListener("pointerenter",() => setTimeout(() => setButton(learning,{blocked:"연결된 원격이 없습니다."}),300),{once:true});
const tipped = iconButton("graph","세션 관계"), mixed = checkbox("일부만"), partly = mixed.querySelector("input")!;
partly.indeterminate = true;
setTip(tipped,"세션 관계\n누가 누구에게 일을 맡겼는지 봅니다");
const atoms = [
    part("button",line(...kinds.map(kind => button({main:"세션 시작",plain:"다시 읽기",danger:"삭제",quiet:"닫기"}[kind],() => wait(),{kind}))),
        line(...kinds.map(kind => button("막힘",() => { throw new Error("A blocked button ran."); },{kind,blocked:"Docker가 꺼져 있습니다. Docker를 실행하면 누를 수 있습니다."}))),
        line(...kinds.map(kind => button("진행 중인 버튼",() => { throw new Error("A busy button ran."); },{kind,busy:true}))),
        line(button("아이콘과 함께",undefined,{icon:"plus"}),changing,learning,toggle("프로젝트 고르기",{onchange:on => setButton(changing,{blocked:on ? "" : "먼저 프로젝트를 고르세요."})}))),
    part("button (pressed)",line(...[true,false].map(on => { const made: HTMLButtonElement = button(on ? "켜진 필터" : "꺼진 필터",
        () => setButton(made,{pressed:made.ariaPressed !== "true"}),{pressed:on}); return made; }))),
    part("iconButton",line(iconButton("refresh","다시 읽기",() => wait()),iconButton("close","닫기",undefined,{blocked:"저장하지 않은 내용이 있습니다."}),
        iconButton("plus","추가",undefined,{busy:true}))),
    part("input",wide(input({label:"빈 입력",placeholder:"예: 결제 오류 수정"}),input({label:"입력",value:"내용"}),
        input({label:"경로",value:"/Users/me/app",code:true}),textarea({label:"글",value:"여러 줄\n내용"}),
        input({type:"number",label:"숫자",value:"15"}),input({type:"search",label:"찾기",value:"결제"}))),
    part("tip",line(tipped,h("span",{class:"ui-clip gallery-narrow",tip:long},long),h("span",{tip:"그대로 보이는 글"},"그대로 보이는 글"))),
    part("meter",wide(meter(72,{label:"5시간 잔여량"}),meter(12,{label:"주간 잔여량",low:true}))),
    part("bare",bare({class:"ui-group",onclick() { /* example */ }},"통째로 누르는 카드")),
    part("toggle",line(toggle("꺼짐"),toggle("켜짐",{checked:true}),toggle("적용하는 데 시간이 걸림",{onchange:() => wait()}))),
    part("choice",line((() => {
        const picked = choice("도구",[{value:"claude",label:"Claude",logo:"claude"},{value:"codex",label:"Codex",logo:"codex"},{value:"antigravity",label:"Antigravity",logo:"antigravity"}],{name:"gallery-tool",value:"claude"});
        picked.dim("antigravity","설치되어 있지 않습니다.");
        return picked.root;
    })())),
    part("checkbox",line(checkbox("월"),checkbox("화",{checked:true}),mixed)),
    part("badge",line(...tones.map(([tone,name]) => badge(name,tone)))),
    part("dot",line(...tones.map(([tone,name]) => h("span",{class:"gallery-line"},dot(tone,name),name)))),
    part("icon",line(...icons.map(name => { const drawn = h("span",{tip:name},""); drawn.append(icon(name)); return drawn; }))),
    part("time",line(time(Date.UTC(2026,11,22,3,4)))),
];
const failures: NoticeContent[] = [
    {kind:"input",title:"입력을 확인하세요",text:"브랜치 이름으로 쓸 수 없습니다. 글자, 숫자, /, -를 사용하세요."},
    {kind:"state",title:"지금은 할 수 없습니다",text:"그 사이 내용이 바뀌었습니다. 현재 상태를 확인한 뒤 다시 시도하세요."},
    {kind:"outside",title:"Docker를 사용할 수 없습니다",text:"Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행한 뒤 다시 시도하세요."},
    {kind:"unsure",title:"처리됐는지 확인하지 못했습니다",text:"이미 처리됐을 수 있습니다. 다시 하기 전에 현재 상태를 확인하세요."},
    {kind:"defect",title:"CCC 내부 오류",text:"사용자의 잘못이 아닙니다. 이 번호로 서버 기록에서 원인을 찾을 수 있습니다.",incident:"4821-0937",copy:"번호: 4821-0937"},
    {kind:"info",text:"이 프로필은 아직 로그인하지 않았습니다."},
];
const longPath = "C:\\Users\\someone\\Projects\\a-folder-with-a-very-long-name-that-has-no-space-in-it\\.claude\\worktrees\\another-long-name";
const longCommand = 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"';
const tell = (content: NoticeContent) => { const close: () => void = toast(notice(content,{again:() => close(),check:() => close()}),
    {stay:true,key:content.kind}); };
const name = input({value:"feature/"}), nameField = field("새 브랜치",name,{hint:"기준 브랜치에서 만듭니다."});
const tabPanel = h("div",{class:"ui-empty"},"변경"), views = tabs("Git 화면",
    [{id:"changes",label:"변경",count:3},{id:"history",label:"기록"},{id:"branches",label:"브랜치"}],{panel:tabPanel,onselect:id => { tabPanel.textContent = id; }});
const opener = iconButton("more","프로젝트 메뉴");
const askName = () => form({title:"브랜치 만들기",about:"",action:"만들기",body:[nameField.root],
    failed:error => notice({kind:"outside",title:"Git이 작업을 끝내지 못했습니다",text:String((error as {text: string}).text)}),
    opened:main => { name.oninput = () => { nameField.error(""); main({blocked:name.value ? "" : "브랜치 이름을 입력하세요."}); }; },
    async submit() { await wait(2500); if (/\s/.test(name.value)) nameField.error("공백은 쓸 수 없습니다."); throw Object.assign(new Error("example"),
        {text:"예시: 저장소가 잠겨 있습니다."}); }});
const words = input({label:"비교할 값",placeholder:"눌러서 고르거나 직접 쓰기"});
suggest(words,() => [{value:"{{event.title}}",label:"이슈 제목"},{value:"{{event.author}}",label:"작성자"},{value:"{{steps.a.answer}}",label:"답변"}]);
const file = fileField({accept:".json"});
const unbroken = "feature/" + "a_very_long_branch_name_".repeat(8) + "끝", longOpener = iconButton("more","긴 이름의 메뉴");
/** Each press takes one away, like a list that is read anew after a change. */
let left = ["하나","둘","셋"];
const search = input({type:"search",label:"목록 검색"}), shrinking = h("div",{class:"gallery-line",attrs:{role:"list"}});
const shrink = () => keepFocus(shrinking,search,() => { shrinking.replaceChildren(...left.map(name => button(name + " 삭제",() => { left = left.filter(n => n !== name); shrink(); },{data:{key:name}}))); });
shrink();
/** Answers come in the middle of a press. */
let presses = 0;
const answering = h("div",{class:"gallery-line"}), answers = lateDrawing(answering,() => {
    answering.replaceChildren(button("눌림 " + presses,() => { presses++; answers.now(); },{data:{key:"press"}}));
});
answers.now();
setInterval(() => answers.late(),100);
const molecules = [
    part("lateDrawing",answering),
    part("keepFocus",search,shrinking),
    part("without a space",h("div",{class:"gallery-tight"},checkbox(unbroken),toggle(unbroken),field(unbroken,input({value:unbroken}),{hint:unbroken,error:unbroken}).root,
        section(unbroken,[],{actions:[button("추가")]}),empty(unbroken,{title:unbroken}),choice("이름",[{value:"a",label:unbroken},{value:"b",label:"짧은 이름"}],{name:"gallery-long"}).root,
        line(select([{value:"a",label:unbroken},{value:"b",label:"main"}],{label:"긴 브랜치",value:"a"}),longOpener))),
    part("select",line(select([{value:"docker",label:"Docker 컨테이너"},{value:"local",label:"이 컴퓨터"},{value:"x",label:"원격 실행",blocked:"플러그인이 꺼져 있음"}],
        {label:"실행 위치",value:"local"}),select([{value:"default",label:"default"}],{label:"프로필",value:"work",missing:"사용할 수 없음"}),
        select([{value:"claude",label:"Claude",logo:"claude"},{value:"codex",label:"Codex",logo:"codex"}],{label:"도구"}))),
    part("suggest",wide(words)),
    part("field",wide(field("이름",input({value:"app"}),{hint:"목록에 표시됩니다."}).root,
        field("브랜치",input({value:"a b"}),{hint:"기준에서 새로 만듭니다.",error:"공백은 쓸 수 없습니다."}).root,
        field("실행 위치",select([{value:"docker",label:"Docker 컨테이너"},{value:"local",label:"이 컴퓨터"}])).root,
        field("시각",clock({value:"09:00"})).root,field("설정 파일",file.control,{around:file.root}).root)),
    part("notice",wide(...failures.map(f => notice(f,{again:() => wait(),check:() => wait(),
        ...(f.kind === "state" ? {next:{label:"실행 환경 열기",run() { /* example */ }}} : {})}))),
        ...failures.map(f => notice(f,{again:() => wait(),check:() => wait(),
            ...(f.kind === "state" ? {next:["디스크 내용으로 바꾸기","내 편집으로 덮어쓰기"].map(label => ({label,run() { /* example */ }}))} : {})},{strip:true}))),
    part("toast",line(button("알림",() => { toast("저장했습니다."); }),...failures.slice(0,5).map(f => button(f.kind,() => tell(f))))),
    part("dialog",line(button("입력 대화상자",() => { void askName(); }),button("긴 내용",() => { void dialog("한칸도띄우지않은아주긴이름의프로젝트와" + longPath,close => [h("p",{},"아래 폴더에 설치합니다: " + longPath),
            code(longCommand,"명령"),effects([{text:longPath + "을 지웁니다.",tone:"bad"}]),field("폴더",input({value:longPath,code:true}),{hint:longPath}).root,
            h("div",{class:"ui-actions end"},button("취소",() => close()))]); }),
        button("확인",() => { void confirm({title:"세션을 종료할까요?",text:"실행 중인 명령이 중단됩니다.",action:"종료",danger:true,
            effects:effects([{text:"실행 중인 명령이 중단됩니다.",tone:"bad"},{text:"작업 사본의 파일은 그대로 남습니다.",tone:"good"}])}); }),
        button("긴 양식",() => { void form({title:"긴 양식",about:"",action:"저장",body:Array.from({length:16},(_,i) => field("칸 " + (i + 1),input({value:"값"})).root),
            failed:() => notice(failures[2]),submit() { throw new Error("example"); }}); }),
        button("목록이 있는 대화상자",() => { void dialog("목록이 있는 대화상자",() => {
            const inside = iconButton("more","안의 메뉴"), box = h("div",{data:{key:"dialog-context"}},inside,select([{value:"a",label:"하나"},{value:"b",label:"둘"}],{label:"고르기"}));
            menu(inside,() => [{label:"이름 바꾸기",run() { /* example */ }}]);
            contextMenu(box,() => [{label:"오른쪽 클릭 항목",run() { /* example */ }}]);
            return [box];
        }); }),
        input({label:"보낼 말",placeholder:"Enter를 누르면 묻습니다"}),
        button("칸 없는 양식",() => { void form({title:"칸 없는 양식",about:"",action:"만들기",body:[button("다른 곳에서 하기")],failed:() => undefined}); }),
        button("이어지는 양식",() => { void form({title:"첫 양식",about:"",action:"계속",body:[field("이름",input({value:"app"})).root],failed:() => undefined})
            .then(next => next && form({title:"둘째 양식",about:"",action:"만들기",body:[h("p",{},"이렇게 만듭니다.")],failed:() => undefined})); }),
        button("넓은 대화상자",() => { void dialog("변경 내용",close => [table(["항목","현재","변경"],[["도구","claude","codex"]],"변경"),
            h("div",{class:"ui-actions end"},button("닫기",() => close()))],{wide:true}); }))),
    part("menu",line(opener)),
    part("select (quiet)",line(select([{value:"claude",label:"Claude",logo:"claude"},{value:"codex",label:"Codex",logo:"codex"},{value:"antigravity",label:"Antigravity",logo:"antigravity",blocked:"설치되어 있지 않습니다."}],{label:"AI",quiet:true}),
        select([{value:"local",label:"이 컴퓨터"},{value:"docker",label:"Docker 컨테이너"}],{label:"실행 위치",value:"docker",quiet:true}))),
    part("tabs",views.root,tabPanel),
    part("row",row({title:"결제 오류 수정",detail:"실행 중",tone:"good",state:"실행 중",open() { /* example */ },selected:true}),
        row({title:long,detail:"12월 22일",tone:"wait",state:"확인 필요",open() { /* example */ },actions:[iconButton("close","닫기")]}),
        row({title:"다른 곳의 페이지",detail:"새 탭에서 열림",href:"https://example.org/"}),
        row({title:"좁은 목록의 줄",detail:"켜짐 · 모든 프로젝트 · 적용 전 변경 있음",tone:"good",state:"켜짐",stacked:true,open() { /* example */ }}),
        row({title:"누를 수 없는 줄",detail:badge("종료됨"),lead:icon("folder")}),
        ...[false,true].map(expanded => row({title:"src",expanded,open() { /* example */ }}))),
    part("code",wide(code(longCommand,"명령"))),
    part("effects",wide(effects([{text:"컨테이너를 새로 만듭니다.",tone:"wait"},{text:"세션 2개가 종료됩니다.",tone:"bad"},{text:"파일은 그대로 남습니다.",tone:"good"}]))),
    part("empty",empty("아직 세션이 없습니다.",{title:"세션",action:{label:"세션 시작",run() { /* example */ }}}),empty("조건에 맞는 항목이 없습니다.")),
    part("loading",...(["rows","tree","folders","text","form","choices","talk","fill"] as const).map(shape => wide(loading(undefined,shape))),working("AI가 만드는 중")),
    part("section",section("실행 환경",[row({title:"app",detail:"준비됨",tone:"good",state:"준비됨"})],{hint:"프로젝트마다 하나씩 있습니다.",actions:[button("추가")]}),
        h("div",{class:"gallery-tight"},section("보관한 대화와 프로젝트",[],{actions:[button("모두 다시 읽기"),button("정리")]}))),
    part("details",details("자세히",[h("p",{},"필요한 사람만 보는 내용")])),
    part("table",table(["이름","상태","마지막 사용"],[["app",badge("실행 중","good"),time(Date.UTC(2026,11,22,3,4))],[long,badge("종료됨"),"없음"]],"컨테이너")),
];
/** Asks on Enter, like a field for messages. */
document.addEventListener("keydown",event => {
    if (event.key !== "Enter" || (event.target as Element).ariaLabel !== "보낼 말") return;
    event.preventDefault();
    void confirm({title:"보낼까요?",action:"보내기"});
});
menu(longOpener,() => [{label:unbroken,run() { /* example */ }},{label:"삭제",blocked:unbroken,run() { /* example */ }}]);
menu(opener,() => [{label:"이름 바꾸기",icon:"editor",run() { toast("이름 바꾸기"); }},
    {label:"폴더 연결 해제",blocked:"마지막 폴더입니다.",run() { throw new Error("A blocked item ran."); }},{label:"보관",danger:true,run() { toast("보관"); }}]);

/** Made up. Each is a form that Claude Code or Codex writes into its conversations. */
const relayed = `<relay from="coordinator" session="session_1" current-time="2026-12-22T03:04:00Z">
  The messages below are picked by the coordinator session.
  <cited id="m1" author="coordinator" session="session_1" at="2026-12-22T03:00:00Z" where="timeline">
      **결제 화면을 고쳤습니다.** 정해 주실 것은 하나입니다.

      - **할인 쿠폰:** 한 번에 한 장만 쓰게 했습니다.
      - \`checkout.ts\`의 시험 12개가 통과했습니다.

      쿠폰을 여러 장 쓰게 할까요?
  </cited>
  <cited id="m2" author="user" name="A" at="2026-12-22T03:03:00Z" where="timeline" in_reply_to="m1">
      ㅇㅇ 세 장까지
  </cited>
  <note>
      The answer is about the coupons. Please allow three, and tell the user when it is installed.
  </note>
</relay>`;
const talkParts = ([["relay",relayed,"given"],["wake",'<wake reason="mention"><project id="p"><thread ts="t"><message trigger="true" from="human" id="1">오늘 배포한 것 정리해 줘</message></thread></project><system-note>12 minutes</system-note></wake>',"given"],
    ["cross-session",'Another Claude session sent a message:\n<cross-session-message from="uds:x" from-session="local_1" from-name="검색 고치기">\n검색 색인을 고쳐서 \`search-fix\` 브랜치에 올렸습니다. 시험은 **모두 통과**했습니다.\n</cross-session-message>\n\nThis came from another Claude session.',"given"],
    ["task","<task-notification>\n<task-id>b1</task-id>\n<status>failed</status>\n<summary>npm test (exit code 1)</summary>\n</task-notification>","given"],
    ["agent","<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent \"Check the texts\" came to rest</summary>\n<result>고칠 곳 두 곳을 찾았습니다.\n\n1. 저장 버튼\n2. 빈 화면</result>\n</task-notification>","given"],
    ["command","<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>결제 이야기만 남겨</command-args>",undefined],["output","<local-command-stdout>Compacted</local-command-stdout>",undefined],
    ["shell","<bash-input>git status</bash-input>\n<bash-stdout>On branch main</bash-stdout>",undefined],["pasted",'이 오류 왜 나는지 봐 줘\n<pasted_content id="1">\nTypeError: x is undefined\n    at pay (checkout.ts:12)\n</pasted_content id="1">',"typed"],
    ["not proven",relayed,undefined]] as const).map(([name,raw,proof]) => part("talk/wrapped: " + name,h("div",{class:"threads session-talk"},h("div",{class:"talk-log"},h("article",{class:"talk-entry talk-turn"},h("div",{class:"talk-wrapped"},...wrapped(raw,proof,text => [h("div",{class:"talk-bubble"},text)])))))));
const at = Date.UTC(2026,11,22,3,4), states: NoticeState[] = ["answered","delivering","delivered","unconfirmed","undelivered","closed"];
const nothing = () => { /* example */ }, none = {running:0,waiting:0}, some = {running:3,waiting:1};
const shown = (id: string, more: Partial<ShownSession> = {}): ShownSession => ({id,source:"ccc",mode:"pty",state:"running",title:"결제 오류 수정",label:"Codex 2",
    createdAt:at,origin:"agent",refs:{runtime:"codex"},...more});
const sessions = [shown("a",{activity:{state:"waiting",since:at}}),shown("b",{activity:{state:"working",since:at}}),shown("c",{activity:{state:"ready",since:at}}),shown("d"),
    shown("e",{state:"exited",exitCode:1,title:long}),shown("f",{state:"unknown"})];
const windows = [{label:"5시간",remaining:72,reset:at},{label:"주간",remaining:12}];
const containers = (Object.keys(containerStates) as ContainerState[]).map(state => {
    const status = containerStatus();
    status.show(state);
    return status.root;
}), preparing = containerStatus();
preparing.show("none",{action:"prepare",phase:"image",at},at + 12_000);
const domain = [
    part("accounts/usage",wide(remainingUsage({state:"ready",windows,checkedAt:at}),
        ...(Object.keys(usageProblems) as UsageState[]).map(state => remainingUsage({state,windows:[]})))),
    part("accounts/row",wide(accountRow({service:"Claude",name:"회사",detail:"세션 2개 실행 중",usage:{state:"ready",windows,checkedAt:at}}),
        accountRow({service:"Codex",name:long,status:"로그인 필요",text:"이 계정이 로그인되어 있지 않습니다. 다시 로그인하세요.",actions:[button("로그인")]}),
        accountRow({service:"Antigravity",usage:{state:"unsupported",windows:[]}}))),
    part("accounts/profile",profilePicker([{name:"default"},{name:"work",login:true}],{label:"프로필"}),
        profilePicker([{name:"default"}],{label:"삭제된 프로필",value:"old"})),
    part("environments/container",wide(...containers,preparing.root)),
    part("sessions/row",h("div",{class:"gallery-wide tree"},...sessions.flatMap((s,i) =>
        sessionRow(s,{depth:i % 3,work:i ? none : some,project:"p",open:nothing,rename:nothing,openWork:nothing})),orphansRow(some))),
    part("sessions/work",wide(pathBack([shown("up",{title:"상위 작업"})],sessions[0],nothing),workToggle(some,true,nothing),
        h("ul",{class:"work-list"},...sessions.map((s,i) => subtaskCard(s,{work:i ? none : some,open:nothing,pin:nothing,...(i < 4 ? {stop:nothing} : {result:"테스트 12개가 통과했습니다."})})),
            helperCard({id:"h",type:"Explore",state:"running"})))),
    ...talkParts,
    part("automation/run",line(...["queued","running","resumed","paused","failed","done","stopped","cancelled","answer","approval","limit","time","event",
        "unconfirmed"].map(status => runBadge({status})),runBadge({status:"event",wait:{reason:"event",cause:"login"}})),
        runRow({title:"배포 확인",status:"answer",at,open() { /* example */ }})),
    part("inbox/notice",wide(...(Object.keys(noticeKinds) as NoticeKind[]).map(kind => noticeHead({kind,state:"open",title:"배포할까요?",at})),
        ...states.map(state => wide(noticeHead({kind:"question",state,title:"배포할까요?",at}),noticeProgress(state))))),
    part("repositories/folder",wide(folderPlace({path:"/Users/me/app",state:"ready"},{title:"feature/login",marks:[badge("변경 3","wait")]}),
        folderPlace({path:"/Users/me/app",state:"ready"}),folderPlace({path:"/Users/me/app",state:"missing"}),folderPlace({path:"/Users/me/app",state:"replaced"}),folderPlace({path:"/Volumes/team/app",state:"away"}),
        folderPlace({path:"/Users/me/app",state:"ready",links:"source-missing"}),folderPlace({path:"/Users/me/app",state:"ready",links:"path-mismatch"}),
        folderPlace({path:"/Users/me/" + long,state:"ready",unreadable:true}))),
];
document.body.classList.add("gallery");
document.body.append(h("h1",{},"CCC 부품"),h("p",{class:"ui-quiet"},"모든 부품과 상태. 개발용 화면입니다."),h("h2",{},"1 Atoms"),...atoms,h("h2",{},"2 Molecules"),
    ...molecules,h("h2",{},"3 Domain parts"),...domain);
