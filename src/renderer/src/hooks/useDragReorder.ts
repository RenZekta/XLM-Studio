import { useEffect, useState, type DragEvent } from 'react'

// Drag-to-reorder for a vertical list of cards, started from a grip so that text and buttons
// inside a card stay usable.
export function useDragReorder(ids: string[], onReorder: (ids: string[]) => void) {
  const [gripped, setGripped] = useState<string | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const reset = () => { setGripped(null); setDragged(null); setOver(null) }

  useEffect(() => {
    if (!gripped) return
    const release = () => setGripped(null)
    window.addEventListener('mouseup', release)
    return () => window.removeEventListener('mouseup', release)
  }, [gripped])

  return {
    grip: (id: string) => ({ onMouseDown: () => setGripped(id), style: { cursor: 'grab' as const, display: 'inline-flex', color: 'var(--text-muted)', flexShrink: 0 }, title: 'Drag to reorder' }),
    card: (id: string) => ({
      draggable: gripped === id,
      onDragStart: (e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); setDragged(id) },
      onDragOver: (e: DragEvent) => { if (!dragged) return; e.preventDefault(); setOver(id) },
      onDrop: (e: DragEvent) => {
        e.preventDefault()
        if (dragged && dragged !== id) {
          const next = ids.filter(x => x !== dragged)
          next.splice(ids.indexOf(id), 0, dragged)
          onReorder(next)
        }
        reset()
      },
      onDragEnd: reset,
      style: {
        opacity: dragged === id ? 0.5 : 1,
        // A line on the side the dragged card will land on.
        boxShadow: dragged && over === id && dragged !== id ? `0 ${ids.indexOf(dragged) < ids.indexOf(id) ? '' : '-'}3px 0 var(--info-blue)` : undefined
      }
    })
  }
}
