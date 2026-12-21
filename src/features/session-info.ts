/**
 * Session metadata over ACP: client-visible titles and last-activity times.
 *
 * ACP 1.4.0 carries a session's title and `updatedAt` on `session/list` rows
 * and publishes changes with `session_info_update`. DSH stores both behind
 * registered session projections: `title` folds `session/title` events, and
 * `sessionListMetadata` folds the latest human prompt time. Live sessions read
 * the projection registry directly; cold sessions read the persisted
 * projection cache, falling back to the bare header when no cache row exists.
 *
 * Metadata is optional: a deployment without the projection registry or a
 * session without a cached title still lists and updates with its identity
 * and `createdAt`-based `updatedAt` intact.
 *
 * @module dsh-acp-plus/features/session-info
 */

import type { SessionUpdate } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionHeader } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title/types'
import type {} from '@deepseek-ai/dsh-session-query/types'

/** ACP metadata fields for one listed session besides identity and cwd. */
export interface SessionMetadata {
  /** Current durable title, when the composition projects one. */
  readonly title?: string
  /** ISO 8601 last-activity timestamp; never earlier than session creation. */
  readonly updatedAt: string
}

interface ReadMetadata {
  readonly title?: string
  readonly lastPromptAt: number | null
}

/** Read title and prompt recency from one projection snapshot, ignoring stopped units. */
function readSnapshot(snapshot: {
  readonly error?: unknown
  readonly values: {
    readonly title?: unknown
    readonly sessionListMetadata?: { readonly lastPromptAt: number | null }
  }
} | undefined): ReadMetadata {
  if (snapshot === undefined || snapshot.error !== undefined) return { lastPromptAt: null }
  const title = typeof snapshot.values.title === 'string' && snapshot.values.title.length > 0
    ? snapshot.values.title
    : undefined
  const lastPromptAt = snapshot.values.sessionListMetadata?.lastPromptAt ?? null
  return {
    ...title === undefined ? {} : { title },
    lastPromptAt,
  }
}

/** Read metadata for one live Session through the projection registry. */
function liveMetadata(ctx: Context, session: Session): ReadMetadata {
  const projections = ctx.get('sessionProjections')
  if (projections === undefined) return { lastPromptAt: null }
  try {
    return readSnapshot(projections.getProjections(session, ['title', 'sessionListMetadata']))
  } catch (_projectionFailure) {
    return { lastPromptAt: null }
  }
}

/** Read metadata for one cold Session from the persisted projection cache. */
function coldMetadata(ctx: Context, header: SessionHeader): ReadMetadata {
  const projections = ctx.get('sessionProjections')
  if (projections === undefined) return { lastPromptAt: null }
  try {
    const snapshot = projections.getProjectionsFromCache(header, ['title', 'sessionListMetadata'])
      ?? projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
    return readSnapshot(snapshot)
  } catch (_projectionFailure) {
    return { lastPromptAt: null }
  }
}

/** Convert two epoch-millisecond bounds to the ACP timestamp string. */
function updatedAtIso(createdAt: number, lastPromptAt: number | null): string {
  return new Date(Math.max(createdAt, lastPromptAt ?? 0)).toISOString()
}

/**
 * Read one Session's ACP metadata.
 *
 * Live Sessions win over any cached row, matching the projection registry's
 * own live-preferred reads. A cold Session without cached projections still
 * reports its creation time as `updatedAt`.
 * @param ctx - bridge context carrying the optional projection registry and session store.
 * @param header - immutable session header from persistence.
 * @returns title when known plus an ISO last-activity timestamp.
 */
export function sessionMetadata(ctx: Context, header: SessionHeader): SessionMetadata {
  const live = ctx.sessions.get(header.id)
  const info = live === undefined ? coldMetadata(ctx, header) : liveMetadata(ctx, live)
  return {
    ...info.title === undefined ? {} : { title: info.title },
    updatedAt: updatedAtIso(header.createdAt, info.lastPromptAt),
  }
}

/**
 * Build the `session_info_update` for one live Session, when it has a title.
 *
 * `titleOverride` carries a title from the committed `session/title` event so
 * the notification does not depend on the projection drive having already
 * advanced. A session with no title publishes nothing, keeping title-less
 * deployments wire-identical to the native bridge.
 * @param ctx - bridge context carrying the optional projection registry.
 * @param session - exact live session whose metadata is published.
 * @param titleOverride - latest title from the triggering event, when present.
 * @returns the standard session-info update, or undefined without a title.
 */
export function sessionInfoUpdate(
  ctx: Context,
  session: Session,
  titleOverride?: string,
): SessionUpdate | undefined {
  const info = liveMetadata(ctx, session)
  const title = titleOverride ?? info.title
  if (title === undefined) return undefined
  return {
    sessionUpdate: 'session_info_update',
    title,
    updatedAt: updatedAtIso(session.header.createdAt, info.lastPromptAt),
  }
}
