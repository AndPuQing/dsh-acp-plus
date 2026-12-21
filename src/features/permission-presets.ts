/**
 * Permission presets over ACP session configuration options.
 *
 * DSH's `permissionPresets` service bundles sandbox mode and approval policy
 * into named presets (`workspace-write`, `danger-full-access`, …). ACP has no
 * dedicated preset method, so the bridge advertises the process catalog as one
 * standard `select` config option: clients read and change it through the same
 * `session/set_config_option` path as model and reasoning options. Live
 * changes from another surface (`/permission`, a session policy switch) arrive
 * as `config_option_update` notifications.
 *
 * The option is omitted when the deployment mounts no permission-presets
 * service or its catalog cannot be read, keeping native parity for
 * compositions without the service.
 *
 * @module dsh-acp-plus/features/permission-presets
 */

import type { SessionConfigOption, SessionConfigSelectOption } from '@agentclientprotocol/sdk'
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
// Type-only: declaration-merges `ctx.permissionPresets` and the `permissions` projection.
import type {} from '@deepseek-ai/dsh-permission-presets'

/** Standard ACP config option id carrying the current permission preset. */
export const PERMISSION_CONFIG_ID = 'permission_preset'

/** Free-form custom category (leading underscore reserves it for extensions). */
const PERMISSION_CONFIG_CATEGORY = '_permission'

/** Caller-correctable permission configuration failure. */
export class AcpPlusPermissionConfigError extends Error {
  /** @param message - detail preserved on the wire as invalid params. */
  constructor(message: string) {
    super(message)
    this.name = 'AcpPlusPermissionConfigError'
  }
}

/** Project one preset descriptor onto a standard select option. */
function toSelectOption(option: {
  readonly value: string
  readonly name: string
  readonly description?: string
}): SessionConfigSelectOption {
  return {
    value: option.value,
    name: option.name,
    ...option.description === undefined ? {} : { description: option.description },
  }
}

/**
 * Build the permission preset config option for one live session.
 * @param ctx - plugin context carrying the optional permission-presets service.
 * @param session - live session whose current preset is shown.
 * @returns the standard select option, or undefined without the service.
 */
export function permissionConfigOption(ctx: Context, session: Session): SessionConfigOption | undefined {
  const presets = ctx.get('permissionPresets')
  if (presets === undefined) return undefined
  try {
    const currentValue = presets.current(session)
    const catalog = presets.catalog()
    const options = catalog.options.map(toSelectOption)
    // `custom` is a derived current value rather than a selectable catalog row;
    // inject it so the advertised currentValue is always one of the options.
    if (!options.some(option => option.value === currentValue)) {
      options.push(toSelectOption(presets.optionOf(currentValue)))
    }
    return {
      id: PERMISSION_CONFIG_ID,
      name: 'Permission',
      category: PERMISSION_CONFIG_CATEGORY,
      type: 'select',
      currentValue,
      options,
    }
  } catch (error: unknown) {
    ctx.logger.warn(`acp-plus: permission config option unavailable: ${String(error)}`)
    return undefined
  }
}

/**
 * Apply one selected permission preset to a live session.
 * @param ctx - plugin context carrying the optional permission-presets service.
 * @param session - live session whose knobs switch.
 * @param value - selected ACP config value.
 * @throws {AcpPlusPermissionConfigError} for a missing service or invalid selection.
 */
export function setPermissionPreset(ctx: Context, session: Session, value: unknown): void {
  if (typeof value !== 'string') {
    throw new AcpPlusPermissionConfigError(`${PERMISSION_CONFIG_ID} requires a select value`)
  }
  const presets = ctx.get('permissionPresets')
  if (presets === undefined) {
    throw new AcpPlusPermissionConfigError('permission presets are not available in this deployment')
  }
  try {
    presets.set(session, value)
  } catch (error: unknown) {
    throw new AcpPlusPermissionConfigError(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Subscribe to permission state changes that require a config-option refresh.
 * @param ctx - plugin context carrying the optional projection registry.
 * @param onSession - invoked for one live session whose permissions projection changed.
 * @param onCatalog - invoked when the process-level preset catalog changed.
 */
export function subscribePermissionChanges(
  ctx: Context,
  onSession: (session: Session) => void,
  onCatalog: () => void,
): void {
  ctx.inject(['sessionProjections'], (injected) => {
    const off = injected.sessionProjections.onChanged((session, key) => {
      if (key === 'permissions') onSession(session)
    })
    return off
  })
  ctx.on('permission-presets/catalog-changed', () => { onCatalog() })
}
