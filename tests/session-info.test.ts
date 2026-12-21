/**
 * Session metadata over ACP (PLAN.md M10): titles and last-activity times on
 * `session/list`, plus live and post-load `session_info_update` notifications.
 *
 * The harness mounts the real title service, session query, and projection
 * cache so the tests exercise the same projection-backed metadata path the
 * shipped profile uses; the title-less deployment still lists sessions with
 * their creation time and emits no extra update.
 */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { makeBridgeHarness, textResponse, waitFor, type BridgeHarness } from './harness.ts'

const CWD = process.cwd()

/** Info updates delivered to the client, oldest first. */
function infoUpdates(harness: BridgeHarness): Array<Extract<BridgeHarness['updates'][number], { sessionUpdate: 'session_info_update' }>> {
  return harness.updates.filter((update): update is Extract<BridgeHarness['updates'][number], { sessionUpdate: 'session_info_update' }> =>
    update.sessionUpdate === 'session_info_update')
}

test('publishes session_info_update when the first prompt produces a title', async () => {
  const harness = await makeBridgeHarness({ sessionTitle: true, script: [textResponse('hi')] })
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    const result = await harness.client.prompt({
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'Explain the session title feature' }],
    })
    assert.equal(result.stopReason, 'end_turn')

    await waitFor(() => infoUpdates(harness).some(update => typeof update.title === 'string' && update.title.length > 0))
    const info = infoUpdates(harness).find(update => typeof update.title === 'string')
    assert.ok(info)
    assert.equal(typeof info.updatedAt, 'string')
    assert.ok(!Number.isNaN(Date.parse(info.updatedAt ?? '')))
    assert.match(info.title ?? '', /Explain/)
  } finally {
    await harness.dispose()
  }
})

test('session/list carries saved titles and updatedAt for cold sessions', async () => {
  const harness = await makeBridgeHarness({
    sessionTitle: true,
    sessionQuery: true,
    projectionCache: true,
    script: [textResponse('hi')],
  })
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    await harness.client.prompt({
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'Cold session title query' }],
    })
    await waitFor(() => infoUpdates(harness).some(update => typeof update.title === 'string'))
    await harness.client.closeSession({ sessionId: created.sessionId })

    // The projection cache writes the final checkpoint asynchronously on
    // session detach; poll until the cold row observes it.
    let row: { title?: string | null; updatedAt?: string | null } | undefined
    for (let attempt = 0; attempt < 100 && row?.title !== 'Cold session title query'; attempt += 1) {
      const listed = await harness.client.listSessions({})
      row = listed.sessions.find(session => session.sessionId === created.sessionId)
      if (row?.title === 'Cold session title query') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.ok(row)
    assert.equal(row.title, 'Cold session title query')
    assert.equal(typeof row.updatedAt, 'string')
    assert.ok(!Number.isNaN(Date.parse(row.updatedAt ?? '')))
  } finally {
    await harness.dispose()
  }
})

test('session/resume republishes the saved title', async () => {
  const persistenceRoot = await mkdtemp(join(tmpdir(), 'dsh-acp-plus-title-'))
  try {
    const first = await makeBridgeHarness({
      persistenceRoot,
      sessionTitle: true,
      sessionQuery: true,
      projectionCache: true,
      script: [textResponse('hi')],
    })
    let sessionId: string
    try {
      await first.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      const created = await first.client.newSession({ cwd: CWD, mcpServers: [] })
      sessionId = created.sessionId
      await first.client.prompt({
        sessionId,
        prompt: [{ type: 'text', text: 'Loadable title' }],
      })
      await waitFor(() => infoUpdates(first).some(update => typeof update.title === 'string'))
      await first.client.closeSession({ sessionId })
    } finally {
      await first.dispose()
    }

    const second = await makeBridgeHarness({
      persistenceRoot,
      sessionTitle: true,
      sessionQuery: true,
      projectionCache: true,
    })
    try {
      await second.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
      await second.client.resumeSession({ sessionId, cwd: CWD, mcpServers: [] })
      await waitFor(() => infoUpdates(second).some(update => update.title === 'Loadable title'))
      assert.ok(infoUpdates(second).some(update => update.title === 'Loadable title'))
    } finally {
      await second.dispose()
    }
  } finally {
    await rm(persistenceRoot, { recursive: true, force: true })
  }
})

test('a title-less deployment lists sessions with updatedAt and no extra update', async () => {
  const harness = await makeBridgeHarness({ script: [textResponse('hi')] })
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    await harness.client.prompt({
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'No title service here' }],
    })
    assert.equal(infoUpdates(harness).length, 0)
    await harness.client.closeSession({ sessionId: created.sessionId })
    const listed = await harness.client.listSessions({})
    const row = listed.sessions.find(session => session.sessionId === created.sessionId)
    assert.ok(row)
    assert.equal(row.title, undefined)
    assert.equal(typeof row.updatedAt, 'string')
  } finally {
    await harness.dispose()
  }
})
