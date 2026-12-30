# First install

Set up the whole system on an empty Ubuntu server. If the server already runs a store, use [Updating](updating.md) instead.

**You need:** Ubuntu Server 22.04 or newer with `sudo`, 4 GB of memory, 20 GB of free disk space, and a domain with these names pointing to the server:

| Name | App |
| --- | --- |
| `api.yourdomain.com` | Backend API |
| `pos.yourdomain.com` | POS |
| `inventory.yourdomain.com` | Inventory |
| `admin.yourdomain.com` | Super Admin |

Everywhere below, replace `yourdomain.com`, `yourusername`, and the values that start with `CHANGE_THIS`.

## 1. Prepare the server

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git docker.io docker-compose-v2 fail2ban
sudo systemctl enable --now docker fail2ban
sudo usermod -aG docker $USER
```

Sign out and in again, then check that both of these answer:

```bash
docker run --rm hello-world
docker compose version
```

Open only the ports that are needed:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Sign in to the server with an SSH key, then turn off passwords and root in `/etc/ssh/sshd_config` (`PasswordAuthentication no`, `PermitRootLogin no`) and run `sudo systemctl restart ssh`. Keep the current connection open until a new one works.

If the server is behind a router, forward ports 80 and 443 to it, and nothing else.

## 2. Get the code

```bash
mkdir -p ~/production/nginx/conf.d ~/production/postgres-data ~/production/backups
cd ~/production
git clone YOUR_REPOSITORY_URL pos-system
```

Everything lives in `~/production`. The code is in `pos-system`, and the database is in `postgres-data`.

## 3. Tell the apps where the API is

The address is built into the apps, so it has to be set **before** building them. After changing it, build them again.

```bash
for app in pos inventory super-admin; do
  echo 'NEXT_PUBLIC_API_URL=https://api.yourdomain.com' > pos-system/apps/$app/.env.production
done
```

## 4. Dockerfiles

**Backend.** Save this as `pos-system/apps/backend-api/Dockerfile`:

```dockerfile
FROM node:20-alpine AS builder

WORKDIR /app

# Copy root package files
COPY package*.json ./

# Copy all workspace package.json files
COPY apps/backend-api/package*.json ./apps/backend-api/
COPY packages/shared-types/package*.json ./packages/shared-types/
COPY packages/shared-utils/package*.json ./packages/shared-utils/

# Install all dependencies
RUN npm install

# Copy shared packages source code
COPY packages/shared-types ./packages/shared-types
COPY packages/shared-utils ./packages/shared-utils

# Build shared packages
WORKDIR /app/packages/shared-types
RUN npm run build || true

WORKDIR /app/packages/shared-utils
RUN npm run build || true

# Copy backend source code
WORKDIR /app
COPY apps/backend-api ./apps/backend-api

# Build backend application
WORKDIR /app/apps/backend-api
RUN npm run build

# Production stage
FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY apps/backend-api/package*.json ./apps/backend-api/
COPY packages/shared-types/package*.json ./packages/shared-types/
COPY packages/shared-utils/package*.json ./packages/shared-utils/

# Install only production dependencies
RUN npm install --production

# Copy built shared packages from builder
COPY --from=builder /app/packages/shared-types ./packages/shared-types
COPY --from=builder /app/packages/shared-utils ./packages/shared-utils

# Copy built application
COPY --from=builder /app/apps/backend-api/dist ./apps/backend-api/dist

# Create uploads directory
RUN mkdir -p apps/backend-api/uploads/receipts

WORKDIR /app/apps/backend-api

EXPOSE 3000

CMD ["node", "dist/main"]
```

**The three web apps** use the same file. Save this as `~/production/Dockerfile.app`:

```dockerfile
FROM node:20-alpine AS builder

WORKDIR /app

# Copy root package files
COPY package*.json ./

# Copy all workspace package.json files
COPY apps/APP_NAME/package*.json ./apps/APP_NAME/
COPY packages/shared-types/package*.json ./packages/shared-types/
COPY packages/shared-utils/package*.json ./packages/shared-utils/

# Install all dependencies
RUN npm install

# Copy shared packages source code
COPY packages/shared-types ./packages/shared-types
COPY packages/shared-utils ./packages/shared-utils

# Build shared packages
WORKDIR /app/packages/shared-types
RUN npm run build || true

WORKDIR /app/packages/shared-utils
RUN npm run build || true

# Copy app source code
WORKDIR /app
COPY apps/APP_NAME ./apps/APP_NAME

# Build the app
WORKDIR /app/apps/APP_NAME
RUN npm run build

# Production stage
FROM node:20-alpine

WORKDIR /app

# Copy package files
COPY package*.json ./
COPY apps/APP_NAME/package*.json ./apps/APP_NAME/
COPY packages/shared-types/package*.json ./packages/shared-types/
COPY packages/shared-utils/package*.json ./packages/shared-utils/

# Install production dependencies
RUN npm install --production

# Copy built shared packages from builder
COPY --from=builder /app/packages/shared-types ./packages/shared-types
COPY --from=builder /app/packages/shared-utils ./packages/shared-utils

# Copy built application
COPY --from=builder /app/apps/APP_NAME/.next ./apps/APP_NAME/.next
COPY --from=builder /app/apps/APP_NAME/public ./apps/APP_NAME/public
COPY --from=builder /app/apps/APP_NAME/package*.json ./apps/APP_NAME/

WORKDIR /app/apps/APP_NAME

EXPOSE 3000

CMD ["npm", "start"]
```

Then make one for each app:

```bash
for app in pos inventory super-admin; do
  sed "s/APP_NAME/$app/g" Dockerfile.app > pos-system/apps/$app/Dockerfile
done
```

## 5. Docker Compose

Create the network and the two secrets. Write the secrets down somewhere safe:

```bash
docker network create pos-network
openssl rand -hex 24   # database password
openssl rand -hex 48   # JWT secret
```

Save this as `~/production/docker-compose.yml`. The database password is in it twice, and both must be the same:

```yaml
services:
  # PostgreSQL Database
  postgres:
    image: postgres:15-alpine
    container_name: pos-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: pos_db
      POSTGRES_USER: pos_user
      POSTGRES_PASSWORD: CHANGE_THIS_STRONG_PASSWORD
    volumes:
      - ./postgres-data:/var/lib/postgresql/data
    networks:
      - pos-network
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U pos_user -d pos_db"]
      interval: 10s
      timeout: 5s
      retries: 5

  # Backend API (NestJS)
  backend:
    build:
      context: ./pos-system
      dockerfile: apps/backend-api/Dockerfile
    container_name: pos-backend
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      DATABASE_URL: postgresql://pos_user:CHANGE_THIS_STRONG_PASSWORD@postgres:5432/pos_db
      JWT_SECRET: CHANGE_THIS_LONG_RANDOM_SECRET_STRING
      JWT_EXPIRES_IN: 7d
      NODE_ENV: production
      PORT: 3000
    volumes:
      - ./pos-system/apps/backend-api/uploads:/app/apps/backend-api/uploads
    depends_on:
      postgres:
        condition: service_healthy
    networks:
      - pos-network

  # POS Application (Next.js)
  pos-app:
    build:
      context: ./pos-system
      dockerfile: apps/pos/Dockerfile
    container_name: pos-app
    restart: unless-stopped
    ports:
      - "3001:3000"
    environment:
      NODE_ENV: production
    depends_on:
      - backend
    networks:
      - pos-network

  # Inventory Application (Next.js)
  inventory-app:
    build:
      context: ./pos-system
      dockerfile: apps/inventory/Dockerfile
    container_name: inventory-app
    restart: unless-stopped
    ports:
      - "3002:3000"
    environment:
      NODE_ENV: production
    depends_on:
      - backend
    networks:
      - pos-network

  # Super Admin Application (Next.js)
  super-admin-app:
    build:
      context: ./pos-system
      dockerfile: apps/super-admin/Dockerfile
    container_name: super-admin-app
    restart: unless-stopped
    ports:
      - "3003:3000"
    environment:
      NODE_ENV: production
    depends_on:
      - backend
    networks:
      - pos-network

  # Nginx Reverse Proxy
  nginx:
    image: nginx:alpine
    container_name: pos-nginx
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./nginx/conf.d:/etc/nginx/conf.d
      - ./nginx/ssl:/etc/nginx/ssl
      - ./certbot/conf:/etc/letsencrypt
      - ./certbot/www:/var/www/certbot
    depends_on:
      - backend
      - pos-app
      - inventory-app
      - super-admin-app
    networks:
      - pos-network

networks:
  pos-network:
    external: true
```

If you choose your own password, characters such as `@ : / # % ?` must be written as codes inside `DATABASE_URL`: `@` is `%40`, `:` is `%3A`, `/` is `%2F`, `#` is `%23`, `%` is `%25`, and `?` is `%3F`. The passwords made above have none of these.

All settings of the backend are listed in [Getting started](../getting-started.md#3-settings).

## 6. Nginx

Save this as `~/production/nginx/conf.d/pos-system.conf`:

```nginx
# Upstream definitions
upstream backend {
    server backend:3000;
}

upstream pos {
    server pos-app:3000;
}

upstream inventory {
    server inventory-app:3000;
}

upstream admin {
    server super-admin-app:3000;
}

# Backend API Server
server {
    listen 80;
    server_name api.yourdomain.com;

    client_max_body_size 10M;

    location / {
        proxy_pass http://backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}

# POS Application Server
server {
    listen 80;
    server_name pos.yourdomain.com;

    location / {
        proxy_pass http://pos;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}

# Inventory Application Server
server {
    listen 80;
    server_name inventory.yourdomain.com;

    location / {
        proxy_pass http://inventory;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}

# Super Admin Application Server
server {
    listen 80;
    server_name admin.yourdomain.com;

    location / {
        proxy_pass http://admin;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

## 7. Start everything

A new database is empty, and in production the backend does not create the first tables by itself. Let it do that **once**:

```bash
cd ~/production
docker compose build
docker compose up -d postgres
docker compose run -d --name first-start -e TYPEORM_SYNCHRONIZE=true backend
docker logs -f first-start
```

Wait for `Backend API running` and press Ctrl+C, which only stops showing the log. Then remove this first container:

```bash
docker rm -f first-start
```

Do not add `TYPEORM_SYNCHRONIZE` to `docker-compose.yml`: with it, a later update could change or remove columns that hold data.

Now start everything and create the Super Admin account:

```bash
docker compose up -d
docker compose ps
docker compose exec backend npm run seed:prod
```

Every service should be `running`. The account's email and password are at the top of [seed.ts](../../apps/backend-api/src/seed.ts). **Change the password right after signing in for the first time**, because everybody who can read the code can read it.

Check that all four answer with `200` or `307`:

```bash
for name in api pos inventory admin; do
  curl -s -o /dev/null -w "$name %{http_code}\n" http://$name.yourdomain.com
done
```

## 8. HTTPS

POS only works offline over HTTPS, so do not skip this.

```bash
sudo apt install -y certbot
cd ~/production
docker compose stop nginx
for name in api pos inventory admin; do
  sudo certbot certonly --standalone -d $name.yourdomain.com
done
sudo mkdir -p certbot/conf
sudo cp -a /etc/letsencrypt/. certbot/conf/
```

In `nginx/conf.d/pos-system.conf`, replace each of the four `server` blocks with two: one for HTTPS and one that sends visitors there. For the API:

```nginx
# Backend API - HTTPS
server {
    listen 443 ssl http2;
    server_name api.yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/api.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.yourdomain.com/privkey.pem;

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers on;
    ssl_ciphers 'ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256';

    client_max_body_size 10M;

    location / {
        proxy_pass http://backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}

# HTTP to HTTPS redirect
server {
    listen 80;
    server_name api.yourdomain.com;
    return 301 https://$server_name$request_uri;
}
```

For the other three, change the name in all four places and the `proxy_pass` (`http://pos`, `http://inventory`, `http://admin`). Then:

```bash
docker compose start nginx
docker compose exec nginx nginx -t
```

### Renew the certificates

They last 90 days. Save this as `~/production/renew-certs.sh`:

```bash
#!/bin/bash
cd /home/yourusername/production || exit 1
docker compose stop nginx
certbot renew
# Nginx reads this copy, so a renewed certificate has to be copied too.
cp -a /etc/letsencrypt/. certbot/conf/
docker compose start nginx
```

It has to run as root, so use root's schedule:

```bash
chmod +x ~/production/renew-certs.sh
sudo crontab -e
```

Add this line, which runs it on the 1st and 15th at 3 AM. The sites are away for a few seconds:

```
0 3 1,15 * * /home/yourusername/production/renew-certs.sh >> /home/yourusername/production/certbot-renewal.log 2>&1
```

## 9. Before opening the store

- [ ] The Super Admin password is changed
- [ ] The [nightly backup](updating.md#backup) is set up, and a copy goes to another place
- [ ] A [restore](updating.md#restore) was tried once
- [ ] The [security checklist](operations.md#security-checklist) is done
- [ ] A test sale works on the real register, also with the internet off
