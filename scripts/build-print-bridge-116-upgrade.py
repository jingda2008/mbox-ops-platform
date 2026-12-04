"""Build a checked 1.0.16 package from the deployed 1.0.15 archive and the shared station renderer."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
BASE_MANIFEST = 'e3289e184bfdd0d04e531154f49a67969c36fc364f3444b50bdc098bf5f92ec8'
NAME = 'MBOX-PrintBridge-1.0.16-OneClick-r1'
PROFILES = ('escpos_58', 'escpos_80', 'windows_text')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def replace_one(text, before, after):
    if text.count(before) != 1:
        raise ValueError('Unexpected baseline at ' + before)
    return text.replace(before, after)


def encoded_ps(text):
    return text.replace('\r\n', '\n').replace('\n', '\r\n').encode('utf-8-sig')


def test_snapshot(kind):
    titles = {'bar_production': '吧台调酒制作单', 'kitchen_production': '后厨制作单',
              'delivery': '配送单（勿重复制作）', 'production_notice': '商品处理通知'}
    name = '测试白啤' if kind == 'bar_production' else '测试小食'
    notice = kind == 'production_notice'
    return dict(schemaVersion=1, kind=kind, title=titles[kind], test=True,
                subtitle='暂停后续制作和取送' if notice else '现场出品', businessDate='2026-12-04',
                issuedAt='2026-12-04T13:32:13Z', tableCode='TEST12', guestCount=3, operatorLabel=None,
                payment=None, totalAmountMinor=None, currency='CNY', ticketReference='TEST-STATION-116',
                lines=[dict(name=name, quantity=2 if notice else 12, note=None),
                       dict(name=name, quantity=1, note='单独包装' if kind != 'bar_production' else '加冰')],
                note='仅测试，不要执行')


def build(baseline, output, pwsh, stage):
    with ZipFile(baseline) as archive:
        files = {n: archive.read(n) for n in archive.namelist()}
    old_manifest = files.pop('manifest.json')
    if sha(old_manifest) != BASE_MANIFEST or json.loads(old_manifest)['files'] != {n: sha(v) for n, v in files.items()}:
        raise ValueError('Incorrect 1.0.15 package')
    for name, data in files.items():
        (stage / name).write_bytes(data)
    transpile = """import ts from 'typescript'; import fs from 'node:fs';
const source = fs.readFileSync('server/normalized/print-station-rows.ts','utf8');
process.stdout.write(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText);"""
    renderer = subprocess.check_output(['node', '--input-type=module', '-e', transpile], cwd=ROOT, text=True)
    renderer = replace_one(renderer, 'export function stationTicketRows', 'function stationTicketRows')
    bridge = replace_one(files['bridge.mjs'].decode(), "const VERSION = '1.0.15'", "const VERSION = '1.0.16'")
    bridge = replace_one(bridge, 'function renderReceiptLayout(', renderer + '\nfunction renderReceiptLayout(')
    bridge = replace_one(bridge, "  const daily = value.kind === 'daily_settlement'", """  const stationRows = stationTicketRows(value, printedAt, value.payment ? paymentLabel(value.payment) : undefined)
  if (stationRows) return {schemaVersion:1, rows:stationRows, headerBrandBits:receiptBrandBitmaps()}
  const daily = value.kind === 'daily_settlement'""")
    old_bridge_sha = sha(files['bridge.mjs'])
    files['bridge.mjs'] = bridge.encode()
    (stage / 'bridge.mjs').write_bytes(files['bridge.mjs'])
    upgrade = files['upgrade.ps1'].decode('utf-8-sig').replace('1.0.15', '1.0.16')
    upgrade = replace_one(upgrade, '  $policyChange =', f"""  $baseline15 = @{{}}
  foreach ($file in $files) {{ $baseline15[$file] = $manifest.files.psobject.Properties[$file].Value }}
  $baseline15['bridge.mjs'] = '{old_bridge_sha}'
  $policyChange =""")
    upgrade = replace_one(upgrade, "'1.0.16' { $manifest.files }",
                          "'1.0.15' { $baseline15 }\n        '1.0.16' { $manifest.files }")
    files['upgrade.ps1'] = encoded_ps(upgrade)
    tester = files['test-print.ps1'].decode('utf-8-sig').replace('1.0.15', '1.0.16')
    files['test-print.ps1'] = encoded_ps(tester.replace('MBOX-PrintBridge-113-r1','MBOX-PrintBridge-116-r1')
                                         .replace('MBOX-LAYOUT-113-TEST','MBOX-LAYOUT-116-TEST'))
    instructions = files['使用说明.txt'].decode('utf-8-sig').replace('打印桥 1.0.15', '打印桥 1.0.16').replace('或 1.0.15', '、1.0.15 或 1.0.16')
    files['使用说明.txt'] = encoded_ps(instructions + '\n制作单以「数量 × 品名」显示。相同商品合并数量需要服务端同时更新。\n')
    catalog = json.loads(files['test-catalog.json'])
    for entry in catalog:
        name = entry['file']
        kind = name.removeprefix('test-').removesuffix('.layout.json')
        if kind not in ('bar_production','kitchen_production','production_notice','delivery'):
            continue
        snapshot = stage / 'snapshot.json'
        snapshot.write_text(json.dumps(test_snapshot(kind), ensure_ascii=False))
        layout = subprocess.check_output(['node', str(stage/'bridge.mjs'), 'render-layout', str(snapshot)], text=True)
        files[name] = layout.replace('{{PRINT_TIME}}', '2026-12-04 21:32:14').encode()
        (stage / name).write_bytes(files[name])
        prefix = str(stage / kind)
        subprocess.run([pwsh, '-NoProfile', '-File', ROOT/'scripts/emit-checkout-print-preview.ps1',
                        '-BridgeDirectory', stage, '-LayoutPath', stage/name, '-OutputPrefix', prefix], check=True)
        entry['rawSha256'] = {p: sha(Path(prefix + '-' + p + '.bin').read_bytes()) for p in PROFILES}
    files['test-catalog.json'] = json.dumps(catalog, ensure_ascii=False, indent=2).encode()
    manifest = dict(version='1.0.16', packageRevision='r1', baselineVersions=['1.0.13','1.0.14','1.0.15'], files={n: sha(v) for n,v in files.items()})
    files['manifest.json'] = json.dumps(manifest, indent=2).encode()
    output.mkdir(parents=True, exist_ok=True)
    dest = output / (NAME + '.zip')
    with ZipFile(dest, 'w') as archive:
        for name, data in sorted(files.items()):
            entry = ZipInfo(name, (2026, 12, 5, 0, 0, 0))
            entry.create_system = 0
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
    dest.with_suffix('.zip.sha256').write_text(sha(dest.read_bytes()) + '  ' + dest.name + '\n')
    return dest


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--baseline', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--pwsh', default='pwsh')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        print(build(args.baseline, args.output, args.pwsh, Path(temp)))
