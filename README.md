# lceda-3d-ibom — PCB 3D 焊接辅助查询系统

纯前端零后端架构（Vite + React + TypeScript + Three.js + Zustand）实现的 **嘉立创 EDA 3D 交互式焊接助手**。只需将嘉立创 EDA 导出的 3 个标准文件直接拖入浏览器，所有解析、坐标映射、3D 渲染和焊接进度持久化都在本地内存完成，保护图纸隐私，并可直接部署到 GitHub Pages 或离线运行。

## 核心功能

- **零配置拖拽导入与自动编码清洗**
  - 按文件后缀、ZIP 内容及表头特征自动嗅探识别 `OBJ.zip`（或散落 `OBJ + MTL + 贴图`）、`BOM_*.csv`、`PickAndPlace_*.csv`。
  - 支持直接拖入打包了全部文件的单个 `.zip`。
  - 自动解码 `UTF-16LE`、`UTF-8-BOM`、`UTF-8` 与 `GB18030/GBK`，自动标准化 `mm` / `mil` / `in` 坐标单位并展开合并位号（如 `C1,C2,C3`）。
- **纯内存 OBJ+MTL 3D 渲染（完整保留丝印与焊盘贴图）**
  - 使用 `JSZip` + `URL.createObjectURL` + `THREE.LoadingManager.setURLModifier` 在浏览器内存中直接加载丝印纹理。
  - 若暂未上传 3D 模型，可按坐标自动生成带丝印与焊盘的虚拟 PCB 预览，并内置一块 **TLV320ADC6140 音频 ADC 开发板演示工程** 一键体验。
- **两级空间对齐 & 两点基准校准器**
  - 默认包围盒居中对齐 + 一键 `Y 轴翻转` / `XY-XZ 轴向切换` / 手动微调。
  - 内置**两点基准校准向导**：依次点击板面两个已知位号的焊盘中心，自动通过 2D 仿射变换反推出精确的 `(offsetX, offsetY, scale, flipY)` 并持久化保存。
- **60fps 碰撞盒与双面隔离拾取**
  - 使用双面 `InstancedMesh` 渲染所有器件碰撞盒与高亮层。
  - 实时计算相机视线与板面法向量点积，看正面仅拾取 `TOP` 器件、翻到背面自动切换 `BOTTOM` 器件，杜绝穿透误点；未直接命中碰撞盒时自动在 1.8mm 范围内吸附最近焊盘。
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
