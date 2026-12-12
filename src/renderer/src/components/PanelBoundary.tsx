import { Component, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { tr } from '../lib/i18n'
import '../styles/panel-error.css'

type Props = { name: string; children: ReactNode; hidden?: boolean; close: () => void }

// Only remount the failed subtree. Other panels, pending edits and CLI tasks
// remain in the current window when a component throws while rendering.
export class PanelBoundary extends Component<Props,{failed:boolean}> {
  state = {failed:false}
  static getDerivedStateFromError() { return {failed:true} }
  render() {
    if (!this.state.failed) return this.props.children
    if (this.props.hidden) return null
    return <section className="panel-error" role="alert">
      <strong>{this.props.name}</strong>
      <p>{tr('Не удалось отобразить панель.')}</p>
      <div>
        <button type="button" onClick={()=>this.setState({failed:false})}><RefreshCw size={14}/>{tr('Обновить панель')}</button>
        <button type="button" onClick={this.props.close}>{tr('Закрыть')}</button>
      </div>
    </section>
  }
}
