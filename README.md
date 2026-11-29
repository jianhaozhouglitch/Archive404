# 第404号档案馆（Archive 404）

基于 Three.js 与 `@sparkjsdev/spark`（3D Gaussian Splatting）构建的 Web 3D / WebXR 交互式艺术展馆。

## 场景结构

- **主展厅（白色展厅 / 终章暖木展厅）**：[index.html](index.html)、`gallery/`
- **第一阶段 · 梵高的房间**：`room/`
- **第二阶段 · 戈尔康达**：`golconda/`
- **第三阶段 · 最后一杯咖啡（夜游者）**：`cafe/`
- **公共交互与渲染模块**：`shared/`（视角控制、物理脚步与交互音效、3DGS 画质管理、跨章节归档状态）

## 本地运行

1. 直接克隆本仓库（全部 3DGS 点云已转换为轻量 `.spz` 格式，无需额外安装 Git LFS）：
   ```bash
   git clone https://github.com/jianhaozhouglitch/Archive404.git
   ```
2. 确保已安装 Node.js（建议 v18+），在项目根目录运行：
   ```bash
   node server.mjs
   ```
   或直接双击 `Start.cmd`，在支持 WebGL 2 的浏览器（Chrome / Edge）中打开 `http://127.0.0.1:4040/` 即可游玩；也可直接通过 GitHub Pages 在线访问。
