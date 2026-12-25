# 嘉立创 EDA 专业版扩展：PCB 3D 焊接助手 · 一键导出 (`.eext`)

纯嘉立创 EDA 专业版官方扩展包（**无需安装任何 Chrome 插件，也无需开启「外部交互」权限**），同时支持 **嘉立创 EDA 专业版网页端 (`pro.lceda.cn` / `pro.easyeda.com`)** 与 **桌面客户端**。

点一次菜单即可把当前 PCB 所需的 **4 个核心文件** 全部导出并自动打包为单个压缩包 `PCB3D_<PCB名>_<日期>.zip`：

1. **Gerber 制板文件**（`Gerber_*.zip`，自动附带钻孔与 `FlyingProbeTesting.json` 飞针焊盘数据）
2. **3D 元件模型**（默认 `OBJ` 压缩包以保留最全元件模型，也支持 `STEP` 或快速不含 3D 导出）
3. **BOM 物料清单**（`BOM_*.csv`）
4. **贴片坐标文件**（`PickAndPlace_*.csv`，毫米单位）

将保存下来的单个 `.zip` 直接拖入 **[PCB 3D 焊接助手](https://lcff0614.github.io/lceda-3d-ibom/)** 即可一键加载渲染！

---

## 安装步骤（30 秒完成）

1. 获取安装包：`lceda-extension/release/lceda-3d-ibom-exporter_v2.0.0.eext`
2. 打开嘉立创 EDA 专业版（网页版 `https://pro.lceda.cn/editor` 或客户端）。
3. 顶部菜单点击：**高级 → 扩展管理器**（V2 版本为 **设置 → 扩展 → 扩展管理器**）。
4. 点击 **「导入」**，选择 `lceda-3d-ibom-exporter_v2.0.0.eext`。
5. 切到 **「已安装」** 列表，确认已开启 **「启用」**（建议勾选 **「显示在顶部菜单」**，无需开启「外部交互」）。

---

## 使用方法

在任意打开的 **PCB 画布** 中，点击顶部菜单 **「PCB 3D 导出」**：

- **⚡ 一键导出 4 合 1 压缩包 (OBJ，推荐)**：自动导出 Gerber（含飞针焊盘）+ 3D OBJ + BOM + 坐标，合并保存为 `PCB3D_<PCB名>_<日期>.zip`。
- **一键导出 4 合 1 压缩包 (STEP)**：同上，3D 模型改用 `.step` 格式。
- **快速导出 (不含 3D：Gerber + BOM + 坐标)**：跳过 3D 模型，1–2 秒极速出包。
- **自定义导出面板...**：打开内嵌小窗，可自由勾选导出项、查看每步文件大小、选择单包 ZIP 或分文件保存、导出后自动打开 3D 焊接助手网页。
- **打开 PCB 3D 焊接助手 ↗**：一键在浏览器打开 `https://lcff0614.github.io/lceda-3d-ibom/`。

---

## 重新打包（开发者）

修改 `lceda-extension/src/index.js`、`iframe/index.html` 或 `extension.json` 后，在仓库根目录运行：

```bash
node lceda-extension/scripts/build-eext.mjs
```

产物将输出到 `lceda-extension/release/lceda-3d-ibom-exporter_v2.0.0.eext`。
