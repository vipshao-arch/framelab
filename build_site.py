"""Build a self-contained GitHub Pages website; Python local mode stays unchanged."""
import json
import shutil
from pathlib import Path

from app import FORMATS

ROOT = Path(__file__).resolve().parent
OUT = ROOT / '_site'
OUT.mkdir(exist_ok=True)
(OUT / 'vendor').mkdir(exist_ok=True)
for name in ('style.css', 'app.js'):
    shutil.copyfile(ROOT / name, OUT / name)
shutil.copyfile(ROOT / 'web' / 'browser-api.js', OUT / 'browser-api.js')
html = (ROOT / 'index.html').read_text(encoding='utf-8')
html = html.replace('href="/style.css"', 'href="./style.css"')
html = html.replace('<script src="/app.js" defer></script>',
    '<script src="./vendor/ffmpeg.js" defer></script>\n'
    '<script src="./browser-api.js" defer></script>\n'
    '<script src="./app.js" defer></script>')
html = html.replace('本地工作台', '浏览器转码网站')
html = html.replace('最大 1 GB', '最大 128 MB')
html = html.replace('每次可对比 1–8 个方案。', '视频在当前浏览器处理，无需安装。首次下载约 31 MB 引擎；建议先用短视频。每次可对比 1–8 个方案。')
html = html.replace('本机支持', '网页引擎支持')
html = html.replace('检测本机编码器…', '加载浏览器转码引擎…')
html = html.replace('FRAME<span class="accent">LAB</span> / LOCAL EDITION', 'FRAME<span class="accent">LAB</span> / WEB EDITION')
html = html.replace('视频与结果仅在此电脑处理', '视频仅在当前浏览器处理 · 刷新页面会清空结果')
(OUT / 'index.html').write_text(html, encoding='utf-8')
(OUT / 'formats.json').write_text(json.dumps(FORMATS, ensure_ascii=False), encoding='utf-8')
(OUT / '.nojekyll').touch()
for package, names in [('ffmpeg', ('ffmpeg.js', '814.ffmpeg.js')), ('core', ('ffmpeg-core.js', 'ffmpeg-core.wasm'))]:
    source = ROOT / 'node_modules' / '@ffmpeg' / package / 'dist' / 'umd'
    for name in names:
        shutil.copyfile(source / name, OUT / 'vendor' / name)
notices = ['# Third-party software\n\nThis website distributes ffmpeg.wasm and its FFmpeg core.\n']
for package in ('ffmpeg', 'core'):
    directory = ROOT / 'node_modules' / '@ffmpeg' / package
    for name in ('LICENSE', 'LICENSE.md', 'LICENSE.txt'):
        path = directory / name
        if path.exists():
            notices.append(f'\n## @ffmpeg/{package}\n\n{path.read_text(encoding="utf-8")}\n')
            break
notices.append('\nFFmpeg core source and build scripts: https://github.com/ffmpegwasm/ffmpeg.wasm/tree/core-v0.12.10\n')
(OUT / 'THIRD-PARTY-NOTICES.txt').write_text(''.join(notices), encoding='utf-8')
print(f'Built {OUT} ({sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file()) / 1024**2:.1f} MB)')
