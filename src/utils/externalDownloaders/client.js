/* eslint-disable no-undef */

function sendBackgroundRequest(type, data = {}) {
  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
    return Promise.resolve({ success: false, error: 'Extension runtime unavailable' })
  }
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, data }, (response) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve({ success: false, error: chrome.runtime.lastError.message })
        return
      }
      resolve(response || { success: false, error: 'Empty response' })
    })
  })
}

export function launchSchemeUri(schemeUri) {
  if (!schemeUri || typeof schemeUri !== 'string') {
    return false
  }
  if (typeof document !== 'undefined' && document.body) {
    const anchor = document.createElement('a')
    anchor.href = schemeUri
    anchor.rel = 'noopener noreferrer'
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    return true
  }
  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
    chrome.tabs.create({ url: schemeUri, active: false })
    return true
  }
  return false
}

export function verifyExternalProfileBg(profileId) {
  return sendBackgroundRequest('external_downloader_verify', { profileId })
}

export function confirmManualExternalProfileBg(profileId) {
  return sendBackgroundRequest('external_downloader_confirm_manual', { profileId })
}

export function sendToExternalProfileBg(profileId, tasks) {
  return sendBackgroundRequest('external_downloader_send', {
    profileId,
    tasks: Array.isArray(tasks) ? tasks : [tasks]
  })
}

export function pollExternalTasksBg(profileIds = null) {
  return sendBackgroundRequest('external_downloader_poll', { profileIds })
}

export function controlExternalTaskBg(profileId, rawId, action) {
  return sendBackgroundRequest('external_downloader_control', { profileId, rawId, action })
}

export function syncExternalContextMenusBg() {
  return sendBackgroundRequest('external_downloader_sync_menus', {})
}

export function openExternalOptionsTarget(profileId = '') {
  const hash = profileId ? `#external&focus=${encodeURIComponent(profileId)}` : '#external'
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL && chrome.tabs && chrome.tabs.create) {
    chrome.tabs.create({ url: `${chrome.runtime.getURL('options.html')}${hash}` })
    return
  }
  if (typeof window !== 'undefined') {
    window.open(`options.html${hash}`, '_blank')
  }
}
