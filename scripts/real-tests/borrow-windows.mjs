// What an agent does in a new Windows: look, write in Korean, press keys, run commands, open files, read faults. A real Windows with a desktop and the real helper in it.
// It is this Windows itself that is used, so run it only on one that nobody works on. Starting the Sandbox is not checked. Needs `npm run build`.
//   node scripts/real-tests/borrow-windows.mjs [folder for pictures]
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { leadWindows } from "../../dist/borrow/adapters/windows/guest.js";

const home = mkdtempSync(join(tmpdir(),"ccc-win-")), give = join(home,"give"), take = join(home,"take"), start = Date.now(), pass = name => console.log("PASS " + name + " (" + Math.round((Date.now() - start) / 1000) + " s)");
mkdirSync(give); mkdirSync(take);
const helper = spawn("powershell.exe",["-NoProfile","-ExecutionPolicy","Bypass","-File",join(import.meta.dirname,"../windows-guest/guest.ps1"),"-Requests",give,"-Answers",take],{stdio:"inherit"});
const {device,ready} = leadWindows({give,take},async () => { helper.kill(); },give), save = (name, {picture}) => { if (process.argv[2]) writeFileSync(join(process.argv[2],name + ".png"),picture); };
const until = async (test, what) => { for (const end = Date.now() + 30_000; Date.now() < end;) { const seen = await device.see(); if (test(seen)) return seen; await new Promise(done => setTimeout(done,500)); } const seen = await device.see(); save("w-failed",seen); assert.fail(what + ": " + seen.text); };
const ref = ({text}, name) => { const found = new RegExp(name + "[^\\n]*ref=(\\w+)").exec(text); assert.ok(found,name + " is in " + text); return found[1]; };
try {
    await ready(60_000);
    const first = await device.see();
    save("w1-first",first);
    assert.equal(first.picture.subarray(1,4).toString(),"PNG");
    pass("it answers with a picture");

    assert.match(await device.run("'한글 ' + (1 + 1); Write-Error 'oh'; cmd /c exit 3"),/한글 2[^]*oh[^]*\[ended with 3\]/);
    assert.match(await device.run("Get-Date -Format yyyy"),/^20\d\d\n\[ended with 0\]$/);
    assert.match(await device.run("if (1 {"),/Line 1: [^]*\[ended with 1\]$/);
    pass("commands answer with their words and their code");

    const program = join(home,"form.ps1"), starter = join(home,"가게 앱.cmd");
    writeFileSync(program,"\ufeff" + `Add-Type -AssemblyName System.Windows.Forms; $f = [Windows.Forms.Form]::new(); $f.Text = '가게'; $f.TopMost = $true; $f.Width = 400; $f.Height = 300
$t = [Windows.Forms.TextBox]::new(); $t.AccessibleName = 'Name'; $t.Text = 'old'; $t.Top = 20; $t.Width = 300; $p = [Windows.Forms.TextBox]::new(); $p.AccessibleName = 'Pin'; $p.UseSystemPasswordChar = $true; $p.Text = 'geheim'; $p.Top = 60
$l = [Windows.Forms.Label]::new(); $l.Text = 'Signed out'; $l.Top = 100; $l.Width = 300; $b = [Windows.Forms.Button]::new(); $b.Text = 'Sign in'; $b.Top = 140; $b.Add_Click({ $l.Text = 'Hello ' + $t.Text }); $f.Controls.AddRange(@($t,$p,$l,$b)); [void]$f.ShowDialog()`);
    writeFileSync(starter,`@start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${program}"\r\n`);
    const opened = await device.install(starter);
    assert.ok(opened.started && opened.app.endsWith("가게 앱.cmd"),JSON.stringify(opened));
    let seen = await until(s => /Window "가게"/.test(s.text),"the program is in front");
    save("w2-app",seen);
    assert.doesNotMatch(seen.text,/geheim/);
    const done = await device.act([{do:"type",ref:ref(seen,'"Name"'),text:"홍길동 & {x}"},{do:"tap",ref:ref(seen,'"Sign in"')}]);
    assert.deepEqual(done,{done:2});
    seen = await until(s => /"Name" = "홍길동 & \{x\}"[^]*Hello 홍길동/.test(s.text),"what was written is there");
    save("w3-typed",seen);
    assert.match((await device.act([{do:"tap",ref:"w999"}])).stopped,/no place/);
    assert.match((await device.act([{do:"key",text:"Hyper+X"}])).stopped,/no key/);
    await device.act([{do:"key",text:"Alt+F4"}]);
    await until(s => !/Window "가게"/.test(s.text),"Alt+F4 closes it");
    pass("a program of the project is opened, written into, tapped and closed");

    const second = join(home,"list.ps1"), list = join(home,"목록.cmd");
    writeFileSync(second,"\ufeff" + `Add-Type -AssemblyName System.Windows.Forms; $f = [Windows.Forms.Form]::new(); $f.Text = '목록'; $f.Width = 400; $f.Height = 300
$c = [Windows.Forms.ComboBox]::new(); $c.AccessibleName = 'Kind'; $c.DropDownStyle = 'DropDownList'; [void]$c.Items.AddRange(@('지출','수입')); $c.SelectedIndex = -1; $c.Top = 60; $l = [Windows.Forms.Label]::new(); $l.Top = 100; $l.Width = 300; $c.Add_SelectedIndexChanged({ $l.Text = 'Now ' + $c.Text })
$m = [Windows.Forms.MenuStrip]::new(); $i = [Windows.Forms.ToolStripMenuItem]::new('File'); [void]$i.DropDownItems.Add('Save it',$null,{ $l.Text = 'Saved' }); [void]$m.Items.Add($i); $x = [Windows.Forms.TextBox]::new(); $x.AccessibleName = 'Trap'; $x.Top = 140; $x.Width = 300; $x.Add_MouseDown({ [void][Windows.Forms.MessageBox]::Show('Sure?') }); $f.Controls.AddRange(@($c,$l,$x,$m)); [void]$f.ShowDialog()`);
    writeFileSync(list,`@start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${second}"\r\n`);
    await device.install(list);
    seen = await device.see();
    if (!/^Window "목록"/.test(seen.text)) { await until(s => /Other windows.*"목록"/.test(s.text),"it is among the others"); seen = await device.see(); assert.deepEqual(await device.act([{do:"tap",ref:ref(seen,'"목록"')}]),{done:1}); }
    seen = await until(s => /^Window "목록"/.test(s.text),"the list is in front");
    // Nothing is chosen, and the rest can be read all the same.
    assert.match(seen.text,/"Kind"(?: \(focused\))? \[/);
    assert.deepEqual(await device.act([{do:"choose",ref:ref(seen,'"Kind"'),text:"수입"}]),{done:1});
    seen = await until(s => /"Kind" = "수입"[^]*Now 수입/.test(s.text),"it is chosen, and the program knows");
    assert.match((await device.act([{do:"choose",ref:ref(seen,'"Kind"'),text:"빚"}])).stopped,/There are: 지출, 수입/);
    assert.deepEqual(await device.act([{do:"tap",ref:ref(seen,'"File"')}]),{done:1});
    seen = await until(s => /"Save it"/.test(s.text),"the opened menu can be read");
    save("w4-menu",seen);
    assert.deepEqual(await device.act([{do:"tap",ref:ref(seen,'"Save it"')}]),{done:1});
    seen = await until(s => /Saved/.test(s.text),"the entry of the menu is carried out");
    // Its first tap opens a dialog. The text must not go there.
    const strict = await device.act([{do:"type",ref:ref(seen,'"Trap"'),text:"secret"}]);
    assert.equal(strict.done,0); assert.match(strict.stopped,/Another window/);
    seen = await until(s => /"OK"/.test(s.text),"the dialog is there");
    await device.act([{do:"key",text:"Enter"}]);
    seen = await until(s => /^Window "목록"/.test(s.text) && /"Kind"/.test(s.text),"the list is in front again");
    const late = await device.act([{do:"key",text:"Alt+F4"},{do:"tap",ref:ref(seen,'"Kind"')}]);
    assert.equal(late.done,1); assert.match(late.stopped,/Another window/);
    pass("lists and menus work, and a place of a closed window is not touched");

    await device.run("Set-Content $env:TEMP\\note.txt x; Compress-Archive $env:TEMP\\note.txt '" + join(home,"묶음.zip") + "' -Force");
    const unpacked = await device.install(join(home,"묶음.zip"));
    assert.match(await device.run("Get-ChildItem '" + unpacked.app + "' -Name"),/note\.txt/);
    await device.run("Start-Process notepad");
    seen = await until(s => /Notepad"/.test(s.text.split("\n")[0]) && /(Document|Edit) "/.test(s.text),"the editor is in front");
    await device.act([{do:"type",ref:/(?:Document|Edit) "[^\n]*ref=(\w+)/.exec(seen.text)[1],text:"첫 줄\n둘째 {x} +^%"}]);
    save("w5-editor",await until(s => /= "첫 줄[^"]*둘째 \{x\} \+\^%/.test(s.text),"the written text can be read"));
    await device.run("Stop-Process -Name notepad -Force");
    pass("a zip is unpacked, and larger texts can be read");
    let slow;
    assert.match(await device.run("'ready'; Start-Process cmd '/c timeout 9' -WindowStyle Hidden; Start-Sleep 90"),/ready\n\[stopped after 60 seconds\]$/);
    pass("what a command said before it was stopped is there");
    slow = Date.now();
    assert.match(await device.run("1..20000 | ForEach-Object { \"줄 $_\" }"),/줄 20000\n\[ended with 0\]$/);
    pass("20000 lines in " + Math.round((Date.now() - slow) / 1000) + " s");
    assert.ok(Array.isArray(await device.log()));
    pass("the log can be read");
} finally {
    await device.close();
    await new Promise(done => setTimeout(done,500));
    rmSync(home,{recursive:true,force:true,maxRetries:10,retryDelay:300});
}
