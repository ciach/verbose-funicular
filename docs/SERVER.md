# Run Garage Watch on an always-on Ubuntu server

The server runs the Python bridge and a named Cloudflare Tunnel. The phone uses a stable HTTPS hostname on Wi-Fi and mobile data. Your laptop can be off. These steps assume an Ubuntu host such as `backup.local`, Docker Engine with the Compose plugin, Git, and a domain active in Cloudflare DNS.

## 1. Clone on the server

SSH into the server and run:

```bash
git clone https://github.com/ciach/verbose-funicular.git ~/garage-watch
cd ~/garage-watch
docker compose version
sudo systemctl enable --now docker
umask 077
cp -n backend/.env.example backend/.env
nano backend/.env
```

For an existing watch installation, privately copy the values of `GARAGE_APP_TOKEN`, `TUYA_CLIENT_ID`, `TUYA_CLIENT_SECRET`, and `TUYA_DEVICE_ID` from the working bridge. For a new installation generate the app token with `python3 -c 'import secrets; print(secrets.token_urlsafe(32))'`. Set `GARAGE_MODE=tuya`, keep `GARAGE_LIVE_COMMANDS_ENABLED=false` for the first check, and retain the Central Europe Tuya URL for this integration.

## 2. Create the permanent tunnel

In the Cloudflare dashboard open **Networking → Tunnels → Create Tunnel**, name it `garage-backup`, and choose Docker. Copy only the tunnel token from the connector command. In the repository root run `nano .env` and save this line, replacing the example privately:

```dotenv
TUNNEL_TOKEN=your-cloudflare-tunnel-token
```

The root `.env` configures the tunnel. The separate `backend/.env` configures the bridge. Both are ignored by Git. See [Cloudflare's tunnel setup](https://developers.cloudflare.com/tunnel/get-started/).

## 3. Start the services

```bash
chmod 600 .env backend/.env
docker compose -f compose.yaml -f compose.tunnel.yaml up -d --build --wait
docker compose -f compose.yaml -f compose.tunnel.yaml ps
curl --fail http://127.0.0.1:8080/healthz
```

Expect `garage-api` to be healthy, `cloudflared` running, and the health response to show `"mode":"tuya"`. In Cloudflare open the tunnel and choose **Routes → Add route → Published application**. Pick a hostname under your domain, for example `garage.example.com`. Choose service type **HTTP** and enter **garage-api:8080**. Docker resolves that name between the two containers. The host port stays bound to loopback and the tunnel connects outbound.

## 4. Switch Zepp and test recovery

1. On mobile data, open `https://garage.example.com/healthz` using your actual hostname. This checks reachability.
2. Under **Zepp → Garage settings**, enter the HTTPS base URL without `/healthz` and the garage app token. Open Garage on the watch to request the motor status.
3. Once any outstanding commands have settled, stop the old laptop tunnel and bridge. For live operation set `GARAGE_LIVE_COMMANDS_ENABLED=true` on the server and rerun the Compose `up` command above. Reopen Garage and look for the green readiness dot. Perform the first movement test in sight of the door.
4. At a convenient time, reboot the server and check the same URL from the phone with the laptop off. Both containers use `restart: unless-stopped`. Leave the server powered, awake, and online.

## Updates and backups

From the repository root run `git pull --ff-only`, then `docker compose -f compose.yaml -f compose.tunnel.yaml pull cloudflared` and the Compose `up` command in step 3. Check local health and mobile access afterward. To investigate a failed connection use `docker compose -f compose.yaml -f compose.tunnel.yaml logs --tail=50 cloudflared` privately.

Keep private backups of both environment files and the `garage-journal` named volume. The volume holds the SQLite command journal. For a consistent filesystem backup, stop the bridge while copying the volume, then bring the stack back up. Preserve the volume during updates.
