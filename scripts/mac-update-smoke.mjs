import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { downloadMac, stageMac, signedAsset, verifyImage } from '../src/main/mac-update.ts'
import { manifest, signingKey, signMac } from './mac-signing.mjs'

const root = await mkdtemp(join(tmpdir(),'stub updater '))
const clean = dir => rm(dir,{recursive:true,force:true})
try {
  const dummy = join(root,'dummy.app')
  await mkdir(dummy)
  const pin = join(root,'key.json')
  await writeFile(pin,'{"key":""}')
  const {secret} = signingKey(root,pin)
  const {key} = JSON.parse(await readFile(pin))
  assert.equal(signingKey(root,pin).initialized,false)
  assert.throws(()=>signingKey(join(root,'other'),pin))
  const version = '0.2.0'
  for (const arch of ['arm64','x64']) await writeFile(join(root,'STUB-'+arch+'.dmg'),'package-'+arch)
  const exe = join(root,'STUB-Setup-'+version+'.exe')
  await writeFile(exe,'windows')
  signMac(root,version,secret)
  const base = 'https://example.invalid/releases'
  const fetch = async url=>{
    assert(url.startsWith(base+'/download/v'+version+'/'))
    return new Response(await readFile(join(root,url.split('/').pop())))
  }
  const windows = {path:exe,...await signedAsset(base,version,'win32-x64',key,fetch)}
  await verifyImage(windows)
  await writeFile(exe,'changed')
  await assert.rejects(verifyImage(windows),/подлинность/)
  console.log('PASS Windows signed installer digest and cache modification rejection')
  for (const arch of ['arm64','x64']) {
    const progress = []
    const get = (handler=fetch) => downloadMac(base,version,arch,key,handler,n=>progress.push(n))
    const result = await get()
    try {
      assert.equal(progress.at(-1),100)
      assert.equal(await readFile(result.path,'utf8'),'package-'+arch)
      await writeFile(result.path,'replaced')
      await assert.rejects(stageMac(result,dummy),/подлинность/)
    } finally { await clean(result.dir) }
    for (const bad of ['','wrong','x'.repeat(100),'x'.repeat(('package-'+arch).length)]) {
      await assert.rejects(get(url=>url.endsWith(manifest) ? fetch(url) : new Response(bad)))
    }
    const signed = JSON.parse(await readFile(join(root,manifest)))
    signed.payload = signed.payload.replace(version,'0.3.0')
    await assert.rejects(get(()=>new Response(JSON.stringify(signed))),/подлинность/)
    await assert.rejects(downloadMac(base,'0.3.0',arch,key,()=>fetch(base+'/download/v'+version+'/'+manifest),()=>{}),/подлинность/)
  }
  console.log('PASS Ed25519 pinning, version, architecture, digest, length, tampering before install')
  if (process.platform === 'darwin' && process.argv[2]) {
    const live = process.env.STUB_TEST_APP
    assert(live && live.includes('/stub-install.') && live.endsWith('/Applications/STUB.app'))
    const path = resolve(process.argv[2])
    const sha256 = createHash('sha256').update(await readFile(path)).digest('hex')
    const stage = await stageMac({path,dir:root,version:JSON.parse(await readFile('package.json')).version,arch:process.arch,sha256},live)
    await clean(stage)
    // Exercise the packaged helper against disposable apps with a controlled startup result.
    for (const fail of [false,true]) {
      const area = await mkdtemp(join(root,'fixture-'))
      const app = join(area,'STUB.app')
      const staging = await mkdtemp(join(area,'.stub-update-'))
      const next = join(staging,'STUB.app')
      const binary = 'Contents/MacOS/STUB'
      const helper = 'Contents/Resources/stub-install'
      for (const bundle of [app,next]) await mkdir(join(bundle,'Contents/MacOS'),{recursive:true})
      await mkdir(join(app,'Contents/Resources'))
      await copyFile(join(live,helper),join(app,helper))
      const old = '#!/bin/sh\nexit 0\n'
      const fresh = '#!/bin/sh\n'+(fail ? 'exit 1' : 'touch "$PWD/updated-$$"')+'\n'
      await writeFile(join(app,binary),old,{mode:0o755})
      await writeFile(join(next,binary),fresh,{mode:0o755})
      execFileSync(join(app,helper),['0',app,staging,area],{cwd:area,timeout:15000})
      assert.equal(await readFile(join(app,binary),'utf8'),fail ? old : fresh)
      assert(!existsSync(staging))
    }
    console.log('PASS actual DMG staging and packaged atomic swap, confirmation and rollback')
  }
} finally { await clean(root) }
