import React, { useEffect, useState } from 'react'
import { FolderOpen, MessageSquare, RotateCcw } from 'lucide-react'
import { useStore } from '../store/useStore'
import HybridSlider from './HybridSlider'
import { templateSupportsReasoningPreserve } from '../../../shared/chatTemplate'
import type { BlockEnv } from './CardBlocks'

// The chat template and reasoning blocks of a card (kinds `chatTemplate` and `reasoning`). They edit the
// parameters the block names, with the app-side bookkeeping ("__jinja_manual", "__jinja_cleared") the
// built-in editors have always kept in a Template's arguments.

export type ChatBlockEnv = Pick<BlockEnv, 'block' | 'args' | 'ctx' | 'disabled' | 'commit' | 'argsRef'>

type Args = Record<string, any>

function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="toggle-wrap">
      <label className="toggle" style={disabled ? { opacity: 0.45, cursor: 'not-allowed' } : {}}>
        <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} disabled={disabled} />
        <span className="toggle-track"></span><span className="toggle-thumb"></span>
      </label>
    </div>
  )
}

// Jinja on or off, the template text (the model's own, or one typed or kept in a file) and, when the template
// keeps reasoning across turns, the switch for that.
export function ChatTemplateBlock({ block: b, args: shown, ctx, disabled, commit, argsRef }: ChatBlockEnv) {
  const args = shown as Args
  const meta = useStore(s => (ctx.model?.path ? s.ggufMetadata[ctx.model.path] : undefined))
  const nativeChatTemplate: string | null = meta?.chatTemplate || null
  const ON = b.arg!, TEXT = b.template!, FILE = b.file, KEEP = b.preserve
  // Jinja defaults ON only when a native chat_template was actually found in the GGUF metadata, until the
  // user touches the switch.
  const manuallyToggled = args['__jinja_manual'] === true
  const jinjaOn = manuallyToggled ? args[ON] !== false : !!nativeChatTemplate
  // "__jinja_cleared" (never reaches the command) tells "no override yet, showing the native template" from
  // "the user cleared the box", so the box can stay empty while a new template is pasted in.
  const explicit = typeof args[TEXT] === 'string' ? (args[TEXT] as string) : undefined
  const cleared = args['__jinja_cleared'] === true
  const value = explicit !== undefined ? explicit : cleared ? '' : (nativeChatTemplate || '')
  // A template kept in its own file is read by the engine at launch, so it replaces the text box.
  const file = FILE && typeof args[FILE] === 'string' ? (args[FILE] as string) : ''
  const [fileText, setFileText] = useState<{ text: string } | { error: string } | null>(null)
  useEffect(() => {
    if (!file) { setFileText(null); return }
    let alive = true
    const timer = setTimeout(async () => {
      const r = await window.api?.readTextFile?.(file)
      if (!alive) return
      setFileText(!r ? { error: 'Cannot read the file here.' } : r.ok ? { text: r.text } : { error: r.error })
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [file])
  const fileBody = fileText && 'text' in fileText ? fileText.text : null
  const changed = (nativeChatTemplate !== null && explicit !== undefined && explicit !== nativeChatTemplate) || cleared || file !== ''

  const base = () => argsRef?.current ?? args
  const put = (next: Args, opts?: { silent?: boolean }) => { if (argsRef) argsRef.current = next; commit(next, opts) }
  // The fixes below run once the editor's own mount effects are done: a block mounts before its parent's
  // effects, and one of them that works from an older copy of the arguments would undo the fix.
  const later = (fn: () => void) => { const t = setTimeout(fn, 0); return () => clearTimeout(t) }
  // Make sure the flag reaches the engine when jinja is on; the template text is not filled in on its own.
  useEffect(() => {
    if (disabled || !jinjaOn) return
    return later(() => {
      const cur = base() as Args
      if (cur[ON] !== true) put({ ...cur, [ON]: true }, { silent: true })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeChatTemplate, jinjaOn, disabled])

  function setJinjaOn(on: boolean) {
    const next: Args = { ...args, __jinja_manual: true }
    if (on) next[ON] = true
    else {
      // Off passes no template flags; keeping reasoning only means anything under jinja, so it goes too.
      delete next[TEXT]; if (FILE) delete next[FILE]; if (KEEP) delete next[KEEP]
      next[ON] = false
    }
    put(next)
  }
  const withOn = (next: Args) => { if (jinjaOn) next[ON] = true; return next }
  function setValue(v: string) {
    const next: Args = { ...args }
    if (v === '') { delete next[TEXT]; next['__jinja_cleared'] = true }
    else if (nativeChatTemplate !== null && v === nativeChatTemplate) { delete next[TEXT]; delete next['__jinja_cleared'] }
    else { next[TEXT] = v; delete next['__jinja_cleared'] }
    put(withOn(next))
  }
  // The file and the text box are alternatives (the engine keeps whichever comes last), so one removes the other.
  function setFile(path: string) {
    if (!FILE) return
    const next: Args = { ...args }
    if (path === '') delete next[FILE]
    else { next[FILE] = path; delete next[TEXT]; delete next['__jinja_cleared'] }
    put(withOn(next))
  }
  async function pickFile() { const f = await window.api?.pickAnyFile?.(); if (f) setFile(f) }
  function loadFileIntoEditor() {
    if (fileBody === null || !FILE) return
    const next: Args = { ...args }
    delete next[FILE]; next[TEXT] = fileBody; delete next['__jinja_cleared']
    put(withOn(next))
  }
  function reset() {
    const next: Args = { ...args }
    delete next[TEXT]; if (FILE) delete next[FILE]; delete next['__jinja_cleared']
    put(withOn(next))
  }

  // Reasoning kept across turns: shown only under jinja and when the template in effect has the logic for it.
  const effectiveTemplate = file ? fileBody : explicit !== undefined ? explicit : nativeChatTemplate
  const keepSupported = !!KEEP && jinjaOn && templateSupportsReasoningPreserve(effectiveTemplate)
  const keepOn = !!KEEP && args[KEEP] !== false
  // On by default once support is known; an unset boolean would otherwise show and act as off.
  useEffect(() => {
    if (!KEEP || disabled || !keepSupported) return
    return later(() => {
      const cur = base() as Args
      if (cur[KEEP] === undefined) put({ ...cur, [KEEP]: true }, { silent: true })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, keepSupported])
  // And the other way round: when support goes away the flag must not keep reaching the engine unseen.
  useEffect(() => {
    if (!KEEP || disabled || keepSupported) return
    return later(() => {
      const cur = base() as Args
      if (cur[KEEP] !== undefined) { const next = { ...cur }; delete next[KEEP]; put(next, { silent: true }) }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, keepSupported])

  const flags = [TEXT, FILE, ON].filter(Boolean).join(', ')
  return (
    <div className={`mmproj-widget ${changed ? 'changed-param' : ''}`}>
      {changed && <div className="changed-indicator" />}
      <div className="mmproj-widget-title"><MessageSquare size={15} /> {b.label ?? 'Jinja Chat Template'}</div>
      <div className="mmproj-widget-arg">{flags} · Custom Jinja chat template, typed or from a file</div>
      <div className="mmproj-widget-row">
        <span className="mmproj-widget-label">Enable Jinja templating</span>
        <Toggle checked={jinjaOn} onChange={setJinjaOn} disabled={disabled} />
      </div>
      {keepSupported && (
        <div className="mmproj-widget-row" title="This chat template re-injects reasoning_content from previous turns, so reasoning can be preserved across multi-turn chat.">
          <span className="mmproj-widget-label">Preserve reasoning across turns <span style={{ opacity: 0.6, fontWeight: 400 }}>({KEEP})</span></span>
          <Toggle checked={keepOn} onChange={on => put({ ...args, [KEEP!]: on })} disabled={disabled} />
        </div>
      )}
      {jinjaOn && (
        <div style={{ position: 'relative', marginTop: 10 }}>
          <textarea
            className="cmd-textarea mono"
            style={{ width: '100%', minHeight: 150, fontSize: 13, resize: 'vertical' }}
            value={file ? (fileText ? ('text' in fileText ? fileText.text : fileText.error) : '') : value}
            readOnly={!!file}
            placeholder={nativeChatTemplate
              ? "Empty — the model's own Jinja chat template (detected in GGUF metadata) will be used."
              : 'No chat template found in GGUF metadata. Empty = use the engine\'s internal parser.'}
            onChange={e => { if (!file) setValue(e.target.value) }}
            disabled={disabled}
          />
          {changed && (
            <button type="button" className="cmd-reset-btn" style={{ position: 'absolute', top: 4, right: 4, opacity: 1 }} onClick={reset} disabled={disabled} title="Reset to model's native template">
              <RotateCcw size={12} />
            </button>
          )}
          {FILE && (
            <div className="mmproj-manual-row" style={{ marginTop: 8 }}>
              <input type="text" className="form-input mono" style={{ flex: 1, minWidth: 0, fontSize: 12 }} value={file} placeholder="Or use a template file: /path/to/template.jinja" onChange={e => setFile(e.target.value)} disabled={disabled} />
              <button type="button" className="btn btn-secondary btn-sm" onClick={pickFile} disabled={disabled} title="Browse for a template file"><FolderOpen size={14} /></button>
              {file && <button type="button" className="btn btn-ghost btn-sm" onClick={loadFileIntoEditor} disabled={disabled || fileBody === null} title="Copy the file's text into the box and stop using the file">Load into editor</button>}
            </div>
          )}
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
            {file
              ? `The template file is passed to the engine with ${FILE} and read when the model starts, so changes to the file apply on the next start. The text above is a read-only preview of the file.`
              : nativeChatTemplate
              ? (cleared
                  ? `Box cleared — the model's native tokenizer.chat_template (${nativeChatTemplate.length} chars) will be used, exactly as if nothing had been typed here. Paste a new template to override it.`
                  : `Showing model's native tokenizer.chat_template (${nativeChatTemplate.length} chars). The native template is NOT passed to the engine (${ON} alone applies it). Edit to customize — ${TEXT} is only added when the text differs from the native template by ≥1 symbol.`)
              : `No native chat_template found in GGUF metadata. Type a custom template to pass ${TEXT}; ${ON} alone uses the engine's internal parser.`}
          </div>
        </div>
      )}
    </div>
  )
}

// A budget on the tokens spent thinking, and the message the model gets when it runs out.
export function ReasoningBlock({ block: b, args: shown, disabled, commit, argsRef }: ChatBlockEnv) {
  const args = shown as Args
  const BUDGET = b.arg!, MESSAGE = b.message
  const start = b.start ?? 8192
  const top = b.top ?? 65536
  const on = args[BUDGET] !== undefined && args[BUDGET] !== -1 && args[BUDGET] !== '' && args[BUDGET] !== false
  const value = on ? Number(args[BUDGET]) : start
  const message = MESSAGE && typeof args[MESSAGE] === 'string' ? (args[MESSAGE] as string) : ''
  const put = (next: Args) => { if (argsRef) argsRef.current = next; commit(next) }
  function setOn(v: boolean) {
    const next = { ...args }
    if (!v) { delete next[BUDGET]; if (MESSAGE) delete next[MESSAGE] }
    else next[BUDGET] = start
    put(next)
  }
  function setMessage(v: string) {
    if (!MESSAGE) return
    const next = { ...args }
    if (v.trim()) next[MESSAGE] = v
    else delete next[MESSAGE]
    put(next)
  }
  const [defaultMessage] = useState('I have to answer now.')
  const valueChanged = on && value !== start
  const messageChanged = on && message !== '' && message !== defaultMessage
  return (
    <div className="spec-widget">
      <div className="mmproj-widget-title"><MessageSquare size={15} /> {b.label ?? 'Reasoning Budget'}</div>
      <div className="mmproj-widget-arg">{BUDGET} · Limit thinking tokens to prevent overthinking loops</div>
      <div className="mmproj-widget-row">
        <span className="mmproj-widget-label">Enable reasoning budget</span>
        <Toggle checked={on} onChange={setOn} disabled={disabled} />
      </div>
      {on && (
        <>
          <div className={`cmd-row cmd-row-hybrid cmd-row-card ${valueChanged ? 'changed-param' : ''}`}>
            {valueChanged && <div className="changed-indicator" />}
            <div className="cmd-label-group" style={{ paddingLeft: 4 }}>
              <div className="cmd-label">Reasoning Budget (tokens)</div>
              <div className="cmd-arg">{BUDGET}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <HybridSlider value={value} min={0} max={top} step={1} onChange={v => put({ ...args, [BUDGET]: v })} defaultVal={start} disabled={disabled} />
              {valueChanged && (
                <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }} onClick={() => put({ ...args, [BUDGET]: start })} disabled={disabled} title={`Reset to default (${start})`}>
                  <RotateCcw size={12} />
                </button>
              )}
            </div>
          </div>
          {MESSAGE && (
            <div className={`cmd-row cmd-row-hybrid cmd-row-card ${messageChanged ? 'changed-param' : ''}`} style={{ marginTop: 6 }}>
              {messageChanged && <div className="changed-indicator" />}
              <div className="cmd-label-group" style={{ paddingLeft: 4 }}>
                <div className="cmd-label">Reasoning Budget Message</div>
                <div className="cmd-arg">{MESSAGE}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1 }}>
                <input type="text" className="form-input" style={{ flex: 1 }} value={message} placeholder={defaultMessage} onChange={e => setMessage(e.target.value)} disabled={disabled} />
                {messageChanged && (
                  <button type="button" className="cmd-reset-btn" style={{ opacity: 1 }} onClick={() => setMessage('')} disabled={disabled} title="Reset to default">
                    <RotateCcw size={12} />
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
