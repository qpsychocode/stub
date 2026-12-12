import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import vm from 'node:vm'
import { join } from 'node:path'

const workers = []
const timers = new Set()
class Worker extends EventEmitter {
  messages = []
  killed = false
  postMessage(m) { this.messages.push(m) }
  kill() { this.killed = true; this.emit('exit', 0) }
  status(state) { this.emit('message', {type:'status',status:{state,modelName:'model',modelDir:'model'}}) }
  reply() { this.emit('message',{type:'reply',reqId:this.messages.findLast(m=>m.reqId).reqId,ok:true}) }
}
const context = vm.createContext({
  process:{platform:'win32',env:{}}, __dirname:'.',
  setTimeout(fn, delay) {
    assert.equal(delay,60000)
    timers.add(fn)
    return {unref:()=>fn}
  },
  clearTimeout(fn) { timers.delete(fn) }
})
const modules = {
  electron:{app:{},utilityProcess:{fork(){const worker = new Worker(); workers.push(worker); return worker}}},
  'node:path':{join},
  './model':{discoverModel:dir=>dir ? {model:{name:dir,dir}} : {}}
}
const mod = new vm.SourceTextModule(stripTypeScriptTypes(await readFile(new URL('../src/main/asr.ts',import.meta.url),'utf8'),{mode:'transform'}), {context})
await mod.link(name => new vm.SyntheticModule(Object.keys(modules[name]), function(){
  for (const [k,v] of Object.entries(modules[name])) this.setExport(k,v)
},{context}))
await mod.evaluate()
const manager = new mod.namespace.AsrManager(()=>{},()=>{})
manager.load('')
await assert.rejects(manager.start('ru'))
manager.setRefine('refine')
manager.load('model')
assert.equal(workers.length,0)
const first = manager.start('ru')
const w = workers[0]
manager.push(new Float32Array([0.3]))
assert.deepEqual(w.messages.map(m=>m.type),['load','refine','start','push'])
await assert.rejects(manager.start('ru'))
w.status('ready')
assert.equal(timers.size,0)
w.status('listening')
w.reply()
await first
const stop = manager.stop()
w.status('ready')
w.reply()
await stop
assert.equal(timers.size,1)
const second = manager.start('ru')
assert.equal(timers.size,0)
w.status('listening')
w.reply()
await second
manager.cancel()
w.status('ready')
assert.equal(workers.length,1)
assert.equal(timers.size,1)
for (const fn of timers) fn()
assert.ok(w.killed)
const restarted = manager.start('ru')
assert.equal(workers.length,2)
w.status('error')
assert.equal(manager.getStatus().state,'loading')
workers[1].emit('exit',1)
await assert.rejects(restarted)
assert.equal(manager.getStatus().state,'ready')
const reload = manager.reload('another')
const duplicate = manager.reload('another')
await assert.rejects(manager.reload('different'), /занято/)
assert.equal(workers[2].messages.filter(m=>m.type==='load').length,1)
workers[2].status('ready')
assert.equal((await reload).state,'ready')
assert.equal(await duplicate,await reload)
manager.dispose()
assert.equal(timers.size,0)
console.log('ASR idle release, startup ordering, reuse, recovery and shutdown OK')
