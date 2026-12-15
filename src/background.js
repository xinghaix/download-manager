/* eslint-disable no-undef */
import storage from "./utils/storage.js"
import common from "./utils/common.js"
import icon from "./utils/icon.js"
import { getDangerStatus, isDangerousDownload } from "./utils/downloadDanger.js"
import { resolveRoutingFilename } from "./utils/downloadFileRouting.js"
import { ensureBrowserDownloadUiDisabled } from "./utils/browserDownloadUi.js"
import { ERROR_CODES } from "./utils/externalDownloaders/health.js"
import {
  buildContextMenuTask,
  confirmManualExternalProfile,
  controlExternalDownloaderTask,
  getExternalDownloaderSnapshot,
  getVerifiedContextMenuProfiles,
  markRevokedOriginsOffline,
  pollExternalDownloaderTasks,
  sendTasksToExternalProfile,
  verifyExternalProfile
} from "./utils/externalDownloaders/service.js"

// 全局状态（Service Worker 重启时会丢失，需要从 storage 恢复）
let state = {
  anyInProgress: false,
  anyInDangerous: false,
  downloadingNumber: 0,
  progress: -1,
  itemRefreshTimer: null,
  eraseRefreshTimer: null,
  activeRefreshTimer: null,
  projectionPruneTimer: null,
  activeProgressTimer: null,
  activeProgressRefreshInFlight: false,
  systemTheme: null,
  lastBadgeText: null,
  lastBadgeDanger: null,
  alarmScheduled: null
}

const ALL_CONTEXT_DOWNLOAD_MENUS = ['link', 'image', 'audio', 'video']
const pendingDownloadUpdates = new Map()
const pendingErasedIds = new Set()
const PENDING_DOWNLOAD_CONFIRM_KEY = 'pending_download_confirms'
const PENDING_POPUP_DOWNLOAD_CONFIRM_KEY = 'pending_popup_download_confirm'
const PENDING_EXTERNAL_FALLBACK_KEY = 'pending_external_fallbacks'
const DOWNLOAD_CONFIRM_NOTIFICATION_PREFIX = 'confirm-download-'
const EXTERNAL_FAIL_NOTIFICATION_PREFIX = 'ext-send-fail-'
const EXTERNAL_OK_NOTIFICATION_PREFIX = 'ext-send-ok-'
const EXTERNAL_CONTEXT_MENU_PARENT = 'ext-send-parent'
const EXTERNAL_CONTEXT_MENU_PREFIX = 'ext-send::'
const DOWNLOAD_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000
const DOWNLOADS_PROJECTION_KEY = 'downloads_projection'
const NOTIFIED_EVENTS_KEY = 'notified_download_events'
const ACTIVE_NOTIFICATIONS_KEY = 'active_notification_ids'
const MAX_NOTIFIED_EVENTS = 500
const ACTIVE_DOWNLOADS_ALARM = 'active-downloads-reconcile'
const ACTIVE_DOWNLOADS_PROGRESS_INTERVAL_MS = 1000
const RECENT_DOWNLOAD_KEEP_MS = 10000
const ICON_APPEARANCE_KEYS = ['ui_theme', 'theme', 'system_theme', 'icon_color', 'icon_downloading_color']
const notificationCloseTimers = new Map()
let iconAppearanceCache = null
let iconAppearancePromise = null
let confirmNotificationSeq = 0
let contextMenuQueue = Promise.resolve()
let fileRoutingListenerQueue = Promise.resolve()
let notifiedEventsQueue = Promise.resolve()
let notificationStackQueue = Promise.resolve()
let offscreenDocumentPromise = null

// Service Worker 安装
self.addEventListener('install', () => {
  self.skipWaiting()
})

// Service Worker 激活
self.addEventListener('activate', (event) => {
  event.waitUntil(initialize())
})

chrome.runtime.onStartup.addListener(() => {
  ensureBrowserDownloadUiDisabled(true).catch(error => {
    console.warn('Disable download UI on startup failed:', error)
  })
  syncDownloadFileRoutingListener({ forceClearLazy: true }).catch(error => {
    console.warn('Sync download file routing listener on startup failed:', error)
  })
  syncAllContextMenus().catch(error => {
    console.warn('Sync context menus on startup failed:', error)
  })
})

chrome.runtime.onInstalled.addListener(() => {
  ensureBrowserDownloadUiDisabled(true).catch(error => {
    console.warn('Disable download UI on installed failed:', error)
  })
  syncDownloadFileRoutingListener({ forceClearLazy: true }).catch(error => {
    console.warn('Sync download file routing listener on installed failed:', error)
  })
  syncAllContextMenus().catch(error => {
    console.warn('Sync context menus on installed failed:', error)
  })
})

// 初始化
async function initialize() {
  try {
    // 默认设置
    await storage.defaultSettings()

    // 获取主题并设置图标
    invalidateIconAppearanceCache()
    const { themeKey, iconColor } = await getResolvedIconAppearance()
    if (iconColor && iconColor[themeKey]) {
      icon.setBrowserActionIcon(iconColor[themeKey], false)
    }

    // 禁用浏览器原生下载 UI
    await ensureBrowserDownloadUiDisabled(true)

    // 按当前配置同步文件自动分类监听（默认关闭时不挂载，避免触发 Chromium 命名冲突）
    await syncDownloadFileRoutingListener({ forceClearLazy: true })

    // 初始化下载进度
    handleDownloadingNumber(0)
    handleDangerousDownloading(false)
    await refreshActiveDownloadsSummary()
    await rebuildProjectionFromActiveDownloads()

    // 创建上下文菜单（含浏览器下载与已验证外部下载器）
    await syncAllContextMenus()
  } catch (error) {
    console.error('Initialize error:', error)
  }
}

function isFreshDownloadItem(item, now = Date.now()) {
  if (!item || !item.startTime) {
    return false
  }
  const startMs = Date.parse(item.startTime)
  if (!Number.isFinite(startMs)) {
    return false
  }
  return Math.abs(now - startMs) <= RECENT_DOWNLOAD_KEEP_MS
}

// 下载创建监听
chrome.downloads.onCreated.addListener((item) => {
  if (!item || typeof item.id !== 'number') {
    return
  }
  // Chromium 冷启动恢复历史记录时也会触发已结束记录的 onCreated；
  // 跳过历史终态记录，避免批量查询、撑大 session 投影并触发冗余清理。
  const isInProgress = item.state === 'in_progress'
  if (!isInProgress && (item.state === 'complete' || !isFreshDownloadItem(item))) {
    return
  }

  ensureBrowserDownloadUiDisabled().catch(error => {
    console.warn('Disable download UI on download created failed:', error)
  })
  queueDownloadRefresh(item.id, {
    started: isInProgress,
    warning: isInProgress && isDangerousDownload(item)
  })
})

// 下载变化监听
chrome.downloads.onChanged.addListener((delta) => {
  if (delta && typeof delta.id === 'number') {
    // 续传或扩展重载后的首条更新可能没有 previous；历史终态快照仍需与真实状态变化区分。
    const hasStateTransition = Boolean(delta.state?.previous)
    const changedState = hasStateTransition ? delta.state.current : null
    const isInProgressState = delta.state?.current === 'in_progress'
    const isInitialInProgressDanger = !hasStateTransition &&
      isInProgressState &&
      isDangerousDownload({ state: 'in_progress', danger: delta.danger?.current })

    queueDownloadRefresh(delta.id, {
      started: isInProgressState && (hasStateTransition || delta.paused?.current !== true),
      completed: changedState === 'complete',
      warning: Boolean(
        changedState ||
        delta.danger?.previous ||
        isInitialInProgressDanger ||
        (!delta.state && delta.error?.current)
      )
    })
  }
})

// 下载删除监听（合并短时间内的批量清除，避免清空列表时触发数百次并发查询与存储写入）
chrome.downloads.onErased.addListener((id) => {
  pendingDownloadUpdates.delete(id)
  if (typeof id === 'number') {
    pendingErasedIds.add(id)
  }
  if (state.eraseRefreshTimer) {
    return
  }
  state.eraseRefreshTimer = setTimeout(async () => {
    state.eraseRefreshTimer = null
    try {
      await flushPendingErasedDownloads()
    } catch (error) {
      console.error('Projection erase sync error:', error)
    }
  }, 80)
})

async function flushPendingErasedDownloads() {
  const erasedIds = [...pendingErasedIds]
  pendingErasedIds.clear()
  if (!erasedIds.length) {
    return
  }

  const eventIdsToUnmark = []
  const warningNotificationIdsToClear = []
  erasedIds.forEach((id) => {
    const warningId = `${id}-warning`
    eventIdsToUnmark.push(`${id}-started`, `${id}-completed`, warningId)
    warningNotificationIdsToClear.push(warningId)
  })
  await unmarkNotifiedDownloadEvents(eventIdsToUnmark)
  await clearActiveNotifications(warningNotificationIdsToClear)

  const projection = await getDownloadsProjection()
  erasedIds.forEach((id) => {
    delete projection.itemsById[id]
  })
  projection.removedIds = erasedIds
  await refreshActiveDownloadsSummary({ projection })
  await setDownloadsProjection(projection)
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ACTIVE_DOWNLOADS_ALARM) {
    return
  }

  rebuildProjectionFromActiveDownloads().catch(error => {
    console.error('Active downloads reconcile error:', error)
  })
})

function handleDeterminingFilename(item, suggest) {
  ;(async () => {
    const { enabled, filename } = await resolveSuggestedRoutingResult(item)
    if (!enabled) {
      // 防御性清理：若关闭后仍有残留监听被触发，移除监听即可直接释放下载，
      // 避免调用无参 suggest() 触发 Chromium 的空文件名覆盖问题
      if (chrome.downloads && chrome.downloads.onDeterminingFilename) {
        detachDownloadFileRoutingListener(true)
        return
      }
      suggest()
      return
    }
    if (filename) {
      suggest({ filename })
      return
    }
    suggest()
  })().catch(error => {
    console.error('Download file routing error:', error)
    suggest()
  })

  return true
}

function attachDownloadFileRoutingListener() {
  if (!chrome.downloads || !chrome.downloads.onDeterminingFilename) {
    return
  }
  const eventApi = chrome.downloads.onDeterminingFilename
  if (!eventApi.hasListener(handleDeterminingFilename)) {
    eventApi.addListener(handleDeterminingFilename)
  }
}

function detachDownloadFileRoutingListener(forceClearLazy = false) {
  if (!chrome.downloads || !chrome.downloads.onDeterminingFilename) {
    return
  }
  const eventApi = chrome.downloads.onDeterminingFilename
  if (eventApi.hasListener(handleDeterminingFilename)) {
    eventApi.removeListener(handleDeterminingFilename)
    return
  }
  if (forceClearLazy) {
    // Service Worker 重启或升级后当前实例可能尚未挂载监听，但浏览器仍保留持久化的 lazy listener；
    // 先挂载再立即移除可触发浏览器同步清理 lazy listener。
    eventApi.addListener(handleDeterminingFilename)
    eventApi.removeListener(handleDeterminingFilename)
  }
}

function enqueueFileRoutingListenerUpdate(task) {
  fileRoutingListenerQueue = fileRoutingListenerQueue
    .catch(() => {})
    .then(task)
  return fileRoutingListenerQueue
}

function syncDownloadFileRoutingListener({ forceClearLazy = false } = {}) {
  return enqueueFileRoutingListenerUpdate(async () => {
    const enabled = Boolean(await storage.get('download_file_routing_enabled'))
    if (enabled) {
      attachDownloadFileRoutingListener()
    } else {
      detachDownloadFileRoutingListener(forceClearLazy)
    }
  })
}

syncDownloadFileRoutingListener().catch(error => {
  console.warn('Sync download file routing listener on boot failed:', error)
})

// 通知按钮点击
chrome.notifications.onButtonClicked.addListener((notificationId, index) => {
  handleNotificationButtonClicked(notificationId, index).catch(error => {
    console.error('Notification button click error:', error)
  })
})

chrome.notifications.onClicked.addListener((notificationId) => {
  handleNotificationClicked(notificationId).catch(error => {
    console.error('Notification click error:', error)
  })
})

chrome.notifications.onClosed.addListener((notificationId) => {
  ;(async () => {
    if (notificationId.startsWith(DOWNLOAD_CONFIRM_NOTIFICATION_PREFIX)) {
      await takePendingDownloadConfirm(notificationId)
    } else if (notificationId.startsWith(EXTERNAL_FAIL_NOTIFICATION_PREFIX)) {
      await takePendingExternalFallback(notificationId)
    }
    await removeActiveNotification(notificationId)
  })().catch(error => {
    console.error('Notification close sync error:', error)
  })
})

async function handleNotificationButtonClicked(notificationId, index) {
  await clearSystemNotification(notificationId)
  await removeActiveNotification(notificationId)

  if (notificationId.startsWith(DOWNLOAD_CONFIRM_NOTIFICATION_PREFIX)) {
    if (index === 0) {
      const pendingUrl = await takePendingDownloadConfirm(notificationId)
      if (pendingUrl) {
        await common.download(pendingUrl)
      }
    } else {
      await takePendingDownloadConfirm(notificationId)
    }
    return
  }

  if (notificationId.startsWith(EXTERNAL_FAIL_NOTIFICATION_PREFIX)) {
    const fallback = await takePendingExternalFallback(notificationId)
    if (!fallback) {
      return
    }
    if (index === 0 && fallback.url) {
      await common.download(fallback.url)
    } else if (index === 1) {
      const hash = fallback.profileId
        ? `#external&focus=${encodeURIComponent(fallback.profileId)}`
        : '#external'
      await chrome.tabs.create({ url: `${chrome.runtime.getURL('options.html')}${hash}` })
    }
    return
  }

  const fileId = getNotificationDownloadId(notificationId)
  if (fileId === null) {
    return
  }

  if (notificationId.endsWith('-completed')) {
    if (index === 0) {
      await chrome.downloads.open(fileId)
    } else if (index === 1) {
      await chrome.downloads.show(fileId)
    }
    return
  }

  if (notificationId.endsWith('-warning')) {
    if (index === 0) {
      await openDangerDownloadUi()
    } else if (index === 1) {
      await discardDangerDownload(fileId)
    }
  }
}

async function handleNotificationClicked(notificationId) {
  await clearSystemNotification(notificationId)
  await removeActiveNotification(notificationId)

  if (notificationId.startsWith(DOWNLOAD_CONFIRM_NOTIFICATION_PREFIX)) {
    // 点击通知本体不自动开始下载，清理挂起记录并关闭通知；按钮负责确认/取消
    await takePendingDownloadConfirm(notificationId)
    return
  }

  if (notificationId.startsWith(EXTERNAL_FAIL_NOTIFICATION_PREFIX)) {
    const fallback = await takePendingExternalFallback(notificationId)
    if (fallback && fallback.profileId) {
      await chrome.tabs.create({
        url: `${chrome.runtime.getURL('options.html')}#external&focus=${encodeURIComponent(fallback.profileId)}`
      })
    }
    return
  }

  if (notificationId.endsWith('-warning')) {
    await openDangerDownloadUi()
  }
}

function getNotificationDownloadId(notificationId) {
  const match = /^(\d+)-/.exec(notificationId)
  if (!match) {
    return null
  }

  return Number(match[1])
}

async function openDangerDownloadUi() {
  if (chrome.action && chrome.action.openPopup) {
    try {
      await chrome.action.openPopup()
      return
    } catch (error) {
      console.warn('Open popup for dangerous download failed:', error)
    }
  }

  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') })
  } catch (error) {
    console.warn('Open extension download page failed:', error)
    await chrome.tabs.create({ url: 'chrome://downloads' })
  }
}

async function discardDangerDownload(fileId) {
  try {
    const items = await chrome.downloads.search({ id: fileId })
    const item = items && items[0]

    if (item && item.state === 'in_progress') {
      await chrome.downloads.cancel(fileId)
      return
    }

    await chrome.downloads.erase({ id: fileId })
  } catch (error) {
    console.warn('Discard dangerous download failed:', error)
  }
}

// 上下文菜单点击
chrome.contextMenus.onClicked.addListener((info) => {
  if (typeof info.menuItemId === 'string' && info.menuItemId.startsWith(EXTERNAL_CONTEXT_MENU_PREFIX)) {
    const profileId = info.menuItemId.slice(EXTERNAL_CONTEXT_MENU_PREFIX.length)
    const url = info.linkUrl || info.srcUrl
    const referrer = info.pageUrl || ''
    handleExternalContextMenuSend(profileId, url, referrer).catch(error => {
      console.error('External context menu send error:', error)
    })
    return
  }

  let url
  if (info.menuItemId === 'download-link') {
    url = info.linkUrl
  } else {
    url = info.srcUrl
  }
  handleExtensionDownloadRequest(url).catch(error => {
    console.error('Context menu download error:', error)
  })
})

if (typeof chrome !== 'undefined' && chrome.permissions && chrome.permissions.onRemoved) {
  chrome.permissions.onRemoved.addListener((removed) => {
    ;(async () => {
      const origins = Array.isArray(removed && removed.origins) ? removed.origins : []
      if (!origins.length) {
        return
      }
      const affected = await markRevokedOriginsOffline(origins)
      if (affected) {
        await syncAllContextMenus()
      }
    })().catch(error => {
      console.warn('Handle revoked permissions failed:', error)
    })
  })
}

// 消息监听
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      let received = message
      if (typeof message === 'string') {
        received = JSON.parse(message)
      }

      if (!received || typeof received !== 'object' || !received.type) {
        sendResponse({ success: false, error: 'Invalid message payload' })
        return
      }

      switch (received.type) {
        case 'downloadMenus':
        case 'downloadMenuContexts':
        case 'external_downloader_sync_menus':
          await syncAllContextMenus()
          break
        case 'external_downloader_verify': {
          const result = await verifyExternalProfile(received.data && received.data.profileId)
          await syncAllContextMenus()
          sendResponse(result)
          return
        }
        case 'external_downloader_confirm_manual': {
          const result = await confirmManualExternalProfile(received.data && received.data.profileId)
          await syncAllContextMenus()
          sendResponse(result)
          return
        }
        case 'external_downloader_send': {
          const payload = received.data || {}
          const result = await sendTasksToExternalProfile(payload.profileId, payload.tasks, {
            fromContextMenu: false
          })
          if (result.shouldSyncMenus) {
            await syncAllContextMenus()
          }
          sendResponse(result)
          return
        }
        case 'external_downloader_poll': {
          const payload = received.data || {}
          const result = await pollExternalDownloaderTasks(payload.profileIds || null)
          if (result.statusChanged) {
            await syncAllContextMenus()
          }
          sendResponse(result)
          return
        }
        case 'external_downloader_control': {
          const payload = received.data || {}
          const result = await controlExternalDownloaderTask(payload.profileId, payload.rawId, payload.action)
          if (result.shouldSyncMenus) {
            await syncAllContextMenus()
          }
          sendResponse(result)
          return
        }
        case 'ui_theme_changed':
          await handleUiThemeChanged(received.data)
          break
        case 'system_theme_changed':
          await handleSystemThemeChanged(received.data)
          break
        case 'icon_color':
          invalidateIconAppearanceCache()
          if (state.anyInProgress) {
            icon.message.color = received.data
            icon.message.lastSignature = ''
          } else {
            icon.setBrowserActionIcon(received.data, false)
          }
          break
        case 'icon_downloading_color':
          invalidateIconAppearanceCache()
          icon.message.runningColor = received.data
          icon.message.lastSignature = ''
          break
        case 'download_snapshot_request':
          sendResponse({
            success: true,
            data: await getDownloadSnapshot(
              received.data && typeof received.data === 'object' ? received.data : null
            )
          })
          return
      }

      sendResponse({ success: true })
    } catch (error) {
      console.error('Message handler error:', error)
      sendResponse({ success: false, error: error.message })
    }
  })()

  return true
})


async function searchDownloads(query) {
  return chrome.downloads.search(query)
}

function prepareRuntimeDownloadItem(item) {
  if (!item) {
    return null
  }
  common.beforeHandler(item)
  return item
}

async function resolveSuggestedRoutingResult(item) {
  const settings = await storage.getMany([
    'download_file_routing_enabled',
    'download_file_routing_rules',
    'download_domain_routing_rules',
    'download_routing_precedence'
  ])
  const enabled = Boolean(settings && settings.download_file_routing_enabled)
  if (!enabled || !item) {
    return { enabled, filename: null }
  }

  const filename = resolveRoutingFilename(item, {
    extensionRules: settings.download_file_routing_rules,
    domainRules: settings.download_domain_routing_rules,
    precedence: settings.download_routing_precedence
  })

  return { enabled: true, filename }
}

async function getDownloadById(id) {
  const items = await searchDownloads({ id })
  if (!items || !items.length) {
    return null
  }
  return prepareRuntimeDownloadItem(items[0])
}

async function getDownloadSnapshot(query = null) {
  const searchQuery = query ? {...query} : { orderBy: ['-startTime'] }
  if (Array.isArray(searchQuery.ids)) {
    const items = await Promise.all(
      searchQuery.ids
        .filter(id => typeof id === 'number')
        .map(id => getDownloadById(id))
    )
    return items.filter(item => item)
  }
  if (!searchQuery.orderBy) {
    searchQuery.orderBy = ['-startTime']
  }
  const items = await searchDownloads(searchQuery)
  return items
    .filter(item => item)
    .map(item => prepareRuntimeDownloadItem(item))
}

function pickProjectionItemFields(item) {
  if (!item) {
    return null
  }

  return {
    id: item.id,
    state: item.state,
    filename: item.filename,
    basename: item.basename,
    finalUrl: item.finalUrl,
    url: item.url,
    bytesReceived: item.bytesReceived,
    totalBytes: item.totalBytes,
    estimatedEndTime: item.estimatedEndTime || null,
    endTime: item.endTime || null,
    paused: Boolean(item.paused),
    error: item.error || null,
    exists: typeof item.exists === 'boolean' ? item.exists : true,
    danger: item.danger,
    canResume: Boolean(item.canResume),
    startTime: item.startTime,
    iconUrl: item.iconUrl || null,
    retainedUntil: item.state === 'in_progress' ? null : Date.now() + RECENT_DOWNLOAD_KEEP_MS
  }
}

function pruneProjectionItems(itemsById) {
  const nextItemsById = {}
  const now = Date.now()

  Object.entries(itemsById || {}).forEach(([id, item]) => {
    if (!item) {
      return
    }

    if (item.state === 'in_progress') {
      nextItemsById[id] = item
      return
    }

    if (!item.retainedUntil || item.retainedUntil > now) {
      nextItemsById[id] = item
    }
  })

  return nextItemsById
}

async function getDownloadsProjection() {
  const projection = await storage.getSession(DOWNLOADS_PROJECTION_KEY)
  if (!projection || typeof projection !== 'object') {
    return {
      seq: 0,
      updatedAt: 0,
      itemsById: {},
      removedIds: [],
      summary: {
        anyInProgress: false,
        anyInDangerous: false,
        downloadingNumber: 0,
        progress: -1
      }
    }
  }

  return {
    seq: typeof projection.seq === 'number' ? projection.seq : 0,
    updatedAt: typeof projection.updatedAt === 'number' ? projection.updatedAt : 0,
    itemsById: pruneProjectionItems(projection.itemsById && typeof projection.itemsById === 'object' ? projection.itemsById : {}),
    // removedIds 是单次写入的增量，沿用旧值会在每次写入时重复广播并不断累积
    removedIds: [],
    summary: projection.summary && typeof projection.summary === 'object' ? projection.summary : {
      anyInProgress: false,
      anyInDangerous: false,
      downloadingNumber: 0,
      progress: -1
    }
  }
}

async function setDownloadsProjection(projection) {
  const nextProjection = {
    ...projection,
    seq: (typeof projection.seq === 'number' ? projection.seq : 0) + 1,
    updatedAt: Date.now()
  }
  await storage.setSession(DOWNLOADS_PROJECTION_KEY, nextProjection)
  scheduleProjectionPrune(nextProjection.itemsById)
  return nextProjection
}

// 过期记录原本只在下次写入时清理，下载批量结束后会一直滞留在 session 存储中（Chrome 109–111 配额仅 1MB）。
// 最后一次写入后再等一个保留期，届时本次写入的已结束记录必然全部过期，重写一次即可清掉
function scheduleProjectionPrune(itemsById) {
  clearTimeout(state.projectionPruneTimer)
  state.projectionPruneTimer = null
  const hasRetainedItems = Object.values(itemsById || {}).some(item => item && item.state !== 'in_progress' && item.retainedUntil)
  if (!hasRetainedItems) {
    return
  }
  state.projectionPruneTimer = setTimeout(async () => {
    state.projectionPruneTimer = null
    try {
      await setDownloadsProjection(await getDownloadsProjection())
    } catch (error) {
      console.warn('Prune downloads projection failed:', error)
    }
  }, RECENT_DOWNLOAD_KEEP_MS + 100)
}

function getDownloadsSummary() {
  return {
    anyInProgress: state.anyInProgress,
    anyInDangerous: state.anyInDangerous,
    downloadingNumber: state.downloadingNumber,
    progress: state.progress
  }
}

async function rebuildProjectionFromActiveDownloads() {
  const activeItems = (await searchDownloads({ state: 'in_progress', orderBy: ['-startTime'] }))
    .map(item => prepareRuntimeDownloadItem(item))

  const itemsById = {}
  activeItems.forEach(item => {
    const projectionItem = pickProjectionItemFields(item)
    if (projectionItem) {
      itemsById[item.id] = projectionItem
    }
  })

  const projection = await getDownloadsProjection()
  projection.itemsById = itemsById
  projection.removedIds = []
  projection.summary = getDownloadsSummary()

  await setDownloadsProjection(projection)
  await syncActiveDownloadsAlarm(state.anyInProgress)
}

async function syncActiveDownloadsAlarm(hasActiveDownloads) {
  const nextScheduled = Boolean(hasActiveDownloads)
  if (state.alarmScheduled === nextScheduled) {
    return
  }

  const alarm = await chrome.alarms.get(ACTIVE_DOWNLOADS_ALARM)
  if (nextScheduled) {
    if (!alarm) {
      chrome.alarms.create(ACTIVE_DOWNLOADS_ALARM, { periodInMinutes: 0.5 })
    }
    state.alarmScheduled = true
    return
  }

  if (alarm) {
    await chrome.alarms.clear(ACTIVE_DOWNLOADS_ALARM)
  }
  state.alarmScheduled = false
}

function syncActiveDownloadsProgressTimer(hasActiveDownloads) {
  if (hasActiveDownloads) {
    if (!state.activeProgressTimer) {
      state.activeProgressTimer = setInterval(refreshActiveDownloadsProgressFromTimer, ACTIVE_DOWNLOADS_PROGRESS_INTERVAL_MS)
    }
    return
  }

  if (state.activeProgressTimer) {
    clearInterval(state.activeProgressTimer)
    state.activeProgressTimer = null
  }
}

async function refreshActiveDownloadsProgressFromTimer() {
  if (state.activeProgressRefreshInFlight) {
    return
  }

  state.activeProgressRefreshInFlight = true
  try {
    await refreshActiveDownloadsSummary({ skipProjectionUpdate: true })
  } catch (error) {
    console.error('Refresh active downloads progress error:', error)
  } finally {
    state.activeProgressRefreshInFlight = false
  }
}

function scheduleActiveDownloadsRefresh() {
  if (state.activeRefreshTimer) {
    return
  }

  state.activeRefreshTimer = setTimeout(async () => {
    state.activeRefreshTimer = null
    try {
      await refreshActiveDownloadsSummary()
    } catch (error) {
      console.error('Refresh active downloads summary error:', error)
    }
  }, 80)
}

function queueDownloadRefresh(id, events = {}) {
  if (typeof id !== 'number') {
    return
  }

  const pending = pendingDownloadUpdates.get(id) || {}
  pendingDownloadUpdates.set(id, {
    started: Boolean(pending.started || events.started),
    completed: Boolean(pending.completed || events.completed),
    warning: Boolean(pending.warning || events.warning)
  })
  if (state.itemRefreshTimer) {
    return
  }

  state.itemRefreshTimer = setTimeout(async () => {
    state.itemRefreshTimer = null
    try {
      await flushPendingDownloadUpdates()
    } catch (error) {
      console.error('Flush pending download updates error:', error)
    }
  }, 80)
}

async function flushPendingDownloadUpdates() {
  const updates = [...pendingDownloadUpdates]
  pendingDownloadUpdates.clear()

  if (!updates.length) {
    scheduleActiveDownloadsRefresh()
    return
  }

  const [projection, fetchedItems] = await Promise.all([
    getDownloadsProjection(),
    Promise.all(updates.map(([id]) => getDownloadById(id)))
  ])
  projection.removedIds = []

  const eventIdsToUnmark = []
  const warningNotificationIdsToClear = []
  const notificationsToDispatch = []

  for (let i = 0; i < updates.length; i++) {
    const [id, events] = updates[i]
    const item = fetchedItems[i]
    const projectionItem = pickProjectionItemFields(item)

    if (!item) {
      delete projection.itemsById[id]
      projection.removedIds.push(id)
      continue
    }

    if (projectionItem) {
      projection.itemsById[id] = projectionItem
    }

    if (item.state === 'in_progress' && events.started) {
      notificationsToDispatch.push({ type: 'started', item })
    }

    if (isDangerousDownload(item)) {
      if (events.warning) {
        notificationsToDispatch.push({ type: 'warning', item })
      }
    } else if (item.state === 'in_progress' || item.state === 'complete') {
      const warningId = `${item.id}-warning`
      eventIdsToUnmark.push(warningId)
      warningNotificationIdsToClear.push(warningId)
      if (item.state === 'complete' && events.completed) {
        notificationsToDispatch.push({ type: 'completed', item })
      }
    } else {
      const warningId = `${item.id}-warning`
      eventIdsToUnmark.push(`${item.id}-started`, `${item.id}-completed`, warningId)
      warningNotificationIdsToClear.push(warningId)
    }
  }

  await unmarkNotifiedDownloadEvents(eventIdsToUnmark)
  await clearActiveNotifications(warningNotificationIdsToClear)

  for (const notification of notificationsToDispatch) {
    if (notification.type === 'started') {
      await handleDownloadStartedNotification(notification.item)
    } else if (notification.type === 'warning') {
      await handleDownloadWarningNotification(notification.item)
    } else if (notification.type === 'completed') {
      await handleDownloadCompletedNotification(notification.item)
    }
  }

  projection.itemsById = pruneProjectionItems(projection.itemsById)
  clearScheduledActiveDownloadsRefresh()
  await refreshActiveDownloadsSummary({ projection })
  await setDownloadsProjection(projection)
}

function clearScheduledActiveDownloadsRefresh() {
  if (state.activeRefreshTimer) {
    clearTimeout(state.activeRefreshTimer)
    state.activeRefreshTimer = null
  }
}

async function refreshActiveDownloadsSummary(options = {}) {
  const activeItems = (await searchDownloads({ state: 'in_progress', orderBy: ['-startTime'] }))
    .map(item => prepareRuntimeDownloadItem(item))

  let anyInDangerous = false
  let greaterThanZeroNumber = 0
  let totalProgress = 0.0

  activeItems.forEach(item => {
    if (isDangerousDownload(item)) {
      anyInDangerous = true
    }

    const progress = getProgress(item)
    if (progress !== -1) {
      greaterThanZeroNumber++
      totalProgress += progress
    }
  })

  state.anyInProgress = activeItems.length > 0
  state.anyInDangerous = anyInDangerous
  state.downloadingNumber = activeItems.length
  state.progress = greaterThanZeroNumber > 0 ? totalProgress / greaterThanZeroNumber : -1

  handleDownloadingNumber(state.downloadingNumber)
  handleDangerousDownloading(anyInDangerous)
  await syncActiveDownloadsAlarm(state.anyInProgress)
  syncActiveDownloadsProgressTimer(state.anyInProgress)

  const { themeKey, iconColor, iconDownloadingColor } = await getResolvedIconAppearance()

  if (state.anyInProgress && iconColor && iconDownloadingColor) {
    icon.setRunningBrowserActionIcon(
      iconColor[themeKey],
      iconDownloadingColor[themeKey],
      true,
      state.progress
    )
  } else if (iconColor) {
    icon.restoreDefaultIcon(iconColor[themeKey])
  }

  const projection = options.projection || await getDownloadsProjection()
  projection.summary = getDownloadsSummary()
  if (!options.projection && !options.skipProjectionUpdate) {
    await setDownloadsProjection(projection)
  }
}

// 处理下载开始通知
async function handleDownloadStartedNotification(item) {
  const notificationId = item.id + '-started'
  if (!(await tryAcquireNotifiedDownloadEvent(notificationId))) {
    return
  }

  const notificationSettings = await getDownloadNotificationSettings(
    'download_started_notification',
    'download_started_tone'
  )

  if (notificationSettings.showNotification) {
    const level = await chrome.notifications.getPermissionLevel()
    if (level === 'granted') {
      const option = {
        type: 'basic',
        priority: 2,
        iconUrl: getNotificationIcon(),
        title: common.i18data.downloadStartedNotification,
        message: item.basename || item.url,
        buttons: [{ title: common.i18data.deleteNotification }]
      }

      if (notificationSettings.visible) {
        option.requireInteraction = true
      }

      const createdId = await createExtensionNotification(notificationId, option)
      await trackActiveNotification(createdId)
      closeNotification(createdId, option, notificationSettings.visible)
    }
  }

  if (notificationSettings.playTone) {
    playAudio('audio/start.mp3')
  }
}

// 处理下载完成通知
async function handleDownloadCompletedNotification(item) {
  const notificationId = item.id + '-completed'
  if (!(await tryAcquireNotifiedDownloadEvent(notificationId))) {
    return
  }

  const notificationSettings = await getDownloadNotificationSettings(
    'download_completed_notification',
    'download_completed_tone'
  )

  if (notificationSettings.showNotification) {
    const level = await chrome.notifications.getPermissionLevel()
    if (level === 'granted') {
      const option = {
        type: 'basic',
        priority: 2,
        iconUrl: getNotificationIcon(),
        title: common.i18data.downloadCompletedNotification,
        message: item.basename || item.url,
        buttons: [
          { title: common.i18data.openFile },
          { title: common.i18data.openFolderNotification }
        ]
      }

      if (notificationSettings.visible) {
        option.requireInteraction = true
      }

      const createdId = await createExtensionNotification(notificationId, option)
      await trackActiveNotification(createdId)
      closeNotification(createdId, option, notificationSettings.visible)
    }
  }

  if (notificationSettings.playTone) {
    playAudio('audio/completed.wav')
  }
}

// 处理下载警告通知
async function handleDownloadWarningNotification(item) {
  const notificationId = item.id + '-warning'
  if (!(await tryAcquireNotifiedDownloadEvent(notificationId))) {
    return
  }

  const notificationSettings = await getDownloadNotificationSettings(
    'download_warning_notification',
    'download_warning_tone'
  )

  if (notificationSettings.showNotification) {
    const level = await chrome.notifications.getPermissionLevel()
    if (level === 'granted') {
      const option = {
        type: 'basic',
        priority: 2,
        iconUrl: getNotificationIcon(),
        title: common.i18data.downloadWarnNotification,
        message: getDangerDescription(item),
        contextMessage: item.basename || item.url || '',
        buttons: [
          { title: common.i18data.dangerOpenAction },
          { title: common.i18data.dangerDiscard }
        ]
      }

      if (notificationSettings.visible) {
        option.requireInteraction = true
      }

      const createdId = await createExtensionNotification(notificationId, option)
      await trackActiveNotification(createdId)
      closeNotification(createdId, option, notificationSettings.visible)
    }
  }

  if (notificationSettings.playTone) {
    playAudio('audio/warning.mp3')
  }
}

async function getDownloadNotificationSettings(showKey, toneKey) {
  const settings = await storage.getMany([
    showKey,
    toneKey,
    'download_notification_remain_visible'
  ])

  return {
    showNotification: settings[showKey],
    playTone: settings[toneKey],
    visible: settings.download_notification_remain_visible
  }
}

function getDangerDescription(item) {
  switch (getDangerStatus(item)) {
    case 'scanning':
      return common.i18data.dangerScanningDescription
    case 'blocked':
      return common.i18data.dangerBlockedDescription
    case 'action_required':
      return common.i18data.dangerActionRequiredDescription
    default:
      return common.i18data.dangerDescription
  }
}

function invalidateIconAppearanceCache() {
  iconAppearanceCache = null
  iconAppearancePromise = null
}

async function getIconAppearanceSettings() {
  if (iconAppearanceCache) {
    return iconAppearanceCache
  }
  if (iconAppearancePromise) {
    return iconAppearancePromise
  }
  iconAppearancePromise = storage.getMany(ICON_APPEARANCE_KEYS).then(settings => {
    iconAppearanceCache = settings || {}
    iconAppearancePromise = null
    return iconAppearanceCache
  }).catch(error => {
    iconAppearancePromise = null
    throw error
  })
  return iconAppearancePromise
}

function resolveThemeKeyFromAppearance(appearance) {
  const uiTheme = appearance && appearance.ui_theme
  if (uiTheme) {
    return uiTheme.endsWith('-dark') ? 'dark' : 'light'
  }

  const theme = appearance && appearance.theme
  if (theme === 'dark' || theme === 'light') {
    return theme
  }

  if (state.systemTheme === 'dark' || state.systemTheme === 'light') {
    return state.systemTheme
  }

  const storedSystemTheme = appearance && appearance.system_theme
  if (storedSystemTheme === 'dark' || storedSystemTheme === 'light') {
    return storedSystemTheme
  }

  return 'light'
}

async function getResolvedIconAppearance() {
  const appearance = await getIconAppearanceSettings()
  return {
    themeKey: resolveThemeKeyFromAppearance(appearance),
    iconColor: appearance.icon_color,
    iconDownloadingColor: appearance.icon_downloading_color
  }
}

async function handleUiThemeChanged(themeName) {
  invalidateIconAppearanceCache()
  const { themeKey: fallbackThemeKey, iconColor, iconDownloadingColor } = await getResolvedIconAppearance()
  const themeKey = themeName ? (themeName.endsWith('-dark') ? 'dark' : 'light') : fallbackThemeKey

  if (state.anyInProgress && iconColor && iconDownloadingColor) {
    icon.setRunningBrowserActionIcon(
      iconColor[themeKey],
      iconDownloadingColor[themeKey],
      true,
      state.progress
    )
  } else if (iconColor) {
    icon.restoreDefaultIcon(iconColor[themeKey])
  }
}

async function handleSystemThemeChanged(themeName) {
  if (themeName !== 'dark' && themeName !== 'light') {
    return
  }

  state.systemTheme = themeName
  if (iconAppearanceCache) {
    iconAppearanceCache = { ...iconAppearanceCache, system_theme: themeName }
  }
  storage.set('system_theme', themeName)

  const appearance = await getIconAppearanceSettings()
  if (appearance.ui_theme || appearance.theme !== 'auto') {
    return
  }

  const { iconColor, iconDownloadingColor } = appearance
  if (state.anyInProgress && iconColor && iconDownloadingColor) {
    icon.setRunningBrowserActionIcon(
      iconColor[themeName],
      iconDownloadingColor[themeName],
      true,
      state.progress
    )
  } else if (iconColor) {
    icon.restoreDefaultIcon(iconColor[themeName])
  }
}

async function hasOffscreenDocument() {
  if (chrome.runtime.getContexts) {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    })
    return existingContexts.length > 0
  }

  const clientsList = await clients.matchAll()
  const offscreenUrl = chrome.runtime.getURL('offscreen.html')
  return clientsList.some((client) => client.url === offscreenUrl)
}

// 连续播放提示音时可能并发调用，共享同一次创建，避免重复 createDocument 报错
function ensureOffscreenDocument() {
  if (!offscreenDocumentPromise) {
    offscreenDocumentPromise = (async () => {
      if (await hasOffscreenDocument()) {
        return
      }
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK', 'MATCH_MEDIA'],
        justification: 'Play notification audio and observe system theme changes'
      })
    })().finally(() => {
      offscreenDocumentPromise = null
    })
  }
  return offscreenDocumentPromise
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function sendMessageToOffscreen(message, maxAttempts = 5, delayMs = 60) {
  let lastError = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await chrome.runtime.sendMessage(message)
    } catch (error) {
      lastError = error
      const errorMessage = error?.message || String(error)
      if (!errorMessage.includes('Could not establish connection')) {
        throw error
      }
      if (attempt < maxAttempts) {
        await sleep(delayMs)
      }
    }
  }

  throw lastError || new Error('Failed to deliver message to offscreen document')
}

// 播放音频（使用 Offscreen Document）
async function playAudio(audioFile) {
  try {
    await ensureOffscreenDocument()

    await sendMessageToOffscreen({
      type: 'play-audio',
      file: audioFile
    })
  } catch (error) {
    console.error('Play audio error:', error)
  }
}

function cancelNotificationCloseTimer(id) {
  const timer = notificationCloseTimers.get(id)
  if (timer) {
    clearTimeout(timer)
    notificationCloseTimers.delete(id)
  }
}

function getSystemNotificationIds() {
  return new Promise((resolve) => {
    chrome.notifications.getAll((notifications) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(null)
        return
      }
      resolve(new Set(Object.keys(notifications || {})))
    })
  })
}

function clearSystemNotification(id) {
  return new Promise((resolve) => {
    chrome.notifications.clear(id, (wasCleared) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve(false)
        return
      }
      resolve(Boolean(wasCleared))
    })
  })
}

// 关闭通知
async function closeNotification(id, option, visible) {
  if (!id) {
    return
  }

  cancelNotificationCloseTimer(id)
  const reservedTime = await storage.get('download_notification_reserved_time')

  if (reservedTime !== null && typeof reservedTime === 'number' && reservedTime >= 0) {
    const timer = setTimeout(async () => {
      notificationCloseTimers.delete(id)
      try {
        if (!(await isActiveNotification(id))) {
          return
        }

        const wasCleared = await clearSystemNotification(id)
        if (!wasCleared && (await isActiveNotification(id))) {
          const level = await chrome.notifications.getPermissionLevel()
          if (level === 'granted') {
            if (visible) {
              option.requireInteraction = false
            }
            const returnId = await createExtensionNotification(id, option)
            await clearSystemNotification(returnId)
          }
        }

        await removeActiveNotification(id)
      } catch (error) {
        console.warn('Auto close notification failed:', id, error)
      }
    }, reservedTime * 1000)

    notificationCloseTimers.set(id, timer)
  }
}

function getNotificationIcon() {
  return chrome.runtime.getURL('img/icon19.png')
}

async function createExtensionNotification(id, options) {
  return chrome.notifications.create(id, options)
}

function normalizeNotificationMaxCount(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) {
    return 3
  }
  // 0 means unlimited; otherwise clamp to a sane upper bound
  return Math.max(0, Math.min(50, Math.floor(number)))
}

function isProtectedNotificationId(id) {
  return typeof id === 'string' && (
    id.endsWith('-warning') ||
    id.startsWith(DOWNLOAD_CONFIRM_NOTIFICATION_PREFIX) ||
    id.startsWith(EXTERNAL_FAIL_NOTIFICATION_PREFIX)
  )
}

function enqueueNotifiedEventsOp(task) {
  notifiedEventsQueue = notifiedEventsQueue
    .catch(() => {})
    .then(task)
  return notifiedEventsQueue
}

function enqueueNotificationStackOp(task) {
  notificationStackQueue = notificationStackQueue
    .catch(() => {})
    .then(task)
  return notificationStackQueue
}

async function getStoredNotifiedEventIds() {
  const stored = await storage.getSession(NOTIFIED_EVENTS_KEY)
  return Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : []
}

async function tryAcquireNotifiedDownloadEvent(eventId) {
  if (!eventId) {
    return false
  }

  return enqueueNotifiedEventsOp(async () => {
    const events = await getStoredNotifiedEventIds()
    if (events.includes(eventId)) {
      return false
    }

    events.push(eventId)
    const trimmed = events.length > MAX_NOTIFIED_EVENTS
      ? events.slice(events.length - MAX_NOTIFIED_EVENTS)
      : events
    await storage.setSession(NOTIFIED_EVENTS_KEY, trimmed)
    return true
  })
}

async function unmarkNotifiedDownloadEvents(eventIds) {
  const targets = new Set((Array.isArray(eventIds) ? eventIds : [eventIds]).filter(Boolean))
  if (!targets.size) {
    return
  }

  await enqueueNotifiedEventsOp(async () => {
    const events = await getStoredNotifiedEventIds()
    const next = events.filter(id => !targets.has(id))
    if (next.length !== events.length) {
      await storage.setSession(NOTIFIED_EVENTS_KEY, next)
    }
  })
}

async function getStoredActiveNotificationIds() {
  const stored = await storage.getSession(ACTIVE_NOTIFICATIONS_KEY)
  return Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : []
}

async function trackActiveNotification(createdId) {
  if (!createdId) {
    return
  }

  await enqueueNotificationStackOp(async () => {
    const [storedIds, systemIds, maxCountRaw] = await Promise.all([
      getStoredActiveNotificationIds(),
      getSystemNotificationIds(),
      storage.get('download_notification_max_count')
    ])

    let activeIds = storedIds.filter(id => id !== createdId && (!systemIds || systemIds.has(id)))
    activeIds.push(createdId)

    const maxCount = normalizeNotificationMaxCount(maxCountRaw)
    if (maxCount > 0) {
      while (activeIds.length > maxCount) {
        const evictIndex = activeIds.findIndex(id => id !== createdId && !isProtectedNotificationId(id))
        if (evictIndex < 0) {
          break
        }
        const [evictedId] = activeIds.splice(evictIndex, 1)
        cancelNotificationCloseTimer(evictedId)
        await clearSystemNotification(evictedId)
      }
    }

    await storage.setSession(ACTIVE_NOTIFICATIONS_KEY, activeIds)
  })
}

async function removeActiveNotification(id) {
  if (!id) {
    return
  }

  cancelNotificationCloseTimer(id)
  await enqueueNotificationStackOp(async () => {
    const activeIds = await getStoredActiveNotificationIds()
    const next = activeIds.filter(itemId => itemId !== id)
    if (next.length !== activeIds.length) {
      await storage.setSession(ACTIVE_NOTIFICATIONS_KEY, next)
    }
  })
}

async function isActiveNotification(id) {
  if (!id) {
    return false
  }

  return enqueueNotificationStackOp(async () => {
    const activeIds = await getStoredActiveNotificationIds()
    return activeIds.includes(id)
  })
}

async function clearActiveNotifications(ids) {
  const targets = new Set((Array.isArray(ids) ? ids : [ids]).filter(Boolean))
  if (!targets.size) {
    return
  }

  const matchedIds = await enqueueNotificationStackOp(async () => {
    const activeIds = await getStoredActiveNotificationIds()
    const matched = activeIds.filter(id => targets.has(id))
    if (!matched.length) {
      return []
    }
    const next = activeIds.filter(id => !targets.has(id))
    await storage.setSession(ACTIVE_NOTIFICATIONS_KEY, next)
    return matched
  })

  for (const notificationId of matchedIds) {
    cancelNotificationCloseTimer(notificationId)
    await clearSystemNotification(notificationId)
  }
}

// 处理下载数量
function handleDownloadingNumber(num) {
  setBrowserBadge(num <= 0 ? 0 : num)
}

// 处理危险下载
function handleDangerousDownloading(anyInDangerous) {
  const normalized = Boolean(anyInDangerous)
  if (state.lastBadgeDanger === normalized) {
    return
  }
  state.lastBadgeDanger = normalized
  chrome.action.setBadgeBackgroundColor({
    color: normalized ? '#FF0000' : '#4285F4'
  })
}

// 设置 badge
function setBrowserBadge(number) {
  let text = ''
  if (number > 0) {
    if (number >= 1000) {
      text = '999+'
    } else {
      text = number.toString()
    }
  }
  if (state.lastBadgeText === text) {
    return
  }
  state.lastBadgeText = text
  chrome.action.setBadgeText({ text })
}

// 获取下载进度
function getProgress(item) {
  return item.totalBytes != null && item.totalBytes > 0 ?
    1.0 * item.bytesReceived / item.totalBytes : -1
}

function enqueueContextMenuUpdate(task) {
  contextMenuQueue = contextMenuQueue
    .catch(() => {})
    .then(task)
  return contextMenuQueue
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync' && areaName !== 'local') {
    return
  }

  if (
    ICON_APPEARANCE_KEYS.some(key => Object.prototype.hasOwnProperty.call(changes, key)) ||
    (areaName === 'sync' && Object.prototype.hasOwnProperty.call(changes, 'sync'))
  ) {
    invalidateIconAppearanceCache()
  }

  const syncModeChanged = areaName === 'sync' && Object.prototype.hasOwnProperty.call(changes, 'sync')
  const contextMenusChanged = Object.prototype.hasOwnProperty.call(changes, 'download_context_menus') ||
    Object.prototype.hasOwnProperty.call(changes, 'download_context_menu_contexts')
  const externalConfigChanged = Object.prototype.hasOwnProperty.call(changes, 'external_downloader_enabled') ||
    Object.prototype.hasOwnProperty.call(changes, 'external_downloader_profiles') ||
    Object.prototype.hasOwnProperty.call(changes, 'external_downloader_behavior')
  const externalLocalChanged = areaName === 'local' && (
    Object.prototype.hasOwnProperty.call(changes, 'external_downloader_runtime_status') ||
    Object.prototype.hasOwnProperty.call(changes, 'external_downloader_secrets')
  )
  const fileRoutingChanged = Object.prototype.hasOwnProperty.call(changes, 'download_file_routing_enabled')

  if (!contextMenusChanged && !externalConfigChanged && !externalLocalChanged && !fileRoutingChanged && !syncModeChanged) {
    return
  }

  ;(async () => {
    // 等待当前同步事件派发完成，确保 storage.js 中的 sync 缓存已完成更新
    await Promise.resolve()
    const useSync = await storage.getSyncPreference()
    const activeArea = useSync ? 'sync' : 'local'
    if (areaName !== activeArea && !syncModeChanged && !externalLocalChanged) {
      return
    }

    if (contextMenusChanged || externalConfigChanged || externalLocalChanged || syncModeChanged) {
      await syncAllContextMenus()
    }

    if (fileRoutingChanged || syncModeChanged) {
      await syncDownloadFileRoutingListener({ forceClearLazy: true })
    }
  })().catch(error => {
    console.warn('Sync background settings on storage change failed:', error)
  })
})

function normalizeContextMenuContexts(value) {
  const selected = Array.isArray(value)
    ? value.filter(menu => ALL_CONTEXT_DOWNLOAD_MENUS.includes(menu))
    : []
  const unique = [...new Set(selected)]
  return unique.length ? unique : [...ALL_CONTEXT_DOWNLOAD_MENUS]
}

async function getEnabledContextMenuContexts() {
  const contexts = await storage.get('download_context_menu_contexts')
  return normalizeContextMenuContexts(contexts)
}

function formatDownloadConfirmMessage(url) {
  const rawUrl = String(url || '').trim()
  if (!rawUrl) {
    return ''
  }

  let formatted = rawUrl
  try {
    const parsed = new URL(rawUrl)
    const segments = parsed.pathname.split('/').filter(Boolean)
    const fileSegment = segments.length ? decodeURIComponent(segments[segments.length - 1]) : ''
    if (fileSegment && parsed.hostname) {
      formatted = `${fileSegment} — ${parsed.hostname}`
    } else if (parsed.hostname) {
      formatted = `${parsed.hostname}${parsed.pathname || ''}`
    }
  } catch (error) {
    formatted = rawUrl
  }

  if (formatted.length > 180) {
    return `${formatted.slice(0, 177)}...`
  }
  return formatted
}

/**
 * 扩展主动发起的下载入口（右键菜单等）
 * 开启“下载前确认”时用通知确认，避免打断浏览器原生下载或破坏一次性链接
 * @param url {String}
 */
async function handleExtensionDownloadRequest(url) {
  const trimUrl = typeof url === 'string' ? url.trim() : ''
  if (!trimUrl) {
    return
  }

  if (await common.shouldConfirmBeforeDownload()) {
    await showDownloadConfirmNotification(trimUrl)
    return
  }

  await common.download(trimUrl)
}

async function showDownloadConfirmNotification(url) {
  const level = await chrome.notifications.getPermissionLevel()
  if (level !== 'granted') {
    // 无通知权限时转为打开扩展弹窗确认，避免静默绕过确认开关
    await storage.setSession(PENDING_POPUP_DOWNLOAD_CONFIRM_KEY, {
      url,
      createdAt: Date.now()
    })
    await openDangerDownloadUi()
    return
  }

  confirmNotificationSeq += 1
  const notificationId = `${DOWNLOAD_CONFIRM_NOTIFICATION_PREFIX}${Date.now()}-${confirmNotificationSeq}`
  await savePendingDownloadConfirm(notificationId, url)

  const option = {
    type: 'basic',
    priority: 2,
    iconUrl: getNotificationIcon(),
    title: common.i18data.downloadConfirmNotificationTitle,
    message: formatDownloadConfirmMessage(url),
    buttons: [
      { title: common.i18data.downloadConfirmNotificationConfirm },
      { title: common.i18data.downloadConfirmNotificationCancel }
    ],
    requireInteraction: true
  }

  const createdId = await createExtensionNotification(notificationId, option)
  await trackActiveNotification(createdId)
}

async function savePendingDownloadConfirm(notificationId, url) {
  const now = Date.now()
  const pending = await storage.getSession(PENDING_DOWNLOAD_CONFIRM_KEY)
  const next = {}
  if (pending && typeof pending === 'object') {
    Object.entries(pending).forEach(([key, entry]) => {
      if (entry && typeof entry.createdAt === 'number' && (now - entry.createdAt) < DOWNLOAD_CONFIRM_TTL_MS) {
        next[key] = entry
      }
    })
  }
  next[notificationId] = {
    url,
    createdAt: now
  }
  await storage.setSession(PENDING_DOWNLOAD_CONFIRM_KEY, next)
}

async function takePendingDownloadConfirm(notificationId) {
  const pending = await storage.getSession(PENDING_DOWNLOAD_CONFIRM_KEY)
  if (!pending || typeof pending !== 'object') {
    return null
  }

  const entry = pending[notificationId]
  const next = {...pending}
  delete next[notificationId]
  await storage.setSession(PENDING_DOWNLOAD_CONFIRM_KEY, next)

  if (!entry || typeof entry.url !== 'string') {
    return null
  }
  return entry.url
}

function formatExternalErrorForNotification(errorCode, detail) {
  switch (errorCode) {
    case ERROR_CODES.CONNECTION_REFUSED:
      return common.i18data.extErrConnectionRefused
    case ERROR_CODES.TIMEOUT:
      return common.i18data.extErrTimeout
    case ERROR_CODES.AUTH_FAILED:
      return common.i18data.extErrAuthFailed
    case ERROR_CODES.PROTOCOL_MISMATCH:
      return common.i18data.extErrProtocolMismatch
    case ERROR_CODES.PERMISSION_REVOKED:
      return common.i18data.extErrPermissionRevoked
    default:
      return detail || common.i18data.extErrRequestFailed
  }
}

async function savePendingExternalFallback(notificationId, payload) {
  const now = Date.now()
  const pending = await storage.getSession(PENDING_EXTERNAL_FALLBACK_KEY)
  const next = {}
  if (pending && typeof pending === 'object') {
    Object.entries(pending).forEach(([key, entry]) => {
      if (entry && typeof entry.createdAt === 'number' && (now - entry.createdAt) < DOWNLOAD_CONFIRM_TTL_MS) {
        next[key] = entry
      }
    })
  }
  next[notificationId] = {
    url: payload.url || '',
    profileId: payload.profileId || '',
    createdAt: now
  }
  await storage.setSession(PENDING_EXTERNAL_FALLBACK_KEY, next)
}

async function takePendingExternalFallback(notificationId) {
  const pending = await storage.getSession(PENDING_EXTERNAL_FALLBACK_KEY)
  if (!pending || typeof pending !== 'object') {
    return null
  }
  const entry = pending[notificationId]
  const next = { ...pending }
  delete next[notificationId]
  await storage.setSession(PENDING_EXTERNAL_FALLBACK_KEY, next)
  return entry && typeof entry === 'object' ? entry : null
}

async function handleExternalContextMenuSend(profileId, url, referrer) {
  const task = buildContextMenuTask(url, referrer)
  if (!task.url) {
    return
  }

  const snapshot = await getExternalDownloaderSnapshot()
  const result = await sendTasksToExternalProfile(profileId, [task], { fromContextMenu: true })
  if (result.shouldSyncMenus) {
    await syncAllContextMenus()
  }

  const targetName = (result.profile && result.profile.name) || common.i18data.extTitle
  if (!result.success) {
    const level = await chrome.notifications.getPermissionLevel()
    if (level !== 'granted') {
      return
    }
    confirmNotificationSeq += 1
    const notificationId = `${EXTERNAL_FAIL_NOTIFICATION_PREFIX}${Date.now()}-${confirmNotificationSeq}`
    await savePendingExternalFallback(notificationId, { url: task.url, profileId })

    const reason = formatExternalErrorForNotification(result.errorCode, result.errorMessage)
    const option = {
      type: 'basic',
      priority: 2,
      iconUrl: getNotificationIcon(),
      title: common.i18data.extSendFailedTitle.replace('{}', targetName),
      message: reason,
      buttons: [
        { title: common.i18data.extFallbackBrowserDownload },
        { title: common.i18data.extFixConfiguration }
      ],
      requireInteraction: true
    }
    const createdId = await createExtensionNotification(notificationId, option)
    await trackActiveNotification(createdId)
    return
  }

  if (snapshot.behavior.showNotification) {
    const level = await chrome.notifications.getPermissionLevel()
    if (level === 'granted') {
      confirmNotificationSeq += 1
      const notificationId = `${EXTERNAL_OK_NOTIFICATION_PREFIX}${Date.now()}-${confirmNotificationSeq}`
      const option = {
        type: 'basic',
        priority: 1,
        iconUrl: getNotificationIcon(),
        title: common.i18data.extSendSuccessTitle.replace('{}', targetName),
        message: task.filename || formatDownloadConfirmMessage(task.url)
      }
      const createdId = await createExtensionNotification(notificationId, option)
      await trackActiveNotification(createdId)
      closeNotification(createdId, option, false)
    }
  }
}

function createContextMenuItem(options) {
  return new Promise((resolve) => {
    chrome.contextMenus.create(options, () => {
      if (chrome.runtime && chrome.runtime.lastError) {
        console.warn('Create context menu failed:', options.id, chrome.runtime.lastError.message)
      }
      resolve()
    })
  })
}

// 统一同步上下文菜单（原生下载菜单 + 已验证外部下载器菜单）
async function syncAllContextMenus() {
  return enqueueContextMenuUpdate(async () => {
    const [browserMenusEnabled, menus, verifiedExternalProfiles] = await Promise.all([
      storage.get('download_context_menus'),
      getEnabledContextMenuContexts(),
      getVerifiedContextMenuProfiles()
    ])

    await new Promise((resolve) => {
      chrome.contextMenus.removeAll(() => {
        if (chrome.runtime && chrome.runtime.lastError) {
          console.error(chrome.runtime.lastError)
        }
        resolve()
      })
    })

    const contextMenuTitleKeyMap = {
      link: 'contextMenuDownloadLink',
      image: 'contextMenuDownloadImage',
      audio: 'contextMenuDownloadAudio',
      video: 'contextMenuDownloadVideo'
    }

    if (browserMenusEnabled) {
      await Promise.all(menus.map((menu) => {
        const titleKey = contextMenuTitleKeyMap[menu]
        const title = (titleKey && common.i18data[titleKey])
          ? common.i18data[titleKey]
          : common.i18data.prefixMenus + common.i18data[menu]
        return createContextMenuItem({
          id: 'download-' + menu,
          title,
          contexts: [menu]
        })
      }))
    }

    if (verifiedExternalProfiles.length === 1) {
      const target = verifiedExternalProfiles[0]
      await createContextMenuItem({
        id: `${EXTERNAL_CONTEXT_MENU_PREFIX}${target.id}`,
        title: common.i18data.extContextMenuSendSingle.replace('{}', target.name),
        contexts: menus
      })
    } else if (verifiedExternalProfiles.length > 1) {
      await createContextMenuItem({
        id: EXTERNAL_CONTEXT_MENU_PARENT,
        title: common.i18data.extContextMenuSendParent,
        contexts: menus
      })
      for (const target of verifiedExternalProfiles) {
        await createContextMenuItem({
          id: `${EXTERNAL_CONTEXT_MENU_PREFIX}${target.id}`,
          parentId: EXTERNAL_CONTEXT_MENU_PARENT,
          title: target.isDefault ? `★ ${target.name}` : target.name,
          contexts: menus
        })
      }
    }
  })
}
