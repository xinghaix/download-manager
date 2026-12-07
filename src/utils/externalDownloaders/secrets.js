import storage from '../storage.js'

export const EXTERNAL_SECRETS_STORAGE_KEY = 'external_downloader_secrets'

export function normalizeSecret(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    token: typeof src.token === 'string' ? src.token.trim() : '',
    username: typeof src.username === 'string' ? src.username.trim() : '',
    password: typeof src.password === 'string' ? src.password : '',
    customHeaders: typeof src.customHeaders === 'string' ? src.customHeaders.trim() : ''
  }
}

export function hasExternalSecret(secret) {
  if (!secret || typeof secret !== 'object') {
    return false
  }
  return Boolean(secret.token || secret.password || secret.customHeaders)
}

export async function getExternalSecretsMap() {
  const raw = await storage.getLocalOnly(EXTERNAL_SECRETS_STORAGE_KEY)
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const result = {}
  Object.entries(raw).forEach(([profileId, entry]) => {
    if (profileId && entry && typeof entry === 'object') {
      result[profileId] = normalizeSecret(entry)
    }
  })
  return result
}

export async function getExternalSecret(profileId) {
  if (!profileId) {
    return normalizeSecret(null)
  }
  const map = await getExternalSecretsMap()
  return map[profileId] ? normalizeSecret(map[profileId]) : normalizeSecret(null)
}

export async function setExternalSecret(profileId, secret) {
  if (!profileId) {
    return
  }
  const map = await getExternalSecretsMap()
  const normalized = normalizeSecret(secret)
  if (hasExternalSecret(normalized) || normalized.username) {
    map[profileId] = normalized
  } else {
    delete map[profileId]
  }
  await storage.setLocalOnly(EXTERNAL_SECRETS_STORAGE_KEY, map)
}

export async function deleteExternalSecret(profileId) {
  if (!profileId) {
    return
  }
  const map = await getExternalSecretsMap()
  if (Object.prototype.hasOwnProperty.call(map, profileId)) {
    delete map[profileId]
    await storage.setLocalOnly(EXTERNAL_SECRETS_STORAGE_KEY, map)
  }
}
