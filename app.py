import argparse
import concurrent.futures
import http.server
import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
MAX_UPLOAD = 1024 ** 3
MAX_JOBS = 12
X26_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow']
BITRATE = {'label': '目标视频码率', 'min': 100, 'max': 100000, 'default': 2000,
           'hint': '单位 kbps；单遍平均目标，实际码率会波动，不保证文件大小。'}


def format_spec(label, ext, encoder, kind, minimum, maximum, default, pix, description,
                quality_hint, speed=None, audio='aac', bitrate=True, preview='浏览器播放取决于系统；不支持时可查看静帧。'):
    quality = {'label': kind, 'min': minimum, 'max': maximum, 'default': default, 'hint': quality_hint}
    if kind == 'ProRes 档位':
        quality['choices'] = [{'value': i, 'label': name} for i, name in enumerate(
            ['Proxy', 'LT', '422 Standard', '422 HQ', '4444', '4444 XQ'])]
    return {'label': label, 'ext': ext, 'encoder': encoder, 'quality': quality, 'pix': pix,
            'description': description, 'speed': speed, 'audioEncoder': audio,
            'bitrate': BITRATE if bitrate else None, 'preview': preview}


FORMATS = {
    'h264': format_spec('H.264 / AVC', 'mp4', 'libx264', 'CRF', 0, 51, 18, ['420', '422', '444'],
        '通用分发与兼容性对比，通常是最容易播放的版本。', '越小质量越高、通常体积越大；0 为编码器无损模式。',
        {'label': '速度预设', 'choices': X26_PRESETS, 'default': 'medium', 'hint': '从 ultrafast 到 veryslow 逐渐变慢；较慢通常压缩更充分。'},
        preview='MP4 + 4:2:0 的浏览器兼容性通常最好；4:2:2 / 4:4:4 可能只能查看静帧。'),
    'h265': format_spec('H.265 / HEVC', 'mp4', 'libx265', 'CRF', 0, 51, 23, ['420', '422', '444'],
        '高压缩率分发，适合比较体积与编码耗时。', '越小质量越高；CRF 0 不等于开启 x265 无损模式。',
        {'label': '速度预设', 'choices': X26_PRESETS, 'default': 'fast', 'hint': '从 ultrafast 到 veryslow 逐渐变慢；较慢通常压缩更充分。'}),
    'vp9': format_spec('VP9', 'webm', 'libvpx-vp9', 'CRF', 0, 63, 32, ['420', '422', '444'],
        'WebM 网页视频，适合与 H.264 比较压缩效率。', '越小质量越高；质量模式使用无目标码率的恒定质量。',
        {'label': 'CPU-used', 'min': 0, 'max': 5, 'default': 4, 'hint': '本工具固定 good 模式，开放 0–5；越大越快，压缩效率通常降低。'}, audio='libopus'),
    'av1': format_spec('AV1', 'webm', 'libaom-av1', 'CRF', 0, 63, 28, ['420', '422', '444'],
        '新一代网页视频，压缩效率高，软件编码可能较慢。', '越小质量越高；质量模式使用无目标码率的恒定质量。',
        {'label': 'CPU-used', 'min': 0, 'max': 8, 'default': 6, 'hint': '0–8，越大越快，压缩效率通常降低；固定 good 模式。'}, audio='libopus'),
    'vp8': format_spec('VP8', 'webm', 'libvpx', 'CQ / CRF', 0, 63, 10, ['420'],
        '较早的 WebM 编码，适合比较网页视频的不同代际。', '越小质量越高；VP8 为受码率约束的质量模式，同时设置目标码率。',
        {'label': 'CPU-used', 'min': 0, 'max': 16, 'default': 4, 'hint': '本工具开放 0–16，越大越快；固定 good 模式。'}, audio='libopus'),
    'mpeg4': format_spec('MPEG-4 Part 2', 'avi', 'mpeg4', 'Qscale', 1, 31, 4, ['420'],
        '传统 AVI 视频，适合旧工作流与编码效率对比。', '1–31，越小质量越高；这是量化参数，不是 CRF。', audio='pcm_s16le'),
    'mpeg2': format_spec('MPEG-2', 'mpg', 'mpeg2video', 'Qscale', 1, 31, 4, ['420', '422'],
        '传统 MPEG 节目流，适合旧设备和传统编码对比；不生成 DVD 规范文件。',
        '1–31，越小质量越高；帧率会匹配到最接近的 MPEG-2 标准帧率。', audio='mp2'),
    'theora': format_spec('Theora', 'ogv', 'libtheora', 'Qscale', 0, 10, 7, ['420', '422', '444'],
        'Ogg 开放视频格式，适合与 WebM 比较；浏览器支持有限。', '0–10，越大质量越高；方向与 CRF、MPEG Qscale 相反。', audio='libvorbis'),
    'prores': format_spec('Apple ProRes', 'mov', 'prores_ks', 'ProRes 档位', 0, 5, 2, ['422', '444'],
        '剪辑中间格式，422 档位输出 10-bit；4444 档位解码为 12-bit（编码输入为 10-bit）。通常体积较大，提高位深不会恢复源片细节。',
        '0 Proxy / 1 LT / 2 Standard / 3 HQ 使用 4:2:2；4 4444 / 5 4444 XQ 使用 4:4:4，不保留透明通道。',
        audio='pcm_s16le', bitrate=False),
    'ffv1': format_spec('FFV1 无损', 'mkv', 'ffv1', '无损', 0, 0, 0, ['420', '422', '444'],
        '无损归档参照，固定 FFV1 v3，输出 8-bit；文件可能比原片更大。',
        '没有 CRF、质量档位或目标码率；无损指对转换到所选 8-bit 像素格式后的画面无损，不保证源像素完全一致。',
        audio='pcm_s16le', bitrate=False),
}
INPUT = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm,avi,mpeg,mpegts,flv,asf,ogg,mxf']
MIMES = {'mp4':'video/mp4','m4v':'video/mp4','mov':'video/quicktime','webm':'video/webm','ogv':'video/ogg','mkv':'video/x-matroska','avi':'video/x-msvideo','mpg':'video/mpeg','m4a':'audio/mp4'}
STATIC = {'/': ('index.html','text/html; charset=utf-8'), '/style.css': ('style.css','text/css; charset=utf-8'), '/app.js': ('app.js','text/javascript; charset=utf-8')}
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def number(value, default=0):
    try:
        n = float(value)
        return n if math.isfinite(n) else default
    except (ValueError, TypeError):
        return default


def ff_run(args, timeout=30):
    return subprocess.run(args, capture_output=True, timeout=timeout, creationflags=NO_WINDOW)


def inspect(path):
    r = ff_run(['ffprobe', '-v', 'error', *INPUT, '-show_streams', '-show_format', '-of', 'json', str(path)])
    if r.returncode:
        raise ValueError('无法读取该文件，请选择本地视频文件（如 MP4、MOV、WebM 或 MKV）。')
    data = json.loads(r.stdout)
    video = next((v for v in data.get('streams', []) if v['codec_type'] == 'video' and not v.get('disposition', {}).get('attached_pic')), None)
    if not video:
        raise ValueError('该文件没有可转码的视频轨。')
    fmt = data.get('format', {})
    w, h = int(video.get('width', 0)), int(video.get('height', 0))
    if not w or not h:
        raise ValueError('无法读取视频分辨率。')
    rotation = next((number(x['rotation']) for x in video.get('side_data_list', []) if 'rotation' in x), 0)
    sar = video.get('sample_aspect_ratio', '1:1').split(':')
    aspect = w / h
    if len(sar) == 2 and number(sar[0]) > 0 and number(sar[1]) > 0:
        aspect *= number(sar[0]) / number(sar[1])
    if round(abs(rotation)) % 180 == 90:
        w, h, aspect = h, w, 1 / aspect
    rate = video.get('avg_frame_rate', '0/1').split('/')
    fps = number(rate[0]) / (number(rate[-1]) or 1) if len(rate) == 2 else number(rate[0])
    duration = number(video.get('duration')) or number(fmt.get('duration'))
    return {'width': w, 'height': h, 'aspect': aspect, 'fps': round(fps, 3), 'duration': duration,
            'codec': video.get('codec_name', 'video'), 'pixFmt': video.get('pix_fmt', ''),
            'color': video.get('color_transfer', ''), 'size': path.stat().st_size}


def validate(raw, encoders):
    if not isinstance(raw, dict) or not isinstance(raw.get('variants'), list) or not 1 <= len(raw['variants']) <= 8:
        raise ValueError('请选择 1 到 8 个编码方案。')
    rows, seen = [], set()
    for v in raw['variants']:
        if not isinstance(v, dict) or not isinstance(v.get('codec'), str) or v['codec'] not in FORMATS:
            raise ValueError('存在不支持的编码方案。')
        codec = v['codec']
        spec = FORMATS[codec]
        if codec not in encoders:
            raise ValueError(f'本机 FFmpeg 缺少 {spec["encoder"]}。')
        mode = v.get('mode', 'quality')
        if mode not in ('quality', 'bitrate') or (mode == 'bitrate' and not spec['bitrate']):
            raise ValueError(f'{spec["label"]} 不支持该控制方式。')
        quality_spec = spec['quality']
        quality = v.get('quality', v.get('crf', quality_spec['default']))
        if mode == 'quality' and (type(quality) is not int or not quality_spec['min'] <= quality <= quality_spec['max']):
            raise ValueError(f'{spec["label"]} 的 {quality_spec["label"]} 必须为 {quality_spec["min"]}–{quality_spec["max"]} 的整数。')
        if mode == 'bitrate':
            quality = quality_spec['default']
        pix = v.get('pix', spec['pix'][0])
        if pix not in spec['pix']:
            raise ValueError(f'{spec["label"]} 仅支持采样：{", ".join(spec["pix"])}。')
        if codec == 'prores' and pix != ('444' if quality >= 4 else '422'):
            raise ValueError('ProRes 档位 0–3 必须使用 4:2:2，档位 4–5 必须使用 4:4:4。')
        bitrate = v.get('bitrate', BITRATE['default'])
        if mode == 'bitrate' or codec == 'vp8':
            if type(bitrate) is not int or not BITRATE['min'] <= bitrate <= BITRATE['max']:
                raise ValueError('目标视频码率必须为 100–100000 kbps 的整数。')
        else:
            bitrate = None
        speed_spec = spec['speed']
        speed = v.get('speed', speed_spec['default'] if speed_spec else None)
        if speed_spec:
            if 'choices' in speed_spec:
                valid_speed = speed in speed_spec['choices']
            else:
                valid_speed = type(speed) is int and speed_spec['min'] <= speed <= speed_spec['max']
            if not valid_speed:
                raise ValueError(f'{spec["label"]} 的 {speed_spec["label"]} 超出支持范围。')
        else:
            speed = None
        row = {'codec': codec, 'mode': mode, 'quality': quality, 'pix': pix, 'speed': speed, 'bitrate': bitrate}
        signature = tuple(row.values())
        if signature in seen:
            raise ValueError('有完全相同的方案，请调整编码、质量、码率、速度或采样。')
        seen.add(signature)
        rows.append(row)
    return rows, raw.get('audio', True) is True


def video_options(row):
    codec, mode = row['codec'], row['mode']
    spec = FORMATS[codec]
    pix = f'yuv{row["pix"]}p' + ('10le' if codec == 'prores' else '')
    args = ['-c:v', spec['encoder'], '-threads', '4', '-pix_fmt', pix]
    if mode == 'bitrate':
        args += ['-b:v', f'{row["bitrate"]}k']
    elif codec in ('h264', 'h265', 'vp8', 'vp9', 'av1'):
        args += ['-crf', str(row['quality'])]
        if codec in ('vp9', 'av1'):
            args += ['-b:v', '0']
        elif codec == 'vp8':
            args += ['-b:v', f'{row["bitrate"]}k']
    elif codec in ('mpeg4', 'mpeg2', 'theora'):
        args += ['-q:v', str(row['quality'])]
    elif codec == 'prores':
        args += ['-profile:v', str(row['quality']), '-alpha_bits', '0']
    elif codec == 'ffv1':
        args += ['-level', '3', '-coder', '1', '-context', '1', '-slicecrc', '1']
    if codec in ('h264', 'h265'):
        args += ['-preset', row['speed']]
    elif codec in ('vp8', 'vp9', 'av1'):
        args += ['-cpu-used', str(row['speed'])]
        args += ['-usage', 'good'] if codec == 'av1' else ['-deadline', 'good']
        if codec in ('vp9', 'av1'):
            args += ['-row-mt', '1']
    if codec == 'h265':
        args += ['-tag:v', 'hvc1', '-x265-params', 'log-level=error:pools=4']
    return args


class Lab:
    def __init__(self, directory):
        self.directory = directory
        directory.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.frames = threading.BoundedSemaphore(2)
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        self.jobs = {}
        r = ff_run(['ffmpeg', '-hide_banner', '-encoders'])
        available = set(re.findall(rb'^\s*\S{6}\s+(\S+)', r.stdout, re.M))
        self.encoders = [k for k, c in FORMATS.items() if c['encoder'].encode() in available]
        self.ffprobe_ready = ff_run(['ffprobe', '-version']).returncode == 0
        self.audio_encoders = available

    def allocate(self, name, variants, audio):
        with self.lock:
            if len(self.jobs) >= MAX_JOBS:
                raise ValueError('本次服务已达到任务数量上限，请先清理旧任务。')
            key = uuid.uuid4().hex
            directory = self.directory / key
            directory.mkdir()
            rows = []
            for index, variant in enumerate(variants, 1):
                codec = variant['codec']
                spec = FORMATS[codec]
                ext = spec['ext']
                control = f'{variant["bitrate"]}kbps' if variant['mode'] == 'bitrate' else f'q{variant["quality"]}'
                part = f'v{index}-{codec}-{control}-{variant["pix"]}'
                rows.append({**variant, 'id': f'v{index}', 'label': spec['label'], 'ext': ext,
                             'qualityLabel': spec['quality']['label'], 'encoder': spec['encoder'], 'status': 'queued', 'progress': 0,
                             'file': f'{part}.{ext}', 'name': f'{Path(name).stem[:120]}-{part}.{ext}'})
            job = {'id': key, 'name': name, 'state': 'uploading', 'source': None, 'variants': rows, 'audio': audio,
                   'directory': directory, 'path': directory / 'input.media', 'error': None}
            self.jobs[key] = job
            return job

    def discard(self, job):
        with self.lock:
            shutil.rmtree(job['directory'])
            self.jobs.pop(job['id'], None)

    def change(self, obj, **kw):
        with self.lock:
            obj.update(kw)

    def snapshot(self, job):
        with self.lock:
            data = {k: job[k] for k in ('id', 'name', 'state', 'source', 'variants', 'error', 'audio')}
            return json.dumps(data, ensure_ascii=False).encode()

    def work(self, job, demo):
        source = job['path']
        try:
            self.change(job, state='probing')
            if demo:
                args = ['ffmpeg','-hide_banner','-loglevel','error','-nostdin','-y','-f','lavfi','-i',
                        'testsrc2=s=960x540:r=30:d=6','-vf','noise=alls=8:allf=t+u',
                        '-c:v','libx264','-preset','veryfast','-crf','12','-pix_fmt','yuv420p','-movflags','+faststart','-f','mp4',str(source)]
                if ff_run(args, 90).returncode:
                    raise ValueError('无法生成示例，请检查本机 H.264 编码器。')
            info = inspect(source)
            self.change(job, state='running', source=info)
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            self.change(job, state='failed', error=str(error) if isinstance(error, ValueError) else '无法读取输入视频或调用 FFmpeg。')
            return
        for row in job['variants']:
            self.encode(job, row)
        self.change(job, state='done')

    def encode(self, job, row):
        self.change(row, status='running')
        started = time.monotonic()
        spec = FORMATS[row['codec']]
        ext = spec['ext']
        audio = ['-an']
        if job['audio']:
            audio_codec = spec['audioEncoder']
            audio = ['-map','0:a:0?','-c:a',audio_codec,'-ac','2','-ar','48000']
            if audio_codec != 'pcm_s16le':
                audio += ['-b:a','128k']
        args = ['ffmpeg','-hide_banner','-nostdin','-y','-loglevel','error','-progress','pipe:1','-nostats',
                '-filter_threads','4','-threads','4',*INPUT,'-i',str(job['path']),'-map','0:V:0',*audio,
                '-map_metadata','-1','-map_chapters','-1']
        filters = []
        if row['pix'] in ('420', '422'):
            filters.append('pad=ceil(iw/2)*2:ceil(ih/2)*2' if row['pix'] == '420' else 'pad=ceil(iw/2)*2:ih')
        if row['codec'] == 'mpeg2':
            rates = [24000/1001, 24, 25, 30000/1001, 30, 50, 60000/1001, 60]
            fps = job['source']['fps'] or 30
            rate = min(rates, key=lambda r: abs(r-fps))
            filters.append(f'fps={rate:.8f}')
        if filters:
            args += ['-vf', ','.join(filters)]
        args += video_options(row)
        if ext in ('mp4', 'mov'):
            args += ['-movflags','+faststart']
        dest = job['directory'] / row['file']
        args += [str(dest)]
        log = dest.with_suffix('.log')
        try:
            with log.open('wb') as err, subprocess.Popen(args, stdout=subprocess.PIPE, stderr=err,
                                                         creationflags=NO_WINDOW) as p:
                timed_out = threading.Event()
                def kill():
                    timed_out.set()
                    p.kill()
                timer = threading.Timer(7200, kill)
                timer.daemon = True
                timer.start()
                try:
                    for line in p.stdout:
                        if line.startswith(b'out_time_us=') and job['source']['duration']:
                            percent = int(number(line[12:]) / 1e4 / job['source']['duration'])
                            self.change(row, progress=max(row['progress'], min(99, percent)))
                    code = p.wait()
                finally:
                    timer.cancel()
            if code or not dest.is_file() or not dest.stat().st_size:
                with log.open('rb') as handle:
                    handle.seek(max(0, log.stat().st_size - 1400))
                    details = handle.read().decode(errors='replace').replace(str(job['directory']), '[任务目录]').strip()
                raise ValueError('转码超过两小时，已停止。' if timed_out.is_set() else (details or 'FFmpeg 未生成可用的视频文件。'))
            info = inspect(dest)
            self.change(row, status='done', progress=100, seconds=round(time.monotonic()-started, 2), info=info)
        except (ValueError, OSError, subprocess.SubprocessError) as error:
            self.change(row, status='failed', error=str(error) if isinstance(error, ValueError) else '无法生成或读取该输出文件。')
        finally:
            log.unlink(missing_ok=True)


class Handler(http.server.BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(40)

    def log_message(self, *_):
        pass

    def headers_for(self, status, mime, length, extra=None):
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(length))
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Cache-Control','no-store')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def reply(self, status, body, mime='application/json; charset=utf-8'):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.headers_for(status, mime, len(data))
        if self.command != 'HEAD':
            self.wfile.write(data)

    def fail(self, status, message):
        self.reply(status, {'error': message})

    def permitted(self, change=False):
        host = self.headers.get('Host')
        p = self.server.server_port
        if host not in (f'127.0.0.1:{p}', f'localhost:{p}') or (change and (self.headers.get('X-Video-Lab') != '1' or self.headers.get('Origin') not in (None, f'http://{host}'))):
            self.fail(403, '仅允许本机网站访问。')
            return False
        return True

    @property
    def lab(self):
        return self.server.lab

    def read_body(self, limit):
        length = self.headers.get('Content-Length', '')
        if not re.fullmatch(r'[0-9]{1,12}', length) or not 0 < int(length) <= limit:
            raise ValueError('请求内容为空或超过大小限制。')
        return int(length)

    def do_POST(self):
        if not self.permitted(True):
            return
        path = urlsplit(self.path).path
        if path not in ('/api/jobs', '/api/demo'):
            return self.fail(404, '找不到接口。')
        job = None
        try:
            demo = path == '/api/demo'
            length = self.read_body(8192 if demo else MAX_UPLOAD)
            config = self.rfile.read(length) if demo else unquote(self.headers.get('X-Lab-Config',''))
            variants, audio = validate(json.loads(config), self.lab.encoders)
            name = '示例-动态色块.mp4' if demo else unquote(self.headers.get('X-File-Name','video.mp4'))
            name = re.sub(r'[\\/\x00-\x1f\x7f]', '_', name)[:180].strip() or 'video.mp4'
            job = self.lab.allocate(name, variants, audio)
            if not demo:
                with job['path'].open('wb') as out:
                    while length:
                        block = self.rfile.read(min(1024 * 1024, length))
                        if not block:
                            raise ValueError('文件未接收完整，请重试。')
                        out.write(block)
                        length -= len(block)
            self.lab.change(job, state='queued')
            self.lab.pool.submit(self.lab.work, job, demo)
        except (ValueError, OSError) as error:
            if job:
                self.lab.discard(job)
            return self.fail(400 if isinstance(error, ValueError) else 500,
                             ('编码方案无效。' if isinstance(error, json.JSONDecodeError) else str(error)) if isinstance(error, ValueError) else '无法接收文件，请检查磁盘空间或重试。')
        self.reply(202, {'id': job['id']})

    def do_DELETE(self):
        if not self.permitted(True):
            return
        match = re.fullmatch(r'/api/jobs/([a-f0-9]{32})', self.path)
        job = self.lab.jobs.get(match[1]) if match else None
        if not job:
            return self.fail(404, '任务不存在。')
        if job['state'] not in ('done', 'failed'):
            return self.fail(409, '任务处理完毕后才能清理。')
        try:
            self.lab.discard(job)
        except OSError:
            return self.fail(409, '文件仍在使用中，请稍后重试。')
        self.reply(200, {'cleared': True})

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        try:
            self.serve()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass

    def serve(self):
        if not self.permitted():
            return
        url = urlsplit(self.path)
        path = url.path
        if path in STATIC:
            file, mime = STATIC[path]
            return self.reply(200, (ROOT / file).read_bytes(), mime)
        if path == '/api/status':
            formats = {k: {**v, 'available': k in self.lab.encoders} for k, v in FORMATS.items()}
            return self.reply(200, {'encoders': self.lab.encoders, 'formats': formats,
                                    'ready': self.lab.ffprobe_ready, 'max': MAX_UPLOAD})
        found = re.fullmatch(r'/api/jobs/([a-f0-9]{32})(?:/(media|frame)/(source|v[1-8]))?', path)
        job = self.lab.jobs.get(found[1]) if found else None
        if not job:
            return self.fail(404, '未找到本地任务或资源。')
        if not found[2]:
            return self.reply(200, self.lab.snapshot(job))
        variant = found[3]
        if variant == 'source' and job['source']:
            file, name = job['path'], job['name']
            info = job['source']
        else:
            row = next((r for r in job['variants'] if r['id'] == variant and r['status'] == 'done'), None)
            if not row:
                return self.fail(404, '视频还未生成。')
            file, name, info = job['directory'] / row['file'], row['name'], row['info']
        qs = parse_qs(url.query)
        if found[2] == 'frame':
            t = max(0, min(number(qs.get('t', ['0'])[0]), info['duration'] or 86400))
            with self.lab.frames:
                try:
                    r = ff_run(['ffmpeg','-hide_banner','-loglevel','error','-nostdin','-ss',f'{t:.4f}',*INPUT,'-i',str(file),
                                '-map','0:V:0','-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'], 20)
                    if r.returncode or not r.stdout:
                        return self.fail(422, '此时间点无法取帧，可略往前移动时间轴。')
                    return self.reply(200, r.stdout, 'image/png')
                except (OSError, subprocess.SubprocessError):
                    return self.fail(422, '无法生成该帧。')
        mime = MIMES.get(name.rsplit('.', 1)[-1].lower(), 'application/octet-stream')
        self.media(file, name, mime, 'download' in qs)

    def media(self, file, name, mime, download):
        try:
            handle = file.open('rb')
        except FileNotFoundError:
            return self.fail(404, '本地文件已清理。')
        with handle:
            length = os.fstat(handle.fileno()).st_size
            first, last, status = 0, length - 1, 200
            extra = {'Accept-Ranges':'bytes'}
            if download:
                extra['Content-Disposition'] = "attachment; filename*=UTF-8''" + quote(name, safe='')
            if self.headers.get('Range'):
                match = re.fullmatch(r'bytes=(\d{0,18})-(\d{0,18})', self.headers['Range'])
                if match and match[1]:
                    first = int(match[1]); last = min(int(match[2]), last) if match[2] else last
                elif match and match[2]:
                    first = max(0, length - int(match[2]))
                if not match or not any(match.groups()) or first > last:
                    self.headers_for(416, mime, 0, {'Content-Range':f'bytes */{length}'})
                    return
                status = 206
                extra['Content-Range'] = f'bytes {first}-{last}/{length}'
            remaining = last - first + 1
            self.headers_for(status, mime, remaining, extra)
            if self.command == 'HEAD':
                return
            handle.seek(first)
            while remaining > 0:
                block = handle.read(min(remaining, 512 * 1024))
                if not block:
                    break
                self.wfile.write(block)
                remaining -= len(block)


def main():
    parser = argparse.ArgumentParser(description='FrameLab local video comparison')
    parser.add_argument('--port', type=int, default=18765)
    parser.add_argument('--data', type=Path, default=ROOT / '.framelab-data')
    args = parser.parse_args()
    try:
        lab = Lab(args.data.resolve())
        if not lab.encoders or not lab.ffprobe_ready:
            raise RuntimeError('Required FFmpeg encoders or ffprobe are unavailable.')
        with http.server.ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
            server.lab = lab
            print(f'FrameLab ready: http://127.0.0.1:{server.server_port}', flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        parser.exit(1, f'FrameLab: {error}\nInstall FFmpeg + ffprobe and add them to PATH.\n')


if __name__ == '__main__':
    main()
