#!/usr/bin/env python3
"""Run steam_weekly_brief over MCP stdio and atomically write its Markdown report."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def parse_args() -> argparse.Namespace:
    project_root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", type=Path, default=project_root / "dist" / "index.js")
    parser.add_argument("--node", default=os.environ.get("NODE_EXE", "node"))
    parser.add_argument("--output", type=Path, help="Markdown destination; otherwise the MCP's configured weekly report path is used.")
    parser.add_argument("--no-discovery", action="store_true", help="Exclude new-game recommendations for this run.")
    parser.add_argument("--max-news-apps", type=int, default=25)
    parser.add_argument("--max-metadata-apps", type=int, default=100)
    return parser.parse_args()


def send(process: subprocess.Popen[str], payload: dict) -> None:
    assert process.stdin is not None
    process.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
    process.stdin.flush()


def receive(process: subprocess.Popen[str], request_id: int) -> dict:
    assert process.stdout is not None
    for line in process.stdout:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        if message.get("id") == request_id:
            return message
    stderr = process.stderr.read() if process.stderr else ""
    raise RuntimeError(f"MCP server exited before response {request_id}. {stderr[-1000:]}")


def atomic_write(destination: Path, markdown: str) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix=destination.name + ".", suffix=".tmp", dir=destination.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as output:
            output.write(markdown.rstrip() + "\n")
        os.replace(temporary_name, destination)
    finally:
        try:
            os.unlink(temporary_name)
        except FileNotFoundError:
            pass


def main() -> int:
    args = parse_args()
    server = args.server.resolve()
    if not server.is_file():
        raise RuntimeError(f"Built MCP server not found: {server}. Run npm run build first.")
    node = shutil.which(args.node) or args.node
    process = subprocess.Popen(
        [node, str(server)],
        cwd=server.parent.parent,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env=os.environ.copy(),
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    try:
        send(process, {
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "steam-weekly-watch", "version": "1.0.0"}},
        })
        initialized = receive(process, 1)
        if "error" in initialized:
            raise RuntimeError(f"MCP initialize failed: {initialized['error'].get('message', 'unknown error')}")
        send(process, {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}})
        send(process, {
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": "steam_weekly_brief", "arguments": {
                "includeDiscovery": not args.no_discovery,
                "saveSnapshot": True,
                "maxNewsApps": max(1, min(args.max_news_apps, 100)),
                "maxMetadataApps": max(0, min(args.max_metadata_apps, 250)),
            }},
        })
        response = receive(process, 2)
        if "error" in response:
            raise RuntimeError(f"Weekly brief call failed: {response['error'].get('message', 'unknown error')}")
        result = response.get("result", {})
        if result.get("isError"):
            text = result.get("content", [{}])[0].get("text", "unknown MCP error")
            raise RuntimeError(text)
        data = result.get("structuredContent", {}).get("data", {})
        markdown = data.get("markdown")
        if not isinstance(markdown, str) or not markdown.strip():
            raise RuntimeError("steam_weekly_brief returned no Markdown.")
        destination = (args.output or Path(data.get("suggestedReportPath", "steam-weekly-brief.md"))).expanduser().resolve()
        atomic_write(destination, markdown)
        print(f"Steam weekly brief written: {destination}")
        return 0
    finally:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"steam-weekly-watch failed: {error}", file=sys.stderr)
        raise SystemExit(1)
