import React from 'react'
import { ParamRow } from './paramParts'

// Which page Open Chat shows for an engine that has its own: llama.cpp's UI, or the endpoint its card names.
export default function ChatUiRow({ engineLabel, chatPath, port, checked, onChange }: {
  engineLabel: string; chatPath: string; port: number; checked: boolean; onChange: (on: boolean) => void
}) {
  const url = `http://127.0.0.1:${port}${chatPath}`
  return (
    <ParamRow
      label="Use engine UI for Open Chat"
      description={`On: Open Chat shows ${engineLabel}'s own web page. Off: llama.cpp's chat UI, connected to this engine (needs an installed llama.cpp build).`}
      arg={url}
    >
      <div className="toggle-wrap">
        <label className="toggle">
          <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} aria-label="Use engine UI for Open Chat" />
          <span className="toggle-track"></span><span className="toggle-thumb"></span>
        </label>
      </div>
    </ParamRow>
  )
}
