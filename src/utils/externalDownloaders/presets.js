export const EXTERNAL_DOWNLOADER_PRESETS = {
  aria2: {
    id: 'aria2',
    name: 'Aria2',
    shortLabel: 'Aria2',
    monogram: 'A2',
    tier: 'tier1',
    panelSyncCapable: true,
    color: '#2563eb',
    protocolLabel: 'JSON-RPC 2.0',
    defaultEndpoint: 'http://127.0.0.1:6800/jsonrpc',
    authType: 'token',
    supportsDir: true,
    supportsWebUi: true
  },
  motrix: {
    id: 'motrix',
    name: 'Motrix',
    shortLabel: 'Motrix',
    monogram: 'MX',
    tier: 'tier1',
    panelSyncCapable: true,
    color: '#0284c7',
    protocolLabel: 'Aria2 RPC · 16800',
    defaultEndpoint: 'http://127.0.0.1:16800/jsonrpc',
    authType: 'token',
    supportsDir: true,
    supportsWebUi: false
  },
  gopeed: {
    id: 'gopeed',
    name: 'Gopeed',
    shortLabel: 'Gopeed',
    monogram: 'GP',
    tier: 'tier1',
    panelSyncCapable: true,
    color: '#059669',
    protocolLabel: 'REST API v1',
    defaultEndpoint: 'http://127.0.0.1:9999',
    authType: 'token',
    supportsDir: true,
    supportsWebUi: true
  },
  synology: {
    id: 'synology',
    name: 'Synology NAS',
    shortLabel: 'NAS',
    monogram: 'DS',
    tier: 'tier1',
    panelSyncCapable: true,
    color: '#0369a1',
    protocolLabel: 'Download Station',
    defaultEndpoint: 'http://192.168.1.100:5000',
    authType: 'userpass',
    supportsDir: true,
    supportsWebUi: true
  },
  qbittorrent: {
    id: 'qbittorrent',
    name: 'qBittorrent',
    shortLabel: 'qBit',
    monogram: 'qB',
    tier: 'tier1',
    panelSyncCapable: true,
    color: '#3b82f6',
    protocolLabel: 'WebUI API v2',
    defaultEndpoint: 'http://127.0.0.1:8080',
    authType: 'userpass',
    supportsDir: true,
    supportsWebUi: true
  },
  transmission: {
    id: 'transmission',
    name: 'Transmission',
    shortLabel: 'TR',
    monogram: 'TR',
    tier: 'tier1',
    panelSyncCapable: true,
    color: '#dc2626',
    protocolLabel: 'Transmission RPC',
    defaultEndpoint: 'http://127.0.0.1:9091/transmission/rpc',
    authType: 'userpass',
    supportsDir: true,
    supportsWebUi: true
  },
  abdm: {
    id: 'abdm',
    name: 'AB Download Mgr',
    shortLabel: 'AB DM',
    monogram: 'AB',
    tier: 'tier1',
    panelSyncCapable: false,
    color: '#4f46e5',
    protocolLabel: 'Local REST API',
    defaultEndpoint: 'http://127.0.0.1:15151',
    authType: 'token',
    supportsDir: true,
    supportsWebUi: false,
    hasHeadlessToggle: true,
    panelSyncReasonKey: 'extReasonAbdm'
  },
  jdownloader: {
    id: 'jdownloader',
    name: 'JDownloader 2',
    shortLabel: 'JD2',
    monogram: 'JD',
    tier: 'tier1',
    panelSyncCapable: false,
    color: '#d97706',
    protocolLabel: 'FlashGot HTTP',
    defaultEndpoint: 'http://127.0.0.1:9666',
    authType: 'none',
    supportsDir: true,
    supportsWebUi: false,
    panelSyncReasonKey: 'extReasonJdownloader'
  },
  webhook: {
    id: 'webhook',
    name: 'Custom Webhook',
    shortLabel: 'Webhook',
    monogram: 'WH',
    tier: 'tier1',
    panelSyncCapable: false,
    color: '#475569',
    protocolLabel: 'Custom HTTP',
    defaultEndpoint: 'http://127.0.0.1:8787/download',
    authType: 'webhook',
    supportsDir: false,
    supportsWebUi: false,
    defaultMethod: 'POST',
    defaultHeaders: '{\n  "Content-Type": "application/json"\n}',
    defaultBody: '{\n  "url": "{{url}}",\n  "filename": "{{filename}}",\n  "referrer": "{{referrer}}"\n}',
    panelSyncReasonKey: 'extReasonWebhook'
  },
  thunder: {
    id: 'thunder',
    name: 'Thunder',
    shortLabel: 'Thunder',
    monogram: 'XL',
    tier: 'tier2',
    panelSyncCapable: false,
    color: '#0284c7',
    protocolLabel: 'URL Scheme',
    defaultScheme: 'thunder://{{thunderBase64}}',
    authType: 'none',
    supportsDir: false,
    supportsWebUi: false,
    panelSyncReasonKey: 'extReasonThunder'
  },
  downie: {
    id: 'downie',
    name: 'Downie',
    shortLabel: 'Downie',
    monogram: 'DN',
    tier: 'tier2',
    panelSyncCapable: false,
    color: '#7c3aed',
    protocolLabel: 'URL Scheme',
    defaultScheme: 'downie://XUOpenLink?url={{encodedUrl}}',
    authType: 'none',
    supportsDir: false,
    supportsWebUi: false,
    panelSyncReasonKey: 'extReasonScheme'
  },
  folx: {
    id: 'folx',
    name: 'Folx',
    shortLabel: 'Folx',
    monogram: 'FX',
    tier: 'tier2',
    panelSyncCapable: false,
    color: '#db2777',
    protocolLabel: 'URL Scheme',
    defaultScheme: 'folx://{{url}}',
    authType: 'none',
    supportsDir: false,
    supportsWebUi: false,
    panelSyncReasonKey: 'extReasonScheme'
  },
  custom_scheme: {
    id: 'custom_scheme',
    name: 'Custom Scheme',
    shortLabel: 'Scheme',
    monogram: 'UR',
    tier: 'tier2',
    panelSyncCapable: false,
    color: '#6d28d9',
    protocolLabel: 'Custom Scheme',
    defaultScheme: 'myapp://download?url={{encodedUrl}}&name={{encodedFilename}}',
    authType: 'none',
    supportsDir: false,
    supportsWebUi: false,
    panelSyncReasonKey: 'extReasonScheme'
  }
}

export const EXTERNAL_PRESET_LIST = Object.values(EXTERNAL_DOWNLOADER_PRESETS)

export const DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR = {
  showExternalInList: true,
  showCardButton: true,
  multiTargetMode: 'menu', // 'menu' | 'default'
  afterSendActiveAction: 'keep', // 'keep' | 'pause' | 'cancel'
  enableBatchSelect: true,
  enableNewDownloadTarget: true,
  enableContextMenu: true,
  autoHideFailedContextMenu: true,
  showNotification: true
}

export function getExternalPreset(presetId) {
  return EXTERNAL_DOWNLOADER_PRESETS[presetId] || EXTERNAL_DOWNLOADER_PRESETS.aria2
}

export function normalizeExternalBehavior(value) {
  const src = value && typeof value === 'object' ? value : {}
  const multiTargetMode = src.multiTargetMode === 'default' ? 'default' : 'menu'
  const afterSendActiveAction = ['keep', 'pause', 'cancel'].includes(src.afterSendActiveAction)
    ? src.afterSendActiveAction
    : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.afterSendActiveAction

  return {
    showExternalInList: typeof src.showExternalInList === 'boolean'
      ? src.showExternalInList
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.showExternalInList,
    showCardButton: typeof src.showCardButton === 'boolean'
      ? src.showCardButton
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.showCardButton,
    multiTargetMode,
    afterSendActiveAction,
    enableBatchSelect: typeof src.enableBatchSelect === 'boolean'
      ? src.enableBatchSelect
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.enableBatchSelect,
    enableNewDownloadTarget: typeof src.enableNewDownloadTarget === 'boolean'
      ? src.enableNewDownloadTarget
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.enableNewDownloadTarget,
    enableContextMenu: typeof src.enableContextMenu === 'boolean'
      ? src.enableContextMenu
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.enableContextMenu,
    autoHideFailedContextMenu: typeof src.autoHideFailedContextMenu === 'boolean'
      ? src.autoHideFailedContextMenu
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.autoHideFailedContextMenu,
    showNotification: typeof src.showNotification === 'boolean'
      ? src.showNotification
      : DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR.showNotification
  }
}

export function normalizeExternalProfile(raw) {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const preset = getExternalPreset(raw.preset)
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const name = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim()
    : preset.name

  const webhookMethod = ['POST', 'PUT', 'GET'].includes(raw.webhookMethod)
    ? raw.webhookMethod
    : (preset.defaultMethod || 'POST')

  return {
    id,
    name,
    preset: preset.id,
    tier: preset.tier,
    panelSyncCapable: Boolean(preset.panelSyncCapable),
    showInPanel: preset.panelSyncCapable
      ? (typeof raw.showInPanel === 'boolean' ? raw.showInPanel : true)
      : false,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    isDefault: Boolean(raw.isDefault),
    endpoint: typeof raw.endpoint === 'string' ? raw.endpoint.trim() : (preset.defaultEndpoint || ''),
    saveDir: typeof raw.saveDir === 'string' ? raw.saveDir.trim() : '',
    webUiUrl: typeof raw.webUiUrl === 'string' ? raw.webUiUrl.trim() : '',
    headless: Boolean(raw.headless),
    schemeTemplate: typeof raw.schemeTemplate === 'string' && raw.schemeTemplate.trim()
      ? raw.schemeTemplate.trim()
      : (preset.defaultScheme || ''),
    webhookMethod,
    webhookBodyTemplate: typeof raw.webhookBodyTemplate === 'string'
      ? raw.webhookBodyTemplate
      : (preset.defaultBody || '')
  }
}

export function normalizeExternalProfiles(value) {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set()
  const normalized = []
  for (const item of value) {
    const profile = normalizeExternalProfile(item)
    if (profile && !seen.has(profile.id)) {
      seen.add(profile.id)
      normalized.push(profile)
    }
  }
  if (normalized.length > 0 && !normalized.some(item => item.isDefault)) {
    const firstEnabled = normalized.find(item => item.enabled) || normalized[0]
    firstEnabled.isDefault = true
  }
  return normalized
}

export function isForwardableUrl(url) {
  if (typeof url !== 'string') {
    return false
  }
  const trimmed = url.trim()
  return /^(https?|ftp|magnet):/i.test(trimmed)
}

export function toOriginPattern(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) {
    return null
  }
  try {
    const parsed = new URL(endpoint.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    if (!parsed.hostname) {
      return null
    }
    // Chrome Match Patterns 不区分端口（permissions.getAll / onRemoved 始终返回无端口的 scheme://hostname/*）
    return `${parsed.protocol}//${parsed.hostname}/*`
  } catch (error) {
    return null
  }
}

export function extractFilenameFromUrl(url) {
  if (typeof url !== 'string' || !url.trim()) {
    return ''
  }
  const trimmed = url.trim()
  if (/^magnet:/i.test(trimmed)) {
    const dnMatch = /[?&]dn=([^&]+)/i.exec(trimmed)
    if (dnMatch && dnMatch[1]) {
      try {
        return decodeURIComponent(dnMatch[1].replace(/\+/g, ' '))
      } catch (error) {
        return dnMatch[1]
      }
    }
    return 'magnet-download'
  }
  try {
    const parsed = new URL(trimmed)
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (segments.length > 0) {
      return decodeURIComponent(segments[segments.length - 1])
    }
    return parsed.hostname || ''
  } catch (error) {
    const parts = trimmed.split('/')
    return (parts[parts.length - 1] || '').split('?')[0]
  }
}

export function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str || ''))
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

export function interpolateTemplate(template, context = {}) {
  const url = String(context.url || '')
  const filename = String(context.filename || extractFilenameFromUrl(url) || '')
  const referrer = String(context.referrer || '')
  const userAgent = String(context.userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : ''))
  const thunderBase64 = toBase64Utf8(`AA${url}ZZ`)

  const replacements = {
    '{{url}}': url,
    '{{encodedUrl}}': encodeURIComponent(url),
    '{{filename}}': filename,
    '{{encodedFilename}}': encodeURIComponent(filename),
    '{{referrer}}': referrer,
    '{{encodedReferrer}}': encodeURIComponent(referrer),
    '{{userAgent}}': userAgent,
    '{{thunderBase64}}': thunderBase64
  }

  let output = String(template || '')
  Object.entries(replacements).forEach(([placeholder, replacement]) => {
    output = output.split(placeholder).join(replacement)
  })
  return output
}

function hashStringFNV1a(input) {
  let hash = 2166136261
  const text = String(input || '')
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function computeConfigFingerprint(profile, secret = null) {
  if (!profile || typeof profile !== 'object') {
    return ''
  }
  const sec = secret && typeof secret === 'object' ? secret : {}
  const payload = JSON.stringify([
    profile.preset || '',
    profile.tier || '',
    profile.endpoint || '',
    profile.schemeTemplate || '',
    profile.webhookMethod || '',
    Boolean(profile.headless),
    hashStringFNV1a(sec.token || ''),
    sec.username || '',
    hashStringFNV1a(sec.password || ''),
    hashStringFNV1a(sec.customHeaders || '')
  ])
  return hashStringFNV1a(payload)
}
