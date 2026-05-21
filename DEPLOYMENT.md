# Deployment Guide

This project is a single Node.js web service. It serves the Cesium web page and the API from the same process, so deployment only needs one web service.

## Recommended option: Render

1. Push this folder to a new GitHub repository.
2. Open Render and create a new Web Service from that repository.
3. Use these settings:
   - Runtime: Node
   - Build command: `npm ci`
   - Start command: `npm start`
   - Health check path: `/api/health`
4. Set environment variables:
   - `NODE_ENV=production`
   - `ALLOWED_ORIGINS=https://your-render-domain.onrender.com`
5. After deployment, open the Render URL in a browser.

If using `render.yaml`, update `ALLOWED_ORIGINS` to the actual Render domain after the first deployment.

## Railway

1. Push this folder to a new GitHub repository.
2. Create a Railway project from the repository.
3. Railway will inject `PORT`; keep the start command as `npm start`.
4. Set:
   - `NODE_ENV=production`
   - `ALLOWED_ORIGINS=https://your-railway-domain.up.railway.app`

## VPS

```bash
git clone <repo-url>
cd uav-geosot-web-api
npm ci --omit=dev
NODE_ENV=production ALLOWED_ORIGINS=https://your-domain.example PORT=8088 npm start
```

Use Nginx or Caddy to provide HTTPS and reverse proxy traffic to the local Node port.

## Checks

```bash
npm run check
curl http://127.0.0.1:8088/api/health
```

Expected health response:

```json
{"ok":true,"service":"uav-geosot-web-api"}
```
