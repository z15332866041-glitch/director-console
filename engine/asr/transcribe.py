# -*- coding: utf-8 -*-
"""SenseVoice 转写桥：输入音频/视频路径，输出 JSON {ok,text,error}。

用法：
  python transcribe.py --input <file> --model <sensevoice model dir> [--lang zh]

注意：sentencepiece 的 C++ 层无法读取中文路径，模型目录必须是纯 ASCII 路径。
"""
import argparse
import json
import sys


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--lang", default="zh")
    args = ap.parse_args()
    try:
        from funasr import AutoModel

        model = AutoModel(
            model=args.model,
            device="cpu",
            disable_update=True,
            disable_pbar=True,
            log_level="ERROR",
        )
        res = model.generate(input=args.input, language=args.lang, use_itn=True)
        import re as _re

        text = (res[0].get("text") if res else "") or ""
        # SenseVoice 会输出 <|zh|> <|NEUTRAL|> <|Speech|> 等标签，统一清掉
        text = _re.sub(r"<\|[^|]*\|>", "", text)
        print(json.dumps({"ok": True, "text": text.strip()}, ensure_ascii=False))
        return 0
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
