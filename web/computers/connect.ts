import type { App } from "../app/contract";
import { RequestError } from "../app/contract";
import type { Computer } from "../app/computers";
import { explain } from "../app/errors";
import { failure } from "../app/failure";
import { bare, field, form, h, icon, input, loading } from "../ui";
import "./panel.css";

interface Found { id: string; name: string; address: string; connected: boolean }
/** A refusal that one field of the form can answer stands at that field. */
const atField = (error: unknown) => error instanceof RequestError && error.kind === "input" ? {name:(error.details as {field?: string} | undefined)?.field,text:explain(error)?.text ?? ""} : undefined;

/** Connects another computer with the code that it shows. `known`: the address of one that was connected before. */
export async function askComputer(app: App, known?: string) {
    let chosen: string | undefined, found: Found[] | undefined, isByAddress = known !== undefined, isOpen = true, main: (state: {blocked?: string}) => void = () => { /* until the dialog is there */ };
    const address = input({label:"이름이나 주소",placeholder:"예: 10.20.3.15",max:300,value:known ?? "",oninput:changed}), code = input({label:"연결 코드",placeholder:"예: K7QF-9MXA",max:20,oninput:changed});
    const shownAddress = field("이름이나 주소",address), shownCode = field("연결 코드",code,{hint:"그 컴퓨터의 CCC에서 계정 및 설정 › 컴퓨터를 열고 ‘다른 컴퓨터의 연결 허용’을 켜면 나옵니다."}), list = h("div",{class:"computer-pick",attrs:{role:"radiogroup","aria-label":"연결할 컴퓨터"}});
    code.autocomplete = address.autocomplete = "off";
    code.autofocus = known !== undefined;
    code.spellcheck = address.spellcheck = false;
    code.classList.add("computer-code");
    const wanted = () => chosen ?? address.value.trim();
    function changed() {
        shownAddress.error();
        shownCode.error();
        complete();
    }
    function complete() {
        main({blocked:!wanted() ? "연결할 컴퓨터를 고르거나 주소를 입력하세요." : !code.value.trim() ? "연결 코드를 입력하세요." : ""});
    }
    function draw() {
        const line = (id: string, name: string, sign: string, on: boolean, press: () => void, detail?: string) => bare({data:{found:id},attrs:{role:"radio","aria-checked":String(on)},onclick:() => { press(); changed(); draw(); }},
            icon(sign),h("span",{class:"clip"},name),detail && h("small",{},detail),on && icon("check"));
        const others = (found ?? []).filter(f => !f.connected), alike = (name: string) => others.filter(f => f.name === name).length > 1;
        shownAddress.root.hidden = chosen !== undefined;
        list.hidden = found !== undefined && !others.length;
        list.replaceChildren(...(found ? [...others.map(f => line(f.id,f.name,"monitor",chosen === f.address,() => { chosen = f.address; isByAddress = false; code.focus(); },alike(f.name) ? f.address : undefined)),
            line("","이름이나 주소로 찾기","search",chosen === undefined,() => { chosen = undefined; isByAddress = true; shownAddress.root.hidden = false; address.focus(); })] : [loading("가까운 컴퓨터를 찾는 중")]));
    }
    /** Whoever comes here first goes to the other computer then, and allows it there. */
    async function search() {
        while (isOpen) {
            const all = (await app.request<{found: Found[]}>("computerSearch").catch(() => undefined))?.found ?? found ?? [];
            if (!isOpen) return;
            // One question to the network can get lost, so nobody goes from the list again. The answers come in any order, and what
            // stands in the list stays at its place: somebody may be about to press it.
            const known = found ?? [], next = [...known.map(f => all.find(a => a.id === f.id) ?? f),...all.filter(a => !known.some(f => f.id === a.id))];
            if (found === undefined || JSON.stringify(next) !== JSON.stringify(found)) {
                const before = known.find(f => f.address === chosen)?.id, isFirst = found === undefined;
                found = next;
                if (before !== undefined) chosen = next.find(f => f.id === before && !f.connected)?.address;
                // Whoever is about to write an address, or chose to, is not taken away from it. With the first answer nobody is yet.
                else if (!isByAddress && !address.value && (isFirst || document.activeElement !== address)) { chosen = next.find(f => !f.connected)?.address; if (chosen !== undefined && !code.value) code.focus(); }
                // The rows are drawn anew, and one of them may have the keyboard.
                const at = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.found : undefined;
                draw();
                if (at !== undefined) [...list.children].find((row): row is HTMLElement => row instanceof HTMLElement && row.dataset.found === at)?.focus();
                complete();
            }
            await new Promise(done => setTimeout(done,2000));
        }
    }
    if (known === undefined) void search(); else found = [];
    draw();
    return form({title:known === undefined ? "컴퓨터 추가" : "다시 연결",about:"",action:"연결",body:[list,shownAddress.root,shownCode.root],opened(own) { main = own; changed(); },
        failed(error) {
            const at = atField(error);
            if (at?.name !== "code" && at?.name !== "address") return failure(app,error);
            if (at.name === "address") { chosen = undefined; isByAddress = true; draw(); }
            (at.name === "code" ? shownCode : shownAddress).error(at.text);
            (at.name === "code" ? code : address).focus();
            return undefined;
        },
        submit:() => app.change({about:"컴퓨터 추가",done:() => "연결했습니다.",run:send => send("computerConnect",{address:wanted(),code:code.value})})}).finally(() => { isOpen = false; });
}
export function askAddress(app: App, {id,name,address}: Pick<Computer,"id" | "name" | "address">) {
    const control = input({value:address,max:300}), shown = field("이름이나 주소",control,{hint:"그 컴퓨터의 CCC에서 계정 및 설정 › 컴퓨터를 열면 나옵니다."});
    control.required = true;
    control.spellcheck = false;
    return form({title:name + "의 연결 주소",about:id,action:"저장",body:[shown.root],failed(error) {
        const at = atField(error);
        if (!at) return failure(app,error);
        shown.error(at.text);
        return undefined;
    },submit:() => app.change({about:name + "의 연결 주소",done:() => "저장했습니다.",run:send => send("computerAddress",{id,address:control.value})})});
}
