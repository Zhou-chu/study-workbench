"""
Version utilities for Open Notebook.
Handles version comparison, GitHub version fetching, and package version management.
"""

from importlib.metadata import PackageNotFoundError, version
from urllib.parse import urlparse

import requests  # type: ignore
import tomli
from packaging.version import parse as parse_version


def _raw_pyproject_url(repo_url: str, branch: str) -> str:
    parsed_url = urlparse(repo_url)
    if "github.com" not in parsed_url.netloc:
        raise ValueError("Not a GitHub URL")

    path_parts = parsed_url.path.strip("/").split("/")
    if len(path_parts) < 2:
        raise ValueError("Invalid GitHub repository URL")

    owner, repo = path_parts[0], path_parts[1]
    return f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/pyproject.toml"


def _read_pyproject_version(text: str) -> str:
    data = tomli.loads(text)
    try:
        return data["tool"]["poetry"]["version"]
    except KeyError:
        try:
            return data["project"]["version"]
        except KeyError as exc:
            raise KeyError("Version not found in pyproject.toml") from exc


async def get_version_from_github_async(repo_url: str, branch: str = "main") -> str:
    """Fetch the version from a public GitHub repository using async HTTP."""
    import httpx

    url = _raw_pyproject_url(repo_url, branch)
    async with httpx.AsyncClient(timeout=10.0) as client:
        response = await client.get(url)
        response.raise_for_status()

    return _read_pyproject_version(response.text)


def get_version_from_github(repo_url: str, branch: str = "main") -> str:
    """Fetch the version from a public GitHub repository using sync HTTP."""
    response = requests.get(_raw_pyproject_url(repo_url, branch), timeout=10)
    response.raise_for_status()
    return _read_pyproject_version(response.text)


def get_installed_version(package_name: str) -> str:
    """
    Get the version of an installed package.

    Args:
        package_name (str): Name of the installed package

    Returns:
        str: Version string of the installed package

    Raises:
        PackageNotFoundError: If the package is not installed
    """
    try:
        return version(package_name)
    except PackageNotFoundError:
        raise PackageNotFoundError(f"Package '{package_name}' not found")


def compare_versions(version1: str, version2: str) -> int:
    """
    Compare two semantic versions.

    Args:
        version1 (str): First version string
        version2 (str): Second version string

    Returns:
        int: -1 if version1 < version2
              0 if version1 == version2
              1 if version1 > version2
    """
    v1 = parse_version(version1)
    v2 = parse_version(version2)

    if v1 < v2:
        return -1
    elif v1 > v2:
        return 1
    else:
        return 0
