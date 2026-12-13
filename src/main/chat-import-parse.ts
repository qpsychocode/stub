import { createHash } from 'node:crypto'
import type { ImportSource, ImportedChat, ImportedTurn } from '../shared/chat-import.ts'

// Input comes from user-selected exports or local transcripts. Never spread a
// provider object into STUB storage. Only these text fields cross the boundary.
type Row=Record<string,any>
type Source=ImportedChat['source']
const string=(v:unknown)=>typeof v==='string' ? v : ''
const rows=(v:unknown):Row[]=>Array.isArray(v) ? v.filter(x=>x && typeof x==='object' && !Array.isArray(x)) : []
const label=(v:unknown,n:number)=>string(v).replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,n)
const idOf=(v:unknown)=>typeof v==='string' && /^[\w-]{1,128}$/.test(v) ? v:''
function timestamp(v:unknown) {
  const raw=/^\d{10}(?:\d{3})?$/.test(string(v)) ? Number(v):v
  const ms=typeof raw==='number' ? Math.trunc(raw<1e11 ? raw*1000:raw) : Date.parse(string(raw))
  return Number.isSafeInteger(ms) && ms>0 && ms<=Date.now()+86400000 ? ms : 0
}

function visibleText(value:unknown):string {
  const parts=Array.isArray(value)? value : [value]
  return parts.map(part=>{
    if (typeof part==='string') return part
    if (!part || part.thought || part.synthetic || part.ignored || part.functionCall || part.functionResponse ||
        (part.type && !['text','input_text','output_text'].includes(part.type))) return ''
    return string(part.text)
  }).filter(Boolean).join('\n')
}

function turnText(row:Row) {
  if (row.recipient && row.recipient!=='all' || row.metadata?.is_visually_hidden_from_conversation ||
      row.metadata?.is_user_system_message || row.isMeta || row.isSidechain || row.isCompactSummary ||
      row.toolUseResult || row.phase==='commentary' || row.channel && row.channel!=='final') return ''
  const c=row.displayContent ?? row.content ?? row.parts ?? row.text
  if (c?.content_type && !['text','multimodal_text'].includes(c.content_type)) return ''
  const text=visibleText(Array.isArray(c) && !c.length ? row.text : c?.parts ?? c).replace(/\r\n/g,'\n').replace(/\x00/g,'')
    .replace(/^[ \t]*STUB_(?:BROWSER|TICKETS|TITLE|FORK|DELEGATE)\b[^\n]*$/gm,'').trim()
  if (/^(?:# AGENTS\.md instructions for |<(?:environment_context|system-reminder|local-command-[\w-]+|task-notification|command-[\w-]+|permissions instructions|turn_aborted|subagent_notification|user_instructions)\b)/i.test(text))
    return ''
  return text
}

function pair(messages:Row[],defaultModel:unknown):ImportedTurn[] {
  const turns:ImportedTurn[]=[]
  let size=0
  for (const row of messages) {
    const role=row.author?.role ?? row.role ?? row.sender ?? row.type
    const user=role==='user' || role==='human'
    if (!user && !['assistant','model','gemini','bot'].includes(role)) continue
    const text=turnText(row)
    if (!text) continue
    size+=text.length
    if (size>4000000) throw Error('IMPORT_LIMIT')
    const last=turns.at(-1), model=label(row.metadata?.model_slug ?? row.model ?? row.modelID ?? defaultModel,100)
    if (!user && last) {
      last.reply+=(last.reply?'\n\n':'')+text
      if (model) last.model=model
    } else {
      if (turns.length>=5000) throw Error('IMPORT_LIMIT')
      const created=timestamp(row.create_time ?? row.created_at ?? row.timestamp ?? row.time?.created ?? row.created)
      turns.push({created,message:user ? text:'',reply:user ? '':text,model})
    }
  }
  // ChatService.history follows SQLite insertion order. Sort complete pairs
  // only when the export supplies every timestamp. Otherwise respect the
  // transcript order and give undated turns their nearest known date.
  if (turns.every(turn=>turn.created)) return turns.sort((a,b)=>a.created-b.created)
  let date=turns.find(turn=>turn.created)?.created ?? Date.now()
  for (const turn of turns) {
    turn.created ||= date
    date=turn.created
  }
  return turns
}

// A ChatGPT export is a tree. Current node -> root selects the last visible
// branch instead of appending discarded retries and edits as extra replies.
function selectedPath(mapping:Row,leaf:unknown):Row[] {
  const keys=Object.keys(mapping)
  let key=string(leaf) || keys.at(-1) || ''
  const path:Row[]=[],seen=new Set<string>()
  while (key && Object.hasOwn(mapping,key)) {
    if (seen.has(key)) throw Error('IMPORT_FILE')
    seen.add(key)
    const item=mapping[key]
    if (item?.message) path.push(item.message)
    key=string(item?.parent)
  }
  return path.reverse()
}

function codexMessages(items:Row[]) {
  const users=items.some(i=>i.type==='event_msg' && i.payload?.type==='user_message')
  const replies=items.some(i=>i.type==='event_msg' && i.payload?.type==='agent_message' && i.payload.phase!=='commentary')
  const result:Row[]=[]
  let model=''
  for (const {type,payload:p,timestamp} of items) {
    if (!p) continue
    if (type==='turn_context') model=string(p.model)
    if (type==='event_msg' && (p.type==='user_message' || p.type==='agent_message'))
      result.push({timestamp,role:p.type==='user_message'?'user':'assistant',content:p.message,phase:p.phase,model})
    else if (type==='response_item' && p.type==='message' && (p.role==='user' && !users || p.role==='assistant' && !replies))
      result.push({timestamp,role:p.role,content:p.content,phase:p.phase,model})
  }
  return result
}

function geminiRecords(items:Row[]) {
  // Recent Gemini CLI histories are line-based. Apply message corrections
  // and rewinds without importing tool-call patch data or private thoughts.
  const messages=new Map<string,Row>()
  for (const row of items) {
    const meta=row.$set, patch=row.$patch
    if (Array.isArray(meta?.messages)) {
      messages.clear()
      for (const msg of rows(meta.messages)) if (idOf(msg.id)) messages.set(msg.id,msg)
    } else if (row.$rewindTo && messages.has(row.$rewindTo)) {
      const keys=Array.from(messages.keys())
      for(let n=keys.indexOf(row.$rewindTo)+1;n<keys.length;n++) messages.delete(keys[n])
    } else if (patch) {
      if (Array.isArray(patch.removeIds)) for (const id of patch.removeIds) messages.delete(id)
      for (const change of [patch,...rows(patch.updates)]) {
        const msg=messages.get(change.id)
        if (msg && change.content!==undefined) msg.content=change.content
      }
    } else if (idOf(row.id)) messages.set(row.id,row)
  }
  return [...messages.values()]
}

function transcript(items:Row[]):Row {
  const session=items.find(i=>i.type==='session_meta')?.payload
  if (session || items.some(i=>i.type==='response_item' || i.type==='event_msg'))
    return {source:'codex',id:session?.id,messages:codexMessages(items)}
  const first=items.find(i=>i.sessionId || i.$set?.sessionId)
  if (first?.projectHash || first?.$set?.sessionId || items.some(i=>i.type==='gemini'))
    return {source:'gemini',id:first?.sessionId ?? first?.$set.sessionId,messages:geminiRecords(items)}
  if (items.some(i=>i.message?.role==='user' || i.message?.role==='assistant')) {
    const messages=[]
    for (const i of items) {
      if (i.isMeta || i.isSidechain || i.isCompactSummary || i.toolUseResult || !['user','assistant'].includes(i.type)) continue
      if (i.message?.role===i.type) messages.push({role:i.type,content:i.message.content,timestamp:i.timestamp,model:i.message.model})
    }
    return {source:'claude',id:first?.sessionId,messages}
  }
  return {messages:items}
}

function takeout(items:Row[]):Row[] {
  const result:Row[]=[]
  const byId=new Map<string,Row>()
  for (const activity of items) {
    if (!/gemini|bard/i.test(string(activity.header)) && !/gemini/i.test(string(activity.titleUrl))) continue
    const user=string(activity.title).replace(/^(?:Prompted |Запрос:?\s*)/i,'')
    const markup=rows(activity.safeHtmlItem).map(it=>string(it.html)).join('\n')
    const text=markup.replace(/<(?:br|\/p|\/li|\/div)\b[^>]{0,512}>/gi,'\n')
      .replace(/<[^>]{1,1024}>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"')
      .replace(/&#39;/g,"'").replace(/&nbsp;/g,' ').replace(/&amp;/g,'&') || string(activity.description)
    if (!user || !text) continue
    const id=string(activity.titleUrl).match(/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/([\w-]+)/)?.[1]
    let chat=id && byId.get(id)
    if (!chat) {
      chat={id,source:'gemini',messages:[]}
      result.push(chat)
      if (id) byId.set(id,chat)
    }
    chat.messages.push({role:'user',timestamp:activity.time,text:user},{role:'assistant',timestamp:activity.time,text})
  }
  for (const item of byId.values()) item.messages.sort((a:Row,b:Row)=>string(a.timestamp).localeCompare(string(b.timestamp)))
  return result
}

function conversations(data:unknown):Row[] {
  if (!data || typeof data!=='object') return []
  if (!Array.isArray(data)) {
    const obj=data as Row
    if (Array.isArray(obj.conversations)) return rows(obj.conversations)
    if (Array.isArray(obj.chats)) return rows(obj.chats)
    if (obj.role || obj.type==='user' || obj.type==='assistant') return [transcript([obj])]
    return [obj]
  }
  const all=rows(data)
  if (all.some(i=>i.mapping || i.chat_messages || Array.isArray(i.messages) || Array.isArray(i.contents))) return all
  if (all.some(i=>i.header && i.time && i.title)) return takeout(all)
  return [transcript(all)]
}

export function parseChats(data:unknown,source:ImportSource,id:string):ImportedChat[] {
  const result:ImportedChat[]=[]
  for (const item of conversations(data)) {
    const key=idOf(item.conversation_id ?? item.uuid ?? item.id ?? item.info?.id ?? item.sessionId)
    if (id && key!==id) continue
    let provider:Source=source==='auto'?'other':source
    let messages=rows(item.messages ?? item.contents)
    if (item.mapping && typeof item.mapping==='object') {
      provider='chatgpt'
      messages=selectedPath(item.mapping,item.current_node)
    } else if (Array.isArray(item.chat_messages)) {
      provider='claude'
      messages=rows(item.chat_messages)
      if (item.current_leaf_message_uuid) {
        const tree=Object.fromEntries(messages.map(m=>[m.uuid,{message:m,parent:m.parent_message_uuid}]))
        messages=selectedPath(tree,item.current_leaf_message_uuid)
      }
    } else if (item.info?.id && messages.some(m=>m.info?.role)) {
      provider='opencode'
      messages=messages.map(({info,parts})=>({role:info?.role,time:info?.time,model:info?.modelID,content:parts}))
    } else if (item.projectHash || item.contents || messages.some(m=>m.type==='gemini')) provider='gemini'
    else if (['claude','codex','gemini','chatgpt','opencode'].includes(item.source)) provider=item.source
    if (source!=='auto' && source!=='other' && source!==provider) continue
    const turns=pair(messages,item.default_model_slug ?? item.model)
    if (!turns.length) continue
    const title=label(item.title ?? item.name ?? item.info?.title,140) || label(turns[0].message || turns[0].reply,100)
    const fallback=()=>createHash('sha256').update(JSON.stringify(turns.map(t=>[t.message,t.reply]))).digest('hex').slice(0,32)
    result.push({source:provider,title,id:key || fallback(),turns})
    if (result.length>10000) throw Error('IMPORT_LIMIT')
  }
  return result
}
