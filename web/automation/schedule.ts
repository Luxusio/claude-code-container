import { checkbox, field, h, input, select } from "../ui";
import type { JsonObject } from "./model";
import { group, offered, written } from "./values";

const days = ["일","월","화","수","목","금","토"];
/** When a rule starts by the clock. Changes `settings` in place. `redraw`: other fields are needed now. */
export function schedule(settings: JsonObject, changed: () => void, redraw: () => void) {
    const every = settings.every !== undefined;
    const text = (key: string) => (v: string) => { settings[key] = v; changed(); };
    function change(v: string) {
        if (v === "every") {
            delete settings.time;
            delete settings.days;
            settings.every = 60;
        } else {
            delete settings.every;
            settings.time = "09:00";
            settings.days = [1,2,3,4,5];
        }
        redraw();
    }
    // A document that somebody wrote may lack them. The server says so.
    const chosen = () => Array.isArray(settings.days) ? settings.days as number[] : [];
    const day = (name: string, n: number) => checkbox(name,{checked:chosen().includes(n),onchange(on) {
        settings.days = days.map((_,i) => i).filter(i => i === n ? on : chosen().includes(i));
        changed();
    }});
    const missed = [{value:"once",label:"켜졌을 때 마지막 한 번만 실행"},{value:"skip",label:"건너뛰기"}];
    return [
        field("주기",select([{value:"time",label:"정한 요일과 시각"},{value:"every",label:"일정한 간격"}],{value:every ? "every" : "time",onchange:change})).root,
        every ? field("간격(분)",input({type:"number",value:written(settings.every),oninput(v) { settings.every = Number(v); changed(); }})).root
            : field("시각",input({type:"time",value:written(settings.time),oninput:text("time")})).root,
        !every && h("div",{class:"wide"},group("요일",[h("div",{class:"auto-days"},...days.map(day))])),
        field("시간대",input({value:written(settings.zone),oninput:text("zone")})).root,
        field("놓친 실행",select(offered(missed,written(settings.missed)),{value:written(settings.missed),onchange:text("missed")})).root,
    ];
}
