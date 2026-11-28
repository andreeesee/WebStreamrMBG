# Self-Hosting WebStreamrMBG on Oracle Cloud Free Tier (ARM64)

This guide provides step-by-step instructions for deploying WebStreamrMBG on an **Oracle Cloud Always Free Ampere A1 (ARM64)** instance using Docker and Docker Compose.

---

## 1. Create Your Oracle Cloud ARM64 Instance

Oracle Cloud Infrastructure (OCI) offers an **Always Free** tier that includes up to 4 OCPUs and 24 GB of RAM on Ampere A1 Compute (ARM64).

1. Log into your [Oracle Cloud Console](https://cloud.oracle.com/).
2. Navigate to **Compute** > **Instances** > **Create Instance**.
3. Configure the following:
   - **Image**: `Canonical Ubuntu 24.04` (or `Ubuntu 22.04` / `Debian 12`)
   - **Shape**: `Ampere (VM.Standard.A1.Flex)`
   - **OCPUs**: 1 to 4 (e.g. 2 OCPUs, 12 GB RAM is plenty)
   - **Networking**: Assign a public IPv4 address.
   - **Add SSH keys**: Upload or paste your public SSH key (`id_rsa.pub` or `id_ed25519.pub`).
4. Click **Create** and wait for the instance status to turn **Running**. Note your **Public IP Address**.

---

## 2. Configure Oracle Cloud Security List (Ingress Rules)

By default, Oracle Cloud's Virtual Cloud Network (VCN) blocks all incoming traffic except SSH (port 22).

1. In the instance details, click on your **Subnet** (under Primary VNIC).
2. Click on the **Default Security List for your VCN**.
3. Click **Add Ingress Rules**:
   - **Source CIDR**: `0.0.0.0/0`
   - **IP Protocol**: `TCP`
   - **Destination Port Range**: `80, 443, 51546`
   - **Description**: `WebStreamrMBG HTTP/HTTPS and direct port`
4. Click **Add Ingress Rules**.

---

## 3. Configure Ubuntu Host Firewall (Important!)

> [!WARNING]
> Oracle Cloud's official Ubuntu images come with strict `iptables` rules that reject inbound connections by default, even if the OCI Security List allows them.

SSH into your Oracle VPS:
```bash
ssh ubuntu@YOUR_VPS_IP
```

Allow ports 80, 443, and 51546 in iptables:
```bash
# Allow HTTP, HTTPS, and WebStreamr port
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 51546 -j ACCEPT

# Persist the rules across reboots
sudo apt-get update && sudo apt-get install -y iptables-persistent
sudo netfilter-persistent save
```

---

## 4. Install Docker & Docker Compose on Ubuntu ARM64

Run the official Docker convenience script:
```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo usermod -aG docker $USER
```

Log out and back in for group membership to take effect:
```bash
exit
ssh ubuntu@YOUR_VPS_IP
```

Verify Docker installation on ARM64:
```bash
docker compose version
docker info | grep Architecture
# Should output: aarch64
```

---

## 5. Clone and Configure WebStreamrMBG

1. Clone your repository:
   ```bash
   git clone https://github.com/andreeesee/WebStreamrMBG.git
   cd WebStreamrMBG
   ```

2. Create your environment configuration file:
   ```bash
   cp .env.example .env
   nano .env
   ```

3. **Get your TMDB Read Access Token (Required)**:
   - Go to [TheMovieDatabase (TMDB)](https://www.themoviedb.org/).
   - Create a free account and go to **Settings** > **API**.
   - Request an API Key (choose "Developer").
   - Copy the **API Read Access Token** (the long JWT token).
   - Paste it in `.env`:
     ```env
     TMDB_ACCESS_TOKEN=eyJhbGciOi...
     ```

4. If you have a custom domain (e.g., `addon.yourdomain.com` or DuckDNS):
   ```env
   DOMAIN=addon.yourdomain.com
   ```

---

## 6. Run WebStreamrMBG

### Option A: Standard Direct Port (HTTP)
Run WebStreamrMBG on port 51546:
```bash
docker compose up -d --build webstreamr
```
Verify the container is healthy:
```bash
docker compose ps
curl http://localhost:51546/ready
# Output: {"status":"ok"}
```
You can now access: `http://YOUR_VPS_IP:51546/configure`

---

### Option B: With Automatic HTTPS via Caddy (Recommended)
> [!NOTE]
> Modern Stremio clients (Web, Android TV, Samsung, LG webOS) require HTTPS add-on URLs.

1. Ensure your domain's DNS A record points to `YOUR_VPS_IP`.
2. In `.env`, set `DOMAIN=addon.yourdomain.com`.
3. Start WebStreamrMBG together with Caddy:
   ```bash
   docker compose --profile caddy up -d --build
   ```
Caddy will automatically obtain and renew a free Let's Encrypt TLS certificate. You can access: `https://addon.yourdomain.com/configure`.

---

### Option C: With Cloudflare Tunnel (No Open Ports Needed)
If you prefer not to expose public ports on your VPS:
1. Create a Cloudflare Tunnel in Cloudflare Zero Trust.
2. Direct traffic for `addon.yourdomain.com` to `http://localhost:51546`.
3. Run `docker compose up -d --build webstreamr`.

---

## 7. Enabling Companion Services (Optional)

### MediaFlow Proxy
MediaFlow Proxy unlocks hosters like VOE, Streamtape, FileMoon, and LuluStream that enforce IP matching:
```bash
# Start WebStreamr with MediaFlow Proxy:
docker compose --profile mediaflow up -d
```
Then enter your MediaFlow Proxy URL (`http://YOUR_VPS_IP:8888`) and password on the WebStreamrMBG configuration page.

### FlareSolverr
To bypass Cloudflare anti-bot checks on specific sources:
```bash
# Start WebStreamr with FlareSolverr:
docker compose --profile flaresolverr up -d
```
Uncomment `FLARESOLVERR_ENDPOINT=http://flaresolverr:8191` in `.env` and restart.

---

## 8. Add to Stremio

1. Open `https://YOUR_DOMAIN/configure` (or `http://YOUR_VPS_IP:51546/configure`) in your browser.
2. Configure your languages, exclusions, and options.
3. Click **Install**. Stremio will open and prompt you to install the add-on.

---

## 9. Maintenance & Useful Commands

- **View live logs**:
  ```bash
  docker compose logs -f webstreamr
  ```
- **Restart the add-on**:
  ```bash
  docker compose restart webstreamr
  ```
- **Update to the latest version**:
  ```bash
  git pull
  docker compose build webstreamr
  docker compose up -d webstreamr
  ```
- **Clear cache**:
  ```bash
  docker compose exec webstreamr rm -rf /app/cache/*
  docker compose restart webstreamr
  ```
