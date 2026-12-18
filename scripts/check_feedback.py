"""Measure the local bridge with authenticated status GETs only."""

import argparse
import time
from datetime import datetime

import httpx
from dotenv import dotenv_values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", default="backend/.env")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--samples", type=int, default=10)
    parser.add_argument("--interval", type=float, default=2)
    args = parser.parse_args()
    if args.samples < 1 or not 0 <= args.interval <= 3600:
        parser.error("Use positive samples and an interval between 0 and 3600 seconds.")
    token = dotenv_values(args.env_file).get("GARAGE_APP_TOKEN")
    if not token:
        parser.error("Missing GARAGE_APP_TOKEN.")
    with httpx.Client(timeout=12, trust_env=False, headers={"Authorization": "Bearer " + token}) as client:
        for index in range(args.samples):
            if index:
                time.sleep(args.interval)
            started = time.monotonic()
            try:
                response = client.get(f"http://127.0.0.1:{args.port}/api/v1/garage")
                elapsed = (time.monotonic() - started) * 1000
                response.raise_for_status()
                data = response.json()
                timing = response.headers.get("server-timing", "")
                backend = f"{float(timing[11:]):.1f}ms" if timing.startswith("garage;dur=") else "unknown"
                age = "unknown"
                if data.get("observed_at"):
                    seconds = (datetime.fromisoformat(data["queried_at"]) -
                               datetime.fromisoformat(data["observed_at"])).total_seconds()
                    if seconds >= 0:
                        age = f"{seconds:.1f}s"
                print(f"request={elapsed:.1f}ms backend={backend} report_age={age}", flush=True)
            except httpx.HTTPStatusError as error:
                raise SystemExit(f"Status read failed (HTTP {error.response.status_code}).") from None
            except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
                raise SystemExit("Local bridge unavailable or invalid response.") from None


if __name__ == "__main__":
    main()
