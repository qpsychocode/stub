"""Export an Xcode-ready project. Never include a developer's personal signing files."""
import json
import plistlib
import struct
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
ios = root / 'ios'
output = root / 'dist/STUB-iPhone.zip'
project = 'STUB.xcodeproj/project.pbxproj'
scheme = 'STUB.xcodeproj/xcshareddata/xcschemes/STUB.xcscheme'
icon = 'STUB/Assets.xcassets/AppIcon.appiconset/'
assets = ['app.js', 'app.css', 'index.html', 'LICENSES.txt']
sources = ['Connection.swift', 'STUBApp.swift', 'PhoneStore.swift']
files = [
    project, scheme, 'README.md', 'check.sh', 'Tests/ProtocolCheck.swift',
    'STUB/Info.plist', 'STUB/Assets.xcassets/Contents.json',
    icon + 'Contents.json', icon + 'AppIcon.png',
    *('STUB/' + name for name in sources),
    *('STUB/www/' + name for name in assets),
]


def check(ok, name):
    if not ok:
        raise ValueError(f'Invalid or missing iPhone resource: {name}')


def validate(data):
    pbx = data[project].decode()
    target = ET.fromstring(data[scheme]).find('LaunchAction/BuildableProductRunnable/BuildableReference')
    check(target is not None and target.get('BuildableName') == 'STUB.app'
          and target.get('BlueprintIdentifier', '?') + ' /* STUB */ = {' in pbx, scheme)
    for path in [*sources, 'www', 'Info.plist', 'Assets.xcassets']:
        check('path = ' + path + ';' in pbx, path)
    info = plistlib.loads(data['STUB/Info.plist'])
    check(info.get('NSCameraUsageDescription') and info.get('NSLocalNetworkUsageDescription'), 'privacy descriptions')
    check(not info['NSAppTransportSecurity'].get('NSAllowsArbitraryLoads'), 'network scope')
    check(json.loads(data[icon + 'Contents.json'])['images'][0]['filename'] == 'AppIcon.png', 'icon catalog')
    png = data[icon + 'AppIcon.png']
    check(png[:8] == b'\x89PNG\r\n\x1a\n' and struct.unpack('>IIBB', png[16:26]) == (1024, 1024, 8, 2), 'RGB app icon')
    page = data['STUB/www/index.html'].decode()
    check('href="app.css"' in page and 'src="app.js"' in page and "default-src 'none'" in page, 'local interface')


def package():
    data = {}
    for name in files:
        source = ios / name
        check(source.resolve().is_relative_to(ios) and source.is_file(), name)
        value = source.read_bytes()
        check(value, name)
        data[name] = value.replace(b'\r\n', b'\n') if name.endswith('.sh') else value
    validate(data)
    output.parent.mkdir(exist_ok=True)
    with ZipFile(output, 'w') as archive:
        for name, value in data.items():
            item = ZipInfo('STUB-iPhone/' + name)
            item.create_system = 3
            item.external_attr = (0o100755 if name.endswith('.sh') else 0o100644) << 16
            archive.writestr(item, value, compress_type=ZIP_DEFLATED)
    with ZipFile(output) as archive:
        check(archive.testzip() is None, 'ZIP integrity')
        for name, value in data.items():
            check(archive.read('STUB-iPhone/' + name) == value, name)
    print(f'PASS {output.name}: Xcode project, {len(data)} files, {output.stat().st_size} bytes')


if __name__ == '__main__':
    package()
