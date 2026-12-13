// Fixed script in a private JS world. Only JSON arguments cross the boundary.
// Keep references there so a replacement element cannot inherit a pending click.
export function pageScript(request:Record<string,unknown>) {
  return '(' + inspectPage + ')(' + JSON.stringify(request) + ')'
}

const inspectPage = String.raw`function (req) {
  if (req.url !== location.href || Date.now()>req.expires) return null
  if (req.action === 'scroll') window.scrollBy({top:innerHeight * (req.direction === 'up' ? -.8 : .8),behavior:'instant'})
  const describe = el => {
    const rect = el.getBoundingClientRect()
    if (rect.bottom<0 || rect.top>innerHeight || rect.right<0 || rect.left>innerWidth) return
    if (!rect.width || !rect.height || !el.checkVisibility({opacityProperty:true,visibilityProperty:true}) ||
        el.matches(':disabled,[aria-disabled=true]') || el.closest('[inert],[aria-hidden=true]')) return
    const field = el.matches('input,textarea')
    if (field && (!['text','search','textarea'].includes(el.type) || el.readOnly ||
        /pass|card|token|secret|one-time|otp|cc-|cvv|username/i.test([el.autocomplete,el.id,el.name,el.placeholder].join(' ')))) return
    if (el.matches('a') && (!/^https?:/.test(el.href) || el.href.length>2048 || el.username || el.password)) return
    const label = (el.getAttribute('aria-label') || (field ? el.placeholder || el.name : el.innerText) ||
        el.title || '').replace(/\s+/g,' ').trim().slice(0,140)
    if (!label && !field) return
    return {kind:field ? 'field' : el.matches('a') ? 'link' : 'button',label,href:el.matches('a') ? el.href.slice(0,2048) : ''}
  }
  if (req.action === 'click' || req.action === 'fill') {
    const el = globalThis.stubItems?.[req.ref]
    const current = el?.isConnected && describe(el)
    if (!current || JSON.stringify(current) !== req.signature || (current.kind === 'field') !== (req.action === 'fill')) return null
    globalThis.stubItems = []
    el.scrollIntoView({block:'center'})
    if (req.action === 'click') el.click()
    else {
      el.value = req.text
      el.dispatchEvent(new Event('input',{bubbles:true}))
      el.dispatchEvent(new Event('change',{bubbles:true}))
    }
    return {done:true}
  }
  const controls = [], items = []
  for (const el of document.querySelectorAll('a[href],button,[role=button],input,textarea')) {
    if (controls.length >= 100) break
    const c = describe(el)
    if (!c) continue
    const ref = items.length
    items.push(el)
    controls.push({ref,...c})
  }
  globalThis.stubItems = items
  // Windowed text lets the agent read beyond the first page without dumping the entire DOM.
  let text='', count=0
  if (document.body) {
    const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
    const range=document.createRange()
    while (walker.nextNode() && count++<15000 && text.length<12000) {
      const node=walker.currentNode, parent=node.parentElement
      if (!parent || !node.data.trim() || parent.closest('script,style,noscript,textarea,select,[contenteditable],[aria-hidden=true]')) continue
      range.selectNodeContents(node)
      const r=range.getBoundingClientRect()
      if (r.width && r.height && r.bottom>=0 && r.top<=innerHeight && getComputedStyle(parent).visibility==='visible')
        text+=node.data.trim().slice(0,12000)+'\n'
    }
  }
  return {url:location.href,title:document.title.slice(0,200),text:text.slice(0,12000),controls,more:scrollY+innerHeight<document.documentElement.scrollHeight-1}
}`
