"""Subset the bundled HarmonyOS Sans Bold to GB2312 + Latin and emit woff2.

Run once after replacing the source font; the generated file is committed:

    python scripts/subset-font.py
"""
from __future__ import annotations

import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / "HarmonyOS_Sans_SC_Bold.ttf"
TARGET = ROOT / "public" / "fonts" / "HarmonyOS-Sans-SC-Bold.woff2"

# Printable ASCII
chars = {chr(code) for code in range(0x20, 0x7F)}
# GB2312: covers the 6763 common simplified hanzi plus punctuation, kana and
# full-width forms. Decoding the two-byte space avoids depending on a table.
for lead in range(0xA1, 0xF8):
    for trail in range(0xA1, 0xFF):
        try:
            chars.add(bytes((lead, trail)).decode("gb2312"))
        except UnicodeDecodeError:
            pass
# Typographic and geometric characters used by the UI chrome.
chars.update("·—…‘’“”×÷±≤≥→←↑↓■□●○◆◇★☆▚▙▛▜▟█▀▄▌▐░▒▓│─┌┐└┘├┤┬┴┼")

text = "".join(sorted(chars))
TARGET.parent.mkdir(parents=True, exist_ok=True)
cmd = [
    "pyftsubset",
    str(SOURCE),
    "--text=" + text,
    "--flavor=woff2",
    "--output-file=" + str(TARGET),
    "--layout-features=*",
    "--no-hinting",
    "--desubroutinize",
]
print(" ".join(cmd)[:160] + " ...")
subprocess.run(cmd, check=True)
print(f"{TARGET.relative_to(ROOT)}: {TARGET.stat().st_size / 1024:.0f} KB, {len(chars)} characters")