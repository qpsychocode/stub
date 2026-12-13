import type {ApiEndpoint} from '../shared/api-endpoints.ts'
import type {ChatModel} from '../shared/chat.ts'

const modelId=/^[A-Za-z0-9][A-Za-z0-9._:/#+@-]{0,179}$/
const invalid='API вернул ответ в неподдерживаемом формате.'
const choose='Выбери модель в чате или укажи её в настройках API.'
const MiB=1024*1024

// Only locally authored diagnostics can reach the renderer. Provider errors,
// statusText and even fetch exceptions may contain credentials or prompt text.
class ApiError extends Error {}

function auth(endpoint:ApiEndpoint,key:string):Record<string,string> {
  const headers:Record<string,string>={accept:'application/json'}
  if (!key && endpoint.preset!=='custom' || key && !/^[!-~]{1,8192}$/.test(key))
    throw new ApiError('Проверь API-ключ в настройках подключения.')
  if (endpoint.protocol==='anthropic') {
    headers['anthropic-version']='2023-06-01'
    if (key) headers['x-api-key']=key
  } else if (key) headers.authorization='Bearer '+key
  return headers
}

async function* chunks(response:Response,limit:number,idle:NodeJS.Timeout) {
  if (!response.body) throw new ApiError(invalid)
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
  try {
    while (true) {
      const {value,done}=await reader.read()
      if (done) break
      idle.refresh()
      limit-=value.byteLength
      if (limit<0) throw new ApiError('Ответ API слишком большой.')
      yield decoder.decode(value,{stream:true})
    }
    yield decoder.decode()
  } finally {
    void reader.cancel().catch(()=>{})
  }
}

async function httpError(response:Response,idle:NodeJS.Timeout):Promise<never> {
  const code=response.status
  if (code===400 || code===422) {
    let details=''
    for await (const chunk of chunks(response,64*1024,idle)) details+=chunk
    if (/context_length_exceeded|maximum context length|prompt is too long|input exceeds.{0,30}context/i.test(details))
      throw new ApiError('context_length_exceeded')
  }
  const help=code===401 || code===403 ? 'Проверь API-ключ и доступ к модели.' :
    code===404 ? 'Проверь адрес API и название модели.' :
    code===429 ? 'Проверь баланс и лимит запросов.' :
    code===413 ? 'Запрос слишком большой.' :
    code>=500 ? 'Сервис временно недоступен.' : 'Проверь настройки подключения.'
  throw new ApiError('API HTTP '+code+'. '+help)
}

async function request<T>(endpoint:ApiEndpoint,key:string,path:string,body:object|undefined,signal:AbortSignal,
    consume:(parts:AsyncIterable<string>)=>Promise<T>):Promise<T> {
  const headers=auth(endpoint,key)
  if (body) {
    headers['content-type']='application/json'
    headers.accept='text/event-stream, application/json'
  }
  const controller=new AbortController()
  const idle=setTimeout(()=>controller.abort(),body?120000:12000)
  const deadline=AbortSignal.timeout(body?15*60*1000:20000)
  const stop=AbortSignal.any([signal,controller.signal,deadline])
  try {
    stop.throwIfAborted()
    const response=await fetch(endpoint.baseUrl+path,{
      method:body?'POST':'GET',headers,body:body && JSON.stringify(body),
      redirect:'error',credentials:'omit',signal:stop
    })
    if (!response.ok) await httpError(response,idle)
    const result=await consume(chunks(response,(body?16:4)*MiB,idle))
    stop.throwIfAborted()
    return result
  } catch (error) {
    if (signal.aborted && body) throw Error('Stopped')
    if (stop.aborted) throw Error('Время ожидания ответа API истекло.')
    if (error instanceof ApiError) throw error
    throw Error('Не удалось получить ответ API. Проверь адрес подключения и доступ к сети.')
  } finally {
    clearTimeout(idle)
    controller.abort()
  }
}

type RecordValue=Record<string,unknown>
function record(input:unknown):RecordValue {
  return input && typeof input==='object' && !Array.isArray(input) ? input as RecordValue : {}
}

function parse(text:string):RecordValue {
  try {return record(JSON.parse(text))}
  catch {throw new ApiError(invalid)}
}

function visible(content:unknown):string {
  if (typeof content==='string') return content
  if (!Array.isArray(content)) return ''
  return content.map(record).filter(p=>p.type==='text' || p.type==='output_text')
    .map(p=>typeof p.text==='string'?p.text:'').join('')
}

function decode(msg:RecordValue,anthropic:boolean) {
  if (msg.error || msg.type==='error') throw new ApiError('Сервис API прервал обработку запроса.')
  const choice=record(Array.isArray(msg.choices) ? msg.choices[0] : null)
  const delta=record(anthropic?msg.delta:choice.delta)
  const reason=anthropic ? msg.stop_reason ?? delta.stop_reason : choice.finish_reason
  if (reason==='length' || reason==='max_tokens') throw new ApiError('Достигнут лимит длины ответа API.')
  if (!anthropic) {
    const message=record(choice.message)
    return {text:visible(delta.content ?? message.content ?? message.refusal),stop:!!reason}
  }
  let text=''
  if (msg.type==='content_block_delta' && delta.type==='text_delta') text=visible(delta.text)
  else if (msg.type==='content_block_start') text=visible([msg.content_block])
  else if (!msg.type || msg.type==='message') text=visible(msg.content)
  return {text,stop:msg.type==='message_stop'}
}

// Detect JSON by the payload, since compatible proxies may omit Content-Type.
// A server can ignore stream:true. Never replay a billable POST on fallback.
async function* events(parts:AsyncIterable<string>) {
  let pending='',json:boolean|undefined
  const lines:string[]=[]
  for await (const chunk of parts) {
    if (json===undefined) {
      const first=chunk.trimStart()[0]
      if (!first) continue
      json=first==='{'
    }
    const split=!json && (pending.endsWith('\r') || /[\r\n]/.test(chunk))
    pending+=chunk
    if (!split) continue
    const complete=pending.split(/\r\n|\n|\r(?!$)/)
    pending=complete.pop()!
    for (const line of complete) {
      if (line.startsWith('data:')) lines.push(line.slice(5).trimStart())
      else if (line.trim()==='event: error') throw new ApiError('Сервис API прервал обработку запроса.')
      else if (!line && lines.length) yield {data:lines.splice(0).join('\n'),json:false}
    }
  }
  if (json) yield {data:pending,json:true}
  else {
    if (pending.startsWith('data:')) lines.push(pending.slice(5).trim())
    if (lines.length) yield {data:lines.join('\n'),json:false}
  }
}

// A custom endpoint might echo the authorization header. Keep any unfinished
// key prefix private until the next event, before emitting the cumulative text.
function output(key:string,update:(reply:string)=>void) {
  let pending='',reply=''
  return (input:string,final=false)=>{
    let text=pending+input
    pending=''
    if (key) {
      text=text.replaceAll(key,'•••')
      if (!final) {
        let i=text.indexOf(key[0],Math.max(0,text.length-key.length+1))
        while (i>=0 && !key.startsWith(text.slice(i))) i=text.indexOf(key[0],i+1)
        if (i>=0) {
          pending=text.slice(i)
          text=text.slice(0,i)
        }
      }
    }
    if (text) {
      reply+=text
      update(reply)
    }
    return reply
  }
}

export async function apiChat(endpoint:ApiEndpoint,key:string,model:string,prompt:string,
    signal:AbortSignal,update:(reply:string)=>void):Promise<void> {
  const selected=model.trim() || endpoint.model.trim()
  if (!modelId.test(selected) || key && selected.includes(key)) throw new ApiError(choose)
  const anthropic=endpoint.protocol==='anthropic'
  const body={model:selected,messages:[{role:'user',content:prompt}],stream:true,...(anthropic?{max_tokens:4096}:{})}
  await request(endpoint,key,anthropic?'/messages':'/chat/completions',body,signal,async parts=>{
    const write=output(key,update)
    let complete=false
    for await (const {data,json} of events(parts)) {
      signal.throwIfAborted()
      if (data.trim()==='[DONE]') {complete=true;break}
      if (!data.trim()) continue
      const {text,stop}=decode(parse(data),anthropic)
      if (text) write(text)
      if (json || stop) {complete=true;break}
    }
    if (!complete) throw new ApiError('Поток API оборвался до завершения ответа.')
    if (!write('',true).trim()) throw new ApiError('Модель не вернула текст ответа.')
  })
}

function catalogModel(endpoint:ApiEndpoint,key:string,row:RecordValue):ChatModel|undefined {
  if (typeof row.id!=='string') return
  const id=endpoint.preset==='gemini' ? row.id.replace(/^models\//,'') : row.id
  if (!modelId.test(id)) return
  if (endpoint.preset==='openai' && /^(?:whisper|tts|dall-e|sora|babbage|davinci)(?:-|$)|(?:^|-)(?:embedding|image|moderation|realtime|audio|transcribe|tts)(?:-|$)/i.test(id)) return
  if (endpoint.preset==='gemini' && /(?:^|-)(?:embedding|imagen|veo|lyria|image|tts|live|audio)(?:-|$)/i.test(id)) return
  const name=row.display_name ?? row.name
  const label=typeof name==='string' ? name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'').trim() : ''
  if (key && (id.includes(key) || label.includes(key))) return
  return {id,label:label.slice(0,160) || id,levels:[]}
}

export async function apiCatalog(endpoint:ApiEndpoint,key:string):Promise<ChatModel[]> {
  const selected=endpoint.model.trim()
  if (selected) {
    if (!modelId.test(selected) || key && selected.includes(key)) throw new ApiError(choose)
    return [{id:selected,label:selected,levels:[],isDefault:true}]
  }
  const models=new Map<string,ChatModel>()
  const deadline=AbortSignal.timeout(20000)
  let path='/models'
  for (let page=0;page<10;page++) {
    const list=await request(endpoint,key,path,undefined,deadline,async parts=>{
      let text=''
      for await (const chunk of parts) text+=chunk
      return parse(text)
    })
    if (!Array.isArray(list.data)) throw new ApiError(invalid)
    for (const row of list.data) {
      const model=catalogModel(endpoint,key,record(row))
      if (!model || models.has(model.id)) continue
      models.set(model.id,model)
      if (models.size>5000) throw new ApiError('В каталоге API слишком много моделей.')
    }
    if (endpoint.protocol!=='anthropic' || list.has_more!==true || typeof list.last_id!=='string' || !modelId.test(list.last_id)) break
    const next='/models?after_id='+encodeURIComponent(list.last_id)
    if (next===path || key && list.last_id.includes(key)) break
    path=next
  }
  if (!models.size) throw new ApiError('В каталоге API нет доступных моделей. Укажи модель вручную.')
  return [...models.values()]
}
