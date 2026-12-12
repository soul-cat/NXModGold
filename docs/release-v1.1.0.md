# SilksongHUD v1.1.0 — 适配游戏 v1.1.33182

- 发布：2026-12-12
- 目标：Hollow Knight: Silksong Switch **v1.1.33182**（Build ID `CEF8A524ED1F33D8`）
- 环境：Atmosphère

## 这一版的变化

- **适配游戏 v1.1.33182**：用新的更新档重新解包、跑 IL2CPP dump、重新生成全部偏移。
  - `global-metadata.dat`：17,153,796 → **18,155,568** 字节；
  - 方法总数：249,313 → **265,067**；
  - `offsets.h`：217 个符号，字段偏移与 hook RVA 全部更新。
- **修复 Il2CppDumper 的 SDK 20+ NSO 解析**：v1.1 的 `.text+4` 指向的 `MOD0` 头是
  模块内 RVA，旧代码把它当成相对 `.text` 的文件偏移，在段间有空隙时读到垃圾并抛异常。
  `tools/il2cppdumper-unity6.patch` 已加入修复；v1.0.3 的 dump 结果保持不变。
- 构建标记改为 `hud build: theme-v4 (game 1.1.33182)`，实机日志可直接确认加载的是这一版。
- 功能与 v1.0.11 相同：敌人 / BOSS 血条、伤害数字、地图收集物、选项页开关、
  送货保护、指南针 / 磁石胸针常驻、新存档起始纹章、4 号位 BOSS 挑战。

## 资产

GitHub 发布页只挂标准包：

| 文件 | 位置 | SHA-256 |
|---|---|---|
| `SilksongHUD-v1.1.0.zip` | 本页 Release 资产 | `6D43AA8EBC98213BBCFDF526E07567F8F69ED704174FB6DBAF61F1B7A04467FE` |
| `SilksongHUD-v1.1.0-tomod.zip` | 只发到 TOMOD 商店 | `A50577B693405E786EA20040D43FB77BA054E7073764C090E0F7F0345B62E306` |

> TOMOD 包与标准包的 `subsdk9` / `main.npdm` 逐字节相同，只是压缩包内目录结构不同。
> `subsdk9` SHA-256：`A150A9BC56434C34E430ECEF3F2FD714DE28502C291CAB3BCB710E102494EAC9`
> `main.npdm` SHA-256：`9DB5D5BBFD931BFC4B5E06C42743E94CA21F129B419FEFF07A84C836446EB633`

## 验证

```
./tools/05-unpack-container.sh --keys datas/prod.keys --keep \
    "datas/[010013C00E930000][v0].nsp" \
    "<更新档 v1.1.33182>.nsp"
./tools/10-extract.sh work/dump        → Build ID CEF8A524ED1F33D8
./tools/20-dump-il2cpp.sh              → 265,067 方法，RVA -1 占 4%
./tools/30-gen-offsets.py ...          → 217 个符号
./tools/50-gen-collectibles.py         → 571 条（数据仍是 Completionist Map 1.0.3）
make -C exl                            → subsdk9 / main.npdm 构建通过
make -C tests test                     → 全部通过
```

反汇编抽查（`work/main.bin`）：

- `set_EnemyType`：`str w1, [x0, #0xB8]`；
- `get/set_IsInvincible`：`ldrb/strb [x0, #0x178]`；
- `TakeDamage`：读写 `[x1, #0x44]`（`HitInstance.DamageDealt`）与 `[x0, #0xA8]`（`hp`）。

**已实机验证（2026-12-12）**：`build id ... -> match`、`hud build: theme-v4 (game 1.1.33182)`
正常出现；菜单、小怪血条与伤害记录均可用。Barnacle Bay 等新增内容尚未实机验证。

## 皮肤共存：v1.1.33182 暂不支持

新版皮肤运行时（SilkRuntime v1.1.0 源码重编译）和 IPS 已按新 dump 重建，但实机测试结论是
**不可用**：

- 只装皮肤模块（`subsdk8`）、不加 IPS：能进游戏，但皮肤不生效；
- 加上 IPS：游戏在启动阶段退出。已排除 IPS 偏移、模块基址、NSO 段哈希、重定位与导入符号问题，
  失败点在“游戏早期调用被重定向到皮肤 hook”这一层；
- 已修复的两个确定性问题：libpng 1.6.48 的 `read_chunks[]` 落在 `.rodata`（24 条重定位写只读页，
  用 `-fPIC` 修复）；libpng NEON 未定义导入（用 `-DPNG_ARM_NEON_OPT=0` 消除）。

因此本版**只发布 HUD 单装包**，不发布皮肤包。旧版 v1.0.3 的共存包（IPS 绑定 `FC9EA4…`）
不要用于 v1.1.33182。地址表、IPS 生成与失败原因见 `docs/skin-port-1.1.33182.md`。

## 已知限制

- 只支持游戏 v1.1.33182；其它 Build ID 不匹配时 mod 不会安装。
- **暂不支持与皮肤 Mod（SilkModLoader）共存**；请只安装 HUD，等皮肤 IPS 适配完成后再恢复。
- 地图收集物数据仍来自 Completionist Map 1.0.3（571 条）；v1.1 新增内容尚未覆盖。
- BOSS 挑战表未随新版本扩充（仍是 45 场）；新 BOSS 需要另外调研场景与存档标记。
- v1.0.11 仍适用于游戏 v1.0.3，请不要混用两个版本的包。
