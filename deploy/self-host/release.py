"""Retrieve public releases and verify every application image before using release files."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlencode
from urllib.request import Request, urlopen


REPO = "jonasbpa/facilitu"
SERVICES = ("api", "worker", "migrate", "web")
VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", re.ASCII)
CONTENT_LIMIT = 4 * 1024 * 1024


def fetch(url, headers=None):
    request = Request(url, headers={"User-Agent": "Facilitu-updater", **(headers or {})})
    with urlopen(request, timeout=20) as response:
        data = response.read(CONTENT_LIMIT + 1)
    if len(data) > CONTENT_LIMIT:
        raise ValueError("oversized_response")
    return data


def public_api(path):
    return json.loads(fetch("https://api.github.com" + path))


def version_tuple(value):
    if not VERSION.fullmatch(value):
        raise ValueError("invalid_version")
    return tuple(int(part) for part in value.split("."))


def newer_releases(current):
    """Published stable releases above the installed version, newest first."""
    installed = version_tuple(current)
    found = []
    for item in public_api(f"/repos/{REPO}/releases?per_page=30"):
        number = item["tag_name"][1:]
        if item["draft"] or item["prerelease"] or not item["tag_name"].startswith("v") or not VERSION.fullmatch(number):
            continue
        if version_tuple(number) > installed:
            found.append({
                "version": number,
                "published": item["published_at"],
                "notes": (item["body"] or "").split("<!-- facilitu-container-images", 1)[0][:20_000],
            })
    return sorted(found, key=lambda item: version_tuple(item["version"]), reverse=True)


def require_published(version):
    version_tuple(version)
    result = public_api(f"/repos/{REPO}/releases/tags/v{version}")
    if result["draft"] or result["prerelease"] or result["tag_name"] != f"v{version}":
        raise ValueError("unpublished_release")


def command(args, **kwargs):
    return subprocess.run(args, check=True, timeout=kwargs.pop("timeout", 300), **kwargs)


def verify_image(service, version, revision, directory, gh_env):
    repo = f"jonasbpa/facilitu-{service}"
    query = urlencode({"service": "ghcr.io", "scope": f"repository:{repo}:pull"})
    token = json.loads(fetch(f"https://ghcr.io/token?{query}"))["token"]
    manifest = fetch(
        f"https://ghcr.io/v2/{repo}/manifests/{version}",
        {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.oci.image.index.v1+json",
        },
    )
    index = json.loads(manifest)
    platforms = {
        (entry["platform"].get("os"), entry["platform"].get("architecture"))
        for entry in index["manifests"]
    }
    if not {("linux", "arm64"), ("linux", "amd64")} <= platforms:
        raise ValueError("missing_platform")
    digest = "sha256:" + hashlib.sha256(manifest).hexdigest()
    index_file = directory / "index.json"
    bundle_file = directory / "bundles.jsonl"
    index_file.write_bytes(manifest)
    attestations = public_api(f"/repos/{REPO}/attestations/{digest}")["attestations"]
    if not attestations:
        raise ValueError("missing_provenance")
    bundle_file.write_text("".join(json.dumps(item["bundle"]) + "\n" for item in attestations))
    result = command(
        [
            "gh", "attestation", "verify", str(index_file),
            "--repo", REPO, "--signer-workflow", f"{REPO}/.github/workflows/images.yml",
            "--source-ref", f"refs/tags/v{version}", "--source-digest", revision,
            "--deny-self-hosted-runners", "--bundle", str(bundle_file),
            "--custom-trusted-root", str(directory / "trusted-root.jsonl"), "--format", "json",
        ],
        env=gh_env,
        capture_output=True,
    )
    # The signed subject must name the same image, as well as matching its manifest bytes.
    for entry in json.loads(result.stdout):
        if any(
            item["name"] == f"ghcr.io/{repo}" and item["digest"].get("sha256") == digest[7:]
            for item in entry["verificationResult"]["statement"]["subject"]
        ):
            return f"ghcr.io/{repo}@{digest}"
    raise ValueError("wrong_image_subject")


def stage_release(destination, version):
    require_published(version)
    revision = public_api(f"/repos/{REPO}/commits/v{version}")["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("invalid_revision")
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        stage = Path(temp)
        gh_env = {
            **{key: os.environ[key] for key in ("PATH", "HOME") if key in os.environ},
            "GH_CONFIG_DIR": str(stage / "gh"),
            "GH_PROMPT_DISABLED": "1",
        }
        with (stage / "trusted-root.jsonl").open("wb") as output:
            command(["gh", "attestation", "trusted-root"], env=gh_env, stdout=output, stderr=subprocess.PIPE)
        pins = {service: {"image": verify_image(service, version, revision, stage, gh_env)}
                for service in SERVICES}
        tree = stage / "tree"
        git_env = {**gh_env, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"}
        command(["git", "init", "--quiet", str(tree)], env=git_env, capture_output=True)
        command(["git", "-C", str(tree), "fetch", "--quiet", "--depth=1",
                 f"https://github.com/{REPO}.git", f"refs/tags/v{version}"], env=git_env, capture_output=True)
        commit = command(["git", "-C", str(tree), "rev-parse", "FETCH_HEAD^{commit}"],
                         env=git_env, capture_output=True, text=True).stdout.strip()
        if commit != revision:
            raise ValueError("changed_release_ref")
        bundle = stage / "bundle"
        # The whole folder, so a later release can add a file that this version does not know.
        listed = command(["git", "-C", str(tree), "ls-tree", "--name-only", commit, "deploy/self-host/"],
                         env=git_env, capture_output=True, text=True).stdout.split()
        names = {name.removeprefix("deploy/") for name in listed if re.fullmatch(r"deploy/self-host/[a-z][a-z0-9._-]*", name)}
        if not names >= {"self-host/updater.py", "self-host/release.py", "self-host/host.sh"}:
            raise ValueError("missing_release_file")
        for name in ("compose.yml", "compose.release.yml", *sorted(names)):
            target = bundle / name
            target.parent.mkdir(parents=True, exist_ok=True)
            data = command(["git", "-C", str(tree), "show", f"{commit}:deploy/{name}"],
                           env=git_env, capture_output=True).stdout
            if not data or len(data) > CONTENT_LIMIT:
                raise ValueError("invalid_release_file")
            target.write_bytes(data)
        urgent = subprocess.run(["git", "-C", str(tree), "show", f"{commit}:deploy/self-host/urgent-security-release"],
                                env=git_env, capture_output=True, check=False, timeout=20)
        (bundle / "pins.json").write_text(json.dumps({"services": pins}))
        (bundle / "release.json").write_text(json.dumps({
            "version": version, "revision": revision, "urgent": urgent.stdout.decode().strip() == version,
        }))
        os.replace(bundle, destination)
