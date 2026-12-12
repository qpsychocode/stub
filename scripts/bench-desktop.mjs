// Compare unpacked Windows builds on the same host. Only the temporary instance is measured.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'

const dir = resolve(process.argv[2] || 'dist/win-unpacked')
const bytes = readdirSync(dir,{recursive:true}).map(name=>statSync(join(dir,name))).reduce((s,f)=>s+(f.isFile()?f.size:0),0)
const profile = mkdtempSync(join(tmpdir(),'stub-bench-'))
const modelDir = process.env.STUB_TEST_ASR_MODEL || join(profile,'missing')
writeFileSync(join(profile,'stub-data.json'),JSON.stringify({settings:{modelDir},tickets:[]}))
const begin = performance.now()
const app = spawn(join(dir,'STUB.exe'),['--user-data-dir='+profile,'--remote-debugging-port=0'], {
  env:{...process.env, APPDATA:profile, LOCALAPPDATA:profile, USERPROFILE:profile}, windowsHide:true,stdio:'ignore'
})
let ws
try {
  const {readFileSync} = await import('node:fs')
  while (!ws && performance.now()-begin<20000 && app.exitCode===null) {
    await wait(20)
    let port
    try { port = parseInt(readFileSync(join(profile,'DevToolsActivePort'),'utf8')) } catch { continue }
    const pages = await fetch('http://127.0.0.1:'+port+'/json').then(r=>r.json()).catch(()=>[])
    const page = pages.find(p=>p.url.endsWith('index.html'))
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl)
  }
  if (!ws) throw Error('STUB did not open')
  await once(ws,'open')
  async function evaluate(expression) {
    const reply = once(ws,'message',{signal:AbortSignal.timeout(20000)})
    ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}))
    const result = JSON.parse((await reply)[0].data).result
    if (!result || result.exceptionDetails) throw Error(JSON.stringify(result))
    return result.result.value
  }
  await evaluate("new Promise(r=>{const check=()=>document.querySelector('.stage')?requestAnimationFrame(()=>r(true)):requestAnimationFrame(check);check()})")
  const boardMs=Math.round(performance.now()-begin)
  await wait(8000)
  function measure() {
    const metrics = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',[
      '$rows=Get-CimInstance Win32_Process',
      'function Measure-Tree([int]$root){ $rows | Where-Object ProcessId -eq $root | Select-Object Name,PrivatePageCount,WorkingSetSize',
      '$rows | Where-Object ParentProcessId -eq $root | ForEach-Object { Measure-Tree $_.ProcessId } }',
      'Measure-Tree '+app.pid+' | ConvertTo-Json -Compress'
    ].join('\n')],{windowsHide:true,encoding:'utf8'})
    const rows=JSON.parse(metrics)
    const sum=key=>rows.reduce((s,p)=>s+Number(p[key]),0)
    return {privateMB:Math.round(sum('PrivatePageCount')/1e6),rssMB:Math.round(sum('WorkingSetSize')/1e6),
      processes:rows.map(p=>p.Name)}
  }
  console.log({bytes,boardMs,...measure(),asr:await evaluate('(async()=> (await window.api.asr.status()).state)()')})
  if (process.env.STUB_TEST_ASR_MODEL && process.env.STUB_TEST_RECORD) {
    const record = () => evaluate(`(async()=>{
      const a = window.api.asr
      const start = performance.now()
      const ready = a.start("ru")
      a.push(new Float32Array(16000))
      await ready
      const warmupMs = Math.round(performance.now()-start)
      await a.stop()
      return {warmupMs, state:(await a.status()).state}
    })()`)
    console.log('first',await record(),'second',await record(),measure())
    if (process.env.STUB_TEST_IDLE) {
      await wait(63000)
      console.log('idle',measure(),'restart',await record())
    }
  }
} finally {
  ws?.close()
  if (app.exitCode===null && app.signalCode===null) {
    const exit = once(app,'exit')
    app.kill()
    await exit
  }
  rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:150})
}
