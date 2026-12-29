"""Reject missing, stale or ambiguous frontend assets in a Spring Boot JAR."""
from argparse import ArgumentParser
from pathlib import Path
from zipfile import ZipFile

PREFIX = 'BOOT-INF/classes/static/'


def check_assets(dist: Path, jar: Path) -> int:
    expected = {p.relative_to(dist).as_posix(): p for p in dist.rglob('*') if p.is_file()}
    if 'index.html' not in expected:
        raise ValueError(f'Missing {dist}/index.html')
    with ZipFile(jar) as archive:
        seen = set()
        for entry in archive.infolist():
            if entry.is_dir() or not entry.filename.startswith(PREFIX):
                continue
            name = entry.filename[len(PREFIX):]
            if name in seen:
                raise ValueError(f'Duplicate JAR asset: {name}')
            if name not in expected:
                raise ValueError(f'Unexpected JAR asset: {name}')
            seen.add(name)
            with archive.open(entry) as embedded, expected[name].open('rb') as local:
                while True:
                    block = local.read(65536)
                    if block != embedded.read(65536):
                        raise ValueError(f'Asset differs: {name}')
                    if not block:
                        break
        missing = expected.keys() - seen
        if missing:
            raise ValueError(f'Missing JAR assets: {sorted(missing)}')
    return len(expected)


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('dist', type=Path)
    parser.add_argument('jar', type=Path)
    args = parser.parse_args()
    print(f'Verified {check_assets(args.dist, args.jar)} packaged assets.')
