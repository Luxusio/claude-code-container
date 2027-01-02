// The newer console of Windows does not draw again after a change of size, so the terminal has to wrap like it. scripts/daily/G55 tries it with a real one.
import { Terminal } from "@xterm/headless";
import { expect, it } from "vitest";
import { resizeLikeConsole } from "../terminal/domain/index.js";

const write = (term: Terminal, text: string) => new Promise<void>(done => term.write(text,done));
function look(term: Terminal) {
    const {baseY,cursorX,cursorY,viewportY} = term.buffer.active;
    return {rows:Array.from({length:term.rows},(_,y) => term.buffer.active.getLine(baseY + y)!.translateToString(true)),cursor:[cursorX,cursorY],follows:baseY === viewportY};
}
async function terminal(text: string, scrollback = 100, cols = 20, buildNumber = 26100, rows = 6) {
    const term = new Terminal({cols,rows,scrollback,allowProposedApi:true,reflowCursorLine:true,windowsPty:{backend:"conpty",buildNumber}});
    await write(term,text);
    return term;
}
const lines = (n: number) => Array.from({length:n},(_,i) => "row " + (i + 1) + "\r\n").join("");

it("leaves room at the bottom when long lines need fewer rows, and takes none back from above", async () => {
    for (const scrollback of [100,5]) {
        const term = await terminal(lines(20) + "a".repeat(30) + "\r\n> ",scrollback);
        expect(look(term)).toEqual({rows:["row 18","row 19","row 20","a".repeat(20),"a".repeat(10),"> "],cursor:[2,5],follows:true});
        resizeLikeConsole(term,40,6);
        expect(look(term)).toEqual({rows:["row 18","row 19","row 20","a".repeat(30),"> ",""],cursor:[2,4],follows:true});
        // The console says where the next letters go.
        await write(term,"\x1b[5;3Hdir");
        expect(look(term).rows[4]).toBe("> dir");
        resizeLikeConsole(term,20,8);
        expect(look(term)).toEqual({rows:["row 18","row 19","row 20","a".repeat(20),"a".repeat(10),"> dir","",""],cursor:[5,5],follows:true});
    }
});
it("wraps the line with the cursor too, and scrolls only when the cursor would leave the screen", async () => {
    const term = await terminal(lines(9) + "C:\\a folder> dir");
    resizeLikeConsole(term,10,6);
    expect(look(term)).toEqual({rows:["row 6","row 7","row 8","row 9","C:\\a folde","r> dir"],cursor:[6,5],follows:true});
    resizeLikeConsole(term,20,3);
    expect(look(term)).toEqual({rows:["row 8","row 9","C:\\a folder> dir"],cursor:[16,2],follows:true});
});
it("puts the cursor into the next row when the line just fills its rows", async () => {
    const term = await terminal(lines(9) + "C:\\a fold>");
    resizeLikeConsole(term,10,6);
    expect(look(term)).toEqual({rows:["row 6","row 7","row 8","row 9","C:\\a fold>",""],cursor:[0,5],follows:true});
    resizeLikeConsole(term,20,6);
    expect(look(term)).toEqual({rows:["row 6","row 7","row 8","row 9","C:\\a fold>",""],cursor:[10,4],follows:true});
});
it("puts the cursor behind Korean text wherever a wide letter does not fit at the end of a row", async () => {
    const text = "D:\\일> echo 가나다라 마바사a 아자차카타파하 거너더러 ab머버서어 저처커터퍼허";
    const term = await terminal("일".repeat(12) + "이삼",100,30);
    resizeLikeConsole(term,21,6);
    expect(look(term)).toMatchObject({rows:["일".repeat(10),"일일이삼","","","",""],cursor:[8,1]});
    for (const [from,to] of [[30,21],[21,30],[20,33],[33,20],[17,40],[40,17],[15,19],[19,15],[12,100],[100,13]] as const) for (let n = 1; n <= text.length; n++) {
        const term = await terminal(text.slice(0,n),100,from,26100,12), anew = await terminal(text.slice(0,n),100,to,26100,12);
        resizeLikeConsole(term,to,12);
        const {rows,cursor:[x,y]} = look(anew);
        expect([from,to,n,look(term)]).toEqual([from,to,n,{rows,cursor:x === to ? [0,y + 1] : [x,y],follows:true}]);
    }
});
it("finds the row of the cursor also at the bottom of the screen, where xterm has just removed rows", async () => {
    for (const scrollback of [100,5]) for (const [from,over,to] of [[20,20,37],[20,33,60],[31,24,45]] as const) for (let n = 1; n <= 65; n++) {
        const text = "C:\\a folder> " + "dir 가나 ".repeat(20).slice(0,n), term = await terminal(lines(12) + text,scrollback,from), anew = await terminal(lines(12) + text,scrollback,to);
        resizeLikeConsole(term,over,6); resizeLikeConsole(term,to,6);
        const rowsOf = (t: Terminal) => look(t).rows.slice(0,look(t).cursor[1] + 1).filter(r => /dir|가|나|folder/.test(r)), {cursor:[x]} = look(anew);
        expect([from,over,to,n,look(term).cursor[0],rowsOf(term)]).toEqual([from,over,to,n,x === to ? 0 : x,rowsOf(anew)]);
    }
});
it("leaves everything to the console of an earlier Windows, which draws again", async () => {
    const term = await terminal(lines(9) + "C:\\a fold>",100,20,19045), same = await terminal(lines(9) + "C:\\a fold>",100,20,19045);
    resizeLikeConsole(term,10,6); same.resize(10,6);
    expect(look(term)).toEqual(look(same));
});
it("a line that began above the screen is not joined again, because the console has forgotten its beginning", async () => {
    const term = await terminal("b".repeat(30) + "\r\n" + lines(4) + "> ");
    expect(look(term).rows[0]).toBe("b".repeat(10));
    resizeLikeConsole(term,40,6);
    expect(look(term)).toEqual({rows:["b".repeat(10),"row 1","row 2","row 3","row 4","> "],cursor:[2,5],follows:true});
});
it("leaves whoever scrolled up where they read, and a program with a screen of its own alone", async () => {
    const term = await terminal(lines(20) + "a".repeat(30) + "\r\n> ");
    term.scrollLines(-8);
    resizeLikeConsole(term,40,6);
    expect(look(term).follows).toBe(false);
    await write(term,"\x1b[?1049h\x1b[Hfull");
    resizeLikeConsole(term,20,8);
    expect(look(term).rows[0]).toBe("full");
});
