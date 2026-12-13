import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, Clipboard, LockKeyhole, ScanLine, Smartphone } from 'lucide-react'
import { message, native, type Session } from './connection'

export function Brand() {
  return <div className="brand">
    <svg aria-hidden="true" viewBox="0 0 24 24" width="23" height="23">
      <path d="M2 3h20v6a3 3 0 0 0 0 6v6H2v-6a3 3 0 0 0 0-6Z" fill="currentColor"/>
      <path d="M9 5v14" stroke="var(--bg)" strokeWidth="1.5" strokeDasharray="2 2"/>
    </svg>STUB
  </div>
}

function Devices() {
  return <svg className="devices" viewBox="0 0 320 178" aria-hidden="true" fill="none" strokeLinecap="round" strokeLinejoin="round">
    <g stroke="#484640" strokeWidth="1">
      {Array.from({length:15},(_,i)=><path key={i} d={'M'+(20+i*20)+' 16v146'} strokeDasharray="1 13"/>)}
    </g>
    <g stroke="#eeeae1" strokeWidth="3.7">
      <rect x="34" y="35" width="162" height="102" rx="10" fill="#22211f"/>
      <path d="M115 137v15m-26 0h52M35 116h160"/>
    </g>
    <g transform="translate(67 54) rotate(-8 44 24)">
      <path d="M6 0h50a6 6 0 0 0 12 0h14q6 0 6 6v36q0 6-6 6H68a6 6 0 0 0-12 0H6q-6 0-6-6V6q0-6 6-6" fill="#ff5825"/>
      <path d="M62 9v30" stroke="#151412" strokeWidth="2" strokeDasharray="3 4"/>
      <path d="M13 14h34m-34 10h24m-24 10h16" stroke="#151412" strokeWidth="5"/>
      <circle cx="75" cy="24" r="4.5" fill="#151412"/>
    </g>
    <path d="M157 77h47q18 0 18 18v12q0 10 10 10h23" stroke="#ff5825" strokeWidth="3" strokeDasharray="3 7"/>
    <rect x="238" y="49" width="55" height="104" rx="12" stroke="#eeeae1" strokeWidth="3.7" fill="#22211f"/>
    <path d="M259 58h13m-14 86h15" stroke="#eeeae1" strokeWidth="3"/>
    <circle cx="265.5" cy="100" r="17" fill="#b8df54"/>
    <path d="m258 100 5 5 10-11" stroke="#151412" strokeWidth="3.5"/>
  </svg>
}

type Proposal = {code:string;address:string}
export function PairScreen({connected,back}:{connected:(s:Session)=>void;back?:()=>void}) {
  const [manual,setManual] = useState(false)
  const [text,setText] = useState('')
  const [proposal,setProposal] = useState<Proposal>()
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const [expires,setExpires] = useState(0)
  const edit = useRef<HTMLTextAreaElement>(null)
  async function prepare(camera:boolean) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const code = camera ? (await native<{text:string}>({action:'scan'})).text : text.trim()
      if (!code.startsWith('stub1|')) throw Error('invalid')
      const next = await native<Proposal>({action:'prepare',text:code})
      setExpires(Date.now()+120000)
      setProposal(next)
      setText('')
      setManual(false)
    } catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  useEffect(()=>{
    if (manual) edit.current?.focus()
  },[manual])
  useEffect(()=>{
    if (!proposal) return
    let active = true
    let checking = false
    let timer:number|undefined
    const check = async () => {
      if (!active || checking || document.hidden) return
      if (Date.now() > expires) { setError('Время истекло. Создайте новый QR-код на компьютере.'); return }
      checking = true
      try {
        const session = await native<Session>({action:'confirm'})
        if (!active) return
        if (session.paired) { connected(session); return }
        setError('')
      } catch(e) {
        if (!active) return
        if (String(e).includes('unauthorized')) {
          setError('Код истёк или запрос отклонён. Создайте новый QR-код на компьютере.')
          return
        }
        setError(message(e))
      } finally { checking = false }
      if (active) timer = window.setTimeout(check,1200)
    }
    const resume = () => { clearTimeout(timer); void check() }
    resume()
    document.addEventListener('visibilitychange',resume)
    return ()=>{active=false;clearTimeout(timer);document.removeEventListener('visibilitychange',resume)}
  },[proposal,expires,connected])
  function cancel() {
    if (busy) return
    if (proposal) {
      void native({action:'cancel'}).catch(()=>{})
      setProposal(undefined)
    } else if (manual) setManual(false)
    else back?.()
    setError('')
  }

  return <main className="pair-page">
    <header className="top"><Brand/>{(proposal || manual || back) && <button className="action" disabled={busy} onClick={cancel}><ArrowLeft size={17}/>Назад</button>}</header>
    <div className="pair-inner">
      {proposal ? <>
        <div className="print code-ticket"><span className="eyebrow"><Smartphone size={16}/>Код привязки</span>
          <strong>{proposal.code.slice(0,3)} {proposal.code.slice(3)}</strong>
          <div className="perforation"/>
          <span className="eyebrow"><LockKeyhole size={14}/>{proposal.address}</span>
        </div>
        <h1>Сверьте код</h1>
        <p>Если цифры совпадают, подтвердите подключение в STUB на компьютере.</p>
        {!error && <div role="status" className="waiting"><i/>Ждём подтверждения</div>}
      </> : manual ? <>
        <h1>Код с компьютера</h1>
        <p>В окне Remote Control нажмите «Копировать код» под QR и вставьте его сюда.</p>
        <textarea className="field code-field" aria-label="Код подключения" ref={edit} placeholder="stub1|…" value={text} onChange={e=>setText(e.target.value)}
          autoCapitalize="none" spellCheck={false} autoCorrect="off" maxLength={256}/>
        <button className="primary" disabled={!text.trim()||busy} onClick={()=>void prepare(false)}>Продолжить<ArrowRight size={20}/></button>
      </> : <>
        <div className="print"><Devices/><div className="perforation"/>
          <div className="pass-label"><span className="eyebrow">Remote Control</span><span className="eyebrow"><Check size={14}/> iPhone</span></div>
        </div>
        <h1>Подключите<br/>компьютер</h1>
        <p>В STUB на компьютере нажмите <Smartphone size={17} aria-label="значок телефона"/> рядом с настройками и включите Remote Control. Оба устройства должны быть в одной сети.</p>
        <button className="primary" disabled={busy} onClick={()=>void prepare(true)}><ScanLine size={21}/>{busy?'Подключение…':'Сканировать QR-код'}</button>
        <button className="action manual" disabled={busy} onClick={()=>{setManual(true);setError('')}}><Clipboard size={17}/>Вставить код</button>
      </>}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
    <footer><LockKeyhole size={14}/>Прямое зашифрованное соединение</footer>
  </main>
}
