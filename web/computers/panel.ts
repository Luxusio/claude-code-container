import { nameOfPrograms, type LinkState } from "../../src/computer/domain/index.js";
import type { PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import { rename } from "../app/rename";
import { button, h, icon, notice, setButton, timeText, toggle } from "../ui";
import { addIcons } from "../ui/atoms/icon";
import { askAddress, askComputer } from "./connect";
import "./panel.css";

addIcons({link:["M10 14a4.500 4.500 0 0 0 6.500 0l3-3a4.500 4.500 0 0 0-6.500-6.500l-1 1M14 10a4.500 4.500 0 0 0-6.500 0l-3 3a4.500 4.500 0 0 0 6.500 6.500l1-1"]});
interface Guest { id: string; name: string; since: number; seen?: number; connected: boolean }
interface Host { id: string; name: string; address: string; since: number; seen?: number; state: LinkState; /** Programs of it that this computer reaches at `here`. */ ports?: {there: number; here: number}[] }
interface State { /** The number of the last code that no longer counts. */ codeOver?: number; name: string; on: boolean; address?: string; problem?: string; guests: Guest[]; hosts: Host[]; awake?: boolean }
const minutes = (left: number) => { const seconds = Math.max(0,Math.ceil(left / 1000)); return Math.floor(seconds / 60) + "분 " + seconds % 60 + "초 남음"; };
/** What stands below the name of a computer. */
const seenText = (seen: number | undefined) => seen === undefined ? "아직 연결되지 않음" : "마지막 연결 " + timeText(seen);
const hostText = ({state,seen}: Host) => state === "connected" ? "연결됨" : state === "removed" ? "그 컴퓨터에서 연결을 해제함" : state === "away" ? "연결할 수 없음" + (seen === undefined ? "" : " · " + seenText(seen)) : "연결하는 중";

/** Who may use this computer, and which ones this one uses. */
export const mount: PanelModule["mount"] = (root,app) => {
    const problem = h("div",{class:"ui-stack"}), body = h("div",{class:"general",hidden:true}), wrong = h("div",{hidden:true});
    root.append(problem,body);
    const allow = toggle("다른 컴퓨터의 연결 허용",{onchange:on => save("다른 컴퓨터의 연결 허용","computerAllow",{on},on ? "켰습니다." : "껐습니다.")});
    const awake = toggle("다른 컴퓨터가 연결된 동안 절전 모드로 바꾸지 않기",{onchange:on => save("절전 모드","computerAwake",{on},on ? "켰습니다." : "껐습니다.")});
    const line = (name: string, value: HTMLElement, ...more: (HTMLElement | undefined)[]) => h("div",{class:"computer-line"},h("span",{class:"name"},name),value,...more);
    const copy = (what: string, text: () => string) => button("복사",() => navigator.clipboard.writeText(text()).then(() => app.say(what + " 복사했습니다."),() => app.say("복사하지 못했습니다. 직접 옮겨 적으세요.","error")),{kind:"quiet"});
    const name = h("span",{class:"value"}), address = h("span",{class:"value"}), code = h("span",{class:"value big"}), left = h("small",{class:"ui-quiet"});
    const nameLine = line("이름",name,button("바꾸기",event => rename(app,{title:"이 컴퓨터의 이름",about:"computer",name:name.textContent,back:event.currentTarget as Element,submit:async name => { await change("computerName",{name}); }}).then(() => undefined),{kind:"quiet",data:{key:"computer:name"}}));
    const addressLine = line("주소",address,copy("주소를",() => address.textContent)), codeCopy = copy("연결 코드를",() => code.textContent), more = button("코드 보기",() => showCode(),{kind:"quiet"});
    const codeLine = line("연결 코드",code,left,codeCopy,more), add = h("div",{class:"computer-line"},button("컴퓨터 추가",() => askComputer(app).then(read),{kind:"quiet",icon:"plus"}));
    const first = h("div",{class:"controls"},allow,wrong,nameLine,addressLine,codeLine,add), second = h("div",{class:"controls"},awake);
    body.append(first,second);

    let state: State | undefined, visible = false, until = 0, isLate = false, number = 0, asked = false, timer = 0;
    const reading = createReading(app), all = reading.reader({of:() => "all",place:problem,events:["computer.changed"],read:(_all,signal) => app.request<State>("computerState",{},signal),draw});
    const read = () => { void all.refresh(); };
    const change = (action: string, params: object) => all.during(() => app.change({about:"컴퓨터 연결",done:() => undefined,run:send => send(action,params)}));
    async function save(about: string, action: string, params: object, done: string) {
        try { await all.during(() => app.change({about,done:() => done,run:send => send(action,params)})); }
        catch (error) { app.failed(error); return false; }
    }
    /** The code exists only while it is seen here. */
    async function showCode() {
        if (!visible || !state?.on || asked) return;
        asked = true;
        try {
            const given = await app.request<{code: string; left: number; number?: number}>("computerCode");
            code.textContent = given.code;
            until = Date.now() + given.left;
            isLate = false;
            number = given.number ?? 0;
            tick();
        } catch (error) { app.failed(error); }
        finally { asked = false; }
    }
    function tick() {
        clearTimeout(timer);
        const rest = until - Date.now(), shown = until > 0 && rest > 0 && !!state?.on;
        // It has run out in front of the user, who would only see it vanish.
        isLate ||= until > 0 && rest <= 0;
        codeCopy.hidden = !shown;
        more.hidden = shown;
        left.hidden = !shown && !isLate;
        left.textContent = shown ? minutes(rest) : isLate ? "시간이 지나 더 쓸 수 없습니다." : "";
        if (!shown) { until = 0; code.textContent = ""; }
        setButton(more,{label:isLate ? "새 코드 보기" : "코드 보기"});
        if (shown && visible) timer = window.setTimeout(tick,1000);
    }
    async function part({id,name,state}: {id: string; name: string; state?: LinkState}, action: string, text: string) {
        if (state === "removed" || await app.confirm({title:name + "의 연결을 해제할까요?",text,action:"연결 해제",danger:true})) await change(action,{id}).catch(app.failed);
    }
    const entry = (sign: string, {id,name}: {id: string; name: string}, text: string, ...actions: HTMLElement[]) =>
        h("div",{class:"computer-line",data:{computer:id}},icon(sign),h("div",{},h("span",{class:"ui-clip"},name),h("small",{class:"ui-quiet"},text)),...actions);
    function draw(value: State | undefined) {
        body.hidden = !value;
        if (!value) return;
        state = value;
        allow.querySelector("input")!.checked = value.on;
        awake.querySelector("input")!.checked = value.awake ?? true;
        name.textContent = value.name;
        address.textContent = value.address ?? "";
        addressLine.hidden = !value.address;
        // Whoever has connected needs no name, address or code.
        nameLine.hidden = !value.on && !value.hosts.length && !value.guests.length;
        codeLine.hidden = !value.on || !!value.problem;
        second.hidden = !value.on;
        wrong.hidden = !value.problem;
        wrong.replaceChildren(...(value.problem ? [notice({kind:"outside",text:value.problem})] : []));
        const rows = [...value.guests.map(g => entry("laptop",g,g.connected ? "연결됨" : seenText(g.seen),
                button("연결 해제",() => part(g,"computerDismiss",g.name + "에서 이 컴퓨터를 더 볼 수 없습니다. 열려 있는 화면도 바로 닫힙니다. 다시 연결하려면 새 연결 코드가 필요합니다."),{data:{key:"dismiss:" + g.id}}))),
            ...value.hosts.map(o => entry("monitor",o,hostText(o),...(o.state === "away" ? [button("연결 주소 수정",() => askAddress(app,o).then(() => undefined),{kind:"quiet"})] : []),...(o.state === "removed" ? [button("다시 연결",() => askComputer(app,o.address).then(() => undefined))] : []),
                button(o.state === "removed" ? "목록에서 지우기" : "연결 해제",() => part(o,"computerRemove","왼쪽 목록에서 " + o.name + "의 프로젝트가 사라집니다. 그 컴퓨터의 프로젝트와 대화는 그대로 남습니다."
                    + (o.state === "away" ? " 지금은 연결할 수 없어, 다시 연결할 수 있을 때 그쪽 목록에서도 지웁니다. 바로 지우려면 그 컴퓨터에서 연결을 해제하세요." : "")),{data:{key:"remove:" + o.id}}))),
            ...value.hosts.flatMap(o => (o.ports ?? []).map(p => entry("link",{id:o.id,name:o.name + "의 " + p.there + "번 포트"},nameOfPrograms(o.id) + ":" + p.here + " 주소로 열어 둠",
                button("닫기",() => change("computerPortClose",{id:o.id,port:p.there}).catch(app.failed),{data:{key:"port:" + o.id + ":" + p.there}}))))];
        for (const old of first.querySelectorAll("[data-computer]")) old.remove();
        add.before(...rows);
        // The code was used, or the door was closed.
        if (!value.on || number && (value.codeOver ?? 0) >= number) { until = 0; isLate = false; }
        tick();
        // Nobody is connected yet, so this is what the user came for.
        if (value.on && !value.problem && !value.guests.length && !until) void showCode();
    }
    return reading.panel({setVisible(next) { visible = next; if (next) tick(); else clearTimeout(timer); },dispose() { clearTimeout(timer); }});
};
