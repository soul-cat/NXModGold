# 皮肤共存移植到游戏 v1.1.33182

状态：**运行时已按新 dump 重编译，IPS 已按新 main 重算；上机先后修复了 libpng
只读段重定位崩溃和 NEON 未定义符号导致的启动失败（见下文），最终版待实机验证。**

旧皮肤包不能直接用在新版游戏上，原因有两个：

1. `exefs_patches/SilkModLoader/*.ips` 的文件名和补丁都是 Build ID 绑定的，旧 Build ID
   `FC9EA4CCC955D5799F37752B2D730B31` 在新版上不会匹配；
2. 皮肤运行时 `subsdk8` 里写死了旧版游戏的 IL2CPP 方法地址和旧版模块加载基址。

## 目标

| 项 | 旧版 | 新版 |
|---|---|---|
| 游戏版本 | v1.0.30000 | **v1.1.33182** |
| Build ID（前 16 字节） | `FC9EA4CCC955D5799F37752B2D730B31` | `CEF8A524ED1F33D8760115F2AF05D94C` |
| main 镜像大小 | `0x83CE000` | `0x8A43000` |
| game subsdk0 镜像大小 | `0x66C000` | `0x66C000` |
| 皮肤模块加载基址 | `main + 0x8A3A000` | **`main + 0x90AF000`** |

模块基址公式（旧版实测反推，正好吻合）：

```text
皮肤基址 = main 基址 + main 镜像大小 + game subsdk0 镜像大小
旧: 0x83CE000 + 0x66C000 = 0x8A3A000
新: 0x8A43000 + 0x66C000 = 0x90AF000
```

`rtld` 在 main 之前、`sdk` 在用户 subsdk 之后，不参与这段计算。

## 运行时地址表（SilkRuntime `source/program/offsets.hpp`）

新值全部来自 `work/il2cpp/dump.cs` / `work/il2cpp/script.json`：

| 字段 | 新 RVA |
|---|---|
| `tk2dSpriteCollectionData.InitMaterialIds` | `0x5F61390` |
| `tk2dSpriteCollectionData.Init` | `0x5F61720` |
| `ImageConversion.LoadImage(byte[])` | `0x64CA380` |
| `ImageConversion.LoadImage_Injected` | `0x64CA310` |
| `Material.get_mainTexture` | `0x6406740` |
| `Material.set_mainTexture` | `0x64068C0` |
| `Texture.get_width` | `0x6433CC0` |
| `Texture.get_height` | `0x6433DF0` |
| `Texture2D.get_format` | `0x6435A80` |
| `Object.get_name` | `0x6478560` |
| `Sprite.get_texture` | `0x63C53E0` |
| `SpriteRenderer.set_sprite` | `0x63C2340` |
| `UI.Image.set_sprite` | `0x660EFC0` |
| `Object.GetInstanceID` | `0x6477EF0` |
| `il2cpp_codegen_initialize_runtime_metadata` | `0xB22A60` |
| `UnityEngine.Texture2D_var`（注意不是 `_TypeInfo`） | `0x84507A0` |
| `Type.GetTypeFromHandle` | `0x569F290` |
| `Resources.FindObjectsOfTypeAll` | `0x645D4C0` |
| `GCHandle.GetTargetHandle` | `0x55625D0` |
| `GCHandle.GetTarget` | `0x5562690` |
| `GCHandle.FreeHandle` | `0x5562930` |

## 启动前 IPS 调用点

`tools/86-gen-skin-ips.py` 扫描新版 `work/main.bin` 的 `.text`，把所有 `BL` 目标
调用点改写成 `BL main+0x90AF000+<hook symbol>`。新版调用点数量：

| 目标 | 调用点数量 | 首个调用点 |
|---|---:|---|
| `tk2dSpriteCollectionData.Init` | 1 | `0x5F60E54` |
| `Material.set_mainTexture` | 2 | `0x5F61B84` |
| `SpriteRenderer.set_sprite` | **105**（旧版 103） | `0x227BB38` |
| `UI.Image.set_sprite` | 64 | `0x227BBF4` |
| `SpriteAtlas.GetSprite` | 1 | `0x6316E70` |
| `GameManager.UpdateEngagement` | 1 | `0x25D4D3C` |

IPS 记录偏移 = `0x100 + RVA`（与旧包一致，已用旧 IPS 逐条反推验证）。
IPS 文件名 = 新 Build ID 前 16 字节：`CEF8A524ED1F33D8760115F2AF05D94C.ips`。

## 复现步骤

```bash
# 1) 取 GPL-2.0 运行时源码并打本仓库的适配补丁
git clone --depth 1 --branch v1.1.0 https://github.com/nice2cu1/SilkRuntime /tmp/SilkRuntime
git -C /tmp/SilkRuntime apply tools/silkruntime-1.1.33182.patch

# 2) 交叉编译。runtime 链接 libpng/zlib：用 devkitPro 的 portlibs，
#    或像本次一样在本地编一份 switch-libpng 后放进 PORTLIBS。
#    本机 devkitPro 没有 switch-libpng，可用下面的最小构建：
#    git clone --depth 1 --branch v1.6.48 https://github.com/pnggroup/libpng /tmp/libpng
#    cd /tmp/libpng && cp scripts/pnglibconf.h.prebuilt pnglibconf.h
#    # 两个必须的编译参数：
#    #   -fPIC             read_chunks[] 是带函数指针的 const 表，非 PIC 会进 .rodata，
#    #                     运行时重定位写入只读页会 Data Abort；
#    #   -DPNG_ARM_NEON_OPT=0  不编 arm/ 目录时必须关掉 NEON，否则 .rela.plt 里会留下
#    #                     4 个未定义的 png_*_neon 符号，启动时 rtld 解析失败直接关闭游戏。
#    for f in png.c pngerror.c pngget.c pngmem.c pngpread.c pngread.c pngrio.c \
#             pngrtran.c pngrutil.c pngset.c pngtrans.c pngwio.c pngwrite.c \
#             pngwtran.c pngwutil.c; do
#      aarch64-none-elf-gcc -O2 -fPIC -DPNG_ARM_NEON_OPT=0 -I. \
#        -I$DEVKITPRO/portlibs/switch/include -I$DEVKITPRO/libnx/include \
#        -fno-stack-protector -c "$f"
#    done
#    aarch64-none-elf-ar rcs libpng.a png*.o
#    mkdir -p /tmp/switch-portlibs/{include,lib}
#    cp png.h pngconf.h pnglibconf.h /tmp/switch-portlibs/include/
#    cp libpng.a /tmp/switch-portlibs/lib/
#    cp $DEVKITPRO/portlibs/switch/lib/libz.a /tmp/switch-portlibs/lib/
#    cp $DEVKITPRO/portlibs/switch/include/{zlib.h,zconf.h} /tmp/switch-portlibs/include/
export DEVKITPRO=/opt/devkitpro
export PATH=$DEVKITPRO/devkitA64/bin:$DEVKITPRO/tools/bin:$PATH
make -C /tmp/SilkRuntime -j4 TARGET=SilkModLoader \
    'CXX_FLAGS=-DSILKMODLOADER_RUNTIME_SKIN -Wno-non-c-typedef-for-linkage' \
    PORTLIBS=/path/to/switch-portlibs
# → output/deploy/subsdk9、output/build/SilkModLoader.lst、output/SilkModLoader.elf

# 3) 生成 IPS
python3 tools/86-gen-skin-ips.py \
    --main-bin work/main.bin \
    --symbol-list /tmp/SilkRuntime/output/build/SilkModLoader.lst \
    --targets tools/skin-targets-1.1.33182.json \
    --out work/skin-1.1.33182/atmosphere/exefs_patches/SilkModLoader/CEF8A524ED1F33D8760115F2AF05D94C.ips

# 4) 组装：皮肤资源沿用旧包，只替换 subsdk8 / main.npdm / IPS
#    main.npdm 必须与 SilksongHUD v1.1.0 逐字节相同（union npdm）
```

## 产物

| 文件 | 说明 | SHA-256 |
|---|---|---|
| `work/release/SilksongSkin-coexist-v1.1.33182.zip` | 手动安装布局 | `1508033615F92F604ACD1B7E628E51436A781209DCDF998917785A073BF12D8A` |
| `work/tomod/SilksongSkin-coexist-v1.1.33182-tomod.zip` | TOMOD 布局 | `D2648F8F1FDF566FD5FD1B33F686A9D6A1D6C7BB4AF8A8255591C437C33A1544` |
| `subsdk8`（新运行时） | 本文件改名自 `output/deploy/subsdk9`，271,653 B | `4C21969A9918758A6E8A94E2D99B06CBFFE3106FA9473DECB29C4B1FFD5EC12D` |
| `main.npdm` | 与 HUD v1.1.0 相同的 union npdm | `9DB5D5BBFD931BFC4B5E06C42743E94CA21F129B419FEFF07A84C836446EB633` |
| `CEF8A524...ips` | 174 条记录 / 1749 字节（两次重链后都不变） | `55D70CA6CEC8B8D60DB64749E43ABE49A249ABE159829A8AA803B5FC47592362` |

## 实机崩溃与修复：libpng 只读段重定位

首次装上运行时后，游戏在加载阶段崩溃（`2168-0002` Data Abort），HUD 日志没有重写。
Atmosphère 崩溃报告的关键信息：

- 崩溃发生在进程内 `rtld`，调用链经过 `saltynx_core`；
- 模块表里 `SilkModLoader = main + 0x90AF000`，**基址推导是对的**；
- 故障地址 `SilkModLoader + 0x51B70`，寄存器 `X[11] = +0x1C1C0`。

解析新 `subsdk8` 的 `.rela.dyn` 后确认根因：

```
0x51B70  R_AARCH64_RELATIVE  -> 0x1C1C0
```

`.rela.dyn` 里有 **24 条重定位指向 `.rodata`**。这段是 libpng **1.6.47 才加入**的
`read_chunks[]` 函数指针表；本地交叉编译的是 libpng 1.6.48，GCC 在非 PIC 模式下把
这张需要重定位的 `const` 表放进了只读段，运行时二次应用重定位时写入只读页触发
Data Abort。对照：

| 模块 | rodata 重定位数 |
|---|---:|
| 旧 `subsdk8`（v1.0.3 皮肤运行时，libpng < 1.6.47） | 0 |
| HUD `subsdk9` | 0 |
| 出问题的 `subsdk8`（libpng 1.6.48，非 PIC） | **24** |
| 修复后的 `subsdk8`（libpng 1.6.48，`-fPIC`） | **0** |

修复方式是给 libpng 加 `-fPIC`：GCC 会把 `read_chunks[]` 放进
`.data.rel.ro.local`（可写重定位段），不再产生指向只读页的重定位。只改 libpng
编译参数，运行时代码与皮肤资源不变；`.text` 尾部长度略有变化，但 6 个 hook 符号
偏移未变，重新生成的 IPS 与修复前逐字节相同。

## 第二次上机失败：libpng NEON 未定义符号

修完只读段重定位后，游戏变成启动即被系统关闭（“由于发生错误，软件已关闭”），
`/atmosphere/crash_reports/` 却**没有新报告**。这说明进程在 rtld 解析导入符号阶段
就被终止，还没进入任何模块入口（HUD 日志因此也没有重写）。

`.rela.plt` 里有 4 条 JUMP_SLOT 重定位指向未定义符号：

```
png_do_expand_palette_rgb8_neon
png_do_expand_palette_rgba8_neon
png_init_filter_functions_neon
png_riffle_palette_neon
```

AArch64 GCC 默认定义 `__ARM_NEON`，libpng 因此启用 NEON 优化并引用 `arm/` 目录里的
实现；本地构建只编了 15 个 `png*.c`，没有编 `arm/`，共享对象链接时这些符号被允许
保持未定义。第一次的坏二进制在 `.rela.dyn` 的 rodata 重定位处先崩，恰好掩盖了这个
问题。

修复：编译 libpng 时加 `-DPNG_ARM_NEON_OPT=0`，走纯 C 路径。修复后的校验：

- `.rela.plt` 不存在（`JMPREL=0`、`PLTRELSZ=0`）；
- 只剩 2 个 `nn::ro::detail` 导入（与 HUD/exlaunch 相同，由游戏 rtld 提供）；
- 399 条 RELATIVE 重定位全部落在 `.data`；
- text/rodata/data 的 SHA-256 与 NSO 头一致（`ldr` 会校验）；
- IPS 仍是 174 条 / 1749 B，哈希不变。

## 静态校验

- 174 条 IPS 记录的原始指令全部是 `BL`，目标分别对应 6 个 IL2CPP 方法；
- 所有新跳转目标都落在 `main + 0x90AF000 + hook_offset` 集合内；
- `.rela.dyn` 中指向 `.rodata` 的重定位为 **0 条**（修复前 24 条），399 条全部指向 `.data`；
- **没有 `.rela.plt`**（`JMPREL=0`），不再有未定义的 `png_*_neon` 导入；
- text/rodata/data 的 SHA-256 与 NSO 头部记录一致；
- 新运行时二进制里只剩新 Build ID，不再包含 `fc9ea4...`；
- union npdm：59 个 SVC，`40-patch-npdm.py show` 显示 exlaunch 缺口为 0，fs 全开；
- `subsdk8` / `main.npdm` / IPS 的哈希已记录。

## 实机验证清单

1. 先只装 SilksongHUD v1.1.0，确认 HUD 本身正常；日志出现
   `build id ... -> match`、`hud build: theme-v4 (game 1.1.33182)`。
2. 再装皮肤包，重启游戏：
   - HUD 日志的模块表里应出现皮肤模块（`subsdk8` / `Subsdk1` 一类）；
   - HUD 自动切到青蓝皮肤主题（`bar theme: skin`）；
   - 人物/敌人贴图应变成皮肤。
3. 若启动崩溃：
   - 先移除皮肤包，确认 HUD 单独正常；
   - 最可疑的是模块基址 `0x90AF000` 或运行时 hook 地址，需要实机模块表/GDB 日志；
   - 不要把旧 `SilksongSkin-coexist.zip` 和新版混用。

## 风险与限制

- **未实机验证**：模块基址是从旧版布局和镜像大小推导的，理论值与旧版实测完全吻合，
  但仍需上机确认。
- **皮肤资源未重转**：沿用 v1.0.3 的 `Mods/Skin`；如果 v1.1 改了纹理名/尺寸/格式，
  部分替换会失效，需要用 SilkPorter 重新转换。
- 新运行时用 GCC 16.1 + 本地 libpng 构建，与作者的 GCC 15.2 容器不同；静态校验通过，
  但运行时行为需实机确认。
- 重新分发 `subsdk8` 时遵守 GPL-2.0：保留 SilkRuntime 源码链接与
  `tools/silkruntime-1.1.33182.patch`。

## 实机结论（2026-12-12）

- 只装 `subsdk8`、不加 IPS：游戏能启动，HUD 正常，但皮肤不生效。
- 加上 IPS：游戏在启动阶段退出（“由于发生错误，软件已关闭”），且没有新的
  `.rela` / 导入符号类崩溃报告。
- 因此问题锁定在“游戏早期执行被 IPS 重定向到皮肤 hook”这一层；运行时 hook 自解析
  原函数、皮肤逻辑延迟到 `exl_main` 之后的修复版仍未能启动。
- 处理：从 SD 移除皮肤 IPS（备份到 `/atmosphere/SilkModLoader-disabled/`），
  v1.1.0 只发布 HUD 单装包。等后续单独排查 hook 链路后再恢复皮肤共存。
