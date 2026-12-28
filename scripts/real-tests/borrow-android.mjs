// New Androids for agents on a real emulator: the first start, an app that is installed, typed into, crashed and read, two at once,
// one thrown away and new again, and none left after the server was killed. Real server and emulator; the CLI is a stand-in.
// Needs the emulator with an Android for this processor, build-tools and a platform below ANDROID_HOME, a JDK and virtualization. Not part of the page checks.
//   ANDROID_HOME=<folder> node scripts/real-tests/borrow-android.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, terminals, until } from "./messages-support.mjs";

const sdk = process.env.ANDROID_HOME;
assert.ok(sdk,"ANDROID_HOME says where the Android tools are");
const start = Date.now(), pass = name => console.log("PASS " + name + " (" + Math.round((Date.now() - start) / 1000) + " s)");
const newest = folder => join(sdk,folder,readdirSync(join(sdk,folder)).sort((a,b) => a.localeCompare(b,undefined,{numeric:true})).at(-1));
/** An app that greets, remembers whom, and crashes when told to. */
function build(folder) {
    const tools = newest("build-tools"), jar = join(newest("platforms"),"android.jar"), run = (file, ...args) => execFileSync(file,args,{cwd:folder,stdio:["ignore","pipe","inherit"]});
    mkdirSync(join(folder,"out"),{recursive:true});
    writeFileSync(join(folder,"Main.java"),`package t.app; import android.app.*; import android.os.*; import android.widget.*; import android.util.Log;
public class Main extends Activity { public void onCreate(Bundle b) { super.onCreate(b); final android.content.SharedPreferences p = getSharedPreferences("s",0);
LinearLayout l = new LinearLayout(this); l.setOrientation(1); l.setFitsSystemWindows(true); final TextView t = new TextView(this); t.setText(p.getString("u","Signed out")); final EditText e = new EditText(this); e.setSingleLine(true);
Button k = new Button(this); k.setText("Sign in"); k.setAllCaps(false); k.setOnClickListener(new android.view.View.OnClickListener() { public void onClick(android.view.View v) { String u = "Hello " + e.getText(); p.edit().putString("u",u).commit(); t.setText(u); Log.i("Shop","signed in " + u); } });
Button c = new Button(this); c.setText("Crash"); c.setAllCaps(false); c.setOnClickListener(new android.view.View.OnClickListener() { public void onClick(android.view.View v) { throw new RuntimeException("boom"); } });
l.addView(t); l.addView(e); l.addView(k); l.addView(c); setContentView(l); } }`);
    writeFileSync(join(folder,"AndroidManifest.xml"),`<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="t.app" android:versionCode="1" android:versionName="1"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34"/>
<application android:label="Shop" android:debuggable="true"><activity android:name=".Main" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>`);
    run("javac","-source","8","-target","8","-nowarn","-classpath",jar,"-d","out","Main.java");
    run(join(tools,"d8"),"--lib",jar,"--output",".",...readdirSync(join(folder,"out/t/app")).map(f => join("out/t/app",f)));
    run(join(tools,"aapt2"),"link","-o","shop.apk","-I",jar,"--manifest","AndroidManifest.xml");
    run("jar","uf","shop.apk","classes.dex");
    run(join(tools,"zipalign"),"-f","4","shop.apk","aligned.apk");
    run("keytool","-genkeypair","-keystore","k.jks","-storepass","android","-alias","k","-keyalg","RSA","-dname","CN=t");
    run(join(tools,"apksigner"),"sign","--ks","k.jks","--ks-pass","pass:android","aligned.apk");
    return join(folder,"aligned.apk");
}
await sandbox(async ({serve,home,root,env}) => {
    env.ANDROID_HOME = sdk;
    const folder = join(home,"build");
    mkdirSync(folder);
    copyFileSync(build(folder),join(root,"shop.apk"));
    let server = await serve();
    /** Android takes its time. */
    const patient = who => ({...who,tool:(name,input) => who.tool(name,input,120_000)});
    const current = () => server, project = (await server.api("projectList")).projects[0].id, all = terminals(current,project), one = patient(await all.open("claude")), two = patient(await all.open("codex"));
    const running = () => execFileSync("ps",["-eo","args"],{encoding:"utf8"}).split("\n").filter(l => l.includes("qemu-system") && l.includes("ccc-clean")).length;
    const ref = ({text}, name) => { const found = new RegExp(name + "[^\\n]*ref=(\\w+)").exec(text); assert.ok(found,name + " is in " + text); return found[1]; };
    /** The first one takes longer than an agent waits. */
    const borrow = async who => { const answer = await who.tool("device_borrow",{device:"android"}); if (answer.state !== "starting") return answer; await until(async () => !(await server.api("borrowList")).android.running.some(r => r.session === who.id && r.waits),"an Android",10 * 60_000); return who.tool("borrowed_see",{}); };

    const first = await borrow(one);
    assert.equal(first.state,"open",JSON.stringify(first));
    pass("the first Android runs");
    const app = await one.tool("borrowed_install",{path:"shop.apk"});
    assert.deepEqual([app.state,app.installed],["started","t.app"],JSON.stringify(app));
    assert.match(app.text,/Signed out/);
    const typed = await one.tool("borrowed_act",{reason:"r",steps:[{do:"type",ref:ref(app,"EditText"),text:"홍길동 & 'q'"},{do:"tap",ref:ref(app,"Sign in")}]});
    assert.match(typed.text,/Hello 홍길동 & 'q'/,JSON.stringify(typed));
    assert.match((await one.tool("borrowed_run",{command:"pm list packages t.app"})).output,/package:t\.app/);
    await one.tool("borrowed_act",{reason:"r",steps:[{do:"tap",ref:ref(await one.tool("borrowed_see",{}),"Crash")}]});
    assert.match((await one.tool("borrowed_log",{})).log.join("\n"),/RuntimeException: boom/);
    pass("an app is installed, typed into, and its crash is read");

    const at = Date.now(), second = await borrow(two), took = Math.round((Date.now() - at) / 1000);
    assert.equal(second.state,"open",JSON.stringify(second));
    assert.doesNotMatch((await two.tool("borrowed_run",{command:"pm list packages t.app"})).output,/package:t\.app/);
    assert.equal(running(),2);
    const adb = (...args) => execFileSync(join(sdk,"platform-tools/adb"),args,{encoding:"utf8"});
    assert.doesNotMatch(adb("devices"),/emulator-/,"the adb of the user does not see them");
    assert.equal(adb("-H","127.0.0.1","-P","15037","devices").match(/^emulator-56\d\d\tdevice$/gm)?.length,2);
    pass("a second one is new, beside the first, after " + took + " s");
    await one.tool("borrowed_return",{});
    await until(() => running() === 1,"the first one ends");
    assert.equal((await borrow(one)).state,"open");
    assert.doesNotMatch((await one.tool("borrowed_run",{command:"pm list packages t.app"})).output,/package:t\.app/);
    pass("one that was given back is gone with its app");

    await server.end("SIGKILL");
    server = await serve();
    await until(() => running() === 0,"what the killed server left is turned off",30_000);
    assert.match(await one.line("!take"),/your Android is gone/);
    assert.equal((await borrow(one)).state,"open");
    await server.end("SIGTERM");
    assert.equal(running(),0);
    pass("neither a killed nor a stopped server leaves one behind");
});
