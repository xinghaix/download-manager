<script>
  import { onMount, tick, untrack } from 'svelte'
  import { fade } from 'svelte/transition'
  import common from '../../utils/common'
  import storage from '../../utils/storage'
  import { deleteCachedFileIcon } from '../../utils/fileIconCache'
  import { isDangerousDownload } from '../../utils/downloadDanger'
  import {
    POPUP_HEADER_BUTTON_KEYS,
    normalizePopupHeaderButtons,
    normalizePopupHeaderButtonsOrder,
    getOrderedVisiblePopupHeaderButtons,
    isPopupHeaderButtonVisible
  } from '../../utils/popupHeaderButtons'
  import Icon from '../../components/Icon.svelte'
  import Tip from '../../components/Tip.svelte'
  import VirtualList from '../../components/VirtualList.svelte'
  import FloatingTooltip from '../../components/FloatingTooltip.svelte'
  import File from './File.svelte'
  import ExternalTaskItem from './ExternalTaskItem.svelte'
  import emptyStateUrl from '../../assets/empty-state.svg'
  import {
    DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR,
    getExternalPreset,
    isForwardableUrl,
    normalizeExternalBehavior,
    normalizeExternalProfiles
  } from '../../utils/externalDownloaders/presets'
  import { getExternalSecretsMap } from '../../utils/externalDownloaders/secrets'
  import {
    ERROR_CODES,
    getRuntimeStatusMap,
    isEffectiveStatusVerified,
    resolveEffectiveRuntimeStatus,
    VERIFICATION_STATUS
  } from '../../utils/externalDownloaders/health'
  import { ensureProfileOriginPermission } from '../../utils/externalDownloaders/permissions'
  import {
    controlExternalTaskBg,
    launchSchemeUri,
    openExternalOptionsTarget,
    pollExternalTasksBg,
    sendToExternalProfileBg,
    verifyExternalProfileBg
  } from '../../utils/externalDownloaders/client'

  const DOWNLOADS_PROJECTION_KEY = 'downloads_projection'
  const PENDING_POPUP_DOWNLOAD_CONFIRM_KEY = 'pending_popup_download_confirm'
  const DOWNLOAD_CONFIRM_TTL_MS = 24 * 60 * 60 * 1000
  const TOOLTIP_SHOW_AFTER = 700
  const ACTIVE_DOWNLOAD_POLL_INTERVAL_MS = 500
  const EXTERNAL_POLL_INTERVAL_MS = 1500
  const CHROME_DOWNLOAD_PAGE_URL = 'chrome://downloads'
  const POPUP_SETTINGS_KEYS = [
    'download_panel_page_size',
    'theme',
    'ui_theme_series',
    'ui_theme',
    'download_panel_theme',
    'close_tooltip',
    'left_click_file',
    'right_click_file',
    'left_click_url',
    'right_click_url',
    'show_download_url',
    'show_copy_url_button',
    'enable_animation',
    'show_download_progress',
    'delete_file_confirm',
    'popup_header_buttons_visible',
    'popup_header_buttons',
    'popup_header_buttons_order',
    'external_downloader_enabled',
    'external_downloader_profiles',
    'external_downloader_behavior'
  ]

  let cachedThemeData = null
  let themeDataPromise = null

  function loadThemeData() {
    if (cachedThemeData) {
      return Promise.resolve(cachedThemeData)
    }
    if (themeDataPromise) {
      return themeDataPromise
    }

    const themeUrl = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL)
      ? chrome.runtime.getURL('/theme/theme.json')
      : '/theme/theme.json'
    themeDataPromise = fetch(themeUrl)
      .then(response => response.json())
      .then(data => {
        cachedThemeData = data
        return data
      })
      .catch(error => {
        themeDataPromise = null
        throw error
      })
    return themeDataPromise
  }

  const i18data = common.i18data

  // 界面与设置状态
  let downloadPanelPageSize = $state({ width: 400, height: 420 })
  let searchContent = $state('')
  let downloadUrl = $state('')
  let downloadItems = $state([])
  let historyLoaded = $state(false)
  let showPopover = $state(false)
  let openDropdown = $state(null) // 'clear' | 'batch' | null
  let listScrollTop = $state(0)

  // 复制提示状态
  let tipPosition = $state({ x: 0, y: 0 })
  let showCopiedTip = $state(false)

  // 插件设置
  let closeTooltip = $state(true)
  let leftClickFile = $state(true)
  let leftClickUrl = $state(true)
  let rightClickFile = $state(true)
  let rightClickUrl = $state(true)
  let showDownloadUrl = $state(true)
  let showCopyUrlButtonSetting = $state(false)
  let enableAnimation = $state(false)
  let showDownloadProgress = $state(true)
  let deleteFileConfirm = $state(true)
  let popupHeaderButtonsVisible = $state(true)
  let popupHeaderButtons = $state([...POPUP_HEADER_BUTTON_KEYS])
  let popupHeaderButtonsOrder = $state([...POPUP_HEADER_BUTTON_KEYS])

  // 外部下载器状态
  let externalEnabled = $state(false)
  let externalProfiles = $state([])
  let externalBehavior = $state({ ...DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR })
  let externalSecretsMap = $state({})
  let externalRawStatusMap = $state({})
  let externalTasks = $state([])
  let sourceFilter = $state('all') // 'all' | 'browser' | profileId
  let externalAlertExpanded = $state(false)
  let externalFootExpanded = $state(false)
  let batchSelectMode = $state(false)
  let batchSelectedIds = $state([])
  let batchTargetProfileId = $state('')
  let newDownloadTargetId = $state('browser')
  let sentFlashIds = $state({})
  let sendMenu = $state({ visible: false, item: null, top: 0, left: 0 })
  let sendMenuRef = $state(null)
  let popupToast = $state({ visible: false, text: '', actionProfileId: '' })
  let popupToastTimer = null
  let externalPollTimer = null
  let externalPollInFlight = false

  const showCopyUrlButton = $derived(!showDownloadUrl || showCopyUrlButtonSetting)
  const listItemSize = $derived(showDownloadUrl ? 84 : 68)
  const visibleHeaderButtons = $derived(
    getOrderedVisiblePopupHeaderButtons(popupHeaderButtonsVisible, popupHeaderButtons, popupHeaderButtonsOrder)
  )
  const showNewDownloadBtn = $derived(isPopupHeaderButtonVisible(popupHeaderButtonsVisible, popupHeaderButtons, 'newDownload'))
  const showClearBtn = $derived(isPopupHeaderButtonVisible(popupHeaderButtonsVisible, popupHeaderButtons, 'clear'))
  const showBatchActionsBtn = $derived(isPopupHeaderButtonVisible(popupHeaderButtonsVisible, popupHeaderButtons, 'batchActions'))

  const enabledExternalProfiles = $derived(
    externalEnabled ? externalProfiles.filter(p => p && p.enabled) : []
  )
  const defaultExternalProfile = $derived(
    enabledExternalProfiles.find(p => p.isDefault) || enabledExternalProfiles[0] || null
  )
  const panelExternalProfiles = $derived(
    externalEnabled && externalBehavior.showExternalInList
      ? enabledExternalProfiles.filter(p => p.panelSyncCapable && p.showInPanel)
      : []
  )
  const sendOnlyExternalProfiles = $derived(
    externalEnabled ? enabledExternalProfiles.filter(p => !p.panelSyncCapable) : []
  )
  const externalProfileById = $derived.by(() => {
    const map = {}
    for (const p of externalProfiles) {
      map[p.id] = p
    }
    return map
  })
  const externalEffectiveStatusMap = $derived.by(() => {
    const map = {}
    for (const p of externalProfiles) {
      map[p.id] = resolveEffectiveRuntimeStatus(
        p,
        externalRawStatusMap[p.id],
        externalSecretsMap[p.id] || null
      )
    }
    return map
  })
  const duplicatePanelPresetMap = $derived.by(() => {
    const counts = {}
    for (const p of panelExternalProfiles) {
      counts[p.preset] = (counts[p.preset] || 0) + 1
    }
    const dupes = {}
    Object.entries(counts).forEach(([presetId, count]) => {
      if (count > 1) {
        dupes[presetId] = true
      }
    })
    return dupes
  })
  const verifiedPanelProfileIds = $derived(
    new Set(
      panelExternalProfiles
        .filter(p => externalEffectiveStatusMap[p.id]?.status === VERIFICATION_STATUS.VERIFIED)
        .map(p => p.id)
    )
  )
  const visibleExternalTasksPool = $derived(
    externalTasks.filter(t => t && verifiedPanelProfileIds.has(t.profileId))
  )
  const abnormalPanelProfiles = $derived(
    panelExternalProfiles.filter(p => externalEffectiveStatusMap[p.id]?.status !== VERIFICATION_STATUS.VERIFIED)
  )
  const canForwardExternal = $derived(enabledExternalProfiles.length > 0)
  const showCardExternalSend = $derived(canForwardExternal && externalBehavior.showCardButton)
  const showExternalBatchToggle = $derived(
    canForwardExternal && externalBehavior.enableBatchSelect && (sourceFilter === 'all' || sourceFilter === 'browser')
  )
  // 无第三方（未启用、无可用可进面板目标、或当前无外部任务且无异常）时默认彻底不展示分类栏
  const showSourceFilterBar = $derived(
    panelExternalProfiles.length > 0 && (visibleExternalTasksPool.length > 0 || abnormalPanelProfiles.length > 0)
  )
  const scopedAbnormalProfiles = $derived.by(() => {
    if (!showSourceFilterBar || sourceFilter === 'browser') {
      return []
    }
    if (sourceFilter === 'all') {
      return abnormalPanelProfiles
    }
    return abnormalPanelProfiles.filter(p => p.id === sourceFilter)
  })
  const batchSelectedIdSet = $derived(new Set(batchSelectedIds))

  // 确认弹窗状态
  let deleteConfirm = $state({
    visible: false,
    title: '',
    message: '',
    confirmText: '',
    action: null
  })
  let downloadConfirm = $state({
    visible: false,
    title: '',
    message: '',
    confirmText: '',
    url: '',
    afterDownload: null
  })

  // 全局单例 Tooltip 状态（Header 按钮 + 文件行操作按钮共用）
  let actionTooltip = $state({
    visible: false,
    content: '',
    triggerEl: null,
    placement: 'top'
  })

  // DOM 引用与浮层定位
  let virtualListRef = $state(null)
  let downloadBtnRef = $state(null)
  let clearBtnRef = $state(null)
  let batchBtnRef = $state(null)
  let textareaRef = $state(null)
  let dropdownMenuRef = $state(null)
  let popoverTop = $state(48)
  let popoverArrowLeft = $state(240)
  let dropdownPos = $state({ top: 48, left: 0, arrowLeft: 24, ready: false })

  // 非响应式内部状态（避免不必要的依赖追踪）
  let themeData = null
  let downloadItemIndexMap = new Map()
  let downloadUpdateVersion = 0
  let renderRequestId = 0
  let activeDownloadsPollTimer = null
  let activeDownloadsPollInFlight = false
  let visibleActiveDownloadIdsSignature = ''
  let visibleDownloadRange = { start: 0, end: -1 }
  let actionTooltipTimer = null

  // 派生状态
  const filteredDownloadItems = $derived.by(() => {
    const keyword = searchContent.trim().toLowerCase()
    if (!keyword) {
      return downloadItems
    }
    return downloadItems.filter(item => (item.searchKey || '').includes(keyword))
  })

  const filteredExternalTasks = $derived.by(() => {
    if (!showSourceFilterBar || sourceFilter === 'browser') {
      return []
    }
    const keyword = searchContent.trim().toLowerCase()
    return visibleExternalTasksPool.filter((task) => {
      if (sourceFilter !== 'all' && task.profileId !== sourceFilter) {
        return false
      }
      if (keyword && !(task.searchKey || '').includes(keyword)) {
        return false
      }
      return true
    })
  })

  const unifiedDisplayItems = $derived.by(() => {
    const includeBrowser = !showSourceFilterBar || sourceFilter === 'all' || sourceFilter === 'browser'
    const browserList = includeBrowser ? filteredDownloadItems : []
    const externalList = filteredExternalTasks

    if (!externalList.length) {
      return browserList
    }

    const rankOf = (item) => {
      if (item.__kind === 'external') {
        if (item.state === 'active') return 3
        if (item.state === 'paused') return 2
        return 1
      }
      if (item.state === 'in_progress') {
        return item.paused ? 2 : 3
      }
      return 1
    }

    const timeOf = (item) => {
      if (typeof item.startTime === 'number') {
        return Number.isFinite(item.startTime) ? item.startTime : 0
      }
      if (typeof item.startTime === 'string') {
        const parsed = Date.parse(item.startTime)
        return Number.isNaN(parsed) ? 0 : parsed
      }
      return 0
    }

    const orderOf = (item) => (
      typeof item.serverOrder === 'number' && Number.isFinite(item.serverOrder)
        ? item.serverOrder
        : Number.MAX_SAFE_INTEGER
    )

    const combined = browserList.length ? [...browserList, ...externalList] : [...externalList]
    return combined.sort((a, b) => {
      const rankDiff = rankOf(b) - rankOf(a)
      if (rankDiff !== 0) {
        return rankDiff
      }
      const timeDiff = timeOf(b) - timeOf(a)
      if (timeDiff !== 0) {
        return timeDiff
      }
      return orderOf(a) - orderOf(b)
    })
  })

  const openDownloadPopoverWidth = $derived(
    Math.max(Number(downloadPanelPageSize.width) - 8, 280)
  )

  const inProgressDownloadItems = $derived(
    downloadItems.filter(item => item && item.state === 'in_progress')
  )
  const pausableDownloadItems = $derived(
    inProgressDownloadItems.filter(item => !item.paused)
  )
  const resumableDownloadItems = $derived(
    downloadItems.filter(item => {
      if (!item) {
        return false
      }
      if (item.state === 'in_progress') {
        return Boolean(item.paused) && item.canResume !== false
      }
      return item.state === 'interrupted' && item.canResume === true
    })
  )
  const hasPausableDownloads = $derived(pausableDownloadItems.length > 0)
  const hasResumableDownloads = $derived(resumableDownloadItems.length > 0)
  const hasCancelableDownloads = $derived(inProgressDownloadItems.length > 0)

  // 组件初始化即并发预取，消除串行 IPC 瀑布
  const bootstrapStartVersion = downloadUpdateVersion
  const bootstrapPromise = Promise.all([
    loadThemeData().catch(error => {
      console.warn('Load theme.json failed:', error)
      return null
    }),
    storage.getMany(POPUP_SETTINGS_KEYS),
    storage.getManySession([DOWNLOADS_PROJECTION_KEY, PENDING_POPUP_DOWNLOAD_CONFIRM_KEY]),
    queryDownloadsSnapshot(),
    getExternalSecretsMap().catch(() => ({})),
    getRuntimeStatusMap().catch(() => ({}))
  ])

  // 自动调整下拉菜单位置
  $effect(() => {
    const active = openDropdown
    const menuEl = dropdownMenuRef
    const triggerEl = active === 'clear' ? clearBtnRef : (active === 'batch' ? batchBtnRef : null)
    if (!active || !menuEl || !triggerEl) {
      dropdownPos.ready = false
      return
    }

    const triggerRect = triggerEl.getBoundingClientRect()
    const menuWidth = menuEl.offsetWidth || 120
    const vw = window.innerWidth
    const margin = 6
    const triggerCenterX = triggerRect.left + triggerRect.width / 2
    const nextLeft = Math.max(margin, Math.min(triggerCenterX - menuWidth / 2, vw - menuWidth - margin))
    const nextArrowLeft = Math.max(12, Math.min(triggerCenterX - nextLeft, menuWidth - 12))

    dropdownPos = {
      top: Math.round(triggerRect.bottom + 8),
      left: Math.round(nextLeft),
      arrowLeft: Math.round(nextArrowLeft),
      ready: true
    }
  })

  // 当搜索词变化时，同步当前可见的活动下载轮询
  $effect(() => {
    void searchContent
    untrack(() => syncActiveDownloadsPolling())
  })

  onMount(() => {
    let disposed = false

    const runtimeMessageListener = (message) => {
      if (typeof message !== 'string') {
        return
      }
      let received
      try {
        received = JSON.parse(message)
      } catch {
        return
      }
      if (received.type === 'ui_theme_changed') {
        setTheme(received.data)
      }
    }
    chrome.runtime.onMessage.addListener(runtimeMessageListener)

    const storageChangeListener = (changes, areaName) => {
      if (areaName === 'session') {
        const projectionChange = changes[DOWNLOADS_PROJECTION_KEY]
        if (projectionChange && projectionChange.newValue) {
          applyDownloadsProjection(projectionChange.newValue)
        }
      }

      if (changes.close_tooltip) {
        closeTooltip = Boolean(changes.close_tooltip.newValue)
        if (closeTooltip) {
          hideActionTooltip()
        }
      }

      if (changes.show_download_progress) {
        const nextValue = changes.show_download_progress.newValue
        showDownloadProgress = typeof nextValue === 'boolean' ? nextValue : true
        syncActiveDownloadsPolling()
      }

      if (changes.show_download_url) {
        const nextValue = changes.show_download_url.newValue
        showDownloadUrl = typeof nextValue === 'boolean' ? nextValue : true
      }

      if (changes.show_copy_url_button) {
        const nextValue = changes.show_copy_url_button.newValue
        showCopyUrlButtonSetting = Boolean(nextValue)
      }

      if (changes.delete_file_confirm) {
        const nextValue = changes.delete_file_confirm.newValue
        deleteFileConfirm = typeof nextValue === 'boolean' ? nextValue : true
      }

      if (changes.popup_header_buttons_visible) {
        const nextValue = changes.popup_header_buttons_visible.newValue
        popupHeaderButtonsVisible = typeof nextValue === 'boolean' ? nextValue : true
        if (!popupHeaderButtonsVisible) {
          closeOpenDownloadPopover()
          openDropdown = null
        }
      }

      if (changes.popup_header_buttons_order) {
        popupHeaderButtonsOrder = normalizePopupHeaderButtonsOrder(changes.popup_header_buttons_order.newValue)
        popupHeaderButtons = normalizePopupHeaderButtons(popupHeaderButtons, popupHeaderButtonsOrder)
      }

      if (changes.popup_header_buttons) {
        popupHeaderButtons = normalizePopupHeaderButtons(changes.popup_header_buttons.newValue, popupHeaderButtonsOrder)
        if (!popupHeaderButtons.includes('newDownload') && showPopover) {
          closeOpenDownloadPopover()
        }
        if (openDropdown === 'clear' && !popupHeaderButtons.includes('clear')) {
          openDropdown = null
        }
        if (openDropdown === 'batch' && !popupHeaderButtons.includes('batchActions')) {
          openDropdown = null
        }
      }

      if (changes.external_downloader_enabled) {
        externalEnabled = Boolean(changes.external_downloader_enabled.newValue)
        syncExternalPolling()
      }
      if (changes.external_downloader_profiles) {
        externalProfiles = normalizeExternalProfiles(changes.external_downloader_profiles.newValue)
        syncExternalTargetSelections()
        syncExternalPolling()
      }
      if (changes.external_downloader_behavior) {
        externalBehavior = normalizeExternalBehavior(changes.external_downloader_behavior.newValue)
        syncExternalPolling()
      }
      if (areaName === 'local' && changes.external_downloader_runtime_status) {
        getRuntimeStatusMap().then(map => {
          externalRawStatusMap = map
          syncExternalPolling()
        }).catch(() => {})
      }
      if (areaName === 'local' && changes.external_downloader_secrets) {
        getExternalSecretsMap().then(map => {
          externalSecretsMap = map
        }).catch(() => {})
      }
    }
    chrome.storage.onChanged.addListener(storageChangeListener)

    const darkModeMediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
    const darkModeChangeListener = async (e) => {
      const settings = await storage.getMany(['theme', 'ui_theme_series', 'ui_theme'])
      if (settings.theme !== 'auto') {
        return
      }
      if (settings.ui_theme_series && themeData && themeData[`${settings.ui_theme_series}-${e.matches ? 'dark' : 'light'}`]) {
        setTheme(`${settings.ui_theme_series}-${e.matches ? 'dark' : 'light'}`)
        return
      }
      if (!settings.ui_theme) {
        setTheme(e.matches ? 'dark' : 'light')
      }
    }
    if (darkModeMediaQuery) {
      darkModeMediaQuery.addEventListener('change', darkModeChangeListener)
    }

    const visibilityChangeListener = () => {
      if (document.hidden) {
        stopActiveDownloadsPolling()
        stopExternalPolling()
      } else {
        syncActiveDownloadsPolling()
        syncExternalPolling()
      }
    }
    document.addEventListener('visibilitychange', visibilityChangeListener)

    const keydownListener = (event) => {
      if (event.key !== 'Escape') {
        return
      }
      if (downloadConfirm.visible) {
        cancelDownloadConfirm()
      } else if (deleteConfirm.visible) {
        cancelDeleteConfirm()
      } else if (sendMenu.visible) {
        closeSendMenu()
      } else if (showPopover) {
        closeOpenDownloadPopover()
      } else if (openDropdown) {
        openDropdown = null
      }
    }
    window.addEventListener('keydown', keydownListener)

    const pointerDownListener = (event) => {
      const target = event.target
      if (sendMenu.visible && sendMenuRef && !sendMenuRef.contains(target)) {
        closeSendMenu()
      }
      if (!openDropdown) {
        return
      }
      if (
        (dropdownMenuRef && dropdownMenuRef.contains(target)) ||
        (clearBtnRef && clearBtnRef.contains(target)) ||
        (batchBtnRef && batchBtnRef.contains(target))
      ) {
        return
      }
      openDropdown = null
    }
    window.addEventListener('mousedown', pointerDownListener)

    ;(async () => {
      const [loadedThemeData, settings, sessionData, snapshotItems, loadedSecrets, loadedStatuses] = await bootstrapPromise
      if (disposed) {
        return
      }

      checkPageSize(settings.download_panel_page_size)
      themeData = loadedThemeData
      if (themeData) {
        setTheme(resolveThemeNameFromSettings(settings))
      }

      closeTooltip = typeof settings.close_tooltip === 'boolean' ? settings.close_tooltip : true
      leftClickFile = typeof settings.left_click_file === 'boolean' ? settings.left_click_file : true
      rightClickFile = typeof settings.right_click_file === 'boolean' ? settings.right_click_file : true
      leftClickUrl = typeof settings.left_click_url === 'boolean' ? settings.left_click_url : true
      rightClickUrl = typeof settings.right_click_url === 'boolean' ? settings.right_click_url : true
      showDownloadUrl = typeof settings.show_download_url === 'boolean' ? settings.show_download_url : true
      showCopyUrlButtonSetting = Boolean(settings.show_copy_url_button)
      enableAnimation = Boolean(settings.enable_animation)
      showDownloadProgress = typeof settings.show_download_progress === 'boolean' ? settings.show_download_progress : true
      deleteFileConfirm = typeof settings.delete_file_confirm === 'boolean' ? settings.delete_file_confirm : true
      popupHeaderButtonsVisible = typeof settings.popup_header_buttons_visible === 'boolean' ? settings.popup_header_buttons_visible : true
      popupHeaderButtonsOrder = normalizePopupHeaderButtonsOrder(settings.popup_header_buttons_order)
      popupHeaderButtons = normalizePopupHeaderButtons(settings.popup_header_buttons, popupHeaderButtonsOrder)

      externalEnabled = Boolean(settings.external_downloader_enabled)
      externalProfiles = normalizeExternalProfiles(settings.external_downloader_profiles)
      externalBehavior = normalizeExternalBehavior(settings.external_downloader_behavior)
      externalSecretsMap = loadedSecrets || {}
      externalRawStatusMap = loadedStatuses || {}
      syncExternalTargetSelections()

      const preparedItems = []
      if (Array.isArray(snapshotItems)) {
        snapshotItems.forEach(item => {
          if (!item) {
            return
          }
          prepareDownloadItem(item)
          preparedItems.push(item)
        })
      }
      downloadItems = preparedItems
      rebuildDownloadItemIndexMap(preparedItems)
      historyLoaded = true

      const projection = downloadUpdateVersion !== bootstrapStartVersion
        ? await storage.getSession(DOWNLOADS_PROJECTION_KEY)
        : (sessionData && sessionData[DOWNLOADS_PROJECTION_KEY])
      if (disposed) {
        return
      }
      applyDownloadsProjection(projection, { allowInsertStates: ['in_progress'] })
      syncActiveDownloadsPolling()
      syncExternalPolling(true)

      try {
        const pendingConfirm = sessionData && sessionData[PENDING_POPUP_DOWNLOAD_CONFIRM_KEY]
        if (pendingConfirm) {
          await storage.removeSession(PENDING_POPUP_DOWNLOAD_CONFIRM_KEY)
          const pendingUrl = typeof pendingConfirm.url === 'string' ? pendingConfirm.url.trim() : ''
          const isFresh = typeof pendingConfirm.createdAt !== 'number'
            || (Date.now() - pendingConfirm.createdAt) < DOWNLOAD_CONFIRM_TTL_MS
          if (!disposed && pendingUrl && isFresh) {
            openDownloadConfirm({
              title: i18data.downloadConfirmTitle,
              message: i18data.downloadConfirmMessage.replace('{}', pendingUrl),
              confirmText: i18data.downloadConfirmButton,
              url: pendingUrl,
              afterDownload: async (downloadId) => {
                if (downloadId !== null) {
                  await render()
                }
              }
            })
          }
        }
      } catch (error) {
        console.warn('Consume pending popup download confirm failed:', error)
      }
    })()

    return () => {
      disposed = true
      chrome.runtime.onMessage.removeListener(runtimeMessageListener)
      chrome.storage.onChanged.removeListener(storageChangeListener)
      window.removeEventListener('keydown', keydownListener)
      window.removeEventListener('mousedown', pointerDownListener)
      if (darkModeMediaQuery) {
        darkModeMediaQuery.removeEventListener('change', darkModeChangeListener)
      }
      document.removeEventListener('visibilitychange', visibilityChangeListener)
      hideActionTooltip()
      stopActiveDownloadsPolling()
      stopExternalPolling()
      if (popupToastTimer) {
        clearTimeout(popupToastTimer)
      }
    }
  })

  function applyDownloadsProjection(projection, options = {}) {
    if (!projection || typeof projection !== 'object') {
      return
    }

    downloadUpdateVersion++

    const removedIds = Array.isArray(projection.removedIds) ? projection.removedIds : []
    const removedIdSet = new Set(removedIds)
    removeItemsByIds(removedIds)

    const itemsById = projection.itemsById && typeof projection.itemsById === 'object'
      ? projection.itemsById
      : {}

    const now = Date.now()
    const newItems = []
    Object.values(itemsById).forEach(item => {
      if (!item || removedIdSet.has(item.id)) {
        return
      }
      // 后台只在下次写入投影时才清理过期的已结束记录，会话存储中可能残留上千条旧项
      if (item.state !== 'in_progress' && item.retainedUntil && item.retainedUntil <= now) {
        return
      }
      const newItem = upsertDownloadItem(item, options)
      if (newItem) {
        newItems.push(newItem)
      }
    })
    insertDownloadItems(newItems)

    syncActiveDownloadsPolling()
  }

  function resolveThemeNameFromSettings(settings) {
    const theme = settings && settings.theme
    let effectiveMode
    if (theme === 'dark' || theme === 'light') {
      effectiveMode = theme
    } else {
      effectiveMode = common.isInDarkMode() ? 'dark' : 'light'
    }

    const uiThemeSeries = settings && settings.ui_theme_series
    const uiTheme = settings && settings.ui_theme
    if (uiThemeSeries && themeData && themeData[`${uiThemeSeries}-${effectiveMode}`]) {
      return `${uiThemeSeries}-${effectiveMode}`
    }

    if (uiTheme && themeData && themeData[uiTheme]) {
      return uiTheme
    }

    let downloadPanelTheme = settings && settings.download_panel_theme
    if (downloadPanelTheme !== 'dark' && downloadPanelTheme !== 'light') {
      downloadPanelTheme = effectiveMode
    }
    return downloadPanelTheme
  }

  function clearActionTooltipTimer() {
    if (actionTooltipTimer) {
      clearTimeout(actionTooltipTimer)
      actionTooltipTimer = null
    }
  }

  function showActionTooltip(triggerEl, content, placement = 'top') {
    if (closeTooltip || !triggerEl || !content) {
      return
    }
    clearActionTooltipTimer()
    if (actionTooltip.visible) {
      actionTooltip = {
        visible: true,
        content,
        triggerEl,
        placement
      }
      return
    }
    actionTooltipTimer = setTimeout(() => {
      actionTooltipTimer = null
      if (!closeTooltip && triggerEl.isConnected) {
        actionTooltip = {
          visible: true,
          content,
          triggerEl,
          placement
        }
      }
    }, TOOLTIP_SHOW_AFTER)
  }

  function hideActionTooltip() {
    clearActionTooltipTimer()
    if (actionTooltip.visible) {
      actionTooltip = {
        ...actionTooltip,
        visible: false
      }
    }
  }

  function onHeaderBtnEnter(event, text) {
    if (closeTooltip || !event?.currentTarget || openDropdown || showPopover) {
      return
    }
    showActionTooltip(event.currentTarget, text, 'bottom')
  }

  function checkPageSize(pageSize) {
    if (pageSize) {
      let width = Number(pageSize.width)
      if (width < 380) {
        width = 380
      }
      if (width > 800) {
        width = 800
      }

      let height = Number(pageSize.height)
      if (height < 300) {
        height = 300
      }
      if (height > 600) {
        height = 600
      }

      downloadPanelPageSize = { width, height }
    }
  }

  function getItem(id) {
    const index = downloadItemIndexMap.get(id)
    if (typeof index === 'number') {
      return downloadItems[index] || null
    }
    return null
  }

  // 传入赋值前的原始数组可避免经 $state 代理遍历，否则会为每一项创建响应式代理
  function rebuildDownloadItemIndexMap(items = downloadItems) {
    downloadItemIndexMap = new Map(items.map((item, i) => [item.id, i]))
  }

  function removeItemById(id) {
    removeItemsByIds([id])
  }

  // 批量清除时 removedIds 可能包含数千个 ID，必须一次性过滤，逐个删除会导致 O(删除数 × 列表长度)
  function removeItemsByIds(ids) {
    ids.forEach(id => deleteCachedFileIcon(id))
    if (!ids.some(id => downloadItemIndexMap.has(id))) {
      return
    }
    const idSet = new Set(ids)
    const nextItems = downloadItems.filter(item => !idSet.has(item.id))
    downloadItems = nextItems
    rebuildDownloadItemIndexMap(nextItems)
  }

  function prepareDownloadItem(item, options = {}) {
    const recomputeBasename = options.recomputeBasename !== false

    if (recomputeBasename || !item.basename) {
      common.beforeHandler(item)
      const nextSearchKey = (item.basename || '').toLowerCase()
      if (item.searchKey !== nextSearchKey) {
        item.searchKey = nextSearchKey
      }
    }

    const now = Date.now()
    if (typeof item.previousBytesReceived !== 'number') {
      item.previousBytesReceived = item.bytesReceived || 0
    }
    if (typeof item.previousMetricsUpdatedAt !== 'number') {
      item.previousMetricsUpdatedAt = now
    }
    if (typeof item.downloadMetricsUpdatedAt !== 'number') {
      item.downloadMetricsUpdatedAt = now
    }
    if (typeof item.downloadSpeedBytesPerSecond !== 'number') {
      item.downloadSpeedBytesPerSecond = null
    }
    const nextError = item.error || null
    if (item.error !== nextError) {
      item.error = nextError
    }
    const nextEstimatedEndTime = item.estimatedEndTime || null
    if (item.estimatedEndTime !== nextEstimatedEndTime) {
      item.estimatedEndTime = nextEstimatedEndTime
    }
    const nextEndTime = item.endTime || null
    if (item.endTime !== nextEndTime) {
      item.endTime = nextEndTime
    }
    const nextExists = typeof item.exists === 'boolean' ? item.exists : true
    if (item.exists !== nextExists) {
      item.exists = nextExists
    }
    const nextPaused = Boolean(item.paused)
    if (item.paused !== nextPaused) {
      item.paused = nextPaused
    }
  }

  function calculateDownloadSpeed(previousBytesReceived, nextBytesReceived, previousMetricsUpdatedAt, now, item) {
    if (!item || item.state !== 'in_progress' || item.paused) {
      return 0
    }

    const elapsedSeconds = (now - previousMetricsUpdatedAt) / 1000
    const bytesDelta = nextBytesReceived - previousBytesReceived
    if (elapsedSeconds <= 0 || bytesDelta <= 0) {
      return 0
    }

    return bytesDelta / elapsedSeconds
  }

  function mergeDownloadItem(target, source) {
    const previousBytesReceived = target.bytesReceived || 0
    const previousMetricsUpdatedAt = target.downloadMetricsUpdatedAt || Date.now()
    const nextBytesReceived = source.bytesReceived || 0
    const now = Date.now()
    const pathChanged = target.filename !== source.filename ||
      target.url !== source.url ||
      target.finalUrl !== source.finalUrl

    Object.keys(source).forEach(key => {
      const nextValue = source[key]
      if (target[key] !== nextValue) {
        target[key] = nextValue
      }
    })

    prepareDownloadItem(target, {
      recomputeBasename: pathChanged
    })

    if (target.previousBytesReceived !== previousBytesReceived) {
      target.previousBytesReceived = previousBytesReceived
    }
    if (target.previousMetricsUpdatedAt !== previousMetricsUpdatedAt) {
      target.previousMetricsUpdatedAt = previousMetricsUpdatedAt
    }
    target.downloadMetricsUpdatedAt = now
    const nextSpeed = calculateDownloadSpeed(
      previousBytesReceived,
      nextBytesReceived,
      previousMetricsUpdatedAt,
      now,
      target
    )
    if (target.downloadSpeedBytesPerSecond !== nextSpeed) {
      target.downloadSpeedBytesPerSecond = nextSpeed
    }
  }

  // 一次性合并两个按 startTime 降序的列表；逐项 splice 进代理数组再重建索引是 O(新增数 × 列表长度)
  function insertDownloadItems(items) {
    if (!items.length) {
      return
    }
    items.sort((a, b) => (a.startTime < b.startTime ? 1 : (a.startTime > b.startTime ? -1 : 0)))
    const current = downloadItems
    const merged = []
    let i = 0
    items.forEach(item => {
      while (i < current.length && item.startTime < current[i].startTime) {
        merged.push(current[i++])
      }
      merged.push(item)
    })
    while (i < current.length) {
      merged.push(current[i++])
    }
    downloadItems = merged
    rebuildDownloadItemIndexMap(merged)
  }

  // 已存在则合并并返回 null；否则返回需要由调用方批量插入的新项
  function upsertDownloadItem(item, options = {}) {
    prepareDownloadItem(item)
    const target = getItem(item.id)
    if (target) {
      mergeDownloadItem(target, item)
      return null
    }

    if (Array.isArray(options.allowInsertStates) && !options.allowInsertStates.includes(item.state)) {
      return null
    }

    return item
  }

  async function queryDownloadsSnapshot(query = null) {
    if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.search) {
      if (query && Array.isArray(query.ids)) {
        const validIds = query.ids.filter(id => typeof id === 'number')
        const results = await Promise.all(
          validIds.map(id => new Promise(resolve => {
            chrome.downloads.search({ id }, items => {
              if (chrome.runtime && chrome.runtime.lastError) {
                resolve(null)
                return
              }
              const item = items && items[0]
              if (!item) {
                resolve(null)
                return
              }
              common.beforeHandler(item)
              resolve(item)
            })
          }))
        )
        return results.filter(Boolean)
      }

      const searchQuery = query ? { ...query } : { orderBy: ['-startTime'] }
      if (!searchQuery.orderBy) {
        searchQuery.orderBy = ['-startTime']
      }
      return await new Promise(resolve => {
        chrome.downloads.search(searchQuery, items => {
          if ((chrome.runtime && chrome.runtime.lastError) || !Array.isArray(items)) {
            resolve([])
            return
          }
          items.forEach(item => {
            if (item) {
              common.beforeHandler(item)
            }
          })
          resolve(items.filter(Boolean))
        })
      })
    }

    return await requestDownloadSnapshot(query)
  }

  async function requestDownloadSnapshot(query = null) {
    if (!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage)) {
      return []
    }

    return await new Promise(resolve => {
      chrome.runtime.sendMessage(JSON.stringify({
        type: 'download_snapshot_request',
        data: query
      }), response => {
        if (chrome.runtime.lastError || !response || !response.success || !Array.isArray(response.data)) {
          resolve([])
          return
        }
        resolve(response.data)
      })
    })
  }

  async function render() {
    const requestId = ++renderRequestId
    const startVersion = downloadUpdateVersion
    const [projection, items] = await Promise.all([
      storage.getSession(DOWNLOADS_PROJECTION_KEY),
      queryDownloadsSnapshot()
    ])

    if (requestId !== renderRequestId) {
      return
    }

    if (downloadUpdateVersion !== startVersion) {
      setTimeout(() => {
        if (requestId === renderRequestId) {
          render()
        }
      }, 0)
      return
    }

    const prepared = []
    items.forEach(item => {
      if (!item) {
        return
      }
      prepareDownloadItem(item)
      prepared.push(item)
    })
    downloadItems = prepared
    rebuildDownloadItemIndexMap(prepared)
    historyLoaded = true
    applyDownloadsProjection(projection)
    syncActiveDownloadsPolling()
  }

  function handleScrollerUpdate(renderStart, renderEnd, visibleStartIndex, visibleEndIndex) {
    const start = Number.isFinite(visibleStartIndex) ? Math.max(visibleStartIndex, 0) : 0
    const end = Number.isFinite(visibleEndIndex) ? Math.max(visibleEndIndex, -1) : -1
    visibleDownloadRange = { start, end }
    untrack(() => syncActiveDownloadsPolling())
  }

  function handleListScroll(scrollTop) {
    listScrollTop = scrollTop
    hideActionTooltip()
  }

  function getVisibleActiveDownloadIds() {
    if (!showDownloadProgress) {
      return []
    }

    const visibleItems = unifiedDisplayItems.slice(
      visibleDownloadRange.start,
      visibleDownloadRange.end + 1
    )

    return visibleItems
      .filter(item => item && item.__kind !== 'external' && typeof item.id === 'number' && item.state === 'in_progress' && !isDangerousDownload(item))
      .map(item => item.id)
  }

  function syncActiveDownloadsPolling() {
    const visibleActiveDownloadIds = getVisibleActiveDownloadIds()
    const signature = visibleActiveDownloadIds.join(',')
    const shouldPoll = visibleActiveDownloadIds.length > 0 && !document.hidden
    if (signature === visibleActiveDownloadIdsSignature && Boolean(activeDownloadsPollTimer) === shouldPoll) {
      return
    }

    visibleActiveDownloadIdsSignature = signature
    if (shouldPoll) {
      startActiveDownloadsPolling()
    } else {
      stopActiveDownloadsPolling()
    }
  }

  function startActiveDownloadsPolling() {
    if (activeDownloadsPollTimer) {
      return
    }

    activeDownloadsPollTimer = setInterval(() => {
      pollActiveDownloads()
    }, ACTIVE_DOWNLOAD_POLL_INTERVAL_MS)
  }

  function stopActiveDownloadsPolling() {
    if (!activeDownloadsPollTimer) {
      return
    }

    clearInterval(activeDownloadsPollTimer)
    activeDownloadsPollTimer = null
    activeDownloadsPollInFlight = false
  }

  function syncExternalTargetSelections() {
    if (!enabledExternalProfiles.some(p => p.id === batchTargetProfileId)) {
      batchTargetProfileId = defaultExternalProfile ? defaultExternalProfile.id : ''
    }
    if (newDownloadTargetId !== 'browser' && !enabledExternalProfiles.some(p => p.id === newDownloadTargetId)) {
      newDownloadTargetId = 'browser'
    }
    if (
      sourceFilter !== 'all' &&
      sourceFilter !== 'browser' &&
      !panelExternalProfiles.some(p => p.id === sourceFilter)
    ) {
      sourceFilter = 'all'
    }
    if (!showExternalBatchToggle && batchSelectMode) {
      batchSelectMode = false
      batchSelectedIds = []
    }
  }

  function showPopupToastMessage(text, actionProfileId = '') {
    popupToast = { visible: true, text, actionProfileId }
    if (popupToastTimer) {
      clearTimeout(popupToastTimer)
    }
    popupToastTimer = setTimeout(() => {
      popupToast = { visible: false, text: '', actionProfileId: '' }
      popupToastTimer = null
    }, 2800)
  }

  function formatExternalError(code, detail = '') {
    switch (code) {
      case ERROR_CODES.CONNECTION_REFUSED:
        return i18data.extErrConnectionRefused
      case ERROR_CODES.TIMEOUT:
        return i18data.extErrTimeout
      case ERROR_CODES.AUTH_FAILED:
        return i18data.extErrAuthFailed
      case ERROR_CODES.PROTOCOL_MISMATCH:
        return i18data.extErrProtocolMismatch
      case ERROR_CODES.PERMISSION_REVOKED:
        return i18data.extErrPermissionRevoked
      default:
        return detail || i18data.extErrRequestFailed
    }
  }

  function stopExternalPolling() {
    if (externalPollTimer) {
      clearInterval(externalPollTimer)
      externalPollTimer = null
    }
    externalPollInFlight = false
  }

  function syncExternalPolling(immediate = false) {
    const hasVerifiedPanel = verifiedPanelProfileIds.size > 0
    const shouldPoll = !document.hidden && panelExternalProfiles.length > 0 && hasVerifiedPanel
    if (!shouldPoll) {
      stopExternalPolling()
      if (!hasVerifiedPanel) {
        externalTasks = []
      }
      return
    }
    if (immediate) {
      pollExternalTasksNow()
    }
    if (!externalPollTimer) {
      externalPollTimer = setInterval(() => {
        pollExternalTasksNow()
      }, EXTERNAL_POLL_INTERVAL_MS)
    }
  }

  async function pollExternalTasksNow(showFeedbackToast = false) {
    if (document.hidden || externalPollInFlight || verifiedPanelProfileIds.size === 0) {
      return
    }
    externalPollInFlight = true
    try {
      const res = await pollExternalTasksBg()
      if (res && res.success) {
        externalTasks = Array.isArray(res.tasks) ? res.tasks : []
        if (res.statusMap && typeof res.statusMap === 'object') {
          externalRawStatusMap = { ...externalRawStatusMap, ...res.statusMap }
        }
        if (showFeedbackToast) {
          showPopupToastMessage(
            res.statusChanged ? i18data.extPollPartialFault : i18data.extPollSynced
          )
        }
      }
    } catch (error) {
      console.warn('Poll external tasks failed:', error)
    } finally {
      externalPollInFlight = false
    }
  }

  function closeSendMenu() {
    sendMenu = { visible: false, item: null, top: 0, left: 0 }
  }

  function handleCardSendExternal(item, triggerEl) {
    if (!item || !canForwardExternal) {
      return
    }
    const url = item.finalUrl || item.url || ''
    if (!isForwardableUrl(url)) {
      showPopupToastMessage(i18data.extLocalLinkUnsupported)
      return
    }

    if (enabledExternalProfiles.length > 1 && externalBehavior.multiTargetMode === 'menu' && triggerEl) {
      const rect = triggerEl.getBoundingClientRect()
      const menuWidth = 208
      const approxHeight = Math.min(240, 34 + enabledExternalProfiles.length * 32)
      const vw = window.innerWidth
      const vh = window.innerHeight
      const left = Math.max(8, Math.min(rect.right - menuWidth, vw - menuWidth - 8))
      const top = rect.bottom + approxHeight + 8 > vh
        ? Math.max(8, rect.top - approxHeight - 6)
        : Math.round(rect.bottom + 6)
      sendMenu = { visible: true, item, top, left }
      return
    }

    if (defaultExternalProfile) {
      executeSendToExternal(defaultExternalProfile, [item])
    }
  }

  async function executeSendToExternal(profile, items) {
    closeSendMenu()
    if (!profile) {
      return
    }

    if (profile.tier === 'tier1') {
      const perm = await ensureProfileOriginPermission(profile, { interactive: true })
      if (!perm.ok) {
        showPopupToastMessage(i18data.extErrPermissionRevoked, profile.id)
        return
      }
    }

    const tasks = items.map(item => ({
      url: item.finalUrl || item.url || '',
      filename: item.basename || '',
      referrer: item.referrer || '',
      downloadId: typeof item.id === 'number' ? item.id : null
    }))

    const res = await sendToExternalProfileBg(profile.id, tasks)
    if (res && res.runtimeStatus) {
      externalRawStatusMap = { ...externalRawStatusMap, [profile.id]: res.runtimeStatus }
    }

    if (!res || !res.success) {
      const errText = formatExternalError(res && res.errorCode, res && res.errorMessage)
      showPopupToastMessage(`${profile.name}: ${errText}`, profile.id)
      return
    }

    if (Array.isArray(res.schemeUris)) {
      res.schemeUris.forEach(uri => launchSchemeUri(uri))
    }

    const flashed = { ...sentFlashIds }
    items.forEach((item) => {
      if (typeof item.id === 'number') {
        flashed[item.id] = true
      }
    })
    sentFlashIds = flashed
    setTimeout(() => {
      const cleared = { ...sentFlashIds }
      items.forEach((item) => {
        if (typeof item.id === 'number') {
          delete cleared[item.id]
        }
      })
      sentFlashIds = cleared
    }, 1200)

    if (batchSelectMode) {
      batchSelectedIds = []
    }

    if (res.panelSyncCapable) {
      if (sourceFilter === 'browser') {
        sourceFilter = 'all'
      }
      showPopupToastMessage(
        tasks.length > 1
          ? i18data.extBatchSentSuccess.replace('{}', String(res.succeeded)).replace('{}', profile.name)
          : i18data.extSentToTarget.replace('{}', profile.name)
      )
      syncExternalPolling(true)
    } else {
      showPopupToastMessage(
        tasks.length > 1
          ? i18data.extBatchSentSuccess.replace('{}', String(res.succeeded)).replace('{}', profile.name)
          : i18data.extSentSendOnlyToast.replace('{}', profile.name)
      )
    }

    if (externalBehavior.afterSendActiveAction !== 'keep') {
      await render()
    }
  }

  async function handleExternalTaskControl(task, action) {
    if (!task || !task.profileId || !task.rawId) {
      return
    }
    const res = await controlExternalTaskBg(task.profileId, task.rawId, action)
    if (res && res.runtimeStatus) {
      externalRawStatusMap = { ...externalRawStatusMap, [task.profileId]: res.runtimeStatus }
    }
    if (!res || !res.success) {
      showPopupToastMessage(formatExternalError(res && res.errorCode, res && res.errorMessage), task.profileId)
      return
    }
    if (action === 'remove') {
      externalTasks = externalTasks.filter(t => t.id !== task.id)
    }
    await pollExternalTasksNow(false)
  }

  async function handleRetryExternalProfile(profile) {
    if (!profile) {
      return
    }
    if (profile.tier === 'tier1') {
      const perm = await ensureProfileOriginPermission(profile, { interactive: true })
      if (!perm.ok) {
        showPopupToastMessage(i18data.extErrPermissionRevoked, profile.id)
        return
      }
    }
    const res = await verifyExternalProfileBg(profile.id)
    if (res && res.runtimeStatus) {
      externalRawStatusMap = { ...externalRawStatusMap, [profile.id]: res.runtimeStatus }
    }
    if (res && res.success) {
      showPopupToastMessage(i18data.extVerifySuccess.replace('{}', profile.name))
      syncExternalPolling(true)
    } else {
      showPopupToastMessage(formatExternalError(res && res.errorCode, res && res.errorMessage), profile.id)
    }
  }

  function handleFilterByExternalProfile(profileId) {
    if (!showSourceFilterBar) {
      return
    }
    sourceFilter = sourceFilter === profileId ? 'all' : profileId
  }

  function handleOpenWebUi(url) {
    if (url && typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url })
    }
  }

  function toggleBatchSelectMode() {
    hideActionTooltip()
    closeSendMenu()
    batchSelectMode = !batchSelectMode
    if (!batchSelectMode) {
      batchSelectedIds = []
    } else {
      syncExternalTargetSelections()
    }
  }

  function toggleBatchSelectItem(item) {
    if (!item || typeof item.id !== 'number') {
      return
    }
    if (batchSelectedIdSet.has(item.id)) {
      batchSelectedIds = batchSelectedIds.filter(id => id !== item.id)
    } else {
      batchSelectedIds = [...batchSelectedIds, item.id]
    }
  }

  function selectAllForwardableBrowserItems() {
    const forwardableIds = filteredDownloadItems
      .filter(item => item && typeof item.id === 'number' && isForwardableUrl(item.finalUrl || item.url || ''))
      .map(item => item.id)
    const allSelected = forwardableIds.length > 0 && forwardableIds.every(id => batchSelectedIdSet.has(id))
    batchSelectedIds = allSelected ? [] : forwardableIds
  }

  async function handleBatchSend() {
    const target = enabledExternalProfiles.find(p => p.id === batchTargetProfileId) || defaultExternalProfile
    if (!target || batchSelectedIds.length === 0) {
      return
    }
    const items = downloadItems.filter(item => item && batchSelectedIdSet.has(item.id))
    if (items.length > 0) {
      await executeSendToExternal(target, items)
    }
  }

  async function pollActiveDownloads() {
    if (document.hidden) {
      stopActiveDownloadsPolling()
      return
    }
    const currentActiveIds = getVisibleActiveDownloadIds()
    if (activeDownloadsPollInFlight || currentActiveIds.length === 0) {
      syncActiveDownloadsPolling()
      return
    }

    activeDownloadsPollInFlight = true
    try {
      const items = await queryDownloadsSnapshot({ ids: currentActiveIds })
      const validItems = items.filter(Boolean)
      const activeIds = new Set(validItems.map(item => item.id))
      insertDownloadItems(validItems.map(item => upsertDownloadItem(item)).filter(Boolean))
      const hasMissingActiveItem = currentActiveIds.some(id => !activeIds.has(id))
      if (hasMissingActiveItem) {
        await render()
      }
    } finally {
      activeDownloadsPollInFlight = false
      syncActiveDownloadsPolling()
    }
  }

  function resizeTextarea() {
    if (!textareaRef) {
      return
    }
    textareaRef.style.height = 'auto'
    const lineHeight = 21
    const paddingVertical = 10
    const minHeight = lineHeight + paddingVertical
    const maxHeight = lineHeight * 4 + paddingVertical
    const nextHeight = Math.max(minHeight, Math.min(textareaRef.scrollHeight, maxHeight))
    textareaRef.style.height = `${nextHeight}px`
  }

  async function toggleOpenDownload(event) {
    event?.stopPropagation()
    hideActionTooltip()
    openDropdown = null

    if (showPopover) {
      closeOpenDownloadPopover()
      return
    }

    if (downloadBtnRef) {
      const rect = downloadBtnRef.getBoundingClientRect()
      popoverTop = Math.round(rect.bottom + 8)
      popoverArrowLeft = Math.round(rect.left + rect.width / 2 - 4)
    }
    showPopover = true
    await tick()
    if (textareaRef) {
      resizeTextarea()
      textareaRef.focus()
    }
  }

  function closeOpenDownloadPopover() {
    showPopover = false
    downloadUrl = ''
  }

  function toggleDropdown(name, event) {
    event?.stopPropagation()
    hideActionTooltip()
    if (showPopover) {
      closeOpenDownloadPopover()
    }
    openDropdown = openDropdown === name ? null : name
  }

  function handleTextareaKeydown(event) {
    if (event.key === 'Enter') {
      event.preventDefault()
      enterToDownload(downloadUrl)
    }
  }

  function clearDownloadUrl() {
    downloadUrl = ''
    tick().then(() => {
      resizeTextarea()
      textareaRef?.focus()
    })
  }

  function enterToDownload(url) {
    const trimUrl = typeof url === 'string' ? url.trim() : ''
    const targetId = newDownloadTargetId
    closeOpenDownloadPopover()
    if (!trimUrl) {
      return
    }

    if (targetId && targetId !== 'browser' && externalEnabled && externalBehavior.enableNewDownloadTarget) {
      const targetProfile = enabledExternalProfiles.find(p => p.id === targetId)
      if (targetProfile) {
        executeSendToExternal(targetProfile, [{ url: trimUrl, basename: '', referrer: '' }])
        return
      }
    }

    requestDownload(trimUrl, async (downloadId) => {
      if (downloadId !== null) {
        await render()
      }
    }).catch(error => {
      console.warn('Manual download failed', error)
    })
  }

  async function requestDownload(url, afterDownload) {
    const trimUrl = typeof url === 'string' ? url.trim() : ''
    if (!trimUrl) {
      return null
    }

    if (await common.shouldConfirmBeforeDownload()) {
      openDownloadConfirm({
        title: i18data.downloadConfirmTitle,
        message: i18data.downloadConfirmMessage.replace('{}', trimUrl),
        confirmText: i18data.downloadConfirmButton,
        url: trimUrl,
        afterDownload: typeof afterDownload === 'function' ? afterDownload : null
      })
      return null
    }

    const downloadId = await common.download(trimUrl)
    if (typeof afterDownload === 'function') {
      await afterDownload(downloadId)
    }
    return downloadId
  }

  function openDownloadConfirm({ title, message, confirmText, url, afterDownload }) {
    if (deleteConfirm.visible) {
      cancelDeleteConfirm()
    }
    downloadConfirm = {
      visible: true,
      title,
      message,
      confirmText,
      url,
      afterDownload: typeof afterDownload === 'function' ? afterDownload : null
    }
  }

  function cancelDownloadConfirm() {
    downloadConfirm = {
      ...downloadConfirm,
      visible: false,
      url: '',
      afterDownload: null
    }
  }

  async function confirmDownloadStart() {
    const url = downloadConfirm.url
    const afterDownload = downloadConfirm.afterDownload
    cancelDownloadConfirm()
    if (!url) {
      return
    }

    const downloadId = await common.download(url)
    if (typeof afterDownload === 'function') {
      try {
        await afterDownload(downloadId)
      } catch (error) {
        console.warn('Download confirm after action failed', error)
      }
    }
  }

  function openFolder() {
    hideActionTooltip()
    chrome.downloads.showDefaultFolder()
  }

  function openHome() {
    hideActionTooltip()
    chrome.tabs.create({ url: CHROME_DOWNLOAD_PAGE_URL })
  }

  function openOptions() {
    hideActionTooltip()
    chrome.runtime.openOptionsPage()
  }

  function erase(item) {
    return new Promise(resolve => {
      if (!item || typeof item.id !== 'number') {
        resolve(false)
        return
      }

      chrome.downloads.erase({ id: item.id }, async () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          render()
          resolve(false)
          return
        }
        try {
          await removeProjectionItemById(item.id)
        } catch (error) {
          console.warn('Remove projection item failed', error)
        }
        removeItemById(item.id)
        resolve(true)
      })
    })
  }

  async function eraseMany(items) {
    const validItems = Array.isArray(items)
      ? items.filter(item => item && typeof item.id === 'number')
      : []
    if (!validItems.length) {
      return
    }

    const CHUNK_SIZE = 20
    const erasedIds = []
    let hasError = false

    for (let i = 0; i < validItems.length; i += CHUNK_SIZE) {
      const chunk = validItems.slice(i, i + CHUNK_SIZE)
      const chunkResults = await Promise.all(chunk.map(item => new Promise(resolve => {
        chrome.downloads.erase({ id: item.id }, () => {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve({ id: item.id, ok: false })
            return
          }
          resolve({ id: item.id, ok: true })
        })
      })))
      chunkResults.forEach(res => {
        if (res.ok) {
          erasedIds.push(res.id)
        } else {
          hasError = true
        }
      })
    }

    if (erasedIds.length > 0) {
      removeItemsByIds(erasedIds)
      try {
        await removeProjectionItemsByIds(erasedIds)
      } catch (error) {
        console.warn('Remove projection items failed', error)
      }
      syncActiveDownloadsPolling()
    }

    if (hasError) {
      await render()
    }
  }

  async function removeProjectionItemById(id) {
    await removeProjectionItemsByIds([id])
  }

  async function removeProjectionItemsByIds(ids) {
    if (!Array.isArray(ids) || !ids.length) {
      return
    }

    const projection = await storage.getSession(DOWNLOADS_PROJECTION_KEY)
    if (!projection || typeof projection !== 'object') {
      return
    }

    const itemsById = projection.itemsById && typeof projection.itemsById === 'object'
      ? { ...projection.itemsById }
      : {}
    ids.forEach(id => {
      delete itemsById[id]
    })

    // 只广播本次删除的增量，不累积历史 ID
    await storage.setSession(DOWNLOADS_PROJECTION_KEY, {
      ...projection,
      seq: (typeof projection.seq === 'number' ? projection.seq : 0) + 1,
      updatedAt: Date.now(),
      itemsById,
      removedIds: [...ids]
    })
  }

  function requestRemoveFile(item) {
    if (!item || item.state !== 'complete' || !item.exists) {
      return
    }

    const action = () => removeFileFromDisk(item)
    if (!deleteFileConfirm) {
      const result = action()
      if (result && typeof result.catch === 'function') {
        result.catch(error => {
          console.warn('Delete action failed', error)
          render()
        })
      }
      return
    }

    openDeleteConfirm({
      title: i18data.deleteConfirmTitle,
      message: i18data.deleteConfirmFileMessage.replace('{}', item.basename || item.filename || item.url),
      confirmText: i18data.deleteConfirmButton,
      action
    })
  }

  function requestRemoveAllFiles() {
    const items = downloadItems.filter(item => item.state && item.state !== 'in_progress')
    if (!items.length) {
      return
    }

    openDeleteConfirm({
      title: i18data.deleteConfirmTitle,
      message: i18data.deleteConfirmAllMessage.replace('{}', items.length),
      confirmText: i18data.deleteConfirmButton,
      action: () => removeAllFilesFromDisk(items)
    })
  }

  function openDeleteConfirm({ title, message, confirmText, action }) {
    if (downloadConfirm.visible) {
      cancelDownloadConfirm()
    }
    deleteConfirm = {
      visible: true,
      title,
      message,
      confirmText,
      action
    }
  }

  function cancelDeleteConfirm() {
    deleteConfirm = {
      ...deleteConfirm,
      visible: false,
      action: null
    }
  }

  function confirmDelete() {
    const action = deleteConfirm.action
    cancelDeleteConfirm()
    if (typeof action === 'function') {
      const result = action()
      if (result && typeof result.catch === 'function') {
        result.catch(error => {
          console.warn('Delete confirm action failed', error)
          render()
        })
      }
    }
  }

  async function removeFileFromDisk(item) {
    if (!item || typeof item.id !== 'number') {
      return false
    }

    if (!item.exists) {
      return await erase(item)
    }

    const result = await removeDownloadFile(item)
    if (!result.success) {
      const shouldErase = await shouldEraseAfterRemoveFileFailure(item, result.errorMessage)
      if (!shouldErase) {
        await render()
        return false
      }
    }

    item.exists = false
    return await erase(item)
  }

  function removeDownloadFile(item) {
    return new Promise(resolve => {
      chrome.downloads.removeFile(item.id, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({
            success: false,
            errorMessage: chrome.runtime.lastError.message || ''
          })
          return
        }
        resolve({
          success: true,
          errorMessage: ''
        })
      })
    })
  }

  async function shouldEraseAfterRemoveFileFailure(item, errorMessage) {
    if (!item.exists || isFileMissingError(errorMessage)) {
      return true
    }

    const refreshedItem = await getDownloadItemById(item.id)
    return !refreshedItem || refreshedItem.exists === false
  }

  function isFileMissingError(errorMessage) {
    return /does(?:\s+not|n't)\s+exist|not\s+found|no\s+such\s+file|file\s+missing|already\s+(?:deleted|removed)|has\s+been\s+(?:deleted|removed)|不存在|找不到|已删除|已移除/i.test(errorMessage || '')
  }

  function getDownloadItemById(id) {
    return new Promise(resolve => {
      chrome.downloads.search({ id }, items => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve(null)
          return
        }
        resolve(items && items[0] ? items[0] : null)
      })
    })
  }

  async function removeAllFilesFromDisk(items) {
    const CHUNK_SIZE = 10
    const itemsToErase = []
    let hasFailure = false

    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE)
      const results = await Promise.all(chunk.map(async (item) => {
        const currentItem = getItem(item.id)
        if (!currentItem || typeof currentItem.id !== 'number') {
          return { item: null, shouldErase: false, failed: false }
        }
        if (!currentItem.exists) {
          return { item: currentItem, shouldErase: true, failed: false }
        }
        const result = await removeDownloadFile(currentItem)
        if (!result.success) {
          const shouldErase = await shouldEraseAfterRemoveFileFailure(currentItem, result.errorMessage)
          if (!shouldErase) {
            return { item: currentItem, shouldErase: false, failed: true }
          }
        }
        currentItem.exists = false
        return { item: currentItem, shouldErase: true, failed: false }
      }))

      results.forEach(({ item, shouldErase, failed }) => {
        if (shouldErase && item) {
          itemsToErase.push(item)
        }
        if (failed) {
          hasFailure = true
        }
      })
    }

    if (itemsToErase.length > 0) {
      await eraseMany(itemsToErase)
    }
    if (hasFailure) {
      await render()
    }
  }

  function batchDownloadCommand(command) {
    openDropdown = null
    if (command === 'pauseAll') {
      pauseAllDownloads()
      return
    }
    if (command === 'resumeAll') {
      resumeAllDownloads()
      return
    }
    if (command === 'cancelAll') {
      requestCancelAllDownloads()
    }
  }

  function pauseAllDownloads() {
    const targets = [...pausableDownloadItems]
    let remainingCount = targets.length
    if (!remainingCount) {
      return
    }

    targets.forEach(item => {
      chrome.downloads.pause(item.id, () => {
        if (!(chrome.runtime && chrome.runtime.lastError)) {
          const current = getItem(item.id)
          if (current) {
            current.paused = true
          }
        }
        remainingCount -= 1
        if (remainingCount <= 0) {
          render()
        }
      })
    })
  }

  function resumeAllDownloads() {
    const targets = [...resumableDownloadItems]
    let remainingCount = targets.length
    if (!remainingCount) {
      return
    }

    targets.forEach(item => {
      chrome.downloads.resume(item.id, () => {
        if (!(chrome.runtime && chrome.runtime.lastError)) {
          const current = getItem(item.id)
          if (current) {
            current.paused = false
          }
        }
        remainingCount -= 1
        if (remainingCount <= 0) {
          render()
        }
      })
    })
  }

  function requestCancelAllDownloads() {
    const targets = [...inProgressDownloadItems]
    if (!targets.length) {
      return
    }

    openDeleteConfirm({
      title: i18data.cancelAll,
      message: i18data.cancelAllConfirmMessage.replace('{}', targets.length),
      confirmText: i18data.cancelAll,
      action: () => cancelAllDownloads(targets)
    })
  }

  function cancelAllDownloads(targets = [...inProgressDownloadItems]) {
    let remainingCount = targets.length
    if (!remainingCount) {
      return
    }

    targets.forEach(item => {
      chrome.downloads.cancel(item.id, () => {
        if (chrome.runtime && chrome.runtime.lastError) {
          // 静默消费错误（例如回调前下载已完成）
        }
        remainingCount -= 1
        if (remainingCount <= 0) {
          render()
        }
      })
    })
  }

  function clearDropdownCommand(command) {
    openDropdown = null
    if (command === 'deleteAll') {
      requestRemoveAllFiles()
      return
    }

    const targets = downloadItems.filter(item => {
      if (!item.state || item.state === 'in_progress') {
        return false
      }
      switch (command) {
        case 'clearAll':
          return true
        case 'clearFailed':
          return Boolean(item.error)
        case 'clearAbsent':
          return !item.exists
        case 'clearCompleted':
          return item.state === 'complete'
        default:
          return false
      }
    })

    eraseMany(targets)
  }

  async function copyToClipboard(text, event) {
    if (!text) {
      return
    }

    try {
      await navigator.clipboard.writeText(text)
      if (event) {
        tipPosition = { x: event.pageX, y: event.pageY }
      }
      showCopiedTip = true
    } catch (e) {
      console.error('failed to copy', e)
    }
  }

  function setTheme(theme) {
    if (!theme) {
      theme = 'light'
    }
    if (!themeData) {
      console.warn('themeData not loaded yet, skipping setTheme')
      return
    }

    const rootStyle = document.documentElement.style
    const bodyStyle = document.body.style
    const panelThemeData = themeData[theme]
    if (!panelThemeData) {
      console.warn(`Theme "${theme}" not found in themeData`)
      return
    }

    Object.keys(panelThemeData).forEach(key => {
      rootStyle.setProperty(key, panelThemeData[key])
      bodyStyle.setProperty(key, panelThemeData[key])
    })
    const bgColor = panelThemeData['--background-color'] || ''
    rootStyle.backgroundColor = bgColor
    bodyStyle.backgroundColor = bgColor
    rootStyle.colorScheme = (theme === 'dark' || theme.endsWith('-dark')) ? 'dark' : 'light'
  }
</script>

<div
  class="home"
  id="home"
  style:width="{downloadPanelPageSize.width}px"
  style:height="{Number(downloadPanelPageSize.height)}px"
>
  <div class="header">
    <div class="search">
      <div class="search-wrapper">
        <input
          class="search-input"
          name="search"
          type="text"
          autocomplete="off"
          aria-label="Search downloads"
          bind:value={searchContent}
        />
        {#if searchContent}
          <button
            type="button"
            class="search-clear-btn"
            aria-label="Clear search"
            onclick={() => { searchContent = '' }}
          >
            <Icon name="Close" size="11px" />
          </button>
        {/if}
        <span class="search-icon">
          <Icon name="Search" />
        </span>
      </div>
    </div>

    <div class="header-operator">
      {#each visibleHeaderButtons as btnKey (btnKey)}
        {#if btnKey === 'newDownload'}
          <button
            type="button"
            class="header-button header-popover-trigger"
            bind:this={downloadBtnRef}
            aria-label={i18data.newDownload}
            onmouseenter={(e) => onHeaderBtnEnter(e, i18data.newDownload)}
            onmouseleave={hideActionTooltip}
            onclick={toggleOpenDownload}
          >
            <Icon name="Download" class="icon-button" />
          </button>
        {:else if btnKey === 'clear'}
          <button
            type="button"
            class="header-button header-dropdown-trigger"
            bind:this={clearBtnRef}
            aria-label={i18data.clearAll}
            onmouseenter={(e) => onHeaderBtnEnter(e, i18data.clearAll)}
            onmouseleave={hideActionTooltip}
            onclick={(e) => toggleDropdown('clear', e)}
          >
            <Icon name="Brush" class="icon-button" />
          </button>
        {:else if btnKey === 'batchActions'}
          <button
            type="button"
            class="header-button header-dropdown-trigger"
            bind:this={batchBtnRef}
            aria-label={i18data.batchDownloadActions}
            onmouseenter={(e) => onHeaderBtnEnter(e, i18data.batchDownloadActions)}
            onmouseleave={hideActionTooltip}
            onclick={(e) => toggleDropdown('batch', e)}
          >
            <Icon name="VideoPause" class="icon-button" />
          </button>
        {:else if btnKey === 'openFolder'}
          <button
            type="button"
            class="header-button"
            aria-label={i18data.openDownloadFolder}
            onmouseenter={(e) => onHeaderBtnEnter(e, i18data.openDownloadFolder)}
            onmouseleave={hideActionTooltip}
            onclick={openFolder}
          >
            <Icon name="FolderOpened" class="icon-button" />
          </button>
        {:else if btnKey === 'openHome'}
          <button
            type="button"
            class="header-button"
            aria-label={i18data.openHome}
            onmouseenter={(e) => onHeaderBtnEnter(e, i18data.openHome)}
            onmouseleave={hideActionTooltip}
            onclick={openHome}
          >
            <Icon name="Position" class="icon-button" />
          </button>
        {/if}
      {/each}

      {#if showNewDownloadBtn && showPopover}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div class="musk" onclick={closeOpenDownloadPopover}></div>
        <div
          class="open-download-popover"
          style:top="{popoverTop}px"
          style:width="{openDownloadPopoverWidth}px"
        >
          <span class="popover-arrow" style:left="{popoverArrowLeft}px"></span>
          <div class="popover-textarea-wrap">
            <textarea
              class="popover-textarea"
              name="download-url"
              rows="1"
              placeholder={i18data.newDownloadPlaceholder}
              bind:this={textareaRef}
              bind:value={downloadUrl}
              oninput={resizeTextarea}
              onkeydown={handleTextareaKeydown}
            ></textarea>
            {#if downloadUrl}
              <button
                type="button"
                class="textarea-clear-btn"
                aria-label="Clear"
                onclick={clearDownloadUrl}
              >
                <Icon name="Close" size="12px" />
              </button>
            {/if}
          </div>
          {#if canForwardExternal && externalBehavior.enableNewDownloadTarget}
            <div class="new-download-target-row">
              <span class="new-download-target-label">{i18data.extNewDownloadTargetLabel}</span>
              <select
                class="new-download-target-select"
                aria-label={i18data.extNewDownloadTargetLabel}
                bind:value={newDownloadTargetId}
              >
                <option value="browser">{i18data.extTargetBrowserDefault}</option>
                {#each enabledExternalProfiles as profile (profile.id)}
                  <option value={profile.id}>
                    {profile.name}{profile.panelSyncCapable ? '' : ` (${i18data.extSendOnlyShort})`}
                  </option>
                {/each}
              </select>
              <button
                type="button"
                class="new-download-submit-btn"
                disabled={!downloadUrl.trim()}
                onclick={() => enterToDownload(downloadUrl)}
              >
                {i18data.extSendAction}
              </button>
            </div>
          {/if}
        </div>
      {/if}

      {#if showExternalBatchToggle}
        <button
          type="button"
          class="header-button"
          class:is-active-toggle={batchSelectMode}
          aria-label={i18data.extBatchSelectMode}
          aria-pressed={batchSelectMode}
          onmouseenter={(e) => onHeaderBtnEnter(e, i18data.extBatchSelectMode)}
          onmouseleave={hideActionTooltip}
          onclick={toggleBatchSelectMode}
        >
          <Icon name="MultiSelect" class="icon-button" />
        </button>
      {/if}

      {#if panelExternalProfiles.length > 0 && showSourceFilterBar}
        <button
          type="button"
          class="header-button"
          aria-label={i18data.extRefreshProgress}
          onmouseenter={(e) => onHeaderBtnEnter(e, i18data.extRefreshProgress)}
          onmouseleave={hideActionTooltip}
          onclick={() => pollExternalTasksNow(true)}
        >
          <Icon name="RefreshRight" class="icon-button" />
        </button>
      {/if}

      <button
        type="button"
        class="header-button"
        aria-label={i18data.openSettings}
        onmouseenter={(e) => onHeaderBtnEnter(e, i18data.openSettings)}
        onmouseleave={hideActionTooltip}
        onclick={openOptions}
      >
        <Icon name="Setting" class="icon-button" />
      </button>
    </div>
  </div>

  {#if showSourceFilterBar}
    {@const browserActiveCount = inProgressDownloadItems.length}
    {@const extActiveCount = visibleExternalTasksPool.filter(t => t.state === 'active').length}
    <div class="popup-source-strip" role="tablist" aria-label={i18data.extTitle}>
      <button
        type="button"
        role="tab"
        aria-selected={sourceFilter === 'all'}
        class="source-tab"
        class:is-active={sourceFilter === 'all'}
        onclick={() => { sourceFilter = 'all'; closeSendMenu() }}
      >
        <span>{i18data.extFilterAll}</span>
        {#if browserActiveCount + extActiveCount > 0}
          <span class="source-tab-count">{browserActiveCount + extActiveCount}</span>
        {/if}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={sourceFilter === 'browser'}
        class="source-tab"
        class:is-active={sourceFilter === 'browser'}
        onclick={() => { sourceFilter = 'browser'; closeSendMenu() }}
      >
        <span>{i18data.extFilterBrowser}</span>
        {#if browserActiveCount > 0}
          <span class="source-tab-count">{browserActiveCount}</span>
        {/if}
      </button>
      {#each panelExternalProfiles as profile (profile.id)}
        {@const preset = getExternalPreset(profile.preset)}
        {@const st = externalEffectiveStatusMap[profile.id]}
        {@const dotClass = st?.status === VERIFICATION_STATUS.VERIFIED ? 'ok' : (st?.status === VERIFICATION_STATUS.UNVERIFIED ? 'warn' : 'err')}
        {@const activeCnt = st?.status === VERIFICATION_STATUS.VERIFIED ? visibleExternalTasksPool.filter(t => t.profileId === profile.id && t.state === 'active').length : 0}
        <button
          type="button"
          role="tab"
          aria-selected={sourceFilter === profile.id}
          class="source-tab"
          class:is-active={sourceFilter === profile.id}
          style:--tab-accent={preset.color}
          onclick={() => { sourceFilter = profile.id; closeSendMenu() }}
        >
          <span class="source-dot {dotClass}"></span>
          <span>{profile.name}</span>
          {#if activeCnt > 0}
            <span class="source-tab-count">{activeCnt}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}

  {#if scopedAbnormalProfiles.length > 0}
    {@const hasHardErr = scopedAbnormalProfiles.some(p => externalEffectiveStatusMap[p.id]?.status !== VERIFICATION_STATUS.UNVERIFIED)}
    {@const forceExpanded = sourceFilter !== 'all'}
    {@const isAlertOpen = forceExpanded || externalAlertExpanded}
    <div class="popup-alert-strip">
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div
        class="popup-alert-row"
        onclick={() => { if (!forceExpanded) externalAlertExpanded = !externalAlertExpanded }}
      >
        <span class="popup-alert-text">
          <span class="source-dot {hasHardErr ? 'err' : 'warn'}"></span>
          <span>
            {(hasHardErr ? i18data.extAlertOfflineSummary : i18data.extAlertUnverifiedSummary)
              .replace('{}', String(scopedAbnormalProfiles.length))
              .replace('{}', scopedAbnormalProfiles.map(p => p.name).join('、'))}
          </span>
        </span>
        {#if !forceExpanded}
          <span class="popup-inline-link">{isAlertOpen ? i18data.extCollapse : i18data.extInspect}</span>
        {/if}
      </div>
      {#if isAlertOpen}
        <div class="popup-alert-expand">
          {#each scopedAbnormalProfiles as profile (profile.id)}
            {@const st = externalEffectiveStatusMap[profile.id]}
            <div class="popup-alert-item">
              <div class="popup-alert-desc">
                <strong>{profile.name}</strong>：{st?.status === VERIFICATION_STATUS.UNVERIFIED
                  ? i18data.extAlertUnverifiedDetail
                  : formatExternalError(st?.lastErrorCode, st?.lastErrorMessage)}
              </div>
              <div class="popup-alert-actions">
                <button type="button" class="popup-inline-link" onclick={() => handleRetryExternalProfile(profile)}>
                  {i18data.extRetryVerify}
                </button>
                <button type="button" class="popup-inline-link" onclick={() => openExternalOptionsTarget(profile.id)}>
                  {i18data.extFixConfiguration}
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  {#if openDropdown === 'clear' && showClearBtn}
    <div
      class="header-dropdown-menu"
      class:is-ready={dropdownPos.ready}
      role="menu"
      bind:this={dropdownMenuRef}
      style:top="{dropdownPos.top}px"
      style:left="{dropdownPos.left}px"
    >
      <span class="dropdown-arrow" style:left="{dropdownPos.arrowLeft}px"></span>
      <button type="button" class="dropdown-item" role="menuitem" onclick={() => clearDropdownCommand('clearAll')}>
        {i18data.clearAll}
      </button>
      <button type="button" class="dropdown-item is-danger" role="menuitem" onclick={() => clearDropdownCommand('deleteAll')}>
        {i18data.deleteAll}
      </button>
      <button type="button" class="dropdown-item" role="menuitem" onclick={() => clearDropdownCommand('clearFailed')}>
        {i18data.clearFailed}
      </button>
      <button type="button" class="dropdown-item" role="menuitem" onclick={() => clearDropdownCommand('clearAbsent')}>
        {i18data.clearAbsent}
      </button>
      <button type="button" class="dropdown-item" role="menuitem" onclick={() => clearDropdownCommand('clearCompleted')}>
        {i18data.clearCompleted}
      </button>
    </div>
  {:else if openDropdown === 'batch' && showBatchActionsBtn}
    <div
      class="header-dropdown-menu"
      class:is-ready={dropdownPos.ready}
      role="menu"
      bind:this={dropdownMenuRef}
      style:top="{dropdownPos.top}px"
      style:left="{dropdownPos.left}px"
    >
      <span class="dropdown-arrow" style:left="{dropdownPos.arrowLeft}px"></span>
      <button
        type="button"
        class="dropdown-item"
        class:is-disabled={!hasPausableDownloads}
        disabled={!hasPausableDownloads}
        role="menuitem"
        onclick={() => batchDownloadCommand('pauseAll')}
      >
        {i18data.pauseAll}
      </button>
      <button
        type="button"
        class="dropdown-item"
        class:is-disabled={!hasResumableDownloads}
        disabled={!hasResumableDownloads}
        role="menuitem"
        onclick={() => batchDownloadCommand('resumeAll')}
      >
        {i18data.resumeAll}
      </button>
      <div class="dropdown-divider" role="separator"></div>
      <button
        type="button"
        class="dropdown-item is-danger"
        class:is-disabled={!hasCancelableDownloads}
        disabled={!hasCancelableDownloads}
        role="menuitem"
        onclick={() => batchDownloadCommand('cancelAll')}
      >
        {i18data.cancelAll}
      </button>
    </div>
  {/if}

  <div class="content">
    <VirtualList
      bind:this={virtualListRef}
      items={unifiedDisplayItems}
      itemSize={listItemSize}
      onupdate={handleScrollerUpdate}
      onscroll={handleListScroll}
    >
      {#snippet children(item)}
        {#if item.__kind === 'external'}
          {@const extProfile = externalProfileById[item.profileId] || null}
          <ExternalTaskItem
            task={item}
            profile={extProfile}
            disambiguateName={Boolean(extProfile && duplicatePanelPresetMap[extProfile.preset])}
            {i18data}
            {closeTooltip}
            {showActionTooltip}
            {hideActionTooltip}
            {showDownloadProgress}
            {showDownloadUrl}
            {batchSelectMode}
            onFilterProfile={handleFilterByExternalProfile}
            onControlTask={handleExternalTaskControl}
            onCopyPath={copyToClipboard}
            onOpenWebUi={handleOpenWebUi}
          />
        {:else}
          <File
            {item}
            {render}
            {erase}
            requestRemove={requestRemoveFile}
            {requestDownload}
            {copyToClipboard}
            {showActionTooltip}
            {hideActionTooltip}
            {i18data}
            {closeTooltip}
            {leftClickFile}
            {showDownloadProgress}
            {showDownloadUrl}
            {showCopyUrlButton}
            {leftClickUrl}
            {rightClickFile}
            {rightClickUrl}
            {enableAnimation}
            showExternalSend={showCardExternalSend}
            externalSent={Boolean(sentFlashIds[item.id])}
            onSendExternal={handleCardSendExternal}
            {batchSelectMode}
            batchSelected={batchSelectedIdSet.has(item.id)}
            onToggleBatchSelect={toggleBatchSelectItem}
          />
        {/if}
      {/snippet}
    </VirtualList>

    {#if historyLoaded && unifiedDisplayItems.length === 0}
      <div class="empty-state" aria-hidden="true">
        <img class="empty-state-illustration" src={emptyStateUrl} alt="" />
      </div>
    {/if}

    {#if listScrollTop > 70}
      <button
        type="button"
        class="backtop-button"
        aria-label="Back to top"
        onclick={() => virtualListRef?.scrollToTop()}
      >
        <Icon name="CaretTop" size="18px" />
      </button>
    {/if}

    {#if !closeTooltip}
      <FloatingTooltip
        visible={actionTooltip.visible}
        content={actionTooltip.content}
        triggerEl={actionTooltip.triggerEl}
        placement={actionTooltip.placement}
      />
    {/if}

    <Tip text={i18data.copied} position={tipPosition} bind:showTip={showCopiedTip} />
  </div>

  {#if batchSelectMode && canForwardExternal}
    <div class="popup-batch-bar">
      <div class="popup-batch-left">
        <strong>{i18data.extBatchSelectedCount.replace('{}', String(batchSelectedIds.length))}</strong>
        <button type="button" class="popup-inline-link" onclick={selectAllForwardableBrowserItems}>
          {i18data.extBatchSelectAll}
        </button>
      </div>
      <div class="popup-batch-right">
        <select
          class="new-download-target-select"
          aria-label={i18data.extSendToDownloader}
          bind:value={batchTargetProfileId}
        >
          {#each enabledExternalProfiles as profile (profile.id)}
            <option value={profile.id}>
              {profile.name}{profile.panelSyncCapable ? '' : ` (${i18data.extSendOnlyShort})`}
            </option>
          {/each}
        </select>
        <button
          type="button"
          class="new-download-submit-btn"
          disabled={batchSelectedIds.length === 0}
          onclick={handleBatchSend}
        >
          {i18data.extSendAction}
        </button>
      </div>
    </div>
  {/if}

  {#if showSourceFilterBar}
    <div class="popup-slim-foot">
      <div class="popup-slim-foot-row">
        <span class="popup-slim-foot-summary">
          {sendOnlyExternalProfiles.length > 0
            ? i18data.extFooterSummaryWithSendOnly.replace('{}', String(sendOnlyExternalProfiles.length))
            : i18data.extFooterSummary}
        </span>
        <button
          type="button"
          class="popup-inline-link"
          onclick={() => { externalFootExpanded = !externalFootExpanded }}
        >
          {externalFootExpanded ? i18data.extCollapse : i18data.extDetails}
        </button>
      </div>
      {#if externalFootExpanded}
        <div class="popup-slim-foot-detail">
          <div>{i18data.extFooterSandboxDetail}</div>
          {#if sendOnlyExternalProfiles.length > 0}
            <div>
              {i18data.extFooterSendOnlyDetail.replace('{}', sendOnlyExternalProfiles.map(p => p.name).join('、'))}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  {#if sendMenu.visible && sendMenu.item}
    <div
      class="ext-send-menu"
      role="menu"
      bind:this={sendMenuRef}
      style:top="{sendMenu.top}px"
      style:left="{sendMenu.left}px"
    >
      <div class="ext-send-menu-head">{i18data.extSendToDownloader}</div>
      {#each enabledExternalProfiles as profile (profile.id)}
        {@const st = externalEffectiveStatusMap[profile.id]}
        {@const dotClass = isEffectiveStatusVerified(st) ? 'ok' : (st?.status === VERIFICATION_STATUS.UNVERIFIED ? 'warn' : 'err')}
        <button
          type="button"
          class="ext-send-menu-item"
          role="menuitem"
          onclick={() => executeSendToExternal(profile, [sendMenu.item])}
        >
          <span class="ext-send-menu-name">
            <span class="source-dot {dotClass}"></span>
            <span>{profile.name}</span>
          </span>
          <span class="ext-send-menu-cap">
            {profile.panelSyncCapable ? i18data.extInListShort : i18data.extSendOnlyShort}
          </span>
        </button>
      {/each}
    </div>
  {/if}

  {#if popupToast.visible}
    <div class="popup-ext-toast" role="status">
      <span>{popupToast.text}</span>
      {#if popupToast.actionProfileId}
        <button
          type="button"
          class="popup-ext-toast-btn"
          onclick={() => openExternalOptionsTarget(popupToast.actionProfileId)}
        >
          {i18data.extFixConfiguration}
        </button>
      {/if}
    </div>
  {/if}

  {#if deleteConfirm.visible}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="delete-confirm-overlay"
      transition:fade={{ duration: 140 }}
      onclick={(e) => { if (e.target === e.currentTarget) cancelDeleteConfirm() }}
    >
      <section class="delete-confirm-dialog" role="dialog" aria-modal="true">
        <div class="delete-confirm-icon">
          <Icon name="Delete" size="18px" />
        </div>
        <div class="delete-confirm-content">
          <h2>{deleteConfirm.title}</h2>
          <p>{deleteConfirm.message}</p>
        </div>
        <div class="delete-confirm-actions">
          <button class="delete-confirm-button secondary" type="button" onclick={cancelDeleteConfirm}>
            {i18data.cancel}
          </button>
          <button class="delete-confirm-button danger" type="button" onclick={confirmDelete}>
            {deleteConfirm.confirmText}
          </button>
        </div>
      </section>
    </div>
  {/if}

  {#if downloadConfirm.visible}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div
      class="delete-confirm-overlay"
      transition:fade={{ duration: 140 }}
      onclick={(e) => { if (e.target === e.currentTarget) cancelDownloadConfirm() }}
    >
      <section class="delete-confirm-dialog" role="dialog" aria-modal="true">
        <div class="delete-confirm-icon download-confirm-icon">
          <Icon name="Download" size="18px" />
        </div>
        <div class="delete-confirm-content">
          <h2>{downloadConfirm.title}</h2>
          <p class="download-confirm-message">{downloadConfirm.message}</p>
        </div>
        <div class="delete-confirm-actions">
          <button class="delete-confirm-button secondary" type="button" onclick={cancelDownloadConfirm}>
            {i18data.cancel}
          </button>
          <button class="delete-confirm-button primary" type="button" onclick={confirmDownloadStart}>
            {downloadConfirm.confirmText}
          </button>
        </div>
      </section>
    </div>
  {/if}
</div>

<style>
  :global(html),
  :global(body) {
    margin: 0;
    padding: 0;
    overflow: hidden;
    background-color: var(--background-color);
  }

  .home {
    background-color: var(--background-color);
    box-sizing: border-box;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    position: relative;
  }

  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 10px 7px 8px 8px;
    border-bottom: 1px solid var(--header-divider-color, var(--content-file-border-color));
    box-sizing: border-box;
    flex-shrink: 0;
  }

  /* header 栏搜索框 */
  .header .search {
    flex: 1 1 212px;
    max-width: 360px;
    min-width: 0;
  }

  .header .search-wrapper {
    display: flex;
    align-items: center;
    height: 28px;
    padding: 0 7px;
    border-radius: 8px;
    box-sizing: border-box;
    background-color: var(--header-search-background-color);
    box-shadow: 0 0 0 1px var(--header-search-border-color) inset;
  }

  .header .search-wrapper:hover,
  .header .search-wrapper:focus-within {
    box-shadow: 0 0 0 1px var(--header-search-hover-border-color) inset;
  }

  .header .search-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 26px;
    line-height: 26px;
    padding: 0;
    border: none;
    outline: none;
    background: transparent;
    font-size: 13px;
    font-family: inherit;
    color: var(--header-search-color);
  }

  .header .search-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-left: 4px;
    font-size: 14px;
    color: var(--header-icon-color);
    flex-shrink: 0;
  }

  .header .search-clear-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    margin-left: 4px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: rgba(144, 147, 153, .22);
    color: var(--header-search-color);
    cursor: pointer;
    flex-shrink: 0;
    transition: background-color .15s ease;
  }

  .header .search-clear-btn:hover {
    background: rgba(144, 147, 153, .38);
  }

  .header .header-operator {
    display: flex;
    align-items: center;
    flex: 0 0 auto;
  }

  .header .header-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: none;
    outline: none;
    background: transparent;
    cursor: pointer;
    vertical-align: middle;
    border-radius: 8px;
    box-sizing: border-box;
    color: var(--header-icon-color);
    box-shadow: inset 0 0 0 1px transparent;
    transition: background-color .18s ease, box-shadow .18s ease, color .18s ease;
  }

  .header .header-button:hover,
  .header .header-button:focus-visible {
    background-color: rgba(127, 127, 127, 0.12);
    box-shadow: inset 0 0 0 1px rgba(127, 127, 127, 0.18);
    color: var(--header-icon-hover-color);
  }

  .header .header-button:active {
    background-color: rgba(127, 127, 127, 0.18);
    box-shadow: inset 0 0 0 1px rgba(127, 127, 127, 0.24);
  }

  .header :global(.icon-button) {
    font-size: 19px;
    color: inherit;
  }

  /* 显示手动下载文件弹框时的遮蔽层 */
  .musk {
    z-index: 100;
    position: fixed;
    left: 0;
    top: 0;
    width: 100%;
    height: 100%;
    opacity: .2;
    background: var(--popover-musk-background-color);
  }

  /* 手动新建下载弹框 */
  .open-download-popover {
    position: fixed;
    left: 4px;
    z-index: 110;
    padding: 8px;
    box-sizing: border-box;
    border-radius: 8px;
    background-color: var(--header-dropdown-menu-background-color);
    border: 1px solid var(--header-dropdown-menu-border-color);
    box-shadow: 0 8px 24px rgba(0, 0, 0, .16);
    animation: popupPopIn .12s ease-out;
  }

  @keyframes popupPopIn {
    from {
      opacity: 0;
      transform: translateY(-2px) scale(0.98);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  .popover-arrow {
    position: absolute;
    top: -5px;
    width: 8px;
    height: 8px;
    background-color: var(--header-dropdown-menu-background-color);
    border-top: 1px solid var(--header-dropdown-menu-border-color);
    border-left: 1px solid var(--header-dropdown-menu-border-color);
    transform: translateX(-50%) rotate(45deg);
    pointer-events: none;
  }

  .popover-textarea-wrap {
    position: relative;
    width: 100%;
  }

  .popover-textarea {
    display: block;
    width: 100%;
    min-height: 31px;
    max-height: 94px;
    padding: 5px 24px 5px 11px;
    border-radius: 8px;
    border: 1px solid var(--header-search-border-color, #dcdfe6);
    outline: none;
    resize: none;
    box-sizing: border-box;
    font-size: 14px;
    line-height: 1.5;
    font-family: inherit;
    color: var(--popover-textarea-color);
    background-color: var(--popover-textarea-background-color);
    transition: border-color .16s ease;
  }

  .popover-textarea:focus {
    border-color: var(--popover-textarea-focus-border-color);
  }

  .popover-textarea::placeholder {
    color: var(--popover-textarea-placeholder-color);
    font-size: 14px;
  }

  .popover-textarea::-webkit-scrollbar {
    width: 5px;
    background-color: transparent;
  }

  .popover-textarea::-webkit-scrollbar-thumb {
    background-color: rgba(144, 147, 153, .3);
    border-radius: 4px;
  }

  .popover-textarea::-webkit-scrollbar-thumb:window-inactive {
    background-color: rgba(157, 165, 183, 0.7);
  }

  .textarea-clear-btn {
    position: absolute;
    top: 7px;
    right: 6px;
    width: 16px;
    height: 16px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: rgba(144, 147, 153, .22);
    color: var(--popover-textarea-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .textarea-clear-btn:hover {
    background: rgba(144, 147, 153, .38);
  }

  /* 下拉菜单 */
  .header-dropdown-menu {
    position: fixed;
    z-index: 120;
    padding: 5px;
    min-width: 118px;
    border-radius: 8px;
    background-color: var(--header-dropdown-menu-background-color);
    border: 1px solid var(--header-dropdown-menu-border-color);
    box-shadow: 0 8px 24px rgba(0, 0, 0, .16);
    display: flex;
    flex-direction: column;
    opacity: 0;
    transform: translateY(-2px) scale(0.98);
    transition: opacity .12s ease, transform .12s ease;
  }

  .header-dropdown-menu.is-ready {
    opacity: 1;
    transform: translateY(0) scale(1);
  }

  .dropdown-arrow {
    position: absolute;
    top: -5px;
    width: 8px;
    height: 8px;
    background-color: var(--header-dropdown-menu-background-color);
    border-top: 1px solid var(--header-dropdown-menu-border-color);
    border-left: 1px solid var(--header-dropdown-menu-border-color);
    transform: translateX(-50%) rotate(45deg);
    pointer-events: none;
  }

  .dropdown-item {
    display: block;
    width: 100%;
    border: none;
    outline: none;
    border-radius: 5px;
    background: transparent;
    text-align: left;
    line-height: 30px;
    padding: 0 11px;
    margin: 0;
    font-size: 13px;
    font-family: inherit;
    white-space: nowrap;
    cursor: pointer;
    color: var(--header-dropdown-menu-item-color);
    box-sizing: border-box;
    transition: background-color .14s ease, color .14s ease;
  }

  .dropdown-item:not(.is-disabled):hover,
  .dropdown-item:not(.is-disabled):focus-visible {
    background-color: var(--header-dropdown-menu-item-hover-background-color);
    color: var(--header-dropdown-menu-item-hover-color);
  }

  .dropdown-item.is-danger {
    color: var(--header-dropdown-menu-item-danger-color, #d93025);
  }

  .dropdown-item.is-danger:not(.is-disabled):hover,
  .dropdown-item.is-danger:not(.is-disabled):focus-visible {
    background-color: var(--header-dropdown-menu-item-danger-hover-background-color, rgba(217, 48, 37, 0.08));
    color: var(--header-dropdown-menu-item-danger-color, #d93025);
  }

  .dropdown-item.is-disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .dropdown-divider {
    height: 0;
    margin: 4px 0;
    border-top: 1px solid var(--header-dropdown-menu-border-color);
  }

  /* 下载内容区域 */
  .content {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    margin: 8px 0 0 7px;
  }

  .header .header-button.is-active-toggle {
    color: var(--content-file-filename-color, #409eff);
    background-color: rgba(64, 158, 255, 0.12);
  }

  .new-download-target-row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 7px;
  }

  .new-download-target-label {
    font-size: 11.5px;
    color: var(--content-file-muted-color);
    white-space: nowrap;
  }

  .new-download-target-select {
    flex: 1 1 auto;
    min-width: 0;
    height: 25px;
    padding: 0 6px;
    border-radius: 5px;
    border: 1px solid var(--header-search-border-color);
    background-color: var(--popover-textarea-background-color, var(--background-color));
    color: var(--popover-color, var(--header-search-color));
    font-size: 11.5px;
    font-family: inherit;
    outline: none;
  }

  .new-download-submit-btn {
    height: 25px;
    padding: 0 10px;
    border: none;
    border-radius: 5px;
    background-color: var(--content-file-filename-color, #1668dc);
    color: #ffffff;
    font-size: 11.5px;
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    flex-shrink: 0;
  }

  .new-download-submit-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* 无框下划线式来源筛选栏（无第三方时自动隐藏） */
  .popup-source-strip {
    display: flex;
    align-items: center;
    gap: 1px;
    padding: 0 8px;
    height: 30px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--header-divider-color, var(--content-file-border-color));
    overflow-x: auto;
    scrollbar-width: none;
    -webkit-mask-image: linear-gradient(to right, #000 0%, #000 92%, transparent 100%);
    mask-image: linear-gradient(to right, #000 0%, #000 92%, transparent 100%);
  }

  .popup-source-strip::-webkit-scrollbar {
    display: none;
  }

  .source-tab {
    position: relative;
    height: 30px;
    padding: 0 7px;
    border: none;
    background: transparent;
    color: var(--content-file-muted-color);
    font-size: 11.5px;
    font-weight: 500;
    font-family: inherit;
    white-space: nowrap;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    transition: color 140ms ease;
  }

  .source-tab:hover {
    color: var(--content-file-color);
  }

  .source-tab.is-active {
    color: var(--content-file-filename-color);
    font-weight: 600;
  }

  .source-tab.is-active::after {
    content: "";
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: 0;
    height: 2px;
    border-radius: 2px 2px 0 0;
    background-color: var(--tab-accent, var(--content-file-filename-color));
  }

  .source-tab-count {
    font-size: 10px;
    opacity: 0.72;
    font-variant-numeric: tabular-nums;
  }

  .source-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-block;
  }

  .source-dot.ok { background-color: #16a34a; }
  .source-dot.warn { background-color: #f59e0b; }
  .source-dot.err { background-color: #ef4444; }

  .popup-alert-strip {
    flex-shrink: 0;
    border-bottom: 1px solid var(--header-divider-color, var(--content-file-border-color));
    background-color: var(--content-file-muted-background-color, var(--background-color));
    font-size: 11.5px;
    color: var(--content-file-color);
  }

  .popup-alert-row {
    padding: 5px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
  }

  .popup-alert-text {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .popup-alert-expand {
    padding: 5px 10px 8px;
    border-top: 1px dashed var(--header-divider-color, var(--content-file-border-color));
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .popup-alert-desc {
    line-height: 1.4;
    word-break: break-word;
  }

  .popup-alert-actions {
    display: flex;
    gap: 10px;
    margin-top: 2px;
  }

  .popup-inline-link {
    border: none;
    background: transparent;
    padding: 0;
    font-size: 11px;
    font-weight: 500;
    font-family: inherit;
    color: var(--content-file-filename-color);
    cursor: pointer;
    flex-shrink: 0;
  }

  .popup-inline-link:hover {
    text-decoration: underline;
  }

  .popup-batch-bar {
    flex-shrink: 0;
    padding: 7px 10px;
    border-top: 1px solid var(--header-divider-color, var(--content-file-border-color));
    background-color: var(--content-file-background-color);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .popup-batch-left,
  .popup-batch-right {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--content-file-color);
  }

  .popup-batch-right {
    max-width: 58%;
  }

  .popup-slim-foot {
    flex-shrink: 0;
    padding: 5px 10px;
    border-top: 1px solid var(--header-divider-color, var(--content-file-border-color));
    background-color: var(--content-file-muted-background-color, var(--background-color));
    font-size: 10.5px;
    color: var(--content-file-muted-color);
  }

  .popup-slim-foot-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .popup-slim-foot-summary {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .popup-slim-foot-detail {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px dashed var(--header-divider-color, var(--content-file-border-color));
    line-height: 1.45;
  }

  .ext-send-menu {
    position: fixed;
    z-index: 160;
    width: 208px;
    padding: 4px;
    border-radius: 8px;
    background-color: var(--header-dropdown-menu-background-color);
    border: 1px solid var(--header-dropdown-menu-border-color);
    box-shadow: 0 10px 26px rgba(0, 0, 0, .2);
    box-sizing: border-box;
  }

  .ext-send-menu-head {
    padding: 4px 8px 5px;
    font-size: 11px;
    font-weight: 600;
    color: var(--content-file-muted-color);
    border-bottom: 1px solid var(--header-divider-color, var(--header-dropdown-menu-border-color));
    margin-bottom: 3px;
  }

  .ext-send-menu-item {
    width: 100%;
    border: none;
    background: transparent;
    color: var(--header-dropdown-menu-item-color);
    padding: 6px 8px;
    border-radius: 5px;
    font-size: 12px;
    font-family: inherit;
    text-align: left;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    box-sizing: border-box;
    transition: background-color .14s ease, color .14s ease;
  }

  .ext-send-menu-item:hover {
    background-color: var(--header-dropdown-menu-item-hover-background-color);
    color: var(--header-dropdown-menu-item-hover-color);
  }

  .ext-send-menu-name {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ext-send-menu-cap {
    font-size: 10.5px;
    opacity: 0.72;
    flex-shrink: 0;
  }

  .popup-ext-toast {
    position: fixed;
    left: 50%;
    bottom: 14px;
    transform: translateX(-50%);
    z-index: 180;
    max-width: 92%;
    padding: 6px 12px;
    border-radius: 999px;
    background-color: var(--tip-background-color, #303133);
    color: var(--tip-color, #ffffff);
    font-size: 11.5px;
    font-weight: 500;
    box-shadow: 0 6px 18px rgba(0, 0, 0, .24);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
  }

  .popup-ext-toast-btn {
    border: none;
    background: rgba(255, 255, 255, 0.18);
    color: inherit;
    border-radius: 999px;
    padding: 2px 7px;
    font-size: 11px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
  }

  .empty-state {
    position: absolute;
    inset: 0 8px 0 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    color: var(--content-file-filename-gray-color);
  }

  .empty-state-illustration {
    width: clamp(252px, 66%, 300px);
    height: auto;
    filter: var(--empty-state-illustration-filter, none);
    opacity: var(--empty-state-illustration-opacity, 1);
  }

  /* 返回顶部按钮 */
  .backtop-button {
    position: fixed;
    right: 16px;
    bottom: 20px;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 1px solid var(--popover-border-color, rgba(0, 0, 0, .08));
    border-radius: 50%;
    background-color: var(--popover-background-color, #ffffff);
    color: var(--content-file-filename-color, #409eff);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 4px 12px rgba(0, 0, 0, .18);
    cursor: pointer;
    z-index: 5;
    transition: background-color .16s ease, transform .16s ease;
  }

  .backtop-button:hover {
    background-color: var(--content-file-hover-background-color, var(--popover-background-color, #f2f6fc));
    transform: translateY(-1px);
  }

  @media (prefers-reduced-motion: reduce) {
    .open-download-popover,
    .header-dropdown-menu,
    .backtop-button {
      animation: none;
      transition: none;
    }
  }

  /* 确认弹窗 */
  .delete-confirm-overlay {
    position: fixed;
    inset: 0;
    z-index: 300;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 18px;
    box-sizing: border-box;
    background-color: rgba(0, 0, 0, .24);
  }

  .delete-confirm-dialog {
    width: min(320px, 100%);
    display: grid;
    grid-template-columns: 34px 1fr;
    column-gap: 10px;
    row-gap: 14px;
    padding: 16px;
    border: 1px solid var(--popover-border-color);
    border-radius: 8px;
    box-sizing: border-box;
    color: var(--popover-color);
    background-color: var(--popover-background-color);
    box-shadow: 0 10px 28px rgba(0, 0, 0, .18);
  }

  .delete-confirm-icon {
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    color: var(--delete-confirm-danger-color, var(--header-dropdown-menu-item-danger-color, #d93025));
    background-color: var(--delete-confirm-danger-background-color, rgba(217, 48, 37, .10));
  }

  .delete-confirm-content h2 {
    margin: 0 0 6px;
    line-height: 20px;
    font-size: 14px;
    font-weight: 600;
    color: var(--popover-color);
  }

  .delete-confirm-content p {
    margin: 0;
    line-height: 18px;
    font-size: 12px;
    color: var(--content-file-url-color, var(--popover-color));
    word-break: break-word;
  }

  .delete-confirm-actions {
    grid-column: 1 / -1;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .delete-confirm-button {
    min-width: 64px;
    height: 28px;
    padding: 0 12px;
    border-radius: 6px;
    border: 1px solid var(--popover-border-color);
    font-size: 12px;
    line-height: 26px;
    font-family: inherit;
    cursor: pointer;
    transition: background-color .18s ease, border-color .18s ease, color .18s ease;
  }

  .delete-confirm-button.secondary {
    color: var(--popover-color);
    background-color: var(--popover-background-color);
  }

  .delete-confirm-button.secondary:hover {
    color: var(--popover-color);
    background-color: rgba(127, 127, 127, .12);
  }

  .delete-confirm-button.danger {
    color: #fff;
    border-color: var(--delete-confirm-danger-color, #d93025);
    background-color: var(--delete-confirm-danger-color, #d93025);
  }

  .delete-confirm-button.danger:hover {
    border-color: var(--delete-confirm-danger-hover-color, #b3261e);
    background-color: var(--delete-confirm-danger-hover-color, #b3261e);
  }

  .delete-confirm-button.primary {
    color: #fff;
    border-color: var(--download-confirm-primary-color, #1d6fe2);
    background-color: var(--download-confirm-primary-color, #1d6fe2);
  }

  .delete-confirm-button.primary:hover {
    border-color: var(--download-confirm-primary-hover-color, #155ec4);
    background-color: var(--download-confirm-primary-hover-color, #155ec4);
  }

  .download-confirm-icon {
    color: var(--download-confirm-primary-color, var(--content-file-filename-color, #1d6fe2));
    background-color: var(--download-confirm-primary-background-color, rgba(64, 158, 255, .12));
  }

  .download-confirm-message {
    word-break: break-all;
  }
</style>
