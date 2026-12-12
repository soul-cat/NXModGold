# CHANGELOG

## 2026-09-22

### feat(hud): 项目奠基 — 共享内存协议 / 追踪器 / 偏移生成器

确定技术路线：Switch 版 Silksong 为 Unity IL2CPP 构建，PC 端 BepInEx mod
（ShowDamage HealthBar、Completionist Map）无法移植，必须走原生注入 + ARM64 内联 hook。

**新增**

| 文件 | 说明 |
|------|------|
| `shared/hud_protocol.h` | 插件↔overlay 共享内存协议。seqlock 单写多读，归一化屏幕坐标 |
| `plugin/source/tracker.hpp` | 敌人状态追踪器。定长 24 槽，无分配，LRU + TTL 淘汰 |
| `tools/00-setup.sh` | devkitPro + .NET + Il2CppDumper 环境准备 |
| `tools/targets.json` | 需要从 dump.cs 提取的类/字段/方法清单 |
| `tools/30-gen-offsets.py` | dump.cs → `plugin/source/offsets.h` |
| `tests/test_tracker.cpp` | 10 项宿主机单元测试 |

**验证**

```
make -C tests test   →  10/10 通过（ASan + UBSan）
./tools/30-gen-offsets.py --dump <fixture>  →  13 个符号正确提取
```

**关键设计决策**

1. **归一化坐标 [0,1]** —— 插件不感知 overlay 分辨率，overlay 不感知游戏分辨率。
   掌机/底座切换、第三方分辨率 mod 都不破坏对齐。
2. **seqlock 而非互斥锁** —— hook 跑在游戏主线程，绝不能因 overlay 阻塞。
3. **maxHp 推断回退** —— 部分敌人读不到 maxHP 字段时，用首次观测 `hp + damage` 估计。
4. **所有 RVA 隔离在生成的 `offsets.h`** —— 该文件不入库，游戏更新后重新生成即可。
5. **v1 只做屏幕固定血条**，不做世界坐标跟随。理由见 `docs/tasks/hud-v1.md`。

**未决**（等待研究结论）
- SaltyNX 插件入口与 main NSO 基址获取 API
- libtesla 常驻层 / 输入穿透的具体实现
- Il2CppDumper 对 NSO 的 RVA 语义（相对什么基准）

---

## 2026-09-22（续）

### feat(plugin): ARM64 指令重定位 + hook 安装

SaltyNX 不提供内联 hook（全仓库 grep "hook" 零命中），NX-FPS 与 lsfg-nx
全是 GOT 导入表替换 —— 对 `TakeDamage` 这种 main 内部直接 `bl` 调用的函数
完全无效（没有 GOT 槽，没有 `.dynsym` 条目）。因此自己实现。

**设计立场：宁可拒绝，也不生成半对的代码。**

| 指令 | 处理 |
|---|---|
| `B` / `BL`（±128 MiB） | 重写立即数 |
| `ADR`（±1 MiB）/ `ADRP`（±4 GiB） | 重写立即数 |
| `B.cond` / `CBZ` / `TBZ` / `LDR-literal` | 一律拒绝 |

测试两层：参考编码来自 macOS 系统汇编器真实输出（`tests/gen_ground_truth.sh`
可复现），验证独立实现的解码器；再用解码器做性质测试 —— 重定位后解析出的
目标地址必须与重定位前完全一致。

**编译器抓到一个真 bug**：`-(int64_t)1 << 27` 实际是 `(-1) << 27`，
一元负号优先级高于移位。三个范围常量全中。

**测试抓到一个测试自身的 bug**：ADR 性质测试只有 34/20000 通过。
查下来是期望不切实际 —— ADR 范围 ±1MiB，而 from/to 撒在 1GiB 范围里。
结论值得记：**序言里出现 ADR，基本等于放弃该 hook**。

### feat(plugin): 入口与 hook 安装

三个硬约束支配了设计：

1. 拿不到 RWX（内核只给 R/RW/RX，`svcCreateCodeMemory` 零售 NPDM 里没有）
   → trampoline 池编译期预留在插件自己的 `.text`（被映射为 RX），
   用 `SaltySD_Memcpy` 走 debug SVC 绕过页权限写入。
   **此路生态内无先例**，实机首次运行即验证点。
2. `SaltySD_Memcpy` 只在 `main()` 期间可用（Core 在 `LoadPlugins` 后立刻 `Deinit`）
   → 所有 patch 一次装完。
3. `main()` 跑在游戏执行任何自身代码之前，IL2CPP 未初始化
   → hook 体只按固定偏移读字段，不碰 IL2CPP 运行时。

入口三个讲究：必须 return 不能 exit、自带 fake heap、`_start` 在 ELF 偏移 0。

### feat(overlay): 常驻层渲染

配方来自 Status-Monitor-Overlay 的 Mini 模式（`FullMode=false` /
`TeslaFPS` / `deactivateOriginalFooter` / `alphabackground=0x0` /
`requestForeground(false)`，且**永不调用 `hide()`**）。

framebuffer 选 1280x256：双缓冲 1280 KB，对 nx-ovlloader 的 6 MB applet 堆
是安全余量（全屏 720 要 3.6 MB，太紧）。宽度必须是 32 的倍数。

布局全部做成纯函数（`hud_layout.hpp`），实机上只剩 `drawRect` 调用。
11 项测试覆盖淡出曲线单调性、配色阈值、填充宽度夹取、条不越界、
同列不重叠、Boss/普通分列、过期隐藏、排序、防御性输入。

### chore: docs/ 纳入版本库

用户明确指示。研究结论与决策记录对接手者有价值，
且仓库为私有。`CLAUDE.md` 仍留在本地。

### docs: 新增 HANDOFF.md

给下一个接手者的文档：当前状态（哪些验证过、哪些没有）、
唯一外部阻塞、六个会浪费时间的坑（每条带一手出处）、
必须保持的不变量、有风险待实机验证的地方、建议推进顺序。

---

## 2026-09-24

### chore: 迁到 M1 Pro 开发机

devkitPro 原生 arm64（`devkitpro-pacman-installer.pkg` v6.0.2 内含 arm64 子包，
工具链从 `osx/arm64` 仓库装，GCC 16.1）。`make -C overlay` 直接通过；
`make -C plugin` 用桩 offsets.h 编译通过（重定位 410×RELATIVE + 6×GLOB_DAT +
1×JUMP_SLOT，6 个 UND SaltySD 符号），产物已删。宿主机测试 `make -C tests test` 全绿。

换机踩到两处 HANDOFF 未记录的步骤，已补进 HANDOFF：
- `saltysd_ipc_sm.h` 是 Status-Monitor `SaltyNX.h` 的改名拷贝，此前只存在于旧机。
- libsysbase 修补必须用 `aarch64-none-elf-ar`，macOS `ar` 读不出成员。

### feat(exl): exlaunch 注入路线（模拟器可测）

Ryujinx 不跑 Atmosphère sysmodule，SaltyNX 插件与 Tesla overlay 在模拟器里
不存在。新增 `exl/`：subsdk9 + main.npdm 从 exefs 注入，Ryujinx 与实机通用。

| 文件 | 说明 |
|------|------|
| `exl/program/main.cpp` | Build ID 校验（.rodata GNU note）+ TakeDamage trampoline hook，只打日志 |
| `exl/Makefile` / `exl/config.mk` | vendor/exlaunch 同步到 build/sshud/ 后覆盖 program/，不改 vendor |
| `tools/40-patch-npdm.py` | 游戏原版 main.npdm 的 ACID/ACI0 KAC 补 4 个 SVC，其余字节不动 |
| `tools/05-unpack-container.sh` | 同时拷出 main.npdm，列出 exefs，自带 subsdk9 时告警 |

**验证**

```
./tools/40-patch-npdm.py selftest   → 与 npdmtool 逐字节一致 / 幂等 / 子段后移 / ACI0 在前布局
make -C exl（桩 offsets.h + 伪造 npdm）→ subsdk9 62 KB，deploy/ 组装成功，产物已删
objdump TakeDamageHook::Callback      → x0/x1/x2 保存后原样尾调 Orig
```

**决策**
- 不用 exlaunch 模板 json 生成 npdm：那是别的游戏的栈大小/服务表，改为在原版上最小补丁。
- 本版不绘制，先在 Ryujinx 日志里确认 hook 触发与 hp/initHp 数值，再决定
  绘制走游戏内（NVN/ImGui，d3hack 有先例）还是继续实机 Tesla。

**未决**：模拟器下载源 `update.ryujinx.app` / `git.ryujinx.app`（91.239.78.255）
2026-09-24 全球超时，待恢复。

---

## 2026-10-24

### feat(exl): 与 SilkModLoader 皮肤 Mod 共存（v1.0.8）

皮肤 Mod 和 HUD 原先抢同一个 `exefs/subsdk9` + `main.npdm`。现在改成两个
exefs 模块 + 一份共享 npdm，不改任何一方的代码：

| 改动 | 说明 |
|------|------|
| `exefs/subsdk8` | 皮肤运行时（原包 `subsdk9` 改名，必须排在 HUD 前） |
| `exefs/subsdk9` | SilksongHUD，保持不变 |
| `main.npdm` | union：原版 + 9 个 SVC（含皮肤需要的 `0x4B/0x4C/0x73/0x77/0x78`）+ fs 全开；两个包逐字节相同 |
| 皮肤 IPS | 原样使用；实机确认 `SilkModLoader - main = 0x8A3A000`，与 IPS 常量一致 |

- `tools/40-patch-npdm.py`：`REQUIRED_SVCS` 增加 5 个 code-memory SVC，生成 union npdm。
- `exl/program/main.cpp`：启动时打印 rtld 模块表，便于以后确认皮肤模块基址。
- `tools/85-repack-skin-coexist.py`：只改容器布局（subsdk9→subsdk8、替换 main.npdm），
  保留原始皮肤资源与 IPS。
- `docs/coexist-skin.md`：布局、TOMOD 冲突规则、实机验证记录、版权说明。
- 修正 `work/` 里的 v1.0.3 metadata（17,153,796 字节）并重新生成 offsets；
  `SpriteRenderer.set_sprite=0x5F3F650` 等已知值与 SilkRuntime 一致。

**实机验证**（v1.0.3，Build ID `FC9EA4CCC955D579`）：模块表
`main=0x930a06000`、`SilkModLoader=0x939440000`、`sshud=0x93a089000`；
`map hooks installed: 571 collectibles`；存档 1 与 4 均正常，皮肤与 HUD 同时生效。

### feat(hud): 皮肤主题（v1.0.9）

检测到 SilkModLoader 时，血条自动切换到皮肤配色；没有皮肤时保持原配色。

| 文件 | 说明 |
|------|------|
| `exl/program/hud_theme_model.hpp` | 默认/皮肤两套调色板；65%→35% smoothstep 低血量过渡；`bossText` 预留 |
| `exl/program/hud_theme.hpp` | 扫 rtld 模块表找 `SilkModLoader`，拿不到名字时用 `Subsdk1 != 自己` 兜底 |
| `exl/program/hud_draw.hpp` | 血条/数字/伤害/菜单颜色全部走 `activeTheme()`；填充顶部 1px 高光；删除条上方重复的 BOSS 名 |
| `tests/test_hud_theme.cpp` | 主题选择、调色板、低血量过渡与颜色混合 |

- 皮肤配色：青蓝填充 `#55C8F0`、暗青底 `#0A1418`、淡青外框 `#D8F4FF`、低血量暗红 `#C03050`、伤害 `#FF4A6A`。
- 启动日志：`bar theme: skin|default`；构建标记 `hud build: theme-v3`。
- 地图收集物恢复为完整构建（571 条）；Completionist Map 数据从 Thunderstore
  `Yoraiz0r/Completionist_Map/1.0.3` 重新获取，生成 `collectibles.gen.h`（gitignore）。
- 实机 2026-10-24：皮肤 + HUD 共存，存档 1/4 正常，571 地图标记、主题血条均生效。

### docs: README 瘦身与使用说明

README 只保留用户要看的：效果图、功能、安装、操作、皮肤共存与文档索引；
开发内容拆到独立文档，并补上实机截图与操作示意图。

| 文件 | 说明 |
|------|------|
| `README.md` | 顶部 4 张实机效果图；功能表精简；新增「使用」一节 |
| `docs/usage.md` | 完整使用说明：开关与 `config.ini`、九个纹章、BOSS 挑战、地图规则、存档导入导出、主题参数、日志与限制 |
| `docs/development.md` | 架构、目录、构建、测试、地址换算、流水线（从 README 迁出） |
| `docs/images/controls.svg` / `.png` | Switch 掌机操作示意图，线条标注 R3 / 方向键 / ZR / A·B |
| `docs/images/shot-*.jpg` | 实机截图：皮肤主题、BOSS 条、选项页开关、BOSS 挑战列表 |
| `HANDOFF.md` | 接手入口改为指向 `docs/development.md` |

- 修正选项页行数表述：新增的是七行（原文一处写成「六行」）。
- 起始纹章顺序与 `start_crest_model.hpp` 对齐：猎人、收割者、流浪者、野兽、女巫、建筑师、萨满、诅咒、无斗篷。

### release: TOMOD 商店上架 HUD 与共存版皮肤

| Mod | 操作 | 结果 |
|---|---|---|
| `1409` 丝之歌 血条与地图 HUD | 文件更新到 v1.0.9、改名、重写介绍、补 2 张截图 | 已上架，内部版本 2，文件 147,115 B |
| `1661` 丝之歌 × 星见雅皮肤（HUD 共存版） | 新上架，`skin` 类型 | 已上架，内部版本 1，文件 179,740,213 B |

- 商店包改成 TOMOD 原生结构：zip 根目录直接是 `exefs/`、`romfs/`、`exefs_patches/`，
  由 TOMOD 自己包装到 `atmosphere/contents/<tid>/`；GitHub 发布包仍是手动解压用的 `atmosphere/` 结构。
- 两个包的 `exefs/main.npdm` 逐字节相同（`7edba565…`，1612 B），TOMOD 走引用计数，顺序不限。
- 皮肤作者标注：终焉苍龙（原皮肤）/ nice2cu093（Switch 移植、SilkRuntime）；介绍里写明只改容器布局。
- HUD 的游戏版本从 `1.0.3` 修正为 `1.0.30000`，与商店其它 Mod 一致。

### fix(map): 已拥有的钥匙与带条件的拾取点不再显示

地图标记之前只查场景持久布尔，导致已经拿到的钥匙、当前不存在的副本仍显示为未收集：

| 位置 | 误报物品 | 原因 |
|---|---|---|
| 罪石牢狱左上 | 异端之钥（Slab Key B）战后副本 | 已拥有 `HasSlabKeyB`，且该副本所在分支停用 |
| 罪石牢狱巢母房 | 叛教之钥（Slab Key C）副本 | 已拥有 `HasSlabKeyC` |
| 腐殖渠左下 | 叛教之钥（Slab Key C） | 钥匙笼带 `DisableIfTrue=HasSlabKeyC` |
| 圣歌盟地右侧 | 白愈钥匙 | 拾取点带 `CustomBoolFlag=collectedWardKey`；旧逻辑查的是商店购买标志 |
| 高塔枢纽 | 摇篮地图 | 已拥有 `HasCradleMap`，`DisableIfTrue` 未处理 |

**改动**

- `map_markers_data.hpp`：`CollectibleEntry` 增加最多 2 条 `PlayerDataFlagRule`（偏移 + 期望值）。
- `map_collected.hpp`：任一条件成立即视为已收集；先查条件，再走原有主判定 / 物品判定。
- `50-gen-collectibles.py`：生成时带上
  - `DisableIfTrue` / `DisableIfFalse`（整条 transform 链）；
  - 首个 transform 的 `CustomBoolFlag`；
  - 钥匙类物品的拥有标志（`HasSlabKeyA/B/C`、`collectedWardKey`、`collectedWardBossKey` 等）；
  - 商店商品的 `PlayerDataTest` 可售条件。
- 没有任何条件的条目行为不变；条件字段在 `dump.cs` 里找不到时跳过并写进生成报告。

**验证**

```
./tools/50-gen-collectibles.py selftest   → 32 项全部通过
make -C exl                               → subsdk9 / main.npdm 构建通过
make -C tests test                        → 全部通过
```

用 2026-10-25 10:08 的存档核对：上述 6 个误报全部判定为已收集，念珠炮（确实未拿）仍然显示；
另外会按第三幕状态隐藏 5 个旧念珠串、2 个旧念珠石。尚未实机验证。

### release: v1.0.10

- GitHub 发布包：`work/release/SilksongHUD-v1.0.10.zip`，SHA-256
  `331369028ED331494595EF94ED9622184AEF6897619AAD0C8F8C222D3C939090`。
- TOMOD 包：`work/tomod/SilksongHUD-v1.0.10-tomod.zip`，SHA-256
  `17CFC633B8CB69EFAAA80A13D3C66563115697CCB0A28BD2C02D6C73B7998D19`。
- `main.npdm` 与 v1.0.9 相同，皮肤共存包继续沿用，不用重发。

### feat(tools): 指南针与磁石胸针常驻（v1.0.11）

- 新增开关 `free_tools`（原生选项页第七行，默认开）：指南针与磁石胸针的效果一直生效，
  不占工具槽位、不写存档。
- 实现：hook `ToolItemManager.IsToolEquipped(ToolItem, ToolEquippedReadSource)`，
  只对 `GetToolByName("Compass" / "Rosary Magnet")` 解析到的两个 ToolItem 答「装着」，
  其余入参原样返回；工具指针在存档加载后解析一次并缓存，hook 体内不做托管分配。
- 生效 / 关闭时推一次 `ToolItemManager.IncrementVersion()`，让 `ToolStatus` 缓存立即重算
  （磁石胸针的吸附判定走缓存）。
- 选项页注入行数 7 → 8；标签数组加 `static_assert` 盯住行数。
- 首版误把「磁石骰子」`Magnetite Dice`（幸运倍率）当成吸念珠的工具，实机反馈后改为
  `Rosary Magnet` 并复测通过。

**验证**

```
make -C exl           → 构建通过（无警告）
make -C tests test    → 全部通过（toggles 默认值 / 选项行键断言已同步）
```

实机：指南针标记、念珠自动吸附均正常。

### release: v1.0.11

- GitHub 发布页只挂标准包：`work/release/SilksongHUD-v1.0.11.zip`，SHA-256
  `DB557338DC3586A7DD99DFD93468CCA97BDA3E77C1EC028D8A85016EC51A679B`。
- TOMOD 包只发商店：`work/tomod/SilksongHUD-v1.0.11-tomod.zip`，SHA-256
  `276EC2DF0E19F17A0F62AADE699DE2C6CBBEEF8635CC92FA53AA3C01CF8420B5`。
- `main.npdm` 与 v1.0.10 相同，皮肤共存包继续沿用 v1.0.8 发布页上的那份，不用重发。

---

## 2026-12-12

### feat(game): 适配 Silksong v1.1.33182（Build ID `CEF8A524ED1F33D8`）

用 `[升级档v1.1.33182][010013C00E930800][中文][v786432][US][23.5.0].nsp` 重跑整条流水线：

| 项 | v1.0.3 | v1.1.33182 |
|---|---|---|
| Build ID | `FC9EA4CCC955D579` | `CEF8A524ED1F33D8` |
| `global-metadata.dat` | 17,153,796 | 18,155,568 |
| 方法总数 | 249,313 | 265,067 |
| `offsets.h` 符号 | 217 | 217（值全部更新） |
| 主镜像大小 | `0x83CE000` | `0x8A43000` |

**修复**

- Il2CppDumper 的 SDK 20+ NSO 解析：`.text+4` 指向的 `MOD0` 头是模块内 RVA，
  旧代码按 `.text` 文件偏移读取，v1.1 的 rodata 比 text 末尾高 `0x54`，
  导致 `MapVATR` 抛 `Sequence contains no matching element`。
  `tools/il2cppdumper-unity6.patch` 现在先 `MapVATR(modOffset)` 再读 dynamic 偏移；
  v1.0.3 的 dump 输出保持不变。
- 构建标记 `theme-v3` → `theme-v4 (game 1.1.33182)`。
- `05-unpack-container.sh` / `20-dump-il2cpp.sh` 在 `dotnet` 不在 PATH 时自动使用
  `~/.dotnet/dotnet` 并设置 `DOTNET_ROOT`，避免 ncaext 的 apphost 找不到 hostfxr。

**验证**

```
make -C exl        → 构建通过
make -C tests test → 全部通过
```

反汇编抽查：`set_EnemyType` = `str w1,[x0,#0xB8]`，`get/set_IsInvincible` = `[x0,#0x178]`，
`TakeDamage` 读写 `[x1,#0x44]` / `[x0,#0xA8]`。**尚未实机验证。**

**注意**

- 皮肤共存 IPS 仍绑定旧 Build ID，v1.1.33182 上暂时不可用；旧共存包还带旧 `main.npdm`。
- 收集物数据仍是 Completionist Map 1.0.3（571 条），BOSS 挑战表仍是 45 场，未随新版本扩充。

### feat(skin): 皮肤共存移植到 v1.1.33182（实验）

- 用 [SilkRuntime](https://github.com/nice2cu1/SilkRuntime) v1.1.0（GPL-2.0）源码重编译
  `subsdk8`，地址表全部按新 dump 更新；补丁见 `tools/silkruntime-1.1.33182.patch`。
- 新版皮肤模块基址推导：`0x8A43000 + 0x66C000 = 0x90AF000`（旧版
  `0x83CE000 + 0x66C000 = 0x8A3A000`，两边都用实测/镜像大小核对过）。
- 新增 `tools/86-gen-skin-ips.py` 与 `tools/skin-targets-1.1.33182.json`：
  扫描新 main 的 `BL` 调用点，生成 174 条 IPS32 记录。SpriteRenderer 调用点
  103 → 105，其余目标数量不变。
- 修复运行时里第二处旧 Build ID（`skin_loader.cpp`）；新 `subsdk8` 已不含 `fc9ea4…`。
- 产物（本地，未发布）：
  - `work/release/SilksongSkin-coexist-v1.1.33182.zip`
  - `work/tomod/SilksongSkin-coexist-v1.1.33182-tomod.zip`
- 静态校验通过；**尚未实机验证**。细节见 `docs/skin-port-1.1.33182.md`。

### fix(skin): 修复 libpng 只读段重定位导致的启动崩溃

- 现象：装上新 `subsdk8` 后游戏在加载阶段崩溃（`2168-0002` Data Abort），HUD 日志
  未重写；崩溃报告显示 `SilkModLoader` 基址为 `main + 0x90AF000`（与推导一致），
  故障地址 `SilkModLoader + 0x51B70`，调用链 `saltynx_core → rtld`。
- 根因：本地用 libpng 1.6.48 非 PIC 编译，GCC 把 1.6.47 新增的 `read_chunks[]`
  函数指针表放进 `.rodata`，`.rela.dyn` 因此有 24 条重定位指向只读页；运行时
  二次应用重定位时写入只读页触发 Data Abort。旧皮肤包（libpng < 1.6.47）和
  HUD 的 rodata 重定位数都是 0，所以只有新皮肤包出问题。
- 修复 1：libpng 加 `-fPIC` 重新编译（`read_chunks[]` 落入 `.data.rel.ro.local`），
  重链运行时；`subsdk8` 的 rodata 重定位降为 0，IPS 不变。
- 修复 2（第二次上机）：修完后游戏变成启动即“由于发生错误，软件已关闭”，且没有新
  崩溃报告。原因是没有编 libpng 的 `arm/` 目录，AArch64 默认启用 NEON 优化，
  `.rela.plt` 留下 4 个未定义符号（`png_do_expand_palette_rgb8_neon` 等），rtld
  解析导入时直接终止进程。给 libpng 加 `-DPNG_ARM_NEON_OPT=0` 走纯 C，`.rela.plt`
  被完全消除，399 条重定位全部落在 `.data`，段 SHA-256 与 NSO 头一致。
- 新产物（本地）：
  - `subsdk8` 271,653 B，SHA-256 `4C21969A9918758A6E8A94E2D99B06CBFFE3106FA9473DECB29C4B1FFD5EC12D`
  - `work/release/SilksongSkin-coexist-v1.1.33182.zip` `1508033615F92F604ACD1B7E628E51436A781209DCDF998917785A073BF12D8A`
  - `work/tomod/SilksongSkin-coexist-v1.1.33182-tomod.zip` `D2648F8F1FDF566FD5FD1B33F686A9D6A1D6C7BB4AF8A8255591C437C33A1544`
  - IPS 仍为 `55D70CA6CEC8B8D60DB64749E43ABE49A249ABE159829A8AA803B5FC47592362`（174 条 / 1749 B）
- 已通过 FTP 更新到实机 SD，待复测。

### release: v1.1.0

- GitHub 发布页只挂标准包：`work/release/SilksongHUD-v1.1.0.zip`，SHA-256
  `6D43AA8EBC98213BBCFDF526E07567F8F69ED704174FB6DBAF61F1B7A04467FE`。
- TOMOD 包只发商店：`work/tomod/SilksongHUD-v1.1.0-tomod.zip`，SHA-256
  `A50577B693405E786EA20040D43FB77BA054E7073764C090E0F7F0345B62E306`。
- `subsdk9` SHA-256 `A150A9BC56434C34E430ECEF3F2FD714DE28502C291CAB3BCB710E102494EAC9`；
  `main.npdm` SHA-256 `9DB5D5BBFD931BFC4B5E06C42743E94CA21F129B419FEFF07A84C836446EB633`。
- 皮肤共存包本次不发布：v1.1.33182 暂不支持皮肤共存（详见下一条）。
- TOMOD 已更新「丝之歌 血条与地图 HUD」：内部版本 5，适配版本改为 `1.1.33182`，
  描述注明本版只支持 HUD 单装、暂不支持皮肤 Mod 共存。

### fix(skin): v1.1.33182 皮肤共存暂不可用

- 实机 A/B：只装皮肤模块（`subsdk8`）能进游戏，但皮肤不生效；加上重算后的 IPS，
  游戏在启动阶段退出。
- 已排除：IPS 记录偏移（Atmosphère 减 `0x100`）、IPS32 格式、模块基址
  `main + 0x90AF000`、NSO 段哈希、`.rela.dyn` / `.rela.plt` 重定位与导入符号。
- 已修复但仍未解决启动退出的两个确定性问题：libpng `read_chunks[]` 落在 `.rodata`
  （`-fPIC`）、libpng NEON 未定义导入（`-DPNG_ARM_NEON_OPT=0`）。
- 结论：v1.1.0 只发布 HUD 单装包；README / usage / release 说明统一改为
  “v1.1.33182 暂不支持皮肤共存”。实验包保留在 `work/` 本地，不发布。
- 新增内容静态评估：Barnacle Bay 的小怪均带 `HealthManager`，会显示头顶血条；
  6 个新 BOSS 均调用 `DisplayBossTitle` 且血量 > 105，会显示 BOSS 条；新 BOSS 的
  FSM 只有 `P2 HP…` 阈值、没有 `P1 HP`，分段整场条不启用，退回实时血量显示。
  **新增内容尚未实机验证。**
