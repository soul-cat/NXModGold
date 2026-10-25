# SilksongHUD v1.0.10 — 地图标记修正

- 发布：2026-10-25
- 目标：Hollow Knight: Silksong Switch **v1.0.3**（`1.0.30000`，Build ID `FC9EA4CCC955D579`）
- 环境：Atmosphère

## 这一版的变化

- **已拥有的钥匙不再显示标记**：罪石牢狱三把钥匙（`HasSlabKeyA/B/C`）、白愈钥匙
  （`collectedWardKey`）、医师钥匙（`collectedWardBossKey`）、建筑师钥匙、船坞演示钥匙。
  同一种钥匙的多个副本会一起隐藏。
- **带条件的拾取点按条件隐藏**：
  - 钥匙笼、打完 BOSS 才出现的物品（如高庭的储备缚丝）等 `DisableIfTrue` / `DisableIfFalse`；
  - 商店商品的 `PlayerDataTest` 可售条件；
  - 第三幕里被替换的旧念珠串 / 念珠石。
- **生成器与运行时同步**：`CollectibleEntry` 最多带 2 条 PlayerData 条件；
  任一条件成立即视为已收集。没有条件的条目行为不变。

修复前会误报、现在会消失的标记：

| 位置 | 物品 |
|---|---|
| 罪石牢狱左上 | 异端之钥（Slab Key B）战后副本 |
| 罪石牢狱巢母房 | 叛教之钥（Slab Key C）副本 |
| 腐殖渠左下 | 叛教之钥（Slab Key C） |
| 圣歌盟地右侧 | 白愈钥匙 |
| 高塔枢纽 | 摇篮地图 |
| 高庭 | 储备缚丝（未击败次席戍卫前不显示） |

> v1.0.10 的 `main.npdm` 与 v1.0.9 逐字节相同（union npdm），皮肤共存包不用重发，
> 继续用 v1.0.8 / v1.0.9 的 `SilksongSkin-coexist.zip` 即可；两个包的安装顺序仍然不限。

## 资产

| 文件 | SHA-256 |
|---|---|
| `SilksongHUD-v1.0.10.zip` | `331369028ED331494595EF94ED9622184AEF6897619AAD0C8F8C222D3C939090` |
| `SilksongHUD-v1.0.10-tomod.zip`（TOMOD 用） | `17CFC633B8CB69EFAAA80A13D3C66563115697CCB0A28BD2C02D6C73B7998D19` |
| `SilksongSkin-coexist.zip`（沿用 v1.0.8） | `B3F1AE4DD30047EE38083682B080FC17588B4C240AAC484DE132C602B9C6ED7B` |

## 验证

```
./tools/50-gen-collectibles.py selftest   → 32 项全部通过
make -C exl clean && make -C exl          → 构建通过
make -C tests test                        → 全部通过
```

实机：2026-10-25 已部署 `subsdk9` 并确认地图标记行为正常。

## 已知限制

- 只支持游戏 v1.0.3；其它版本 Build ID 不匹配时 HUD 不会安装。
- 少数只能靠运行时物品状态判断的收集物仍以场景持久布尔为准（生成报告会列出）。
