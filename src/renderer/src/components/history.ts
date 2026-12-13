import type { ChatThread } from '@shared/chat'
const readKey=(id:string)=>'stub-seen-'+id
const start='stub-first-inbox'
export function unread(id:string,updated:number) {
  if(!localStorage.getItem(start))localStorage.setItem(start,String(Date.now()))
  return updated>Number(localStorage.getItem(readKey(id)) || localStorage.getItem(start))
}
export function markSeen(t:ChatThread){
  if(t.updated && t.workStatus!=='running') localStorage.setItem(readKey(t.id),String(t.updated))
}
export function readHistoryMap<T extends string | boolean>(key:string):Record<string,T>{
  try {
    const value=JSON.parse(localStorage.getItem(key)||'{}')
    if(value && typeof value==='object' && !Array.isArray(value))return value
  } catch { /* Ignore damaged local preferences. */ }
  return {}
}

export function chatTree(threads:ChatThread[]) {
  type Node = {thread:ChatThread; activity:number; children:Node[]}
  const nodes=new Map<string,Node>()
  for(const thread of threads) nodes.set(thread.id,{thread,activity:thread.updated,children:[]})
  const roots:Node[]=[]
  for(const node of nodes.values()){
    const parent=node.thread.parentId && nodes.get(node.thread.parentId)
    if(parent)parent.children.push(node)
    else roots.push(node)
  }
  // A background task counts as activity even when its branch is collapsed.
  function order(rows:Node[]){
    for(const node of rows){
      order(node.children)
      node.activity=Math.max(node.activity,node.children[0]?.activity ?? 0)
    }
    rows.sort((a,b)=>b.activity-a.activity)
  }
  order(roots)
  return roots
}
