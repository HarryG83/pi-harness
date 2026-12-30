/// <reference types="vite/client" />
/**
 * Runtime patch for the bundled Infinite Canvas workbench (`@basketikun/infinite-canvas`).
 *
 * The merged 3D director node is registered as a built-in canvas node and the
 * workbench settings dialog drops its plugin tab. The bundled package keeps its
 * compiled assets inside `node_modules`/asar, so the patch is applied to the
 * workbench script response served through the free canvas proxy.
 */

import directorNodeClient from './director-node-client.js?raw'

/** Compiled workbench script of `@basketikun/infinite-canvas@1.1.0`. */
export const CANVAS_BUNDLE_PATH = '/assets/mermaid-MCJ5UELQ-C3VD8knz.js'
/** Loopback module that registers the built-in 3D director node. */
export const DIRECTOR_CLIENT_PATH = '/__pi-harness/director-node.js'

/** Settings tab entry for the plugin manager inside the workbench modal. */
const PLUGIN_SETTINGS_TAB =
  '{id:"builtin:plugins",title:"插件",icon:d.jsx(zo,{className:"size-[18px]"}),page:!0,Content:Wut},'

/**
 * Version-update entry in the workbench status actions (canvas menu) and the
 * one-shot release check it runs on mount. Both are removed in Pi-Harness.
 */
const VERSION_UPDATE_ACTION =
  '{id:"builtin:version",type:"content",title:"查看版本更新",content:d.jsx(Xdt,{style:i})},'
const RELEASE_CHECK_EFFECT = 'O.useEffect(()=>{const b=new AbortController;return h(b.signal),()=>b.abort()},[h]);'
const RELEASE_CHECK_FETCH = 'fetch(js.url(Qq))'
/** Disables the manual release check; the dialog then only shows bundled notes. */
const RELEASE_CHECK_DISABLED = 'O.useCallback(async()=>!1,[])'

/** Loads the director node module where React and the node registry live. */
const DIRECTOR_BOOTSTRAP =
  ';globalThis.__piHarnessDirectorLoaded||(globalThis.__piHarnessDirectorLoaded=!0,import(' +
  JSON.stringify(DIRECTOR_CLIENT_PATH) +
  ').then(function(m){m.install({React:O,registerNodeDefinitions:mbe})}).catch(function(e){console.error("[pi-harness] director node failed",e)}));\n'

export interface CanvasBundlePatchResult {
  source: string
  pluginTabRemoved: boolean
  versionUpdateRemoved: boolean
  directorBootstrapAdded: boolean
}

export function patchCanvasBundle(source: string): CanvasBundlePatchResult {
  const pluginTabRemoved = source.includes(PLUGIN_SETTINGS_TAB)
  let patched = pluginTabRemoved ? source.replace(PLUGIN_SETTINGS_TAB, '') : source

  let versionUpdateRemoved = patched.includes(VERSION_UPDATE_ACTION)
  if (versionUpdateRemoved) patched = patched.replace(VERSION_UPDATE_ACTION, '')
  if (patched.includes(RELEASE_CHECK_EFFECT)) {
    patched = patched.replace(RELEASE_CHECK_EFFECT, '')
    versionUpdateRemoved = true
  }
  if (patched.includes(RELEASE_CHECK_FETCH)) {
    patched = patched.replaceAll(RELEASE_CHECK_FETCH, 'Promise.reject()')
    versionUpdateRemoved = true
  }
  const releaseCheckAnchor =
    'const g=O.useCallback(()=>{c(!0),m()},[m]);return{open:l,setOpen:c,openReleaseModal:g'
  if (patched.includes(releaseCheckAnchor)) {
    patched = patched.replace(
      releaseCheckAnchor,
      'const g=O.useCallback(()=>{c(!0)},[]);return{open:l,setOpen:c,openReleaseModal:g'
    )
    const checkFunction = /m=O\.useCallback\(async\(b=!1\)=>\{o\(!0\);try\{.*?\}\[e,t\]\)/
    patched = patched.replace(checkFunction, 'm=' + RELEASE_CHECK_DISABLED)
    versionUpdateRemoved = true
  }

  if (patched.includes(DIRECTOR_CLIENT_PATH)) {
    return { source: patched, pluginTabRemoved, versionUpdateRemoved, directorBootstrapAdded: false }
  }
  return {
    source: patched + DIRECTOR_BOOTSTRAP,
    pluginTabRemoved,
    versionUpdateRemoved,
    directorBootstrapAdded: true
  }
}

export function directorNodeClientSource(): string {
  return directorNodeClient
}
