import storage from '../storage.js'
import {
  extractFilenameFromUrl,
  getExternalPreset,
  interpolateTemplate,
  isForwardableUrl,
  toBase64Utf8
} from './presets.js'
import { classifyExternalError, ERROR_CODES } from './health.js'

const DEFAULT_TIMEOUT_MS = 5000
const SEND_TIMEOUT_MS = 8000
const ARIA2_TASK_TIMESTAMPS_KEY = 'external_downloader_task_timestamps'
const ARIA2_TASK_TIMESTAMPS_MAX = 300
const SYNOLOGY_MAX_COMPLETED_TASKS = 50

// 轻量进程内缓存（Service Worker 存活期复用 Transmission Session-Id 与 Synology SID）
const transmissionSessionCache = new Map()
const synologySidCache = new Map()

// Aria2 / Motrix 无原生任务时间戳，缓存扩展发送或运行期观测到的任务时间以支持“全部”页准确混排
let aria2TaskTimestampsCache = null
let aria2TaskTimestampsLoadPromise = null
const aria2PolledProfiles = new Set()
const aria2KnownStoppedGids = new Map()
const aria2KnownLiveGids = new Map()

function createAdapterError(code, message, httpStatus = null) {
  const err = new Error(message || code)
  err.code = code
  if (httpStatus !== null) {
    err.httpStatus = httpStatus
  }
  return err
}

function stripTrailingSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

function buildBasicAuthHeader(username, password) {
  if (!username && !password) {
    return null
  }
  return `Basic ${toBase64Utf8(`${username || ''}:${password || ''}`)}`
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

function hasBinaryControlChars(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 0xFFFD
    ) {
      return true
    }
  }
  return false
}

function sanitizeErrorDetail(text, fallback = '') {
  if (!text || typeof text !== 'string') {
    return fallback
  }
  if (hasBinaryControlChars(text)) {
    return fallback
  }
  const compact = text.replace(/\s+/g, ' ').trim()
  if (!compact) {
    return fallback
  }
  return compact.length > 160 ? `${compact.slice(0, 157)}...` : compact
}

async function parseJsonOrThrow(response) {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch (error) {
    throw createAdapterError(
      ERROR_CODES.PROTOCOL_MISMATCH,
      `Expected JSON response (HTTP ${response.status})`,
      response.status
    )
  }
}

function parseCustomHeaders(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return {}
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const headers = {}
    Object.entries(parsed).forEach(([k, v]) => {
      if (typeof k === 'string' && k.trim() && v !== null && typeof v !== 'undefined') {
        headers[k.trim()] = String(v)
      }
    })
    return headers
  } catch (error) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Custom headers must be valid JSON object')
  }
}

function buildTaskContext(task = {}) {
  const url = String(task.url || '').trim()
  const filename = String(task.filename || task.basename || extractFilenameFromUrl(url) || '').trim()
  const referrer = String(task.referrer || '').trim()
  const userAgent = String(
    task.userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).trim()
  return { url, filename, referrer, userAgent }
}

function inferExtFromName(name) {
  if (!name || typeof name !== 'string') {
    return 'FILE'
  }
  const clean = name.split('?')[0].split('#')[0]
  const dot = clean.lastIndexOf('.')
  if (dot > 0 && dot < clean.length - 1) {
    return clean.slice(dot + 1).slice(0, 5).toUpperCase()
  }
  return 'FILE'
}

function basenameFromPath(pathStr, fallback = '') {
  if (!pathStr || typeof pathStr !== 'string') {
    return fallback
  }
  const idx = Math.max(pathStr.lastIndexOf('/'), pathStr.lastIndexOf('\\'))
  const base = idx >= 0 ? pathStr.slice(idx + 1) : pathStr
  return base || fallback
}

function parseTimestampMs(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }
  return 0
}

function parseUnixSecondsMs(value) {
  const sec = Number(value)
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0
}

function getExternalTaskRank(task) {
  if (!task) {
    return 0
  }
  if (task.state === 'active') return 3
  if (task.state === 'paused') return 2
  return 1
}

function sortExternalTasks(tasks) {
  return [...tasks].sort((a, b) => {
    const rankDiff = getExternalTaskRank(b) - getExternalTaskRank(a)
    if (rankDiff !== 0) {
      return rankDiff
    }
    const timeA = typeof a.startTime === 'number' && Number.isFinite(a.startTime) ? a.startTime : 0
    const timeB = typeof b.startTime === 'number' && Number.isFinite(b.startTime) ? b.startTime : 0
    if (timeB !== timeA) {
      return timeB - timeA
    }
    const orderA = typeof a.serverOrder === 'number' && Number.isFinite(a.serverOrder)
      ? a.serverOrder
      : Number.MAX_SAFE_INTEGER
    const orderB = typeof b.serverOrder === 'number' && Number.isFinite(b.serverOrder)
      ? b.serverOrder
      : Number.MAX_SAFE_INTEGER
    return orderA - orderB
  })
}

function getAria2TimestampKey(profileId, gid) {
  return `${profileId}:${gid}`
}

async function ensureAria2TaskTimestampsLoaded() {
  if (aria2TaskTimestampsCache) {
    return aria2TaskTimestampsCache
  }
  if (!aria2TaskTimestampsLoadPromise) {
    aria2TaskTimestampsLoadPromise = storage.getLocalOnly(ARIA2_TASK_TIMESTAMPS_KEY)
      .then((raw) => {
        const cleaned = {}
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          Object.entries(raw).forEach(([key, ts]) => {
            const num = Number(ts)
            if (key && Number.isFinite(num) && num > 0) {
              cleaned[key] = num
            }
          })
        }
        aria2TaskTimestampsCache = cleaned
        return cleaned
      })
      .catch(() => {
        aria2TaskTimestampsCache = {}
        return aria2TaskTimestampsCache
      })
      .finally(() => {
        aria2TaskTimestampsLoadPromise = null
      })
  }
  return aria2TaskTimestampsLoadPromise
}

function pruneAria2TaskTimestamps(cache) {
  const entries = Object.entries(cache)
  if (entries.length <= ARIA2_TASK_TIMESTAMPS_MAX) {
    return cache
  }
  entries.sort((a, b) => b[1] - a[1])
  const trimmed = {}
  for (let i = 0; i < ARIA2_TASK_TIMESTAMPS_MAX; i++) {
    trimmed[entries[i][0]] = entries[i][1]
  }
  return trimmed
}

async function persistAria2TaskTimestamps() {
  if (!aria2TaskTimestampsCache) {
    return
  }
  aria2TaskTimestampsCache = pruneAria2TaskTimestamps(aria2TaskTimestampsCache)
  await storage.setLocalOnly(ARIA2_TASK_TIMESTAMPS_KEY, aria2TaskTimestampsCache).catch(() => {})
}

async function recordAria2TaskTimestamp(profileId, gid, timestampMs) {
  if (!profileId || !gid || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return
  }
  const cache = await ensureAria2TaskTimestampsLoaded()
  const key = getAria2TimestampKey(profileId, gid)
  if (cache[key] === timestampMs) {
    return
  }
  cache[key] = timestampMs
  await persistAria2TaskTimestamps()
}

async function removeAria2TaskTimestamp(profileId, gid) {
  if (!profileId || !gid) {
    return
  }
  const cache = await ensureAria2TaskTimestampsLoaded()
  const key = getAria2TimestampKey(profileId, gid)
  if (Object.prototype.hasOwnProperty.call(cache, key)) {
    delete cache[key]
    await persistAria2TaskTimestamps()
  }
}

// ========================== Aria2 / Motrix ==========================
async function aria2RpcCall(profile, secret, method, params = [], timeoutMs = DEFAULT_TIMEOUT_MS) {
  const endpoint = String(profile.endpoint || '').trim()
  if (!endpoint) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
  }
  const finalParams = [...params]
  if (secret && secret.token && method !== 'system.multicall') {
    finalParams.unshift(`token:${secret.token}`)
  }
  const payload = {
    jsonrpc: '2.0',
    id: `dm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    params: finalParams
  }

  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, timeoutMs)

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    try {
      const errJson = JSON.parse(errText)
      if (errJson && errJson.error && errJson.error.message) {
        const msg = String(errJson.error.message)
        const isAuth = /unauthorized/i.test(msg)
        throw createAdapterError(
          isAuth ? ERROR_CODES.AUTH_FAILED : ERROR_CODES.REQUEST_FAILED,
          msg,
          response.status
        )
      }
    } catch (parseErr) {
      if (parseErr && parseErr.code) {
        throw parseErr
      }
    }
    const cleanDetail = sanitizeErrorDetail(errText, `HTTP ${response.status}`)
    const classified = classifyExternalError(null, response.status, cleanDetail)
    throw createAdapterError(classified.code, classified.detail || `HTTP ${response.status}`, response.status)
  }

  const data = await parseJsonOrThrow(response)
  if (data && data.error) {
    const msg = data.error.message || 'Aria2 RPC error'
    const isAuth = /unauthorized/i.test(msg)
    throw createAdapterError(
      isAuth ? ERROR_CODES.AUTH_FAILED : ERROR_CODES.REQUEST_FAILED,
      msg
    )
  }
  if (!data || !Object.prototype.hasOwnProperty.call(data, 'result')) {
    throw createAdapterError(ERROR_CODES.PROTOCOL_MISMATCH, 'Missing JSON-RPC result field')
  }
  return data.result
}

function normalizeAria2Task(profileId, item, startTime = 0, serverOrder = 0) {
  if (!item || !item.gid) {
    return null
  }
  const firstFile = Array.isArray(item.files) && item.files[0] ? item.files[0] : null
  const firstUri = firstFile && Array.isArray(firstFile.uris) && firstFile.uris[0]
    ? firstFile.uris[0].uri
    : ''
  const savePath = (firstFile && firstFile.path) || item.dir || ''
  const btName = item.bittorrent && item.bittorrent.info && item.bittorrent.info.name
  const basename = btName || basenameFromPath(savePath, extractFilenameFromUrl(firstUri) || item.gid)
  const totalBytes = Number(item.totalLength) || 0
  const bytesReceived = Number(item.completedLength) || 0
  const speedBytesPerSecond = Number(item.downloadSpeed) || 0

  let state = 'complete'
  if (item.status === 'active' || item.status === 'waiting') {
    state = 'active'
  } else if (item.status === 'paused') {
    state = 'paused'
  } else if (item.status === 'error' || item.status === 'removed') {
    state = 'error'
  }

  return {
    id: `ext:${profileId}:${item.gid}`,
    __kind: 'external',
    rawId: String(item.gid),
    profileId,
    basename,
    ext: inferExtFromName(basename),
    url: firstUri || '',
    savePath: savePath || item.dir || '',
    bytesReceived,
    totalBytes,
    speedBytesPerSecond,
    state,
    error: item.errorMessage || null,
    startTime,
    serverOrder,
    searchKey: basename.toLowerCase()
  }
}

// ========================== Gopeed ==========================
async function gopeedFetch(profile, secret, path, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const base = stripTrailingSlash(profile.endpoint)
  if (!base) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
  }
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  }
  if (secret && secret.token) {
    headers['X-Api-Token'] = secret.token
  }
  const response = await fetchWithTimeout(`${base}${path}`, {
    ...options,
    headers
  }, timeoutMs)

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    let cleanDetail = ''
    try {
      const errJson = JSON.parse(errText)
      if (errJson && typeof errJson.msg === 'string' && errJson.msg.trim()) {
        cleanDetail = errJson.msg.trim()
      }
    } catch (e) {
      // 非 JSON 响应，按纯文本清洗
    }
    if (!cleanDetail) {
      cleanDetail = sanitizeErrorDetail(errText, `HTTP ${response.status}`)
    }
    const classified = classifyExternalError(null, response.status, cleanDetail)
    throw createAdapterError(classified.code, classified.detail || `HTTP ${response.status}`, response.status)
  }

  const data = await parseJsonOrThrow(response)
  if (typeof data.code === 'number' && data.code !== 0) {
    const msg = data.msg || `Gopeed error code ${data.code}`
    const isAuth = /unauth|token|forbidden/i.test(msg) || data.code === 401
    throw createAdapterError(isAuth ? ERROR_CODES.AUTH_FAILED : ERROR_CODES.REQUEST_FAILED, msg)
  }
  return data
}

function normalizeGopeedTask(profileId, item, serverOrder = 0) {
  if (!item || !item.id) {
    return null
  }
  const meta = item.meta || {}
  const opts = meta.opts || meta.opt || {}
  const req = meta.req || {}
  const progress = item.progress || {}
  const name = item.name || opts.name || (meta.res && meta.res.name) || extractFilenameFromUrl(req.url) || item.id
  const dir = opts.path || ''
  const savePath = dir ? `${dir.replace(/[/\\]+$/, '')}/${name}` : name

  let state = 'active'
  if (item.status === 'done') {
    state = 'complete'
  } else if (item.status === 'pause') {
    state = 'paused'
  } else if (item.status === 'error') {
    state = 'error'
  }

  return {
    id: `ext:${profileId}:${item.id}`,
    __kind: 'external',
    rawId: String(item.id),
    profileId,
    basename: name,
    ext: inferExtFromName(name),
    url: req.url || '',
    savePath,
    bytesReceived: Number(progress.downloaded) || 0,
    totalBytes: Number((meta.res && meta.res.size) || 0),
    speedBytesPerSecond: Number(progress.speed) || 0,
    state,
    error: state === 'error' ? 'Gopeed download error' : null,
    startTime: parseTimestampMs(item.createdAt),
    serverOrder,
    searchKey: String(name).toLowerCase()
  }
}

// ========================== Synology Download Station ==========================
async function synologyLogin(profile, secret, forceRefresh = false) {
  const base = stripTrailingSlash(profile.endpoint)
  if (!base) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
  }
  const cacheKey = `${profile.id}:${base}:${secret?.username || ''}`
  if (!forceRefresh && synologySidCache.has(cacheKey)) {
    return synologySidCache.get(cacheKey)
  }

  const params = new URLSearchParams({
    api: 'SYNO.API.Auth',
    version: '3',
    method: 'login',
    account: (secret && secret.username) || '',
    passwd: (secret && secret.password) || '',
    session: 'DownloadStation',
    format: 'sid'
  })

  const response = await fetchWithTimeout(`${base}/webapi/auth.cgi?${params.toString()}`, {
    method: 'GET'
  }, DEFAULT_TIMEOUT_MS)

  if (!response.ok) {
    const classified = classifyExternalError(null, response.status)
    throw createAdapterError(classified.code, `Synology HTTP ${response.status}`, response.status)
  }

  const data = await parseJsonOrThrow(response)
  if (!data || !data.success || !data.data || !data.data.sid) {
    const code = data && data.error && data.error.code
    const isAuth = code === 400 || code === 401 || code === 402 || code === 403 || code === 404
    throw createAdapterError(
      isAuth ? ERROR_CODES.AUTH_FAILED : ERROR_CODES.REQUEST_FAILED,
      `Synology login failed${code ? ` (code ${code})` : ''}`
    )
  }

  synologySidCache.set(cacheKey, data.data.sid)
  return data.data.sid
}

async function synologyTaskApi(profile, secret, method, extraParams = {}, retryOnAuth = true) {
  const base = stripTrailingSlash(profile.endpoint)
  const sid = await synologyLogin(profile, secret, false)
  const body = new URLSearchParams({
    api: 'SYNO.DownloadStation.Task',
    version: '1',
    method,
    _sid: sid,
    ...extraParams
  })

  const response = await fetchWithTimeout(`${base}/webapi/DownloadStation/task.cgi`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  }, SEND_TIMEOUT_MS)

  if (!response.ok) {
    const classified = classifyExternalError(null, response.status)
    throw createAdapterError(classified.code, `Synology HTTP ${response.status}`, response.status)
  }

  const data = await parseJsonOrThrow(response)
  if (!data.success) {
    const errCode = data.error && data.error.code
    if (retryOnAuth && (errCode === 105 || errCode === 106 || errCode === 107 || errCode === 119)) {
      synologySidCache.delete(`${profile.id}:${base}:${secret?.username || ''}`)
      return synologyTaskApi(profile, secret, method, extraParams, false)
    }
    throw createAdapterError(
      errCode === 105 || errCode === 106 ? ERROR_CODES.AUTH_FAILED : ERROR_CODES.REQUEST_FAILED,
      `Synology API error${errCode ? ` (${errCode})` : ''}`
    )
  }
  return data.data
}

function normalizeSynologyTask(profileId, item, serverOrder = 0) {
  if (!item || !item.id) {
    return null
  }
  const detail = (item.additional && item.additional.detail) || {}
  const transfer = (item.additional && item.additional.transfer) || {}
  const name = item.title || item.id
  const dest = detail.destination || ''
  const savePath = dest ? `${dest.replace(/\/+$/, '')}/${name}` : name

  let state = 'active'
  if (item.status === 'finished' || item.status === 'seeding') {
    state = 'complete'
  } else if (item.status === 'paused') {
    state = 'paused'
  } else if (item.status === 'error') {
    state = 'error'
  }

  return {
    id: `ext:${profileId}:${item.id}`,
    __kind: 'external',
    rawId: String(item.id),
    profileId,
    basename: name,
    ext: inferExtFromName(name),
    url: detail.uri || '',
    savePath,
    bytesReceived: Number(transfer.size_downloaded) || 0,
    totalBytes: Number(item.size) || 0,
    speedBytesPerSecond: Number(transfer.speed_download) || 0,
    state,
    error: state === 'error' ? (item.status_extra && item.status_extra.error_detail) || 'Error' : null,
    startTime: parseUnixSecondsMs(detail.create_time),
    serverOrder,
    searchKey: String(name).toLowerCase()
  }
}

// ========================== qBittorrent ==========================
async function qbitEnsureLogin(profile, secret) {
  const base = stripTrailingSlash(profile.endpoint)
  if (!secret || (!secret.username && !secret.password)) {
    return
  }
  const body = new URLSearchParams({
    username: secret.username || '',
    password: secret.password || ''
  })
  const res = await fetchWithTimeout(`${base}/api/v2/auth/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  }, DEFAULT_TIMEOUT_MS)

  if (!res.ok) {
    const classified = classifyExternalError(null, res.status)
    const hint = (res.status === 401 || res.status === 403)
      ? `qBittorrent login HTTP ${res.status} (check credentials or WebUI CSRF protection)`
      : `qBittorrent login HTTP ${res.status}`
    throw createAdapterError(classified.code, hint, res.status)
  }
  const text = (await res.text()).trim()
  if (text && !/^ok\.?$/i.test(text)) {
    throw createAdapterError(ERROR_CODES.AUTH_FAILED, `qBittorrent login failed: ${text}`)
  }
}

async function qbitFetch(profile, secret, path, options = {}, retryOn403 = true) {
  const base = stripTrailingSlash(profile.endpoint)
  if (!base) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
  }
  const res = await fetchWithTimeout(`${base}${path}`, {
    credentials: 'include',
    ...options
  }, SEND_TIMEOUT_MS)

  if ((res.status === 401 || res.status === 403) && retryOn403 && secret && (secret.username || secret.password)) {
    await qbitEnsureLogin(profile, secret)
    return qbitFetch(profile, secret, path, options, false)
  }

  if (!res.ok) {
    const classified = classifyExternalError(null, res.status)
    throw createAdapterError(classified.code, `qBittorrent HTTP ${res.status}`, res.status)
  }
  return res
}

function normalizeQbitTask(profileId, item, serverOrder = 0) {
  if (!item || !item.hash) {
    return null
  }
  const name = item.name || item.hash
  const dir = item.save_path || ''
  const savePath = dir ? `${dir.replace(/[/\\]+$/, '')}/${name}` : name

  let state = 'active'
  if (item.progress >= 1 || /up|seeding|complete/i.test(item.state || '')) {
    state = 'complete'
  } else if (/paused|stopped/i.test(item.state || '')) {
    state = 'paused'
  } else if (/error|missing/i.test(item.state || '')) {
    state = 'error'
  }

  const rawTotal = Number(item.total_size)
  const rawSize = Number(item.size)
  const totalBytes = Number.isFinite(rawTotal) && rawTotal > 0
    ? rawTotal
    : (Number.isFinite(rawSize) && rawSize > 0 ? rawSize : 0)
  const rawCompleted = Number(item.completed || item.downloaded)
  const bytesReceived = Number.isFinite(rawCompleted) && rawCompleted > 0 ? rawCompleted : 0
  const rawSpeed = Number(item.dlspeed)
  const speedBytesPerSecond = Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 0

  return {
    id: `ext:${profileId}:${item.hash}`,
    __kind: 'external',
    rawId: String(item.hash),
    profileId,
    basename: name,
    ext: inferExtFromName(name),
    url: item.magnet_uri || '',
    savePath,
    bytesReceived,
    totalBytes,
    speedBytesPerSecond,
    state,
    error: state === 'error' ? item.state : null,
    startTime: parseUnixSecondsMs(item.added_on),
    serverOrder,
    searchKey: String(name).toLowerCase()
  }
}

// ========================== Transmission ==========================
async function transmissionRpcCall(profile, secret, method, args = {}, retryOn409 = true) {
  const endpoint = String(profile.endpoint || '').trim()
  if (!endpoint) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
  }

  const headers = { 'Content-Type': 'application/json' }
  const auth = buildBasicAuthHeader(secret && secret.username, secret && secret.password)
  if (auth) {
    headers.Authorization = auth
  }
  const cachedSession = transmissionSessionCache.get(endpoint)
  if (cachedSession) {
    headers['X-Transmission-Session-Id'] = cachedSession
  }

  const res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method, arguments: args })
  }, SEND_TIMEOUT_MS)

  if (res.status === 409 && retryOn409) {
    const nextSession = res.headers.get('X-Transmission-Session-Id')
    if (nextSession) {
      transmissionSessionCache.set(endpoint, nextSession)
      return transmissionRpcCall(profile, secret, method, args, false)
    }
  }

  if (!res.ok) {
    const classified = classifyExternalError(null, res.status)
    throw createAdapterError(classified.code, `Transmission HTTP ${res.status}`, res.status)
  }

  const data = await parseJsonOrThrow(res)
  if (!data || data.result !== 'success') {
    throw createAdapterError(ERROR_CODES.REQUEST_FAILED, (data && data.result) || 'Transmission RPC error')
  }
  return data.arguments || {}
}

function normalizeTransmissionTask(profileId, item, serverOrder = 0) {
  if (!item || typeof item.id === 'undefined') {
    return null
  }
  const name = item.name || String(item.id)
  const dir = item.downloadDir || ''
  const savePath = dir ? `${dir.replace(/\/+$/, '')}/${name}` : name
  const totalBytes = Number(item.totalSize) || 0
  const percentDone = Number(item.percentDone) || 0
  const bytesReceived = Math.round(totalBytes * percentDone)

  let state = 'active'
  if (item.errorString) {
    state = 'error'
  } else if (percentDone >= 1 || item.status === 5 || item.status === 6) {
    state = 'complete'
  } else if (item.status === 0) {
    state = 'paused'
  }

  return {
    id: `ext:${profileId}:${item.id}`,
    __kind: 'external',
    rawId: String(item.id),
    profileId,
    basename: name,
    ext: inferExtFromName(name),
    url: '',
    savePath,
    bytesReceived,
    totalBytes,
    speedBytesPerSecond: Number(item.rateDownload) || 0,
    state,
    error: item.errorString || null,
    startTime: parseUnixSecondsMs(item.addedDate),
    serverOrder,
    searchKey: String(name).toLowerCase()
  }
}

// ========================== Public Unified API ==========================

export async function verifyTarget(profile, secret = null) {
  const preset = getExternalPreset(profile && profile.preset)
  const startedAt = Date.now()

  if (preset.tier === 'tier2') {
    const sample = {
      url: 'https://example.com/download-manager-test.zip',
      filename: 'download-manager-test.zip',
      referrer: 'https://example.com/'
    }
    const schemeUri = interpolateTemplate(profile.schemeTemplate || preset.defaultScheme, sample)
    return {
      ok: true,
      requiresManualConfirm: true,
      schemeUri,
      serverVersion: preset.protocolLabel,
      latencyMs: 0
    }
  }

  const presetId = preset.id
  if (presetId === 'aria2' || presetId === 'motrix') {
    const result = await aria2RpcCall(profile, secret, 'aria2.getVersion', [], DEFAULT_TIMEOUT_MS)
    const ver = (result && result.version) ? `aria2 ${result.version}` : preset.name
    return {
      ok: true,
      serverVersion: presetId === 'motrix' ? `Motrix / ${ver}` : ver,
      latencyMs: Math.max(1, Date.now() - startedAt)
    }
  }

  if (presetId === 'gopeed') {
    try {
      const info = await gopeedFetch(profile, secret, '/api/v1/info', { method: 'GET' }, DEFAULT_TIMEOUT_MS)
      const version = info && info.data && info.data.version ? `Gopeed ${info.data.version}` : 'Gopeed API'
      return { ok: true, serverVersion: version, latencyMs: Math.max(1, Date.now() - startedAt) }
    } catch (error) {
      if (error && error.code === ERROR_CODES.PROTOCOL_MISMATCH) {
        await gopeedFetch(profile, secret, '/api/v1/tasks', { method: 'GET' }, DEFAULT_TIMEOUT_MS)
        return { ok: true, serverVersion: 'Gopeed API', latencyMs: Math.max(1, Date.now() - startedAt) }
      }
      throw error
    }
  }

  if (presetId === 'synology') {
    await synologyLogin(profile, secret, true)
    return { ok: true, serverVersion: 'Download Station', latencyMs: Math.max(1, Date.now() - startedAt) }
  }

  if (presetId === 'qbittorrent') {
    await qbitEnsureLogin(profile, secret)
    const res = await qbitFetch(profile, secret, '/api/v2/app/version', { method: 'GET' })
    const ver = (await res.text()).trim()
    return {
      ok: true,
      serverVersion: ver ? `qBittorrent ${ver}` : 'qBittorrent',
      latencyMs: Math.max(1, Date.now() - startedAt)
    }
  }

  if (presetId === 'transmission') {
    const info = await transmissionRpcCall(profile, secret, 'session-get', {})
    const ver = info && info.version ? `Transmission ${info.version}` : 'Transmission'
    return { ok: true, serverVersion: ver, latencyMs: Math.max(1, Date.now() - startedAt) }
  }

  if (presetId === 'abdm') {
    const base = stripTrailingSlash(profile.endpoint)
    if (!base) {
      throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
    }
    const headers = {}
    if (secret && secret.token) {
      headers.Authorization = `Bearer ${secret.token}`
    }
    const res = await fetchWithTimeout(`${base}/ping`, { method: 'GET', headers }, DEFAULT_TIMEOUT_MS)
    if (!res.ok) {
      const classified = classifyExternalError(null, res.status)
      throw createAdapterError(classified.code, `AB DM HTTP ${res.status}`, res.status)
    }
    return { ok: true, serverVersion: 'AB Download Manager', latencyMs: Math.max(1, Date.now() - startedAt) }
  }

  if (presetId === 'jdownloader') {
    const base = stripTrailingSlash(profile.endpoint)
    if (!base) {
      throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
    }
    const res = await fetchWithTimeout(`${base}/jdcheck.js`, { method: 'GET' }, DEFAULT_TIMEOUT_MS)
    if (!res.ok) {
      const classified = classifyExternalError(null, res.status)
      throw createAdapterError(classified.code, `JDownloader HTTP ${res.status}`, res.status)
    }
    const body = await res.text()
    if (!/jdownloader/i.test(body)) {
      throw createAdapterError(ERROR_CODES.PROTOCOL_MISMATCH, 'Unexpected /jdcheck.js response')
    }
    return { ok: true, serverVersion: 'JDownloader 2', latencyMs: Math.max(1, Date.now() - startedAt) }
  }

  if (presetId === 'webhook') {
    const endpoint = String(profile.endpoint || '').trim()
    if (!endpoint) {
      throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
    }
    const headers = parseCustomHeaders(secret && secret.customHeaders)
    const res = await fetchWithTimeout(endpoint, { method: 'OPTIONS', headers }, DEFAULT_TIMEOUT_MS)
      .catch(() => fetchWithTimeout(endpoint, { method: 'HEAD', headers }, DEFAULT_TIMEOUT_MS))
    if (res.status >= 500 || res.status === 401 || res.status === 403 || res.status === 404) {
      const classified = classifyExternalError(null, res.status)
      throw createAdapterError(classified.code, `Webhook HTTP ${res.status}`, res.status)
    }
    return { ok: true, serverVersion: `HTTP ${res.status}`, latencyMs: Math.max(1, Date.now() - startedAt) }
  }

  throw createAdapterError(ERROR_CODES.INVALID_CONFIG, `Unsupported preset: ${presetId}`)
}

export async function sendTaskToTarget(profile, secret, rawTask) {
  const ctx = buildTaskContext(rawTask)
  if (!isForwardableUrl(ctx.url)) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Only http/https/ftp/magnet URLs can be forwarded')
  }

  const preset = getExternalPreset(profile && profile.preset)
  if (preset.tier === 'tier2') {
    const schemeUri = interpolateTemplate(profile.schemeTemplate || preset.defaultScheme, ctx)
    return { ok: true, mode: 'scheme', schemeUri }
  }

  const presetId = preset.id

  if (presetId === 'aria2' || presetId === 'motrix') {
    const options = {}
    if (ctx.filename) {
      options.out = ctx.filename
    }
    if (profile.saveDir) {
      options.dir = profile.saveDir
    }
    if (ctx.referrer) {
      options.referer = ctx.referrer
    }
    if (ctx.userAgent) {
      options['user-agent'] = ctx.userAgent
    }
    const gid = await aria2RpcCall(profile, secret, 'aria2.addUri', [[ctx.url], options], SEND_TIMEOUT_MS)
    const taskId = String(gid)
    await recordAria2TaskTimestamp(profile.id, taskId, Date.now())
    return { ok: true, mode: 'http', taskId }
  }

  if (presetId === 'gopeed') {
    const header = {}
    if (ctx.referrer) {
      header.Referer = ctx.referrer
    }
    if (ctx.userAgent) {
      header['User-Agent'] = ctx.userAgent
    }
    const opts = {}
    if (ctx.filename) {
      opts.name = ctx.filename
    }
    if (profile.saveDir) {
      opts.path = profile.saveDir
    }
    const body = {
      req: {
        url: ctx.url,
        ...(Object.keys(header).length ? { extra: { header } } : {})
      },
      opts
    }
    const res = await gopeedFetch(profile, secret, '/api/v1/tasks', {
      method: 'POST',
      body: JSON.stringify(body)
    }, SEND_TIMEOUT_MS)
    return { ok: true, mode: 'http', taskId: String((res && res.data) || '') }
  }

  if (presetId === 'synology') {
    const params = { uri: ctx.url }
    if (profile.saveDir) {
      params.destination = profile.saveDir
    }
    await synologyTaskApi(profile, secret, 'create', params)
    return { ok: true, mode: 'http' }
  }

  if (presetId === 'qbittorrent') {
    const form = new FormData()
    form.append('urls', ctx.url)
    if (profile.saveDir) {
      form.append('savepath', profile.saveDir)
    }
    await qbitFetch(profile, secret, '/api/v2/torrents/add', {
      method: 'POST',
      body: form
    })
    return { ok: true, mode: 'http' }
  }

  if (presetId === 'transmission') {
    const args = { filename: ctx.url }
    if (profile.saveDir) {
      args['download-dir'] = profile.saveDir
    }
    const result = await transmissionRpcCall(profile, secret, 'torrent-add', args)
    const added = result['torrent-added'] || result['torrent-duplicate']
    return { ok: true, mode: 'http', taskId: added ? String(added.id) : '' }
  }

  if (presetId === 'abdm') {
    const base = stripTrailingSlash(profile.endpoint)
    if (!base) {
      throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
    }
    const path = profile.headless ? '/start-headless-download' : '/add'
    const reqHeaders = { 'Content-Type': 'application/json' }
    if (secret && secret.token) {
      reqHeaders.Authorization = `Bearer ${secret.token}`
    }
    const dlHeaders = {}
    if (ctx.referrer) {
      dlHeaders.Referer = ctx.referrer
    }
    if (ctx.userAgent) {
      dlHeaders['User-Agent'] = ctx.userAgent
    }
    const payload = {
      downloadSource: {
        link: ctx.url,
        headers: dlHeaders,
        downloadPage: ctx.referrer || undefined
      },
      name: ctx.filename || undefined,
      folder: profile.saveDir || undefined,
      ...(profile.headless ? { startDownload: true } : {})
    }
    const res = await fetchWithTimeout(`${base}${path}`, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(payload)
    }, SEND_TIMEOUT_MS)
    if (!res.ok) {
      const classified = classifyExternalError(null, res.status)
      throw createAdapterError(classified.code, `AB DM HTTP ${res.status}`, res.status)
    }
    return { ok: true, mode: 'http' }
  }

  if (presetId === 'jdownloader') {
    const base = stripTrailingSlash(profile.endpoint)
    if (!base) {
      throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Endpoint is required')
    }
    const form = new URLSearchParams({
      urls: ctx.url,
      source: 'download-manager'
    })
    if (ctx.referrer) {
      form.set('referer', ctx.referrer)
    }
    if (profile.saveDir) {
      form.set('dir', profile.saveDir)
    }
    const res = await fetchWithTimeout(`${base}/flashgot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    }, SEND_TIMEOUT_MS)
    if (!res.ok) {
      const classified = classifyExternalError(null, res.status)
      throw createAdapterError(classified.code, `JDownloader HTTP ${res.status}`, res.status)
    }
    return { ok: true, mode: 'http' }
  }

  if (presetId === 'webhook') {
    const method = ['POST', 'PUT', 'GET'].includes(profile.webhookMethod) ? profile.webhookMethod : 'POST'
    const url = interpolateTemplate(profile.endpoint, ctx)
    const headers = parseCustomHeaders(secret && secret.customHeaders)
    const fetchOpts = { method, headers }
    if (method !== 'GET') {
      if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json'
      }
      fetchOpts.body = interpolateTemplate(profile.webhookBodyTemplate || preset.defaultBody, ctx)
    }
    const res = await fetchWithTimeout(url, fetchOpts, SEND_TIMEOUT_MS)
    if (!res.ok) {
      const classified = classifyExternalError(null, res.status)
      throw createAdapterError(classified.code, `Webhook HTTP ${res.status}`, res.status)
    }
    return { ok: true, mode: 'http' }
  }

  throw createAdapterError(ERROR_CODES.INVALID_CONFIG, `Unsupported preset: ${presetId}`)
}

export async function listTasksForTarget(profile, secret = null) {
  const preset = getExternalPreset(profile && profile.preset)
  if (!preset.panelSyncCapable) {
    return []
  }

  const presetId = preset.id
  if (presetId === 'aria2' || presetId === 'motrix') {
    const tokenPrefix = secret && secret.token ? [`token:${secret.token}`] : []
    const fields = ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'dir', 'files', 'bittorrent', 'errorMessage']
    const calls = [
      { methodName: 'aria2.tellActive', params: [...tokenPrefix, fields] },
      { methodName: 'aria2.tellWaiting', params: [...tokenPrefix, 0, 20, fields] },
      // Aria2 规范中 offset=-1 表示从停止队列尾部反向取最新 N 条（新→旧），避免历史超过 20 条时新完成任务不可见
      { methodName: 'aria2.tellStopped', params: [...tokenPrefix, -1, 20, fields] }
    ]
    const [results, timestampCache] = await Promise.all([
      aria2RpcCall(profile, secret, 'system.multicall', [calls], DEFAULT_TIMEOUT_MS),
      ensureAria2TaskTimestampsLoaded()
    ])
    const extractList = (index) => (
      Array.isArray(results) && Array.isArray(results[index]) && Array.isArray(results[index][0])
        ? results[index][0]
        : []
    )
    const activeRaw = extractList(0)
    const waitingRaw = extractList(1)
    const stoppedRaw = extractList(2)

    const seenGids = new Set()
    const liveItems = []
    const stoppedItems = []
    const currentLiveGids = new Set()
    const currentStoppedGids = new Set()
    const hasBaseline = aria2PolledProfiles.has(profile.id)
    const prevStoppedGids = aria2KnownStoppedGids.get(profile.id) || new Set()
    const prevLiveGids = aria2KnownLiveGids.get(profile.id) || new Set()
    const pollNow = Date.now()
    let cacheDirty = false

    const pushLive = (raw, isActiveBucket) => {
      if (!raw || !raw.gid) {
        return
      }
      const gid = String(raw.gid)
      if (seenGids.has(gid)) {
        return
      }
      seenGids.add(gid)
      currentLiveGids.add(gid)
      const cacheKey = getAria2TimestampKey(profile.id, gid)
      let knownTs = timestampCache[cacheKey] || 0
      if (!knownTs && (isActiveBucket || (hasBaseline && !prevLiveGids.has(gid)))) {
        knownTs = pollNow
        timestampCache[cacheKey] = knownTs
        cacheDirty = true
      }
      const item = normalizeAria2Task(profile.id, raw, knownTs, liveItems.length)
      if (item) {
        liveItems.push(item)
      }
    }

    activeRaw.forEach(raw => pushLive(raw, true))
    waitingRaw.forEach(raw => pushLive(raw, false))

    stoppedRaw.forEach((raw) => {
      if (!raw || !raw.gid) {
        return
      }
      const gid = String(raw.gid)
      if (seenGids.has(gid)) {
        return
      }
      seenGids.add(gid)
      currentStoppedGids.add(gid)
      const item = normalizeAria2Task(profile.id, raw, 0, liveItems.length + stoppedItems.length)
      if (item) {
        stoppedItems.push(item)
      }
    })

    if (hasBaseline) {
      // 仅对“刚刚从运行态转入停止态”或“出现在上次最新停止记录之前”的任务补记观测时间，
      // 避免删除旧任务导致更早历史从尾部滑入窗口时被误判为最新任务
      let firstKnownStoppedIdx = -1
      if (prevStoppedGids.size === 0) {
        firstKnownStoppedIdx = stoppedItems.length
      } else {
        for (let i = 0; i < stoppedItems.length; i++) {
          if (prevStoppedGids.has(stoppedItems[i].rawId)) {
            firstKnownStoppedIdx = i
            break
          }
        }
      }

      stoppedItems.forEach((item, idx) => {
        const gid = item.rawId
        const isHeadNewArrival = firstKnownStoppedIdx > 0 && idx < firstKnownStoppedIdx
        const transitionedFromLive = prevLiveGids.has(gid)
        if (isHeadNewArrival || transitionedFromLive) {
          const cacheKey = getAria2TimestampKey(profile.id, gid)
          const candidateTs = Math.max(timestampCache[cacheKey] || 0, pollNow - idx)
          if (timestampCache[cacheKey] !== candidateTs) {
            timestampCache[cacheKey] = candidateTs
            cacheDirty = true
          }
        }
      })
    }

    // 自旧到新构造与 tellStopped(-1, 20) 严格单调一致的排序时间戳：
    // 无已知时间的早期历史保持 startTime=0（避免压过浏览器新下载且不受跨毫秒抖动影响），
    // 有已知时间或其之后的新完成任务自动保持严格降序与全局传递性
    let minFloor = 0
    for (let i = stoppedItems.length - 1; i >= 0; i--) {
      const task = stoppedItems[i]
      const knownTs = timestampCache[getAria2TimestampKey(profile.id, task.rawId)] || 0
      if (knownTs > 0) {
        task.startTime = Math.max(knownTs, minFloor)
        minFloor = task.startTime + 1
      } else if (minFloor > 0) {
        task.startTime = minFloor
        minFloor += 1
      } else {
        task.startTime = 0
      }
    }

    aria2PolledProfiles.add(profile.id)
    aria2KnownLiveGids.set(profile.id, currentLiveGids)
    aria2KnownStoppedGids.set(profile.id, currentStoppedGids)
    if (cacheDirty) {
      await persistAria2TaskTimestamps()
    }

    return sortExternalTasks([...liveItems, ...stoppedItems])
  }

  if (presetId === 'gopeed') {
    const res = await gopeedFetch(profile, secret, '/api/v1/tasks', { method: 'GET' }, DEFAULT_TIMEOUT_MS)
    const list = Array.isArray(res && res.data) ? res.data : []
    const normalized = list
      .map((raw, index) => normalizeGopeedTask(profile.id, raw, list.length - 1 - index))
      .filter(Boolean)
    return sortExternalTasks(normalized)
  }

  if (presetId === 'synology') {
    // 群晖 SYNO.DownloadStation.Task list v1 默认按创建时间正序返回且无排序参数，
    // 省略 offset/limit 拉取完整任务后在本地按状态与 create_time 降序排序再裁剪，避免 >30 条时新任务被截断
    const data = await synologyTaskApi(profile, secret, 'list', {
      additional: 'detail,transfer'
    })
    const list = Array.isArray(data && data.tasks) ? data.tasks : []
    const sorted = sortExternalTasks(
      list.map((raw, index) => normalizeSynologyTask(profile.id, raw, list.length - 1 - index)).filter(Boolean)
    )
    const activeOrPaused = sorted.filter(item => item.state === 'active' || item.state === 'paused')
    const finished = sorted
      .filter(item => item.state !== 'active' && item.state !== 'paused')
      .slice(0, SYNOLOGY_MAX_COMPLETED_TASKS)
    return [...activeOrPaused, ...finished]
  }

  if (presetId === 'qbittorrent') {
    const [recentRes, activeRes] = await Promise.all([
      qbitFetch(profile, secret, '/api/v2/torrents/info?sort=added_on&reverse=true&limit=30', { method: 'GET' }),
      qbitFetch(profile, secret, '/api/v2/torrents/info?filter=active', { method: 'GET' }).catch(() => null)
    ])
    const recentList = await parseJsonOrThrow(recentRes)
    const activeList = activeRes ? await parseJsonOrThrow(activeRes).catch(() => []) : []
    const mergedRaw = []
    const seenHashes = new Set()
    const appendUnique = (arr) => {
      if (!Array.isArray(arr)) {
        return
      }
      arr.forEach((raw) => {
        if (!raw || !raw.hash) {
          return
        }
        const key = String(raw.hash)
        if (seenHashes.has(key)) {
          return
        }
        seenHashes.add(key)
        mergedRaw.push(raw)
      })
    }
    appendUnique(activeList)
    appendUnique(recentList)
    const normalized = mergedRaw
      .map((raw, index) => normalizeQbitTask(profile.id, raw, index))
      .filter(Boolean)
    return sortExternalTasks(normalized)
  }

  if (presetId === 'transmission') {
    const data = await transmissionRpcCall(profile, secret, 'torrent-get', {
      fields: ['id', 'name', 'status', 'totalSize', 'percentDone', 'rateDownload', 'downloadDir', 'addedDate', 'errorString']
    })
    const list = Array.isArray(data && data.torrents) ? data.torrents : []
    const normalized = list
      .map((raw, index) => {
        const numericId = Number(raw && raw.id)
        const order = Number.isFinite(numericId) ? -numericId : (list.length - 1 - index)
        return normalizeTransmissionTask(profile.id, raw, order)
      })
      .filter(Boolean)
    return sortExternalTasks(normalized)
  }

  return []
}

export async function controlTaskForTarget(profile, secret, rawId, action) {
  const preset = getExternalPreset(profile && profile.preset)
  if (!preset.panelSyncCapable || !rawId) {
    throw createAdapterError(ERROR_CODES.INVALID_CONFIG, 'Target does not support task control')
  }

  const presetId = preset.id
  if (presetId === 'aria2' || presetId === 'motrix') {
    if (action === 'pause') {
      await aria2RpcCall(profile, secret, 'aria2.pause', [rawId])
      return { ok: true }
    }
    if (action === 'resume') {
      await aria2RpcCall(profile, secret, 'aria2.unpause', [rawId])
      return { ok: true }
    }
    if (action === 'remove') {
      try {
        await aria2RpcCall(profile, secret, 'aria2.remove', [rawId])
      } catch (error) {
        // 已完成或已停止的任务走 removeDownloadResult
      }
      try {
        await aria2RpcCall(profile, secret, 'aria2.removeDownloadResult', [rawId])
      } catch (error) {
        // 忽略重复清理
      }
      await removeAria2TaskTimestamp(profile.id, String(rawId))
      return { ok: true }
    }
  }

  if (presetId === 'gopeed') {
    if (action === 'pause') {
      await gopeedFetch(profile, secret, `/api/v1/tasks/${encodeURIComponent(rawId)}/pause`, { method: 'PUT' })
      return { ok: true }
    }
    if (action === 'resume') {
      await gopeedFetch(profile, secret, `/api/v1/tasks/${encodeURIComponent(rawId)}/continue`, { method: 'PUT' })
      return { ok: true }
    }
    if (action === 'remove') {
      await gopeedFetch(profile, secret, `/api/v1/tasks/${encodeURIComponent(rawId)}`, { method: 'DELETE' })
      return { ok: true }
    }
  }

  if (presetId === 'synology') {
    const map = { pause: 'pause', resume: 'resume', remove: 'delete' }
    if (map[action]) {
      await synologyTaskApi(profile, secret, map[action], { id: rawId })
      return { ok: true }
    }
  }

  if (presetId === 'qbittorrent') {
    const body = new URLSearchParams({ hashes: rawId })
    if (action === 'pause') {
      await qbitFetch(profile, secret, '/api/v2/torrents/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      }).catch(() => qbitFetch(profile, secret, '/api/v2/torrents/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      }))
      return { ok: true }
    }
    if (action === 'resume') {
      await qbitFetch(profile, secret, '/api/v2/torrents/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      }).catch(() => qbitFetch(profile, secret, '/api/v2/torrents/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      }))
      return { ok: true }
    }
    if (action === 'remove') {
      body.set('deleteFiles', 'false')
      await qbitFetch(profile, secret, '/api/v2/torrents/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      })
      return { ok: true }
    }
  }

  if (presetId === 'transmission') {
    const numericId = Number(rawId)
    const ids = Number.isFinite(numericId) ? [numericId] : [rawId]
    if (action === 'pause') {
      await transmissionRpcCall(profile, secret, 'torrent-stop', { ids })
      return { ok: true }
    }
    if (action === 'resume') {
      await transmissionRpcCall(profile, secret, 'torrent-start', { ids })
      return { ok: true }
    }
    if (action === 'remove') {
      await transmissionRpcCall(profile, secret, 'torrent-remove', { ids, 'delete-local-data': false })
      return { ok: true }
    }
  }

  throw createAdapterError(ERROR_CODES.INVALID_CONFIG, `Unsupported action: ${action}`)
}

export function buildSanitizedPreview(profile, secret = null, rawTask = null) {
  const ctx = buildTaskContext(rawTask || {
    url: 'https://example.com/archive/sample-package.zip',
    filename: 'sample-package.zip',
    referrer: 'https://example.com/downloads'
  })
  const preset = getExternalPreset(profile && profile.preset)
  if (preset.tier === 'tier2') {
    return interpolateTemplate(profile.schemeTemplate || preset.defaultScheme, ctx)
  }

  const base = stripTrailingSlash(profile.endpoint || preset.defaultEndpoint)
  const hasToken = Boolean(secret && secret.token)
  const user = (secret && secret.username) || ''

  if (preset.id === 'aria2' || preset.id === 'motrix') {
    const opts = { out: ctx.filename, referer: ctx.referrer }
    if (profile.saveDir) {
      opts.dir = profile.saveDir
    }
    const params = hasToken ? ['token:********', [ctx.url], opts] : [[ctx.url], opts]
    return `POST ${profile.endpoint}\nContent-Type: application/json\n\n${JSON.stringify({
      jsonrpc: '2.0',
      id: 'dm-preview',
      method: 'aria2.addUri',
      params
    }, null, 2)}`
  }

  if (preset.id === 'gopeed') {
    const body = {
      req: { url: ctx.url, extra: { header: { Referer: ctx.referrer } } },
      opts: { name: ctx.filename, ...(profile.saveDir ? { path: profile.saveDir } : {}) }
    }
    return `POST ${base}/api/v1/tasks${hasToken ? '\nX-Api-Token: ********' : ''}\n\n${JSON.stringify(body, null, 2)}`
  }

  if (preset.id === 'abdm') {
    const path = profile.headless ? '/start-headless-download' : '/add'
    const body = {
      downloadSource: { link: ctx.url, downloadPage: ctx.referrer },
      name: ctx.filename,
      ...(profile.saveDir ? { folder: profile.saveDir } : {}),
      ...(profile.headless ? { startDownload: true } : {})
    }
    return `POST ${base}${path}${hasToken ? '\nAuthorization: Bearer ********' : ''}\n\n${JSON.stringify(body, null, 2)}`
  }

  if (preset.id === 'jdownloader') {
    return `POST ${base}/flashgot\nContent-Type: application/x-www-form-urlencoded\n\nurls=${encodeURIComponent(ctx.url)}&source=download-manager`
  }

  if (preset.id === 'synology') {
    return `POST ${base}/webapi/DownloadStation/task.cgi\napi=SYNO.DownloadStation.Task&method=create&uri=${encodeURIComponent(ctx.url)}&_sid=<SID>`
  }

  if (preset.id === 'qbittorrent') {
    return `POST ${base}/api/v2/torrents/add${user ? ` (user: ${user})` : ''}\nurls=${ctx.url}${profile.saveDir ? `\nsavepath=${profile.saveDir}` : ''}`
  }

  if (preset.id === 'transmission') {
    return `POST ${profile.endpoint}\n${JSON.stringify({
      method: 'torrent-add',
      arguments: { filename: ctx.url, ...(profile.saveDir ? { 'download-dir': profile.saveDir } : {}) }
    }, null, 2)}`
  }

  const method = profile.webhookMethod || 'POST'
  const body = method === 'GET' ? '' : `\n\n${interpolateTemplate(profile.webhookBodyTemplate || preset.defaultBody, ctx)}`
  return `${method} ${interpolateTemplate(profile.endpoint || '', ctx)}${body}`
}
