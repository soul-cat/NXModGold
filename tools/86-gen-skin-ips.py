#!/usr/bin/env python3
"""按 SilkRuntime 的 ELF 符号表和新版游戏 main，生成皮肤运行时的 IPS32 补丁。

SilkPorter 的 stage_runtime_skin.py 负责完整皮肤资源转换；本脚本只做版本适配时
最敏感的一步：把新版 main 里所有对目标 IL2CPP 方法的 BL 调用点改写成跳到
皮肤运行时（subsdk8）的 hook 函数。

输入：
  --main-bin      新版 main 的扁平镜像（nsotool.py decompress 的输出），
                  或只含 .text 的 text.bin；脚本按 --targets 里的 textSize 截断。
  --symbol-list   SilkRuntime 构建产物 output/build/SilkModLoader.lst
  --targets       本次游戏版本的地址表，见 tools/skin-targets-1.1.33182.json

输出：
  IPS32 文件。记录偏移 = nsoHeaderSize + RVA，指令 = BL 到
  moduleDelta + <hookSymbol> 的链接地址。

用法：
  python3 tools/86-gen-skin-ips.py \
      --main-bin work/main.bin \
      --symbol-list /path/to/SilkRuntime/output/build/SilkModLoader.lst \
      --targets tools/skin-targets-1.1.33182.json \
      --out work/release/skin-1.1.33182.ips
"""

from __future__ import annotations

import argparse
import json
import re
import struct
import sys
from pathlib import Path


def find_bl_call_sites(text: bytes, target_rva: int) -> list[int]:
    """返回 text 中所有 BL target_rva 的调用点 RVA（4 字节对齐）。"""
    result: list[int] = []
    for offset in range(0, len(text) - 3, 4):
        instruction = struct.unpack_from("<I", text, offset)[0]
        if instruction & 0xFC000000 != 0x94000000:
            continue
        immediate = instruction & 0x03FFFFFF
        if immediate & 0x02000000:
            immediate -= 1 << 26
        if offset + (immediate << 2) == target_rva:
            result.append(offset)
    return result


def find_symbol(symbol: str, symbol_list: Path) -> int:
    pattern = re.compile(
        rf"^([0-9a-fA-F]{{16}})\s+[0-9a-fA-F]{{16}}\s+\S\s+{re.escape(symbol)}\s*$"
    )
    for line in symbol_list.read_text(encoding="utf-8", errors="replace").splitlines():
        match = pattern.match(line)
        if match:
            return int(match.group(1), 16)
    raise SystemExit(f"符号清单里没有 {symbol}: {symbol_list}")


def encode_bl(from_address: int, to_address: int) -> int:
    delta = to_address - from_address
    if (from_address | to_address) & 0x3:
        raise SystemExit(f"BL 地址未对齐: {from_address:#x} -> {to_address:#x}")
    if delta & 0x3 or delta < -(1 << 27) or delta >= (1 << 27):
        raise SystemExit(f"BL 目标超出 ±128 MiB: {from_address:#x} -> {to_address:#x}")
    return 0x94000000 | ((delta >> 2) & 0x03FFFFFF)


def make_ips32(records: list[tuple[int, int]]) -> bytes:
    output = bytearray(b"IPS32")
    for offset, instruction in sorted(records):
        output.extend(offset.to_bytes(4, "big"))
        output.extend((4).to_bytes(2, "big"))
        output.extend(struct.pack("<I", instruction))
    output.extend(b"EEOF")
    return bytes(output)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--main-bin", type=Path, required=True)
    parser.add_argument("--symbol-list", type=Path, required=True)
    parser.add_argument("--targets", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--allow-count-mismatch",
        action="store_true",
        help="目标表里的 expectedCount 与实际不符时仍然继续（默认报错）",
    )
    args = parser.parse_args()

    config = json.loads(args.targets.read_text(encoding="utf-8"))
    text_size = int(config["textSize"], 0)
    header_size = int(config.get("nsoHeaderSize", "0x100"), 0)
    module_delta = int(config["moduleDelta"], 0)

    blob = args.main_bin.read_bytes()
    if len(blob) < text_size:
        raise SystemExit(
            f"{args.main_bin} 只有 {len(blob):#x} 字节，小于目标 textSize {text_size:#x}"
        )
    text = blob[:text_size]

    records: list[tuple[int, int]] = []
    for target in config["targets"]:
        name = target["key"]
        function_rva = int(target["functionRva"], 0)
        hook_symbol = target["hookSymbol"]
        expected = target.get("expectedCount")

        call_sites = find_bl_call_sites(text, function_rva)
        if expected is not None and len(call_sites) != expected:
            message = (
                f"{name}: BL 调用点数量 {len(call_sites)} != 期望 {expected}"
                f"（目标 RVA {function_rva:#x}）"
            )
            if not args.allow_count_mismatch:
                raise SystemExit(message)
            print(f"[!] {message}")

        hook_offset = find_symbol(hook_symbol, args.symbol_list)
        hook_address = module_delta + hook_offset
        for call_site in call_sites:
            original = struct.unpack_from("<I", text, call_site)[0]
            patched = encode_bl(call_site, hook_address)
            records.append((header_size + call_site, patched))
            print(
                f"{name:16} call={call_site:#010x} "
                f"old={original:#010x} new={patched:#010x} -> {hook_address:#x}"
            )

    offsets = [offset for offset, _ in records]
    if len(offsets) != len(set(offsets)):
        raise SystemExit("生成的 IPS 记录有重复偏移，拒绝写出")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    payload = make_ips32(records)
    args.out.write_bytes(payload)
    print(
        f"[✓] {args.out}  buildId={config['buildId']}  "
        f"records={len(records)}  bytes={len(payload)}  moduleDelta={module_delta:#x}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
