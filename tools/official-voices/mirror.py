"""Anonymous readback of a pinned public Dataset. Never accepts a token or uploads."""
import argparse
import http.client
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urljoin, urlsplit

from layout import members
from production import digest, require
from voices import LIMITS, check, checked_catalog, compare_releases


def read_public(url, limit):
    for _ in range(5):
        parts = urlsplit(url)
        host = parts.hostname or ""
        require(parts.scheme == "https" and parts.netloc == host and
                (host == "huggingface.co" or host.endswith((".huggingface.co", ".hf.co")))
                and re.fullmatch(r"[a-z0-9.-]+", host) and ".." not in host,
                "拒绝跳转到未允许的地址")
        client = http.client.HTTPSConnection(host, timeout=90)
        try:
            target = parts.path + ("?" + parts.query if parts.query else "")
            # No token, .netrc, shared cookies or custom proxy credentials.
            client.request("GET", target, headers={"Accept-Encoding": "identity"})
            with client.getresponse() as response:
                if response.status in (301, 302, 303, 307, 308):
                    location = response.getheader("Location")
                    require(location, "跳转缺少地址")
                    url = urljoin(url, location)
                    continue
                require(response.status == 200, f"匿名读取失败 HTTP {response.status}")
                length = response.getheader("Content-Length")
                if length is not None:
                    require(length.isdecimal() and 0 < int(length) <= limit, "响应长度异常")
                data = response.read(limit+1)
                require(0 < len(data) <= limit and (length is None or int(length) == len(data)),
                        "响应截断或超限")
                return data
        finally:
            client.close()
    raise ValueError("跳转次数过多")


def check_inventory(repo, commit, expected):
    """Check the whole pinned repository before requesting any declared member."""
    url = f"https://huggingface.co/api/datasets/{repo}/revision/{commit}"
    info = json.loads(read_public(url, LIMITS[".json"]))
    require(isinstance(info, dict) and info.get("id") == repo and info.get("sha") == commit
            and all(info.get(key) is False for key in ("private", "gated", "disabled")),
            "Dataset 身份、版本或公开状态不符")
    entries = info.get("siblings")
    require(isinstance(entries, list) and all(isinstance(row, dict)
            and isinstance(row.get("rfilename"), str) for row in entries), "Dataset 文件列表无效")
    names = {row["rfilename"] for row in entries}
    require(len(names) == len(entries)
            and names - {"README.md", ".gitattributes"} == expected,
            "Dataset 含重复、额外或缺失的发行文件")


def mirror(repo, commit, sha256, output, previous=()):
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}", repo)
            and ".." not in repo, "仓库应为 owner/dataset")
    require(re.fullmatch(r"[a-f0-9]{40}", commit) and re.fullmatch(r"[a-f0-9]{64}", sha256),
            "必须提供固定提交和独立可信目录摘要")
    require(not output.exists() and not output.is_symlink(), "目标已存在")
    base = f"https://huggingface.co/datasets/{repo}/resolve/{commit}/"
    raw = read_public(base + "catalog.json", LIMITS[".json"])
    catalog = checked_catalog(raw, sha256)
    files = dict(members(catalog))
    expected = {"catalog.json", *files}
    if catalog["stage"] == "selected":
        expected.add("LICENSE")
    check_inventory(repo, commit, expected)
    if "LICENSE" in expected:
        # checked_catalog already checked the exact terms for every voice in this edition.
        license_text = (catalog["voices"][0]["license"]["terms"] + "\n").encode()
        require(read_public(base + "LICENSE", len(license_text)) == license_text,
                "仓库许可与入选音色条款不符")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        root = Path(tmp)
        (root/"catalog.json").write_bytes(raw)
        for name, info in files.items():
            data = read_public(base + name, info["bytes"])
            require(len(data) == info["bytes"] and digest(data) == info["sha256"],
                    f"{name} 大小或摘要错误")
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        current = check(root, sha256)
        for folder, pin in previous:
            compare_releases(check(Path(folder).resolve(), pin), current)
        root.rename(output)
    return catalog


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("commit")
    parser.add_argument("sha256")
    parser.add_argument("output", type=Path)
    parser.add_argument("--previous", nargs=2, action="append", default=[],
                        metavar=("DIRECTORY", "SHA256"))
    args = parser.parse_args()
    try:
        verified = mirror(args.repo, args.commit, args.sha256, args.output.absolute(), args.previous)
        print(f'{verified["release"]} · {len(verified["voices"])} 声 · {args.sha256}')
    except (ValueError, TypeError, KeyError, OSError, subprocess.CalledProcessError,
            http.client.HTTPException) as error:
        parser.error(str(error))
