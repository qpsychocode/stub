import assert from 'node:assert/strict'
import { rendererPolicy } from '../src/main/renderer-policy.ts'

for (const url of ['file:///Applications/STUB.app/Contents/Resources/app.asar/renderer/index.html',
  'file:///C:/Program%20Files/STUB/index.html', 'http://localhost:5173/']) {
  const frame = { url }
  const wc = { mainFrame: frame, isDestroyed: () => false }
  const policy = rendererPolicy(url, () => wc)
  assert.equal(policy.trustedPage(url + '#chat'), true)
  for (const other of ['file:///tmp/index.html', 'https://example.com/', 'http://localhost:51730/', 'about:blank', '']) {
    assert.equal(policy.trustedPage(other), false)
  }
  const ipc = new Map()
  const register = (name, fn) => ipc.set(name, fn)
  const bound = policy.bind({ handle: register, on: register }, 'save')
  let count = 0
  bound.on('save', e => { count++; e.returnValue = true })
  bound.on('write', () => count++)
  bound.handle('read', () => ++count)
  const main = { sender: wc, senderFrame: frame }
  ipc.get('save')(main)
  assert.equal(main.returnValue, true)
  ipc.get('write')(main)
  assert.equal(ipc.get('read')(main), 3)
  for (const event of [{ sender: { ...wc }, senderFrame: frame }, { sender: wc, senderFrame: { url } },
    { sender: wc, senderFrame: null }]) {
    ipc.get('save')(event)
    assert.equal(event.returnValue, false)
    ipc.get('write')(event)
    assert.throws(() => ipc.get('read')(event), /Untrusted/)
  }
  assert.equal(count, 3)
  assert.equal(policy.microphone(wc, 'media', true, url, ['audio']), true)
  for (const types of [undefined, [], ['video'], ['audio', 'video']]) {
    assert.equal(policy.microphone(wc, 'media', true, url, types), false)
  }
  assert.equal(policy.microphone(wc, 'media', false, url, ['audio']), false)
  assert.equal(policy.microphone({ ...wc }, 'media', true, url, ['audio']), false)
  frame.url = 'file:///tmp/index.html'
  assert.throws(() => ipc.get('read')(main), /Untrusted/)
  assert.equal(policy.microphone(wc, 'media', true, url, ['audio']), false)
}
console.log('PASS main window IPC, navigation and microphone policy')
