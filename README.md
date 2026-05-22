# UAV GeoSOT Web API Demo

这是一个独立的网页端 API 原型，用于验证“用户在网页端绘制任务区域，后端生成 GeoSOT 网格并完成无人机路径规划”的发布思路。

## 已实现功能

- 用户在地图上绘制任务区域。
- 用户可绘制道路、水域、禁飞区等要素。
- 可设置 GeoSOT 显示层级、飞行高度、飞行速度、道路权重、水域权重。
- 后端提供 API 生成网格、写入权重、过滤禁飞区。
- 后端提供 A* 与 Dijkstra 基线路径规划。
- 前端渲染网格、权重、禁飞区、规划航线和结果指标。
- 右上角浮动面板集中显示 API 操作按钮和关键指标。
- 起点/终点采用专门落点模式，点击网格时优先设置起点或终点；普通模式下点击网格查看属性。
- 前端使用 Cesium 三维地图，可设置飞行高度和高度带，从侧面查看路径走廊和高度占用关系。
- 服务端加入基础安全控制：CSP 安全头、CORS 白名单、API 限流、请求体大小限制和几何输入规模限制。

## 界面预览

### 任务区域与约束要素绘制

![任务区域与约束要素绘制](./public/preview-drawing.png)

### GeoSOT 网格生成与权重赋值

![GeoSOT 网格生成与权重赋值](./public/preview-grid.png)

### 路径规划与走廊渲染

![路径规划与走廊渲染](./public/preview-route.png)

## 项目结构

```text
.
├── server.js                 # Express 服务入口，提供网页静态资源、GeoSOT 网格生成和路径规划 API
├── public                    # 前端页面资源，由同一个 Node 服务直接托管
│   ├── index.html            # 网页入口
│   ├── app.js                # Cesium 地图交互、绘制工具、API 调用和结果渲染逻辑
│   ├── styles.css            # 页面布局与交互样式
│   ├── cesium-config.js      # Cesium 相关公开配置
│   ├── preview-drawing.png   # README 预览图：任务区域与约束要素绘制
│   ├── preview-grid.png      # README 预览图：GeoSOT 网格生成与权重赋值
│   └── preview-route.png     # README 预览图：路径规划与走廊渲染
├── package.json              # 项目脚本、Node 版本和运行依赖
├── package-lock.json         # npm 依赖锁定文件，保证部署环境依赖一致
├── render.yaml               # Render 平台部署配置
├── DEPLOYMENT.md             # Render、Railway 和 VPS 部署说明
├── .env.example              # 环境变量示例，不包含真实密钥
├── .gitignore                # Git 忽略规则
└── README.md                 # 项目说明文档
```

该项目采用单进程结构，`server.js` 同时承担静态网页托管和后端 API 服务；`public/` 目录只保存前端展示与交互代码，不需要单独部署前端工程。运行或部署时，Node 服务启动后即可同时访问网页和接口。

## 运行方式

```bash
cd ~/Desktop/uav-geosot-web-api
npm install
npm start
```

浏览器访问：

```text
http://127.0.0.1:8088
```

发布到服务器时可参考 [DEPLOYMENT.md](./DEPLOYMENT.md)。该项目是单进程 Node 服务，网页和 API 由同一个服务提供，不需要单独部署前端。

## API

### 健康检查

```http
GET /api/health
```

### 查询支持层级

```http
GET /api/levels
```

### 生成 GeoSOT 网格

```http
POST /api/geosot/generate
```

请求体示例：

```json
{
  "level": 21,
  "polygon": {
    "type": "Polygon",
    "coordinates": [
      [
        [118.785, 31.912],
        [118.795, 31.912],
        [118.795, 31.920],
        [118.785, 31.920],
        [118.785, 31.912]
      ]
    ]
  },
  "features": [],
  "rules": {
    "roadWeight": 3,
    "waterWeight": 5,
    "roadBufferMeters": 20
  }
}
```

### 路径规划

```http
POST /api/route/plan
```

请求体在网格生成参数基础上增加起点、终点和算法参数：

```json
{
  "level": 21,
  "polygon": "...GeoJSON Polygon...",
  "features": [],
  "start": [118.786, 31.913],
  "end": [118.794, 31.919],
  "options": {
    "speed": 12,
    "algorithm": "astar"
  }
}
```

## 当前原型边界

- 当前版本用于验证 Web API 服务化流程，采用前端绘制要素作为输入，不依赖原系统数据库。
- 路径规划采用三维六邻域，不走水平对角线；后续可继续扩展到时间窗占用与动态重规划。
- 网格生成采用度、分、秒层级对齐方式，适合 Web 原型验证；后续若要严格工程发布，可替换为完整 GB/T 40087 GeoSOT 编码模块。
- 路径结果暂存在内存中，服务重启后结果会清空；正式部署时应接入数据库。

## 发布安全建议

- 生产环境建议通过 HTTPS 反向代理发布，只开放必要端口。
- 生产环境需要设置 `NODE_ENV=production`。
- 设置 `ALLOWED_ORIGINS` 为正式域名，例如：

```bash
ALLOWED_ORIGINS=https://your-domain.example npm start
```

- 不要在前端代码中写入私有 API Key、数据库密码或个人账号信息。
- 如果允许用户保存任务、结果或共享链接，需要增加登录鉴权和数据库持久化。
