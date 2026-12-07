<script>
  import Icon from '../../components/Icon.svelte'
  import { getExternalPreset } from '../../utils/externalDownloaders/presets'

  let {
    task,
    profile = null,
    disambiguateName = false,
    i18data,
    closeTooltip = true,
    showActionTooltip = null,
    hideActionTooltip = null,
    showDownloadProgress = true,
    showDownloadUrl = true,
    batchSelectMode = false,
    onFilterProfile = null,
    onControlTask = null,
    onCopyPath = null,
    onOpenWebUi = null
  } = $props()

  let copiedPath = $state(false)
  let copiedTimer = null

  const preset = $derived(getExternalPreset(profile ? profile.preset : 'aria2'))
  const targetName = $derived((profile && profile.name) || preset.name)
  const shortLabel = $derived(preset.shortLabel || preset.name)
  const accentColor = $derived(preset.color || '#2563eb')
  const isGray = $derived(task.state === 'error')
  const isActive = $derived(task.state === 'active' || task.state === 'paused')
  const pct = $derived(
    task.totalBytes > 0
      ? Math.min(100, Math.round((task.bytesReceived / task.totalBytes) * 100))
      : 0
  )
  const ringCircumference = 2 * Math.PI * 13
  const ringOffset = $derived(ringCircumference * (1 - pct / 100))
  const displayPath = $derived(
    disambiguateName && targetName
      ? `${targetName} · ${task.savePath || task.basename}`
      : (task.savePath || task.basename)
  )

  $effect(() => {
    return () => {
      if (copiedTimer) {
        clearTimeout(copiedTimer)
        copiedTimer = null
      }
    }
  })

  function onActionEnter(event, text) {
    if (closeTooltip || !showActionTooltip || !event || !event.currentTarget || !text) {
      return
    }
    showActionTooltip(event.currentTarget, text, 'top')
  }

  function onActionLeave() {
    if (hideActionTooltip) {
      hideActionTooltip()
    }
  }

  function onActionClick(event, fn) {
    event.stopPropagation()
    if (hideActionTooltip) {
      hideActionTooltip()
    }
    if (typeof fn === 'function') {
      fn()
    }
  }

  function handleCopyPath(event) {
    const pathText = task.savePath || task.basename
    if (!pathText || !onCopyPath) {
      return
    }
    onCopyPath(pathText, event)
    copiedPath = true
    if (copiedTimer) {
      clearTimeout(copiedTimer)
    }
    copiedTimer = setTimeout(() => {
      copiedPath = false
      copiedTimer = null
    }, 1100)
  }

  function handlePathContextMenu(event) {
    event.preventDefault()
    handleCopyPath(event)
  }

  function getFormattedSize(bytes) {
    if (!bytes || bytes <= 0) {
      return '0B'
    }
    const kb = bytes / 1024
    if (kb < 1) {
      return `${bytes.toFixed(0)}B`
    }
    if (kb < 1024) {
      return `${kb.toFixed(1)}K`
    }
    const mb = kb / 1024
    if (mb < 1024) {
      return `${mb.toFixed(1)}M`
    }
    return `${(mb / 1024).toFixed(2)}G`
  }

  function formatRemaining() {
    if (task.state === 'paused') {
      return i18data.extTaskPaused
    }
    if (task.state === 'complete') {
      return i18data.extTaskComplete
    }
    if (task.state === 'error') {
      return i18data.extTaskError
    }
    if (!task.totalBytes || !task.speedBytesPerSecond || task.speedBytesPerSecond <= 0) {
      return i18data.downloadInProgress
    }
    let rem = (task.totalBytes - task.bytesReceived) / task.speedBytesPerSecond
    if (!Number.isFinite(rem) || rem <= 0) {
      return i18data.second.replace('{}', '0')
    }
    if (rem < 60) {
      return i18data.second.replace('{}', rem.toFixed(0))
    }
    rem /= 60
    if (rem < 60) {
      return i18data.minute.replace('{}', rem.toFixed(0))
    }
    rem /= 60
    if (rem < 24) {
      return i18data.hour.replace('{}', rem.toFixed(0))
    }
    return i18data.day.replace('{}', (rem / 24).toFixed(0))
  }
</script>

<div
  class="file external-file"
  class:compact={!showDownloadUrl}
  class:gray={isGray}
  style:--ext-accent={accentColor}
>
  {#if batchSelectMode}
    <div
      class="batch-check-col"
      title={i18data.extBatchSkipExternal}
    >
      <input type="checkbox" disabled aria-label={i18data.extBatchSkipExternal} />
    </div>
  {/if}

  <div class="icon">
    {#if showDownloadProgress && isActive}
      <div class="svg-ring-wrap">
        <svg viewBox="0 0 32 32" width={showDownloadUrl ? 32 : 26} height={showDownloadUrl ? 32 : 26} aria-hidden="true">
          <circle class="svg-ring-track" cx="16" cy="16" r="13" fill="none" stroke-width="2.4" />
          <circle
            class="svg-ring-bar"
            class:is-paused={task.state === 'paused'}
            cx="16"
            cy="16"
            r="13"
            fill="none"
            stroke-width="2.4"
            stroke-dasharray={ringCircumference.toFixed(2)}
            stroke-dashoffset={ringOffset.toFixed(2)}
          />
        </svg>
        <span class="svg-ring-text">{pct}%</span>
      </div>
    {:else}
      <span class="file-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24" width={showDownloadUrl ? 20 : 17} height={showDownloadUrl ? 20 : 17} fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="8" y1="13" x2="16" y2="13" />
          <line x1="8" y1="17" x2="13" y2="17" />
        </svg>
      </span>
    {/if}

    <button
      type="button"
      class="ext-origin-caption"
      title={i18data.extFilterByTargetTooltip.replace('{}', targetName)}
      onclick={(e) => onActionClick(e, () => onFilterProfile && onFilterProfile(task.profileId))}
    >
      {shortLabel}
    </button>
  </div>

  <div class="file-content">
    <div class="filename-row">
      <span
        class="filename"
        title={i18data.extSandboxOpenHint.replace('{}', targetName)}
      >
        {task.basename}
      </span>
      <div class="content-operator-wrapper">
        <div class="content-operator">
          {#if isActive}
            <button
              type="button"
              class="icon-button"
              aria-label={task.state === 'paused' ? i18data.resume : i18data.pause}
              onmouseenter={(e) => onActionEnter(e, task.state === 'paused' ? i18data.resume : i18data.pause)}
              onmouseleave={onActionLeave}
              onclick={(e) => onActionClick(e, () => onControlTask && onControlTask(task, task.state === 'paused' ? 'resume' : 'pause'))}
            >
              <Icon name={task.state === 'paused' ? 'VideoPlay' : 'VideoPause'} />
            </button>
          {/if}
          <button
            type="button"
            class="icon-button"
            class:is-copied={copiedPath}
            aria-label={i18data.extCopySavePath}
            onmouseenter={(e) => onActionEnter(e, i18data.extCopySavePath)}
            onmouseleave={onActionLeave}
            onclick={(e) => onActionClick(e, () => handleCopyPath(e))}
          >
            <Icon name={copiedPath ? 'Check' : 'CopyDocument'} />
          </button>
          {#if profile && profile.webUiUrl}
            <button
              type="button"
              class="icon-button"
              aria-label={i18data.extOpenWebUi}
              onmouseenter={(e) => onActionEnter(e, i18data.extOpenWebUi)}
              onmouseleave={onActionLeave}
              onclick={(e) => onActionClick(e, () => onOpenWebUi && onOpenWebUi(profile.webUiUrl))}
            >
              <Icon name="Globe" />
            </button>
          {/if}
          <button
            type="button"
            class="icon-button"
            aria-label={i18data.erase}
            onmouseenter={(e) => onActionEnter(e, i18data.erase)}
            onmouseleave={onActionLeave}
            onclick={(e) => onActionClick(e, () => onControlTask && onControlTask(task, 'remove'))}
          >
            <Icon name="Close" />
          </button>
        </div>
      </div>
    </div>

    {#if showDownloadUrl}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <span
        class="file-url"
        title={displayPath}
        oncontextmenu={handlePathContextMenu}
      >
        {displayPath}
      </span>
    {/if}

    <div class="info">
      {#if isActive && showDownloadProgress && task.totalBytes > 0}
        <div class="cell left common">
          <span class="small-size">{getFormattedSize(task.bytesReceived)}</span>
          <span class="divider small-size">/</span>
          <span class="small-size">{getFormattedSize(task.totalBytes)}</span>
        </div>
        <div class="cell middle common">
          <span class="small-size">
            {task.state === 'paused' ? '0B/s' : `${getFormattedSize(task.speedBytesPerSecond)}/s`}
          </span>
        </div>
        <div class="cell right common">
          <span class="small-size">{formatRemaining()}</span>
        </div>
      {:else}
        <div class="cell left common">
          <span class="small-size">
            {task.totalBytes > 0 ? getFormattedSize(task.totalBytes) : getFormattedSize(task.bytesReceived)}
          </span>
        </div>
        <div class="cell right common">
          <span class="small-size">{formatRemaining()}</span>
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .file {
    --file-surface-color: var(--content-file-background-color);
    height: 74px;
    border-radius: 6px;
    margin-right: 4px;
    border: 1px solid var(--content-file-border-color);
    background-color: var(--file-surface-color);
    overflow: hidden;
    contain: layout paint;
    color: var(--content-file-color);
    position: relative;
    display: flex;
    align-items: stretch;
    box-shadow: 0 1px 2px 0 var(--content-file-shadow-color, rgba(0, 0, 0, .05));
    user-select: none;
    transition: background-color .16s ease, border-color .16s ease, box-shadow .16s ease;
  }

  .file.compact {
    height: 58px;
  }

  .file:hover {
    --file-surface-color: var(--content-file-hover-background-color, var(--content-file-background-color));
    border-color: var(--content-file-hover-border-color, var(--content-file-border-color));
    background-color: var(--file-surface-color);
  }

  .file.gray {
    --file-surface-color: var(--content-file-muted-background-color, var(--content-file-background-color));
    background-color: var(--file-surface-color);
  }

  .batch-check-col {
    width: 26px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-right: 1px solid var(--content-file-icon-border-right-color);
  }

  .batch-check-col input {
    width: 14px;
    height: 14px;
    opacity: 0.3;
    cursor: not-allowed;
  }

  .file .icon {
    position: relative;
    width: 56px;
    flex-shrink: 0;
    padding: 4px 2px;
    box-sizing: border-box;
    border-right: 1px solid var(--content-file-icon-border-right-color);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
  }

  .svg-ring-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .svg-ring-wrap svg {
    transform: rotate(-90deg);
    display: block;
  }

  .svg-ring-track {
    stroke: rgba(128, 128, 128, 0.22);
  }

  .svg-ring-bar {
    stroke: var(--ext-accent, #2563eb);
    stroke-linecap: round;
    transition: stroke-dashoffset 260ms ease;
  }

  .svg-ring-bar.is-paused {
    stroke: #e6a23c;
  }

  .svg-ring-text {
    position: absolute;
    font-size: 9px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--content-file-color);
  }

  .file-glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ext-accent, var(--content-file-filename-color));
    opacity: 0.9;
  }

  .file.gray .file-glyph {
    color: var(--content-file-filename-gray-color);
    opacity: 0.65;
  }

  .ext-origin-caption {
    border: none;
    background: transparent;
    padding: 1px 4px;
    border-radius: 4px;
    max-width: 50px;
    font-size: 10px;
    font-weight: 600;
    line-height: 1.2;
    font-family: inherit;
    color: var(--ext-accent, var(--content-file-filename-color));
    cursor: pointer;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: background-color .14s ease;
  }

  .ext-origin-caption:hover {
    background-color: color-mix(in srgb, var(--ext-accent, #2563eb) 14%, transparent);
  }

  .file .file-content {
    flex: 1 1 auto;
    min-width: 0;
    padding: 7px 10px 0 10px;
    box-sizing: border-box;
  }

  .file.compact .file-content {
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 6px 10px;
  }

  .file .filename-row {
    position: relative;
    height: 20px;
    flex-shrink: 0;
  }

  .file .filename {
    display: block;
    height: 20px;
    line-height: 20px;
    font-weight: 500;
    font-size: 13px;
    color: var(--content-file-filename-color);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: default;
  }

  .file.gray .filename {
    color: var(--content-file-filename-gray-color);
    text-decoration: line-through;
  }

  .file .file-url {
    display: block;
    height: 20px;
    line-height: 20px;
    font-size: var(--content-file-url-font-size, 12px);
    font-family: var(--content-file-meta-font-family, inherit);
    color: var(--content-file-url-color, var(--content-file-color));
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .file .info {
    width: 100%;
    height: 25px;
    display: table;
    font-family: var(--content-file-meta-font-family, inherit);
    font-variant-numeric: tabular-nums;
    color: var(--content-file-muted-color, var(--content-file-content-color));
  }

  .file.compact .info {
    height: 22px;
    margin-top: 2px;
  }

  .file .info .small-size {
    font-size: var(--content-file-info-font-size, 11.5px);
  }

  .file .info .cell {
    display: table-cell;
    vertical-align: middle;
    white-space: nowrap;
  }

  .file .info .cell.left {
    text-align: left;
  }

  .file .info .cell.middle {
    text-align: center;
  }

  .file .info .cell.right {
    text-align: right;
  }

  .file .info .divider {
    margin: 0 2px;
  }

  .content-operator-wrapper {
    position: absolute;
    top: 50%;
    right: 0;
    transform: translateY(-50%);
    padding-left: 16px;
    background: linear-gradient(to right, transparent, var(--file-surface-color) 16px);
    opacity: 0;
    pointer-events: none;
    transition: opacity .15s ease;
  }

  .file:hover .content-operator-wrapper,
  .file:focus-within .content-operator-wrapper {
    opacity: 1;
    pointer-events: auto;
  }

  .content-operator {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .content-operator .icon-button {
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--content-file-operator-color);
    font-size: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color .14s ease, color .14s ease;
  }

  .content-operator .icon-button:hover {
    background-color: rgba(128, 128, 128, 0.14);
    color: var(--content-file-operator-hover-color);
  }

  .content-operator .icon-button.is-copied {
    color: #16a34a;
  }
</style>
