# SilksongHUD v1.0.11 — 指南针与磁石胸针常驻

- 发布：2026-10-25
- 目标：Hollow Knight: Silksong Switch **v1.0.3**（`1.0.30000`，Build ID `FC9EA4CCC955D579`）
- 环境：Atmosphère

## 这一版的变化

- **新增「指南针 / 磁石胸针」常驻**（选项页第七行，默认开）：这两件工具的效果一直生效，
  **不占工具槽位、不写存档、不改工具栏**。
  - 指南针：地图上画玩家自己的位置标记（原本要装上指南针才有）；
  - 磁石胸针（Rosary Magnet）：掉落的念珠自动被吸过来。
- 选项页注入的行数由 7 变 8，排版按激活行数自动压缩（13 行整体缩到约 0.70 倍）。
- `config.ini` 多一个键 `free_tools`（1 开 / 0 关，默认 1）；老配置文件没有这个键时按默认开。

## 实现

游戏里这两件工具的效果都要先问 `ToolItemManager.IsToolEquipped`：

| 工具 | 判定点 |
|---|---|
| 指南针 | `GameMap.PositionCompassAndCorpse` 取 `CompassTool.IsEquipped`（虚调用 → `ToolItem.get_IsEquipped`），写进 `GameMap.displayingCompass` |
| 磁石胸针 | `CurrencyObjectBase` 的 `magnetToolStatus.IsEquipped` / `MagnetToolIsEquipped()` 决定念珠要不要被吸 |

所以只 hook `ToolItemManager.IsToolEquipped(ToolItem, ToolEquippedReadSource)`：
先调原函数，只有原函数说「没装」且指针正好是这两件时才改答「装着」。
工具对象用 `GetToolByName("Compass" / "Rosary Magnet")` 在存档加载后解析一次并缓存，
hook 体内只做指针比较（`IsToolEquipped` 每帧被问很多次，不能分配托管对象）；
生效 / 关闭时各推一次 `ToolItemManager.IncrementVersion()`，让 `ToolStatus` 缓存立刻重算。

## 已知副作用

- 库存里这两件会一直显示「已装备」，因此**不能手动装进槽位**（在库存里按键无反应）；效果已经免费。
  旧存档里已经装在槽上的仍可正常取下。
- 选项页文字整体比上一版小约 8%（行数 12 → 13）。
- 指南针标记在**打开地图那一刻**决定；地图已开着时切换开关，需要重开一次地图。

## 资产

GitHub 发布页只挂标准包（和 v1.0.9 / v1.0.10 一致）：

| 文件 | 位置 | SHA-256 |
|---|---|---|
| `SilksongHUD-v1.0.11.zip` | 本页 Release 资产 | `DB557338DC3586A7DD99DFD93468CCA97BDA3E77C1EC028D8A85016EC51A679B` |
| `SilksongHUD-v1.0.11-tomod.zip` | 只发到 TOMOD 商店 | `276EC2DF0E19F17A0F62AADE699DE2C6CBBEEF8635CC92FA53AA3C01CF8420B5` |
| `SilksongSkin-coexist.zip` | v1.0.8 发布页（自 v1.0.8 未变） | `B3F1AE4DD30047EE38083682B080FC17588B4C240AAC484DE132C602B9C6ED7B` |

> TOMOD 包与标准包的 `subsdk9` / `main.npdm` 逐字节相同，只是压缩包内目录结构不同。
> v1.0.11 的 `main.npdm` 与 v1.0.10 相同（union npdm），皮肤共存包不用重发。
> `subsdk9` SHA-256：`70A64A5872B5AFAB39B7383B9B2E96690BF77EAA0B126ADD457269D212D546E6`。

## 验证

```
make -C exl            → subsdk9 / main.npdm 构建通过（无警告）
make -C tests test     → 全部通过（含新增的 free_tools=1 默认值、行键断言）
```

实机（2026-10-25）：部署 `subsdk9` 后
- 未装备指南针时地图上出现玩家位置标记 —— 正常；
- 未装备磁石胸针时掉落的念珠会被吸过来 —— 正常（首版误用了「磁石骰子」`Magnetite Dice`，
  该工具的效果是幸运倍率；v1.0.11 已改为 `Rosary Magnet` 并实测通过）。

## 已知限制

- 只支持游戏 v1.0.3；其它版本 Build ID 不匹配时 mod 不会安装。
- 库存里这两件的「已装备」状态是 mod 造成的显示效果，不是存档内容；卸载 mod 后恢复原样。
