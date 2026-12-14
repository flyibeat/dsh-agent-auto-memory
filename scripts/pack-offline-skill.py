#!/usr/bin/env python3
"""Build or check the standalone skill ZIP from the reviewed repository files."""

import argparse
import hashlib
import io
import os
import re
import stat
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

REPO = Path(__file__).resolve().parent.parent
NAME = 'agent-auto-memory'
SOURCE = REPO / 'skills' / NAME
OUTPUT = REPO / 'downloads' / (NAME + '.zip')
FILE_LIST = (
    'SKILL.md',
    'references/background-extract-prompt.md',
    'references/companion-plugin-notice.md',
    'references/dsh-windows-memory-writer.md',
    'references/harness-stop-hooks.md',
    'references/initial-setup.md',
    'references/memory-budget.md',
    'references/rule-template.md',
    'scripts/_atomic_io.py',
    'scripts/_index_io.py',
    'scripts/_toolenv.py',
    'scripts/append_memory.py',
    'scripts/audit_memory.py',
    'scripts/check_icons.py',
    'scripts/condense.py',
    'scripts/install_notice.py',
    'scripts/install_rule.py',
    'scripts/memory_stop_hook.py',
)


def source_files():
    if SOURCE.resolve(strict=True) != SOURCE:
        raise ValueError('skill source must be a real directory in this checkout')
    paths = []
    for parent, dirs, files in os.walk(SOURCE, followlinks=False):
        folder = Path(parent)
        for name in dirs + files:
            entry = folder / name
            if entry.is_symlink() or entry.resolve(strict=True) != entry:
                raise ValueError('linked skill item: ' + entry.relative_to(SOURCE).as_posix())
        for name in files:
            entry = folder / name
            if not entry.is_file():
                raise ValueError('non-regular skill file')
            paths.append(entry.relative_to(SOURCE).as_posix())
    if sorted(paths) != sorted(FILE_LIST):
        raise ValueError('skill file list changed; review additions or removals before packaging')
    result = {}
    for rel in sorted(paths):
        text = (SOURCE / rel).read_bytes().decode('utf-8').replace('\r\n', '\n')
        if '\r' in text or '\x00' in text:
            raise ValueError('invalid text in ' + rel)
        result[rel] = text.encode('utf-8')
    parts = result['SKILL.md'].decode().split('---\n', 2)
    if len(parts) != 3 or parts[0] or not re.search(r'^name: agent-auto-memory$', parts[1], re.M):
        raise ValueError('skill name or frontmatter is invalid')
    version = re.search(r'^version: (\d+\.\d+\.\d+)$', parts[1], re.M)
    if not version:
        raise ValueError('skill must declare a stable version')
    return result, version[1]


def build_zip(files):
    output = io.BytesIO()
    # Fixed headers, order and uncompressed data keep the archive reproducible across platforms.
    with ZipFile(output, 'w', compression=ZIP_STORED) as archive:
        for rel, data in files.items():
            header = ZipInfo(NAME + '/' + rel)
            header.create_system = 3
            header.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(header, data)
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='validate without writing either artifact')
    args = parser.parse_args()
    files, version = source_files()
    archive = build_zip(files)
    digest = hashlib.sha256(archive).hexdigest()
    checksum_path = OUTPUT.with_suffix('.zip.sha256')
    checksum = f'{digest}  {OUTPUT.name}\n'.encode('ascii')
    if OUTPUT.parent.resolve() != OUTPUT.parent:
        raise ValueError('download directory must be a real directory in this checkout')
    if any(p.is_symlink() or p.resolve() != p for p in (OUTPUT, checksum_path)):
        raise ValueError('download artifacts must not use links')
    if args.check:
        if not OUTPUT.is_file() or not checksum_path.is_file():
            raise SystemExit('offline ZIP or checksum is missing; run the builder first')
        if OUTPUT.read_bytes() != archive or checksum_path.read_bytes().replace(b'\r\n', b'\n') != checksum:
            raise SystemExit('offline ZIP or checksum is stale; regenerate from the reviewed skill files')
    else:
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        OUTPUT.write_bytes(archive)
        checksum_path.write_bytes(checksum)
    print(f'{NAME} {version}: {len(files)} files, sha256 {digest}')


if __name__ == '__main__':
    main()
