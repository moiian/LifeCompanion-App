"""Verify and extract pinned native sources and normalize debug paths."""
import hashlib
from pathlib import Path
import shutil
import tarfile
import urllib.request


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(262144), b''):
            result.update(chunk)
    return result.hexdigest()


def source_path_flags(root, ndk):
    return [f'-ffile-prefix-map={root}=.', f'-ffile-prefix-map={ndk}=android-ndk']


def source(name, spec, cache, archive_directory):
    archive = cache / (name + '.tar.gz')
    if archive_directory:
        candidate = archive_directory / (name + '.tar.gz')
        if candidate.exists() and candidate.resolve() != archive.resolve():
            shutil.copyfile(candidate, archive)
    if not archive.exists():
        temporary = archive.with_suffix('.part')
        try:
            url = f'https://codeload.github.com/{spec["repository"]}/tar.gz/{spec["revision"]}'
            with urllib.request.urlopen(url, timeout=60) as response, temporary.open('wb') as output:
                shutil.copyfileobj(response, output)
            temporary.replace(archive)
        finally:
            temporary.unlink(missing_ok=True)
    if archive.stat().st_size != spec['bytes'] or digest(archive) != spec['sha256']:
        raise RuntimeError(f'{name} source archive failed checksum verification: {archive}')
    destination = cache / name
    marker = destination / '.droy-source-sha256'
    if marker.exists() and marker.read_text() == spec['sha256']:
        return destination
    if destination.exists():
        shutil.rmtree(destination)
    destination.mkdir()
    with tarfile.open(archive) as bundle:
        for item in bundle:
            relative = Path(*Path(item.name).parts[1:])
            if relative.is_absolute() or '..' in relative.parts:
                raise RuntimeError(f'Unsupported source archive member: {item.name}')
            if not relative.parts or item.isdir() or relative.parts[0].startswith('.') or item.name.endswith('/AGENTS.md'):
                continue
            if item.issym() or item.islnk() or not item.isfile():
                raise RuntimeError(f'Unsupported source archive member: {item.name}')
            target = destination / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(item) as input_stream, target.open('wb') as output:
                shutil.copyfileobj(input_stream, output)
    marker.write_text(spec['sha256'])
    return destination
