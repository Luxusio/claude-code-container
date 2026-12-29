// What of a phone reaches an agent, on a real Android: only the agreed app and the agent's own one, never the notifications, the keyboard or another app.
// An emulator stands in for the phone, and the cable is the only part that this does not check. Needs what borrow-android.mjs needs, and `npm run build`.
//   ANDROID_HOME=<folder> node scripts/real-tests/borrow-phone.mjs
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "./android-app.mjs";
import { trialHome } from "./trial-home.cjs";

const home = mkdtempSync(join(tmpdir(),"ccc-phone-"));
Object.assign(process.env,trialHome(home));
const {emulator} = await import("../../dist/borrow/adapters/android/emulator.js"), {findSdk} = await import("../../dist/borrow/adapters/android/sdk.js"), {leadPhone} = await import("../../dist/borrow/adapters/android/lent.js"), {Elsewhere} = await import("../../dist/borrow/ports/index.js");
const start = Date.now(), pass = name => console.log("PASS " + name + " (" + Math.round((Date.now() - start) / 1000) + " s)");
const settings = "com.android.settings", agreed = new Set(["test"]), own = [], android = await emulator.start(findSdk(),() => undefined);
const shell = command => android.link.shell(command,60_000,true), ref = ({text}, name) => { const found = new RegExp(name + "[^\\n]*ref=(\\w+)").exec(text); assert.ok(found,name + " is in " + text); return found[1]; };
const save = (name, {picture}) => { if (process.argv[2]) writeFileSync(join(process.argv[2],name + ".png"),picture); };
const act = async (phone, ...steps) => { const plan = await phone.plan(steps); return {...await plan.run(),plan}; };
try {
    const phone = await leadPhone(android.link,place => agreed.has(place),{all:() => own,add:o => own.push(o)});
    assert.match((await phone.see()).text,/No app of yours/);
    const app = buildApp(join(home,"build"));
    assert.deepEqual(await phone.install(app),{app:"t.app",started:true});
    const first = await phone.see();
    save("p1-own",first);
    assert.match(first.text,/Signed out/);
    const typed = await act(phone,{do:"type",ref:ref(first,"EditText"),text:"홍길동 & 'q'"},{do:"tap",ref:ref(first,"Sign in")});
    assert.deepEqual([typed.done,typed.stopped,typed.plan.isFree],[2,undefined,true]);
    const after = await phone.see();
    save("p2-typed",after);
    assert.match(after.text,/Hello 홍길동 & 'q'/);
    // A field that offers words is one as well.
    assert.deepEqual((await act(phone,{do:"type",ref:ref(after,"AutoCompleteTextView"),text:"사과"})).stopped,undefined);
    assert.match((await phone.see()).text,/AutoCompleteTextView "사과"/);
    pass("an app of the agent is installed, typed into and tapped without a question");

    await shell("am start -W -a android.settings.SETTINGS");
    await assert.rejects(phone.see(),error => error instanceof Elsewhere && error.place === settings);
    await assert.rejects(phone.plan([{do:"tap",ref:"100,300"}]),Elsewhere);
    await assert.rejects(phone.open("no.such.app"),/no app/);
    agreed.add(settings);
    await phone.open(settings);
    const theirs = await phone.see();
    save("p3-settings",theirs);
    assert.equal(theirs.address,settings);
    const {plan} = await act(phone,{do:"scroll",text:"down"});
    assert.equal(plan.isFree,false);
    // To look around at a point is never a press, so the same list is there afterwards.
    assert.equal((await act(phone,{do:"scroll",ref:"360,800",text:"up"})).stopped,undefined);
    assert.match((await phone.see()).text,/Network|Battery|Display/);
    // Nothing has the focus, so the yes counts for the picture. It is the same as long as nothing moves.
    const pressed = await act(phone,{do:"key",text:"Tab"});
    assert.deepEqual([pressed.done,pressed.stopped,pressed.plan.isFree,pressed.plan.pictures.length,pressed.plan.steps[0].text],[1,undefined,false,1,"tab"]);
    pass("another app is seen only after a yes, and a tap there is one to ask for");

    await phone.open("test");
    await shell("cmd notification post -S bigtext -t Geheim tag1 'Wort'");
    save("p4-notified",await phone.see());
    await shell("cmd statusbar expand-notifications; sleep 1");
    await assert.rejects(phone.see(),/notifications are open/);
    await shell("cmd statusbar collapse; sleep 1");
    assert.match((await phone.see()).text,/Hello/);
    pass("notifications are never shown");

    await act(phone,{do:"tap",ref:ref(await phone.see(),"Crash")});
    // It can be told with what is there, or with the app that is in front now.
    let told = ""; for (let i = 0; i < 10 && !told.includes("crashed"); i++) told += await phone.see().then(v => v.text,error => error.message);
    assert.match(told,/The app t\.app crashed: [^\n]*boom/);
    assert.match((await phone.log()).join("\n"),/RuntimeException: boom/);
    await shell("settings put system screen_off_timeout 15000; sleep 40");
    assert.match(await shell("dumpsys power | grep mWakefulness="),/Awake/);
    const again = await leadPhone(android.link,place => agreed.has(place),{all:() => own,add:o => own.push(o)});
    assert.deepEqual(await again.install(app),{app:"t.app",started:true});
    await shell("pm uninstall t.app; pm install -t /data/local/tmp/none.apk");
    pass("it stays awake, the log has the crash, and the app is replaced the next time");
} finally {
    await android.close();
    rmSync(home,{recursive:true,force:true,maxRetries:5});
}
