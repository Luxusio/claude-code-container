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
    writeFileSync(join(folder,"Main.java"),`package kr.todo; import android.app.*; import android.os.*; import android.view.*; import android.widget.*; import android.util.Log; import java.util.*;
public class Main extends Activity { LinearLayout list; TextView count; android.content.SharedPreferences p; ArrayList<String> all = new ArrayList<String>();
void draw() { list.removeAllViews(); int left = 0; for (int i = 0; i < all.size(); i++) { final int at = i; final String one = all.get(i); LinearLayout r = new LinearLayout(this); final CheckBox c = new CheckBox(this); c.setText(one.substring(2)); c.setChecked(one.startsWith("1")); if (!one.startsWith("1")) left++;
c.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { all.set(at,(c.isChecked() ? "1 " : "0 ") + one.substring(2)); save(); draw(); } });
Button d = new Button(this); d.setText("삭제"); d.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { new AlertDialog.Builder(Main.this).setMessage("‘" + one.substring(2) + "’을(를) 지울까요?").setPositiveButton("지우기",new android.content.DialogInterface.OnClickListener() { public void onClick(android.content.DialogInterface x, int w) { all.remove(Math.min(at + 1,all.size() - 1)); save(); draw(); } }).setNegativeButton("취소",null).show(); } });
r.addView(c,new LinearLayout.LayoutParams(0,-2,1)); r.addView(d); list.addView(r); } count.setText("남은 일 " + left + "개"); }
void save() { p.edit().putString("all",android.text.TextUtils.join("\\n",all)).commit(); Log.i("Todo","saved " + all.size()); }
public void onCreate(Bundle b) { super.onCreate(b); p = getSharedPreferences("s",0); for (String s : p.getString("all","").split("\\n")) if (s.length() > 2) all.add(s);
LinearLayout l = new LinearLayout(this); l.setOrientation(1); l.setFitsSystemWindows(true); l.setPadding(30,30,30,30); count = new TextView(this); count.setTextSize(22); final EditText e = new EditText(this); e.setHint("할 일"); e.setSingleLine(true); final Button day = new Button(this); day.setText("날짜 고르기");
day.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { Calendar c = Calendar.getInstance(); new DatePickerDialog(Main.this,new DatePickerDialog.OnDateSetListener() { public void onDateSet(DatePicker w, int y, int m, int d) { day.setText(y + "-" + m + "-" + d); } },c.get(1),c.get(2),c.get(5)).show(); } });
Button k = new Button(this); k.setText("추가"); k.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { String t = e.getText().toString(); if (t.trim().isEmpty()) throw new IllegalStateException("empty title"); all.add("0 " + t + (day.getText().toString().startsWith("날짜") ? "" : " (" + day.getText() + ")")); save(); e.setText(""); draw(); } });
Button s = new Button(this); s.setText("친구에게 보내기"); s.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { android.content.Intent i = new android.content.Intent("android.intent.action.SEND"); i.setType("text/plain"); i.putExtra("android.intent.extra.TEXT",android.text.TextUtils.join("\\n",all)); startActivity(android.content.Intent.createChooser(i,"보내기")); } });
list = new LinearLayout(this); list.setOrientation(1); ScrollView sc = new ScrollView(this); sc.addView(list); l.addView(count); l.addView(e); l.addView(day); l.addView(k); l.addView(s); l.addView(sc); setContentView(l); draw(); } }`);
    writeFileSync(join(folder,"AndroidManifest.xml"),`<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="kr.todo" android:versionCode="1" android:versionName="1"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="34"/>
<application android:label="할 일" android:debuggable="true"><activity android:name=".Main" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>`);
    run("javac","-encoding","UTF-8","-source","8","-target","8","-nowarn","-classpath",jar,"-d","out","Main.java");
    run(join(tools,"d8"),"--lib",jar,"--output",".",...readdirSync(join(folder,"out/kr/todo")).map(f => join("out/kr/todo",f)));
    run(join(tools,"aapt2"),"link","-o","shop.apk","-I",jar,"--manifest","AndroidManifest.xml");
    run("jar","uf","shop.apk","classes.dex");
    run(join(tools,"zipalign"),"-f","4","shop.apk","aligned.apk");
    run("keytool","-genkeypair","-keystore","k.jks","-storepass","android","-alias","k","-keyalg","RSA","-dname","CN=t");
    run(join(tools,"apksigner"),"sign","--ks","k.jks","--ks-pass","pass:android","aligned.apk");
    return join(folder,"aligned.apk");
}
