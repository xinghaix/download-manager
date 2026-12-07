/* eslint-disable no-undef */
import storage from '../storage.js'
import {
  computeConfigFingerprint,
  extractFilenameFromUrl,
  getExternalPreset,
  isForwardableUrl,
  normalizeExternalBehavior,
  normalizeExternalProfiles,
  toOriginPattern
} from './presets.js'
import { getExternalSecretsMap } from './secrets.js'
import {
  classifyExternalError,
  ERROR_CODES,
  getRuntimeStatusMap,
  isEffectiveStatusVerified,
  resolveEffectiveRuntimeStatus,
  setProfileRuntimeStatus,
  VERIFICATION_STATUS
} from './health.js'
import { ensureProfileOriginPermission, hasOriginPermission } from './permissions.js'
import {
  controlTaskForTarget,
  listTasksForTarget,
  sendTaskToTarget,
  verifyTarget
} from './adapters.js'

export async function getExternalDownloaderSnapshot() {
  const [settings, secretsMap, rawStatusMap] = await Promise.all([
    storage.getMany([
      'external_downloader_enabled',
      'external_downloader_profiles',
      'external_downloader_behavior'
    ]),
    getExternalSecretsMap(),
    getRuntimeStatusMap()
  ])

  const enabled = Boolean(settings && settings.external_downloader_enabled)
  const profiles = normalizeExternalProfiles(settings && settings.external_downloader_profiles)
  const behavior = normalizeExternalBehavior(settings && settings.external_downloader_behavior)
  const statusMap = {}

  profiles.forEach((profile) => {
    statusMap[profile.id] = resolveEffectiveRuntimeStatus(
      profile,
      rawStatusMap[profile.id],
      secretsMap[profile.id] || null
    )
  })

  return {
    enabled,
    profiles,
    behavior,
    secretsMap,
    statusMap
  }
}

export async function getVerifiedContextMenuProfiles() {
  const { enabled, profiles, behavior, statusMap } = await getExternalDownloaderSnapshot()
  if (!enabled || !behavior.enableContextMenu) {
    return []
  }

  const eligible = profiles.filter((profile) => {
    if (!profile.enabled) {
      return false
    }
    const status = statusMap[profile.id]
    return isEffectiveStatusVerified(status)
  })

  // 默认目标排在第一位
  eligible.sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)))
  return eligible
}

function launchSchemeFromServiceWorker(schemeUri) {
  if (!schemeUri || typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.create) {
    return
  }
  chrome.tabs.create({ url: schemeUri, active: false }, (tab) => {
    if (chrome.runtime && chrome.runtime.lastError) {
      return
    }
    if (tab && typeof tab.id === 'number') {
      setTimeout(() => {
        chrome.tabs.remove(tab.id, () => {
          if (chrome.runtime && chrome.runtime.lastError) {
            // 标签可能已被用户或协议跳转关闭
          }
        })
      }, 1800)
    }
  })
}

async function applyAfterSendActiveDownloadAction(downloadId, action) {
  if (typeof downloadId !== 'number' || !chrome.downloads) {
    return
  }
  if (action !== 'pause' && action !== 'cancel') {
    return
  }
  const items = await new Promise((resolve) => {
    chrome.downloads.search({ id: downloadId }, (found) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve([])
        return
      }
      resolve(Array.isArray(found) ? found : [])
    })
  })
  const item = items[0]
  if (!item || item.state !== 'in_progress') {
    return
  }
  if (action === 'pause' && !item.paused) {
    await new Promise((resolve) => {
      chrome.downloads.pause(downloadId, () => {
        void chrome.runtime?.lastError
        resolve()
      })
    })
  } else if (action === 'cancel') {
    await new Promise((resolve) => {
      chrome.downloads.cancel(downloadId, () => {
        void chrome.runtime?.lastError
        resolve()
      })
    })
  }
}

export async function verifyExternalProfile(profileId) {
  const { profiles, secretsMap, statusMap } = await getExternalDownloaderSnapshot()
  const profile = profiles.find(p => p.id === profileId)
  if (!profile) {
    return { success: false, errorCode: ERROR_CODES.INVALID_CONFIG, errorMessage: 'Profile not found' }
  }
  const secret = secretsMap[profile.id] || null
  const prevStatus = statusMap[profile.id]

  if (profile.tier === 'tier1') {
    const perm = await ensureProfileOriginPermission(profile, { interactive: false })
    if (!perm.ok) {
      const nextStatus = await setProfileRuntimeStatus(profile.id, {
        status: perm.code === ERROR_CODES.PERMISSION_REVOKED
          ? VERIFICATION_STATUS.PERMISSION_REVOKED
          : VERIFICATION_STATUS.UNVERIFIED,
        lastErrorCode: perm.code,
        lastErrorMessage: perm.origin || profile.endpoint || '',
        lastErrorAt: Date.now()
      })
      return {
        success: false,
        errorCode: perm.code,
        errorMessage: perm.origin || '',
        runtimeStatus: nextStatus
      }
    }
  }

  try {
    const result = await verifyTarget(profile, secret)
    if (result.requiresManualConfirm) {
      return {
        success: true,
        requiresManualConfirm: true,
        schemeUri: result.schemeUri,
        runtimeStatus: prevStatus
      }
    }

    const nextStatus = await setProfileRuntimeStatus(profile.id, {
      status: VERIFICATION_STATUS.VERIFIED,
      verifiedConfigFingerprint: computeConfigFingerprint(profile, secret),
      lastVerifiedAt: Date.now(),
      serverVersion: result.serverVersion || '',
      latencyMs: typeof result.latencyMs === 'number' ? result.latencyMs : null,
      lastErrorCode: null,
      lastErrorMessage: '',
      lastErrorAt: null,
      consecutiveFailures: 0
    })

    return {
      success: true,
      runtimeStatus: nextStatus
    }
  } catch (error) {
    const classified = classifyExternalError(error, error && error.httpStatus, error && error.message)
    const nextStatus = await setProfileRuntimeStatus(profile.id, {
      status: classified.status,
      lastErrorCode: classified.code,
      lastErrorMessage: classified.detail,
      lastErrorAt: Date.now(),
      consecutiveFailures: (prevStatus ? prevStatus.consecutiveFailures : 0) + 1
    })

    return {
      success: false,
      errorCode: classified.code,
      errorMessage: classified.detail,
      runtimeStatus: nextStatus
    }
  }
}

export async function confirmManualExternalProfile(profileId) {
  const { profiles, secretsMap } = await getExternalDownloaderSnapshot()
  const profile = profiles.find(p => p.id === profileId)
  if (!profile) {
    return { success: false, errorCode: ERROR_CODES.INVALID_CONFIG }
  }
  const secret = secretsMap[profile.id] || null
  const preset = getExternalPreset(profile.preset)
  const nextStatus = await setProfileRuntimeStatus(profile.id, {
    status: VERIFICATION_STATUS.VERIFIED_MANUAL,
    verifiedConfigFingerprint: computeConfigFingerprint(profile, secret),
    lastVerifiedAt: Date.now(),
    serverVersion: preset.protocolLabel,
    latencyMs: null,
    lastErrorCode: null,
    lastErrorMessage: '',
    lastErrorAt: null,
    consecutiveFailures: 0
  })

  return {
    success: true,
    runtimeStatus: nextStatus
  }
}

export async function sendTasksToExternalProfile(profileId, tasks, { fromContextMenu = false } = {}) {
  const { profiles, behavior, secretsMap, statusMap } = await getExternalDownloaderSnapshot()
  const profile = profiles.find(p => p.id === profileId)
  if (!profile) {
    return {
      success: false,
      errorCode: ERROR_CODES.INVALID_CONFIG,
      errorMessage: 'Profile not found'
    }
  }

  const secret = secretsMap[profile.id] || null
  const prevStatus = statusMap[profile.id]
  const rawList = Array.isArray(tasks) ? tasks : [tasks]
  const validTasks = rawList.filter(t => t && isForwardableUrl(t.url))

  if (!validTasks.length) {
    return {
      success: false,
      errorCode: ERROR_CODES.INVALID_CONFIG,
      errorMessage: 'No forwardable URLs'
    }
  }

  if (profile.tier === 'tier1') {
    const perm = await ensureProfileOriginPermission(profile, { interactive: false })
    if (!perm.ok) {
      const nextStatus = await setProfileRuntimeStatus(profile.id, {
        status: VERIFICATION_STATUS.PERMISSION_REVOKED,
        lastErrorCode: ERROR_CODES.PERMISSION_REVOKED,
        lastErrorMessage: perm.origin || profile.endpoint || '',
        lastErrorAt: Date.now(),
        consecutiveFailures: (prevStatus ? prevStatus.consecutiveFailures : 0) + 1
      })
      return {
        success: false,
        profile,
        errorCode: ERROR_CODES.PERMISSION_REVOKED,
        errorMessage: perm.origin || profile.endpoint || '',
        runtimeStatus: nextStatus,
        shouldSyncMenus: true
      }
    }
  }

  const schemeUris = []
  let succeeded = 0
  let firstError = null

  for (const task of validTasks) {
    try {
      const res = await sendTaskToTarget(profile, secret, task)
      succeeded += 1
      if (res.mode === 'scheme' && res.schemeUri) {
        schemeUris.push(res.schemeUri)
        if (fromContextMenu) {
          launchSchemeFromServiceWorker(res.schemeUri)
        }
      }
      if (typeof task.downloadId === 'number') {
        await applyAfterSendActiveDownloadAction(task.downloadId, behavior.afterSendActiveAction)
      }
    } catch (error) {
      if (!firstError) {
        firstError = error
      }
    }
  }

  if (succeeded === 0 && firstError) {
    const classified = classifyExternalError(firstError, firstError.httpStatus, firstError.message)
    const nextStatus = await setProfileRuntimeStatus(profile.id, {
      status: classified.status,
      lastErrorCode: classified.code,
      lastErrorMessage: classified.detail,
      lastErrorAt: Date.now(),
      consecutiveFailures: (prevStatus ? prevStatus.consecutiveFailures : 0) + 1
    })

    return {
      success: false,
      profile,
      succeeded: 0,
      failed: validTasks.length,
      errorCode: classified.code,
      errorMessage: classified.detail,
      runtimeStatus: nextStatus,
      shouldSyncMenus: behavior.autoHideFailedContextMenu
    }
  }

  let updatedStatus = prevStatus
  let shouldSyncMenus = false
  if (profile.tier === 'tier1' && !isEffectiveStatusVerified(prevStatus)) {
    updatedStatus = await setProfileRuntimeStatus(profile.id, {
      status: VERIFICATION_STATUS.VERIFIED,
      verifiedConfigFingerprint: computeConfigFingerprint(profile, secret),
      lastVerifiedAt: Date.now(),
      lastErrorCode: null,
      lastErrorMessage: '',
      lastErrorAt: null,
      consecutiveFailures: 0
    })
    shouldSyncMenus = true
  }

  return {
    success: true,
    profile,
    succeeded,
    failed: validTasks.length - succeeded,
    schemeUris,
    panelSyncCapable: Boolean(profile.panelSyncCapable && profile.showInPanel),
    runtimeStatus: updatedStatus,
    shouldSyncMenus
  }
}

export async function pollExternalDownloaderTasks(requestedProfileIds = null) {
  const { enabled, profiles, behavior, secretsMap, statusMap } = await getExternalDownloaderSnapshot()
  if (!enabled || !behavior.showExternalInList) {
    return { success: true, tasks: [], statusMap, statusChanged: false }
  }

  const filterSet = Array.isArray(requestedProfileIds) && requestedProfileIds.length
    ? new Set(requestedProfileIds)
    : null

  const targets = profiles.filter((profile) => {
    if (!profile.enabled || !profile.panelSyncCapable || !profile.showInPanel) {
      return false
    }
    if (filterSet && !filterSet.has(profile.id)) {
      return false
    }
    const status = statusMap[profile.id]
    // 仅轮询已验证通过的目标（待验证或已撤销权限的直接展示引导态，不盲目发请求）
    return Boolean(status && status.status === VERIFICATION_STATUS.VERIFIED)
  })

  let statusChanged = false
  const nextStatusMap = { ...statusMap }
  const allTasks = []

  await Promise.all(targets.map(async (profile) => {
    const perm = await ensureProfileOriginPermission(profile, { interactive: false })
    if (!perm.ok) {
      nextStatusMap[profile.id] = await setProfileRuntimeStatus(profile.id, {
        status: VERIFICATION_STATUS.PERMISSION_REVOKED,
        lastErrorCode: ERROR_CODES.PERMISSION_REVOKED,
        lastErrorMessage: perm.origin || profile.endpoint || '',
        lastErrorAt: Date.now()
      })
      statusChanged = true
      return
    }

    try {
      const items = await listTasksForTarget(profile, secretsMap[profile.id] || null)
      allTasks.push(...items)
    } catch (error) {
      const classified = classifyExternalError(error, error && error.httpStatus, error && error.message)
      const prev = statusMap[profile.id]
      nextStatusMap[profile.id] = await setProfileRuntimeStatus(profile.id, {
        status: classified.status,
        lastErrorCode: classified.code,
        lastErrorMessage: classified.detail,
        lastErrorAt: Date.now(),
        consecutiveFailures: (prev ? prev.consecutiveFailures : 0) + 1
      })
      statusChanged = true
    }
  }))

  return {
    success: true,
    tasks: allTasks,
    statusMap: nextStatusMap,
    statusChanged
  }
}

export async function controlExternalDownloaderTask(profileId, rawId, action) {
  const { profiles, secretsMap, statusMap } = await getExternalDownloaderSnapshot()
  const profile = profiles.find(p => p.id === profileId)
  if (!profile) {
    return { success: false, errorCode: ERROR_CODES.INVALID_CONFIG, errorMessage: 'Profile not found' }
  }
  const perm = await ensureProfileOriginPermission(profile, { interactive: false })
  if (!perm.ok) {
    const nextStatus = await setProfileRuntimeStatus(profile.id, {
      status: VERIFICATION_STATUS.PERMISSION_REVOKED,
      lastErrorCode: ERROR_CODES.PERMISSION_REVOKED,
      lastErrorMessage: perm.origin || profile.endpoint || '',
      lastErrorAt: Date.now()
    })
    return {
      success: false,
      errorCode: ERROR_CODES.PERMISSION_REVOKED,
      runtimeStatus: nextStatus,
      shouldSyncMenus: true
    }
  }

  try {
    await controlTaskForTarget(profile, secretsMap[profile.id] || null, rawId, action)
    return { success: true }
  } catch (error) {
    const classified = classifyExternalError(error, error && error.httpStatus, error && error.message)
    const prev = statusMap[profile.id]
    const nextStatus = await setProfileRuntimeStatus(profile.id, {
      status: classified.status,
      lastErrorCode: classified.code,
      lastErrorMessage: classified.detail,
      lastErrorAt: Date.now(),
      consecutiveFailures: (prev ? prev.consecutiveFailures : 0) + 1
    })
    return {
      success: false,
      errorCode: classified.code,
      errorMessage: classified.detail,
      runtimeStatus: nextStatus,
      shouldSyncMenus: true
    }
  }
}

export async function markRevokedOriginsOffline(revokedOrigins) {
  if (!Array.isArray(revokedOrigins) || !revokedOrigins.length) {
    return false
  }
  const normalizedRevoked = new Set(
    revokedOrigins.map((item) => toOriginPattern(String(item || '').replace(/\/\*$/, '/')) || String(item || ''))
  )
  const hasWildcard = revokedOrigins.some((item) => /^https?:\/\/\*\/\*$/i.test(String(item || '')))
  const { profiles, statusMap } = await getExternalDownloaderSnapshot()
  let affected = false

  for (const profile of profiles) {
    if (profile.tier !== 'tier1') {
      continue
    }
    const origin = toOriginPattern(profile.endpoint)
    if (!origin) {
      continue
    }
    const matchedRevoked = normalizedRevoked.has(origin) || (
      hasWildcard && statusMap[profile.id] && statusMap[profile.id].status === VERIFICATION_STATUS.VERIFIED
    )
    if (matchedRevoked && !(await hasOriginPermission(origin))) {
      await setProfileRuntimeStatus(profile.id, {
        status: VERIFICATION_STATUS.PERMISSION_REVOKED,
        lastErrorCode: ERROR_CODES.PERMISSION_REVOKED,
        lastErrorMessage: origin,
        lastErrorAt: Date.now()
      })
      affected = true
    }
  }

  return affected
}

export function buildContextMenuTask(url, referrer = '') {
  return {
    url: String(url || '').trim(),
    filename: extractFilenameFromUrl(url),
    referrer: String(referrer || '').trim()
  }
}
