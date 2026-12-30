# 卖出记录 · 个人独立记账（Render 部署版）

Node.js 单进程服务 + SQLite 文件存储，无需外部数据库，部署到 Render 免费套餐即可。

## 部署步骤

1. 把本目录推到 GitHub 仓库（例如 `sales-ledger`）
2. 打开 https://dashboard.render.com → **New** → **Blueprint**（或 Web Service）
3. 选择仓库，Render 会读取 `render.yaml` 自动配置
4. 部署完成得到 `https://sales-ledger-xxxx.onrender.com` 地址
5. 手机、电脑浏览器打开即可用

## 访问密码

默认 `mairuzhang2026`。在 Render 控制台的 Environment 里改 `ACCESS_PASSWORD` 即可。

## 本地运行

```bash
node server.js          # 默认 http://localhost:8787
PORT=8790 node server.js
```

## 数据存储

- SQLite 文件：`data/sales-ledger.db`（可用 `DB_PATH` 指定）
- ⚠️ Render 免费套餐没有持久磁盘，重新部署时文件系统会重置，数据可能丢失。
  建议定期在页面「明细 → 导出 CSV」备份；或升级为付费磁盘 / 改用外部数据库。

## 免费套餐说明

- 免费 Web Service：无访问 15 分钟后休眠，下次访问首次唤醒约 30 秒
- 每月 750 实例小时
- 免费 Postgres 30 天后过期（本服务未用）
