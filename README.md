# 旅行翻译（PWA）

装到 iPhone 主屏幕即用的轻量中日翻译器。无框架、无构建步骤。支持「标准版」「红色版」「粉色版」三个版本，右上角按钮随时切换，默认标准版。

## 功能

- **文字**：中 → 日 / 日 → 中，输入停顿自动翻译；可朗读、复制、把译文放大给店员看。
- **对话**：点「说中文」/「说日语」语音输入，自动翻译并朗读；识别不可用时可用键盘输入兜底。
- **拍照**：拍照或从相册选图，在本机用 Tesseract.js 识别日语文字（可手动修改识别结果），再翻译成中文。
- **翻译引擎**：标准版可选免费引擎（Google，失败时自动切到 MyMemory）或 DeepSeek AI；红色版强制使用 DeepSeek。DeepSeek 模型已更新为 `deepseek-v4-pro` 并关闭思考模式（速度快、够用）。
- **朗读**：默认用 DeepSeek 语音合成（女声 `stella` / 男声 `tide`，更自然），可以在设置里切换成 iPhone 系统语音；可以选音色、调语速、试听。DeepSeek 失败或无 Key 时自动回退系统语音，发出前会清掉 `♡` 等装饰符号。
- **可离线打开**：界面（应用外壳）缓存到本机，之后没有网络也能打开；翻译和首次 OCR 仍需联网。
- **水印**：界面覆盖一层浅色斜向重复水印「蔡星光牛逼」。

## 版本切换

点右上角 **标准版** 按钮选择版本：

- **标准版**：正常翻译语气、浅色界面。免费引擎或 DeepSeek 都可用。
- **红色版**：混混口气、红色界面。所有译文都会被改写成粗鲁、无礼、阴阳怪气的街头混混说法（但仍然是原句的翻译，不会变成回嘴）。红色版强制使用 DeepSeek，需要在下齿轮里填 API Key；DeepSeek 失败时不会回退到免费引擎。
- **粉色版**：日式 kawaii、撒娇装可爱的口气、粉色界面。所有译文都会变得更软萌黏人，带可爱语气词和「♡」，但仍然是原句的翻译，不会变成接话。粉色版同样强制使用 DeepSeek，需要 API Key。

选择会保存在本机，下次打开保持上次的版本。默认是标准版。切换版本时，当前已有的文字/照片译文会自动按新版本重翻。

后续加新版本：在 `app.js` 的 `VARIANTS` 里加一项（主题、提示词、是否必须 AI），并补对应的 `html[data-theme="..."]` 主题 CSS 和提示词函数；版本选择列表会自动生成。

## 朗读（TTS）

- 默认朗读引擎是 **DeepSeek TTS**（`POST https://api.deepseek.com/v1/tools/tts`），复用翻译用的 DeepSeek Key；女声 `stella`、男声 `tide`，能自动识别中文 / 日文。
- 自动音色：红色版用男声 `tide`，标准版和粉色版用女声 `stella`；设置里可以手动改成女声或男声。
- DeepSeek 失败、没有 Key、内容审核拦截或离线时，会自动回退到 iPhone 系统语音；设置里也可以直接选系统语音。
- **Safari 网页的 Web Speech API 只能使用系统预装的基础语音**，在系统设置里下载的 Enhanced / Premium 语音不会暴露给网页（Apple 的开发者也确认过），所以系统语音只作为兜底。
- DeepSeek TTS 按字符计费，当前价格见 [DeepSeek 官方文档](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)；短句实际花费很低。

## 在 iPhone 上安装

1. 用 iPhone 的 **Safari** 打开部署好的 HTTPS 链接。
2. 点底部 **分享** → **添加到主屏幕**。
3. 以后从主屏幕图标打开，就是全屏 App 的样子。

> 必须是 HTTPS（或电脑上的 localhost）。iOS 只在安全上下文里允许使用麦克风、摄像头和 Service Worker。
> 语音识别依赖 Siri：需要先在 iPhone「设置 → Siri 与搜索」打开 Siri，并在首次使用时允许麦克风。若语音识别不可用，用页面里的「改用键盘输入」即可。

## 部署（任选一种）

整个 `japan-translator/` 文件夹就是网站，直接上传即可：

- **Netlify Drop**：打开 <https://app.netlify.com/drop>，把文件夹拖进去（通常需要先登录），得到 `https://xxx.netlify.app` 地址。
- **Cloudflare Pages**：Create project → Direct Upload → 上传该文件夹。
- **GitHub Pages**：新建仓库并上传这些文件，仓库 Settings → Pages → Deploy from a branch → `main` / `(root)`，随后访问 `https://<用户名>.github.io/<仓库名>/`。
- **本机预览（电脑）**：
  ```bash
  cd japan-translator
  python3 -m http.server 8000
  # 打开 http://localhost:8000
  ```
  电脑上的 `localhost` 已足够测试翻译和 OCR；iPhone 通过局域网 HTTP 访问时不能用麦克风/摄像头/Service Worker，需要 HTTPS。

## 设置与数据

- 右上角版本按钮切换标准版 / 红色版 / 粉色版；齿轮里可以选翻译引擎（标准版）、填 DeepSeek Key、开关自动朗读、选朗读引擎（DeepSeek 语音 / 系统语音）、选 DeepSeek 音色、系统音色、调语速和试听。
- 设置保存在浏览器 `localStorage`，不经过任何服务器。
- 不保存历史记录：刷新后对话和译文清空。
- 照片只在本机识别；文字内容会发送给所选翻译服务（Google / MyMemory 或你自行配置的 DeepSeek）。这个应用本身没有后端。

## 已知限制

- Google 用的是网页端接口 `clients5.google.com`（免费、无需 Key，但不是官方开放 API），长期可能失效；代码已用 MyMemory 自动兜底，也可改用 DeepSeek。
- MyMemory 匿名调用有每日额度、质量一般，只作为备用。
- OCR 对竖排、手写体、花体菜单的识别率有限；识别后可在文本框里改字再翻译。图片最长边会缩到 2400px 再识别。首次 OCR 需联网下载引擎和识别模型（约 4MB，模型会缓存在本机）。
- 语音识别在 iOS 上依赖 Safari 的 `webkitSpeechRecognition`（需要 Siri）；在独立 PWA 模式下的表现可能因 iOS 版本而异，所以提供了键盘输入兜底。语音也在部分设备上需要一次点击才能开始朗读。
- 日语翻译由免费接口逐块完成，长文可能丢失一点上下文；菜单等短句效果最好。
- 红色版只有 DeepSeek 一种引擎，没有 Key 时不能翻译；其混混语气由提示词约束，偶尔可能不够狠或跑偏，重试一次即可。
- 红色版/粉色版提示词里已加入「保持主语和句类型」的硬性规则和反例（如「我是中国人」不能翻成「お前、中国人かよ」）；同时调高了这两个版本的温度，减少每句都一个模板的公式感。
- 粉色版同样只有 DeepSeek 一种引擎；撒娇语气由提示词约束，偶尔可能不够嗲或语气跑偏，重试一次即可。

## 文件结构

```
japan-translator/
├── index.html              # 单页结构：文字 / 对话 / 拍照 三个视图 + 设置面板
├── styles.css              # 移动端优先的基础样式（标准版）
├── red.css                 # 红色版主题覆盖（html[data-theme="red"]）
├── pink.css                # 粉色版主题覆盖（html[data-theme="pink"]）
├── app.js                  # 翻译、语音、OCR、设置、版本切换等全部逻辑
├── sw.js                   # Service Worker：缓存应用外壳
├── manifest.json           # PWA 清单
├── icons/                  # 主屏幕图标
└── README.md
```

## 更新与维护

- 改完 `index.html` / `styles.css` / `red.css` / `pink.css` / `app.js` 后，把 `sw.js` 里的 `CACHE = 'japan-translator-v7'` 改成 `v8`、`v9`……，否则已安装的设备会继续使用旧缓存。
- Tesseract.js 版本在 `app.js` 顶部的 `TESS_VERSION` 中固定为 `7.0.0`；升级时同时检查 `workerPath` 与 `createWorker` 调用。
- Service Worker 只缓存同源资源；翻译接口和 CDN 资源不会被它接管。

## 依赖与致谢

- [Tesseract.js](https://github.com/naptha/tesseract.js) 7.0.0（Apache-2.0）：按需从 jsDelivr / unpkg 加载，用于本机文字识别。
- Google Translate 网页接口、[MyMemory Translation API](https://mymemory.translated.net/)：免费翻译引擎。
- [DeepSeek](https://www.deepseek.com/)：可选 / 红色版强制使用的高质量翻译引擎（`deepseek-v4-pro`，非思考模式）。
