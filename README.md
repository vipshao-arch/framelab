# FrameLab · 视频压缩对比

FrameLab 将同一个视频编码成多个版本。原片和每个输出各自预览，并显示文件体积、码率和耗时。提供浏览器网站和 Python 本地工具两种运行方式。

## 在线使用

打开 **[FrameLab 转码网站](https://vipshao-arch.github.io/framelab/)**，选择视频和转码参数即可使用，无需安装 Python 或 FFmpeg。

- 网站通过浏览器内的 FFmpeg WebAssembly 引擎处理视频，视频内容不上传到服务器。
- 首次打开需要下载约 31 MB 引擎。建议使用新版 Chrome 或 Edge，先尝试短视频；浏览器版单个文件最大 128 MB。
- 网页会检测引擎中的编码器并禁用不支持的方式。当前官方浏览器引擎不包含 `libaom-av1`，AV1 可使用 Python 本地版；以页面检测结果为准。
- 转码期间请保持页面打开；刷新或关闭页面会清空结果，完成后及时下载。浏览器版速度取决于设备，单个方案最长处理十分钟。
- 同步预览、参数说明、体积对比与逐项下载均可在网页使用。浏览器不支持直接播放的文件，可在转码完成后查看静帧。

## 获取

从 [GitHub Releases](https://github.com/vipshao-arch/framelab/releases/latest) 下载 `FrameLab.zip`，解压后进入 `video-lab` 目录。也可以直接克隆源码：

```powershell
git clone https://github.com/vipshao-arch/framelab.git
cd framelab
python app.py
```

Python 本地版运行后打开 <http://127.0.0.1:18765/>，需要本机 Python 和 FFmpeg。

## Windows 启动

- 需要 Python 3.10+、`ffmpeg`、`ffprobe`，均应在 `PATH` 中。建议使用完整 FFmpeg 构建；界面会检测编码器并标出缺项，缺少某种编码器不影响其他方式。
- 解压 ZIP，双击 `Start-FrameLab.cmd`，然后打开 <http://127.0.0.1:18765/>。保持启动窗口运行，按 `Ctrl+C` 停止。也可在 PowerShell 运行 `& python .\app.py`；端口占用时可用 `& python .\app.py --port 18766` 并打开对应网址。
- 服务只监听 `127.0.0.1`，同一台电脑可访问，不开放至公网或局域网。没有任何第三方网络请求。

## 使用

1. 拖入或选择本机视频（最大 1 GB），也可以点“试用示例视频”。
2. 使用常用编码、质量梯度、色度采样、传统格式、剪辑 / 无损预设，也可自定义最多 8 项。每项显示该编码实际支持的参数、范围和数值方向；下方“转码格式与参数说明”列出全部十种方式及本机支持情况。
3. 点击“开始转码”。结果逐个生成，可以并排同步播放并调整时间轴；左右按钮按源视频平均帧率步进。将指针移到画面上可比较同一位置，点击锁定，放大倍率可切换。浏览器不能解码的版本（例如部分 H.265 或 4:4:4 文件）仍可在暂停时通过时间轴查看由本机 FFmpeg 解码的静帧。
4. 结果表显示文件体积、平均总码率、相对原片的体积变化及耗时，并可下载每个版本。正百分比表示体积变大。空间不足请先下载再清理，清理不会影响原始文件。

## 本地数据与限制

- 默认将本次素材副本与输出写入项目目录下的 `.framelab-data`，也可以通过 `--data <本地目录>` 自定义。转换完成后点“清理本次文件”可清除该任务的副本与输出。服务重启不恢复网页任务；如有遗留数据，可在停止服务后手动清理该目录。
- 用途是 SDR 常规视频的压缩对比；ProRes 422 档位输出 10-bit，4444 档位解码为 12-bit（编码输入为 10-bit），其余方式输出 8-bit。不承诺 HDR 映射、透明通道、字幕、多音轨和元数据保留。提高位深不会恢复源片细节；FFV1 对转换到所选 8-bit 像素格式后的画面无损，不保证与源片像素完全一致。
- 保留音轨时仅转码第一条音轨，统一 48 kHz 双声道：MP4 用 AAC 128 kbps，WebM 用 Opus 128 kbps，OGV 用 Vorbis 128 kbps，MPG 用 MP2 128 kbps；AVI、MOV、MKV 用 PCM 16-bit，不设压缩码率。对比播放静音；取消保留音轨时输出无音频。
- 默认保留画面尺寸；奇数尺寸输入的 4:2:0 版本可能填充一行或一列，4:2:2 版本可能填充一列。MPEG-2 帧率匹配到最接近的 23.976 / 24 / 25 / 29.97 / 30 / 50 / 59.94 / 60 fps，不生成 DVD 规范文件。播放器同步是近似同步，可暂停检查细节；变帧率素材的步进是近似值。
- HEVC、AV1 或多个高分辨率方案可能耗时较长。图片静帧与视频播放也可能因为浏览器与 FFmpeg 色彩转换差异略有不同。

## 转码方式与参数范围

下表是本工具开放的范围，并非 FFmpeg 所有选项。数值均为整数，不同编码器的质量值不能直接比较。

| 方式 | 输出容器 / 编码器 | 质量控制 | 色度采样 | 速度控制 |
| --- | --- | --- | --- | --- |
| H.264 / AVC | MP4 / libx264 | CRF 0–51，默认 18，越低质量越高；0 为编码器无损模式 | 4:2:0、4:2:2、4:4:4 | ultrafast、superfast、veryfast、faster、fast、medium、slow、slower、veryslow；默认 medium |
| H.265 / HEVC | MP4 / libx265 | CRF 0–51，默认 23，越低质量越高；CRF 0 不等于启用 x265 无损 | 4:2:0、4:2:2、4:4:4 | 与 H.264 相同；默认 fast |
| VP9 | WebM / libvpx-vp9 | CRF 0–63，默认 32，越低质量越高 | 4:2:0、4:2:2、4:4:4 | good 模式，CPU-used 0–5，默认 4 |
| AV1 | WebM / libaom-av1 | CRF 0–63，默认 28，越低质量越高 | 4:2:0、4:2:2、4:4:4 | good 模式，CPU-used 0–8，默认 6 |
| VP8 | WebM / libvpx | CQ / CRF 0–63，默认 10，越低质量越高；同时设置目标码率 | 仅 4:2:0 | good 模式，CPU-used 0–16，默认 4 |
| MPEG-4 Part 2 | AVI / mpeg4 | Qscale 1–31，默认 4，越低质量越高 | 仅 4:2:0 | 不提供可调速度预设 |
| MPEG-2 | MPG / mpeg2video | Qscale 1–31，默认 4，越低质量越高 | 4:2:0、4:2:2 | 不提供可调速度预设 |
| Theora | OGV / libtheora | Qscale 0–10，默认 7，**越高质量越高** | 4:2:0、4:2:2、4:4:4 | 不提供可调速度预设 |
| Apple ProRes | MOV / prores_ks | 档位 0 Proxy、1 LT、2 Standard、3 HQ、4 4444、5 4444 XQ；默认 2 | 档位 0–3 固定 4:2:2 / 10-bit，4–5 固定 4:4:4 / 解码 12-bit（编码输入 10-bit） | 不提供可调速度预设 |
| FFV1 无损 | MKV / ffv1 | 固定 v3 无损，无 CRF / 质量 / 目标码率参数 | 4:2:0、4:2:2、4:4:4 | 不提供可调速度预设 |

除 ProRes、FFV1 外均可切换为“目标码率（单遍）”：视频码率 100–100000 kbps，默认 2000 kbps，此时不应用质量参数。VP8 的质量模式也使用此目标码率。目标是平均视频码率，实际会波动，不保证输出文件大小，也不包含音频和容器开销。VP9 / AV1 的质量模式使用 `-b:v 0`；目标码率模式不传 CRF。速度数字越大通常越快；x264 / x265 的预设从 ultrafast 到 veryslow 逐渐变慢，较慢通常压缩更充分。

结果中的方案名称同时列出控制方式、质量 / 码率、速度和采样，确保只有速度不同的方案也能区分；文件名包含方案序号，避免输出覆盖。接口与界面使用同一份后端参数目录，服务端会拒绝越界值、不支持的采样、ProRes 档位不匹配和完全重复的方案。

FFmpeg 编码器的完整选项可在本机运行 `ffmpeg -h encoder=<编码器名>` 查看，或参阅 [FFmpeg 官方编码器文档](https://ffmpeg.org/ffmpeg-codecs.html)。本工具不开放硬件编码、分辨率缩放、两遍编码、HDR 和任意命令行参数。

## 验证

运行 `python -B -m unittest -v test_formats`，用短测试片验证本机可用编码器的默认参数、目标码率、质量 / 速度边界与采样组合。检查实际编码、位深、48 kHz 双声道音轨、下载和 PNG 静帧接口；FFV1 额外比较转换后像素是否一致。另运行 `node --check app.js` 检查前端语法。

## 网站构建与部署

```powershell
npm ci --ignore-scripts
npm run build
python -m http.server 18767 --directory _site
```

在浏览器打开 <http://127.0.0.1:18767/> 预览网页版；运行 `npm run check:web` 验证示例转码、预览与下载流程。验证脚本使用 Playwright Chromium。

推送到 GitHub 的 `main` 后，`.github/workflows/pages.yml` 自动构建 `_site` 并部署到 GitHub Pages。网站内的引擎和脚本从同一网站加载，无需第三方 CDN；构建阶段从 npm 获取固定版本依赖。格式说明从 Python 的同一份参数目录生成。第三方软件许可随网站提供在 `THIRD-PARTY-NOTICES.txt`，引擎来源为 [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm)。
