import { useState } from 'react'

export function usePanelWidth(key: string, initial: number, min: number, max: number): [number,(n: number) => void] {
  const clamp = (n: number) => Math.round(Math.min(max,Math.max(min,n)))
  const [width,setWidth] = useState(() => clamp(Number(localStorage.getItem(key)) || initial))
  return [width, n => { const next = clamp(n); setWidth(next); localStorage.setItem(key,String(next)) }]
}
export function PanelResize({width,change,side,label,min,max}: {
  width:number; change:(n:number)=>void; side:'left'|'right'; label:string; min:number; max:number
}): JSX.Element {
  const sign = side === 'right' ? -1 : 1
  return <div className={'panel-resize resize-' + side} role="separator" aria-label={label} aria-orientation="vertical"
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} tabIndex={0}
    onKeyDown={e => { if (['ArrowLeft','ArrowRight'].includes(e.key)) { e.preventDefault(); change(width + sign * (e.key === 'ArrowRight' ? 8 : -8)) } }}
    onPointerDown={e => { const el = e.currentTarget; el.setPointerCapture(e.pointerId); el.dataset.start = String(e.clientX); el.dataset.width = String(width) }}
    onPointerMove={e => { const el = e.currentTarget; if (el.hasPointerCapture(e.pointerId)) change(Number(el.dataset.width) + sign * (e.clientX - Number(el.dataset.start))) }}/>
}
