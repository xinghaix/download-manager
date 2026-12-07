import storage from '../storage.js'
import { computeConfigFingerprint } from './presets.js'

export const EXTERNAL_RUNTIME_STATUS_KEY = 'external_downloader_runtime_status'

export const VERIFICATION_STATUS = {
  UNVERIFIED: 'unverified',
  VERIFIED: 'verified',
  VERIFIED_MANUAL: 'verified_manual',
  STALE_OFFLINE: 'stale_offline',
  PERMISSION_REVOKED: 'permission_revoked'
}

export const ERROR_CODES = {
  CONNECTION_REFUSED: 'CONNECTION_REFUSED',
  TIMEOUT: 'TIMEOUT',
  AUTH_FAILED: 'AUTH_FAILED',
  PROTOCOL_MISMATCH: 'PROTOCOL_MISMATCH',
  PERMISSION_REVOKED: 'PERMISSION_REVOKED',
  INVALID_CONFIG: 'INVALID_CONFIG',
  REQUEST_FAILED: 'REQUEST_FAILED'
}

export function createDefaultRuntimeStatus() {
  return {
    status: VERIFICATION_STATUS.UNVERIFIED,
    verifiedConfigFingerprint: null,
    lastVerifiedAt: null,
    serverVersion: '',
    latencyMs: null,
    lastErrorCode: null,
    lastErrorMessage: '',
    lastErrorAt: null,
    consecutiveFailures: 0
  }
}

export async function getRuntimeStatusMap() {
  const raw = await storage.getLocalOnly(EXTERNAL_RUNTIME_STATUS_KEY)
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const result = {}
  Object.entries(raw).forEach(([profileId, entry]) => {
    if (profileId && entry && typeof entry === 'object') {
      result[profileId] = {
        ...createDefaultRuntimeStatus(),
        ...entry
      }
    }
  })
  return result
}

export async function setProfileRuntimeStatus(profileId, patch) {
  if (!profileId) {
    return createDefaultRuntimeStatus()
  }
  const map = await getRuntimeStatusMap()
  const next = {
    ...createDefaultRuntimeStatus(),
    ...(map[profileId] || {}),
    ...(patch || {})
  }
  map[profileId] = next
  await storage.setLocalOnly(EXTERNAL_RUNTIME_STATUS_KEY, map)
  return next
}

export async function deleteProfileRuntimeStatus(profileId) {
  if (!profileId) {
    return
  }
  const map = await getRuntimeStatusMap()
  if (Object.prototype.hasOwnProperty.call(map, profileId)) {
    delete map[profileId]
    await storage.setLocalOnly(EXTERNAL_RUNTIME_STATUS_KEY, map)
  }
}

export function resolveEffectiveRuntimeStatus(profile, statusEntry, secret = null) {
  const base = {
    ...createDefaultRuntimeStatus(),
    ...(statusEntry && typeof statusEntry === 'object' ? statusEntry : {})
  }
  if (!profile) {
    return base
  }
  if (
    (base.status === VERIFICATION_STATUS.VERIFIED || base.status === VERIFICATION_STATUS.VERIFIED_MANUAL) &&
    base.verifiedConfigFingerprint
  ) {
    const currentFingerprint = computeConfigFingerprint(profile, secret)
    if (currentFingerprint !== base.verifiedConfigFingerprint) {
      return {
        ...base,
        status: VERIFICATION_STATUS.UNVERIFIED,
        verifiedConfigFingerprint: null
      }
    }
  }
  return base
}

export function isEffectiveStatusVerified(statusEntry) {
  if (!statusEntry) {
    return false
  }
  return (
    statusEntry.status === VERIFICATION_STATUS.VERIFIED ||
    statusEntry.status === VERIFICATION_STATUS.VERIFIED_MANUAL
  )
}

export function classifyExternalError(error, httpStatus = null, detail = '') {
  if (error && error.code && Object.values(ERROR_CODES).includes(error.code)) {
    return {
      code: error.code,
      status: error.code === ERROR_CODES.PERMISSION_REVOKED
        ? VERIFICATION_STATUS.PERMISSION_REVOKED
        : VERIFICATION_STATUS.STALE_OFFLINE,
      detail: error.message || detail || ''
    }
  }

  if (error && error.name === 'AbortError') {
    return {
      code: ERROR_CODES.TIMEOUT,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: detail || 'Request timed out'
    }
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      code: ERROR_CODES.AUTH_FAILED,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: detail || `HTTP ${httpStatus}`
    }
  }

  if (httpStatus === 400 && /unauthorized|forbidden|invalid token|invalid secret/i.test(String(detail || ''))) {
    return {
      code: ERROR_CODES.AUTH_FAILED,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: detail || `HTTP ${httpStatus}`
    }
  }

  if (httpStatus === 404 || httpStatus === 405 || httpStatus === 400 || httpStatus === 415) {
    return {
      code: ERROR_CODES.PROTOCOL_MISMATCH,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: detail || `HTTP ${httpStatus}`
    }
  }

  const causeText = error && error.cause
    ? `${error.cause.code || ''} ${error.cause.message || ''}`.trim()
    : ''
  const msg = String((error && error.message) || detail || '')
  const combinedMsg = causeText ? `${msg} (${causeText})` : msg
  if (/unauthorized|auth|forbidden|token|secret|login failed|401|403/i.test(combinedMsg)) {
    return {
      code: ERROR_CODES.AUTH_FAILED,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: msg
    }
  }

  if (/failed to fetch|fetch failed|networkerror|err_connection|econnrefused|enotfound|ehostunreach|load failed/i.test(combinedMsg)) {
    return {
      code: ERROR_CODES.CONNECTION_REFUSED,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: msg
    }
  }

  if (/json|unexpected token|protocol|invalid response|404/i.test(msg)) {
    return {
      code: ERROR_CODES.PROTOCOL_MISMATCH,
      status: VERIFICATION_STATUS.STALE_OFFLINE,
      detail: msg
    }
  }

  return {
    code: ERROR_CODES.REQUEST_FAILED,
    status: VERIFICATION_STATUS.STALE_OFFLINE,
    detail: msg || (httpStatus ? `HTTP ${httpStatus}` : 'Unknown error')
  }
}
