import { app, nativeImage, type BrowserWindow } from 'electron'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings } from '@shared/ipc/api-types'
import { isMingDynastyTheme, resolveAppIcon, type AppIconId } from '@shared/constants/app-icon'
import { log } from '../services/logger'
import { windowIconFromPath } from './window-icon'

type IconSettings = Pick<AppSettings, 'appIcon' | 'mascotStyle' | 'mascotUnlocked'>

export function appIconPath(id: AppIconId): string {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'app-icons')
    : path.resolve(import.meta.dirname, '../../build/app-icons')
  return path.join(root, `${id}.png`)
}

export function selectedAppIconPath(settings: IconSettings): string {
  return appIconPath(
    resolveAppIcon(
      settings.appIcon,
      isMingDynastyTheme(settings.mascotStyle, settings.mascotUnlocked)
    )
  )
}

/**
 * Cache location for the generated Windows window icons (never inside the
 * install dir).
 *
 * The file name carries a digest of the rendered container: the shell caches
 * window and taskbar icons by path, so a fixed `${id}.ico` keeps serving
 * whatever it read the first time even after the artwork changes. New bytes
 * mean a new path, which forces the shell to read the current image.
 */
function windowIconCachePath(id: AppIconId, digest: string): string {
  return path.join(app.getPath('userData'), 'window-icons', `${id}-${digest}.ico`)
}

/** Short, filesystem-safe digest of a rendered icon container. */
function iconDigest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}

const writtenWindowIcons = new Map<string, string | null>()

/** Clears the per-process cache; test seam only. */
export function resetWindowIconCache(): void {
  writtenWindowIcons.clear()
}

/**
 * The Windows taskbar draws its button from the icon resource attached to the
 * window. A multi-size `.ico` matches the exact pixel sizes the shell requests,
 * which a downscaled 1024px PNG does not always survive. Failures fall back to
 * the PNG path so the window still carries the selected icon.
 */
export function windowIconPath(settings: IconSettings): string {
  const id = resolveAppIcon(
    settings.appIcon,
    isMingDynastyTheme(settings.mascotStyle, settings.mascotUnlocked)
  )
  const source = appIconPath(id)
  if (process.platform !== 'win32') return source
  if (writtenWindowIcons.has(source)) return writtenWindowIcons.get(source) ?? source
  try {
    const ico = windowIconFromPath(source)
    if (!ico) throw new Error('icon could not be rendered')
    const target = windowIconCachePath(id, iconDigest(ico))
    if (!fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, ico)
    }
    writtenWindowIcons.set(source, target)
    return target
  } catch (error) {
    log.app.warn('window icon fallback to png', error)
    writtenWindowIcons.set(source, null)
    return source
  }
}

/**
 * Drops the previous per-icon generations once the window carries the current
 * one. The digest in the file name leaves one cache file per artwork revision;
 * without this they would accumulate for the life of the profile.
 */
export function pruneWindowIconCache(id: AppIconId, keep: string): void {
  if (process.platform !== 'win32') return
  const dir = path.dirname(windowIconCachePath(id, 'x'))
  // Matches this icon's current generation files plus the fixed `${id}.ico`
  // names earlier versions wrote.
  const prefix = `${id}-`
  const legacy = `${id}.ico`
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.ico')) continue
      if (!name.startsWith(prefix) && name !== legacy) continue
      const full = path.join(dir, name)
      if (full !== keep) fs.rmSync(full, { force: true })
    }
  } catch {
    // A missing or unreadable cache directory simply means nothing to prune.
  }
}

/**
 * Tells the shell that file associations changed, which is what makes it
 * re-read the icons it cached for our window and taskbar button.
 */
export function notifyShellIconsChanged(run: (args: string[]) => void = spawnQuiet): void {
  if (process.platform !== 'win32') return
  run([
    '-NoProfile',
    '-Command',
    'Add-Type -Namespace PI -Name Shell -MemberDefinition \'[System.Runtime.InteropServices.DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, System.IntPtr a, System.IntPtr b);\'; [PI.Shell]::SHChangeNotify(0x08000000, 0, [System.IntPtr]::Zero, [System.IntPtr]::Zero)'
  ])
}

function spawnQuiet(args: string[]): void {
  try {
    execFile('powershell', args, { windowsHide: true }, () => undefined)
  } catch {
    // The notification is best effort; a missing shell refresh never breaks startup.
  }
}

/** The icon path the shell was last told about; repeat applies stay silent. */
let notifiedIcon: string | null = null

/** Test seam for the shell notification bookkeeping. */
export function resetShellIconNotification(): void {
  notifiedIcon = null
}

export function applyAppIcon(settings: IconSettings, window: BrowserWindow | null): void {
  try {
    if (process.platform === 'darwin') {
      const image = nativeImage.createFromPath(selectedAppIconPath(settings))
      if (image.isEmpty()) {
        log.app.warn('selected application icon could not be loaded')
        return
      }
      app.dock?.setIcon(image)
      return
    }
    if (!window || window.isDestroyed()) return
    // `setIcon` reads the path, so it accepts the generated `.ico` directly.
    const icon = windowIconPath(settings)
    window.setIcon(icon)
    const id = resolveAppIcon(
      settings.appIcon,
      isMingDynastyTheme(settings.mascotStyle, settings.mascotUnlocked)
    )
    pruneWindowIconCache(id, icon)
    if (notifiedIcon === icon) return
    notifiedIcon = icon
    // Windows keeps the taskbar button's first icon until it is told the shell
    // cache is stale; without this the button can keep an earlier identity's
    // artwork across restarts and reinstalls.
    notifyShellIconsChanged()
  } catch (error) {
    log.app.warn('failed to apply application icon', error)
  }
}
