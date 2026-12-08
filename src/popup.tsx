import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft } from 'lucide-react'
import { AssistantChat, RouterSettings } from './assistant/Chat'
import './styles.css'

function Popup() {
  const [settings, setSettings] = useState(false)
  const [message, setMessage] = useState('')
  return settings
    ? <div className="popup-settings">
        <button className="link-button" onClick={() => { setSettings(false); setMessage('') }}><ArrowLeft size={15} />Back to chat</button>
        <div className="popup-settings-content">
          <RouterSettings notify={setMessage} />
          {message && <p role="status">{message}</p>}
        </div>
      </div>
    : <AssistantChat popup openSettings={() => setSettings(true)} />
}

createRoot(document.getElementById('root')!).render(<Popup />)
