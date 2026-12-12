import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'

const source = stripTypeScriptTypes(await readFile(new URL('../src/main/updates.ts', import.meta.url), 'utf8'))

async function fixture(platform, arch = 'x64') {
  const calls = { checks: 0, downloads: 0, installs: 0, urls: [] }
  const release = { version: '0.1.9', online: true }
  const updater = new EventEmitter()
  updater.checkForUpdates = async () => {
    calls.checks++
    if (!release.online) throw Error('offline')
    return { isUpdateAvailable: release.version !== '0.1.9', updateInfo: { version: release.version } }
  }
  updater.downloadUpdate = async () => {
    calls.downloads++
    return ['STUB-Setup.exe']
  }
  updater.quitAndInstall = () => { calls.installs++ }
  const electron = {
    app: { once() {}, getPath:()=>'/tmp', quit:()=>{calls.quit=true}, getVersion: () => '0.1.9', isPackaged: true },
    net: { fetch: async () => ({ ok: release.online, json: async () => ({ tag_name: 'v' + release.version }) }) },
    shell: { openExternal: async url => { calls.urls.push(url) } }
  }
  let tick
  const context = vm.createContext({ process: { platform, arch }, setInterval(cb, ms) {
    assert.equal(ms, 15 * 60_000)
    tick = cb
  } })
  const mod = new vm.SourceTextModule(source, { context })
  await mod.link(name => {
    const values = name === 'electron' ? electron : name === 'node:fs' ? {rmSync() {}} : name === './mac-public.json' ? { default: {key:'test'} }
      : name === './mac-update' ? {
        signedAsset: async ()=>({size:7,sha256:'test'}),
        verifyImage: async file=>{
          assert.equal(file.path,'STUB-Setup.exe')
          if (release.invalid) throw Error('invalid installer')
        },
        downloadMac: async (_base,version,arch,_key,_fetch,progress)=>{
          calls.downloads++
          if (!release.online) throw Error('offline')
          progress(60)
          return {version,arch}
        },
        installMac: async d=>{
          assert.equal(d.arch,arch)
          assert.equal(d.version,release.version)
          if (release.readonly) throw Error('readonly')
          calls.installs++
        }
      } : { autoUpdater: updater }
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value)
    }, { context })
  })
  await mod.evaluate()
  const api = mod.namespace
  api.startUpdates(() => {})
  await api.checkForUpdates()
  return { api, updater, calls, release, tick, status: () => api.updateState().status }
}

test('Windows checks only notify, download and installation require separate actions', async () => {
  const { api, updater, calls, release, tick, status } = await fixture('win32')
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(calls.checks, 1)
  assert.equal(status(), 'none')
  release.version = '0.1.10'
  tick()
  await api.checkForUpdates()
  assert.equal(status(), 'available')
  assert.equal(api.updateState().version, release.version)
  await api.checkForUpdates()
  api.installUpdate()
  assert.equal(calls.downloads, 0)
  assert.equal(calls.installs, 0)
  release.version = '0.1.11'
  tick()
  await api.downloadUpdate('0.1.10')
  assert.equal(calls.downloads, 0)
  release.online = false
  await api.checkForUpdates()
  assert.equal(status(), 'available')
  const download = updater.downloadUpdate
  updater.downloadUpdate = async () => { throw Error('offline') }
  await api.downloadUpdate(release.version)
  assert.equal(api.updateState().message, 'offline')
  assert.equal(updater.disableWebInstaller,true)
  let finish
  updater.downloadUpdate = () => new Promise(resolve=>{finish=resolve})
  const pending = Promise.all([api.downloadUpdate(release.version),api.downloadUpdate(release.version)])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(status(), 'downloading')
  updater.emit('download-progress', { percent: 42.2 })
  await api.checkForUpdates()
  assert.equal(api.updateState().percent, 42)
  updater.emit('update-downloaded', { version: release.version })
  assert.equal(status(),'downloading')
  release.invalid = true
  finish(['STUB-Setup.exe'])
  await pending
  assert.equal(status(),'available')
  updater.downloadUpdate = download
  release.invalid = false
  await api.downloadUpdate(release.version)
  release.invalid = true
  await api.installUpdate()
  assert.equal(calls.installs,0)
  assert.equal(status(),'available')
  release.invalid = false
  await api.downloadUpdate(release.version)
  tick()
  assert.equal(status(), 'ready')
  assert.equal(calls.installs, 0)
  await Promise.all([api.installUpdate(),api.installUpdate()])
  assert.equal(calls.installs, 1)
})

for (const [platform, arch, asset] of [['win32','x64','STUB-Setup.exe'],['darwin','x64','STUB-x64.dmg'],['darwin','arm64','STUB-arm64.dmg']]) {
  test('latest installer is immediately downloadable on ' + platform + ' ' + arch, async () => {
    const { api, calls, status } = await fixture(platform,arch)
    assert.equal(status(),'none')
    await api.downloadLatestInstaller()
    assert.deepEqual(calls.urls,['https://github.com/qpsychocode/stub-releases/releases/latest/download/' + asset])
    assert.equal(calls.installs,0)
    assert.equal(status(),'none')
  })
}

for (const arch of ['x64', 'arm64']) {
  test('macOS downloads in-app and installs only on confirmation (' + arch + ')', async () => {
    const { api, calls, release, tick, status } = await fixture('darwin', arch)
    assert.equal(status(), 'none')
    release.version = '0.1.10'
    tick()
    await api.checkForUpdates()
    assert.equal(status(), 'available')
    api.installUpdate()
    assert.deepEqual(calls.urls, [])
    release.online = false
    await api.downloadUpdate(release.version)
    assert.equal(status(),'available')
    release.online = true
    await api.downloadUpdate(release.version)
    assert.deepEqual(calls.urls, [])
    assert.equal(status(),'ready')
    assert.equal(calls.installs, 0)
    release.readonly = true
    await api.installUpdate()
    assert.equal(status(),'ready')
    assert.equal(api.updateState().message,'readonly')
    assert(!calls.quit)
    release.readonly = false
    await Promise.all([api.installUpdate(),api.installUpdate()])
    assert.equal(calls.installs,1)
    assert(calls.quit)
  })
}
