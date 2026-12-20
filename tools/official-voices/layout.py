"""Paths for public snapshots. Private recordings and local imports have their own layout."""
from pathlib import PurePosixPath

from production import require, slot_group


def groups(ids):
    result = {}
    for key in ids:
        result.setdefault(slot_group(key), []).append(key)
    return result


def voice_paths(key):
    base = f"voices/{slot_group(key)}/{key}"
    return {"license": base + ".license.json", "preview": base + ".wav", "package": base + ".voice"}


def packages(root, voices):
    return {v["id"]: root / voice_paths(v["id"])["package"] for v in voices}


def members(catalog):
    """Always derive paths from the validated plan, never from remote filenames."""
    yield "quality.json", catalog["quality"]
    for voice in catalog["voices"]:
        paths = voice_paths(voice["id"])
        require(isinstance(voice["files"], dict) and voice["files"].keys() == paths.keys(), "文件列表")
        for kind, path in paths.items():
            yield path, voice["files"][kind]


def check_tree(root, catalog):
    # Inspect only expected directories, from the root down. Never follow an
    # unexpected directory or open a member through a symlinked parent.
    expected = {PurePosixPath("."): {"catalog.json"}}
    for name, _ in members(catalog):
        path = PurePosixPath(name)
        while path.name:
            expected.setdefault(path.parent, set()).add(path.name)
            path = path.parent
    for relative in sorted(expected, key=lambda p: len(p.parts)):
        directory = root / relative
        require(not directory.is_symlink() and directory.is_dir()
                and {p.name for p in directory.iterdir()} == expected[relative],
                f"目录 {relative} 存在额外文件、缺少文件或路径异常")
