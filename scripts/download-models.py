"""下载本地语音引擎模型（首次构建 / 新机器初始化）。

源：HF 镜像 hf-mirror.com（国内可达）。模型许可证 Apache-2.0。
用法：python scripts/download-models.py
"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASR = ROOT / "models" / "asr"
SPK = ROOT / "models" / "spk"
RES_ASR = ROOT / "src-tauri" / "resources" / "models" / "asr"
RES_SPK = ROOT / "src-tauri" / "resources" / "models" / "spk"

ASR_REPO = "csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en"
ASR_FILES = ["encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt"]
SPK_URL = "https://hf-mirror.com/Wespeaker/wespeaker-voxceleb-campplus/resolve/main/voxceleb_CAM++.onnx"
SPK_FILE = "campplus.onnx"


def download(url: str, target: Path) -> None:
    if target.exists() and target.stat().st_size > 1000:
        print(f"skip  {target.name} ({target.stat().st_size} bytes)")
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    print(f"fetch {target.name} <- {url}")
    subprocess.run(["curl", "-sL", "--retry", "3", "--max-time", "600", "-o", str(target), url], check=True)


def main() -> None:
    for name in ASR_FILES:
        url = f"https://hf-mirror.com/{ASR_REPO}/resolve/main/{name}"
        for directory in (ASR, RES_ASR):
            download(url, directory / name)
    for directory in (SPK, RES_SPK):
        download(SPK_URL, directory / SPK_FILE)
    print("模型就绪。说话人模型需补 metadata：")
    print(f"  .venv-asr/Scripts/python.exe scripts/add-speaker-metadata.py")


if __name__ == "__main__":
    main()
