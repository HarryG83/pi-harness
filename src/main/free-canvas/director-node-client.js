// Built-in 3D director canvas node.
// Adapted from esncy/infinite-canvas-director-plugin (AGPL-3.0) to the bundled
// Infinite Canvas node runtime so it ships as part of the canvas node menu.
const DIRECTOR_ASSET_BASE = '/director'
const DIRECTOR_PROTOCOL = 'storyai:director'

function cacheBusted(url) {
  return url + (url.includes('?') ? '&' : '?') + 'plugin_t=' + Date.now()
}

async function fetchText(url) {
  const response = await fetch(cacheBusted(url), { cache: 'no-store' })
  if (!response.ok) throw new Error('导演台资源下载失败 (' + response.status + ')')
  return response.text()
}

function resolveDirectorAsset(path) {
  if (path.startsWith('/director/')) return path
  if (path.startsWith('/')) return DIRECTOR_ASSET_BASE + '/' + path.slice(1)
  return DIRECTOR_ASSET_BASE + '/' + path.replace(/^\.\//, '')
}

function rewriteDirectorScript(source, hostOrigin) {
  // srcdoc documents have a null location origin; point the existing
  // director protocol at the embedding canvas origin instead.
  return source.replace(/window\.location\.origin/g, JSON.stringify(hostOrigin))
}

async function prepareDirectorFrame(hostOrigin) {
  const html = await fetchText(DIRECTOR_ASSET_BASE + '/index.html')
  const scriptMatch = html.match(/<script[^>]+src=["']([^"']+)["'][^>]*>/i)
  const styleMatch = html.match(/<link[^>]+href=["']([^"']+)["'][^>]*>/i)
  if (!scriptMatch) throw new Error('导演台页面缺少脚本入口')

  const scriptSource = rewriteDirectorScript(
    await fetchText(resolveDirectorAsset(scriptMatch[1])),
    hostOrigin
  )
  const styleUrl = styleMatch ? resolveDirectorAsset(styleMatch[1]) : null
  // srcdoc keeps the frame embedded with the host and avoids browser policies
  // that block blob: iframe navigation in embedded canvas environments.
  const safeScriptSource = scriptSource.replace(
    /<\/script/gi,
    '<' + String.fromCharCode(92) + '/script'
  )
  const inlineScript = '<script type="module">' + safeScriptSource + '</script>'
  const frameHtml = html
    .replace(/<head[^>]*>/i, function (match) {
      return match + '<base href="' + hostOrigin + '/">'
    })
    .replace(scriptMatch[0], function () {
      return inlineScript
    })
    .replace(styleMatch ? styleMatch[1] : '', function () {
      return styleUrl || ''
    })

  return {
    html: frameHtml,
    dispose: function () {}
  }
}

function randomId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return prefix + '-' + crypto.randomUUID()
  }
  return prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2)
}

function themeMode(ctx) {
  const background = String(ctx.theme && ctx.theme.canvas ? ctx.theme.canvas.background : '')
  const match = background.match(/#([0-9a-fA-F]{6})/)
  if (match) {
    const hex = match[1]
    const red = Number.parseInt(hex.slice(0, 2), 16)
    const green = Number.parseInt(hex.slice(2, 4), 16)
    const blue = Number.parseInt(hex.slice(4, 6), 16)
    return (red * 299 + green * 587 + blue * 114) / 1000 > 150 ? 'light' : 'dark'
  }
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

function buildPanoramas(ctx) {
  const upstream = ctx.getUpstream()
  const connections = ctx.getConnections()
  return upstream
    .filter(
      (node) =>
        node &&
        node.type === 'image' &&
        typeof node.metadata?.content === 'string' &&
        node.metadata.content
    )
    .map((node) => {
      const connection = connections.find(
        (item) => item.fromNodeId === node.id && item.toNodeId === ctx.node.id
      )
      return {
        edgeId: connection ? connection.id : node.id + '->' + ctx.node.id,
        sourceNodeId: node.id,
        imageUrl: node.metadata.content,
        fileName: node.title || '画布图片.png',
        projectionMode:
          node.metadata.panoramaProjection === 'equirectangular' ? 'equirectangular' : 'backdrop'
      }
    })
}

function imageSize(dataUrl) {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () =>
      resolve({ width: image.naturalWidth || 1024, height: image.naturalHeight || 576 })
    image.onerror = () => resolve({ width: 1024, height: 576 })
    image.src = dataUrl
  })
}

function fitImageSize(width, height) {
  const maxWidth = 720
  const maxHeight = 540
  const scale = Math.min(1, maxWidth / Math.max(width, 1), maxHeight / Math.max(height, 1))
  return {
    width: Math.max(220, Math.round(width * scale)),
    height: Math.max(160, Math.round(height * scale))
  }
}

async function sendCaptures(ctx, captures) {
  if (!captures.length) return
  const director = ctx.node
  const nodes = ctx.getNodes()
  const connections = ctx.getConnections()
  let y = director.position.y
  for (const connection of connections) {
    if (connection.fromNodeId !== director.id) continue
    const output = nodes.find((node) => node.id === connection.toNodeId)
    if (output && output.type === 'image') y = Math.max(y, output.position.y + output.height + 36)
  }

  const ops = []
  for (const [index, capture] of captures.entries()) {
    const dataUrl = typeof capture?.dataUrl === 'string' ? capture.dataUrl : ''
    if (!dataUrl.startsWith('data:image/')) continue
    const natural = await imageSize(dataUrl)
    const size = fitImageSize(natural.width, natural.height)
    const id = randomId('director-capture')
    const title =
      typeof capture.fileName === 'string' && capture.fileName.trim()
        ? capture.fileName.trim()
        : '导演台截图-' + (index + 1) + '.png'
    ops.push({
      type: 'add_node',
      node: {
        id,
        type: 'image',
        title,
        position: { x: director.position.x + director.width + 96, y },
        width: size.width,
        height: size.height,
        metadata: {
          content: dataUrl,
          status: 'success',
          naturalWidth: natural.width,
          naturalHeight: natural.height,
          mimeType: 'image/png'
        }
      }
    })
    ops.push({
      type: 'connect_nodes',
      connection: {
        id: randomId('director-edge'),
        fromNodeId: director.id,
        toNodeId: id
      }
    })
    y += size.height + 36
  }
  if (ops.length) await ctx.transact(ops)
}

export function install(runtime) {
  const React = runtime.React
  const registerNodeDefinitions = runtime.registerNodeDefinitions

  function DirectorContent(props) {
    const ctx = props.ctx
    const openState = React.useState(false)
    const open = openState[0]
    const setOpen = openState[1]
    const statusState = React.useState('')
    const status = statusState[0]
    const setStatus = statusState[1]
    const ctxRef = React.useRef(ctx)
    const panoramas = buildPanoramas(ctx)
    const panoramasRef = React.useRef(panoramas)
    const sendRef = React.useRef(null)
    const readyRef = React.useRef(false)
    const panoramaKey = JSON.stringify(panoramas)
    ctxRef.current = ctx
    panoramasRef.current = panoramas

    React.useEffect(
      function () {
        if (!open || !sendRef.current || !readyRef.current) return
        sendRef.current(DIRECTOR_PROTOCOL + '-panoramas', {
          panoramas: panoramasRef.current
        })
      },
      [open, panoramaKey]
    )

    React.useEffect(
      function () {
        if (!open) return undefined
        let disposed = false
        let frame = null
        let prepared = null
        const origin = window.location.origin
        const overlay = document.createElement('div')
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#090909'
        const loading = document.createElement('div')
        loading.textContent = '正在加载 3D 导演台…'
        loading.style.cssText =
          'position:absolute;inset:0;display:grid;place-items:center;color:#fff;font:14px system-ui,sans-serif;z-index:1'
        overlay.appendChild(loading)
        document.body.appendChild(overlay)

        const send = (type, payload) => frame?.contentWindow?.postMessage({ type, payload }, origin)
        sendRef.current = send

        const closeButton = document.createElement('button')
        closeButton.type = 'button'
        closeButton.textContent = '关闭导演台'
        closeButton.style.cssText =
          'position:absolute;right:16px;top:12px;z-index:2;border:1px solid #ffffff44;border-radius:8px;padding:6px 10px;background:#0008;color:#fff;cursor:pointer'
        closeButton.onclick = () => setOpen(false)
        overlay.appendChild(closeButton)

        const handleMessage = (event) => {
          if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return
          const type = event.data?.type
          if (type === DIRECTOR_PROTOCOL + '-ready') {
            readyRef.current = true
            loading.remove()
            send(DIRECTOR_PROTOCOL + '-session', {
              instanceId: ctxRef.current.node.id,
              theme: themeMode(ctxRef.current),
              project: ctxRef.current.node.metadata?.directorProject || null
            })
            send(DIRECTOR_PROTOCOL + '-panoramas', { panoramas: panoramasRef.current })
            return
          }
          if (type === DIRECTOR_PROTOCOL + '-close') {
            setOpen(false)
            return
          }
          if (type === DIRECTOR_PROTOCOL + '-project-changed') {
            const project = event.data?.payload?.project
            if (project && typeof project === 'object' && !Array.isArray(project)) {
              void ctxRef.current.updateMetadata({ directorProject: project }).catch((error) => {
                console.error('[director] save project failed', error)
              })
            }
            return
          }
          if (type === DIRECTOR_PROTOCOL + '-panorama-removed') {
            const edgeId = event.data?.payload?.edgeId
            if (typeof edgeId === 'string' && edgeId) {
              void ctxRef.current
                .transact([{ type: 'delete_connections', ids: [edgeId] }])
                .catch((error) => {
                  console.error('[director] remove panorama failed', error)
                })
            }
            return
          }
          if (type === DIRECTOR_PROTOCOL + '-captures-sent') {
            const captures = Array.isArray(event.data?.payload?.captures)
              ? event.data.payload.captures
              : []
            void sendCaptures(ctxRef.current, captures).catch((error) => {
              console.error('[director] add capture failed', error)
              setStatus('截图保存失败')
            })
          }
        }

        window.addEventListener('message', handleMessage)
        void (async () => {
          try {
            prepared = await prepareDirectorFrame(origin)
            if (disposed) return
            frame = document.createElement('iframe')
            frame.title = '3D导演台'
            frame.allow = 'fullscreen'
            frame.referrerPolicy = 'no-referrer'
            frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0'
            frame.srcdoc = prepared.html
            overlay.appendChild(frame)
          } catch (error) {
            if (!disposed) {
              loading.textContent =
                '导演台加载失败：' + (error instanceof Error ? error.message : String(error))
              setStatus('加载失败')
            }
          }
        })()

        return () => {
          disposed = true
          readyRef.current = false
          sendRef.current = null
          window.removeEventListener('message', handleMessage)
          if (prepared && typeof prepared.dispose === 'function') prepared.dispose()
          overlay.remove()
        }
      },
      [open]
    )

    const buttonStyle = {
      border: '1px solid ' + ctx.theme.node.stroke,
      borderRadius: 10,
      padding: '8px 16px',
      background: ctx.theme.toolbar.itemHover,
      color: ctx.theme.node.text,
      cursor: 'pointer',
      fontSize: 13
    }
    return React.createElement(
      'div',
      {
        'data-canvas-no-zoom': true,
        style: {
          display: 'flex',
          height: '100%',
          width: '100%',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          color: ctx.theme.node.text
        }
      },
      React.createElement('div', { style: { fontSize: 34 } }, '🎬'),
      React.createElement('div', { style: { fontSize: 16, fontWeight: 600 } }, '3D 导演台'),
      React.createElement(
        'div',
        { style: { color: ctx.theme.node.muted, fontSize: 12, textAlign: 'center' } },
        '连接上游图片，搭建场景并输出多视角截图'
      ),
      React.createElement(
        'button',
        {
          type: 'button',
          style: buttonStyle,
          onMouseDown: (event) => event.stopPropagation(),
          onClick: () => {
            setStatus('')
            setOpen(true)
          }
        },
        open ? '导演台已打开' : '打开导演台'
      ),
      status
        ? React.createElement('div', { style: { color: '#ef9a9a', fontSize: 11 } }, status)
        : null
    )
  }

  registerNodeDefinitions([
    {
      type: 'director:scene',
      title: '3D 导演台',
      icon: '🎬',
      description: '在 3D 空间中搭建场景并输出多视角截图',
      defaultSize: { width: 360, height: 260 },
      defaultMetadata: { directorProject: null },
      hasSourceHandle: true,
      hidePanel: true,
      Content: DirectorContent
    }
  ])
}
