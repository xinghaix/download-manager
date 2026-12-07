/* eslint-disable no-undef */
import { toOriginPattern } from './presets.js'

function hasPermissionsApi() {
  return typeof chrome !== 'undefined' && Boolean(chrome.permissions)
}

export async function hasOriginPermission(originPattern) {
  if (!originPattern) {
    return false
  }
  if (!hasPermissionsApi() || !chrome.permissions.contains) {
    return true
  }
  return new Promise((resolve) => {
    chrome.permissions.contains({ origins: [originPattern] }, (granted) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(false)
        return
      }
      resolve(Boolean(granted))
    })
  })
}

export async function requestOriginPermission(originPattern) {
  if (!originPattern) {
    return false
  }
  if (!hasPermissionsApi() || !chrome.permissions.request) {
    return true
  }
  return new Promise((resolve) => {
    chrome.permissions.request({ origins: [originPattern] }, (granted) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(false)
        return
      }
      resolve(Boolean(granted))
    })
  })
}

export async function removeOriginPermission(originPattern) {
  if (!originPattern || !hasPermissionsApi() || !chrome.permissions.remove) {
    return false
  }
  return new Promise((resolve) => {
    chrome.permissions.remove({ origins: [originPattern] }, (removed) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(false)
        return
      }
      resolve(Boolean(removed))
    })
  })
}

export async function getGrantedOriginPermissions() {
  if (!hasPermissionsApi() || !chrome.permissions.getAll) {
    return []
  }
  return new Promise((resolve) => {
    chrome.permissions.getAll((permissions) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve([])
        return
      }
      const origins = Array.isArray(permissions && permissions.origins)
        ? permissions.origins.filter((origin) => typeof origin === 'string' && /^https?:\/\//i.test(origin))
        : []
      resolve([...new Set(origins)])
    })
  })
}

export async function ensureProfileOriginPermission(profile, { interactive = false } = {}) {
  if (!profile || profile.tier === 'tier2') {
    return { ok: true, origin: null }
  }
  const origin = toOriginPattern(profile.endpoint)
  if (!origin) {
    return { ok: false, origin: null, code: 'INVALID_CONFIG' }
  }
  if (await hasOriginPermission(origin)) {
    return { ok: true, origin }
  }
  if (!interactive) {
    return { ok: false, origin, code: 'PERMISSION_REVOKED' }
  }
  const granted = await requestOriginPermission(origin)
  return { ok: granted, origin, code: granted ? null : 'PERMISSION_REVOKED' }
}
