"""Compare two independent local review exports. Never approves a release."""
import json
import sys
from pathlib import Path


def compare(manifest, first, second):
    reviewers = [r["reviewer"].strip().casefold() for r in (first, second)]
    if not all(reviewers) or reviewers[0] == reviewers[1]:
        raise ValueError("需要两名不同评审")
    if len(manifest) != 8 or len(first["reviews"]) != 8 or len(second["reviews"]) != 8:
        raise ValueError("试听组不完整")
    report = []
    for group, a, b in zip(manifest, first["reviews"], second["reviews"]):
        if any(row["label"] != group["label"] or row["clips"] != group["clips"]
               for row in (a, b)):
            raise ValueError("试听组或样音摘要不匹配")
        fields = ["自然度"]
        choices = []
        if len(group["clips"]) == 8:
            fields.extend(["身份稳定性", "角色适配"])
            choices = [row["ratings"]["偏好备选"] for row in (a, b)]
            if not all(type(n) is int and 1 <= n <= 3 for n in choices):
                raise ValueError("请选择偏好备选")
        elif len(group["clips"]) != 1:
            raise ValueError("无效试听组")
        means = {}
        for field in fields:
            scores = [row["ratings"][field] for row in (a, b)]
            if not all(type(n) is int and 1 <= n <= 5 for n in scores):
                raise ValueError(f'{group["label"]} {field} 缺评或无效')
            means[field] = sum(scores) / 2
        report.append(dict(label=group["label"], means=means, choices=choices,
                           notes=[row["notes"] for row in (a, b)],
                           belowThreshold=[k for k, v in means.items() if v < 4]))
    return report


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("compare.py manifest.json first.json second.json")
    try:
        inputs = [json.loads(Path(p).read_text()) for p in sys.argv[1:]]
        print(json.dumps(compare(*inputs), ensure_ascii=False, indent=2))
    except (ValueError, KeyError, TypeError, AttributeError, OSError) as error:
        sys.exit(f"无法汇总听评 {error}")
