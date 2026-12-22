import { app, dialog, shell, type BrowserWindow } from 'electron'
import { extname, join } from 'node:path'
import type { DesktopHostProcess } from './host-process.ts'
import { formatDesktopMessage, type DesktopLocale } from './locale.ts'
import type { DesktopUpdateDialog, UpdateDialogOptions } from './update-dialog.ts'

interface HighyunUpdateOptions {
  readonly platform: 'mac' | 'windows'
  readonly host: () => Pick<DesktopHostProcess, 'checkHighyunUpdate' | 'downloadHighyunUpdate'> | undefined
  readonly window: () => BrowserWindow | undefined
  readonly locale: () => DesktopLocale
  readonly dialog: DesktopUpdateDialog
  readonly blocked: () => boolean
}

/** Own the company-assigned update prompt and user-initiated installer transfer. */
export class HighyunDesktopUpdate {
  private active: { readonly abort: AbortController; readonly work: Promise<void> } | undefined

  constructor(private readonly options: HighyunUpdateOptions) {}

  cancel(): void { this.active?.abort.abort() }

  open(manual: boolean): Promise<void> {
    const previous = this.active
    if (previous !== undefined) {
      if (manual && !previous.abort.signal.aborted) this.options.dialog.focus()
      if (previous.abort.signal.aborted) return previous.work.then(() => this.open(manual))
      return previous.work
    }
    if (this.options.blocked()) return Promise.resolve()
    const parent = this.options.window()
    if (parent === undefined || parent.isDestroyed() || (!manual && !parent.isVisible())) return Promise.resolve()
    const abort = new AbortController()
    const closed = () => { abort.abort() }
    parent.once('closed', closed)
    const work = this.run(parent, manual, abort).finally(() => {
      parent.off('closed', closed)
      this.active = undefined
    })
    this.active = { abort, work }
    return work
  }

  private async run(parent: BrowserWindow, manual: boolean, abort: AbortController): Promise<void> {
    const { signal } = abort
    const { messages, id } = this.options.locale()
    const zh = id === 'zh-CN'
    const title = messages.updateCheckTitle
    const show = (options: UpdateDialogOptions) => this.options.dialog.show(parent, { title, ...options, signal })
    const installed = app.getVersion()
    const ready = () => !signal.aborted && !this.options.blocked() && !parent.isDestroyed()
    let downloading = false
    try {
      const host = this.options.host()
      if (host === undefined) throw new Error('Highyun update Host unavailable')
      const version = await host.checkHighyunUpdate(signal)
      if (!ready()) return
      if (version === null) {
        if (manual) await show({ message: zh ? '请先登录高云账号，再检查更新。' : 'Sign in to HighYun to check for updates.' })
        return
      }
      const current = formatDesktopMessage(messages.updateCurrentDetail, { version: installed })
      if (version === installed) {
        if (manual) await show({ message: messages.updateCurrent, detail: current })
        return
      }
      if (!manual && !parent.isVisible()) return
      const choice = await show({
        message: formatDesktopMessage(messages.updateAvailable, { version }),
        detail: current, buttons: [messages.updateDownload, messages.updateLater], cancelId: 1,
      })
      if (choice.response !== 0 || !ready()) return
      const extension = this.options.platform === 'mac' ? 'dmg' : 'exe'
      const safeVersion = version.replace(/[^a-z0-9._-]/gi, '_')
      const { canceled, filePath } = await dialog.showSaveDialog(parent, {
        title: messages.updateDownload,
        defaultPath: join(app.getPath('downloads'), `highyun-harness-${safeVersion}.${extension}`),
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      })
      if (canceled || filePath === undefined || !ready()) return
      if (extname(filePath).toLowerCase() !== `.${extension}`) {
        await show({ type: 'error', message: zh ? `请使用 .${extension} 文件扩展名。` : `Use the .${extension} file extension.` })
        return
      }
      const destination = filePath
      downloading = true
      const display = new AbortController()
      const progressSignal = AbortSignal.any([signal, display.signal])
      parent.setProgressBar(2, { mode: 'indeterminate' })
      const progress = this.options.dialog.show(parent, {
        title, message: messages.updateDownloadInProgress,
        detail: zh ? '正在等待服务器返回安装包…' : 'Waiting for the server to send the installer…',
        buttons: [zh ? '取消下载' : 'Cancel download'], cancelId: 0, signal: progressSignal,
      }).then(() => { if (!display.signal.aborted) abort.abort() })
      try {
        await host.downloadHighyunUpdate(version, destination, signal, (received, total) => {
          if (!ready()) return
          const bytes = new Intl.NumberFormat(id, { maximumFractionDigits: 1 }).format(received / 1_048_576)
          const percent = total === null || total === 0 ? undefined : Math.min(99, Math.floor(received / total * 100))
          if (percent !== undefined) parent.setProgressBar(percent / 100)
          const amount = zh ? `已下载 ${bytes} MiB` : `${bytes} MiB downloaded`
          this.options.dialog.setDetail(progressSignal, percent === undefined ? amount
            : `${formatDesktopMessage(messages.updateDownloading, { percent: String(percent) })} (${amount})`)
        })
      } finally {
        display.abort()
        if (!parent.isDestroyed()) parent.setProgressBar(-1)
        await progress
      }
      if (!ready()) return
      const done = await show({
        title, message: zh ? '安装包已下载' : 'Installer downloaded',
        detail: zh ? `请退出当前应用后手动安装。\n${destination}` : `Quit the app before installing the update manually.\n${destination}`,
        buttons: [zh ? '在文件夹中显示' : 'Show in folder', messages.updateClose], cancelId: 1,
      })
      if (done.response === 0 && ready()) shell.showItemInFolder(destination)
    } catch {
      if (ready() && (manual || downloading)) {
        await show({ type: 'error', title: downloading ? messages.updateFailedTitle : messages.updateCheckFailedTitle,
          message: downloading ? messages.updateDownloadFailed : messages.updateCheckFailed })
      }
    }
  }
}
