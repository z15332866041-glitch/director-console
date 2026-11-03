"""导演台 Python sidecar：行分隔 JSON-RPC（stdio）。

协议：每行一个 JSON 请求 {"id": 1, "method": "ping", "params": {...}}
响应：{"id": 1, "result": ...} 或 {"id": 1, "error": {"code": -32601, "message": "..."}}
"""

import json
import sys
import time

VERSION = "0.1.0"


def handle(method, params):
    if method == "ping":
        return {"pong": True, "version": VERSION}
    if method == "echo":
        return params
    if method == "sleep":
        time.sleep(float(params.get("seconds", 1)))
        return {"slept": params.get("seconds", 1)}
    raise KeyError(method)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        rid = req.get("id")
        method = req.get("method", "")
        params = req.get("params") or {}
        try:
            result = handle(method, params)
            resp = {"id": rid, "result": result}
        except KeyError:
            resp = {"id": rid, "error": {"code": -32601, "message": f"unknown method: {method}"}}
        except Exception as exc:  # noqa: BLE001
            resp = {"id": rid, "error": {"code": -32000, "message": str(exc)}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
