// An app that greets, remembers whom, and crashes when told to. For the checks with a real Android.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const sdk = process.env.ANDROID_HOME;
assert.ok(sdk,"ANDROID_HOME says where the Android tools are");
const newest = folder => join(sdk,folder,readdirSync(join(sdk,folder)).sort((a,b) => a.localeCompare(b,undefined,{numeric:true})).at(-1));
/** Builds it below `folder` and returns the file. Needs build-tools, a platform and a JDK. */
export function buildApp(folder) {
    const tools = newest("build-tools"), jar = join(newest("platforms"),"android.jar"), run = (file, ...args) => execFileSync(file,args,{cwd:folder,stdio:["ignore","pipe","inherit"]});
    mkdirSync(join(folder,"out"),{recursive:true});
    writeFileSync(join(folder,"Main.java"),`package t.app; import android.app.*; import android.os.*; import android.widget.*; import android.util.Log;
public class Main extends Activity { public void onCreate(Bundle b) { super.onCreate(b); final android.content.SharedPreferences p = getSharedPreferences("s",0);
LinearLayout l = new LinearLayout(this); l.setOrientation(1); l.setFitsSystemWindows(true); final TextView t = new TextView(this); t.setText(p.getString("u","Signed out")); final EditText e = new EditText(this); e.setSingleLine(true); final AutoCompleteTextView w = new AutoCompleteTextView(this); w.setSingleLine(true); w.setAdapter(new ArrayAdapter<String>(this,android.R.layout.simple_dropdown_item_1line,new String[] {"apple","apricot"}));
Button k = new Button(this); k.setText("Sign in"); k.setAllCaps(false); k.setOnClickListener(new android.view.View.OnClickListener() { public void onClick(android.view.View v) { String u = "Hello " + e.getText(); p.edit().putString("u",u).commit(); t.setText(u); Log.i("Shop","signed in " + u); } });
Button c = new Button(this); c.setText("Crash"); c.setAllCaps(false); c.setOnClickListener(new android.view.View.OnClickListener() { public void onClick(android.view.View v) { throw new RuntimeException("boom"); } });
l.addView(t); l.addView(e); l.addView(w); l.addView(k); l.addView(c); setContentView(l); } }`);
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
