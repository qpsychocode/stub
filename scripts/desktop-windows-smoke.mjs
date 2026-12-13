// Exercise UI Automation only against a fresh WPF fixture on a hosted runner.
import {spawn,execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {WinHelper} from '../src/main/winhelper.ts'
import assert from 'node:assert/strict'

assert.equal(process.platform,'win32')
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const dir=mkdtempSync(join(tmpdir(),'stub-ui-'))
const app='StubFixture'+process.pid
const exe=join(dir,app+'.exe')
const helper=new WinHelper(resolve('resources/winhelper.ps1'))
let fixture
try {
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Xaml
Add-Type -OutputType WindowsApplication -OutputAssembly $env:FIXTURE_PATH -ReferencedAssemblies PresentationFramework,PresentationCore,WindowsBase,System.Xaml,System -TypeDefinition @"
using System;
using System.IO;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
public static class StubFixture {
    [STAThread] public static void Main() {
        var win = new Window { Title = "Fixture", Width = 260, Height = 140, Left = 10, Top = 10 };
        var button = new Button { Content = "Run test" };
        AutomationProperties.SetName(button, "Run test");
        button.Click += delegate { File.WriteAllText("pressed", "ok"); };
        win.Content = button;
        win.ContentRendered += delegate { File.WriteAllText("ready", "ok"); };
        new Application().Run(win);
    }
}
"@
`],{env:{...process.env,FIXTURE_PATH:exe},windowsHide:true})
  const seen=async name=>{
    for(let i=0;i<80;i++){
      if(existsSync(join(dir,name))) return
      await wait(100)
    }
    assert.fail('Timed out waiting for '+name)
  }
  fixture=spawn(exe,[],{cwd:dir})
  await seen('ready')
  let view
  for(let i=0;i<12;i++){
    view=await helper.buttons({app,owner:process.pid,expires:Date.now()+20000})
    if(view.buttons.includes('Run test')) break
    await wait(250)
  }
  assert.equal(view.pid,fixture.pid)
  assert.equal(view.title,'Fixture')
  assert(view.buttons.includes('Run test'),JSON.stringify(view))
  const request={app,owner:process.pid,button:'Run test',target:view,expires:Date.now()+9000}
  await assert.rejects(helper.buttons({...request,target:{...view,title:'Changed'}}),/Window changed/)
  assert(!existsSync(join(dir,'pressed')))
  await helper.buttons(request)
  await seen('pressed')
  console.log('PASS Windows UI Automation, title guard and button invocation')
} finally {
  helper.dispose()
  fixture?.kill()
  rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200})
}
