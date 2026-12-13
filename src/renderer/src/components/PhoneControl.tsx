import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, LockKeyhole, QrCode, Smartphone, Unplug, Wifi } from 'lucide-react'
import { create } from 'qrcode/lib/core/qrcode.js'
import type { RemoteAction, RemoteStatus } from '@shared/remote'
import type { ChatAccount } from '@shared/chat'
import { api } from '../api'
import { getLanguage } from '../lib/i18n'
import { Popover } from './Popover'
import { Switch } from './ui'
import '../styles/phone.css'

function t(ru: string, en: string) { return getLanguage() === 'en' ? en : ru }

function PairQR({text}: {text:string}) {
  const {size,path} = useMemo(() => {
    const {size,data} = create(text,{errorCorrectionLevel:'M'}).modules
    const dots = []
    for (let i=0; i<data.length; ++i) if (data[i]) dots.push('M'+(i%size)+' '+Math.floor(i/size)+'h1v1h-1z')
    return {size:size+8,path:dots.join('')}
  },[text])
  return <svg className="pair-qr" width={size*4} height={size*4} viewBox={'-4 -4 '+size+' '+size} shapeRendering="crispEdges"
    role="img" aria-label={t('QR-код для iPhone','Pairing QR code')}>
    <rect x="-4" y="-4" width={size} height={size} fill="white" />
    <path d={path} fill="#111" />
  </svg>
}

export function PhoneControl() {
  const anchor = useRef<HTMLButtonElement>(null)
  const [open,setOpen] = useState(false)
  const [state,setState] = useState<RemoteStatus>({addresses:[]})
  const [ip,setIp] = useState('')
  const [accounts,setAccounts] = useState<ChatAccount[]>([])
  const [confirm,setConfirm] = useState(false)
  const [busy,setBusy] = useState(false)
  const [copied,setCopied] = useState(false)
  const [now,setNow] = useState(Date.now)
  const {address,addresses,invitation:invite,paired,agent} = state
  const selected = addresses.includes(ip) ? ip : addresses[0]
  const live = !!address && !!paired?.lastSeen && now-paired.lastSeen < 12000
  const error = {
    storage:t('Системное хранилище ключей недоступно. Проверьте доступ и перезапустите STUB.','Secure storage unavailable. Check access and restart STUB.'),
    listen:t('Не удалось открыть этот адрес. Проверьте подключение и свободен ли порт 49372.','Cannot listen here. Check your connection and port 49372.'),
    expired:t('Код истёк. Создайте новый QR.','Code expired. Create a new QR.'),
    profile:t('Профиль изменился. Выберите его заново.','Profile changed. Choose it again.'),
    '':''
  }[state.unavailable || '']
  const action = async (op: RemoteAction) => {
    if (busy) return
    setBusy(true)
    setConfirm(false)
    try { setState(await api.remote.action(op)) }
    catch { setState(s=>({...s,unavailable:'listen'})) }
    finally { setBusy(false) }
  }
  useEffect(()=>{
    let active = true
    const update = (s:RemoteStatus) => { if (active) setState(s) }
    const unsubscribe = api.remote.onChange(update)
    void api.remote.action({kind:'status'}).then(update).catch(()=>{})
    if (open) {
      setNow(Date.now())
      setConfirm(false)
      void api.chat.accounts().then(list=>{if(active)setAccounts(list)}).catch(()=>{})
    }
    const timer = open ? setInterval(()=>setNow(Date.now()),1000) : undefined
    return ()=>{ active = false; unsubscribe(); clearInterval(timer) }
  },[open])
  useEffect(()=>{
    if (!open || !paired || !address || busy || error) return
    let active = true
    const timer = setInterval(()=>void api.remote.action({kind:'status'}).then(s=>{if(active)setState(s)}).catch(()=>{}),4000)
    return ()=>{ active = false; clearInterval(timer) }
  },[open,address,paired?.id,busy,error])
  useEffect(()=>{ setCopied(false) },[invite?.id])
  const label = t('Управление с iPhone','Remote Control · iPhone')
  const seconds = invite ? Math.min(120,Math.max(0,Math.ceil((invite.expires-now)/1000))) : 0
  return <>
    <button ref={anchor} type="button" className="tb-btn phone-toggle" data-enabled={!!address} data-active={open}
      aria-label={label} aria-expanded={open} data-tip={label} data-tip-pos="bottom" onClick={()=>setOpen(!open)}>
      <Smartphone size={16} strokeWidth={1.6}/>
    </button>
    {open && <Popover anchor={anchor.current} placement="bottom-end" onClose={()=>setOpen(false)} width={366}>
      <div className="pop-form phone-control">
        <div className="sync-heading">
          <span><Smartphone size={21}/></span>
          <div><h3>Remote Control</h3>
            <small>{address ? address+':'+state.port : t('Подключение iPhone','Connect an iPhone')}</small>
          </div>
          <Switch label="Remote Control" checked={!!address} onChange={on=>void action(on?{kind:'on',address:selected}:{kind:'off'})}/>
        </div>
        {!address && <>
          <p className="pop-text">{t('Подключите iPhone и компьютер к одной сети. Выберите адрес компьютера и включите Remote Control.','Connect your iPhone and computer to the same network. Select this computer’s address and turn on Remote Control.')}</p>
          <label className="field"><span className="field-label">{t('Адрес компьютера','Computer address')}</span>
            <select value={selected || ''} disabled={busy} onChange={e=>setIp(e.target.value)}>
              {addresses.map(a=><option value={a} key={a}>{a}{a==='127.0.0.1' ? t(' · только симулятор',' · simulator only') : ''}</option>)}
            </select>
          </label>
          {selected === '127.0.0.1' && <p className="pop-text">{t('Для физического iPhone нужен адрес из общей сети.','A physical iPhone needs a shared network address.')}</p>}
        </>}
        {paired?.addressChanged && <p className="pop-text" role="status">{t('Адрес компьютера изменился. На iPhone откройте «Подключение» → «Новый QR-код» и повторите привязку.','The computer address changed. On iPhone, open Connection → New QR code and pair again.')}</p>}
        {invite && <>
          <div className="pair-ticket">
            {invite.code ? <>
              <span>{t('Сверьте с кодом на iPhone','Compare with your iPhone')}</span>
              <strong>{invite.code.slice(0,3)} {invite.code.slice(3)}</strong>
              <p>{t('Подтвердите, только если все шесть цифр совпадают.','Approve only if all six digits match.')}</p>
            </> : <>
              <PairQR text={invite.qr}/>
              <p>{t('Сканируйте в STUB на iPhone.','Scan in STUB on your iPhone.')}</p>
            </>}
            <div className="pair-foot"><span>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</span>
              {!invite.code && <button type="button" onClick={async()=>{
                try { await navigator.clipboard.writeText(invite.qr); setCopied(true) } catch { setCopied(false) }
              }}>{copied ? <Check size={14}/> : <Copy size={14}/>}{copied ? t('Скопировано','Copied') : t('Копировать код','Copy code')}</button>}
              <button type="button" onClick={()=>void action({kind:'cancel'})}>{invite.code ? t('Отклонить','Deny') : t('Отмена','Cancel')}</button>
            </div>
          </div>
          <p className="pop-text">{t('iPhone получит доступ к чатам и редактированию тикетов во всех проектах.','iPhone will be able to read chats and edit tickets in all projects.')} {paired && t('Старая привязка будет удалена.','The previous phone will be disconnected.')}</p>
          {invite.code && <button type="button" className="btn is-primary" disabled={busy || !seconds}
            onClick={()=>void action({kind:'approve',id:invite.id,code:invite.code!})}><Check size={16}/>{t('Код совпадает, подключить','Codes match, connect')}</button>}
        </>}
        {!invite && paired && <>
          <div className="phone-device" data-live={live}><Wifi size={16}/><div><b>iPhone</b>
            <p>{live ? t('На связи','Online') : t('Привязан','Paired')} · {new Date(paired.since).toLocaleDateString(getLanguage())}</p></div>
            <button type="button" aria-label={t('Отозвать доступ','Revoke access')} title={t('Отозвать доступ','Revoke access')} onClick={()=>setConfirm(!confirm)}><Unplug size={17}/></button>
          </div>
          {confirm && <button type="button" className="btn is-danger" disabled={busy} onClick={()=>void action({kind:'revoke'})}>{t('Отвязать iPhone и выключить доступ','Unpair iPhone and turn off access')}</button>}
          {address && !confirm && <>
            <label className="field"><span className="field-label">{t('Управление агентом','Agent control')}</span>
              <select value={agent || ''} disabled={busy} onChange={e=>void action({kind:'agent',account:e.target.value})}>
                <option value="">{t('Чаты только для чтения','Read-only chats')}</option>
                {accounts.map(a=><option key={a.id} value={a.id}>{a.name}{a.host ? ' · '+a.host : ''}</option>)}
              </select>
            </label>
            <p className="pop-text">{t('Выбранный агент сможет выполнять команды с телефона и менять файлы проектов. Разрешение действует до выключения режима.','The selected agent can run phone requests and change project files until Remote Control is turned off.')}</p>
          </>}
        </>}
        {address && !invite && !confirm && <button type="button" className={'btn '+(paired?'is-ghost':'is-primary')} disabled={busy} onClick={()=>void action({kind:'invite'})}>
          <QrCode size={16}/>{paired ? t('Привязать заново','Pair again') : t('Создать QR-код','Create QR code')}</button>}
        {error && <p className="pop-text" role="alert">{error}</p>}
        {!paired && state.unavailable==='storage' && <button type="button" className={'btn '+(confirm?'is-danger':'is-ghost')}
          disabled={busy} onClick={()=>confirm ? void action({kind:'revoke'}) : setConfirm(true)}>
          {confirm ? t('Подтвердить удаление привязки','Confirm removing the pairing') : t('Сбросить привязку','Reset pairing')}
        </button>}
        <div className="sync-privacy"><LockKeyhole size={14}/>{t('Зашифровано. При выходе из STUB доступ отключится.','Encrypted. Quitting STUB turns off access.')}</div>
      </div>
    </Popover>}
  </>
}
