import type { ChatThread } from '@shared/chat'
export type Shelf=''|'archive'|'trash'
const readKey=(id:string)=>'stub-seen-'+id
const start='stub-first-inbox'
export function unread(id:string,updated:number) {
  if(!localStorage.getItem(start))localStorage.setItem(start,String(Date.now()))
  return updated>Number(localStorage.getItem(readKey(id)) || localStorage.getItem(start))
}
export function markSeen(t:ChatThread){
  if(t.updated && t.workStatus!=='running') localStorage.setItem(readKey(t.id),String(t.updated))
}
export function readShelf(key:string):Record<string,Shelf>{
  try{return JSON.parse(localStorage.getItem(key)||'{}')||{}}catch{return {}}
}
export function group(t:ChatThread){
  if(t.workStatus==='running')return 'Сейчас в работе'
  if(t.pinned)return 'Закреплённые'
  const day=new Date()
  day.setHours(0,0,0,0)
  if(t.updated>=day.getTime())return 'Сегодня'
  day.setDate(day.getDate()-1)
  return t.updated>=day.getTime()?'Вчера':'Раньше'
}
