import { Banner, ParamControl, ParamRow, ParamSearchBox } from './paramParts'
import CustomArgsEditor from './CustomArgsEditor'
import { buildParamSections } from '../../../shared/paramSections'
import React from 'react'
import { createPortal } from 'react-dom'
import { Box, Cpu, Database, GitBranch, Image as ImageIcon, Lock, Server, Wind, Wrench, Zap } from 'lucide-react'
import SegmentedToggle from './SegmentedToggle'
import HybridSlider from './HybridSlider'
import CommandPreview from './CommandPreview'
import type { CommandParam } from '../../../shared/types'
import { ENGINES, ENGINE_CHAT_UI_KEY } from '../../../shared/engines'
import { PresetRoleToggle } from './CardPresetBar'
import { snapToNearestPowerOfTwo } from '../utils/contextFormat'
import { findPortConflict } from '../utils/templatePort'
import ServerParamsBlock from './ServerParamsBlock'
import ChatUiRow from './ChatUiRow'
import ContextRow from './ContextRow'
import { nativeCardOf } from '../utils/engineCards'
import LayoutSections, { type LayoutSection } from './LayoutSections'
import { useStrataEditor, type StrataEditorProps } from '../hooks/useStrataEditor'

// Parameter editor for engines whose settings are a short, flat list (Strata).
// llama.cpp keeps CmdParamsEditor, which carries a lot of llama-only logic
// (GPU layers, MoE offload, speculative decoding, YaRN, mmproj). Both edit the
// same Template `args`, share the preset marker `__lastPreset`, the Common /
// Full switch and the Preview. There is no Manual preset here: with so few
// settings, all of them chosen automatically, it would add nothing.
//
// A value left out of `args` is not shown as "Default": the field shows the
// value the engine will actually use (strataDefaults). Presets work as in the
// llama.cpp editor: each has its own baseline, a field is highlighted when it
// differs from the SELECTED preset's baseline, and editing never switches the
// preset.

const CATEGORY_ICONS: Record<string, React.ReactNode> = {
  Box: <Box size={14} />, Cpu: <Cpu size={14} />, Zap: <Zap size={14} />, Database: <Database size={14} />,
  Wind: <Wind size={14} />, Server: <Server size={14} />, GitBranch: <GitBranch size={14} />,
  Image: <ImageIcon size={14} />, Wrench: <Wrench size={14} />
}

// The sentence under the Custom Arguments box about the flags the launch leaves out.
const CUSTOM_RESERVED_NOTE = ' Flags marked in orange are set by the app itself and left out of the command; --family, --model, --host, --api-key and --custom-label are used once imported into their controls.'

// Server parameters kept in `args`; the port is the Template's own field.
const SERVER_ARGS = ['--host', '--api-key']

function kLabel(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n)
}


export default function EngineParamsEditor(props: StrataEditorProps) {
  const {
    cards,
    paramViewMode,
    setParamViewMode,
    card,
    disabled,
    port,
    meta,
    verdict,
    schema,
    commit,
    effectiveCtx,
    defaults,
    preset,
    isChanged,
    applyCardPreset,
    update,
    reset,
    searchQuery,
    setSearchQuery,
    ruleWarnings,
    customArgsText,
    setCustomArgsText,
    importCustomArgs,
    customReserved,
    ctxUse2x,
    yarnAuto,
    ctxSliderMax,
    ctxLadder,
    useCurrent,
    vramGb,
    ramGb,
    estimate,
    shardsMissing,
    guardWarning,
    serverOverrides,
    launchWarnings,
    preview,
    catalogOptions,
    changeFamily,
    engine,
    templateId,
    args,
    onServerPortChange,
    layoutEditing,
    headerPortalTarget
  } = useStrataEditor(props)
  const contextSection = nativeCardOf(engine)?.params?.blocks?.find(b => b.kind === 'context')?.section
  const renderRow = (cmdIn: CommandParam) => {
    const options = catalogOptions(cmdIn.arg)
    const cmd: CommandParam = options
      ? { ...cmdIn, type: 'select', options, requireValue: true, emptyLabel: 'Pick one (not detected from the file)' }
      : cmdIn
    const raw = args[cmd.arg]
    const val = raw ?? defaults[cmd.arg] ?? ''
    const changed = isChanged(cmd.arg)
    const isCtx = cmd.arg === '--context'
    const managedRope = yarnAuto && (cmd.arg === '--rope-scaling' || cmd.arg === '--rope-scale')
    const rowDisabled = disabled || managedRope
    const showReset = changed && !rowDisabled
    // The row's own controls are the shared ones. A select offers an empty choice only where the schema names one.
    const control: CommandParam = cmd.type === 'select' && !cmd.widget && !cmd.emptyLabel ? { ...cmd, requireValue: true, emptyLabel: 'Not set' } : cmd
    const onReset = showReset ? () => reset(cmd.arg) : undefined
    if (isCtx) {
      const param = (arg: string) => schema?.categories.flatMap(c => c.commands).find(c => c.arg === arg)
      return (
        <ContextRow
          key={cmd.arg} label={cmd.label} description={cmd.description} arg={cmd.arg} changed={changed} onReset={onReset}
          notes={ruleWarnings.filter(w => w.at === contextSection)}
          checks={[
            {
              key: '--ctx-2x', label: param('--ctx-2x')?.label ?? 'Use 2x increments', checked: ctxUse2x, disabled: rowDisabled,
              onChange: on => {
                const next: Record<string, any> = { ...args, '__ctxUse2xIncrements': on }
                if (on && effectiveCtx > 0) next['--context'] = snapToNearestPowerOfTwo(effectiveCtx, ctxLadder)
                commit(next)
              }
            },
            {
              key: '--yarn-auto', label: param('--yarn-auto')?.label ?? 'Scale automatically with YaRN', title: param('--yarn-auto')?.description,
              checked: yarnAuto, disabled: rowDisabled, onChange: on => commit({ ...args, '__yarnAutoScale': on })
            }
          ]}
        >
            {/* The value is the explicit one only, so the field can be erased to
                type a number by hand; the engine's default shows as the placeholder. */}
            <HybridSlider
              value={raw ?? ''} min={0} max={ctxSliderMax} step={1}
              onChange={v => update('--context', v === '' || v === null || Number(v) <= 0 ? null : Number(v))}
              placeholder={String(defaults['--context'])} defaultVal={defaults['--context']} disabled={rowDisabled}
              useSpacedFormat use2xIncrements={ctxUse2x} ladderSteps={ctxLadder}
            />
        </ContextRow>
      )
    }
    return (
      <ParamRow key={cmd.arg} label={cmd.label} description={cmd.description} arg={cmd.arg} changed={changed} onReset={onReset}>
        <ParamControl
          cmd={control}
          view={{ label: cmd.label, description: cmd.description, min: cmd.min, max: cmd.max, default: cmd.default, options: cmd.options }}
          // A widget shows what is stored; a plain control shows the value the engine will actually use.
          value={cmd.widget ? raw : val}
          disabled={rowDisabled}
          onChange={v => cmd.arg === '--family' ? changeFamily(v) : update(cmd.arg, v)}
        />
      </ParamRow>
    )
  }

  // While searching, every parameter is looked through, as in the other editors. Edit Layout lists every parameter
  // so its place is kept, but only shows the ones in the current view.
  const query = layoutEditing ? '' : searchQuery
  const commonArgs = new Set((schema?.categories ?? []).flatMap(cat => cat.commands.filter(c => c.common).map(c => c.arg)))
  const hiddenRows = new Set<string>()
  if (layoutEditing && paramViewMode !== 'full') {
    for (const cat of schema?.categories ?? []) for (const c of cat.commands) if (!SERVER_ARGS.includes(c.arg) && !commonArgs.has(c.arg)) hiddenRows.add(c.arg)
  }
  const visibleSections = buildParamSections(
    (schema?.categories ?? []).map(cat => ({ ...cat, commands: cat.commands.filter(c => !SERVER_ARGS.includes(c.arg)) })),
    { query, full: layoutEditing || paramViewMode === 'full', common: commonArgs }
  ).filter(sec => sec.rows.length > 0)

  const serverBlock = (
    <ServerParamsBlock
      port={port}
      host={String(args['--host'] ?? '')}
      apiKey={String(args['--api-key'] ?? '')}
      overrides={serverOverrides}
      conflict={onServerPortChange ? null : findPortConflict(cards, port, templateId)}
      disabled={disabled}
      onPortChange={p => {
        if (onServerPortChange) onServerPortChange(p)
        else commit(args, { serverPort: p })
      }}
      onHostChange={v => update('--host', v)}
      onApiKeyChange={v => update('--api-key', v)}
    />
  )
  const checkpointMode = (args['__checkpointMode'] as string) || 'follow'
  const checkpointBlock = (
    <SegmentedToggle
      label="Automatic checkpoint saving:"
      disabled={disabled}
      value={checkpointMode}
      options={[{ value: 'follow', label: 'Follow global' }, { value: 'disabled', label: 'Disabled' }, { value: 'enabled', label: 'Enabled' }]}
      onChange={v => update('__checkpointMode', v === 'follow' ? null : v)}
    />
  )
  const chatPath = nativeCardOf(engine)?.chatPath
  const chatUiRow = chatPath ? (
    <ChatUiRow
      engineLabel={ENGINES[engine].label} chatPath={chatPath} port={serverOverrides.port ?? port}
      checked={args[ENGINE_CHAT_UI_KEY] === true} onChange={on => update(ENGINE_CHAT_UI_KEY, on)}
    />
  ) : null
  const layoutSections: LayoutSection<CommandParam>[] = [
    { key: 'strata-server', title: 'Server', rows: [], blocks: [{ id: 'server', title: 'Server', node: serverBlock }, { id: 'checkpoint', title: 'Automatic Checkpoint Saving', node: checkpointBlock }, ...(chatPath ? [{ id: 'chat-ui', title: 'Chat UI', node: chatUiRow }] : [])], hideTitle: true },
    ...visibleSections.map(sec => ({
      key: sec.key,
      title: sec.title,
      icon: CATEGORY_ICONS[sec.icon],
      rows: sec.rows,
      // A notice a rule of the card puts at this section.
      // Those of the context's section are shown under the context row.
      blocks: ruleWarnings.flatMap((w, i) => w.at === sec.key && !(w.at === contextSection && sec.rows.some(r => r.arg === '--context')) ? [{ id: `card:warn-${i}`, title: 'Notice', node: <Banner tone={w.tone}>{w.text}</Banner> }] : [])
    })),
    {
      key: 'Custom Arguments', title: 'Custom Arguments', rows: [], hideTitle: true,
      // While searching it shows when the query matches its keywords, as in the llama.cpp editor.
      blocks: !query || 'custom arguments args flags command line'.includes(query.trim().toLowerCase())
        ? [{
          id: 'custom-args', title: 'Custom Arguments',
          node: <CustomArgsEditor value={customArgsText} schema={schema} disabled={disabled} onChange={setCustomArgsText} onImport={importCustomArgs} reserved={customReserved} reservedNote={CUSTOM_RESERVED_NOTE} />
        }]
        : []
    }
  ]

  // The widgets above the list. The card names the ones to show, in order (params.chrome).
  const layout = schema?.layout
  const slotsOf = (names: string[] | undefined, slots: Record<string, React.ReactNode>) =>
    (names ?? []).map(n => <React.Fragment key={n}>{slots[n]}</React.Fragment>)
  const headerSlots: Record<string, React.ReactNode> = {
    'preset-bar': (
      <PresetRoleToggle presets={layout?.presets ?? []} active={preset} onApply={p => applyCardPreset(p.id)} disabled={disabled} />
    ),
    'view-toggle': (
      <SegmentedToggle
        label="Parameters:"
        options={[{ value: 'common', label: 'Common' }, { value: 'full', label: 'Full' }]}
        value={paramViewMode}
        onChange={v => setParamViewMode(v as 'common' | 'full')}
        disabled={disabled}
      />
    ),
    'locked-note': disabled && card?.status === 'running' && (
        <div className="cpu-info-banner">
          <Lock size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
          Parameters are locked while the model is running. Stop it first to make changes.
        </div>
      ),
    'preset-note': preset === 'fullauto' && (
        <div className="cpu-info-banner">
          <span>Every value not changed here is left to {ENGINES[engine].label}'s own recommendation for this machine.</span>
        </div>
      )
  }
  const header = <>{slotsOf(layout?.chrome.header, headerSlots)}</>

  const topSlots: Record<string, React.ReactNode> = {
    'memory-estimate': estimate && (
        <div className="cpu-info-banner" style={{ flexWrap: 'wrap' }}>
          <span>KV cache: <strong>{estimate.kvGb.toFixed(1)}</strong> GB at {kLabel(effectiveCtx)} ({(estimate.kvBytesPerToken / 1024).toFixed(1)} KB/token)</span>
          {vramGb > 0 && estimate.kind !== 'qwen4' && (
            <span title={estimate.source === 'file' ? 'The expert size is read from the model file.' : undefined}>
              Experts on GPU: <strong>{estimate.expertCacheGb.toFixed(1)}</strong> of {estimate.arenaGb.toFixed(1)} GB ({Math.round(estimate.gpuShare * 100)}%)
            </span>
          )}
          {estimate.kind === 'flash-next' ? (
            ramGb > 0 && (
              <span style={estimate.fitsRam ? undefined : { color: 'var(--danger)' }}>
                RAM: needs about <strong>{estimate.ramNeedGb.toFixed(0)}</strong> GB, {useCurrent ? 'free' : 'installed'} {ramGb.toFixed(0)} GB{estimate.lowRam ? ' (low-RAM mode)' : ''}{estimate.budget ? ' for every expert; Strata reads what its RAM budget cannot hold from the file' : ''}
              </span>
            )
          ) : estimate.kind === 'qwen4' ? (
            <>
              {vramGb > 0 && (
                <span style={(estimate.vramNeedGib ?? 0) > vramGb ? { color: 'var(--warning)' } : undefined} title="The model without its PLE table, the draft layer, the KV cache and the engine's working memory.">
                  Video memory: needs about <strong>{(estimate.vramNeedGib ?? 0).toFixed(1)}</strong> GB, {useCurrent ? 'free' : 'installed'} {vramGb.toFixed(0)} GB{(estimate.vramNeedGib ?? 0) > vramGb ? ' (the rest goes to RAM)' : ''}
                </span>
              )}
              {ramGb > 0 && (
                <span style={estimate.mode === 'drive' && !estimate.pleOnDisk ? { color: 'var(--danger)' } : undefined} title={estimate.pleOnDisk ? 'What does not fit the card, plus the OS reserve. The PLE table is not counted: it is read from the drive.' : 'The PLE table stays in RAM, with whatever does not fit the card.'}>
                  RAM: needs about <strong>{estimate.ramNeedGb.toFixed(0)}</strong> GB{estimate.pleOnDisk ? '' : ` (PLE table ${(estimate.pleGib ?? 0).toFixed(1)} GB)`}, {useCurrent ? 'free' : 'installed'} {ramGb.toFixed(0)} GB{estimate.mode === 'drive' && !estimate.pleOnDisk ? ': the least-used parts are read from the drive' : ''}
                </span>
              )}
              {ramGb > 0 && estimate.pleOnDisk && (
                <span title="The n-gram table (PLE) does not fit RAM next to the rest, so Strata reads it from the drive instead of holding it in RAM.">
                  + <strong>{(estimate.pleGib ?? 0).toFixed(1)}</strong> GB n-gram table (PLE) read from the drive
                </span>
              )}
            </>
          ) : (
            <>
              <span>Experts in RAM: <strong>{(estimate.expertRamGb ?? 0).toFixed(1)}</strong> GB{estimate.hostKvGb > 0 ? ` (+ ${estimate.hostKvGb.toFixed(1)} GB of KV)` : ''}</span>
              <span style={estimate.ssdGb > 0.05 && estimate.ssdGb > (estimate.nearResidentGb ?? 0) ? { color: 'var(--warning)' } : undefined}>
                Read from SSD: <strong>{estimate.ssdGb.toFixed(1)}</strong> GB{estimate.ssdGb <= 0.05 ? ' (all in memory)' : estimate.ssdGb <= (estimate.nearResidentGb ?? 0) ? ' (near resident)' : ''}
              </span>
              {estimate.startable === false && <span style={{ color: 'var(--danger)' }}>The KV cache of this context does not fit the card.</span>}
            </>
          )}
        </div>
      ),
    'shards-note': !estimate && engine === 'strata' && shardsMissing && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>
          Only {meta?.shardsPresent} of {meta?.shardsTotal} shards of this model are next to the file, so its memory cannot be estimated yet.
        </div>
      ),
    'guard-warning': guardWarning && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{guardWarning}</div>
      ),
    'launch-warnings': launchWarnings.map(w => (
        <div key={w} className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{w}</div>
      )),
    'verdict-note': verdict && verdict.kind !== 'known' && verdict.kind !== 'layout' && (
        <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>
          This file is not one Strata is known to run. Launching it may be refused by Strata's setup.
        </div>
      )
  }
  return (
    <div>
      {headerPortalTarget ? createPortal(header, headerPortalTarget) : header}
      {slotsOf(layout?.chrome.top, topSlots)}
      {ruleWarnings.filter(w => !w.at).map((w, i) => <Banner key={i} tone={w.tone}>{w.text}</Banner>)}
      <ParamSearchBox value={searchQuery} onChange={setSearchQuery} disabled={layoutEditing} />
      <LayoutSections engine={engine} sections={layoutSections} editing={layoutEditing} hiddenRows={hiddenRows} renderRow={renderRow} />
      {!schema && <div className="text-muted text-sm">No commands schema loaded. Ensure an engine is installed.</div>}
      {preview.error && <div className="cpu-info-banner" style={{ color: 'var(--warning)' }}>{preview.error}</div>}
      {preview.tokens.length > 0 && (
        <CommandPreview program={/win/i.test(navigator.platform) ? 'START-HERE.bat' : 'setup.sh'} tokens={preview.tokens} />
      )}
    </div>
  )
}
