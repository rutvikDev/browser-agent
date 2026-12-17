import { useEffect, useState } from 'react'
import { subscribeExecutionStatuses, type ExecutionStatusEntry } from './executionStatus'

export function ExecutionStatusBar({
  excludeOperationIds,
  compact = false,
}: {
  excludeOperationIds?: ReadonlySet<string>
  compact?: boolean
}) {
  const [entries, setEntries] = useState<ExecutionStatusEntry[]>([])

  useEffect(() => subscribeExecutionStatuses(setEntries), [])

  const visible = excludeOperationIds?.size
    ? entries.filter(entry => !excludeOperationIds.has(entry.operationId))
    : entries

  if (!visible.length) return null

  return (
    <section
      className={compact ? 'execution-status-bar execution-status-compact' : 'execution-status-bar'}
      aria-label="Background execution status"
    >
      {visible.map(item => (
        <div
          key={item.operationId}
          className={`execution-status-item phase-${item.phase}`}
          role={item.phase === 'failed' ? 'alert' : 'status'}
          aria-live="polite"
        >
          <div className="execution-status-head">
            {item.phase === 'running' && (
              <span className="chat-loading-dots" aria-hidden="true"><i /><i /><i /></span>
            )}
            <strong className="execution-status-workflow">{item.workflow}</strong>
          </div>
          <p className="execution-status-message">{item.message}</p>
        </div>
      ))}
    </section>
  )
}
