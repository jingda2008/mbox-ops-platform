import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import release_transport as t


def sha(data):
    return hashlib.sha256(data).hexdigest()


def fixture(folder, suffix):
    folder.mkdir()
    release = folder / 'oss-ready-evidence' / 'release'
    release.mkdir(parents=True)
    blobs = {}

    def blob(data):
        blobs['blobs/sha256/' + sha(data)] = data
        return {'digest': 'sha256:' + sha(data), 'size': len(data)}

    layer = blob(os.urandom(4000) + suffix)
    shared = blob(bytes(range(246)) * 131)
    config = blob(b'{}')
    image = blob(json.dumps(dict(config=config, layers=[layer, shared])).encode())
    blobs['index.json'] = json.dumps({'manifests': [image]}).encode()
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w') as tar:
        for name, data in blobs.items():
            entry = tarfile.TarInfo(name)
            entry.size, entry.mtime = len(data), 1234
            tar.addfile(entry, io.BytesIO(data))
    archive = folder / 'example.tar.gz'
    archive.write_bytes(subprocess.check_output(['gzip', '-n', '-1'], input=raw.getvalue()))

    def stage(name):
        (release / name).write_bytes(b'{}')
        return {'sha256': t.digest(release / name), 'file': name}

    manifest = dict(releaseSha=sha(suffix)[:40], releaseVersion='1.0.0-rc.357', archive=archive.name,
                    archiveSha256=t.digest(archive), imageDigest=image['digest'],
                    platformImageDigest=config['digest'], configuration={k: stage(k) for k in ('catalog', 'store')},
                    deploymentScripts={str(i): stage('deploy%d.sh' % i) for i in range(17)})
    stage('migration-manifest.json')
    (release / 'release-manifest.json').write_text(json.dumps(manifest))
    (release.parent / 'SHA256SUMS').write_text('test')
    for f in release.iterdir():
        shutil.copyfile(f, folder / f.name)
    return manifest


class ReleaseTransport(unittest.TestCase):
    def setUp(self):
        previous = os.umask(0o077)
        self.addCleanup(os.umask, previous)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.old, self.new, self.out = [self.root / name for name in ['old', 'new', 'out']]
        self.out.mkdir()
        self.old_manifest = fixture(self.old, b'a')
        self.m = fixture(self.new, b'b')
        with tempfile.TemporaryFile() as raw:
            blobs, _ = t.unpack(self.old, raw, self.old_manifest)
        self.cache = {k: n for k, (_, n) in blobs.items()}
        self.files = t.release_files(self.new, self.m)

    def make_delta(self):
        packet = t.pack(self.new, self.out, self.cache)
        self.assertTrue(packet['plan'])
        return packet['plan']

    def test_byte_identical_restore_and_full(self):
        plan = self.make_delta()
        self.assertEqual(len(plan['reuse']), 2)
        rebuilt = self.out / self.m['archive']
        t.restore(self.old, self.out, rebuilt, plan, self.m)
        self.assertEqual(rebuilt.read_bytes(), (self.new / self.m['archive']).read_bytes())
        full = self.root / 'all'
        full.mkdir()
        self.assertIsNone(t.pack(self.new, full, {})['plan'])
        self.assertEqual((full / self.m['archive']).read_bytes(), rebuilt.read_bytes())

    def test_delta_rejects_corruption_or_truncation(self):
        plan = self.make_delta()
        (self.out / 'missing.gz').write_bytes(b'short')
        with self.assertRaisesRegex(ValueError, 'invalid delta'):
            t.restore(self.old, self.out, self.out / 'rebuilt', plan, self.m)

    def test_incorrect_platform_or_image_stops(self):
        for name in ['platformImageDigest', 'imageDigest']:
            m = dict(self.m, **{name: 'sha256:' + '0' * 64})
            with tempfile.TemporaryFile() as raw:
                with self.assertRaises(ValueError):
                    t.verify_oci(raw, m, *t.unpack(self.new, raw, m))

    def test_cache_changes_must_stop(self):
        plan = self.make_delta()
        (self.old / self.old_manifest['archive']).write_bytes(b'bad')
        with self.assertRaisesRegex(ValueError, 'archive mismatch'):
            t.restore(self.old, self.out, self.out / 'rebuilt', plan, self.m)

    def test_bad_ranges_and_wrong_gzip_stop(self):
        plan = self.make_delta()
        plan['reuse'][0] = (-1, *plan['reuse'][0][1:])
        with self.assertRaisesRegex(ValueError, 'bad layer extent'):
            t.restore(self.old, self.out, self.out / 'rebuilt', plan, self.m)
        with patch.object(t.sp, 'run'):
            with self.assertRaisesRegex(ValueError, 'reconstructed archive mismatch'):
                t.restore(self.old, self.out, self.out / 'bad', self.make_delta(), self.m)

    def test_bad_metadata_and_unsafe_sources(self):
        file = self.new / 'store'
        file.unlink()
        file.symlink_to(self.new / 'catalog')
        with self.assertRaises(ValueError):
            t.pack(self.new, self.out, {})
        file.unlink()
        file.write_bytes(b'{}')
        (self.new / 'oss-ready-evidence/release/store').write_bytes(b'wrong')
        with self.assertRaisesRegex(ValueError, 'metadata differs'):
            t.pack(self.new, self.out, {})

    def test_direct_selection(self):
        self.assertFalse(t.choose_route(None, 20, 'auto'))
        self.assertFalse(t.choose_route(25, 20, 'auto'))
        self.assertTrue(t.choose_route(1, 3, 'auto'))
        self.assertTrue(t.choose_route(2, None, 'physical'))
        with self.assertRaises(ValueError):
            t.choose_route(None, None, 'physical')

    def test_physical_hop_must_verify_both_hosts(self):
        env = dict(MBOX_EVIDENCE_SSH_HOST='192.0.2.10', MBOX_EVIDENCE_SSH_PORT='6122',
                   MBOX_SSH_HOST='app.test', MBOX_SSH_KEY_PATH='/example-key')
        with patch.dict(os.environ, env), patch.object(t.sys, 'platform', 'darwin'), \
                patch.object(t, 'physical_interface', return_value='en9'), \
                patch.object(t, 'timed_probe', side_effect=[1, 2, 1, 1, 2, None]), \
                patch('builtins.print'):
            t.select_route(self.out, self.new, 'auto')
            for program in ('ssh', 'scp'):
                s = (self.out / program).read_text()
                self.assertIn('StrictHostKeyChecking=yes', s)
                self.assertIn('nc -b en9', s)
                self.assertIn('-W %h:%p', s)
                subprocess.run(['/bin/sh', '-n', self.out / program], check=True)
            t.select_route(self.out, self.new, 'auto')
            self.assertNotIn('ProxyCommand', (self.out / 'ssh').read_text())

    def test_scoped_url_and_no_redirect(self):
        key = 'mbox/images/sample/test'
        u = 'https://' + t.HOST + '/' + key + '?x-oss-expires=300&x-oss-signature=test&x-oss-security-token=test'
        t.validate_url(u, key)
        for bad in (u.replace('https:', 'http:'), u.replace(t.HOST, 'wrong.test'), u.replace('=300', '=600'),
                    u.replace('/sample/', '/other/'), u.replace(t.HOST, t.HOST + '@bad.test')):
            with self.assertRaises(ValueError):
                t.validate_url(bad, key)
        with self.assertRaises(ValueError):
            t.NoRedirect().redirect_request()

    def test_only_verified_release_objects(self):
        m = self.m
        ep = 'mbox/evidence/rc/v' + m['releaseVersion'] + '/' + m['releaseSha']
        ip = 'mbox/images/20270101T001122Z-' + m['releaseVersion'] + '-' + m['releaseSha'][:7]

        def section(prefix, suffix, is_image):
            objects = [dict(key=prefix+suffix+name, verified=True, sha256=h, bytes=32)
                       for name, h in self.files.items() if (name == m['archive']) == is_image]
            return dict(verified=True, authMode='EcsRamRole', prefix=prefix, objects=objects)

        report = dict(releaseSha=m['releaseSha'], releaseVersion=m['releaseVersion'], verified=True,
                      imagePrefix=ip, evidencePrefix=ep, image=section(ip, '/', True),
                      evidence=section(ep, '/release/', False))
        self.assertEqual(len(t.verified_keys(report, m, self.files)), 22)
        report['image']['objects'][0]['sha256'] = '0' * 64
        with self.assertRaises(ValueError):
            t.verified_keys(report, m, self.files)

    def test_no_overwrite_runtime(self):
        with patch.object(t, 'guarded'):
            (self.out / 'app.env').touch()
            with self.assertRaises(ValueError):
                t.install_verified(self.new, self.out, self.files)
            (self.out / 'app.env').unlink()
            (self.out / 'store').symlink_to(self.new / 'store')
            with self.assertRaises(ValueError):
                t.install_verified(self.new, self.out, self.files)

    def test_both_transports_join_standard_gates(self):
        text = (Path(__file__).resolve().parents[1] / 'deploy/aliyun/deploy-release.sh').read_text()
        self.assertIn('git show "${release_sha}:scripts/release_transport.py"', text)
        for name in [' send "', 'rsync -a --no-owner']:
            self.assertLess(text.index('deployment target mismatch'), text.index(name))
            self.assertLess(text.index(name), text.index('pre_activation_ready='))
        self.assertLess(text.index('pre_activation_ready='), text.index('prepare-relay'))
        self.assertLess(text.index('prepare-relay'), text.index("/activate-release.sh'"))
        self.assertIn('rollback-activated-release.sh', text)


if __name__ == '__main__':
    unittest.main()
