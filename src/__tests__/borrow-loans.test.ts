// The rules of lending, with a stand-in for the browser. The real one is in borrow-browser.test.ts.
import { expect, it, vi } from "vitest";
import { browserKind } from "../borrow/application/kinds.js";
import { createLoans } from "../borrow/application/loans.js";
import { complete, drop, isClipboard, isLooking, keyOf, nameFor, siteOf, wrongIn, type Browser, type Note, type Step } from "../borrow/domain/index.js";
import type { Keep, LoanPorts, Running } from "../borrow/ports/index.js";

const one: Browser = {id:"b1",name:"shop.example",address:"https://shop.example/",at:1,agreed:[]};
const holder = (session: string, project = "p1") => ({project,session,local:false});
const wish = {address:"https://shop.example/orders",reason:"보려고"};
const never = new AbortController().signal;

function setUp({browsers = [structuredClone(one)],inUse = false,startFails = false,full}: {browsers?: Browser[]; inUse?: boolean; startFails?: boolean; full?: Error} = {}) {
    const cards: {id: string; session: string; tool: string; about: Record<string,string>; decided(allow: boolean, keep?: Keep): void}[] = [], told: {session: string; text: string}[] = [], reported: unknown[] = [], changed = vi.fn(), notes: Note[] = [], opened: string[] = [], done: Step[][] = [];
    let gone: (() => void) | undefined, over: (() => void) | undefined, ids = 0, closed = 0, held: Promise<void> | undefined, isMute = false;
    const running: Running = {
        open:async address => { opened.push(address); },
        see:async tab => ({address:opened.at(-1) ?? "",title:"",text:"tab " + (tab ?? 0),picture:Buffer.from("p")}),
        plan:async steps => ({steps:steps.map(({do:action,text}) => ({do:action,text})),pictures:[Buffer.from("card")],size:{width:2,height:1},address:opened.at(-1)!,run:async () => { await held; done.push(steps); return {done:steps.length}; }}),
        shows:() => undefined,log:() => ["error: x"],close:async () => { closed++; },
    };
    const ports: LoanPorts = {
        browsers:() => browsers,
        agree:(browser,project,address) => { browsers.find(b => b.id === browser)!.agreed.push({project,address}); },
        inUse:async () => inUse,
        start:async (_browser,_may,ended) => { gone = ended; if (startFails) throw new Error("no window"); return running; },
        ask(of,id,tool,about,decided) { if (isMute) return false; cards.push({id,session:of.session,tool,about,decided}); return true; },
        withdraw(_of,id) { const at = cards.findIndex(c => c.id === id); if (at >= 0) cards.splice(at,1); },
        tell({session},text) { if (full) throw full; told.push({session,text}); },
        note:note => { notes.push(note); },forget:session => { notes.splice(0,notes.length,...notes.filter(n => n.session !== session)); },
        changed,id:() => "id" + ++ids,
        patience:signal => new Promise(end => { over = end; signal.addEventListener("abort",() => { end(); }); }),
        report:error => { if (error !== full) throw error; reported.push(error); },
    };
    const loans = createLoans(ports,browserKind);
    const card = async () => { await vi.waitFor(() => { expect(cards.length).toBeGreaterThan(0); }); return cards.shift()!; };
    return {loans,cards,told,changed,reported,notes,opened,done,card,browsers,wait:() => { over!(); },leave:() => { gone!(); },closed:() => closed,mute:() => { isMute = true; },/** Steps wait until the answer is called. */ slow() { let go: () => void; held = new Promise(end => { go = end; }); return () => { go(); }; },
        async lent(session = "s1") { const got = loans.borrow(holder(session),wish,never); (await card()).decided(true); return got; }};
}
const tap: Step[] = [{do:"tap",ref:"e1"}];

it("opens nothing before the user agrees, and then only the address they agreed to", async () => {
    const {loans,card,opened} = setUp(), first = loans.borrow(holder("s1"),wish,never), asked = await card();
    expect(asked).toMatchObject({tool:"device_borrow",about:{address:wish.address,place:"https://shop.example",reason:"보려고"}});
    expect(opened).toEqual([]);
    asked.decided(true);
    expect(await first).toMatchObject({state:"open",address:wish.address});
    const two = loans.borrow(holder("s1"),{...wish,address:"https://shop.example/two"},never), page = await card();
    expect(page.about.more).toBe("page");
    page.decided(true);
    expect(await two).toMatchObject({state:"open"});
    expect(await loans.borrow(holder("s1"),wish,never)).toMatchObject({state:"open"});
    const other = loans.borrow(holder("s1"),{...wish,address:"https://bank.example/"},never), second = await card();
    expect(second.about).toMatchObject({place:"https://bank.example",more:"place"});
    second.decided(false);
    expect(await other).toMatchObject({state:"refused"});
    expect(opened).toEqual([wish.address,"https://shop.example/two",wish.address]);
    // The no was about the other site.
    expect(await loans.see("s1")).toMatchObject({state:"open"});
});
it("remembers a yes for the project and the address, not for others", async () => {
    const {loans,card,cards} = setUp(), first = loans.borrow(holder("s1"),wish,never);
    (await card()).decided(true,"project");
    await first;
    await loans.giveBack("s1");
    expect(await loans.borrow(holder("s2"),wish,never)).toMatchObject({state:"open"});
    await loans.giveBack("s2");
    void loans.borrow(holder("s3","p2"),wish,never);
    expect((await card()).session).toBe("s3");
    expect(cards).toEqual([]);
});
it("carries out a tap only after a yes, and scrolls without one", async () => {
    const {loans,card,cards,done,lent} = setUp();
    await lent();
    expect(await loans.act("s1",[{do:"scroll",text:"down"}],"보려고",never)).toMatchObject({state:"done"});
    expect(cards).toEqual([]);
    const no = loans.act("s1",tap,"주문",never), first = await card();
    expect(loans.picture("s1",first.id,0)?.toString()).toBe("card");
    expect(loans.picture("s2",first.id,0)).toBeUndefined();
    first.decided(false);
    expect(await no).toMatchObject({state:"refused"});
    expect(done).toHaveLength(1);
    const yes = loans.act("s1",[...tap,{do:"scroll",text:"up"}],"주문",never);
    (await card()).decided(true);
    expect(await yes).toMatchObject({state:"done",done:2});
    expect(done).toHaveLength(2);
});
it("tells a late decision as a message, without words of the page", async () => {
    const {loans,card,told,wait,done,lent} = setUp();
    await lent();
    const act = loans.act("s1",tap,"주문",never), asked = await card();
    wait();
    expect(await act).toMatchObject({state:"asked"});
    expect(await loans.act("s1",tap,"다른 일",never)).toMatchObject({state:"refused",why:expect.stringContaining("not done and not asked")});
    expect(await loans.act("s1",[{do:"scroll",text:"up"}],"보기",never)).toMatchObject({state:"refused"});
    expect(loans.holder("b1")).toMatchObject({waits:true});
    expect(done).toEqual([]);
    asked.decided(true);
    await vi.waitFor(() => { expect(told).toHaveLength(1); });
    expect(told[0].text).toContain("borrowed_see");
    expect(told[0].text).toContain("주문");
    expect(told[0].text).not.toContain("tab 0");
    expect(done).toHaveLength(1);
});
it("gives a browser to one session at a time, also while the first still waits for the user", async () => {
    const {loans,card,notes,closed} = setUp(), first = loans.borrow(holder("s1"),wish,never);
    expect(await loans.borrow(holder("s2"),wish,never)).toMatchObject({state:"in use"});
    const asked = await card();
    asked.decided(false);
    await first;
    expect(notes).toEqual([]);
    const second = loans.borrow(holder("s2"),wish,never);
    (await card()).decided(true);
    await second;
    expect(loans.holder("b1")).toEqual({project:"p1",session:"s2",has:true});
    expect(notes).toEqual([{session:"s2",project:"p1",browser:"b1"}]);
    await loans.sessionEnded("s2");
    expect(closed()).toBe(1);
    expect(notes).toEqual([]);
    expect(loans.holder("b1")).toBeUndefined();
});
it("takes everything away at once when the user takes the browser back or closes it", async () => {
    const {loans,card,cards,told,leave,lent} = setUp();
    await lent();
    void loans.act("s1",tap,"주문",never);
    await vi.waitFor(() => { expect(cards).toHaveLength(1); });
    await loans.takeBack("b1");
    expect(cards).toEqual([]);
    expect(await loans.act("s1",tap,"주문",never)).toMatchObject({state:"refused",why:expect.stringContaining("took the browser back")});
    const again = loans.borrow(holder("s1"),wish,never);
    (await card()).decided(true);
    await again;
    leave();
    await vi.waitFor(() => { expect(loans.holder("b1")).toBeUndefined(); });
    expect(told.at(-1)!.text).toContain("was closed");
});
it("says what is missing: no browser, several, a window for signing in, one that does not start", async () => {
    expect(await setUp({browsers:[]}).loans.borrow(holder("s1"),wish,never)).toMatchObject({state:"refused",next:expect.stringContaining("빌려줄 기기")});
    const two = setUp({browsers:[structuredClone(one),{...structuredClone(one),id:"b2",name:"둘째"}]});
    expect(await two.loans.borrow(holder("s1"),wish,never)).toMatchObject({state:"choose"});
    void two.loans.borrow(holder("s1"),{...wish,browser:"둘째"},never);
    expect((await two.card()).about.browser).toBe("둘째");
    expect(await setUp({inUse:true}).loans.borrow(holder("s1"),wish,never)).toMatchObject({state:"in use",why:expect.stringContaining("sign-in window")});
    const broken = setUp({startFails:true}), got = broken.loans.borrow(holder("s1"),wish,never);
    (await broken.card()).decided(true);
    expect(await got).toMatchObject({state:"refused",why:expect.stringContaining("no window")});
    expect(broken.loans.holder("b1")).toBeUndefined();
});
it("opens only pages of the web", async () => {
    const {loans,cards} = setUp();
    for (const address of ["file:///etc/passwd","javascript:alert(1)","chrome://settings","https://shop.example@bad.example/","data:text/html,x"]) expect(await loans.borrow(holder("s1"),{...wish,address},never)).toMatchObject({state:"refused"});
    expect(cards).toEqual([]);
    expect([siteOf(complete("shop.example/a")),siteOf(complete("localhost:3000"))]).toEqual(["https://shop.example","http://localhost:3000"]);
    expect(nameFor("a.example",["a.example"])).toBe("a.example 2");
});
it("knows which steps change nothing and which make no sense", () => {
    expect(isLooking([{do:"scroll",text:"up"}])).toBe(true);
    for (const step of [{do:"tap",ref:"e1"},{do:"back"},{do:"key",text:"Enter"},{do:"answer",text:"no"}] as Step[]) expect(isLooking([{do:"scroll",text:"up"},step])).toBe(false);
    for (const step of [{do:"tap"},{do:"type",ref:"e1"},{do:"scroll",text:"left"},{do:"answer",text:"maybe"}] as Step[]) expect(wrongIn([step])).toContain("Step 1");
    expect(wrongIn([{do:"type",ref:"e1",text:"a"},{do:"answer",text:"yes"}])).toContain("Step 2");
    expect(wrongIn([{do:"tap",ref:"e1"},{do:"answer",text:"yes"}])).toBeUndefined();
    expect(wrongIn([{do:"back"},{do:"type",ref:"e1",text:""}])).toBeUndefined();
});

it("knows a key by all of its names, and lets none of them copy or paste", () => {
    for (const key of ["Control+v","ControlLeft+v","MetaRight+KeyC","Control+Shift+V","Shift+Control+x","ShiftLeft+Insert","ControlOrMeta+C","Shift+Delete","Shift+F10","Alt+Control+KeyV"]) expect([key,isClipboard(keyOf(key)!)]).toEqual([key,true]);
    for (const [key,written] of [["ControlLeft+a","Control+a"],["Control+ControlRight+KeyA","Control+KeyA"],["Enter","Enter"],["Control++","Control++"],["+","+"],["v","v"],["Shift+Tab","Shift+Tab"],["Delete","Delete"]]) expect([keyOf(key),isClipboard(keyOf(key)!)]).toEqual([written,false]);
    for (const key of ["Numpad0","Control+Numpad0","Shift+NumpadDecimal","Paste","Copy","ContextMenu","a+v","constructor+v","Control+Enter+v","","Control+","ㅍ"]) expect([key,keyOf(key)]).toEqual([key,undefined]);
});
it("lends once when an agent asks twice in the same moment, and nothing is left if it is over by then", async () => {
    const {loans,card,cards,opened,closed} = setUp(), both = [loans.borrow(holder("s1"),wish,never),loans.borrow(holder("s1"),{...wish,address:"https://bank.example/"},never)];
    expect(await both[1]).toMatchObject({state:"asked"});
    (await card()).decided(true);
    expect(await both[0]).toMatchObject({state:"open"});
    expect([cards.length,opened]).toEqual([0,[wish.address]]);
    await loans.stop();
    expect(closed()).toBe(1);
    // A window for signing in is open: no card stays.
    const used = setUp({inUse:true});
    expect((await Promise.all([1,2].map(() => used.loans.borrow(holder("s1"),wish,never)))).map(a => a.state).sort()).toEqual(["asked","in use"]);
    expect([used.cards.length,used.loans.has("s1")]).toEqual([0,false]);
    // The session ends in between.
    const gone = setUp(), late = gone.loans.borrow(holder("s1"),wish,never);
    await gone.loans.sessionEnded("s1");
    expect(await late).toMatchObject({state:"refused"});
    expect([gone.cards.length,gone.notes,gone.loans.has("s1")]).toEqual([0,[],false]);
});
it("is back also if its agent takes no more messages", async () => {
    const full = new Error("inbox full"), {loans,lent,closed,changed,reported} = setUp({full});
    await lent();
    const before = changed.mock.calls.length;
    await loans.takeBack("b1");
    expect([closed(),loans.has("s1"),changed.mock.calls.length,reported]).toEqual([1,false,before + 1,[full]]);
});
it("asks anew after the user took the browser back, also for what they agreed to for good", async () => {
    const {loans,card,cards,told} = setUp(), first = loans.borrow(holder("s1"),wish,never);
    (await card()).decided(true,"project");
    await first;
    // The call that waits for a card ends with it, and says why.
    const act = loans.act("s1",tap,"주문",never);
    await card();
    await loans.takeBack("b1");
    expect(await act).toMatchObject({state:"refused",why:expect.stringContaining("took the browser back")});
    expect(told).toEqual([]);
    expect(await loans.see("s1")).toMatchObject({state:"refused",why:expect.stringContaining("took the browser back")});
    const again = loans.borrow(holder("s1"),wish,never);
    (await card()).decided(true);
    expect(await again).toMatchObject({state:"open"});
    await loans.giveBack("s1");
    // That yes was for once. One for good counts again.
    const third = loans.borrow(holder("s1"),wish,never);
    (await card()).decided(true,"project");
    await third;
    await loans.giveBack("s1");
    expect(await loans.borrow(holder("s1"),wish,never)).toMatchObject({state:"open"});
    expect(cards).toEqual([]);
});
it("a yes for something else does not bring back what the user took back", async () => {
    const kept = (path: string) => ({project:"p1",address:"https://shop.example/" + path}), two: Browser = {...structuredClone(one),id:"b2",name:"mail.example"};
    const {loans,card,cards} = setUp({browsers:[{...structuredClone(one),agreed:[kept("orders"),kept("cart")]},two]}), first = {...wish,browser:one.name};
    expect(await loans.borrow(holder("s1"),first,never)).toMatchObject({state:"open"});
    await loans.takeBack("b1");
    const other = loans.borrow(holder("s1"),{...wish,browser:two.name},never);
    (await card()).decided(true);
    await other;
    await loans.giveBack("s1");
    const again = loans.borrow(holder("s1"),first,never);
    (await card()).decided(true);
    expect(await again).toMatchObject({state:"open"});
    // Neither does one for another page of the same site.
    const cart = loans.borrow(holder("s1"),{...first,address:"https://shop.example/cart"},never);
    (await card()).decided(false);
    expect(await cart).toMatchObject({state:"refused"});
    // Another session of the project never lost it.
    await loans.giveBack("s1");
    expect(await loans.borrow(holder("s2"),first,never)).toMatchObject({state:"open"});
    expect(cards).toEqual([]);
});
it("says what was done, and nothing false, if the user takes it back while agreed steps run", async () => {
    const {loans,card,lent,told,wait,slow} = setUp();
    await lent();
    const act = loans.act("s1",tap,"주문",never), asked = await card();
    wait();
    expect(await act).toMatchObject({state:"asked"});
    const go = slow();
    asked.decided(true);
    await loans.takeBack("b1");
    go();
    await vi.waitFor(() => { expect(told).toHaveLength(2); });
    expect(told[0].text).toContain("took the browser back");
    expect(told[1].text).toContain("carried out 1 of the steps before the browser was gone");
});
it("tells of a take-back also after a card that could not be shown", async () => {
    const {loans,lent,told,mute} = setUp();
    await lent();
    mute();
    expect(await loans.act("s1",tap,"주문",never)).toMatchObject({state:"refused",why:expect.stringContaining("cannot ask")});
    await loans.takeBack("b1");
    expect(told).toMatchObject([{text:expect.stringContaining("took the browser back")}]);
});
it("opens every address of a site if the user says so, in this loan only", async () => {
    const {loans,card,cards,lent,browsers} = setUp(), at = (path: string) => ({...wish,address:"https://shop.example/" + path});
    await lent();
    const two = loans.borrow(holder("s1"),at("two"),never);
    (await card()).decided(true,"site");
    await two;
    expect(await loans.borrow(holder("s1"),at("three"),never)).toMatchObject({state:"open"});
    expect([cards,browsers[0].agreed]).toEqual([[],[]]);
    await loans.giveBack("s1");
    void loans.borrow(holder("s1"),at("three"),never);
    expect((await card()).about.address).toBe("https://shop.example/three");
});
it("takes only this one off a list, also when it is removed twice at once", () => {
    const all = [{id:"a"},{id:"b"},{id:"c"}];
    drop(all,"a"); drop(all,"a");
    expect(all).toEqual([{id:"b"},{id:"c"}]);
});
