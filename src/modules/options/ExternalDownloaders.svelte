<script>
  import { onMount, tick } from 'svelte'
  import Icon from '../../components/Icon.svelte'
  import Switch from '../../components/Switch.svelte'
  import Popconfirm from '../../components/Popconfirm.svelte'
  import storage from '../../utils/storage'
  import {
    computeConfigFingerprint,
    DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR,
    EXTERNAL_PRESET_LIST,
    getExternalPreset,
    interpolateTemplate,
    normalizeExternalBehavior,
    normalizeExternalProfiles,
    toOriginPattern
  } from '../../utils/externalDownloaders/presets'
  import {
    deleteExternalSecret,
    getExternalSecretsMap,
    hasExternalSecret,
    normalizeSecret,
    setExternalSecret
  } from '../../utils/externalDownloaders/secrets'
  import {
    deleteProfileRuntimeStatus,
    ERROR_CODES,
    getRuntimeStatusMap,
    isEffectiveStatusVerified,
    resolveEffectiveRuntimeStatus,
    setProfileRuntimeStatus,
    VERIFICATION_STATUS
  } from '../../utils/externalDownloaders/health'
  import {
    ensureProfileOriginPermission,
    getGrantedOriginPermissions,
    removeOriginPermission
  } from '../../utils/externalDownloaders/permissions'
  import { buildSanitizedPreview } from '../../utils/externalDownloaders/adapters'
  import {
    confirmManualExternalProfileBg,
    launchSchemeUri,
    syncExternalContextMenusBg,
    verifyExternalProfileBg
  } from '../../utils/externalDownloaders/client'

  let { i18data, focusProfileId = '' } = $props()

  const SAMPLE_TASK = {
    url: 'https://example.com/archive/sample-package.zip',
    filename: 'sample-package.zip',
    referrer: 'https://example.com/downloads'
  }

  let show = $state(false)
  let enabled = $state(false)
  let profiles = $state([])
  let behavior = $state({ ...DEFAULT_EXTERNAL_DOWNLOADER_BEHAVIOR })
  let secretsMap = $state({})
  let rawStatusMap = $state({})
  let grantedOrigins = $state([])

  let capabilityFilter = $state('all') // 'all' | 'panel' | 'sendonly'
  let verifyingIds = $state({})
  let awaitingManualConfirmIds = $state({})
  let verifyingAll = $state(false)
  let highlightProfileId = $state('')
  let feedbackBanner = $state({ text: '', tone: 'info' })
  let feedbackTimer = null

  // 右侧滑出抽屉状态
  let drawerOpen = $state(false)
  let editingId = $state(null)
  let editingOriginalFingerprint = $state('')
  let editingWasVerified = $state(false)
  let draftPresetId = $state('aria2')
  let draftName = $state('')
  let draftEndpoint = $state('')
  let draftSaveDir = $state('')
  let draftWebUiUrl = $state('')
  let draftShowInPanel = $state(true)
  let draftHeadless = $state(false)
  let draftSchemeTemplate = $state('')
  let draftWebhookMethod = $state('POST')
  let draftWebhookBodyTemplate = $state('')
  let draftToken = $state('')
  let draftUsername = $state('')
  let draftPassword = $state('')
  let draftCustomHeaders = $state('')
  let drawerPreviewText = $state('')
  let drawerErrorText = $state('')

  let initializing = true

  const panelPresets = EXTERNAL_PRESET_LIST.filter(p => p.panelSyncCapable)
  const sendOnlyPresets = EXTERNAL_PRESET_LIST.filter(p => !p.panelSyncCapable)

  const effectiveStatusMap = $derived.by(() => {
    const map = {}
    for (const profile of profiles) {
      map[profile.id] = resolveEffectiveRuntimeStatus(
        profile,
        rawStatusMap[profile.id],
        secretsMap[profile.id] || null
      )
    }
    return map
  })

  const panelProfiles = $derived(profiles.filter(p => p.panelSyncCapable))
  const sendOnlyProfiles = $derived(profiles.filter(p => !p.panelSyncCapable))

  const verifiedContextMenuProfiles = $derived.by(() => {
    if (!enabled || !behavior.enableContextMenu) {
      return []
    }
    return profiles
      .filter(p => p.enabled && isEffectiveStatusVerified(effectiveStatusMap[p.id]))
      .sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)))
  })

  const excludedContextMenuProfiles = $derived(
    profiles.filter(p => p.enabled && !isEffectiveStatusVerified(effectiveStatusMap[p.id]))
  )

  const secretCount = $derived(
    profiles.filter(p => hasExternalSecret(secretsMap[p.id])).length
  )

  const currentPreset = $derived(getExternalPreset(draftPresetId))

  const draftOriginHint = $derived(
    currentPreset.tier === 'tier1'
      ? (toOriginPattern(draftEndpoint) || i18data.extInvalidUrl)
      : ''
  )

  const draftSchemePreview = $derived(
    currentPreset.tier === 'tier2'
      ? interpolateTemplate(draftSchemeTemplate || currentPreset.defaultScheme, SAMPLE_TASK)
      : ''
  )

  const isEditingDrifted = $derived.by(() => {
    if (!drawerOpen || !editingId || !editingWasVerified || !editingOriginalFingerprint) {
      return false
    }
    const candidate = buildDraftProfileObject()
    const candidateSecret = buildDraftSecretObject()
    return computeConfigFingerprint(candidate, candidateSecret) !== editingOriginalFingerprint
  })

  function showFeedback(text, tone = 'info') {
    feedbackBanner = { text, tone }
    if (feedbackTimer) {
      clearTimeout(feedbackTimer)
    }
    feedbackTimer = setTimeout(() => {
      feedbackBanner = { text: '', tone: 'info' }
      feedbackTimer = null
    }, 3200)
  }

  function formatErrorCode(code, detail = '') {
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
      case ERROR_CODES.INVALID_CONFIG:
        return detail || i18data.extInvalidUrl
      default:
        return detail || i18data.extErrRequestFailed
    }
  }

  function getReasonText(preset) {
    if (!preset || !preset.panelSyncReasonKey) {
      return ''
    }
    return i18data[preset.panelSyncReasonKey] || ''
  }

  async function refreshAllState() {
    const [settings, nextSecrets, nextStatuses, nextOrigins] = await Promise.all([
      storage.getMany([
        'external_downloader_enabled',
        'external_downloader_profiles',
        'external_downloader_behavior'
      ]),
      getExternalSecretsMap(),
      getRuntimeStatusMap(),
      getGrantedOriginPermissions()
    ])

    enabled = Boolean(settings && settings.external_downloader_enabled)
    profiles = normalizeExternalProfiles(settings && settings.external_downloader_profiles)
    behavior = normalizeExternalBehavior(settings && settings.external_downloader_behavior)
    secretsMap = nextSecrets
    rawStatusMap = nextStatuses
    grantedOrigins = nextOrigins
  }

  onMount(() => {
    let disposed = false

    ;(async () => {
      try {
        await refreshAllState()
      } catch (error) {
        console.warn('Failed to initialize ExternalDownloaders page:', error)
      } finally {
        if (!disposed) {
          initializing = false
          show = true
        }
      }
    })()

    const storageListener = (changes, areaName) => {
      if (areaName !== 'sync' && areaName !== 'local') {
        return
      }
      if (
        changes.external_downloader_enabled ||
        changes.external_downloader_profiles ||
        changes.external_downloader_behavior ||
        changes.external_downloader_runtime_status ||
        changes.external_downloader_secrets
      ) {
        refreshAllState().catch(() => {})
      }
    }

    const permListener = () => {
      getGrantedOriginPermissions().then((origins) => {
        if (!disposed) {
          grantedOrigins = origins
        }
      })
    }

    const keydownListener = (event) => {
      if (event.key === 'Escape' && drawerOpen) {
        closeDrawer()
      }
    }

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(storageListener)
    }
    if (typeof chrome !== 'undefined' && chrome.permissions) {
      chrome.permissions.onAdded?.addListener(permListener)
      chrome.permissions.onRemoved?.addListener(permListener)
    }
    window.addEventListener('keydown', keydownListener)

    return () => {
      disposed = true
      if (feedbackTimer) {
        clearTimeout(feedbackTimer)
      }
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.removeListener(storageListener)
      }
      if (typeof chrome !== 'undefined' && chrome.permissions) {
        chrome.permissions.onAdded?.removeListener(permListener)
        chrome.permissions.onRemoved?.removeListener(permListener)
      }
      window.removeEventListener('keydown', keydownListener)
    }
  })

  $effect(() => {
    const targetId = focusProfileId
    if (!show || !targetId) {
      return
    }
    highlightProfileId = targetId
    tick().then(() => {
      const row = document.querySelector(`[data-ext-profile-row="${CSS.escape(targetId)}"]`)
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    })
    const timer = setTimeout(() => {
      if (highlightProfileId === targetId) {
        highlightProfileId = ''
      }
    }, 2600)
    return () => clearTimeout(timer)
  })

  async function persistProfiles(nextProfiles) {
    const normalized = normalizeExternalProfiles(nextProfiles)
    profiles = normalized
    if (!initializing) {
      await storage.set('external_downloader_profiles', normalized)
      await syncExternalContextMenusBg()
    }
  }

  async function persistBehavior(patch) {
    const next = normalizeExternalBehavior({ ...behavior, ...patch })
    behavior = next
    if (!initializing) {
      await storage.set('external_downloader_behavior', next)
      await syncExternalContextMenusBg()
    }
  }

  async function updateMasterEnabled(val) {
    enabled = Boolean(val)
    if (!initializing) {
      await storage.set('external_downloader_enabled', enabled)
      await syncExternalContextMenusBg()
    }
  }

  async function toggleProfileEnabled(profile) {
    const next = profiles.map(item => (
      item.id === profile.id ? { ...item, enabled: !item.enabled } : item
    ))
    await persistProfiles(next)
  }

  async function setDefaultProfile(profile) {
    const next = profiles.map(item => ({
      ...item,
      isDefault: item.id === profile.id,
      enabled: item.id === profile.id ? true : item.enabled
    }))
    await persistProfiles(next)
  }

  async function deleteProfile(profile) {
    const next = profiles.filter(item => item.id !== profile.id)
    await persistProfiles(next)
    await deleteExternalSecret(profile.id)
    await deleteProfileRuntimeStatus(profile.id)
    const nextSecrets = { ...secretsMap }
    delete nextSecrets[profile.id]
    secretsMap = nextSecrets
    const nextStatuses = { ...rawStatusMap }
    delete nextStatuses[profile.id]
    rawStatusMap = nextStatuses
    await syncExternalContextMenusBg()
  }

  async function handleVerifyProfile(profile) {
    if (!profile) {
      return
    }
    verifyingIds = { ...verifyingIds, [profile.id]: true }
    try {
      if (profile.tier === 'tier1') {
        const perm = await ensureProfileOriginPermission(profile, { interactive: true })
        grantedOrigins = await getGrantedOriginPermissions()
        if (!perm.ok) {
          const status = await setProfileRuntimeStatus(profile.id, {
            status: VERIFICATION_STATUS.PERMISSION_REVOKED,
            lastErrorCode: perm.code || ERROR_CODES.PERMISSION_REVOKED,
            lastErrorMessage: perm.origin || profile.endpoint || '',
            lastErrorAt: Date.now()
          })
          rawStatusMap = { ...rawStatusMap, [profile.id]: status }
          showFeedback(i18data.extErrPermissionRevoked, 'error')
          return
        }
      }

      const res = await verifyExternalProfileBg(profile.id)
      if (res && res.runtimeStatus) {
        rawStatusMap = { ...rawStatusMap, [profile.id]: res.runtimeStatus }
      }
      if (res && res.success) {
        if (res.requiresManualConfirm && res.schemeUri) {
          launchSchemeUri(res.schemeUri)
          awaitingManualConfirmIds = { ...awaitingManualConfirmIds, [profile.id]: true }
          showFeedback(i18data.extSchemeLaunchPrompt.replace('{}', profile.name), 'info')
        } else {
          showFeedback(i18data.extVerifySuccess.replace('{}', profile.name), 'success')
        }
      } else {
        const msg = formatErrorCode(res && res.errorCode, res && res.errorMessage)
        showFeedback(`${profile.name}: ${msg}`, 'error')
      }
    } finally {
      const nextVerifying = { ...verifyingIds }
      delete nextVerifying[profile.id]
      verifyingIds = nextVerifying
    }
  }

  async function handleConfirmManual(profile) {
    const res = await confirmManualExternalProfileBg(profile.id)
    if (res && res.runtimeStatus) {
      rawStatusMap = { ...rawStatusMap, [profile.id]: res.runtimeStatus }
    }
    const nextAwaiting = { ...awaitingManualConfirmIds }
    delete nextAwaiting[profile.id]
    awaitingManualConfirmIds = nextAwaiting
    showFeedback(i18data.extVerifySuccess.replace('{}', profile.name), 'success')
  }

  async function handleVerifyAll() {
    if (verifyingAll) {
      return
    }
    const targets = profiles.filter(p => p.enabled && p.tier === 'tier1')
    if (!targets.length) {
      return
    }
    verifyingAll = true
    let okCount = 0
    let failCount = 0
    try {
      for (const target of targets) {
        const res = await verifyExternalProfileBg(target.id)
        if (res && res.runtimeStatus) {
          rawStatusMap = { ...rawStatusMap, [target.id]: res.runtimeStatus }
        }
        if (res && res.success) {
          okCount += 1
        } else {
          failCount += 1
        }
      }
      showFeedback(
        i18data.extVerifyAllSummary
          .replace('{}', String(okCount))
          .replace('{}', String(failCount)),
        failCount > 0 ? 'error' : 'success'
      )
    } finally {
      verifyingAll = false
    }
  }

  async function handleRevokeOrigin(origin) {
    await removeOriginPermission(origin)
    grantedOrigins = await getGrantedOriginPermissions()
    for (const profile of profiles) {
      if (profile.tier === 'tier1' && toOriginPattern(profile.endpoint) === origin) {
        const nextStatus = await setProfileRuntimeStatus(profile.id, {
          status: VERIFICATION_STATUS.PERMISSION_REVOKED,
          lastErrorCode: ERROR_CODES.PERMISSION_REVOKED,
          lastErrorMessage: origin,
          lastErrorAt: Date.now()
        })
        rawStatusMap = { ...rawStatusMap, [profile.id]: nextStatus }
      }
    }
    await syncExternalContextMenusBg()
    showFeedback(i18data.extOriginRevokedToast.replace('{}', origin), 'info')
  }

  // ==================== 抽屉逻辑 ====================
  function openAddDrawer() {
    editingId = null
    editingOriginalFingerprint = ''
    editingWasVerified = false
    applyPresetDefaults('aria2', true)
    drawerPreviewText = ''
    drawerErrorText = ''
    drawerOpen = true
  }

  function openEditDrawer(profile) {
    const preset = getExternalPreset(profile.preset)
    const secret = normalizeSecret(secretsMap[profile.id])
    const status = effectiveStatusMap[profile.id]

    editingId = profile.id
    editingOriginalFingerprint = computeConfigFingerprint(profile, secret)
    editingWasVerified = isEffectiveStatusVerified(status)

    draftPresetId = preset.id
    draftName = profile.name
    draftEndpoint = profile.endpoint || preset.defaultEndpoint || ''
    draftSaveDir = profile.saveDir || ''
    draftWebUiUrl = profile.webUiUrl || ''
    draftShowInPanel = preset.panelSyncCapable ? Boolean(profile.showInPanel) : false
    draftHeadless = Boolean(profile.headless)
    draftSchemeTemplate = profile.schemeTemplate || preset.defaultScheme || ''
    draftWebhookMethod = profile.webhookMethod || preset.defaultMethod || 'POST'
    draftWebhookBodyTemplate = profile.webhookBodyTemplate || preset.defaultBody || ''
    draftToken = secret.token
    draftUsername = secret.username
    draftPassword = secret.password
    draftCustomHeaders = secret.customHeaders || preset.defaultHeaders || ''
    drawerPreviewText = ''
    drawerErrorText = ''
    drawerOpen = true
  }

  function applyPresetDefaults(presetId, forceResetName = false) {
    const preset = getExternalPreset(presetId)
    draftPresetId = preset.id
    if (forceResetName || !editingId) {
      draftName = preset.name
    }
    draftEndpoint = preset.defaultEndpoint || ''
    draftSaveDir = ''
    draftWebUiUrl = ''
    draftShowInPanel = preset.panelSyncCapable
    draftHeadless = false
    draftSchemeTemplate = preset.defaultScheme || ''
    draftWebhookMethod = preset.defaultMethod || 'POST'
    draftWebhookBodyTemplate = preset.defaultBody || ''
    draftToken = ''
    draftUsername = ''
    draftPassword = ''
    draftCustomHeaders = preset.defaultHeaders || ''
    drawerPreviewText = ''
    drawerErrorText = ''
  }

  function closeDrawer() {
    drawerOpen = false
  }

  function buildDraftProfileObject() {
    const preset = getExternalPreset(draftPresetId)
    return {
      id: editingId || `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: draftName.trim() || preset.name,
      preset: preset.id,
      tier: preset.tier,
      panelSyncCapable: Boolean(preset.panelSyncCapable),
      showInPanel: preset.panelSyncCapable ? Boolean(draftShowInPanel) : false,
      enabled: true,
      isDefault: profiles.length === 0,
      endpoint: draftEndpoint.trim(),
      saveDir: draftSaveDir.trim(),
      webUiUrl: draftWebUiUrl.trim(),
      headless: Boolean(draftHeadless),
      schemeTemplate: draftSchemeTemplate.trim() || preset.defaultScheme || '',
      webhookMethod: draftWebhookMethod || 'POST',
      webhookBodyTemplate: draftWebhookBodyTemplate
    }
  }

  function buildDraftSecretObject() {
    return normalizeSecret({
      token: draftToken,
      username: draftUsername,
      password: draftPassword,
      customHeaders: draftCustomHeaders
    })
  }

  function insertTemplateVariable(field, token) {
    if (field === 'webhookBody') {
      draftWebhookBodyTemplate = `${draftWebhookBodyTemplate || ''}${token}`
    } else if (field === 'scheme') {
      draftSchemeTemplate = `${draftSchemeTemplate || ''}${token}`
    }
  }

  function handlePreviewRequest() {
    drawerErrorText = ''
    const draftProfile = buildDraftProfileObject()
    const draftSecret = buildDraftSecretObject()
    drawerPreviewText = buildSanitizedPreview(draftProfile, draftSecret, SAMPLE_TASK)
  }

  async function handleSaveDrawer() {
    drawerErrorText = ''
    const draftProfile = buildDraftProfileObject()
    const draftSecret = buildDraftSecretObject()

    if (draftProfile.tier === 'tier1' && !toOriginPattern(draftProfile.endpoint)) {
      drawerErrorText = i18data.extInvalidUrl
      return
    }

    if (draftProfile.preset === 'webhook' && draftSecret.customHeaders) {
      try {
        const parsed = JSON.parse(draftSecret.customHeaders)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          drawerErrorText = i18data.extInvalidHeadersJson
          return
        }
      } catch (error) {
        drawerErrorText = i18data.extInvalidHeadersJson
        return
      }
    }

    const existingIndex = profiles.findIndex(item => item.id === draftProfile.id)
    let drifted = false
    if (existingIndex >= 0) {
      const prev = profiles[existingIndex]
      const prevSecret = secretsMap[prev.id] || null
      drifted = computeConfigFingerprint(draftProfile, draftSecret) !== computeConfigFingerprint(prev, prevSecret)
      draftProfile.isDefault = prev.isDefault
      draftProfile.enabled = prev.enabled
    }

    // 保存凭证到本地（永不云同步）
    await setExternalSecret(draftProfile.id, draftSecret)
    secretsMap = await getExternalSecretsMap()

    // 若连接参数变更，强制重置验证态
    if (existingIndex >= 0 && drifted) {
      const resetStatus = await setProfileRuntimeStatus(draftProfile.id, {
        status: VERIFICATION_STATUS.UNVERIFIED,
        verifiedConfigFingerprint: null,
        lastErrorCode: null,
        lastErrorMessage: ''
      })
      rawStatusMap = { ...rawStatusMap, [draftProfile.id]: resetStatus }
    }

    const nextProfiles = existingIndex >= 0
      ? profiles.map((item, i) => (i === existingIndex ? draftProfile : item))
      : [...profiles, draftProfile]

    await persistProfiles(nextProfiles)
    closeDrawer()

    if (drifted) {
      showFeedback(i18data.extConfigDriftedSaved.replace('{}', draftProfile.name), 'info')
    } else {
      showFeedback(i18data.extProfileSaved.replace('{}', draftProfile.name), 'success')
    }
  }
</script>

{#if show}
  <div class="ext-page">
    {#if feedbackBanner.text}
      <div
        class="feedback-toast"
        class:is-success={feedbackBanner.tone === 'success'}
        class:is-error={feedbackBanner.tone === 'error'}
        role="status"
      >
        {feedbackBanner.text}
      </div>
    {/if}

    <div class="section-head">
      <h2 class="section-title">{i18data.extTitle}</h2>
      <span class="section-meta">{i18data.extSubtitle}</span>
    </div>
    <div class="box-card">
      <div class="card-body">
        <div class="setting-row pointer">
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div class="setting-row-copy" onclick={() => updateMasterEnabled(!enabled)}>
            <span class="setting-title">{i18data.extEnableSetting}</span>
            <span class="setting-desc">{i18data.extEnableDesc}</span>
          </div>
          <Switch checked={enabled} ariaLabel={i18data.extEnableSetting} onchange={updateMasterEnabled} />
        </div>

        <div class="capability-note-row">
          <div>
            <div class="capability-note-title">
              <span class="dot ok"></span>
              <span>{i18data.extPanelCapableGroupTitle}</span>
            </div>
            <div>{i18data.extPanelCapableGroupNote}</div>
          </div>
          <div>
            <div class="capability-note-title">
              <span class="dot warn"></span>
              <span>{i18data.extSendOnlyGroupTitle}</span>
            </div>
            <div>{i18data.extSendOnlyGroupNote}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="section-head">
      <h2 class="section-title">{i18data.extTargetsSectionTitle}</h2>
      <span class="section-meta">
        {i18data.extTargetsSummary
          .replace('{}', String(profiles.length))
          .replace('{}', String(verifiedContextMenuProfiles.length))}
      </span>
    </div>
    <div class="box-card" class:is-dimmed={!enabled}>
      <div class="card-body is-flush">
        <div class="targets-header-bar">
          <div class="segmented-group" role="radiogroup" aria-label={i18data.extTargetsSectionTitle}>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={capabilityFilter === 'all'}
              onclick={() => { capabilityFilter = 'all' }}
            >
              {i18data.extFilterAll}
            </button>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={capabilityFilter === 'panel'}
              onclick={() => { capabilityFilter = 'panel' }}
            >
              {i18data.extFilterPanel}
            </button>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={capabilityFilter === 'sendonly'}
              onclick={() => { capabilityFilter = 'sendonly' }}
            >
              {i18data.extFilterSendOnly}
            </button>
          </div>
          <div class="targets-header-actions">
            {#if profiles.some(p => p.enabled && p.tier === 'tier1')}
              <button
                type="button"
                class="dm-btn dm-btn-ghost"
                disabled={verifyingAll}
                onclick={handleVerifyAll}
              >
                {verifyingAll ? i18data.extVerifying : i18data.extVerifyAll}
              </button>
            {/if}
            <button type="button" class="dm-btn dm-btn-primary" onclick={openAddDrawer}>
              <Icon name="Plus" size="12px" />
              <span>{i18data.extAddTarget}</span>
            </button>
          </div>
        </div>

        {#if (capabilityFilter === 'all' || capabilityFilter === 'panel') && panelProfiles.length > 0}
          <div class="target-group-head">
            <span class="target-group-name">
              <span class="dot ok"></span>
              <span>{i18data.extPanelCapableGroupTitle} ({panelProfiles.length})</span>
            </span>
            <span class="target-group-desc">{i18data.extPanelCapableGroupShort}</span>
          </div>
          {#each panelProfiles as profile (profile.id)}
            {@const preset = getExternalPreset(profile.preset)}
            {@const status = effectiveStatusMap[profile.id]}
            {@const isFault = status.status === VERIFICATION_STATUS.STALE_OFFLINE || status.status === VERIFICATION_STATUS.PERMISSION_REVOKED}
            <div
              class="target-row"
              class:is-disabled={!profile.enabled}
              class:is-highlight={highlightProfileId === profile.id}
              data-ext-profile-row={profile.id}
            >
              <div class="target-row-main">
                <div class="target-row-left">
                  <span class="brand-mark" style:--brand-color={preset.color}>{preset.monogram}</span>
                  <div class="target-copy">
                    <div class="target-title-line">
                      <span class="target-name">{profile.name}</span>
                      <span class="target-sub-tag">{preset.name}</span>
                      {#if profile.isDefault}
                        <span class="target-default-text">· {i18data.extDefaultLabel}</span>
                      {/if}
                      {#if !profile.showInPanel}
                        <span class="target-sub-tag">· {i18data.extHiddenInPanelTag}</span>
                      {/if}
                    </div>
                    <div class="target-meta-line">
                      <span class="target-addr" title={profile.endpoint}>{profile.endpoint}</span>
                      {#if status.status === VERIFICATION_STATUS.VERIFIED}
                        <span class="status-inline is-ok">
                          <span class="dot ok"></span>
                          <span>
                            {i18data.extStatusVerified}{status.latencyMs ? ` · ${status.latencyMs}ms` : ''} · {i18data.extStatusInContextMenu}
                          </span>
                        </span>
                      {:else if status.status === VERIFICATION_STATUS.PERMISSION_REVOKED}
                        <span class="status-inline is-err">
                          <span class="dot err"></span>
                          <span>{i18data.extStatusPermissionRevoked}</span>
                        </span>
                      {:else if status.status === VERIFICATION_STATUS.STALE_OFFLINE}
                        <span class="status-inline is-err">
                          <span class="dot err"></span>
                          <span>{i18data.extStatusOffline}</span>
                        </span>
                      {:else}
                        <span class="status-inline is-warn">
                          <span class="dot warn"></span>
                          <span>{i18data.extStatusUnverified} · {i18data.extStatusNotInContextMenu}</span>
                        </span>
                      {/if}
                    </div>
                  </div>
                </div>
                <div class="target-row-ops">
                  <button
                    type="button"
                    class="star-btn"
                    class:is-default={profile.isDefault}
                    title={profile.isDefault ? i18data.extDefaultLabel : i18data.extSetDefault}
                    aria-label={i18data.extSetDefault}
                    onclick={() => setDefaultProfile(profile)}
                  >
                    <Icon name="StarFilled" size="14px" />
                  </button>
                  <button
                    type="button"
                    class="dm-btn dm-btn-ghost"
                    disabled={Boolean(verifyingIds[profile.id])}
                    onclick={() => handleVerifyProfile(profile)}
                  >
                    {verifyingIds[profile.id] ? i18data.extVerifying : i18data.extVerifyAction}
                  </button>
                  <button type="button" class="dm-btn dm-btn-ghost" onclick={() => openEditDrawer(profile)}>
                    {i18data.extEditAction}
                  </button>
                  <Switch
                    checked={profile.enabled}
                    ariaLabel={profile.name}
                    onchange={() => toggleProfileEnabled(profile)}
                  />
                  <Popconfirm
                    title={i18data.extDeleteConfirm.replace('{}', profile.name)}
                    confirmText={i18data.clearPopConfirmText}
                    cancelText={i18data.clearPopCancelText}
                    onconfirm={() => deleteProfile(profile)}
                  >
                    <button
                      type="button"
                      class="dm-btn dm-btn-danger-ghost"
                      title={i18data.extDeleteAction}
                      aria-label={i18data.extDeleteAction}
                    >
                      <Icon name="Delete" size="14px" />
                    </button>
                  </Popconfirm>
                </div>
              </div>

              {#if isFault}
                <div class="target-inline-notice is-err">
                  <span>{formatErrorCode(status.lastErrorCode, status.lastErrorMessage)}</span>
                  <div class="inline-notice-actions">
                    <button type="button" class="inline-link-btn" onclick={() => openEditDrawer(profile)}>
                      {i18data.extEditAction}
                    </button>
                    <button type="button" class="inline-link-btn is-strong" onclick={() => handleVerifyProfile(profile)}>
                      {i18data.extRetryVerify}
                    </button>
                  </div>
                </div>
              {/if}
            </div>
          {/each}
        {/if}

        {#if (capabilityFilter === 'all' || capabilityFilter === 'sendonly') && sendOnlyProfiles.length > 0}
          <div class="target-group-head">
            <span class="target-group-name">
              <span class="dot warn"></span>
              <span>{i18data.extSendOnlyGroupTitle} ({sendOnlyProfiles.length})</span>
            </span>
            <span class="target-group-desc">{i18data.extSendOnlyGroupShort}</span>
          </div>
          {#each sendOnlyProfiles as profile (profile.id)}
            {@const preset = getExternalPreset(profile.preset)}
            {@const status = effectiveStatusMap[profile.id]}
            {@const isFault = status.status === VERIFICATION_STATUS.STALE_OFFLINE || status.status === VERIFICATION_STATUS.PERMISSION_REVOKED}
            <div
              class="target-row"
              class:is-disabled={!profile.enabled}
              class:is-highlight={highlightProfileId === profile.id}
              data-ext-profile-row={profile.id}
            >
              <div class="target-row-main">
                <div class="target-row-left">
                  <span class="brand-mark" style:--brand-color={preset.color}>{preset.monogram}</span>
                  <div class="target-copy">
                    <div class="target-title-line">
                      <span class="target-name">{profile.name}</span>
                      <span class="target-sub-tag">{preset.name}</span>
                      {#if profile.isDefault}
                        <span class="target-default-text">· {i18data.extDefaultLabel}</span>
                      {/if}
                    </div>
                    <div class="target-meta-line">
                      <span class="target-addr" title={profile.tier === 'tier1' ? profile.endpoint : profile.schemeTemplate}>
                        {profile.tier === 'tier1' ? profile.endpoint : profile.schemeTemplate}
                      </span>
                      {#if status.status === VERIFICATION_STATUS.VERIFIED || status.status === VERIFICATION_STATUS.VERIFIED_MANUAL}
                        <span class="status-inline is-ok">
                          <span class="dot ok"></span>
                          <span>
                            {status.status === VERIFICATION_STATUS.VERIFIED_MANUAL ? i18data.extStatusVerifiedManual : i18data.extStatusVerified} · {i18data.extStatusInContextMenu}
                          </span>
                        </span>
                      {:else if status.status === VERIFICATION_STATUS.PERMISSION_REVOKED}
                        <span class="status-inline is-err">
                          <span class="dot err"></span>
                          <span>{i18data.extStatusPermissionRevoked}</span>
                        </span>
                      {:else if status.status === VERIFICATION_STATUS.STALE_OFFLINE}
                        <span class="status-inline is-err">
                          <span class="dot err"></span>
                          <span>{i18data.extStatusOffline}</span>
                        </span>
                      {:else}
                        <span class="status-inline is-warn">
                          <span class="dot warn"></span>
                          <span>{i18data.extStatusUnverified} · {i18data.extStatusNotInContextMenu}</span>
                        </span>
                      {/if}
                    </div>
                    <div class="target-reason-line">{getReasonText(preset)}</div>
                  </div>
                </div>
                <div class="target-row-ops">
                  <button
                    type="button"
                    class="star-btn"
                    class:is-default={profile.isDefault}
                    title={profile.isDefault ? i18data.extDefaultLabel : i18data.extSetDefault}
                    aria-label={i18data.extSetDefault}
                    onclick={() => setDefaultProfile(profile)}
                  >
                    <Icon name="StarFilled" size="14px" />
                  </button>
                  <button
                    type="button"
                    class="dm-btn dm-btn-ghost"
                    disabled={Boolean(verifyingIds[profile.id])}
                    onclick={() => handleVerifyProfile(profile)}
                  >
                    {verifyingIds[profile.id]
                      ? i18data.extVerifying
                      : (profile.tier === 'tier2' ? i18data.extTestLaunchAction : i18data.extVerifyAction)}
                  </button>
                  <button type="button" class="dm-btn dm-btn-ghost" onclick={() => openEditDrawer(profile)}>
                    {i18data.extEditAction}
                  </button>
                  <Switch
                    checked={profile.enabled}
                    ariaLabel={profile.name}
                    onchange={() => toggleProfileEnabled(profile)}
                  />
                  <Popconfirm
                    title={i18data.extDeleteConfirm.replace('{}', profile.name)}
                    confirmText={i18data.clearPopConfirmText}
                    cancelText={i18data.clearPopCancelText}
                    onconfirm={() => deleteProfile(profile)}
                  >
                    <button
                      type="button"
                      class="dm-btn dm-btn-danger-ghost"
                      title={i18data.extDeleteAction}
                      aria-label={i18data.extDeleteAction}
                    >
                      <Icon name="Delete" size="14px" />
                    </button>
                  </Popconfirm>
                </div>
              </div>

              {#if awaitingManualConfirmIds[profile.id]}
                <div class="target-inline-notice is-info">
                  <span>{i18data.extSchemeConfirmPrompt.replace('{}', profile.name)}</span>
                  <button type="button" class="inline-link-btn is-strong" onclick={() => handleConfirmManual(profile)}>
                    {i18data.extSchemeConfirmAction}
                  </button>
                </div>
              {:else if isFault}
                <div class="target-inline-notice is-err">
                  <span>{formatErrorCode(status.lastErrorCode, status.lastErrorMessage)}</span>
                  <div class="inline-notice-actions">
                    <button type="button" class="inline-link-btn" onclick={() => openEditDrawer(profile)}>
                      {i18data.extEditAction}
                    </button>
                    <button type="button" class="inline-link-btn is-strong" onclick={() => handleVerifyProfile(profile)}>
                      {i18data.extRetryVerify}
                    </button>
                  </div>
                </div>
              {/if}
            </div>
          {/each}
        {/if}

        {#if (capabilityFilter === 'all' && profiles.length === 0) || (capabilityFilter === 'panel' && panelProfiles.length === 0) || (capabilityFilter === 'sendonly' && sendOnlyProfiles.length === 0)}
          <div class="empty-block">{i18data.extTargetsEmpty}</div>
        {/if}
      </div>
    </div>

    <div class="section-head">
      <h2 class="section-title">{i18data.extBehaviorSectionTitle}</h2>
    </div>
    <div class="box-card" class:is-dimmed={!enabled}>
      <div class="card-body">
        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extShowInListSetting}</span>
            <span class="setting-desc">{i18data.extShowInListDesc}</span>
          </div>
          <Switch
            checked={behavior.showExternalInList}
            disabled={!enabled}
            ariaLabel={i18data.extShowInListSetting}
            onchange={(val) => persistBehavior({ showExternalInList: val })}
          />
        </div>
        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extContextMenuSetting}</span>
            <span class="setting-desc">{i18data.extContextMenuDesc}</span>
          </div>
          <Switch
            checked={behavior.enableContextMenu}
            disabled={!enabled}
            ariaLabel={i18data.extContextMenuSetting}
            onchange={(val) => persistBehavior({ enableContextMenu: val })}
          />
        </div>

        <div class="setting-row sub-setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extAutoHideFailedMenuSetting}</span>
            <span class="setting-desc">{i18data.extAutoHideFailedMenuDesc}</span>
          </div>
          <Switch
            checked={behavior.autoHideFailedContextMenu}
            disabled={!enabled || !behavior.enableContextMenu}
            ariaLabel={i18data.extAutoHideFailedMenuSetting}
            onchange={(val) => persistBehavior({ autoHideFailedContextMenu: val })}
          />
        </div>

        {#if enabled && behavior.enableContextMenu}
          <div class="ctx-preview">
            {#if verifiedContextMenuProfiles.length === 0}
              <span class="ctx-preview-empty">{i18data.extContextMenuPreviewEmpty}</span>
            {:else}
              <div class="ctx-preview-head">
                <span>{i18data.extContextMenuPreviewTitle}</span>
                <span>{i18data.extContextMenuPreviewCount.replace('{}', String(verifiedContextMenuProfiles.length))}</span>
              </div>
              <div class="ctx-preview-list">
                {#each verifiedContextMenuProfiles as target (target.id)}
                  <span class="ctx-preview-item">
                    {target.isDefault ? `★ ${target.name}` : target.name}
                  </span>
                {/each}
              </div>
            {/if}
            {#if excludedContextMenuProfiles.length > 0}
              <div class="ctx-preview-excluded">
                {i18data.extContextMenuExcluded.replace('{}', excludedContextMenuProfiles.map(p => p.name).join('、'))}
              </div>
            {/if}
          </div>
        {/if}

        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extShowCardButtonSetting}</span>
            <span class="setting-desc">{i18data.extShowCardButtonDesc}</span>
          </div>
          <Switch
            checked={behavior.showCardButton}
            disabled={!enabled}
            ariaLabel={i18data.extShowCardButtonSetting}
            onchange={(val) => persistBehavior({ showCardButton: val })}
          />
        </div>
        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extMultiTargetModeSetting}</span>
            <span class="setting-desc">{i18data.extMultiTargetModeDesc}</span>
          </div>
          <div class="segmented-group" role="radiogroup" aria-label={i18data.extMultiTargetModeSetting}>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={behavior.multiTargetMode === 'menu'}
              disabled={!enabled}
              onclick={() => persistBehavior({ multiTargetMode: 'menu' })}
            >
              {i18data.extMultiTargetMenu}
            </button>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={behavior.multiTargetMode === 'default'}
              disabled={!enabled}
              onclick={() => persistBehavior({ multiTargetMode: 'default' })}
            >
              {i18data.extMultiTargetDefault}
            </button>
          </div>
        </div>
        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extAfterSendActiveSetting}</span>
            <span class="setting-desc">{i18data.extAfterSendActiveDesc}</span>
          </div>
          <div class="segmented-group" role="radiogroup" aria-label={i18data.extAfterSendActiveSetting}>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={behavior.afterSendActiveAction === 'keep'}
              disabled={!enabled}
              onclick={() => persistBehavior({ afterSendActiveAction: 'keep' })}
            >
              {i18data.extAfterSendKeep}
            </button>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={behavior.afterSendActiveAction === 'pause'}
              disabled={!enabled}
              onclick={() => persistBehavior({ afterSendActiveAction: 'pause' })}
            >
              {i18data.extAfterSendPause}
            </button>
            <button
              type="button"
              class="segmented-btn"
              class:is-active={behavior.afterSendActiveAction === 'cancel'}
              disabled={!enabled}
              onclick={() => persistBehavior({ afterSendActiveAction: 'cancel' })}
            >
              {i18data.extAfterSendCancel}
            </button>
          </div>
        </div>
        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extBatchSelectSetting}</span>
            <span class="setting-desc">{i18data.extBatchSelectDesc}</span>
          </div>
          <Switch
            checked={behavior.enableBatchSelect}
            disabled={!enabled}
            ariaLabel={i18data.extBatchSelectSetting}
            onchange={(val) => persistBehavior({ enableBatchSelect: val })}
          />
        </div>
        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extNewDownloadTargetSetting}</span>
            <span class="setting-desc">{i18data.extNewDownloadTargetDesc}</span>
          </div>
          <Switch
            checked={behavior.enableNewDownloadTarget}
            disabled={!enabled}
            ariaLabel={i18data.extNewDownloadTargetSetting}
            onchange={(val) => persistBehavior({ enableNewDownloadTarget: val })}
          />
        </div>
        <hr class="hairline" />

        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extShowNotificationSetting}</span>
            <span class="setting-desc">{i18data.extShowNotificationDesc}</span>
          </div>
          <Switch
            checked={behavior.showNotification}
            disabled={!enabled}
            ariaLabel={i18data.extShowNotificationSetting}
            onchange={(val) => persistBehavior({ showNotification: val })}
          />
        </div>
      </div>
    </div>

    <div class="section-head">
      <h2 class="section-title">{i18data.extSecuritySectionTitle}</h2>
      <span class="section-meta">{i18data.extLocalSecretsCount.replace('{}', String(secretCount))}</span>
    </div>
    <div class="box-card">
      <div class="card-body">
        <div class="setting-row">
          <div class="setting-row-copy">
            <span class="setting-title">{i18data.extLocalIsolationTitle}</span>
            <span class="setting-desc">{i18data.extLocalIsolationDesc}</span>
          </div>
        </div>
        <div class="origin-list">
          {#if grantedOrigins.length === 0}
            <div class="origin-empty">{i18data.extGrantedOriginsEmpty}</div>
          {:else}
            {#each grantedOrigins as origin (origin)}
              {@const users = profiles.filter(p => p.tier === 'tier1' && toOriginPattern(p.endpoint) === origin).map(p => p.name)}
              <div class="origin-row">
                <div class="origin-copy">
                  <span class="origin-code">{origin}</span>
                  {#if users.length > 0}
                    <span class="origin-users">{users.join('、')}</span>
                  {/if}
                </div>
                <button type="button" class="inline-link-btn is-danger" onclick={() => handleRevokeOrigin(origin)}>
                  {i18data.extRevokeOrigin}
                </button>
              </div>
            {/each}
          {/if}
        </div>
      </div>
    </div>

    {#if drawerOpen}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="drawer-backdrop" onclick={(e) => { if (e.target === e.currentTarget) closeDrawer() }}>
        <div class="drawer-panel" role="dialog" aria-modal="true" aria-label={editingId ? i18data.extEditTargetTitle : i18data.extAddTarget}>
          <div class="drawer-header">
            <h3 class="drawer-title">
              {editingId ? `${i18data.extEditTargetTitle} · ${draftName || currentPreset.name}` : i18data.extAddTarget}
            </h3>
            <button type="button" class="dm-btn dm-btn-ghost" aria-label={i18data.cancel} onclick={closeDrawer}>
              <Icon name="Close" size="14px" />
            </button>
          </div>

          <div class="drawer-body">
            <div class="preset-section-title">
              <span>{i18data.extPanelCapableGroupTitle}</span>
              <span class="preset-section-sub">{i18data.extPanelCapableGroupShort}</span>
            </div>
            <div class="preset-grid">
              {#each panelPresets as preset (preset.id)}
                <button
                  type="button"
                  class="preset-opt"
                  class:is-selected={draftPresetId === preset.id}
                  onclick={() => applyPresetDefaults(preset.id, false)}
                >
                  <span class="preset-opt-name">{preset.name}</span>
                  <span class="preset-opt-sub">{preset.protocolLabel}</span>
                </button>
              {/each}
            </div>

            <div class="preset-section-title">
              <span>{i18data.extSendOnlyGroupTitle}</span>
              <span class="preset-section-sub">{i18data.extSendOnlyGroupShort}</span>
            </div>
            <div class="preset-grid">
              {#each sendOnlyPresets as preset (preset.id)}
                <button
                  type="button"
                  class="preset-opt"
                  class:is-selected={draftPresetId === preset.id}
                  onclick={() => applyPresetDefaults(preset.id, false)}
                >
                  <span class="preset-opt-name">{preset.name}</span>
                  <span class="preset-opt-sub">{preset.protocolLabel}</span>
                </button>
              {/each}
            </div>

            <div class="form-stack">
              <div class="preset-capability-hint">
                {#if currentPreset.panelSyncCapable}
                  <strong class="is-ok">{i18data.extPanelCapableGroupTitle}</strong> · {i18data.extPanelCapableGroupShort}
                {:else}
                  <strong class="is-warn">{i18data.extSendOnlyGroupTitle}</strong> · {getReasonText(currentPreset)}
                {/if}
              </div>

              <div class="form-field">
                <label class="form-label" for="ext-ed-name">{i18data.extFieldName}</label>
                <input id="ext-ed-name" type="text" class="form-input" bind:value={draftName} />
              </div>

              {#if currentPreset.tier === 'tier1'}
                <div class="form-field">
                  <label class="form-label" for="ext-ed-endpoint">
                    <span>{i18data.extFieldEndpoint}</span>
                    <span class="form-label-note">{i18data.extSingleOriginNote}</span>
                  </label>
                  <input
                    id="ext-ed-endpoint"
                    type="text"
                    class="form-input mono"
                    bind:value={draftEndpoint}
                    placeholder={currentPreset.defaultEndpoint}
                  />
                  <span class="form-hint">{i18data.extOriginScopeLabel}<code>{draftOriginHint}</code></span>
                </div>

                {#if currentPreset.authType === 'token'}
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-token">
                      <span>{i18data.extFieldToken}</span>
                      <span class="form-label-note">{i18data.extLocalOnlyTag}</span>
                    </label>
                    <input id="ext-ed-token" type="password" class="form-input mono" bind:value={draftToken} />
                  </div>
                {:else if currentPreset.authType === 'userpass'}
                  <div class="form-row-2">
                    <div class="form-field">
                      <label class="form-label" for="ext-ed-user">{i18data.extFieldUsername}</label>
                      <input id="ext-ed-user" type="text" class="form-input" bind:value={draftUsername} />
                    </div>
                    <div class="form-field">
                      <label class="form-label" for="ext-ed-pass">
                        <span>{i18data.extFieldPassword}</span>
                        <span class="form-label-note">{i18data.extLocalOnlyTag}</span>
                      </label>
                      <input id="ext-ed-pass" type="password" class="form-input" bind:value={draftPassword} />
                    </div>
                  </div>
                {/if}

                {#if currentPreset.supportsDir}
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-dir">{i18data.extFieldSaveDir}</label>
                    <input
                      id="ext-ed-dir"
                      type="text"
                      class="form-input mono"
                      bind:value={draftSaveDir}
                      placeholder={i18data.extFieldSaveDirPlaceholder}
                    />
                  </div>
                {/if}

                {#if currentPreset.supportsWebUi}
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-webui">{i18data.extFieldWebUiUrl}</label>
                    <input
                      id="ext-ed-webui"
                      type="text"
                      class="form-input mono"
                      bind:value={draftWebUiUrl}
                      placeholder="http://127.0.0.1:6880"
                    />
                  </div>
                {/if}

                {#if currentPreset.panelSyncCapable}
                  <div class="setting-row compact-drawer-row">
                    <div class="setting-row-copy">
                      <span class="setting-title">{i18data.extFieldShowInPanel}</span>
                      <span class="setting-desc">{i18data.extFieldShowInPanelDesc}</span>
                    </div>
                    <Switch
                      checked={draftShowInPanel}
                      ariaLabel={i18data.extFieldShowInPanel}
                      onchange={(val) => { draftShowInPanel = val }}
                    />
                  </div>
                {/if}

                {#if currentPreset.hasHeadlessToggle}
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-headless">{i18data.extFieldAbdmMode}</label>
                    <select id="ext-ed-headless" class="form-select" value={draftHeadless ? '1' : '0'} onchange={(e) => { draftHeadless = e.currentTarget.value === '1' }}>
                      <option value="0">{i18data.extFieldAbdmModeDialog}</option>
                      <option value="1">{i18data.extFieldAbdmModeHeadless}</option>
                    </select>
                  </div>
                {/if}

                {#if currentPreset.authType === 'webhook'}
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-method">{i18data.extFieldHttpMethod}</label>
                    <select id="ext-ed-method" class="form-select" bind:value={draftWebhookMethod}>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="GET">GET</option>
                    </select>
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-headers">
                      <span>{i18data.extFieldCustomHeaders}</span>
                      <span class="form-label-note">{i18data.extLocalOnlyTag}</span>
                    </label>
                    <textarea id="ext-ed-headers" class="form-textarea mono" rows="2" bind:value={draftCustomHeaders}></textarea>
                  </div>
                  <div class="form-field">
                    <label class="form-label" for="ext-ed-body">{i18data.extFieldBodyTemplate}</label>
                    <textarea id="ext-ed-body" class="form-textarea mono" rows="3" bind:value={draftWebhookBodyTemplate}></textarea>
                    <div class="var-row">
                      {#each ['{{url}}', '{{encodedUrl}}', '{{filename}}', '{{referrer}}'] as token (token)}
                        <button type="button" class="var-btn" onclick={() => insertTemplateVariable('webhookBody', token)}>{token}</button>
                      {/each}
                    </div>
                  </div>
                {/if}
              {:else}
                <div class="form-field">
                  <label class="form-label" for="ext-ed-scheme">
                    <span>{i18data.extFieldSchemeTemplate}</span>
                    <span class="form-label-note">{i18data.extNoNetworkPermNote}</span>
                  </label>
                  <input id="ext-ed-scheme" type="text" class="form-input mono" bind:value={draftSchemeTemplate} />
                  <div class="var-row">
                    {#each ['{{url}}', '{{encodedUrl}}', '{{thunderBase64}}', '{{filename}}'] as token (token)}
                      <button type="button" class="var-btn" onclick={() => insertTemplateVariable('scheme', token)}>{token}</button>
                    {/each}
                  </div>
                  <span class="form-hint">{i18data.extSchemeSampleLabel}<code>{draftSchemePreview}</code></span>
                </div>
              {/if}

              {#if isEditingDrifted}
                <div class="drift-note">{i18data.extConfigDriftWarning}</div>
              {/if}

              {#if drawerErrorText}
                <div class="drawer-error">{drawerErrorText}</div>
              {/if}

              {#if drawerPreviewText}
                <pre class="drawer-preview">{drawerPreviewText}</pre>
              {/if}
            </div>
          </div>

          <div class="drawer-footer">
            <button type="button" class="dm-btn dm-btn-ghost" onclick={handlePreviewRequest}>
              {i18data.extPreviewRequest}
            </button>
            <div class="drawer-footer-right">
              <button type="button" class="dm-btn" onclick={closeDrawer}>{i18data.cancel}</button>
              <button type="button" class="dm-btn dm-btn-primary" onclick={handleSaveDrawer}>{i18data.extSaveAction}</button>
            </div>
          </div>
        </div>
      </div>
    {/if}
  </div>
{/if}

<style>
  .ext-page {
    width: 100%;
    padding: 20px;
    box-sizing: border-box;
    --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  }

  .feedback-toast {
    position: fixed;
    top: 18px;
    right: 24px;
    z-index: 120;
    padding: 8px 14px;
    border-radius: 8px;
    border: 1px solid var(--opt-border, #e5eaf3);
    background-color: var(--opt-surface, #ffffff);
    color: var(--opt-text-primary, #1f2937);
    font-size: 12.5px;
    font-weight: 500;
    box-shadow: var(--opt-popover-shadow, 0 8px 24px rgba(15, 23, 42, 0.14));
  }

  .feedback-toast.is-success {
    border-color: rgba(22, 163, 74, 0.35);
    color: #15803d;
  }

  .feedback-toast.is-error {
    border-color: rgba(220, 38, 38, 0.35);
    color: var(--opt-danger, #dc2626);
  }

  .section-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    max-width: 920px;
    margin: 0 0 10px 2px;
    flex-wrap: wrap;
  }

  .section-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--opt-text-primary, #1f2937);
    margin: 0;
  }

  .section-meta {
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
    font-variant-numeric: tabular-nums;
  }

  .box-card {
    width: 100%;
    max-width: 920px;
    margin-bottom: 28px;
    border-radius: var(--opt-radius-card, 10px);
    border: 1px solid var(--opt-border, #e5eaf3);
    background-color: var(--opt-surface, #ffffff);
    color: var(--opt-text-primary, #1f2937);
    box-shadow: var(--opt-card-shadow, 0 1px 2px rgba(15, 23, 42, 0.04));
    transition: opacity 180ms var(--ease-out), border-color 180ms var(--ease-out);
    box-sizing: border-box;
  }

  .box-card.is-dimmed {
    opacity: 0.6;
  }

  .card-body {
    padding: 14px 20px;
  }

  .card-body.is-flush {
    padding: 0;
  }

  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 20px;
    padding: 5px 0;
  }

  .setting-row.pointer {
    cursor: pointer;
  }

  .sub-setting-row {
    margin-top: 6px;
  }

  .compact-drawer-row {
    padding: 2px 0;
  }

  .setting-row-copy {
    flex: 1 1 auto;
    min-width: 0;
  }

  .setting-title {
    display: block;
    font-size: 14px;
    font-weight: 500;
    color: var(--opt-text-primary, #1f2937);
    line-height: 1.45;
  }

  .setting-desc {
    display: block;
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
    margin-top: 2px;
    line-height: 1.55;
  }

  .hairline {
    margin: 12px 0;
    border: none;
    border-top: 1px solid var(--opt-border-subtle, #edf1f7);
  }

  .capability-note-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 18px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--opt-border-subtle, #edf1f7);
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
    line-height: 1.55;
  }

  @media (max-width: 680px) {
    .capability-note-row {
      grid-template-columns: 1fr;
      gap: 10px;
    }
  }

  .capability-note-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    color: var(--opt-text-primary, #1f2937);
    margin-bottom: 2px;
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    display: inline-block;
  }

  .dot.ok { background-color: #16a34a; }
  .dot.warn { background-color: #f59e0b; }
  .dot.err { background-color: #ef4444; }

  .targets-header-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    padding: 12px 20px;
    border-bottom: 1px solid var(--opt-border-subtle, #edf1f7);
  }

  .targets-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .target-group-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 20px;
    background-color: var(--opt-surface-subtle, #f8fafc);
    border-bottom: 1px solid var(--opt-border-subtle, #edf1f7);
    font-size: 12px;
  }

  .target-group-name {
    font-weight: 600;
    color: var(--opt-text-secondary, #4b5563);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .target-group-desc {
    color: var(--opt-text-muted, #5b6472);
  }

  .target-row {
    padding: 13px 20px;
    border-top: 1px solid var(--opt-border-subtle, #edf1f7);
    transition: background-color 140ms var(--ease-out), opacity 160ms var(--ease-out);
  }

  .target-group-head + .target-row {
    border-top: none;
  }

  .target-row:hover {
    background-color: var(--opt-surface-hover, #f3f6fb);
  }

  .target-row.is-disabled {
    opacity: 0.56;
  }

  .target-row.is-highlight {
    background-color: var(--opt-accent-soft, #ecf5ff);
  }

  .target-row-main {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }

  @media (max-width: 680px) {
    .target-row-main {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }
  }

  .target-row-left {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    min-width: 0;
    flex: 1 1 auto;
  }

  .brand-mark {
    width: 32px;
    height: 32px;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: -0.02em;
    flex-shrink: 0;
    margin-top: 1px;
    background-color: color-mix(in srgb, var(--brand-color, #409eff) 13%, transparent);
    color: var(--brand-color, #409eff);
    border: 1px solid color-mix(in srgb, var(--brand-color, #409eff) 24%, transparent);
  }

  .target-copy {
    min-width: 0;
    flex: 1 1 auto;
  }

  .target-title-line {
    display: flex;
    align-items: baseline;
    gap: 7px;
    flex-wrap: wrap;
  }

  .target-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--opt-text-primary, #1f2937);
  }

  .target-sub-tag {
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
  }

  .target-default-text {
    font-size: 12px;
    color: var(--opt-accent, #409eff);
    font-weight: 500;
  }

  .target-meta-line {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-top: 2px;
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
  }

  .target-addr {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11.5px;
    max-width: 320px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .status-inline {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .status-inline.is-ok { color: #15803d; }
  .status-inline.is-warn { color: #b45309; }
  .status-inline.is-err { color: var(--opt-danger, #dc2626); }

  :global(:root[data-theme="dark"]) .status-inline.is-ok { color: #4ade80; }
  :global(:root[data-theme="dark"]) .status-inline.is-warn { color: #fbbf24; }
  :global(:root[data-theme="dark"]) .feedback-toast.is-success { color: #4ade80; }

  .target-reason-line {
    margin-top: 3px;
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
    line-height: 1.45;
  }

  .target-inline-notice {
    margin-top: 8px;
    padding: 8px 12px;
    border-radius: var(--opt-radius-control, 6px);
    font-size: 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .target-inline-notice.is-err {
    background-color: var(--opt-danger-hover-bg, #fef0f0);
    color: var(--opt-danger, #f56c6c);
  }

  .target-inline-notice.is-info {
    background-color: var(--opt-accent-soft, #ecf5ff);
    color: var(--opt-accent, #409eff);
  }

  .inline-notice-actions {
    display: flex;
    gap: 10px;
    flex-shrink: 0;
  }

  .inline-link-btn {
    border: none;
    background: transparent;
    padding: 0;
    font-size: 12px;
    font-weight: 500;
    font-family: inherit;
    color: inherit;
    cursor: pointer;
  }

  .inline-link-btn:hover {
    text-decoration: underline;
  }

  .inline-link-btn.is-strong {
    font-weight: 600;
  }

  .inline-link-btn.is-danger {
    color: var(--opt-danger, #f56c6c);
  }

  .target-row-ops {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-shrink: 0;
  }

  .star-btn {
    width: 28px;
    height: 28px;
    border: none;
    border-radius: var(--opt-radius-control, 6px);
    background: transparent;
    color: var(--opt-text-disabled, #9ca3af);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: color 150ms var(--ease-out), background-color 150ms var(--ease-out);
  }

  .star-btn:hover,
  .star-btn.is-default {
    color: #f59e0b;
  }

  .segmented-group {
    display: inline-flex;
    padding: 2px;
    border-radius: 7px;
    background-color: var(--opt-surface-subtle, #f8fafc);
    border: 1px solid var(--opt-border, #e5eaf3);
    flex-shrink: 0;
  }

  .segmented-btn {
    height: 26px;
    padding: 0 11px;
    font-size: 12px;
    font-weight: 500;
    font-family: inherit;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--opt-text-muted, #5b6472);
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 150ms var(--ease-out), color 150ms var(--ease-out);
  }

  .segmented-btn:hover:not(:disabled) {
    color: var(--opt-text-primary, #1f2937);
  }

  .segmented-btn.is-active {
    background-color: var(--opt-surface, #ffffff);
    color: var(--opt-text-primary, #1f2937);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
  }

  .segmented-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .dm-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 29px;
    padding: 0 11px;
    font-size: 12px;
    font-weight: 500;
    font-family: inherit;
    color: var(--opt-text-secondary, #4b5563);
    background-color: var(--opt-control-bg, #ffffff);
    border: 1px solid var(--opt-control-border, #d5dce6);
    border-radius: var(--opt-radius-control, 6px);
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 150ms var(--ease-out), border-color 150ms var(--ease-out), color 150ms var(--ease-out);
  }

  .dm-btn:hover:not(:disabled) {
    color: var(--opt-accent, #409eff);
    border-color: var(--opt-accent-soft-border, #b3d8ff);
    background-color: var(--opt-accent-soft, #ecf5ff);
  }

  .dm-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .dm-btn-primary {
    background-color: var(--opt-accent, #409eff);
    border-color: var(--opt-accent, #409eff);
    color: #ffffff;
  }

  .dm-btn-primary:hover:not(:disabled) {
    background-color: var(--opt-accent-hover, #2d8cf0);
    border-color: var(--opt-accent-hover, #2d8cf0);
    color: #ffffff;
  }

  .dm-btn-ghost {
    border-color: transparent;
    background: transparent;
    color: var(--opt-text-muted, #5b6472);
    padding: 0 8px;
    height: 28px;
  }

  .dm-btn-ghost:hover:not(:disabled) {
    border-color: transparent;
    background-color: var(--opt-accent-soft, #ecf5ff);
    color: var(--opt-accent, #409eff);
  }

  .dm-btn-danger-ghost {
    border-color: transparent;
    background: transparent;
    color: var(--opt-text-muted, #5b6472);
    width: 28px;
    height: 28px;
    padding: 0;
  }

  .dm-btn-danger-ghost:hover:not(:disabled) {
    border-color: transparent;
    color: var(--opt-danger, #f56c6c);
    background-color: var(--opt-danger-hover-bg, #fef0f0);
  }

  .empty-block {
    padding: 24px 16px;
    text-align: center;
    color: var(--opt-text-muted, #5b6472);
    font-size: 13px;
  }

  .ctx-preview {
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: 8px;
    background-color: var(--opt-surface-subtle, #f8fafc);
    border: 1px solid var(--opt-border-subtle, #edf1f7);
    font-size: 12px;
  }

  .ctx-preview-head {
    display: flex;
    justify-content: space-between;
    color: var(--opt-text-muted, #5b6472);
    margin-bottom: 6px;
  }

  .ctx-preview-list {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .ctx-preview-item {
    color: var(--opt-text-primary, #1f2937);
    font-weight: 500;
  }

  .ctx-preview-empty {
    color: #b45309;
  }

  :global(:root[data-theme="dark"]) .ctx-preview-empty {
    color: #fbbf24;
  }

  .ctx-preview-excluded {
    margin-top: 6px;
    color: var(--opt-text-muted, #5b6472);
  }

  .origin-list {
    margin-top: 10px;
    border-top: 1px solid var(--opt-border-subtle, #edf1f7);
  }

  .origin-empty {
    padding: 12px 0 2px;
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
  }

  .origin-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 9px 0;
    border-bottom: 1px solid var(--opt-border-subtle, #edf1f7);
    font-size: 12px;
  }

  .origin-row:last-child {
    border-bottom: none;
    padding-bottom: 2px;
  }

  .origin-copy {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .origin-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 500;
    color: var(--opt-text-primary, #1f2937);
  }

  .origin-users {
    color: var(--opt-text-muted, #5b6472);
  }

  /* 右侧滑出抽屉 */
  .drawer-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    background: rgba(15, 23, 42, 0.36);
    display: flex;
    justify-content: flex-end;
  }

  .drawer-panel {
    width: min(472px, 100vw);
    height: 100%;
    background-color: var(--opt-surface, #ffffff);
    border-left: 1px solid var(--opt-border, #e5eaf3);
    box-shadow: -12px 0 36px rgba(15, 23, 42, 0.18);
    display: flex;
    flex-direction: column;
    animation: drawerSlideIn 200ms var(--ease-out);
  }

  @keyframes drawerSlideIn {
    from {
      transform: translateX(24px);
      opacity: 0.6;
    }
    to {
      transform: translateX(0);
      opacity: 1;
    }
  }

  .drawer-header {
    padding: 15px 20px;
    border-bottom: 1px solid var(--opt-border-subtle, #edf1f7);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .drawer-title {
    font-size: 15px;
    font-weight: 600;
    margin: 0;
  }

  .drawer-body {
    padding: 16px 20px;
    overflow-y: auto;
    flex: 1 1 auto;
  }

  .drawer-footer {
    padding: 12px 20px;
    border-top: 1px solid var(--opt-border-subtle, #edf1f7);
    background-color: var(--opt-surface-subtle, #f8fafc);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .drawer-footer-right {
    display: flex;
    gap: 8px;
  }

  .preset-section-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--opt-text-secondary, #4b5563);
    margin: 14px 0 8px;
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }

  .preset-section-title:first-child {
    margin-top: 0;
  }

  .preset-section-sub {
    font-weight: 400;
    color: var(--opt-text-muted, #5b6472);
  }

  .preset-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
  }

  .preset-opt {
    padding: 8px 9px;
    border-radius: 7px;
    border: 1px solid var(--opt-border, #e5eaf3);
    background-color: var(--opt-surface-subtle, #f8fafc);
    color: var(--opt-text-primary, #1f2937);
    text-align: left;
    cursor: pointer;
    font-family: inherit;
    transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
  }

  .preset-opt:hover {
    border-color: var(--opt-control-border-hover, #b8c4d4);
    background-color: var(--opt-surface, #ffffff);
  }

  .preset-opt.is-selected {
    border-color: var(--opt-accent, #409eff);
    background-color: var(--opt-accent-soft, #ecf5ff);
  }

  .preset-opt-name {
    display: block;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .preset-opt-sub {
    display: block;
    font-size: 11px;
    color: var(--opt-text-muted, #5b6472);
    margin-top: 1px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .form-stack {
    display: flex;
    flex-direction: column;
    gap: 13px;
    margin-top: 16px;
  }

  .preset-capability-hint {
    padding: 8px 10px;
    border-radius: 6px;
    background-color: var(--opt-surface-subtle, #f8fafc);
    border: 1px solid var(--opt-border-subtle, #edf1f7);
    font-size: 12px;
    color: var(--opt-text-muted, #5b6472);
    line-height: 1.5;
  }

  .preset-capability-hint .is-ok { color: #15803d; }
  .preset-capability-hint .is-warn { color: #b45309; }
  :global(:root[data-theme="dark"]) .preset-capability-hint .is-ok { color: #4ade80; }
  :global(:root[data-theme="dark"]) .preset-capability-hint .is-warn { color: #fbbf24; }

  .form-row-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .form-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .form-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--opt-text-secondary, #4b5563);
    display: flex;
    justify-content: space-between;
    gap: 6px;
  }

  .form-label-note {
    font-weight: 400;
    color: var(--opt-text-muted, #5b6472);
  }

  .form-input,
  .form-select,
  .form-textarea {
    width: 100%;
    padding: 7px 10px;
    border-radius: var(--opt-radius-control, 6px);
    border: 1px solid var(--opt-control-border, #d5dce6);
    background-color: var(--opt-control-bg, #ffffff);
    color: var(--opt-text-primary, #1f2937);
    font-size: 13px;
    font-family: inherit;
    box-sizing: border-box;
    outline: none;
    transition: border-color 150ms var(--ease-out), box-shadow 150ms var(--ease-out);
  }

  .form-input.mono,
  .form-textarea.mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
  }

  .form-input:focus,
  .form-select:focus,
  .form-textarea:focus {
    border-color: var(--opt-accent, #409eff);
    box-shadow: 0 0 0 2px var(--opt-focus-ring, rgba(64, 158, 255, 0.28));
  }

  .form-hint {
    font-size: 11.5px;
    color: var(--opt-text-muted, #5b6472);
    line-height: 1.45;
    word-break: break-all;
  }

  .var-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .var-btn {
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid var(--opt-border, #e5eaf3);
    background-color: var(--opt-surface-subtle, #f8fafc);
    color: var(--opt-accent, #409eff);
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    cursor: pointer;
  }

  .drift-note {
    padding: 9px 11px;
    border-radius: 6px;
    background-color: rgba(245, 158, 11, 0.12);
    color: #b45309;
    font-size: 12px;
    line-height: 1.5;
  }

  :global(:root[data-theme="dark"]) .drift-note {
    color: #fbbf24;
  }

  .drawer-error {
    padding: 8px 10px;
    border-radius: 6px;
    background-color: var(--opt-danger-hover-bg, #fef0f0);
    color: var(--opt-danger, #f56c6c);
    font-size: 12px;
  }

  .drawer-preview {
    margin: 0;
    padding: 10px 12px;
    border-radius: 6px;
    border: 1px solid var(--opt-border, #e5eaf3);
    background-color: var(--opt-surface-subtle, #f8fafc);
    color: var(--opt-text-secondary, #4b5563);
    font-size: 11.5px;
    line-height: 1.5;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap;
    word-break: break-all;
    max-height: 180px;
    overflow: auto;
  }

  @media (prefers-reduced-motion: reduce) {
    .drawer-panel,
    .box-card,
    .target-row,
    .dm-btn,
    .segmented-btn,
    .preset-opt {
      animation: none;
      transition: none;
    }
  }
</style>
