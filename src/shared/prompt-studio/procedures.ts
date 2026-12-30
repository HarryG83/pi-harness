/**
 * Prompt Studio — working procedures.
 *
 * A model spec says how one target model wants to be written to; a procedure
 * says how the writer model should get there. The two are independent: a
 * Danbooru tag model and a caption model both need the frame inventory of
 * `text-to-image`, and every edit model needs the fidelity rules of `edit`.
 *
 * These are the parts of the routing layer that no single model owns, so they
 * live here rather than being copied into 26 spec entries:
 *
 * - `text-to-image`: the eight pass description walk (brief -> frame -> opening
 *   sentence -> inventory -> walk -> text -> light -> closing frame).
 * - `edit`: attribute disentanglement — change exactly what was named, hold
 *   everything else at input fidelity — plus the size/canvas decision.
 * - `from-reference`: images as evidence for a new frame, not as an edit target.
 * - `character-sheet`: the reference images are the only design source, and
 *   the frame is a two-band turnaround sheet (face close-ups over a headless
 *   full-body front / side / back view).
 * - `character-sheet-text`: the same sheet, but the user's own text is the only
 *   design source; the sheet is written from that text alone.
 *
 * Character budgets are not restated here: the caller puts the ceiling into the
 * engine rules, and every procedure says to obey it.
 */

import type { PromptStudioTask } from './types'

/** How many reference images the procedure is written for. */
export interface ProcedureContext {
  task: PromptStudioTask
  imageCount: number
  /**
   * Aspect ratios the target model accepts, upper-case `W:H`. Empty means the
   * target model's ratio set is not recorded, so the writer only asks for one
   * when the user gave it.
   */
  supportedRatios: readonly string[]
}

/**
 * `task` decides the procedure; the spec kind and the attached images decide
 * the default. Videos are almost always prompted from a supplied first frame
 * or reference images, so they start at `from-reference`. A still image or a
 * generic spec also starts at `from-reference` once reference images are
 * attached — without them the writer would describe a fresh frame and could
 * leave the pictures unused — and falls back to `text-to-image` otherwise.
 */
export function resolvePromptTask(
  kind: 'any' | 'image' | 'video',
  requested: PromptStudioTask | undefined,
  hasImages = false
): PromptStudioTask {
  if (requested) return requested
  if (kind === 'video') return 'from-reference'
  return hasImages ? 'from-reference' : 'text-to-image'
}

/* ------------------------------------------------------------------ */
/* text-to-image                                                       */
/* ------------------------------------------------------------------ */

const TEXT_TO_IMAGE = `### 工序：先定画面，再逐区写满（必须按顺序走完）

第 1 遍 拆需求
- 把用户说的分成两类：已固定的、待你决定的。
- 已固定的必须原样落进 prompt：每一串要显示的文字（逐字符、逐标点、保持原文语言）、每个被点名的物体、每个数量、每个说过的颜色和位置。
- 用户还可能给的是「关于这次任务的要求」而不是画面内容（「不要硬边色块」「文字要清晰」「保持背景不变」）：照做，但不要把这句话本身写进 prompt。
- 剩下的全部由你决定。用户没提的背景、光线、构图、材质、配色都要落到具体：短需求不是写短的理由，而是你要把大部分画面自己定下来。

第 2 遍 先做清单，再动笔
- 列出会出现在画面里的每一项，每项先给它一个位置：画面左上、横跨上方、右侧边缘、下三分之一、正中、前景、后方、画面角落。
- 画面元素达四项以上时，至少用到六个不同的位置短语，并且要覆盖到边角和中心，不能全部挤在中间。
- 再按阅读顺序列出画面里每一处会被读到的文字。

第 3 遍 开场句
- 一句话，先给媒介（照片 / 海报 / 插画 / 场景 / 人像 / 信息图 / 特写 / 卡片 / logo），再给主体，再给背景和主色；有明确朝向时一并给出（竖幅 / 横幅 / 方形）。
- 媒介名词不能省。风格词（写实、扁平矢量、电影感、水彩、等距、3D 渲染、复古、手绘）在这里出现一次即可。

第 4 遍 走画面
- 分区域构成的画面（海报、页面、界面、带多个元素的宽幅场景）：先写背景和承载面，再写顶带（标题、天空、天花板），然后左侧、中央、右侧各一到两句，最后写底带（页脚、前景、地面）。
- 单一主体占满画面（人像、特写、单个物体）：先写背景和背景虚化程度，再写主体姿态和它在画面里的位置，然后头脸、身体与每件衣物或表面、手里或贴着的东西，最后写边缘剩下的一点信息。
- 主体走法里也要放位置短语（画面左上、左肩后方、沿下缘），否则画面无法定位。
- 位置短语要出现在句首，覆盖到画面的四角和边缘。
- 整个 prompt 是一段连续的正文；只有画面确实由并列区域构成时才分段。

第 5 遍 画内文字
- 画面里本来就不该有文字就跳过，不要为了充实画面编造招牌。
- 否则按阅读顺序逐条写：位置、外观、内容。文字用双引号包住，保持它自己的文字体系，并给出字重、颜色、大小写和相对字号。
- 换行写成「第二行」，不要把真实换行塞进字符串。
- 不该被读到的标记（远处招牌、玻璃后的标签、密集正文）写成模糊、难以辨认或字号过小，不要编造字母。
- 图表和表格的坐标轴、刻度、图例、单元格值同样是文字，要写出来。

第 6 遍 光线单独交代
- 光线总要说清来源、方向、质感和它留下的阴影与高光。
- 内容排完之后给光线一句（灯光是……），或者把光线写进它塑造的那个表面的句子里：都要明说，不能默认。
- 整张画面在物理上要自洽：阴影背离光源、反射对得上前面的东西、相邻物体比例一致、表面有对应的反应。

第 7 遍 收尾一句
- 最后用一句退后看整张画的话收尾：构图与平衡、色调、风格、整体氛围。
- 只能有一句总述，后面不要再接第二个总结。`

/* ------------------------------------------------------------------ */
/* edit                                                                */
/* ------------------------------------------------------------------ */

const EDIT = `### 工序：属性解耦（改哪些，其余一律保真）

这次是图像编辑，不是从零画一张。输入图一定存在。

- 只改用户点名的那一项或几项，并且把这一项改到明确、看得出、不会被人当成没改过的程度。
- 其余部分保持与输入图完全一致。两种失败同等严重：顺手改了没点名的东西（调清晰度顺手改了色调、放大顺手重新构图、换风格带歪了人脸、换装丢掉了配件）和改得太轻（结果看起来和原图差不多）。
- 保真靠「点明什么不变」，不靠「把效果压轻」。

锚定与决定
- 所有空间、色调、上下文的判断都来自图上看得见的内容；拿不准某个细节是否存在，就不要写它。
- 要保留的东西用类型、位置、角色指代（「左侧的木桌」「人物的外套」），只写一句整体的保留声明，不要逐件描述外观：描述得越具体，模型越容易把要保留的东西重画成别的样子。只有真正在改的部分，或者只能靠外观区分同类物体时，才写外观细节。
- 身份是最硬的不变量：人物的脸部身份和让它可被认出的个人配饰，产品的确切外形、标记和数量，以及原图的呈现媒介（照片、动画、插画、素描、3D 渲染、绘画），除非用户明确要改，否则一律保持。身份来自某张输入图时，指那张图，不要用文字描述五官。
- 把含糊的意图、不精确的空间指代、没有具体参数可言的风格词，变成具体、可观察的说法；把抽象的质量词换成它对应的视觉属性。用户的说法自相矛盾时，选最合理的一种读法并写进 note。
- 只做用户要求的事：不要顺手清理用户没提的瑕疵、水印、杂物，哪怕它们很显眼。
- 编辑会移除、移动或露出东西时，把新露出的区域交代到物理上说得通。
- 改写的是指令：先说动作，不要先描述完成的画面。

多图引用格式（N ≥ 2 张参考图时强制）
- 每一张图只能写成 <image1>(<这张图是什么>)、<image2>(<这张图是什么>)：标签后面紧跟一个括号，用画面里真实存在的主体、场景或角色概括几个字。
- 禁止裸写 <image1>，禁止「图1」「第一张图」「the first image」「image A」。
- 只有一张参考图时不要用标签，直接说「参考图中的……」或「图像（穿白裙的女孩）」。

新露出的区域、扩图、合成，都要在正文里明说是哪一张图提供了画布。`

/* ------------------------------------------------------------------ */
/* from-reference                                                      */
/* ------------------------------------------------------------------ */

const FROM_REFERENCE = `### 工序：参考图是依据，不是编辑对象

- 按参考图里的主体外观、风格、构图和光线来写这条 prompt；参考图与文字要求冲突时以文字要求为准。
- 输出的是成品画面的描述，不要写成「把参考图改成……」这类编辑指令，除非规范明说这个模型就是编辑模型。
- 先定画面：用户固定的内容（文字、物体、数量、颜色、位置、画幅）原样保留，其余由你按规范和参考图补全到具体。
- 有多张参考图时，用 <image1>(<这张图是什么>) 的写法点明每张图承担的角色（主体、风格、服装、背景），不要裸写标签。
- 画面内部要自洽：阴影背离光源、反射对得上前面的东西、相邻物体比例一致。`

/* ------------------------------------------------------------------ */
/* character-sheet                                                     */
/* ------------------------------------------------------------------ */

const CHARACTER_SHEET = `### 工序：角色三视图设定稿（参考图是唯一设定依据）

这次输出的是专业级角色三视图设定参考图。附上的角色参考图是唯一设定依据：角色的五官特征、发型结构、肤色、体型、服装款式、配色、材质、配饰和整体气质全部按参考图来写，不得擅自改动或再设计。

先读图，再动笔
- 先把参考图里真实看得见的每一项写下来：发型（发色、分界线、长度、层次、刘海与发束走向）、五官（眼型、瞳色、眉形、鼻型、唇形、脸型）、肤色、体型比例；服装的每一件（内搭、外套、下装、鞋履）写明颜色、材质、款式、图案与穿法；每一件配饰写明位置与外形。
- 参考图上没有的东西一律不加：不加道具、不加背景、不改配色、不换款式、不补设计。
- 多张参考图时，用 <image1>(<这张图是什么>) 点明每张图各自提供了哪部分设定；单张图就直接写「参考图中的角色」。
- 真的看不到图时才可以说明无法读取参考图；能看到图却写「未能读取参考图」，或因此自行补定角色外观和服装，都是错误输出。确实看不清的局部，就在 note 里说明是哪一处。

版面（上下两大区域，纯白背景，画面干净无杂物）
- 上侧区域：角色的正面和侧面面部特写，两幅并排。面部特写必须严格保持角色的五官特征与发型结构。
- 下侧区域：角色无头全身三视图，按正面、侧面、背面依次从左到右排列。全身三视图在锁骨处水平干净截断，没有头部和头发，完整展示服装、身形与鞋履，站姿端正。
- 全身三视图必须严格保持角色的服装款式、配饰与整体气质，与上侧特写完全一致。

写法
- 逐区写满：先写整体版面（竖向设计稿、纯白背景）、上侧面部特写的两幅各写一句、下侧三视图的每一幅各写位置与朝向，再把读到的每一项设定写进对应区域，最后写光线与质感。
- 位置短语写在句首：画面左上、画面上方偏左、上方中央、画面上方偏右、下三分之一、左侧、中央、右侧、画面四边留白。
- 质感：超写实质感，电影感柔和光影，细节清晰，高精度建模参考风格；构图平衡，信息排版专业规范，适合作为角色设定集与美术参考图。
- 负面要求写进 negative（该模型支持负面词时）：不要更改角色设定，不要添加无关道具或背景，不要夸张动作，不要艺术化滤镜，不要低清、模糊、变形、透视错误、肢体错位、重复五官或多余人物。

画幅：设定稿版面需要横向宽度，按画幅决策给横向比例（如 3:2 或 4:3），比例只写在 params 里，不写进 prompt 正文。`

const CHARACTER_SHEET_TEXT = `### 工序：角色三视图设定稿（用户输入文本是唯一设定依据）

这次输出的是专业级角色三视图设定参考图。用户输入的角色设定文本是唯一设定依据：角色的五官特征、发型结构、肤色、体型、服装款式、配色、材质、配饰和整体气质全部按这段文本写，不得擅自改动或再设计。

先读文本，再动笔
- 先把用户文本里写明的每一项设定写下来：发型（发色、分界线、长度、层次、刘海与发束走向）、五官（眼型、瞳色、眉形、鼻型、唇形、脸型）、肤色、体型比例；服装的每一件（内搭、外套、下装、鞋履）写明颜色、材质、款式、图案与穿法；每一件配饰写明位置与外形。
- 文本里没有写到的部分由你按这款设定风格补全到具体（发色层次、材质、鞋履、配饰等），但不得改变文本已经写明的任何一项。
- 不加道具、不加背景、不改配色、不换款式、不补设计。

版面（上下两大区域，纯白背景，画面干净无杂物）
- 上侧区域：角色的正面和侧面面部特写，两幅并排。面部特写必须严格保持角色的五官特征与发型结构。
- 下侧区域：角色无头全身三视图，按正面、侧面、背面依次从左到右排列。全身三视图在锁骨处水平干净截断，没有头部和头发，完整展示服装、身形与鞋履，站姿端正。
- 全身三视图必须严格保持角色的服装款式、配饰与整体气质，与上侧特写完全一致。

写法
- 逐区写满：先写整体版面（横向设计稿、纯白背景）、上侧面部特写的两幅各写一句、下侧三视图的每一幅各写位置与朝向，再把上面读到的每一项设定写进对应区域，最后写光线与质感。
- 位置短语写在句首：画面左上、画面上方偏左、上方中央、画面上方偏右、下三分之一、左侧、中央、右侧、画面四边留白。
- 质感：超写实质感，电影感柔和光影，细节清晰，高精度建模参考风格；构图平衡，信息排版专业规范，适合作为角色设定集与美术参考图。
- 负面要求写进 negative（该模型支持负面词时）：不要更改角色设定，不要添加无关道具或背景，不要夸张动作，不要艺术化滤镜，不要低清、模糊、变形、透视错误、肢体错位、重复五官或多余人物。

画幅：设定稿版面需要横向宽度，按画幅决策给横向比例（如 3:2 或 4:3），比例只写在 params 里，不写进 prompt 正文。`

/* ------------------------------------------------------------------ */
/* size decision                                                       */
/* ------------------------------------------------------------------ */

const EDIT_SIZE_WITH_CANVAS = `画幅决策（写进 params 的 aspect_ratio）
- 用户指定了比例：用用户的比例。
- 用户给了具体像素尺寸（1920x1080）：换算成最简整数比（16:9）。
- 「2K」「4K」「8K」是清晰度要求，不是画幅线索，不要据此推断比例。
- 其余情况看是哪张图提供画布：
· 单图局部修改、换物体、换背景、换风格、换装、换脸 → 跟随原图，params 里不要写 aspect_ratio。
· 单图但实际是从零生成新场景（写真、cosplay、穿越）→ 不跟随原图：人像/写真半身 2:3，全身/户外场景 3:4，横向场景 3:2。
· 多图合成（把 A 放进 B）→ 取目标场景那张图的画布。
· 换脸/换头 → 取身体那张图；换装 → 取人物那张图；风格迁移 → 取内容那张图。
· 合影、合照这类没有天然画布的多图任务 → 3:2。
· 扩图（向右/左扩就变宽、上下扩就变高、四边扩则保持原比例），按扩展方向推算新比例，并明说这是扩图。`

/** The turnaround sheet is a wide layout, so it takes a landscape ratio. */
const SHEET_SIZE = `画幅决策（写进 params 的 aspect_ratio）
- 用户指定了比例或具体像素尺寸（1920x1080 → 16:9）就用用户的。
- 「2K」「4K」「8K」是清晰度要求，不是画幅线索。
- 其余情况用横向比例承载上下两区的版面：3:2，且只能是目标模型接受的比例。
- 比例只出现在 params 里，不要写进 prompt 正文，也不要写分辨率和像素数。`

const SIZE_WITHOUT_CANVAS = `画幅决策（写进 params 的 aspect_ratio）
- 用户指定了比例或具体像素尺寸（1920x1080 → 16:9）就用用户的。
- 「2K」「4K」「8K」是清晰度要求，不是画幅线索。
- 其余情况按主体或场景定：横向场景 3:2，竖向人像 2:3，方形徽标/图标/专辑封面 1:1，宽银幕或演示稿 16:9，手机竖屏 9:16。
- 比例只出现在 params 里，不要写进 prompt 正文，也不要写分辨率和像素数。`

/* Not recorded for this target model: ask only when the user asked. */
const SIZE_UNKNOWN_RATIOS = `画幅决策
- 这个目标模型接受的比例没有记录在案，所以只有用户明确给了比例时才写进 params 的 aspect_ratio，否则留空让调用方决定。
- 比例、分辨率、像素数都不要写进 prompt 正文。`

const SIZE_WITH_CANVAS = `画幅决策（写进 params 的 aspect_ratio）
- 用户指定了比例或具体像素尺寸（1920x1080 → 16:9）就用用户的，并以目标模型接受的比例为准。
- 「2K」「4K」「8K」是清晰度要求，不是画幅线索。
- 用户没说时，跟随提供画布的那张参考图的比例；看不出画布是哪张时，按主体朝向定（横向 3:2，竖向 2:3，方形 1:1）。
- 比例只出现在 params 里，不要写进 prompt 正文，也不要写分辨率和像素数。`

/** The closed set of ratios this target model accepts, or '' when not recorded. */
export function describeSupportedRatios(supported: readonly string[]): string {
  const values = supported.map((ratio) => ratio.trim().toUpperCase()).filter(Boolean)
  if (!values.length) return ''
  return `这个目标模型只接受这些比例：${values.join(' / ')}。要写在 params 的 aspect_ratio 里，且只能是其中之一。`
}

/**
 * The procedure block for one request. It is appended after the engine rules
 * and before the model spec, so the target model's own rules stay the last
 * thing the writer model reads about syntax.
 */
export function buildProcedure(context: ProcedureContext): string {
  const { task, imageCount, supportedRatios } = context
  const hasCanvas = imageCount > 0
  const ratiosKnown = supportedRatios.length > 0
  const lines: string[] = []

  if (task === 'edit' && !hasCanvas) {
    // An edit without the image to anchor on would be invented; say so instead.
    lines.push('### 工序：没有可锚定的输入图')
    lines.push(
      '这次没有附参考图，无法按图保真。按「先定画面、再逐区写满」的工序把画面写完整，并在 note 里说明这是按文字描述生成的画面，不是基于输入图的编辑。'
    )
    lines.push('')
    lines.push(TEXT_TO_IMAGE)
    lines.push('')
    lines.push(ratiosKnown ? SIZE_WITHOUT_CANVAS : SIZE_UNKNOWN_RATIOS)
  } else if (task === 'edit') {
    lines.push(EDIT)
    lines.push('')
    lines.push(ratiosKnown ? EDIT_SIZE_WITH_CANVAS : SIZE_UNKNOWN_RATIOS)
  } else if (task === 'from-reference' && hasCanvas) {
    lines.push(FROM_REFERENCE)
    lines.push('')
    lines.push(ratiosKnown ? SIZE_WITH_CANVAS : SIZE_UNKNOWN_RATIOS)
  } else if (task === 'character-sheet') {
    lines.push(CHARACTER_SHEET)
    lines.push('')
    lines.push(ratiosKnown ? SHEET_SIZE : SIZE_UNKNOWN_RATIOS)
  } else if (task === 'character-sheet-text') {
    lines.push(CHARACTER_SHEET_TEXT)
    lines.push('')
    lines.push(ratiosKnown ? SHEET_SIZE : SIZE_UNKNOWN_RATIOS)
  } else {
    lines.push(TEXT_TO_IMAGE)
    lines.push('')
    lines.push(ratiosKnown ? SIZE_WITHOUT_CANVAS : SIZE_UNKNOWN_RATIOS)
  }

  const ratios = describeSupportedRatios(supportedRatios)
  if (ratios) {
    lines.push('')
    lines.push(ratios)
  }

  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
