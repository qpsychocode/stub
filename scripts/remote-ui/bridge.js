// Chromium stand-in for the Electron preload. Wire just the calls needed for
// the scenario to the test process and use STUB's web defaults for the rest.
{
  const api = window.api = Fixture.api
  const remote = new Set(), changed = new Set()
  function subscribe(set) { return cb=>{ set.add(cb); return ()=>set.delete(cb) } }
  const pending = new Set()
  let stopping = false
  const call = async (...args)=>{
    const request = window.hostCall(...args)
    pending.add(request)
    try { return await request }
    finally { pending.delete(request) }
  }
  window.stopFixture = async()=>{
    stopping = true
    while (pending.size) await Promise.all([...pending])
  }
  api.remote.action = a=>call('action',a)
  api.remote.onChange = subscribe(remote)
  api.store.load = ()=>call('load')
  api.store.save = d=>call('save',d)
  api.chat.saveAccount = a=>call('saveAccount',a)
  api.chat.accounts = ()=>call('accounts')
  api.chat.onSync = subscribe(changed)
  let state={remote:0,board:0}
  const poll = async()=>{
    if (stopping) return
    const next = await call('poll')
    if (stopping) return
    if (next.board!==state.board) for(const cb of changed) cb()
    if (next.remote!==state.remote) {
      const current = await api.remote.action({kind:'status'})
      for (const cb of remote) cb(current)
    }
    state=next
    setTimeout(poll,120)
  }
  poll()
}
