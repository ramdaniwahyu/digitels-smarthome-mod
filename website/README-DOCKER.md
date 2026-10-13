# EngineeringTUS - Docker Deployment Guide

## Prerequisites
- Docker installed on Ubuntu Server
- Docker Compose installed
- Git access to clone the project

## Services Overview

| Service | Port | Description |
|---------|------|-------------|
| Nginx | 80, 443 | Frontend + Reverse Proxy |
| Backend API | 3001 | Node.js API Server |
| Mosquitto | 1883 | MQTT Broker |

## Quick Start

### 1. Clone or Copy Project
```bash
# If using git
git clone <repository-url> digitels-smarthome
cd digitels-smarthome/website

# Or copy the website folder from your local machine
scp -r ./website user@your-server:/home/user/
ssh user@your-server
cd website
```

### 2. Prepare Files for Docker Build

Copy the root package.json to package-lock.json for Docker:
```bash
cp package.json package-lock.json
```

### 3. Build and Start All Services

```bash
# Build images and start all services
docker-compose up -d --build

# Check status
docker-compose ps

# View logs
docker-compose logs -f
```

### 4. Verify Services

```bash
# Check Nginx (Frontend)
curl http://localhost/

# Check Backend Health
curl http://localhost/api/health

# Check MQTT
docker-compose exec mosquitto mosquitto_sub -t "test" -C 1
```

## Service Management

### Start/Stop Services
```bash
# Stop all services
docker-compose down

# Start services
docker-compose up -d

# Restart a specific service
docker-compose restart backend

# Rebuild and restart
docker-compose up -d --build backend
```

### View Logs
```bash
# All services
docker-compose logs -f

# Specific service
docker-compose logs -f backend
docker-compose logs -f nginx
docker-compose logs -f mosquitto
```

## Configuration

### Backend Environment
The backend reads configuration from `backend/env.js`. Edit this file to configure:
- MQTT Broker URL
- PocketBase connection
- Room configurations

### Nginx
Static files should be placed in `nginx/html/`. The backend serves the frontend at `/` and API at `/api/`.

### MQTT
Configuration is in `mosquitto/config/mosquitto.conf`. Default allows anonymous access on port 1883.

## Data Persistence

Data is stored in Docker volumes:
- `./backend/data/` - Backend data (lamp mappings, etc.)
- `./mosquitto/data/` - MQTT persistence
- `./mosquitto/log/` - MQTT logs

## Troubleshooting

### Backend won't start
```bash
# Check backend logs
docker-compose logs backend

# Common issues:
# - Port 3001 already in use
# - MQTT broker not ready (depends_on should handle this)
```

### Nginx 502 Bad Gateway
```bash
# Check backend is healthy
curl http://localhost/api/health

# Check backend logs
docker-compose logs backend
```

### MQTT Connection Issues
```bash
# Check Mosquitto is running
docker-compose ps mosquitto

# Test MQTT connection
docker-compose exec mosquitto mosquitto_pub -t "test" -m "hello"
```

## Updating

```bash
# Pull latest code
git pull

# Rebuild and restart
docker-compose up -d --build
```

## Development Mode (Local)

For local development without Docker:
```bash
# Backend only
npm run start:backend

# Frontend (requires backend running)
npm run dev:frontend
```
