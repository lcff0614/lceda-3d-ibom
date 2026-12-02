# lceda-3d-ibom — PCB 3D 焊接辅助查询系统

纯前端零后端架构（Vite + React + TypeScript + Three.js + Zustand）实现的 **嘉立创 EDA 3D 交互式焊接助手**。只需将嘉立创 EDA 导出的 3 个标准文件直接拖入浏览器，所有解析、坐标映射、3D 渲染和焊接进度持久化都在本地内存完成，保护图纸隐私，并可直接部署到 GitHub Pages 或离线运行。

## 核心功能

- **零配置拖拽导入与自动编码清洗**
  - 按文件后缀、ZIP 内容、Gerber X2 属性及表头特征自动嗅探识别 **`Gerber.zip`**（或散落 `.GTL/.GBL/.GTS/.GBS/.GTO/.GBO/.GKO/.DRL`）、**`OBJ.zip`**（或散落 `OBJ + MTL + 贴图`）、`BOM_*.csv`、`PickAndPlace_*.csv`。
  - 支持直接拖入打包了全部文件的单个 `.zip`。
  - 自动解码 `UTF-16LE`、`UTF-8-BOM`、`UTF-8` 与 `GB18030/GBK`，自动标准化 `mm` / `mil` / `in` 坐标单位并展开合并位号（如 `C1,C2,C3`）。
- **纯前端 Gerber 真实制板还原 + PCB 颜色/工艺自由切换**
  - 内置 Gerber RS-274X（含 Aperture Macros、G36/G37 覆铜区、圆弧与极性）与 Excellon 钻孔解析器，1:1 还原真实板框、异形焊盘、铜皮走线、精准丝印与钻孔，并与坐标文件自动毫米级对齐。
  - 支持随时手动切换 **PCB 阻焊颜色**（嘉立创蓝 / 经典绿 / 哑光黑 / 极光白 / 中国红 / 尊贵紫 / 明快黄 / 自定义色盘）、**表面工艺**（沉金 ENIG / 喷锡 HASL）以及**铜皮/焊盘/丝印/钻孔图层显隐**。
- **嘉立创 3D 元件模型叠加 (.step / OBJ.zip) + 联网补齐 / 留空策略**
  - 内置按需懒加载的 `occt-import-js` (OpenCascade WASM)，支持直接在浏览器解析嘉立创导出的 `.step / .stp`（保留多面颜色与金属质感）及 `OBJ.zip`。
  - 同时导入 **`Gerber.zip + .step`**（或 `OBJ.zip`）时，自动识别并隐藏 `.step/OBJ` 自带的原始光板，让嘉立创真实 3D 元件直接叠加在可自由换色的高清 Gerber 板上。
  - 对于缺失 3D 模型的器件，支持在 **「留空（仅焊盘高亮）」** 与 **「联网补齐标准封装（开源 KiCad 3D 库）」** 之间一键切换，右侧详情卡还提供立创商城 / SnapEDA / GrabCAD 3D 模型直达检索。
- **真实焊盘 / 通孔形状高亮与双面隔离拾取**
  - 从 Gerber 阻焊开窗与钻孔层精确提取每个器件的实际焊盘形状（圆、矩形、跑道形、异形多边形）及金属化通孔环（含直插排针多针自动网格聚类），取代几何中心方块，点击任意焊盘或通孔即可拾取器件。
  - 实时计算相机视线与板面法向量点积，看正面仅拾取 `TOP` 器件、翻到背面自动切换 `BOTTOM` 器件，杜绝穿透误点；未直接命中焊盘时自动在 1.8mm 范围内吸附最近焊盘。
- **高效手工焊接工作流**
  - 左侧按立创货号分组的 BOM 清单：点击整组即可在 3D 板面全板批量高亮同货号器件，支持整组一键标为已焊。
  - 右侧器件详情卡：位号、型号、封装、立创货号一键复制及立创商城直达查询、旋转角极性指南针、同货号下一颗未焊快捷跳转。
  - 焊接进度与校准参数按工程哈希自动持久化至 `localStorage`，支持 JSON 导出与恢复。
  - 快捷键：`Space` 切换已焊、`F` 翻转正反面、`← / →` 切换器件、`Esc` 取消高亮。

## 本地开发与构建

```bash
npm install
npm run dev      # 启动本地开发服务器
npm run test     # 运行解析与校准单元测试
npm run lint     # 运行代码规范检查
npm run build    # 构建静态产物至 dist/ (已配置 base: './'，可直接部署 GitHub Pages)
```

## 目录结构

```text
src/
├── types/pcb.ts                    # 核心数据契约
├── core/
│   ├── ingestion/                  # 文件分类、自动解码、BOM/CPL 解析与融合
│   ├── three/                      # 场景管理、OBJ.zip 加载、两点校准、InstancedMesh 碰撞盒与拾取
│   ├── demo/sampleProject.ts       # 内置示例工程
│   └── store/useProjectStore.ts    # Zustand 状态管理与持久化
└── components/                     # 拖拽上传、3D 画布、BOM 分组、右侧详情卡、校准条
```
