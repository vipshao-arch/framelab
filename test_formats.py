"""Run with python -B -m unittest -v test_formats (requires FFmpeg)."""
import http.server
import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import app


class FormatTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='.verify-', dir=app.ROOT)
        cls.directory = Path(cls.temp.name).resolve()
        assert cls.directory.is_relative_to(app.ROOT)
        cls.lab = app.Lab(cls.directory / 'jobs')
        cls.source = cls.directory / 'source.mp4'
        result = app.ff_run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y',
            '-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=30:d=0.4',
            '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
            '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-shortest', str(cls.source)])
        if result.returncode:
            raise RuntimeError(result.stderr.decode(errors='replace'))
        cls.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        cls.server.lab = cls.lab
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f'http://127.0.0.1:{cls.server.server_port}'

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.lab.pool.shutdown()
        assert cls.directory.is_relative_to(app.ROOT)
        cls.temp.cleanup()

    def test_validation_and_api(self):
        with urlopen(self.base + '/api/status') as response:
            catalog = json.load(response)
        self.assertEqual(set(catalog['formats']), set(app.FORMATS))
        for codec, spec in app.FORMATS.items():
            if codec not in self.lab.encoders:
                continue
            q = spec['quality']
            for quality in (q['min'], q['max']):
                pix = ('444' if quality >= 4 else '422') if codec == 'prores' else spec['pix'][0]
                rows, _ = app.validate({'variants': [{'codec': codec, 'quality': quality, 'pix': pix}]}, self.lab.encoders)
                self.assertEqual(rows[0]['quality'], quality)
            for quality in (q['min'] - 1, q['max'] + 1, True, 1.5):
                with self.assertRaises(ValueError):
                    app.validate({'variants': [{'codec': codec, 'quality': quality}]}, self.lab.encoders)
            if spec['bitrate']:
                for bitrate in (100, 100000):
                    app.validate({'variants': [{'codec': codec, 'mode': 'bitrate', 'bitrate': bitrate}]}, self.lab.encoders)
                for bitrate in (99, 100001, True, 100.5):
                    with self.assertRaises(ValueError):
                        app.validate({'variants': [{'codec': codec, 'mode': 'bitrate', 'bitrate': bitrate}]}, self.lab.encoders)
            if spec['speed']:
                with self.assertRaises(ValueError):
                    app.validate({'variants': [{'codec': codec, 'speed': 'unsupported'}]}, self.lab.encoders)
        invalid = [
            {'codec': 'vp8', 'pix': '444'},
            {'codec': 'mpeg4', 'pix': '422'},
            {'codec': 'prores', 'quality': 4, 'pix': '422'},
            {'codec': 'ffv1', 'mode': 'bitrate'},
        ]
        for variant in invalid:
            with self.assertRaises(ValueError):
                app.validate({'variants': [variant]}, self.lab.encoders)
        with self.assertRaises(ValueError):
            app.validate({'variants': [{'codec': 'h264'}, {'codec': 'h264'}]}, self.lab.encoders)
        rows, _ = app.validate({'variants': [{'codec': 'h264', 'speed': 'fast'}, {'codec': 'h264', 'speed': 'slow'}]}, self.lab.encoders)
        self.assertEqual(len(rows), 2)
        request = Request(self.base + '/api/demo', data=json.dumps({'variants': [{'codec': 'vp8', 'pix': '444'}]}).encode(),
            headers={'X-Video-Lab': '1', 'Content-Type': 'application/json'})
        with self.assertRaises(HTTPError) as failure:
            urlopen(request)
        self.assertEqual(failure.exception.code, 400)

    def test_real_encodes_media_and_frames(self):
        cases = [{'codec': codec} for codec in self.lab.encoders]
        cases += [{'codec': codec, 'mode': 'bitrate', 'bitrate': 1000}
                  for codec in self.lab.encoders if app.FORMATS[codec]['bitrate']]
        cases += [
            {'codec': 'h264', 'quality': 0, 'speed': 'ultrafast'},
            {'codec': 'h265', 'quality': 51, 'speed': 'ultrafast', 'pix': '422'},
            {'codec': 'vp9', 'quality': 63, 'speed': 5},
            {'codec': 'av1', 'quality': 63, 'speed': 8},
            {'codec': 'vp8', 'quality': 63, 'speed': 16},
            {'codec': 'mpeg4', 'quality': 1},
            {'codec': 'mpeg2', 'quality': 31},
            {'codec': 'theora', 'quality': 0},
            {'codec': 'theora', 'quality': 10},
            {'codec': 'prores', 'quality': 5, 'pix': '444'},
            {'codec': 'h264', 'pix': '444'},
            {'codec': 'vp9', 'pix': '444'},
            {'codec': 'av1', 'pix': '444'},
            {'codec': 'mpeg2', 'pix': '422'},
            {'codec': 'theora', 'pix': '444'},
            {'codec': 'prores', 'quality': 4, 'pix': '444'},
            {'codec': 'ffv1', 'pix': '444'},
        ]
        expected = {'h264': 'h264', 'h265': 'hevc', 'vp9': 'vp9', 'av1': 'av1', 'vp8': 'vp8',
                    'mpeg4': 'mpeg4', 'mpeg2': 'mpeg2video', 'theora': 'theora', 'prores': 'prores', 'ffv1': 'ffv1'}
        audio_expected = {'aac': 'aac', 'libopus': 'opus', 'libvorbis': 'vorbis', 'mp2': 'mp2', 'pcm_s16le': 'pcm_s16le'}
        for case in cases:
            if case['codec'] not in self.lab.encoders:
                continue
            with self.subTest(**case):
                variants, audio = app.validate({'variants': [case], 'audio': True}, self.lab.encoders)
                job = self.lab.allocate('test.mp4', variants, audio)
                job['path'].write_bytes(self.source.read_bytes())
                self.lab.work(job, False)
                row = job['variants'][0]
                self.assertEqual(row['status'], 'done', row.get('error'))
                self.assertEqual(row['info']['codec'], expected[case['codec']])
                self.assertEqual(row['info']['width'], 96)
                self.assertEqual(row['info']['height'], 64)
                suffix = ('12le' if row['pix'] == '444' else '10le') if row['codec'] == 'prores' else ''
                pix = f'yuv{row["pix"]}p' + suffix
                self.assertEqual(row['info']['pixFmt'], pix)
                output = job['directory'] / row['file']
                result = app.ff_run(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(output)])
                streams = json.loads(result.stdout)['streams']
                track = next(s for s in streams if s['codec_type'] == 'audio')
                self.assertEqual(track['codec_name'], audio_expected[app.FORMATS[row['codec']]['audioEncoder']])
                self.assertEqual(int(track['sample_rate']), 48000)
                self.assertEqual(track['channels'], 2)
                with urlopen(self.base + f'/api/jobs/{job["id"]}/media/v1?download=1') as response:
                    self.assertIn('attachment', response.headers['Content-Disposition'])
                    self.assertEqual(response.headers['Content-Type'], app.MIMES[row['ext']])
                    self.assertEqual(len(response.read()), output.stat().st_size)
                with urlopen(self.base + f'/api/jobs/{job["id"]}/frame/v1?t=0.1') as response:
                    self.assertEqual(response.read(8), b'\x89PNG\r\n\x1a\n')
                if row['codec'] == 'ffv1':
                    def pixels(path):
                        return app.ff_run(['ffmpeg', '-v', 'error', '-i', str(path), '-map', '0:v:0',
                            '-pix_fmt', pix, '-f', 'rawvideo', 'pipe:1']).stdout
                    self.assertEqual(pixels(self.source), pixels(output))
                print(f'OK {row["codec"]} {row["mode"]} {pix}', flush=True)
                self.lab.discard(job)


if __name__ == '__main__':
    unittest.main()
