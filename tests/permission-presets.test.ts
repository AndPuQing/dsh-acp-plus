/**
 * Permission presets as ACP session configuration options (PLAN.md M11): the
 * catalog is advertised beside model/reasoning, switching goes through
 * `session/set_config_option`, and changes from other surfaces republish
 * `config_option_update`.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROTOCOL_VERSION, type SessionConfigOption } from '@agentclientprotocol/sdk'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  AcpPlusPermissionConfigError,
  PERMISSION_CONFIG_ID,
  setPermissionPreset,
} from '../src/features/permission-presets.ts'
import { makeBridgeHarness, waitFor, type BridgeHarness } from './harness.ts'

const CWD = process.cwd()

/** Find the permission select option in one config-options list. */
function permissionOption(options: SessionConfigOption[] | null | undefined): SessionConfigOption | undefined {
  return options?.find(option => option.id === PERMISSION_CONFIG_ID)
}

/** Extract the selected value from a select option. */
function selectedValue(option: SessionConfigOption | undefined): string | undefined {
  if (option === undefined || option.type !== 'select') return undefined
  return option.currentValue
}

/** Every config_option_update carrying a permission option, oldest first. */
function permissionUpdates(harness: BridgeHarness): SessionConfigOption[] {
  const values: SessionConfigOption[] = []
  for (const update of harness.updates) {
    if (update.sessionUpdate !== 'config_option_update') continue
    const option = permissionOption(update.configOptions)
    if (option !== undefined) values.push(option)
  }
  return values
}

test('advertises the permission preset catalog and switches through set_config_option', async () => {
  const harness = await makeBridgeHarness({ permissionPresets: true })
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    const option = permissionOption(created.configOptions)
    assert.ok(option)
    assert.equal(option.type, 'select')
    if (option.type !== 'select') throw new Error('expected select')
    assert.equal(option.category, '_permission')
    assert.equal(option.currentValue, 'workspace-write')
    assert.deepEqual(option.options.map(entry => 'value' in entry ? entry.value : undefined), ['workspace-write', 'danger-full-access'])

    const updated = await harness.client.setSessionConfigOption({
      sessionId: created.sessionId,
      configId: PERMISSION_CONFIG_ID,
      value: 'danger-full-access',
    })
    assert.equal(selectedValue(permissionOption(updated.configOptions)), 'danger-full-access')

    const session = harness.ctx.sessions.get(brandString<SessionId>(created.sessionId))
    assert.ok(session)
    assert.equal(harness.ctx.permissionPresets.current(session), 'danger-full-access')
  } finally {
    await harness.dispose()
  }
})

test('republishes config options after a preset change from another surface', async () => {
  const harness = await makeBridgeHarness({ permissionPresets: true })
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    const session = harness.ctx.sessions.get(brandString<SessionId>(created.sessionId))
    assert.ok(session)

    harness.ctx.permissionPresets.set(session, 'danger-full-access')
    await waitFor(() => permissionUpdates(harness).some(option => selectedValue(option) === 'danger-full-access'))

    harness.ctx.permissionPresets.set(session, 'workspace-write')
    await waitFor(() => permissionUpdates(harness).some(option => selectedValue(option) === 'workspace-write'))
  } finally {
    await harness.dispose()
  }
})

test('rejects an unknown preset as invalid params and guards non-string values', async () => {
  const harness = await makeBridgeHarness({ permissionPresets: true })
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    await assert.rejects(Promise.resolve(harness.client.setSessionConfigOption({
      sessionId: created.sessionId,
      configId: PERMISSION_CONFIG_ID,
      value: 'no-such-preset',
    })), /unknown preset/)

    const session = harness.ctx.sessions.get(brandString<SessionId>(created.sessionId))
    assert.ok(session)
    assert.throws(
      () => { setPermissionPreset(harness.ctx, session, 42) },
      (error: unknown) => error instanceof AcpPlusPermissionConfigError && /requires a select value/.test(error.message),
    )
  } finally {
    await harness.dispose()
  }
})

test('omits the permission option when no preset service is mounted', async () => {
  const harness = await makeBridgeHarness()
  try {
    await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
    const created = await harness.client.newSession({ cwd: CWD, mcpServers: [] })
    assert.equal(permissionOption(created.configOptions), undefined)
  } finally {
    await harness.dispose()
  }
})
