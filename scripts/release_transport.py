#!/usr/bin/env python3
"""Verified release transport. No activation, database access or persistent credentials."""
import concurrent.futures
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import ssl
import stat
import subprocess as sp
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request

ROOT = Path('/opt/mbox/releases')
BLOB = re.compile(r'blobs/sha256/([0-9a-f]{64})')
HEX = re.compile('[0-9a-f]{64}')
SAFE = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9._-]*')
CHUNK = 1024 * 1024


class TransportError(ValueError):
    """Only fixed diagnostic strings. Never put HTTP responses or request content here."""


def require(condition, message):
    if not condition:
        raise TransportError(message)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as src:
        for buf in iter(lambda: src.read(CHUNK), b''):
            h.update(buf)
    return h.hexdigest()


def read(path):
    return json.loads(path.read_text())


def check_identity(m):
    require(re.fullmatch('[0-9a-f]{40}', m['releaseSha']) and
            re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+', m['releaseVersion']) and
            SAFE.fullmatch(m['archive']) and HEX.fullmatch(m['archiveSha256']) and
            all(re.fullmatch('sha256:[0-9a-f]{64}', m[k])
                for k in ('imageDigest', 'platformImageDigest')), 'invalid release identity')


def copy_range(src, dest, size):
    while size:
        block = src.read(min(CHUNK, size))
        require(block, 'incomplete transfer')
        dest.write(block)
        size -= len(block)


def scan(raw):
    """Index uncompressed bytes, never extract archive paths on either host."""
    raw.seek(0)
    blobs = {}
    index = None
    with tarfile.open(fileobj=raw, mode='r:') as tar:
        for item in tar:
            if item.isdir():
                continue
            require(item.isreg() and not item.issparse(), 'unexpected archive member')
            b = BLOB.fullmatch(item.name)
            if b:
                key = b.group(1)
                require(key not in blobs, 'duplicate layer')
                src = tar.extractfile(item)
                h = hashlib.sha256()
                for buf in iter(lambda: src.read(CHUNK), b''):
                    h.update(buf)
                require(h.hexdigest() == key, 'invalid OCI blob')
                blobs[key] = (item.offset_data, item.size)
            elif item.name == 'index.json':
                require(index is None and item.size < CHUNK, 'invalid OCI index')
                index = json.load(tar.extractfile(item))
    return blobs, index


def unpack(directory, raw, manifest):
    check_identity(manifest)
    archive = directory / manifest['archive']
    require(archive.is_file() and not archive.is_symlink() and
            digest(archive) == manifest['archiveSha256'], 'archive mismatch')
    with gzip.open(archive, 'rb') as src:
        shutil.copyfileobj(src, raw, CHUNK)
    return scan(raw)


def verify_oci(raw, manifest, blobs, index):
    image = manifest['imageDigest']
    require(index and any(d['digest'] == image for d in index['manifests']), 'image identity mismatch')
    offset, length = blobs[image[7:]]
    require(length < CHUNK, 'invalid image manifest')
    raw.seek(offset)
    oci = json.loads(raw.read(length))
    require(oci['config']['digest'] == manifest['platformImageDigest'], 'platform mismatch')
    for obj in oci['layers'] + [oci['config']]:
        require(obj['digest'].startswith('sha256:') and
                blobs[obj['digest'][7:]][1] == obj['size'], 'incorrect layer reference')


def encode(bundle, out, available):
    """Keep every original tar header, gap and padding byte. Omit matching blob data."""
    m = read(bundle / 'release-manifest.json')
    with tempfile.TemporaryFile(dir=out) as raw:
        blobs, index = unpack(bundle, raw, m)
        verify_oci(raw, m, blobs, index)
        reuse = sorted((offset, key, n) for key, (offset, n) in blobs.items()
                       if n and available.get(key) == n)
        if not reuse:
            return None
        raw.seek(0)
        with gzip.open(out / 'missing.gz', 'wb', compresslevel=1) as target:
            for pos, key, size in reuse:
                copy_range(raw, target, pos - raw.tell())
                raw.seek(size, 1)
            shutil.copyfileobj(raw, target, CHUNK)
        return {'reuse': reuse, 'length': raw.tell(), 'sha': digest(out / 'missing.gz')}


def restore(previous, incoming, archive, plan, manifest):
    """Recompression must match CI's docker save | gzip -1, byte for byte."""
    require(digest(incoming / 'missing.gz') == plan['sha'], 'invalid delta')
    with tempfile.TemporaryFile(dir=incoming) as raw, tempfile.TemporaryFile(dir=incoming, buffering=0) as target:
        old = read(previous / 'release-manifest.json')
        blobs, _ = unpack(previous, raw, old)
        with gzip.open(incoming / 'missing.gz', 'rb') as missing:
            for pos, key, size in plan['reuse']:
                start, n = blobs[key]
                require(size == n and target.tell() <= pos <= plan['length'] - n, 'bad layer extent')
                copy_range(missing, target, pos - target.tell())
                raw.seek(start)
                copy_range(raw, target, n)
            copy_range(missing, target, plan['length'] - target.tell())
            require(not missing.read(1), 'unexpected delta tail')
        verify_oci(target, manifest, *scan(target))
        target.seek(0)
        with archive.open('xb') as dest:
            sp.run(['gzip', '-n', '-1'], stdin=target, stdout=dest, check=True,
                   env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'})
        require(digest(archive) == manifest['archiveSha256'], 'reconstructed archive mismatch')


def regular(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o022,
            'unsafe file')


def guarded(directory):
    require(ROOT in directory.parents and directory.resolve() == directory, 'invalid remote path')
    for parent in [directory, *directory.parents]:
        st = parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and not st.st_mode & 0o022,
                'untrusted directory')


def checked_files(directory, hashes):
    for name, sha in hashes.items():
        require(SAFE.fullmatch(name) and HEX.fullmatch(sha), 'invalid file descriptor')
        regular(directory / name)
        require(digest(directory / name) == sha, 'release file mismatch')


def release_files(bundle, m):
    check_identity(m)
    require(set(m['configuration']) == {'store', 'catalog'} and len(m['deploymentScripts']) == 17,
            'unexpected deployment metadata')
    hashes = {a['file']: a['sha256'] for a in
              list(m['deploymentScripts'].values()) + list(m['configuration'].values())}
    require(len(hashes) == 19, 'unexpected deployment script or configuration count')
    for name in ('release-manifest.json', 'migration-manifest.json'):
        hashes[name] = digest(bundle / name)
    hashes[m['archive']] = m['archiveSha256']
    require(len(hashes) == 22, 'non-unique release files')
    checked_files(bundle, hashes)
    return hashes


def pack(bundle, out, available):
    m = read(bundle / 'release-manifest.json')
    files = release_files(bundle, m)
    plan = encode(bundle, out, available) if available else None
    if plan and (out / 'missing.gz').stat().st_size >= (bundle / m['archive']).stat().st_size:
        (out / 'missing.gz').unlink()
        plan = None
    evidence = bundle / 'oss-ready-evidence'
    ledger = {}
    for item in evidence.rglob('*'):
        require(not item.is_symlink(), 'symlink in evidence')
        if item.is_file():
            regular(item)
            path = item.relative_to(evidence)
            require(all(SAFE.fullmatch(s) for s in path.parts), 'bad evidence path')
            ledger[str(path)] = digest(item)
            if path.parts[0] != 'release':
                dst = out / 'evidence' / path
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(item, dst)
    require({n[8:]: h for n, h in ledger.items() if n.startswith('release/')} ==
            {n: h for n, h in files.items() if n != m['archive']}, 'metadata differs from CI evidence')
    for name in files:
        if name == m['archive'] and plan:
            continue
        shutil.copyfile(bundle / name, out / name)
    spec = {'plan': plan, 'files': files, 'evidence': ledger}
    (out / 'transfer.json').write_text(json.dumps(spec, sort_keys=True))
    return spec



ENDPOINT = 'oss-cn-shanghai-internal.aliyuncs.com'
BUCKET = 'm-box'
HOST = BUCKET + '.' + ENDPOINT


def verified_keys(report, m, files):
    check_identity(m)
    version, revision = m['releaseVersion'], m['releaseSha']
    evidence = 'mbox/evidence/rc/v' + version + '/' + revision
    image = report['imagePrefix']
    require(report['verified'] is True and report['releaseVersion'] == version and
            report['releaseSha'] == revision and report['evidencePrefix'] == evidence and
            re.fullmatch('mbox/images/[0-9]{8}T[0-9]{6}Z-' + re.escape(version) + '-' + revision[:7], image),
            'release evidence identity mismatch')
    ledger = {}
    for section, prefix in [('image', image), ('evidence', evidence)]:
        data = report[section]
        require(data['verified'] is True and data['prefix'] == prefix and
                data['authMode'] == 'EcsRamRole', 'unverified upload')
        for obj in data['objects']:
            require(obj['verified'] is True and obj['key'] not in ledger, 'invalid upload ledger')
            ledger[obj['key']] = obj
    keys = {}
    for name, sha in files.items():
        require(SAFE.fullmatch(name), 'unsafe filename')
        key = (image + '/' if name == m['archive'] else evidence + '/release/') + name
        obj = ledger[key]
        require(obj['sha256'] == sha and int(obj['bytes']) > 0, 'object does not match operator package')
        keys[name] = key
    return keys


def validate_url(url, key):
    parsed = urllib.parse.urlsplit(url)
    query = urllib.parse.parse_qs(parsed.query)
    require(parsed.scheme == 'https' and parsed.netloc == HOST and
            parsed.path == '/' + key and not parsed.fragment and
            len(query.get('x-oss-expires', [])) == 1 and query['x-oss-expires'][0].isdigit() and
            0 < int(query['x-oss-expires'][0]) <= 300 and query.get('x-oss-signature') and
            query.get('x-oss-security-token'), 'not a short-lived private object URL')


def sign(key):
    # Only release objects already verified on this relay. Never share a role with the app.
    for attempt in range(3):
        try:
            proc = sp.run(['ossutil', 'presign', 'oss://' + BUCKET + '/' + key, '--mode', 'EcsRamRole',
                           '--region', 'cn-shanghai', '--endpoint', 'https://' + ENDPOINT,
                           '--expires-duration', '300s'], stdout=sp.PIPE, stderr=sp.DEVNULL, timeout=15)
            if proc.returncode == 0:
                urls = re.findall(r'https://[^\s]+', proc.stdout.decode())
                require(len(urls) == 1, 'unexpected private object response')
                validate_url(urls[0], key)
                return urls[0]
        except sp.TimeoutExpired:
            pass
        time.sleep(1 + attempt)
    raise TransportError('object authorization failed')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('refusing redirect')


def install_verified(src, dest, names):
    guarded(src)
    guarded(dest)
    require(not (dest / '.database-write-started').exists() and
            not (dest / 'app.env').exists() and not (dest / 'maintenance-plan.json').exists() and
            dest != Path('/opt/mbox/current').resolve(), 'destination is not a fresh staging directory')
    for name in names:
        require(SAFE.fullmatch(name), 'invalid staging name')
        f = dest / name
        if f.is_symlink() or f.exists():
            regular(f)
            require(digest(f) == digest(src / name), 'stale file in staging')
    for name in names:
        if (dest / name).exists():
            continue
        (src / name).chmod(0o600)
        os.replace(src / name, dest / name)


def pull(directory, spec):
    guarded(directory)
    files = spec['files']
    keys = verified_keys(spec['report'], spec['manifest'], files)
    require(set(spec['urls']) == set(files) and set(spec['sizes']) == set(files),
            'incomplete cloud file list')
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        base = Path(tmp)

        def get(name):
            url = spec['urls'][name]
            validate_url(url, keys[name])
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect(),
                                                urllib.request.HTTPSHandler(context=ssl.create_default_context()))
            with client.open(url, timeout=90) as res, (base / name).open('xb') as target:
                require(res.status == 200 and int(res.headers['Content-Length']) == spec['sizes'][name],
                        'object length mismatch')
                copy_range(res, target, spec['sizes'][name])
                require(not res.read(1), 'unexpected object tail')

        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(get, files))
        checked_files(base, files)
        require(read(base / 'release-manifest.json') == spec['manifest'], 'manifest mismatch')
        install_verified(base, directory, files)
    checked_files(directory, files)
    return {'verified': True, 'count': len(files), 'bytes': sum(spec['sizes'].values())}


def assemble(incoming, previous, expected):
    guarded(incoming)
    require(digest(incoming / 'transfer.json') == expected, 'transfer metadata mismatch')
    packet = read(incoming / 'transfer.json')
    m = read(incoming / 'release-manifest.json')
    check_identity(m)
    if packet['plan']:
        guarded(previous)
        restore(previous, incoming, incoming / m['archive'], packet['plan'], m)
    require(release_files(incoming, m) == packet['files'], 'relay checksum mismatch')
    evidence = incoming / 'evidence'
    guarded(evidence)
    release = evidence / 'release'
    release.mkdir(mode=0o700)
    for name in packet['files']:
        if name != m['archive']:
            shutil.copyfile(incoming / name, release / name)
    for path in evidence.rglob('*'):
        require(not path.is_symlink(), 'untrusted evidence')
        if path.is_file():
            regular(path)
    require({str(p.relative_to(evidence)): digest(p) for p in evidence.rglob('*') if p.is_file()}
            == packet['evidence'], 'relay evidence mismatch')
    return {'verified': True, 'archive': m['archiveSha256'], 'bytes': (incoming / m['archive']).stat().st_size}


def remote(action, request):
    directory = Path(request['dir'])
    if action == 'new':
        tmp = Path(tempfile.mkdtemp(dir=ROOT, prefix='.transport-'))
        guarded(tmp)
        return str(tmp)
    if action == 'resumable':
        require(directory == ROOT / (request['sha'][:7] + '-evidence-relay'), 'wrong relay')
        if not directory.exists() and not directory.is_symlink():
            return False
        guarded(directory)
        if not any(directory.iterdir()):
            return False
        m = read(directory / 'release-manifest.json')
        require(m['releaseSha'] == request['sha'] and release_files(directory, m) == request['files'],
                'conflicting relay contents')
        verified_keys(read(directory / 'predeployment-oss-verification.json'), m, request['files'])
        return True
    guarded(directory)
    if action == 'remove':
        require(directory.parent == ROOT and re.fullmatch(r'\.transport-[a-z0-9_]{8}', directory.name),
                'invalid cleanup directory')
        shutil.rmtree(directory)
        return True
    if action == 'inventory':
        with tempfile.TemporaryFile() as raw:
            old = read(directory / 'release-manifest.json')
            require(old['releaseSha'] == request['previous'], 'cache identity mismatch')
            blobs, _ = unpack(directory, raw, old)
            return {key: n for key, (_, n) in blobs.items()}
    if action == 'assemble':
        return assemble(directory, Path(request['base']), request['expected'])
    if action == 'stage':
        dest = Path(request['dest'])
        packet = read(directory / 'transfer.json')
        require(digest(directory / 'transfer.json') == request['expected'], 'transfer metadata changed')
        require(dest == ROOT / (request['sha'][:7] + '-evidence-relay'), 'wrong relay')
        dest.mkdir(mode=0o700, exist_ok=True)
        guarded(dest)
        # Existing verification records are immutable. Do not re-stage over a completed release.
        require(not (dest / 'oss-ready-evidence').exists() and
                not (dest / 'predeployment-oss-verification.json').exists(), 'previous staging exists')
        checked_files(directory, packet['files'])
        install_verified(directory, dest, packet['files'])
        os.replace(directory / 'evidence', dest / 'oss-ready-evidence')
        for name in packet['files']:
            if name.endswith('.sh'):
                (dest / name).chmod(0o700)
        manifest = read(dest / 'release-manifest.json')
        require(manifest['releaseSha'] == request['sha'], 'unexpected staged version')
        sp.run([str(dest / 'stage-release-evidence.sh'), str(dest), str(dest / 'oss-ready-evidence'),
                'v' + manifest['releaseVersion']], check=True, stdout=sp.DEVNULL)
        return True
    if action == 'sign':
        m = read(directory / 'release-manifest.json')
        report = read(directory / 'predeployment-oss-verification.json')
        require(release_files(directory, m) == request['files'], 'relay differs from the operator')
        keys = verified_keys(report, m, request['files'])
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            urls = dict(zip(keys, pool.map(sign, keys.values())))
        return {'urls': urls, 'report': report}
    if action == 'pull':
        return pull(directory, request)
    raise ValueError('unknown action')


# Operator side
def ssh_base(relay):
    prefix = 'MBOX_EVIDENCE_SSH_' if relay else 'MBOX_SSH_'
    env = os.environ
    host = env[prefix + 'HOST']
    key = env.get(prefix + 'KEY_PATH', env['MBOX_SSH_KEY_PATH'])
    port = env.get(prefix + 'PORT', env.get('MBOX_SSH_PORT', '6122'))
    user = env.get(prefix + 'USER', env.get('MBOX_SSH_USER', 'root'))
    require(SAFE.fullmatch(host) and SAFE.fullmatch(user) and port.isdigit(), 'invalid SSH target')
    return ['ssh', '-i', key, '-p', port, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=6'], user + '@' + host


def call(relay, action, directory='', **request):
    ssh, host = ssh_base(relay)
    # No credentials or per-request values appear in the interpreter command line.
    code = Path(__file__).read_text().split('# Operator side\n')[0]
    code += '''
try:
    os.umask(0o077)
    packet = json.loads(sys.stdin.buffer.read())
    print(json.dumps(remote(packet.pop('action'), packet)))
except Exception as exc:
    detail = str(exc) if isinstance(exc, TransportError) else type(exc).__name__
    print("isolated release transport: " + detail, file=sys.stderr)
    sys.exit(1)
'''
    interpreter = 'python3 -I' if relay else 'PYENV_VERSION=3.7.17 python3 -I'
    # Send only the program via -c. No request values are interpolated into shell commands.
    data = json.dumps(dict(request, action=action, dir=str(directory))).encode()
    result = sp.run(ssh + [host, interpreter + ' -c ' + shlex.quote(code)], input=data,
                    stdout=sp.PIPE, timeout=600)
    if result.returncode:
        raise RuntimeError('remote ' + action + ' failed')
    return json.loads(result.stdout)


def cloud(bundle, relay_dir, app_dir):
    m = read(bundle / 'release-manifest.json')
    files = release_files(bundle, m)
    start = time.monotonic()
    capabilities = call(True, 'sign', relay_dir, files=files)
    keys = verified_keys(capabilities['report'], m, files)
    for name, key in keys.items():
        validate_url(capabilities['urls'][name], key)
    result = call(False, 'pull', app_dir, manifest=m, files=files,
                  sizes={n: (bundle / n).stat().st_size for n in files}, **capabilities)
    require(result['verified'] and result['count'] == len(files), 'app readback missing')
    return dict(result, seconds=round(time.monotonic() - start, 3))



def timed_probe(ssh, target, payload, proxy=None):
    opts = ['-o', 'ControlPath=none', '-o', 'ControlMaster=no', '-o', 'ConnectionAttempts=1',
            '-o', 'Compression=no', '-o', 'ConnectTimeout=10']
    if proxy:
        opts += ['-o', 'ProxyCommand=' + proxy]
    start = time.monotonic()
    try:
        p = sp.run(ssh + opts + [target, 'sha256sum'], input=payload, stdout=sp.PIPE,
                   stderr=sp.DEVNULL, timeout=40)
    except sp.TimeoutExpired:
        return None
    if p.returncode or p.stdout.split()[:1] != [hashlib.sha256(payload).hexdigest().encode()]:
        return None
    return round(time.monotonic() - start, 3)


def choose_route(direct, previous, mode):
    if mode == 'physical':
        require(direct is not None, 'physical interface not reachable')
        return True
    return direct is not None and (previous is None or direct < previous)


def physical_interface():
    info = sp.check_output(['/sbin/route', '-n', 'get', 'default'], text=True)
    devices = sp.check_output(['/usr/sbin/networksetup', '-listallhardwareports'], text=True)
    found = re.search(r'interface:\s+(en[0-9]+)\s', info)
    if not found or 'Device: ' + found[1] not in devices.splitlines():
        return None
    return found[1]


def route_wrappers(base, targets, app_proxy, relay_proxy):
    """Keep the original ssh/scp programs and alias files. Only these two destinations get options."""
    for cmd in ('ssh', 'scp'):
        program = shlex.quote(shutil.which(cmd))
        lines = ['#!/bin/sh', 'set -eu', 'for arg do', 'case "$arg" in']
        for i, proxy in enumerate((app_proxy, relay_proxy)):
            opts = ['-o', 'StrictHostKeyChecking=yes', '-o', 'ServerAliveInterval=5',
                    '-o', 'ServerAliveCountMax=6']
            if proxy:
                opts += ['-o', 'ProxyCommand=' + proxy, '-o', 'ControlMaster=auto',
                         '-o', 'ControlPersist=60', '-o', 'ControlPath=' + str(base / 'c-%C')]
            lines.append(shlex.quote(targets[i]) + '|' + shlex.quote(targets[i] + ':') +
                         '*) exec ' + program + ' ' + shlex.join(opts) + ' "$@" ;;')
        lines += ['esac', 'done', 'exec ' + program + ' "$@"']
        wrapper = base / cmd
        wrapper.write_text('\n'.join(lines) + '\n')
        wrapper.chmod(0o700)


def select_route(directory, bundle, mode):
    app_ssh, app = ssh_base(False)
    relay_ssh, relay = ssh_base(True)
    direct = existing = device = proxy = jump = None
    if mode != 'existing' and sys.platform == 'darwin':
        try:
            device = physical_interface()
        except (OSError, sp.CalledProcessError):
            pass
    if device:
        host = relay.split('@')[1]
        # The relay's physical transport must use its provisioned IP, not a proxy DNS answer.
        if re.fullmatch(r'(?:[0-9]{1,3}\.){3}[0-9]{1,3}', host):
            nc = '/usr/bin/nc -b ' + device + ' -w 25 ' + host + ' ' + os.environ['MBOX_EVIDENCE_SSH_PORT']
            with (bundle / read(bundle / 'release-manifest.json')['archive']).open('rb') as f:
                payload = f.read(CHUNK)
            direct = timed_probe(relay_ssh, relay, payload, nc)
            if direct is not None and mode == 'auto':
                existing = timed_probe(relay_ssh, relay, payload)
            if choose_route(direct, existing, mode):
                nested = [shutil.which('ssh')] + relay_ssh[1:]
                jump = shlex.join(nested + ['-o', 'ControlPath=none', '-o', 'ProxyCommand=' + nc,
                                            '-W', '%h:%p', relay])
                if timed_probe(app_ssh, app, payload, jump) is not None:
                    proxy = nc
                else:
                    jump = None
    require(mode != 'physical' or proxy, 'direct hop not verified')
    route_wrappers(directory, [app, relay], jump, proxy)
    print(json.dumps(dict(route='physical' if proxy else 'existing', interface=device,
                          directSeconds=direct, existingSeconds=existing)))


def transfer(bundle, previous, mode):
    manifest = read(bundle / 'release-manifest.json')
    sha = manifest['releaseSha']
    check_identity(manifest)
    require(re.fullmatch('[0-9a-f]{40}', previous) and previous[:7] != sha[:7], 'invalid prior release')
    previous_dir = ROOT / (previous[:7] + '-evidence-relay')
    destination = ROOT / (sha[:7] + '-evidence-relay')
    available = {}
    start = time.monotonic()
    if call(True, 'resumable', destination, sha=sha, files=release_files(bundle, manifest)):
        print(json.dumps(dict(transport='verified relay', payloadBytes=0,
                              cloud=cloud(bundle, destination, ROOT / sha[:7]))))
        return
    if mode == 'auto':
        try:
            available = call(True, 'inventory', previous_dir, previous=previous)
        except RuntimeError:
            print('No verified cache available. Sending full archive to the relay.')
    scratch = call(True, 'new')
    require(re.fullmatch(r'/opt/mbox/releases/\.transport-[a-z0-9_]{8}', scratch), 'invalid scratch')
    try:
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder)
            spec = pack(bundle, out, available)
            wire = sum(f.stat().st_size for f in out.rglob('*') if f.is_file())
            expected = digest(out / 'transfer.json')
            ssh, host = ssh_base(True)
            uploading = time.monotonic()
            sp.run(['rsync', '-r', '--stats', '--no-owner', '--no-group', '--no-perms',
                    '--rsync-path=umask 077 && rsync', '--partial', '-e', shlex.join(ssh),
                    folder + '/', host + ':' + scratch + '/'], check=True)
            elapsed = round(time.monotonic() - uploading, 3)
            print(json.dumps(dict(transport='delta' if spec['plan'] else 'full',
                                  payloadBytes=wire, uploadSeconds=elapsed)), flush=True)
            result = call(True, 'assemble', scratch, base=str(previous_dir), expected=expected)
            require(result['verified'] and result['archive'] == manifest['archiveSha256'],
                    'missing relay verification')
            require(call(True, 'stage', scratch, sha=sha, expected=expected,
                         dest=str(destination)), 'evidence staging failed')
        transfer_result = cloud(bundle, destination, ROOT / sha[:7])
        print(json.dumps(dict(verified=True, cloud=transfer_result, seconds=round(time.monotonic()-start, 3))))
    finally:
        call(True, 'remove', scratch)


if __name__ == '__main__':
    os.umask(0o077)
    operation, bundle_path, value, setting = sys.argv[1:]
    if operation == 'route':
        require(setting in ('physical', 'existing', 'auto'), 'unknown SSH route')
        select_route(Path(value), Path(bundle_path), setting)
    else:
        require(operation == 'send' and setting in ('auto', 'full'), 'unknown transport')
        transfer(Path(bundle_path), value, setting)
