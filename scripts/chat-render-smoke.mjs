// Render the real React components offline. No CLI, user profile or Electron window is needed.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const server = await createServer({
  configFile:false, appType:'custom', logLevel:'error',
  server:{ middlewareMode:true, hmr:false, watch:null },
  resolve:{alias:{'@shared':resolve('src/shared')}},
  optimizeDeps:{noDiscovery:true,include:[]},
  oxc:{jsx:{runtime:'automatic'}}
})
globalThis.window = {api:{}}
try {
  const { chatTree } = await server.ssrLoadModule('/src/renderer/src/components/history.ts')
  const history=[
    {id:'pinned',pinned:true,updated:1},{id:'parent',updated:2},{id:'new',updated:4},
    {id:'child',parentId:'parent',updated:3},{id:'nested',parentId:'child',updated:5}
  ]
  assert.deepEqual(chatTree(history).map(n=>n.thread.id),['parent','new','pinned'])
  assert.deepEqual(chatTree(history.slice(0,-1)).map(n=>n.thread.id),['new','parent','pinned'])
  const { WorkerBadge } = await server.ssrLoadModule('/src/renderer/src/components/WorkerBadge.tsx')
  const badge=renderToStaticMarkup(createElement(WorkerBadge,{thread:{workProvider:'codex',workModel:'example'}}))
  assert.match(badge,/example/)
  assert.doesNotMatch(badge,/<img|<svg|socket-logo/)
  const { attachmentTargets } = await server.ssrLoadModule('/src/shared/markdown.ts')
  const { ChatTurnView } = await server.ssrLoadModule('/src/renderer/src/components/ChatTurnView.tsx')
  const { ChatQueue } = await server.ssrLoadModule('/src/renderer/src/components/ChatQueue.tsx')
  const { QuotaRing } = await server.ssrLoadModule('/src/renderer/src/components/ModelQuota.tsx')
  const ring=used=>renderToStaticMarkup(createElement(QuotaRing,{used}))
  assert.match(ring(32),/stroke-dasharray="68 100"/)
  assert.match(ring(0),/stroke-dasharray="100 100"/)
  assert.match(ring(100),/stroke-dasharray="0 100"/)
  assert.match(ring(undefined),/stroke-dasharray="3 2"/)
  const { InputList, clipboardFiles } = await server.ssrLoadModule('/src/renderer/src/components/ChatInputs.tsx')
  const screenshot = new File(['pixels'],'image.png',{type:'image/png'})
  const doc = new File(['hello'],'paste.txt',{type:'text/plain'})
  const items = [{kind:'file',getAsFile:()=>screenshot},{kind:'string'},{kind:'file',getAsFile:()=>null}]
  assert.deepEqual(clipboardFiles({files:[],items}),[screenshot])
  assert.deepEqual(clipboardFiles({files:[doc,screenshot],items}),[doc,screenshot])
  assert.deepEqual(clipboardFiles({files:[],items:[{kind:'string'}]}),[])
  const { PanelBoundary } = await server.ssrLoadModule('/src/renderer/src/components/PanelBoundary.tsx')
  const { setLanguage } = await server.ssrLoadModule('/src/renderer/src/lib/i18n.ts')
  const turn = {id:'turn',provider:'antigravity',accountName:'Antigravity',created:0,status:'done',message:'Как починить?'}
  const render = (reply,data={})=>renderToStaticMarkup(createElement(ChatTurnView,{
    turn:{...turn,reply,...data},children:[],canRetry:true,disabled:false
  }))
  const liveTurn={...turn,status:'running',provider:'codex',accountId:'a',model:'test',liveControl:'active'}
  const queued={...liveTurn,id:'second',status:'queued',message:'Next',liveControl:undefined}
  const queue=(turns,child=false)=>renderToStaticMarkup(createElement(ChatQueue,{thread:'test',turns,child,fail:()=>{}}))
  const two=queue([liveTurn,queued,{...queued,id:'third'}])
  assert.equal(two.match(/aria-label="Отправить сейчас"/g)?.length,2)
  assert.equal(two.match(/aria-label="Править сообщение в очереди"/g)?.length,2)
  assert.equal(two.match(/aria-label="Убрать из очереди"/g)?.length,2)
  assert(!two.includes('queue-options'))
  assert.match(two,/class="queue-toggle"[^>]+aria-expanded="true"/)
  const editor=queue([{...queued,queueEditing:'desktop-test',attachments:[{name:'a.txt'}]}])
  assert.match(editor,/<textarea.*>Next<\/textarea>/)
  assert(editor.includes('Сохранить') && editor.includes('Отмена') && editor.includes('a.txt') && !editor.includes('queue-now'))
  const reserved=queue([{...queued,queueSending:true}])
  for (const action of ['queue-edit','queue-remove']) assert.match(reserved,new RegExp(action+'"[^>]*disabled'))
  assert(two.includes('Передать работающему агенту как уточнение'))
  assert.equal(two.match(/class="chat-quiet queue-grip"/g)?.length,2)
  assert.equal(two.match(/class="chat-quiet queue-fork"/g)?.length,2)
  assert(!two.includes('>Отправить сейчас<') && !two.includes('>Редактировать<') && !two.includes('>Удалить<'))
  assert(queue([{...liveTurn,liveControl:undefined},queued]).includes('Выбрать способ отправки'))
  assert(queue([liveTurn,{...queued,model:'other'}],true).includes('Передать работающему агенту как уточнение'))
  assert(!queue([liveTurn,queued],true).includes('queue-fork'))
  assert(queue([{...queued,queuePaused:true}]).includes('Запустить эту задачу вне очереди'))
  for(const markup of [queue([liveTurn,{...queued,afterSuccess:true}]),queue([{...liveTurn,liveControl:'paused'},queued]),
    queue([liveTurn,{...queued,queueSending:true}])]) {
    assert.match(markup,/class="chat-quiet queue-now"[^>]*disabled/)
  }
  assert(render('',{status:'interrupted',error:'STUB_DELIVERY_UNKNOWN'}).includes('Нет подтверждения от Codex'))
  const accepted=render('',{status:'interrupted',error:'STUB_STEER_SAVE_FAILED'})
  assert(accepted.includes('Codex принял сообщение') && !accepted.includes('retry-request'))
  const clarified=render('',{status:'running',clarifications:['Important follow-up'],attachments:[
    {name:'original.txt',id:'file-1',source:'input/file-1',origin:'user'},
    {name:'proof.txt',id:'file-2',source:'input/file-2',origin:'user',clarification:0}
  ]})
  assert.match(clarified,/original\.txt.*Important follow-up.*proof\.txt/s)
  setLanguage('en')
  assert(queue([liveTurn,queued]).includes('aria-label="Send now"'))
  assert(queue([liveTurn,queued]).includes('aria-label="Edit queued message"'))
  assert(queue([liveTurn,queued]).includes('aria-label="Remove from queue"'))
  setLanguage('ru')
  const progress = render('',{status:'running',created:Date.now(),steps:[
    {id:'prior',kind:'thinking',commentary:true,detail:'Earlier progress'},
    {id:'note',kind:'thinking',commentary:true,detail:'Checking **results**'},
    {id:'hidden',kind:'tool',title:'Private command',detail:'file-name.ts',status:'running'}
  ]})
  assert(progress.includes('Checking <strong>results</strong>') && progress.includes('aria-expanded="false"'))
  assert(progress.includes('Earlier progress') && progress.includes('Использует инструмент'))
  assert(!progress.includes('file-name.ts') && !progress.includes('Private command'))
  const streaming = render('Final answer',{status:'running',created:Date.now(),steps:[{id:'p',kind:'thinking',commentary:true,detail:'Earlier progress'}]})
  assert(streaming.includes('Final answer') && streaming.includes('Earlier progress'))
  const liveSteps=[
    {id:'plan',kind:'status',title:'Plan',detail:'✓ Проверить запрос\n→ Запустить проверки\n○ Сверить результат'},
    {id:'why',kind:'thinking',detail:'PRIVATE_REASONING'},
    {id:'update',kind:'thinking',commentary:true,detail:'Нашёл проблему в очереди.'},
    {id:'1',kind:'tool',title:'Read',status:'done',detail:'PRIVATE_FILE'},
    {id:'2',kind:'tool',title:'Read',status:'done',detail:'PRIVATE_FILE'},
    {id:'3',kind:'tool',title:'Edit',status:'done',detail:'PRIVATE_FILE'},
    {id:'4',kind:'tool',title:'Shell',status:'error',detail:'npm run build',output:'PRIVATE_LOG'},
    {id:'5',kind:'tool',title:'Shell',status:'running',detail:'npm.cmd run test',output:'PRIVATE_LOG'}
  ]
  const activeTurn={status:'running',steps:liveSteps,created:Date.now()-1071000,timing:{prepared:10,lastActivity:Date.now()-60000}}
  const active=render('',activeTurn)
  for(const s of ['Проверить запрос','Запустить проверки','Нашёл проблему в очереди.','Прочитал файлы','×2','Внёс правки','Сборка проекта','С ошибкой','Выполняет тесты','Без новых событий от агента','Технические действия','17:51']) assert(active.includes(s),s)
  assert(!/PRIVATE_|npm|Выполняю задачу/.test(active))
  assert.match(active,/class="activity-summary" role="status">Выполняет тесты/)
  assert(!active.includes('class="timing"'))
  const silent=render('',{...activeTurn,steps:[]})
  assert(silent.includes('Ожидание первого ответа агента') && silent.includes('Без новых событий'))
  const paused=render('',{...activeTurn,liveControl:'paused'})
  assert(paused.includes('Задача на паузе') && !paused.includes('Без новых событий'))
  const busy=render('',{...activeTurn,steps:[...liveSteps,...Array.from({length:10},(_,i)=>({id:'extra'+i,kind:'tool',title:i%2?'Web':'Read',status:'done'}))]})
  assert(busy.includes('Нашёл проблему в очереди.') && busy.includes('Выполняет тесты') && busy.includes('Показать ещё'))
  setLanguage('en')
  const translated=render('',activeTurn)
  assert(translated.includes('Running tests') && translated.includes('No new agent events for') && translated.includes('Made changes'))
  setLanguage('ru')
  assert(render('done',{elapsedMs:65000}).includes('01:05'))
  const finished = render('done',{elapsedMs:3661000,steps:[{id:'p',kind:'thinking',commentary:true,detail:'Past progress'}]})
  assert(finished.includes('01:01:01') && finished.includes('aria-expanded="false"') && !finished.includes('Past progress'))
  const note = render('',{status:'running',created:Date.now(),steps:[{id:'n',kind:'thinking',commentary:true,detail:'[Готово](private/file.txt)\nSTUB_FORK {"token":"secret"}'}]})
  assert(note.includes('Готово') && !note.includes('private/file.txt') && !note.includes('secret'))
  const md = [
    '# Отчёт', 'Готово **сейчас** и *позже*', 'ещё одна строка', '',
    '- [x] первый','- [ ] второй','','> Важно','','| Что | Как |','| --- | ---: |','| Сеть | ОК |','',
    '```ts','const text = "<b>без HTML</b>" // demo','[sample](private.md)','```','',
    'См. `[ignored](example.txt)` и [документ](<docs/один два.txt>)', '',
    '[ссылка](https://example.org/a) ![пиксель](https://example.org/1.gif)',
    '[вредная](javascript:alert(1)) [локальная](file:///C:/test.ts)','','<script>alert(1)</script>'
  ].join('\n')
  assert.deepEqual([...attachmentTargets(md,10)],['docs/один два.txt'])
  assert.deepEqual([...attachmentTargets('[a](1.txt) [a](1.txt) [b](2.txt) [c](3.txt)',2)],['1.txt','2.txt'])
  const html = render(md)
  for (const fragment of ['<h2>Отчёт</h2>','<strong>сейчас</strong>','<em>позже</em>','<br/>','<ul>','type="checkbox"','checked=""',
    '<blockquote>','<table>','<th scope="col"','<td style="text-align:right"','syntax-keyword','syntax-comment','Копировать код',
    'Копировать ответ','Изменить запрос','Создать ветку отсюда','href="https://example.org/a"','&lt;script&gt;','&lt;b&gt;']) {
    assert(html.includes(fragment),'Missing React output: '+fragment)
  }
  assert(!/<script|href="(?:javascript:|file:)|src="https?:|<b>без/.test(html))
  assert(render('x'.repeat(270000)).includes('reply-plain'))
  assert(render('ответ\nSTUB_FORK {"token":"secret"',{status:'running'}).includes('ответ'))
  assert(!render('ответ\nSTUB_FORK {"token":"secret"',{status:'running'}).includes('secret'))
  const paths=render('Правки в src/ui/test.ts:5 и '+String.fromCharCode(96)+'docs/мой отчёт.md'+String.fromCharCode(96)+' [таблица](file:///C:/project/file.csv)')
  assert.equal(paths.match(/class="reply-options"/g)?.length,3)
  assert(!render('~~~\nsrc/ui/test.ts\n~~~').includes('reply-options'))
  assert(!render('Версия 0.1.26 и https://example.com/doc.txt').includes('reply-options'))
  const media = render('![Рисунок](img.png)',{attachments:[{id:'one',source:'img.png',name:'img.png'},{id:'two',source:'input/two',name:'скрин.png',origin:'ticket'}]})
  assert(media.includes('stub-media://one/img.png') && media.includes('stub-media://two/'))
  const image = {id:'image1',thumb:'data:image/png;base64,eA=='}
  const list = (items,remote)=>renderToStaticMarkup(createElement(InputList,{
    ticket:{images:[image]},inputs:{items},remote,disabled:false
  }))
  const draft = [{type:'ticket',ticketId:'one',image}]
  assert(list([],false).includes('Прикрепить картинки тикета'))
  assert(list(draft,false).includes('Убрать Картинка из тикета 1'))
  assert(!list(draft,false).includes('Прикрепить картинки тикета'))
  assert(list(draft,true).includes('выберите локальный профиль'))
  assert(render('',{status:'error',error:'STUB_INPUT_MISSING'}).includes('Вложение недоступно'))
  const panel = new PanelBoundary({name:'Чат',children:'Переписка',close(){}})
  assert.equal(panel.render(),'Переписка')
  panel.state = PanelBoundary.getDerivedStateFromError()
  const fallback = renderToStaticMarkup(panel.render())
  assert(fallback.includes('role="alert"') && fallback.includes('Обновить панель') && fallback.includes('Закрыть'))
  const error = 'Eligibility check failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": EOF'
  const failed = render('',{status:'error',error:error+'\nAuthorization: Bearer abcsecret'})
  assert(failed.includes('Связь с Antigravity') && failed.includes('Повторить запрос') && failed.includes('Технические подробности'))
  assert(render('',{status:'error',error:error.replace('EOF','403 Forbidden')}).includes('Доступ запрещён'))
  assert(render('',{status:'error',error:'Unexpected CLI output format'}).includes('Проверьте версию CLI'))
  assert(failed.includes('<details>') && !failed.includes('abcsecret'))
  assert(render('',{status:'running',retrying:{attempt:2,total:3}}).includes('Попытка 2 из 3'))
  assert(render('',{status:'running',naming:true}).includes('Подбираю название'))
  const unsent = render('',{status:'interrupted',unsent:true,error:'STUB_QUEUE_ENDED'})
  assert(unsent.includes('Оно не отправлено.') && unsent.includes('Повторить запрос'))
  assert(render('partial',{status:'error',error:'Agent timed out'}).includes('целый час'))
  const pending = render('partial',{status:'error',error:'Agent timed out',savePending:true})
  assert(pending.includes('partial') && pending.includes('целый час') && pending.includes('повторит сохранение'))
  assert(pending.includes('Копировать ответ') && !pending.includes('Повторить запрос'))
  assert(render('',{status:'error',error:'503 Service Unavailable'}).includes('временно недоступен'))
  for (const [error,expected] of [
    ['spawn agent ENOENT','Не найден CLI'], ['ECONNRESET','Проверьте соединение'],
    ['invalid_api_key','Проверьте вход'], ['429','лимит запросов'], ['model_not_found','Модель недоступна'],
    ['context_length_exceeded','не помещается в контекст'], ['ENOSPC','места на диске'],
    ['Agent exited with code 9','Процесс агента прервался'], ['Agent returned no answer','Агент не вернул ответ'],
    ['STUB_INPUT_MISSING','Вложение недоступно'], ['STUB_PROFILE_CHANGED','Профиль или папка проекта изменились']
  ]) assert(render('',{status:'error',error}).includes(expected),error)
  const unknown = render('part',{status:'error',error:'provider_fault_99 token=dontprint'})
  assert(unknown.includes('Агент не завершил задачу') && !unknown.includes('dontprint'))
  assert(unknown.includes('<details>') && unknown.indexOf('provider_fault_99')>unknown.indexOf('<details>'))
  // Exercise the real retry handler without an Electron window or a CLI.
  const retryClick = node => {
    if (Array.isArray(node)) return node.map(retryClick).find(Boolean)
    if (!node?.props) return
    if (node.props.className?.includes('retry-request')) return node.props.onClick
    return retryClick(node.props.children)
  }
  let confirms = 0, retries = 0, approve = false
  window.confirm = () => { confirms++; return approve }
  const button = data=>retryClick(ChatTurnView({turn:{...turn,status:'error',reply:'',...data},
    children:[],canRetry:true,disabled:false,retry:()=>{retries++}}))
  const retryTimedOut = button({error:'Agent timed out',workStarted:true})
  retryTimedOut()
  assert.deepEqual([confirms,retries],[1,0])
  approve = true
  retryTimedOut()
  assert.deepEqual([confirms,retries],[2,1])
  button({error:'spawn agent ENOENT'})()
  assert.deepEqual([confirms,retries],[2,2])
  assert.equal(button({error:'Agent timed out',savePending:true}),undefined)
  assert(!render('ok').includes('Повторить запрос'))
  setLanguage('en')
  assert(render('done',{savePending:true}).includes('retry saving'))
  const en = render('',{status:'error',error})
  assert(en.includes('Retry request') && en.includes('Technical details') && en.includes('while checking access'))
  console.log('PASS React rendering, Markdown, code, safe links, media, localized errors, retry and title progress')
} finally {
  delete globalThis.window
  await server.close()
}
