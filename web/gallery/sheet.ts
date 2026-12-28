import "../ui/tokens/tokens.css";
import "../ui/tokens/work-tokens.css";
import "../app/app.css";
import "../app/icons";
import "./sheet.css";
import { badge, button, checkbox, choice, clock, code, dot, field, fileField, h, iconButton, input, meter, notice, row, select, tabs, textarea, toggle, type Child } from "../ui";
import { showTip } from "../ui/atoms/tip";

// One picture of the parts, by layer: `node scripts/ui-gallery.mjs`, then /sheet. For showing them to somebody.
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "dark";
const nothing = () => { /* example */ };
const cell = (name: string, ...children: Child[]) => h("div",{class:"sheet-cell"},h("small",{},name),h("div",{},...children));
const layer = (name: string, note: string, ...cells: Child[]) => h("section",{class:"sheet-layer"},h("header",{},h("h2",{},name),h("p",{},note)),h("div",{class:"sheet-cells"},...cells));
const swatch = (name: string) => { const made = h("i"); made.style.background = `var(--${name})`; return made; };
const tools = [{value:"claude",label:"Claude",logo:"claude"},{value:"codex",label:"Codex",logo:"codex"},{value:"antigravity",label:"Antigravity",logo:"antigravity",blocked:"설치되어 있지 않습니다"}];
const open = select(tools,{label:"AI",value:"claude"}), tipped = iconButton("graph","세션 관계"), wrong = field("브랜치",input({value:"결제 수정"}),{error:"공백은 쓸 수 없습니다."});
const words = textarea({rows:2,placeholder:"무엇을 할까요?",label:"할 일"});
const some = checkbox("일부"), fixed = (checked: boolean) => { const made = checkbox(checked ? "고정" : "못 고름",{checked}); made.querySelector("input")!.disabled = true; return made; };
some.querySelector("input")!.indeterminate = true;
document.body.classList.add("gallery-sheet");
document.body.append(
    layer("디자인 값","색, 글자, 간격, 모서리",cell("바탕",h("div",{class:"sheet-swatches"},...["bg","bg-side","bg-group","chip","active"].map(swatch))),cell("글자와 뜻",h("div",{class:"sheet-swatches"},...["text","muted","green","yellow","red","blue"].map(swatch))),
        cell("글자 크기",h("div",{class:"sheet-type"},h("b",{},"제목"),h("strong",{},"소제목"),h("span",{},"본문"),h("small",{},"설명")))),
    layer("Atoms","더 나눌 수 없는 부품",
        cell("버튼",button("시작",undefined,{kind:"main"}),button("다시 읽기"),button("삭제",undefined,{kind:"danger"}),button("닫기",undefined,{kind:"quiet"})),
        cell("아이콘 버튼과 말풍선",h("div",{class:"sheet-tipped"},tipped)),
        cell("입력",input({label:"이름",value:"결제 오류 수정"})),
        cell("스위치",h("div",{class:"sheet-line"},toggle("알림",{checked:true}),toggle("소리"))),cell("체크박스",h("div",{class:"sheet-line"},checkbox("월",{checked:true}),checkbox("화"),some,fixed(true),fixed(false))),
        cell("남은 양",meter(72,{label:"5시간"}),meter(12,{label:"주간",low:true})),cell("상태",dot("good"),badge("실행 중","good"),badge("확인 필요","wait"),badge("실패","bad"))),
    layer("Molecules","부품을 묶어 한 가지 일을 하는 것",
        cell("드롭다운",open),cell("시각",clock({value:"09:00",label:"시각"})),cell("파일",fileField({accept:""}).root),
        cell("",h("div",{class:"sheet-room"})),cell("명령과 주소",code("curl -fsSL https://chatgpt.com/codex/install.sh | sh","명령")),cell("탭",tabs("보기",[{id:"a",label:"변경",count:3},{id:"b",label:"기록"}],{onselect:nothing}).root),
        cell("입력 칸과 오류",wrong.root),cell("고르기",choice("도구",tools.slice(0,2),{name:"sheet",value:"claude"}).root)),
    layer("Organisms","화면의 한 부분",
        cell("알림",notice({kind:"outside",title:"Docker를 사용할 수 없습니다",text:"Docker를 실행한 뒤 다시 시도하세요."},{again:nothing})),
        cell("목록",...[["결제 오류 수정","good","실행 중"],["로그인 화면","wait","답변 필요"]].map(([title,tone,state]) => row({title,detail:state,tone:tone as "good",state,open:nothing}))),
        cell("대화상자",h("div",{class:"ui-dialog sheet-dialog"},h("h2",{},"할 일 추가"),words,h("div",{class:"ui-actions end"},button("취소"),button("추가",undefined,{kind:"main"}))))));
requestAnimationFrame(() => { showTip(tipped,"세션 관계"); });
