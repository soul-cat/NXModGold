// 指南针与磁石胸针的效果常驻，不占工具槽位（toggles::Feature::FreeTools，默认开，只在原生选项页里）。
//
// 这两个工具的效果都要先问「这个工具装着吗」，问的都是 ToolItemManager.IsToolEquipped：
//   - 指南针：GameMap.PositionCompassAndCorpse 取 ToolItemManager.CompassTool.IsEquipped
//     （虚调用 → ToolItem.get_IsEquipped → IsToolEquipped），结果写进 GameMap.displayingCompass，
//     决定地图上画不画玩家标记（反汇编 0x2784650 起：取配置里的 compassTool → IsEquipped → 置 1）；
//   - 磁石胸针（Rosary Magnet）：CurrencyObjectBase（念珠等掉落物的自动拾取）在 Getter 协程里读
//     magnetToolStatus.IsEquipped 决定要不要被吸过去；MagnetToolIsEquipped() 也是
//     hasMagnetTool && magnetToolStatus.IsEquipped（0x2478950）。
//     ToolStatus 缓存按 ToolItemManager.Version 失效，刷新时同样走 IsToolEquipped。
// 所以在这里把这两个工具的 IsToolEquipped 一律答「装着」：效果照常生效，工具栏与存档都不动。
//
// 工具对象按名字解析（ToolItemManager.GetToolByName）：名字就是存档 Tools 里的 name
// （"Compass" / "Rosary Magnet"）。解析放在每帧的 LateUpdate（此时管理器已就绪），
// hook 里只做指针比较 —— IsToolEquipped 每帧会被问很多次，不能分配托管对象。

#pragma once

#include "map_calls.hpp"
#include "toggles.hpp"

namespace sshud::freetools {

namespace ui = sshud::unity;
using map::call;
using map::managedString;

constexpr size_t TOOL_COUNT = 2;
constexpr const char* TOOL_NAMES[TOOL_COUNT] = {"Compass", "Rosary Magnet"};
constexpr float RESOLVE_RETRY_SECONDS = 2.0f;
constexpr int MAX_LOGGED_USES = 3;  // 每件工具只记前几次「答了装着」，避免刷日志

constexpr int RESOLVE_WARN_AFTER = 10;  // 连续这么多次没找到就记一次警告（名字对不上时好排查）

inline ui::ManagedObject g_tools[TOOL_COUNT] = {};
inline size_t g_resolvedCount = 0;
inline float g_nextResolveAt = 0.0f;
inline bool g_isActive = false;        // 上一帧起是否已生效（已解析且开关打开）
inline int g_loggedUses[TOOL_COUNT] = {};
inline int g_resolveAttempts = 0;
inline bool g_isWarned = false;

inline bool isEnabled() { return toggles::g_settings.isEnabled(toggles::Feature::FreeTools); }

/// 按名字解析 ToolItem*；管理器还没起来时返回 null（每隔 RESOLVE_RETRY_SECONDS 再试）
inline void tryResolve() {
  size_t resolved = 0;
  for (size_t i = 0; i < TOOL_COUNT; ++i) {
    if (g_tools[i] == nullptr) {
      g_tools[i] = call<ui::ManagedObject>(TOOLMGR_GETTOOLBYNAME, managedString(TOOL_NAMES[i]));
    }
    if (g_tools[i] != nullptr) ++resolved;
  }
  g_resolvedCount = resolved;
  if (resolved == TOOL_COUNT) {
    Logging.Log("[sshud] free tools: found %s=%p %s=%p", TOOL_NAMES[0], g_tools[0], TOOL_NAMES[1], g_tools[1]);
  } else if (++g_resolveAttempts == RESOLVE_WARN_AFTER && !g_isWarned) {
    g_isWarned = true;
    Logging.Log("[sshud] free tools: still not found (%s=%p %s=%p), keep retrying", TOOL_NAMES[0], g_tools[0],
                TOOL_NAMES[1], g_tools[1]);
  }
}

/// 每帧一次（CameraController.LateUpdate，须在 toggles::loadOnce 之后）
inline void update(float now) {
  toggles::loadOnce();
  if (!isEnabled()) {
    if (!g_isActive) return;
    g_isActive = false;
    call<void>(TOOLMGR_INCREMENTVERSION);  // 让 ToolStatus 缓存的「装着」立刻失效
    Logging.Log("[sshud] free tools: off");
    return;
  }
  if (g_resolvedCount < TOOL_COUNT && now >= g_nextResolveAt) {
    g_nextResolveAt = now + RESOLVE_RETRY_SECONDS;
    // 只在存档已加载后解析：标题画面里 ToolItemManager 可能还不存在（GetToolByName 会返回 null，
    // 但没必要在那种时候去碰管理器）
    if (call<void*>(PD_GETINSTANCE) != nullptr) tryResolve();
  }
  if (g_resolvedCount < TOOL_COUNT || g_isActive) return;
  g_isActive = true;
  call<void>(TOOLMGR_INCREMENTVERSION);  // 同理：这次是让缓存在下次询问时重算
  Logging.Log("[sshud] free tools: on (%s / %s always equipped)", TOOL_NAMES[0], TOOL_NAMES[1]);
}

/// hook 里用：tool 是不是这两个常驻工具之一（只看指针）
inline bool isAlwaysEquipped(const void* tool) {
  if (!g_isActive || tool == nullptr) return false;
  for (size_t i = 0; i < TOOL_COUNT; ++i) {
    if (g_tools[i] != tool) continue;
    if (g_loggedUses[i] < MAX_LOGGED_USES) {
      ++g_loggedUses[i];
      Logging.Log("[sshud] free tools: %s answered equipped", TOOL_NAMES[i]);
    }
    return true;
  }
  return false;
}

}  // namespace sshud::freetools

// IL2CPP 签名：static bool (ToolItem* tool, ToolEquippedReadSource readSource, const MethodInfo*)
HOOK_DEFINE_TRAMPOLINE(ToolIsEquippedHook) {
  static bool Callback(void* tool, int32_t readSource, const void* method) {
    if (Orig(tool, readSource, method)) return true;  // 原样装着的照旧
    return sshud::freetools::isAlwaysEquipped(tool);
  }
};

namespace sshud::freetools {

inline void installHooks() {
  ToolIsEquippedHook::InstallAtOffset(TOOLMGR_ISTOOLEQUIPPED);
  Logging.Log("[sshud] free tools hook installed: ToolItemManager.IsToolEquipped");
}

}  // namespace sshud::freetools
