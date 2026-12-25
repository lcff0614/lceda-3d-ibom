# 嘉立创 EDA 一键导出助手（Chrome 浏览器扩展）

专为 **嘉立创 EDA 专业版网页端 (`pro.lceda.cn` / `pro.easyeda.com`)** 与 **PCB 3D 焊接助手 (`lceda-3d-ibom`)** 打造的 Chrome Manifest V3 扩展。

一键导出 **Gerber（含钻孔与飞针焊盘） + 3D 元件模型 (OBJ/STEP) + BOM (CSV) + 坐标文件 (CSV, mm)**，自动打包为单个 `.zip`，并可直接打开 PCB 3D 焊接助手自动导入，无需手动反复点击菜单和二次拖拽！

---

## 安装步骤（免构建，直接加载）

1. 切换到本分支（`feat/lceda-chrome-extension`）或下载 `chrome-extension/` 目录到本地。
2. 在 Chrome / Edge 地址栏打开：`chrome://extensions/`（Edge 为 `edge://extensions/`）。
3. 打开右上角 **「开发者模式」** 开关。
4. 点击左上角 **「加载已解压的扩展程序」**，选择本仓库中的 `chrome-extension` 文件夹即可完成安装。

---

## 三种导出方式（按推荐程度排序）

### 方式 1：永久真一键导出（推荐，一次性安装伴侣桥接 `.eext`）

由于嘉立创 EDA 专业版网页端将官方 `eda` API 封装在内部扩展沙箱中，首次在嘉立创网页端安装一次内置的轻量桥接包（仅 7 KB）即可打通 Chrome 扩展与官方 API：

1. 打开 `https://pro.lceda.cn/editor`，点击右下角 **「3D 焊接导出」** 浮窗（或浏览器右上角扩展图标）。
2. 点击 **「下载桥接 .eext」**，保存 `lceda-3d-ibom-bridge_v1.1.0.eext`。
3. 在嘉立创 EDA 专业版顶部菜单依次点击：**高级 → 扩展管理器 → 导入**，选择刚才下载的 `.eext` 并启用（无需额外外部服务，开启启用开关即可）。
4. 刷新一下页面（或点击顶部菜单 **PCB 3D 导出 → 连接 / 激活 Chrome 插件桥接**），状态徽章变为绿色 **「桥接已就绪」**。
5. 以后打开任意 PCB 画布，点击 **「⚡ 一键导出当前 PCB 全部文件」**，自动完成：
   - 导出 `Gerber_*.zip`（自动开启 `flyingProbeTestingFile`，提供精确焊盘轮廓）
   - 导出 `3D_*.zip`（默认 OBJ 格式保留最全元件模型，也可切换 STEP）
   - 导出 `BOM_*.csv`
   - 导出 `PickAndPlace_*.csv`（毫米单位）
   - 自动打包为单个 `PCB3D_<工程名>_<日期>.zip` 下载到本地
   - 自动打开 **PCB 3D 焊接助手** 并直接导入显示 3D PCB！

### 方式 2：免装 `.eext` — 一键运行脚本模式

不想在嘉立创内安装 `.eext` 时：

1. 在 PCB 画布点击扩展里的 **「复制一键脚本」**。
2. 在嘉立创顶部菜单点击 **高级 → 运行脚本**，粘贴并点击运行。
3. 脚本会调用官方 API 导出全部 4 项文件，并通过 `BroadcastChannel` 直接回传给 Chrome 扩展，自动打包下载并直达 3D 焊接助手。

### 方式 3：免装 `.eext` — 智能下载收集器模式

保持扩展开启，直接像平时一样在嘉立创菜单依次点击导出 Gerber / 3D / BOM / 坐标：

- Chrome 扩展会自动在页面拦截识别这 4 个导出文件并在浮窗打勾（`✓ 4/4`）。
- 集齐后点击 **「直达 3D 焊接助手」** 或 **「打包下载 ZIP」** 即可合并发送。

---

## 配置项说明

点击浏览器右上角扩展图标可自定义：

- **PCB 3D 焊接助手地址**：默认 `https://lcff0614.github.io/lceda-3d-ibom/`，也支持改为本地开发地址（如 `http://localhost:5173/`）。
- **3D 模型格式**：`OBJ`（默认，嘉立创元件模型最完整）或 `STEP`。
- **本地保存方式**：合并为单个 `.zip`（推荐，拖入一次即可）或分别保存 4 个文件。
- **Gerber 包含飞针焊盘数据**：默认开启，使 3D 焊接助手精确还原所有器件焊盘与通孔高亮形状。

---

## 重新打包伴侣 `.eext`（开发者）

如修改了 `chrome-extension/bridge-eext/src/index.js` 或 `extension.json`，在仓库根目录运行：

```bash
node chrome-extension/scripts/build-eext.mjs
```
